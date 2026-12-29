import type { Context } from "../context";
import {
  APPROVAL_COLUMNS,
  APPROVAL_FROM,
  MAX_MCP_TOOL_RESULT_BYTES,
  toApprovalView,
  type ApprovalRow,
  type AuditDetail,
} from "./core";
import { isFiniteNumber, isIntegerInRange, isRecord } from "./http";

export type ToolAccess = "read" | "draft";

export interface ToolDefinition {
  name: string;
  title: string;
  description: string;
  access: ToolAccess;
  aiUsable: boolean;
  inputSchema: Record<string, unknown>;
  validate: (args: Record<string, unknown>) => ValidationResult;
}

export type ValidationResult =
  | { ok: true; value: Record<string, unknown> }
  | { ok: false; issues: string[] };

export interface ToolInfo {
  name: string;
  title: string;
  description: string;
  access: ToolAccess;
  aiUsable: boolean;
  inputSchema: Record<string, unknown>;
}

export type ToolExecution =
  | { ok: true; data: Record<string, unknown> }
  | { ok: false; code: string; message: string };

export const SYMBOL_PATTERN = /^[A-Z0-9][A-Z0-9.:^/-]{0,30}$/;
export const SYMBOL_HINT = "^[A-Z0-9][A-Z0-9.:^/-]{0,30}$";
const INTERVAL_PATTERN = /^(?:[1-9][0-9]{0,3}|D|W|M)$/;
const QUANTITY_PATTERN = "^(?:0|[1-9]\\d{0,8})(?:\\.\\d{1,6})?$";
const PRICE_PATTERN = "^(?:0|[1-9]\\d{0,11})(?:\\.\\d{1,6})?$";
const QUANTITY_RE = new RegExp(QUANTITY_PATTERN);
const PRICE_RE = new RegExp(PRICE_PATTERN);

function failed(issues: string[]): ValidationResult {
  return { ok: false, issues };
}

function unknownKeys(
  args: Record<string, unknown>,
  allowed: readonly string[],
  issues: string[],
): void {
  for (const key of Object.keys(args)) {
    if (!allowed.includes(key)) issues.push(`Unbekanntes Feld: ${key}`);
  }
}

function normalizeSymbol(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const symbol = value.trim().toUpperCase();
  return SYMBOL_PATTERN.test(symbol) ? symbol : null;
}

export function isValidInterval(value: unknown): value is string {
  if (typeof value !== "string" || !INTERVAL_PATTERN.test(value)) return false;
  if (value === "D" || value === "W" || value === "M") return true;
  const minutes = Number(value);
  return Number.isInteger(minutes) && minutes >= 1 && minutes <= 1440;
}

function positiveDecimal(value: string, pattern: RegExp): boolean {
  return pattern.test(value) && /[1-9]/.test(value);
}

function validateQuote(args: Record<string, unknown>): ValidationResult {
  const issues: string[] = [];
  unknownKeys(args, ["symbol"], issues);
  const symbol = normalizeSymbol(args.symbol);
  if (!symbol) issues.push("symbol muss ein gültiges Tickersymbol sein.");
  if (issues.length) return failed(issues);
  return { ok: true, value: { symbol: symbol! } };
}

function validateBars(args: Record<string, unknown>): ValidationResult {
  const issues: string[] = [];
  unknownKeys(args, ["symbol", "interval", "limit"], issues);
  const symbol = normalizeSymbol(args.symbol);
  if (!symbol) issues.push("symbol muss ein gültiges Tickersymbol sein.");
  let interval = "D";
  if (args.interval !== undefined) {
    if (!isValidInterval(args.interval))
      issues.push("interval muss D, W, M oder eine Minutenangabe 1–1440 sein.");
    else interval = args.interval;
  }
  let limit = 60;
  if (args.limit !== undefined) {
    if (!isIntegerInRange(args.limit, 1, 200))
      issues.push("limit muss eine ganze Zahl von 1 bis 200 sein.");
    else limit = args.limit;
  }
  if (issues.length) return failed(issues);
  return { ok: true, value: { symbol: symbol!, interval, limit } };
}

function validateNoArguments(args: Record<string, unknown>): ValidationResult {
  const issues: string[] = [];
  unknownKeys(args, [], issues);
  if (issues.length) return failed(issues);
  return { ok: true, value: {} };
}

function validateDraftOrder(args: Record<string, unknown>): ValidationResult {
  const issues: string[] = [];
  unknownKeys(
    args,
    [
      "symbol",
      "side",
      "orderType",
      "quantity",
      "limitPrice",
      "stopPrice",
      "timeInForce",
      "rationale",
    ],
    issues,
  );

  const symbol = normalizeSymbol(args.symbol);
  if (!symbol) issues.push("symbol muss ein gültiges Tickersymbol sein.");

  let side: "buy" | "sell" = "buy";
  if (args.side === "buy" || args.side === "sell") side = args.side;
  else issues.push("side muss buy oder sell sein.");

  let orderType: "market" | "limit" | "stop" = "market";
  if (
    args.orderType === "market" ||
    args.orderType === "limit" ||
    args.orderType === "stop"
  )
    orderType = args.orderType;
  else issues.push("orderType muss market, limit oder stop sein.");

  let quantity = "";
  if (
    typeof args.quantity !== "string" ||
    !positiveDecimal(args.quantity.trim(), QUANTITY_RE)
  )
    issues.push(
      "quantity muss ein positiver Dezimalstring mit höchstens 6 Nachkommastellen sein.",
    );
  else quantity = args.quantity.trim();

  if (args.timeInForce !== undefined && args.timeInForce !== "day")
    issues.push("timeInForce darf nur day sein.");

  const limitRaw = args.limitPrice;
  const stopRaw = args.stopPrice;
  if (limitRaw !== undefined && typeof limitRaw !== "string")
    issues.push("limitPrice muss ein Dezimalstring sein.");
  if (stopRaw !== undefined && typeof stopRaw !== "string")
    issues.push("stopPrice muss ein Dezimalstring sein.");

  let limitPrice: string | undefined;
  let stopPrice: string | undefined;
  if (orderType === "limit") {
    const value = typeof limitRaw === "string" ? limitRaw.trim() : "";
    if (!positiveDecimal(value, PRICE_RE))
      issues.push(
        "limitPrice ist für Limit-Orders als positiver Dezimalstring erforderlich.",
      );
    else limitPrice = value;
    if (stopRaw !== undefined)
      issues.push("Eine Limit-Order darf keinen stopPrice enthalten.");
  } else if (orderType === "stop") {
    const value = typeof stopRaw === "string" ? stopRaw.trim() : "";
    if (!positiveDecimal(value, PRICE_RE))
      issues.push(
        "stopPrice ist für Stopp-Orders als positiver Dezimalstring erforderlich.",
      );
    else stopPrice = value;
    if (limitRaw !== undefined)
      issues.push("Eine Stopp-Order darf keinen limitPrice enthalten.");
  } else {
    if (limitRaw !== undefined || stopRaw !== undefined)
      issues.push(
        "Eine Market-Order darf keinen Limit- oder Stoppkurs enthalten.",
      );
  }

  let rationale: string | undefined;
  if (args.rationale !== undefined) {
    if (typeof args.rationale !== "string")
      issues.push("rationale muss Text sein.");
    else {
      const trimmed = args.rationale.trim();
      if (trimmed.length > 500)
        issues.push("rationale darf höchstens 500 Zeichen enthalten.");
      else if (trimmed) rationale = trimmed;
    }
  }

  if (issues.length) return failed(issues);
  const value: Record<string, unknown> = {
    symbol: symbol!,
    side,
    orderType,
    quantity,
    timeInForce: "day",
  };
  if (limitPrice !== undefined) value.limitPrice = limitPrice;
  if (stopPrice !== undefined) value.stopPrice = stopPrice;
  if (rationale !== undefined) value.rationale = rationale;
  return { ok: true, value };
}

export const TOOL_DEFINITIONS: readonly ToolDefinition[] = [
  {
    name: "market.quote.read",
    title: "Kurs abrufen",
    description:
      "Liest den aktuellen Geld-/Briefkurs und Kurs eines Symbols über die Markt-API. Schreibgeschützt; nicht freigegebene Aufrufe werden abgewiesen.",
    access: "read",
    aiUsable: false,
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["symbol"],
      properties: {
        symbol: {
          type: "string",
          pattern: SYMBOL_HINT,
          description: "Tickersymbol, z. B. AAPL",
        },
      },
    },
    validate: validateQuote,
  },
  {
    name: "market.bars.read",
    title: "Kurshistorie lesen",
    description:
      "Liest die letzten Kerzen eines Symbols über die Markt-API. Höchstens 200 Kerzen, schreibgeschützt.",
    access: "read",
    aiUsable: false,
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["symbol"],
      properties: {
        symbol: {
          type: "string",
          pattern: SYMBOL_HINT,
          description: "Tickersymbol, z. B. AAPL",
        },
        interval: {
          type: "string",
          default: "D",
          pattern: "^(?:[1-9][0-9]{0,3}|D|W|M)$",
          description: "Minuten als String oder D, W, M. Standard: D",
        },
        limit: {
          type: "integer",
          minimum: 1,
          maximum: 200,
          default: 60,
          description: "Anzahl der letzten Kerzen",
        },
      },
    },
    validate: validateBars,
  },
  {
    name: "finance.summary.read",
    title: "Depotübersicht lesen",
    description:
      "Liest die im Finance-Modul freigegebene Übersicht aus Wert, Tagesergebnis und Positionen. Keine Buchungen, keine Orders, schreibgeschützt.",
    access: "read",
    aiUsable: false,
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {},
    },
    validate: validateNoArguments,
  },
  {
    name: "assistant.approvals.read",
    title: "Freigaben lesen",
    description:
      "Liest die letzten Freigabevorschläge dieses Eigentümers. Schreibgeschützt und auf die eigene Instanz begrenzt.",
    access: "read",
    aiUsable: false,
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {},
    },
    validate: validateNoArguments,
  },
  {
    name: "paper_order.draft",
    title: "Papier-Orderentwurf vorschlagen",
    description:
      "Erzeugt ausschließlich einen unverbindlichen Papier-Orderentwurf als Freigabevorschlag. Führt niemals eine Order oder Simulation aus; die Übergabe an die Paper-Simulation erfordert eine Einzelfreigabe.",
    access: "draft",
    aiUsable: true,
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["symbol", "side", "orderType", "quantity"],
      properties: {
        symbol: {
          type: "string",
          pattern: SYMBOL_HINT,
          description: "Tickersymbol, z. B. AAPL",
        },
        side: {
          type: "string",
          enum: ["buy", "sell"],
          description: "Kauf oder Verkauf",
        },
        orderType: {
          type: "string",
          enum: ["market", "limit", "stop"],
          description: "Orderart; Bracket und Live-Orders sind nicht zulässig",
        },
        quantity: {
          type: "string",
          pattern: QUANTITY_PATTERN,
          description: "Positive Stückzahl als Dezimalstring",
        },
        limitPrice: {
          type: "string",
          pattern: PRICE_PATTERN,
          description: "Limitpreis als Dezimalstring, nur bei orderType=limit",
        },
        stopPrice: {
          type: "string",
          pattern: PRICE_PATTERN,
          description: "Stoppkurs als Dezimalstring, nur bei orderType=stop",
        },
        timeInForce: {
          type: "string",
          enum: ["day"],
          default: "day",
          description: "Nur day",
        },
        rationale: {
          type: "string",
          maxLength: 500,
          description: "Kurze Begründung; kein Geheimnis und keine Kontodaten",
        },
      },
    },
    validate: validateDraftOrder,
  },
];

export function getTool(name: string): ToolDefinition | null {
  return TOOL_DEFINITIONS.find((tool) => tool.name === name) ?? null;
}

export function publicToolInfo(tool: ToolDefinition): ToolInfo {
  return {
    name: tool.name,
    title: tool.title,
    description: tool.description,
    access: tool.access,
    aiUsable: tool.aiUsable,
    inputSchema: tool.inputSchema,
  };
}

export function validateToolArguments(
  name: string,
  raw: unknown,
): ValidationResult {
  const tool = getTool(name);
  if (!tool) return failed(["Unbekanntes Werkzeug."]);
  if (!isRecord(raw)) return failed(["Argumente müssen ein JSON-Objekt sein."]);
  return tool.validate(raw);
}

export function isOpenWorldTool(name: string): boolean {
  return (
    name === "market.quote.read" ||
    name === "market.bars.read" ||
    name === "finance.summary.read"
  );
}

export function summarizeOrderParameters(
  parameters: Record<string, unknown>,
): AuditDetail {
  const detail: AuditDetail = {};
  if (typeof parameters.symbol === "string") detail.symbol = parameters.symbol;
  if (typeof parameters.side === "string") detail.side = parameters.side;
  if (typeof parameters.orderType === "string")
    detail.orderType = parameters.orderType;
  if (typeof parameters.quantity === "string")
    detail.quantity = parameters.quantity;
  if (typeof parameters.timeInForce === "string")
    detail.timeInForce = parameters.timeInForce;
  if (typeof parameters.limitPrice === "string")
    detail.limitPrice = parameters.limitPrice;
  if (typeof parameters.stopPrice === "string")
    detail.stopPrice = parameters.stopPrice;
  if (typeof parameters.rationale === "string")
    detail.rationaleChars = parameters.rationale.length;
  return detail;
}

const INTERNAL_READ_PATHS = new Set([
  "/api/market/quote",
  "/api/market/bars",
  "/api/finance/summary",
]);

async function readInternalJson(
  ctx: Context,
  path: string,
  maxBytes: number,
): Promise<ToolExecution> {
  // Kein Netzwerk-Fallback: ohne ctx.readInternal wird der Abruf geschlossen
  // abgelehnt. Die Shell whitelistet die internen Ziele in readInternal.
  const readInternal = ctx.readInternal;
  if (typeof readInternal !== "function")
    return {
      ok: false,
      code: "internal_unavailable",
      message: "Interner Datenzugriff ist in dieser Umgebung nicht verfügbar.",
    };
  let target: URL;
  try {
    target = new URL(path, ctx.url.origin);
  } catch {
    return {
      ok: false,
      code: "upstream_invalid",
      message: "Interner Datenpfad ist ungültig.",
    };
  }
  if (
    target.origin !== ctx.url.origin ||
    !INTERNAL_READ_PATHS.has(target.pathname)
  )
    return {
      ok: false,
      code: "upstream_invalid",
      message:
        "Interner Datenabruf darf nur freigegebene Modulpfade verwenden.",
    };
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new Error("timeout"));
    }, 8000);
  });
  const work = (async (): Promise<ToolExecution> => {
    const response = await readInternal(target, controller.signal);
    if (response.status === 404)
      return {
        ok: false,
        code: "upstream_not_found",
        message: "Der Datenendpunkt ist nicht verfügbar (HTTP 404).",
      };
    if (!response.ok)
      return {
        ok: false,
        code: "upstream_unavailable",
        message: `Der Datenendpunkt antwortet nicht (HTTP ${response.status}).`,
      };
    if (
      !response.headers
        .get("content-type")
        ?.toLowerCase()
        .includes("application/json")
    )
      return {
        ok: false,
        code: "upstream_invalid",
        message: "Der Datenendpunkt liefert kein JSON.",
      };
    const text = await response.text();
    if (new TextEncoder().encode(text).byteLength > maxBytes)
      return {
        ok: false,
        code: "upstream_too_large",
        message: "Die Antwort des Datenendpunkts ist zu groß.",
      };
    let parsed: unknown;
    try {
      parsed = JSON.parse(text) as unknown;
    } catch {
      return {
        ok: false,
        code: "upstream_invalid",
        message: "Der Datenendpunkt liefert ungültiges JSON.",
      };
    }
    if (!isRecord(parsed))
      return {
        ok: false,
        code: "upstream_invalid",
        message: "Der Datenendpunkt liefert ein unerwartetes Format.",
      };
    return { ok: true, data: parsed };
  })();
  try {
    return await Promise.race([work, timeout]);
  } catch {
    return {
      ok: false,
      code: "upstream_unavailable",
      message: "Der interne Datenabruf ist fehlgeschlagen.",
    };
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

function looseQuoteNumber(value: unknown): number | null | undefined {
  if (value === null || value === undefined) return null;
  if (isFiniteNumber(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

function sanitizeQuoteBookPayload(raw: unknown): Record<string, unknown> | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  const issue =
    o.issue === "missing" ||
    o.issue === "crossed" ||
    o.issue === "implausible_spread" ||
    o.issue === null
      ? o.issue
      : null;
  const numberOrNull = (value: unknown): number | null =>
    looseQuoteNumber(value) ?? null;
  return {
    rawBid: numberOrNull(o.rawBid),
    rawAsk: numberOrNull(o.rawAsk),
    spread: numberOrNull(o.spread),
    spreadPercent: numberOrNull(o.spreadPercent),
    issue,
  };
}

function sanitizeQuote(data: Record<string, unknown>): ToolExecution {
  const bid = looseQuoteNumber(data.bid);
  const ask = looseQuoteNumber(data.ask);
  if (
    typeof data.symbol !== "string" ||
    bid === undefined ||
    ask === undefined ||
    !isFiniteNumber(data.price) ||
    !isFiniteNumber(data.time) ||
    typeof data.feed !== "string" ||
    typeof data.delayed !== "boolean" ||
    typeof data.currency !== "string"
  )
    return {
      ok: false,
      code: "upstream_invalid",
      message: "Kursdaten entsprechen nicht dem vereinbarten Format.",
    };
  const book = sanitizeQuoteBookPayload(data.book);
  return {
    ok: true,
    data: {
      symbol: data.symbol.slice(0, 40),
      bid,
      ask,
      price: data.price,
      time: data.time,
      feed: data.feed.slice(0, 80),
      delayed: data.delayed,
      currency: data.currency.slice(0, 12),
      book,
    },
  };
}

function sanitizeSeries(
  data: Record<string, unknown>,
  limit: number,
): ToolExecution {
  if (
    typeof data.symbol !== "string" ||
    typeof data.feed !== "string" ||
    typeof data.currency !== "string" ||
    typeof data.delayed !== "boolean" ||
    !Array.isArray(data.bars)
  )
    return {
      ok: false,
      code: "upstream_invalid",
      message: "Kurshistorie entspricht nicht dem vereinbarten Format.",
    };
  const bars: Record<string, number>[] = [];
  for (const entry of data.bars) {
    if (
      !isRecord(entry) ||
      !isFiniteNumber(entry.time) ||
      !isFiniteNumber(entry.open) ||
      !isFiniteNumber(entry.high) ||
      !isFiniteNumber(entry.low) ||
      !isFiniteNumber(entry.close) ||
      !isFiniteNumber(entry.volume)
    )
      return {
        ok: false,
        code: "upstream_invalid",
        message: "Kurshistorie enthält ungültige Kerzen.",
      };
    bars.push({
      time: entry.time,
      open: entry.open,
      high: entry.high,
      low: entry.low,
      close: entry.close,
      volume: entry.volume,
    });
  }
  const totalBars = bars.length;
  return {
    ok: true,
    data: {
      symbol: data.symbol.slice(0, 40),
      feed: data.feed.slice(0, 80),
      currency: data.currency.slice(0, 12),
      delayed: data.delayed,
      bars: bars.slice(-limit),
      totalBars,
      truncated: totalBars > limit,
    },
  };
}

function sanitizeSummary(data: Record<string, unknown>): ToolExecution {
  if (
    !("value" in data) ||
    !(data.value === null || isFiniteNumber(data.value)) ||
    !("day" in data) ||
    !(data.day === null || isFiniteNumber(data.day)) ||
    typeof data.currency !== "string" ||
    !Array.isArray(data.positions)
  )
    return {
      ok: false,
      code: "upstream_invalid",
      message: "Depotübersicht entspricht nicht dem vereinbarten Format.",
    };
  const positions: { symbol: string; quantity: number }[] = [];
  for (const entry of data.positions) {
    if (
      !isRecord(entry) ||
      typeof entry.symbol !== "string" ||
      !isFiniteNumber(entry.quantity)
    )
      return {
        ok: false,
        code: "upstream_invalid",
        message: "Depotübersicht enthält ungültige Positionen.",
      };
    if (positions.length < 500)
      positions.push({
        symbol: entry.symbol.slice(0, 40),
        quantity: entry.quantity,
      });
  }
  return {
    ok: true,
    data: {
      value: data.value,
      day: data.day,
      currency: data.currency.slice(0, 12),
      positions,
      truncated: data.positions.length > positions.length,
      totalPositions: data.positions.length,
    },
  };
}

export async function executeReadTool(
  ctx: Context,
  owner: string,
  toolName: string,
  args: Record<string, unknown>,
  now: number,
): Promise<ToolExecution> {
  const tool = getTool(toolName);
  if (!tool || tool.access !== "read")
    return {
      ok: false,
      code: "invalid_tool",
      message: "Werkzeug ist kein lesendes Werkzeug.",
    };

  let result: ToolExecution;
  switch (toolName) {
    case "market.quote.read": {
      const symbol = normalizeSymbol(args.symbol);
      if (!symbol) {
        result = {
          ok: false,
          code: "invalid_parameters",
          message: "Symbol ist ungültig.",
        };
        break;
      }
      const response = await readInternalJson(
        ctx,
        `/api/market/quote?symbol=${encodeURIComponent(symbol)}`,
        131072,
      );
      result = response.ok ? sanitizeQuote(response.data) : response;
      break;
    }
    case "market.bars.read": {
      const symbol = normalizeSymbol(args.symbol);
      const limit = isIntegerInRange(args.limit, 1, 200) ? args.limit : 60;
      const interval =
        isValidInterval(args.interval) && typeof args.interval === "string"
          ? args.interval
          : "D";
      if (!symbol) {
        result = {
          ok: false,
          code: "invalid_parameters",
          message: "Symbol ist ungültig.",
        };
        break;
      }
      const query = new URLSearchParams({ symbol, interval }).toString();
      const response = await readInternalJson(
        ctx,
        `/api/market/bars?${query}`,
        524288,
      );
      result = response.ok ? sanitizeSeries(response.data, limit) : response;
      break;
    }
    case "finance.summary.read": {
      const response = await readInternalJson(
        ctx,
        "/api/finance/summary",
        524288,
      );
      result = response.ok ? sanitizeSummary(response.data) : response;
      break;
    }
    case "assistant.approvals.read": {
      const rows = await ctx.db
        .prepare(
          `SELECT ${APPROVAL_COLUMNS} FROM ${APPROVAL_FROM}
           WHERE a.owner = ? ORDER BY a.created_at DESC LIMIT 50`,
        )
        .bind(owner)
        .all<ApprovalRow>();
      result = {
        ok: true,
        data: {
          items: rows.results.map((row) => toApprovalView(row, now)),
          now,
        },
      };
      break;
    }
    default:
      result = {
        ok: false,
        code: "invalid_tool",
        message: "Werkzeug ist nicht verfügbar.",
      };
  }
  if (!result.ok) return result;
  const size = new TextEncoder().encode(JSON.stringify(result.data)).byteLength;
  if (size > MAX_MCP_TOOL_RESULT_BYTES)
    return {
      ok: false,
      code: "result_too_large",
      message: "Das Werkzeugergebnis überschreitet das Größenlimit.",
    };
  return result;
}
