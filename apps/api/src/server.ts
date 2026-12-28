import { serve } from "@hono/node-server";
import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { extname } from "node:path";
import { openDatabase } from "./database";
import { handle } from "./index";

const port = 8080;
const internal = `http://127.0.0.1:${port}`;
const origin = new URL(process.env.APP_ORIGIN || "http://127.0.0.1:8080");
if (
  !["http:", "https:"].includes(origin.protocol) ||
  origin.href !== origin.origin + "/"
)
  throw Error(
    "APP_ORIGIN muss die vollständige Browseradresse ohne Pfad sein.",
  );
const env: Record<string, string | undefined> = { APP_ORIGIN: origin.origin };
for (const [name, value] of Object.entries(process.env)) {
  if (/^(ALPACA|MARKET|FINANCE|ASSISTANT|INSIGHTS|PINE)_/.test(name))
    env[name] = value;
}
const token = randomBytes(48).toString("base64url");
env.PINE_SERVICE_TOKEN = token;
const db = await openDatabase();
const types: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".woff2": "font/woff2",
};
const headers = {
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "no-referrer",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
  "Cache-Control": "no-store",
};
const rules = (await readFile("apps/web/dist/_headers", "utf8")).replaceAll(
  "\r\n",
  "\n",
);
const policies = new Map<string, string>();
for (const path of ["compute", "history-worker"]) {
  const csp = rules
    .split(`/${path}/*\n  Content-Security-Policy: `)[1]
    ?.split("\n")[0];
  if (!csp) throw Error("Worker-CSP fehlt");
  policies.set(path, csp);
}
async function asset(path: string, method: string) {
  if (path === "/") path = "/index.html";
  if (
    !["GET", "HEAD"].includes(method) ||
    !/^\/(index\.html|NOTICE\.txt|(?:assets|compute|history-worker)\/[\w.-]+\.(?:js|css|woff2))$/.test(
      path,
    )
  )
    return new Response(null, { status: 404 });
  const body = await readFile("apps/web/dist" + path).catch(() => null);
  if (!body) return new Response(null, { status: 404 });
  const result = new Headers(headers);
  result.set("Content-Type", types[extname(path)]);
  if (path.startsWith("/assets/"))
    result.set("Cache-Control", "private, max-age=31536000, immutable");
  const policy = policies.get(path.split("/")[1]);
  if (policy) result.set("Content-Security-Policy", policy);
  return new Response(method === "HEAD" ? null : body, { headers: result });
}
let child: ChildProcess | undefined;
let closing = false;
const server = serve(
  {
    hostname: "0.0.0.0",
    port,
    overrideGlobalObjects: false,
    async fetch(request, { incoming }) {
      try {
        const url = new URL(request.url);
        const local =
          incoming.socket.remoteAddress === "127.0.0.1" &&
          url.origin === internal;
        if (local && url.pathname === "/healthz" && request.method === "GET") {
          if (!child || closing) return new Response(null, { status: 503 });
          await db.prepare("SELECT 1 AS ok").first();
          const status = await fetch("http://127.0.0.1:8788/healthz", {
            redirect: "error",
            signal: AbortSignal.timeout(2500),
          });
          await status.body?.cancel();
          return new Response(null, { status: status.ok ? 204 : 503 });
        }
        const service =
          local && request.headers.get("authorization") === `Bearer ${token}`;
        if (
          !service &&
          (incoming.headers.host?.toLowerCase() !== origin.host ||
            url.host !== origin.host ||
            request.headers.get("sec-fetch-site") === "cross-site")
        )
          return new Response(null, { status: 403 });
        if (!url.pathname.startsWith("/api/"))
          return asset(url.pathname, request.method);
        if (Number(request.headers.get("content-length")) > 10_485_760)
          return new Response(null, { status: 413 });
        const response = await handle(request, db, env, service);
        for (const [key, value] of Object.entries(headers))
          response.headers.set(key, value);
        return response;
      } catch (error) {
        console.error(
          "Anfrage fehlgeschlagen",
          error instanceof Error ? error.name : "Fehler",
        );
        return Response.json(
          { error: "unavailable" },
          { status: 503, headers },
        );
      }
    },
  },
  () => {
    child = spawn(process.execPath, ["services/alerts/src/main.js"], {
      stdio: ["ignore", "inherit", "inherit"],
      env: {
        NODE_ENV: "production",
        ALERT_API_URL: internal,
        ALERT_BIND_HOST: "127.0.0.1",
        ALERT_PORT: "8788",
        ALERT_DATA_SOURCE: "worker",
        PINE_SERVICE_TOKEN: token,
        ALERT_POLL_MS: "30000",
        ALERT_WEBHOOK_HOSTS: env.PINE_WEBHOOK_HOSTS,
        ALERT_WEBHOOK_SECRET: process.env.ALERT_WEBHOOK_SECRET,
      },
    });
    child.on("error", () => shutdown(1));
    child.on("exit", () => shutdown(1));
    console.log("TAPEBELL bereit · Port 8080");
  },
);
function shutdown(code: number) {
  if (closing) return;
  closing = true;
  process.exitCode = code;
  child?.kill("SIGTERM");
  server.close(() => void db.close());
  setTimeout(() => process.exit(code), 15000).unref();
}
process.on("SIGTERM", () => shutdown(0));
process.on("SIGINT", () => shutdown(0));
