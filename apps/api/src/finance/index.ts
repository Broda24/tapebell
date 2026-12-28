import type { Context } from "../context";
import { errorResponse, fail, json, pathId, readJson } from "./shared";
import { computeRiskData, saveValuationData, summaryData } from "./analytics";
import {
  addBooking,
  commitImport,
  createPortfolio,
  deleteBooking,
  deletePortfolio,
  exportPortfolio,
  getPortfolio,
  listFx,
  listPortfolios,
  previewImport,
  removeFx,
  revertImport,
  upsertFx,
} from "./portfolio";
import {
  advanceReplay,
  cancelOrder,
  createAccount,
  getAccountSnapshot,
  listAccounts,
  listAuditEvents,
  placeOrder,
  processOrders,
  reviewOrder,
  verifyHandoffData,
} from "./paper";
import { getDepthData } from "./d12";

const BASE = ["api", "finance"] as const;

function methodNotAllowed(allowed: string[]): never {
  fail(
    405,
    "method_not_allowed",
    `Methode nicht zulässig (erlaubt: ${allowed.join(", ")}).`,
  );
}

/**
 * API des Moduls finance unter /api/finance/*. Authentifizierung, Origin und
 * Rate-Limit prüft die Shell. Alle Datenzugriffe sind auf ctx.owner begrenzt.
 */
export async function handle(ctx: Context): Promise<Response> {
  try {
    const segments = ctx.url.pathname.split("/").filter(Boolean);
    if (
      segments.length < 2 ||
      segments[0] !== BASE[0] ||
      segments[1] !== BASE[1]
    )
      fail(404, "not_found", "Nicht gefunden.");
    const rest = segments.slice(2);
    const method = ctx.request.method.toUpperCase();

    if (rest.length === 0) methodNotAllowed(["GET"]);

    const head = rest[0];

    if (head === "summary" && rest.length === 1) {
      if (method !== "GET") methodNotAllowed(["GET"]);
      return json(await summaryData(ctx));
    }

    if (head === "valuation" && rest.length === 1) {
      if (method !== "POST") methodNotAllowed(["POST"]);
      return json(await saveValuationData(ctx, await readJson(ctx)));
    }

    if (head === "risk" && rest.length === 1) {
      if (method !== "POST") methodNotAllowed(["POST"]);
      return json(await computeRiskData(ctx, await readJson(ctx)));
    }

    if (head === "audit" && rest.length === 1) {
      if (method !== "GET") methodNotAllowed(["GET"]);
      return json(
        await listAuditEvents(ctx, ctx.url.searchParams.get("limit")),
      );
    }

    if (head === "market" && rest.length === 2 && rest[1] === "depth") {
      if (method !== "GET") methodNotAllowed(["GET"]);
      return json(await getDepthData(ctx, ctx.url.searchParams.get("symbol")));
    }

    if (head === "fx") {
      if (rest.length === 1) {
        if (method === "GET") return json(await listFx(ctx));
        if (method === "POST")
          return json(await upsertFx(ctx, await readJson(ctx)));
        methodNotAllowed(["GET", "POST"]);
      }
      if (rest.length === 2 && rest[1] === "remove") {
        if (method !== "POST") methodNotAllowed(["POST"]);
        return json(await removeFx(ctx, await readJson(ctx)));
      }
      fail(404, "not_found", "Nicht gefunden.");
    }

    if (head === "portfolios") {
      if (rest.length === 1) {
        if (method === "GET") return json(await listPortfolios(ctx));
        if (method === "POST")
          return json(await createPortfolio(ctx, await readJson(ctx)), 201);
        methodNotAllowed(["GET", "POST"]);
      }
      const portfolioId = pathId(rest[1], "Depot-ID");
      if (rest.length === 2) {
        if (method === "GET") return json(await getPortfolio(ctx, portfolioId));
        if (method === "DELETE")
          return json(await deletePortfolio(ctx, portfolioId));
        methodNotAllowed(["GET", "DELETE"]);
      }
      const section = rest[2];
      if (section === "bookings" && rest.length === 3) {
        if (method !== "POST") methodNotAllowed(["POST"]);
        return json(
          await addBooking(ctx, portfolioId, await readJson(ctx)),
          201,
        );
      }
      if (section === "bookings" && rest.length === 4) {
        if (method !== "DELETE") methodNotAllowed(["DELETE"]);
        return json(
          await deleteBooking(ctx, portfolioId, pathId(rest[3], "Buchungs-ID")),
        );
      }
      if (section === "imports" && rest.length === 3) {
        if (method !== "POST") methodNotAllowed(["POST"]);
        return json(
          await commitImport(ctx, portfolioId, await readJson(ctx)),
          201,
        );
      }
      if (section === "imports" && rest.length === 4 && rest[3] === "preview") {
        if (method !== "POST") methodNotAllowed(["POST"]);
        return json(await previewImport(ctx, portfolioId, await readJson(ctx)));
      }
      if (section === "imports" && rest.length === 5 && rest[4] === "revert") {
        if (method !== "POST") methodNotAllowed(["POST"]);
        return json(
          await revertImport(ctx, portfolioId, pathId(rest[3], "Import-ID")),
        );
      }
      if (section === "export" && rest.length === 3) {
        if (method !== "GET") methodNotAllowed(["GET"]);
        return json(await exportPortfolio(ctx, portfolioId));
      }
      fail(404, "not_found", "Nicht gefunden.");
    }

    if (head === "paper") {
      if (rest[1] === "accounts") {
        if (rest.length === 2) {
          if (method === "GET") return json(await listAccounts(ctx));
          if (method === "POST")
            return json(await createAccount(ctx, await readJson(ctx)), 201);
          methodNotAllowed(["GET", "POST"]);
        }
        if (rest.length === 3) {
          if (method !== "GET") methodNotAllowed(["GET"]);
          return json(
            await getAccountSnapshot(ctx, pathId(rest[2], "Konto-ID")),
          );
        }
        fail(404, "not_found", "Nicht gefunden.");
      }
      if (rest[1] === "review" && rest.length === 2) {
        if (method !== "POST") methodNotAllowed(["POST"]);
        return json(await reviewOrder(ctx, await readJson(ctx)));
      }
      if (rest[1] === "handoffs" && rest.length === 3 && rest[2] === "verify") {
        if (method !== "POST") methodNotAllowed(["POST"]);
        return json(await verifyHandoffData(ctx, await readJson(ctx)));
      }
      if (rest[1] === "orders" && rest.length === 2) {
        if (method !== "POST") methodNotAllowed(["POST"]);
        return json(await placeOrder(ctx, await readJson(ctx)), 201);
      }
      if (rest[1] === "orders" && rest.length === 4 && rest[3] === "cancel") {
        if (method !== "POST") methodNotAllowed(["POST"]);
        return json(
          await cancelOrder(
            ctx,
            pathId(rest[2], "Order-ID"),
            await readJson(ctx),
          ),
        );
      }
      if (rest[1] === "process" && rest.length === 2) {
        if (method !== "POST") methodNotAllowed(["POST"]);
        return json(await processOrders(ctx, await readJson(ctx)));
      }
      if (rest[1] === "replay" && rest.length === 2) {
        if (method !== "POST") methodNotAllowed(["POST"]);
        return json(await advanceReplay(ctx, await readJson(ctx)));
      }
      fail(404, "not_found", "Nicht gefunden.");
    }

    fail(404, "not_found", "Nicht gefunden.");
  } catch (error) {
    return errorResponse(error);
  }
}
