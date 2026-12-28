import type { Context } from "../context";
import { companionHandler, listAlerts, saveAlert } from "./alerts";
import { fail, requireCompanion } from "./http";
import {
  addScriptVersion,
  archiveScript,
  createScript,
  getBacktest,
  getScript,
  listBacktests,
  listScripts,
  restoreScriptVersion,
  saveBacktest,
} from "./scripts";

function decodeId(part: string | undefined): string | null {
  if (!part || part.length > 160) return null;
  try {
    return decodeURIComponent(part);
  } catch {
    return null;
  }
}

async function route(ctx: Context): Promise<Response> {
  const pathname = ctx.url.pathname;
  const prefix = "/api/pine";
  let relative = pathname.startsWith(prefix)
    ? pathname.slice(prefix.length)
    : pathname;
  if (relative === "/" || relative === "") relative = "";
  if (relative && !relative.startsWith("/")) return fail("not_found", 404);
  const segments = relative
    .split("/")
    .filter(Boolean)
    .map((part) => {
      try {
        return decodeURIComponent(part);
      } catch {
        return part;
      }
    });
  const method = ctx.request.method.toUpperCase();

  if (segments[0] === "companion") {
    const denied = await requireCompanion(ctx);
    if (denied) return denied;
    return companionHandler(ctx, segments[1] ?? "");
  }

  if (!ctx.owner) return fail("unauthorized", 401, "Anmeldung erforderlich.");

  if (segments.length === 1 && segments[0] === "scripts") {
    if (method === "GET") return listScripts(ctx);
    if (method === "POST") return createScript(ctx);
    return fail("invalid", 405, "Methode nicht erlaubt.");
  }
  if (segments.length === 2 && segments[0] === "scripts") {
    const id = decodeId(segments[1]);
    if (!id) return fail("invalid", 400, "Skript-ID ungültig.");
    if (method === "GET") return getScript(ctx, id);
    return fail("invalid", 405, "Methode nicht erlaubt.");
  }
  if (segments.length === 3 && segments[0] === "scripts") {
    const id = decodeId(segments[1]);
    if (!id) return fail("invalid", 400, "Skript-ID ungültig.");
    if (method !== "POST")
      return fail("invalid", 405, "Methode nicht erlaubt.");
    if (segments[2] === "versions") return addScriptVersion(ctx, id);
    if (segments[2] === "restore") return restoreScriptVersion(ctx, id);
    if (segments[2] === "archive") return archiveScript(ctx, id);
  }

  if (segments.length === 1 && segments[0] === "backtests") {
    if (method === "GET") return listBacktests(ctx);
    if (method === "POST") return saveBacktest(ctx);
    return fail("invalid", 405, "Methode nicht erlaubt.");
  }
  if (segments.length === 2 && segments[0] === "backtests") {
    const id = decodeId(segments[1]);
    if (!id) return fail("invalid", 400, "Berichts-ID ungültig.");
    if (method === "GET") return getBacktest(ctx, id);
    return fail("invalid", 405, "Methode nicht erlaubt.");
  }

  if (segments.length === 1 && segments[0] === "alerts") {
    if (method === "GET") return listAlerts(ctx);
    if (method === "POST") return saveAlert(ctx);
    return fail("invalid", 405, "Methode nicht erlaubt.");
  }
  if (segments.length === 2 && segments[0] === "alerts") {
    const id = decodeId(segments[1]);
    if (!id) return fail("invalid", 400, "Alarm-ID ungültig.");
    if (method === "POST") return saveAlert(ctx, id);
    return fail("invalid", 405, "Methode nicht erlaubt.");
  }

  return fail("not_found", 404, "Pine-Route nicht gefunden.");
}

/**
 * Modul-Handler für /api/pine/*.
 * Auth, Origin und Rate-Limit prüft die Shell. Die Companion-Routen
 * (/api/pine/companion/lease|checks|deliveries) sind für den internen
 * Alarmdienst bestimmt und benötigen PINE_SERVICE_TOKEN als Bearer.
 */
export async function handle(ctx: Context): Promise<Response> {
  try {
    return await route(ctx);
  } catch {
    return fail(
      "unavailable",
      503,
      "Pine-Dienst vorübergehend nicht verfügbar.",
    );
  }
}
