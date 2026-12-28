import { snapshot, defaults, type ApiError } from "@tapebell/contracts";
import type { Context } from "./context";
import { handle as market } from "./market";
import { alpacaEnvForRequest } from "./market/secrets";
import { handle as pine } from "./pine";
import { requireCompanion } from "./pine/http";
import { handle as finance } from "./finance";
import { handle as assistant } from "./assistant";
import { handle as insights } from "./insights";

const json = (data: unknown, status = 200) =>
  Response.json(data, {
    status,
    headers: {
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
const fail = (error: ApiError, status: number) => json({ error }, status);
const windows = new Map<string, { until: number; count: number }>();
function allow(key: string) {
  const now = Date.now();
  let current = windows.get(key);
  if (!current || current.until <= now) {
    current = { until: now + 60_000, count: 0 };
    windows.set(key, current);
  }
  return ++current.count <= 120;
}

export async function handle(
  request: Request,
  db: Context["db"],
  env: Context["env"],
  service: boolean,
) {
  const url = new URL(request.url);
  const companion =
    request.method === "POST" &&
    /^\/api\/pine\/companion\/(lease|checks|deliveries)$/.test(url.pathname);
  if (service) {
    if (
      !companion &&
      !(url.pathname === "/api/market/bars" && request.method === "GET")
    )
      return fail("forbidden", 403);
  } else if (companion || url.pathname.startsWith("/api/pine/companion"))
    return fail("forbidden", 403);
  const owner = "tapebell";
  if (
    !allow(
      service
        ? "alerts"
        : url.pathname === "/api/assistant/mcp"
          ? "mcp"
          : owner,
    )
  )
    return fail("rate_limit", 429);
  if (url.pathname !== "/api/profile") {
    const handlers = new Map<string, (ctx: Context) => Promise<Response>>(
      Object.entries({ market, pine, finance, assistant, insights }),
    );
    const moduleName = /^\/api\/([a-z]+)(?:\/|$)/.exec(url.pathname)?.[1];
    const handler = moduleName && handlers.get(moduleName);
    if (!handler) return fail("not_found", 404);
    const origin = request.headers.get("Origin");
    const mcp = url.pathname === "/api/assistant/mcp";
    if (
      origin !== env.APP_ORIGIN &&
      (origin !== null ||
        (!mcp &&
          !service &&
          request.method !== "GET" &&
          request.method !== "HEAD"))
    )
      return fail("forbidden", 403);
    const baseCtx: Context = {
      owner,
      url,
      request,
      db,
      env,
    };
    // Stored D20 Alpaca credentials (and the saved D20 feed) are overlaid in
    // memory for modules that read ALPACA_* from Context.env. Service calls
    // never receive this overlay; nothing is serialized or logged.
    const ctx: Context =
      !service && (moduleName === "finance" || moduleName === "insights")
        ? {
            ...baseCtx,
            env: await alpacaEnvForRequest(
              baseCtx,
              moduleName === "insights" ? "insights" : "finance",
            ),
          }
        : baseCtx;
    if (service && !companion) {
      const denied = await requireCompanion(ctx);
      if (denied) return denied;
    }
    ctx.readInternal = async (target, signal) => {
      if (
        target.origin !== url.origin ||
        ![
          "/api/market/bars",
          "/api/market/quote",
          "/api/finance/summary",
        ].includes(target.pathname)
      )
        return fail("forbidden", 403);
      const read = target.pathname.startsWith("/api/market/")
        ? market
        : finance;
      return read({
        ...ctx,
        url: target,
        request: new Request(target.href, { signal }),
        readInternal:
          read === finance
            ? (next, abort) =>
                next.pathname.startsWith("/api/market/")
                  ? ctx.readInternal!(next, abort)
                  : Promise.resolve(fail("forbidden", 403))
            : undefined,
      });
    };
    const result = await handler(ctx);
    if (result.status === 101) return result;
    const response = new Response(result.body, result);
    response.headers.set("Cache-Control", "private, no-store");
    response.headers.set("X-Content-Type-Options", "nosniff");
    return response;
  }
  if (request.method === "GET") {
    const row = await db
      .prepare("SELECT revision, document FROM profiles WHERE owner=?")
      .bind(owner)
      .first<{ revision: number; document: string }>();
    return json(
      row
        ? snapshot.parse({
            revision: row.revision,
            profile: JSON.parse(row.document),
          })
        : { revision: 0, profile: defaults },
    );
  }
  if (request.method !== "PUT") return fail("invalid", 405);
  if (request.headers.get("Origin") !== env.APP_ORIGIN)
    return fail("forbidden", 403);
  if (request.headers.get("Content-Type")?.split(";")[0] !== "application/json")
    return fail("invalid", 415);
  const size = Number(request.headers.get("Content-Length"));
  if (!size || size > 16384) return fail("invalid", 413);
  const data = snapshot.safeParse(await request.json().catch(() => null));
  if (!data.success) return fail("invalid", 400);
  const { revision, profile } = data.data;
  if (!profile.ready || profile.setupStep !== undefined)
    return fail("invalid", 400);
  const doc = JSON.stringify(profile);
  const op =
    revision === 0
      ? db
          .prepare(
            "INSERT INTO profiles(owner,revision,document) VALUES(?,1,?) ON CONFLICT(owner) DO NOTHING",
          )
          .bind(owner, doc)
      : db
          .prepare(
            "UPDATE profiles SET revision=revision+1, document=?, updated_at=floor(extract(epoch from now()))::bigint WHERE owner=? AND revision=?",
          )
          .bind(doc, owner, revision);
  const result = await op.run();
  return result.meta.changes === 1
    ? json({ revision: revision + 1, profile })
    : fail("conflict", 409);
}
