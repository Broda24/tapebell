import type { Context } from "../context";
import {
  envValue,
  finiteNumber,
  parseTime,
  positiveInteger,
  SYMBOL_PATTERN,
} from "./http";
import { asRecord, configuredSource } from "./research";
import type { Gap } from "./types";

export type UniverseEntry = {
  symbol: string;
  name: string | null;
  sector: string | null;
};

export type UniverseBatchInfo = {
  offset: number;
  cursor: string | null;
  batchSize: number;
  loaded: number;
  nextOffset: number | null;
  nextCursor: string | null;
  total: number | null;
  done: boolean;
};

export type UniverseResult = {
  entries: UniverseEntry[];
  source: string;
  name: string;
  configured: boolean;
  asOf: number | null;
  total: number;
  totalKnown: boolean;
  complete: boolean;
  gaps: Gap[];
  gapCode: Gap["code"] | null;
};

export type UniverseBatchResult = {
  entries: UniverseEntry[];
  source: string;
  name: string;
  configured: boolean;
  asOf: number | null;
  total: number | null;
  gaps: Gap[];
  gapCode: Gap["code"] | null;
  batch: UniverseBatchInfo;
};

export function universeLimit(ctx: Context): number {
  return positiveInteger(ctx.env.INSIGHTS_UNIVERSE_LIMIT, 5000, 1, 20_000);
}

export function dashboardUniverseLimit(ctx: Context): number {
  return positiveInteger(ctx.env.INSIGHTS_DASHBOARD_UNIVERSE_LIMIT, 50, 1, 200);
}

export function heatmapUniverseLimit(ctx: Context): number {
  return positiveInteger(ctx.env.INSIGHTS_HEATMAP_UNIVERSE_LIMIT, 250, 1, 1000);
}

function text(value: unknown, max = 500): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, max) : null;
}

function normalizeEntry(item: unknown): {
  entry: UniverseEntry | null;
  skipped: boolean;
} {
  const rec = typeof item === "string" ? { symbol: item } : asRecord(item);
  if (!rec) return { entry: null, skipped: true };
  const symbol = text(rec.symbol ?? rec.ticker, 31)?.toUpperCase() ?? null;
  if (!symbol || !SYMBOL_PATTERN.test(symbol)) {
    return { entry: null, skipped: true };
  }
  return {
    entry: {
      symbol,
      name: text(rec.name ?? rec.shortName ?? rec.longName, 120),
      sector: text(rec.sector, 80),
    },
    skipped: false,
  };
}

function normalizeEntries(raw: unknown[]): {
  entries: UniverseEntry[];
  skipped: number;
  duplicates: number;
} {
  const entries: UniverseEntry[] = [];
  const seen = new Set<string>();
  let skipped = 0;
  let duplicates = 0;
  for (const item of raw) {
    const normalized = normalizeEntry(item);
    if (!normalized.entry) {
      skipped += 1;
      continue;
    }
    if (seen.has(normalized.entry.symbol)) {
      duplicates += 1;
      continue;
    }
    seen.add(normalized.entry.symbol);
    entries.push(normalized.entry);
  }
  return { entries, skipped, duplicates };
}

function payloadItems(parsed: unknown): {
  raw: unknown[] | null;
  record: Record<string, unknown> | null;
} {
  if (Array.isArray(parsed)) return { raw: parsed, record: null };
  const record = asRecord(parsed);
  if (!record) return { raw: null, record: null };
  const raw = Array.isArray(record.universe)
    ? record.universe
    : Array.isArray(record.symbols)
      ? record.symbols
      : Array.isArray(record.items)
        ? record.items
        : Array.isArray(record.results)
          ? record.results
          : null;
  return { raw, record };
}

function recordGaps(record: Record<string, unknown> | null): Gap[] {
  const raw = record?.gaps;
  if (!Array.isArray(raw)) return [];
  const gaps: Gap[] = [];
  for (const item of raw.slice(0, 20)) {
    const message =
      typeof item === "string"
        ? item
        : (() => {
            const rec = asRecord(item);
            return rec ? text(rec.message ?? rec.msg, 300) : null;
          })();
    if (message) gaps.push({ area: "universe", code: "partial", message });
  }
  return gaps;
}

function mergeGaps(target: Gap[], incoming: Gap[]): void {
  for (const gap of incoming) {
    const existing = target.find(
      (item) =>
        item.area === gap.area &&
        item.code === gap.code &&
        item.message === gap.message,
    );
    if (existing) {
      if (gap.symbols?.length) {
        const merged = new Set([...(existing.symbols ?? []), ...gap.symbols]);
        existing.symbols = [...merged].slice(0, 80);
      }
    } else if (target.length < 80) {
      target.push(gap);
    }
  }
}

type EnvUniverse = {
  entries: UniverseEntry[];
  total: number;
  gaps: Gap[];
};

function envUniverse(ctx: Context): EnvUniverse {
  const gaps: Gap[] = [];
  const rawSymbols = envValue(ctx, "INSIGHTS_UNIVERSE") ?? "";
  const sectors: Record<string, string> = {};
  const rawSectors = envValue(ctx, "INSIGHTS_SECTORS");
  if (rawSectors) {
    try {
      const parsed = JSON.parse(rawSectors) as unknown;
      const rec = asRecord(parsed);
      if (rec) {
        for (const [key, value] of Object.entries(rec)) {
          const sector = text(value, 80);
          if (sector) sectors[key.trim().toUpperCase()] = sector;
        }
      } else {
        gaps.push({
          area: "universe",
          code: "partial",
          message:
            "INSIGHTS_SECTORS ist kein JSON-Objekt; Sektoren bleiben unbekannt.",
        });
      }
    } catch {
      gaps.push({
        area: "universe",
        code: "partial",
        message:
          "INSIGHTS_SECTORS ist ungültiges JSON; Sektoren bleiben unbekannt.",
      });
    }
  }
  const entries: UniverseEntry[] = [];
  const seen = new Set<string>();
  let invalid = 0;
  for (const part of rawSymbols.split(",")) {
    const symbol = part.trim().toUpperCase();
    if (!symbol) continue;
    if (!SYMBOL_PATTERN.test(symbol)) {
      invalid += 1;
      continue;
    }
    if (seen.has(symbol)) continue;
    seen.add(symbol);
    entries.push({ symbol, name: null, sector: sectors[symbol] ?? null });
  }
  if (invalid) {
    gaps.push({
      area: "universe",
      code: "partial",
      message: `${invalid} ungültige Symbole in INSIGHTS_UNIVERSE wurden ausgelassen.`,
    });
  }
  return { entries, total: entries.length, gaps };
}

function emptyBatch(
  info: Omit<UniverseBatchInfo, "nextOffset" | "nextCursor" | "done" | "total">,
  total: number | null = null,
): UniverseBatchInfo {
  return { ...info, nextOffset: null, nextCursor: null, total, done: true };
}

/**
 * Load one page of the configured universe. URL sources may implement offset/
 * limit/cursor pagination; sources that ignore the parameters are paged
 * locally from their returned list. All responses are bounded and capped by
 * maxTotal; omitted symbols are reported as gaps, never silently dropped.
 */
export async function loadUniverseBatch(
  ctx: Context,
  options: {
    offset?: number;
    cursor?: string | null;
    limit: number;
    maxTotal: number;
  },
): Promise<UniverseBatchResult> {
  const limit = Math.max(1, Math.min(100, Math.trunc(options.limit)));
  const offset = Math.max(0, Math.trunc(options.offset ?? 0));
  const cursor =
    typeof options.cursor === "string" && options.cursor.trim()
      ? options.cursor.trim().slice(0, 300)
      : null;
  const maxTotal = Math.max(1, Math.trunc(options.maxTotal));
  const baseInfo = {
    offset,
    cursor,
    batchSize: limit,
    loaded: 0,
  };
  const configuredName =
    envValue(ctx, "INSIGHTS_UNIVERSE_NAME") ?? "Marktuniversum";

  if (envValue(ctx, "INSIGHTS_UNIVERSE_URL")) {
    const params: Record<string, string> = {
      offset: String(offset),
      limit: String(limit),
    };
    if (cursor) params.cursor = cursor;
    const fetched = await configuredSource(
      ctx,
      "INSIGHTS_UNIVERSE_URL",
      ["INSIGHTS_UNIVERSE_TOKEN"],
      params,
      9000,
    );
    if (!fetched.ok) {
      const message = `Universumsquelle: ${fetched.message}`;
      const code = fetched.configured
        ? (fetched.code as Gap["code"])
        : "unconfigured";
      return {
        entries: [],
        source: "INSIGHTS_UNIVERSE_URL",
        name: configuredName,
        configured: true,
        asOf: null,
        total: null,
        gaps: [{ area: "universe", code, message }],
        gapCode: code,
        batch: emptyBatch({ ...baseInfo, batchSize: limit }, null),
      };
    }
    const { raw, record } = payloadItems(fetched.data);
    if (!raw) {
      const message =
        "Universumsquelle liefert kein erwartetes Format (universe/symbols/items).";
      return {
        entries: [],
        source: "INSIGHTS_UNIVERSE_URL",
        name: configuredName,
        configured: true,
        asOf: null,
        total: null,
        gaps: [{ area: "universe", code: "invalid_response", message }],
        gapCode: "invalid_response",
        batch: emptyBatch({ ...baseInfo, batchSize: limit }, null),
      };
    }
    const gaps: Gap[] = recordGaps(record);
    const { entries: normalized, skipped, duplicates } = normalizeEntries(raw);
    if (skipped || duplicates) {
      gaps.push({
        area: "universe",
        code: "partial",
        message: `${skipped} ungültige und ${duplicates} doppelte Universumseinträge wurden ausgelassen.`,
      });
    }
    const source = text(record?.source, 120) ?? "INSIGHTS_UNIVERSE_URL";
    const name =
      configuredName !== "Marktuniversum"
        ? configuredName
        : (text(record?.name, 80) ?? "Marktuniversum");
    const asOf = (record && parseTime(record.asOf)) ?? fetched.fetchedAt;

    const nextCursorRaw = record?.nextCursor ?? record?.next_cursor ?? null;
    let nextCursor =
      nextCursorRaw === null ||
      nextCursorRaw === undefined ||
      nextCursorRaw === ""
        ? null
        : String(nextCursorRaw).slice(0, 300);
    const nextOffsetRaw = finiteNumber(
      record?.nextOffset ?? record?.next_offset,
    );
    let nextOffset =
      nextOffsetRaw !== null && nextOffsetRaw >= 0
        ? Math.floor(nextOffsetRaw)
        : null;
    const totalRaw = finiteNumber(record?.total ?? record?.count);
    const sourceTotal =
      totalRaw !== null && totalRaw >= 0 ? Math.floor(totalRaw) : null;
    const hasMoreRaw = record?.hasMore ?? record?.has_more;
    const hasMore = typeof hasMoreRaw === "boolean" ? hasMoreRaw : null;
    const hasPagingMeta =
      nextCursor !== null ||
      nextOffset !== null ||
      hasMore !== null ||
      sourceTotal !== null;

    let page: UniverseEntry[];
    let total: number | null;
    if (hasPagingMeta && normalized.length > limit) {
      // Never evaluate more symbols than the caller asked for (batch capacity).
      // Keep the first `limit` entries and continue by offset, not by a cursor
      // that could skip the remainder of an overfull response.
      total = sourceTotal;
      nextCursor = null;
      if (
        offset > 0 &&
        sourceTotal !== null &&
        normalized.length >= sourceTotal
      ) {
        // Complete list despite offset/total metadata: page locally.
        page = normalized.slice(offset, offset + limit);
        const end = offset + page.length;
        nextOffset = end < sourceTotal ? end : null;
        gaps.push({
          area: "universe",
          code: "partial",
          message:
            "Universumsquelle lieferte trotz offset die Gesamtliste; wird lokal seitenweise weiterverarbeitet.",
        });
      } else {
        page = normalized.slice(0, limit);
        nextOffset = offset + page.length;
        if (
          hasMore === false ||
          (sourceTotal !== null && nextOffset >= sourceTotal)
        ) {
          nextOffset = null;
        }
        gaps.push({
          area: "universe",
          code: "partial",
          message: `Universumsquelle lieferte mehr als ${limit} Einträge; Batch wurde auf die tatsächliche Kapazität begrenzt und wird per offset fortgesetzt.`,
        });
      }
    } else if (hasPagingMeta) {
      // The source honours offset/limit/cursor and returned one page.
      page = normalized;
      total = sourceTotal;
      if (nextOffset === null && nextCursor === null) {
        if (hasMore === true) {
          if (page.length > 0) nextOffset = offset + page.length;
          else {
            gaps.push({
              area: "universe",
              code: "partial",
              message:
                "Universumsquelle meldet hasMore, liefert aber keine Einträge; Pagination wurde beendet.",
            });
          }
        } else if (hasMore === false) {
          nextOffset = null;
        } else if (sourceTotal !== null) {
          nextOffset =
            offset + page.length < sourceTotal ? offset + page.length : null;
        } else if (page.length >= limit) {
          nextOffset = offset + page.length;
        }
      }
    } else {
      // The source ignored pagination and returned its list; page locally.
      total = normalized.length;
      page = normalized.slice(offset, offset + limit);
      const end = offset + page.length;
      nextOffset = end < normalized.length ? end : null;
      nextCursor = null;
    }

    // Stop on non-progressing pagination to avoid loops; report the gap.
    const stalledOffset = nextOffset !== null && nextOffset <= offset;
    const stalledCursor =
      nextOffset === null && nextCursor !== null && nextCursor === cursor;
    if (stalledOffset || stalledCursor) {
      gaps.push({
        area: "universe",
        code: "partial",
        message:
          "Universumsquelle lieferte keinen Fortschritt in der Pagination; Lesen wurde beendet.",
      });
      nextOffset = null;
      nextCursor = null;
    }

    // Overall universe cap: stop cleanly and report omitted entries.
    if (offset >= maxTotal) {
      gaps.push({
        area: "universe",
        code: "omitted",
        message: `Universum ist auf ${maxTotal} Titel begrenzt (Limit dieser Ansicht bzw. INSIGHTS_UNIVERSE_LIMIT); weitere Titel werden nicht geprüft.`,
      });
      return {
        entries: [],
        source,
        name,
        configured: true,
        asOf,
        total,
        gaps,
        gapCode: null,
        batch: emptyBatch({ ...baseInfo, batchSize: limit }, total),
      };
    }
    const remaining = Math.max(0, maxTotal - offset);
    let capped = false;
    if (page.length > remaining) {
      page = page.slice(0, remaining);
      capped = true;
    }
    const hadMore = capped || nextOffset !== null || nextCursor !== null;
    const reachedCap =
      capped ||
      offset + page.length >= maxTotal ||
      (nextOffset !== null && nextOffset >= maxTotal);
    if (reachedCap && total !== null && total > maxTotal) {
      gaps.push({
        area: "universe",
        code: "omitted",
        message: `Universum meldet ${total} Titel, wird aber bei ${maxTotal} Titeln begrenzt (Limit dieser Ansicht bzw. INSIGHTS_UNIVERSE_LIMIT); ${Math.max(0, total - maxTotal)} Titel bleiben ungeprüft.`,
      });
    } else if (reachedCap && total === null && hadMore) {
      gaps.push({
        area: "universe",
        code: "omitted",
        message: `Weitere Universumstitel bleiben ungeprüft: Limit von ${maxTotal} Titeln erreicht (Limit dieser Ansicht bzw. INSIGHTS_UNIVERSE_LIMIT); die Gesamtzahl ist unbekannt.`,
      });
    }
    if (reachedCap) {
      nextOffset = null;
      nextCursor = null;
    }
    const done = nextOffset === null && nextCursor === null;
    if (page.length === 0 && !done) {
      gaps.push({
        area: "universe",
        code: "partial",
        message:
          "Universumsquelle lieferte eine leere Seite trotz weiterer Pagination; Lesen wurde beendet.",
      });
      nextOffset = null;
      nextCursor = null;
    }
    return {
      entries: page,
      source,
      name,
      configured: true,
      asOf,
      total,
      gaps,
      gapCode: null,
      batch: {
        offset,
        cursor,
        batchSize: limit,
        loaded: page.length,
        nextOffset,
        nextCursor: done ? null : nextCursor,
        total,
        done: nextOffset === null && nextCursor === null,
      },
    };
  }

  const rawSymbols = envValue(ctx, "INSIGHTS_UNIVERSE");
  if (!rawSymbols) {
    return {
      entries: [],
      source: "Konfiguration",
      name: configuredName,
      configured: false,
      asOf: null,
      total: null,
      gaps: [
        {
          area: "universe",
          code: "unconfigured",
          message:
            "Kein Marktuniversum konfiguriert (INSIGHTS_UNIVERSE oder INSIGHTS_UNIVERSE_URL).",
        },
      ],
      gapCode: "unconfigured",
      batch: emptyBatch({ ...baseInfo, batchSize: limit }, null),
    };
  }

  const parsed = envUniverse(ctx);
  const gaps = [...parsed.gaps];
  const available = parsed.entries.slice(0, maxTotal);
  if (parsed.total > maxTotal) {
    gaps.push({
      area: "universe",
      code: "omitted",
      message: `INSIGHTS_UNIVERSE enthält ${parsed.total} gültige Symbole, wird aber bei ${maxTotal} Titeln begrenzt (Limit dieser Ansicht bzw. INSIGHTS_UNIVERSE_LIMIT); ${parsed.total - maxTotal} Titel bleiben ungeprüft.`,
    });
  }
  if (offset >= available.length) {
    if (available.length === 0 && offset === 0) {
      gaps.push({
        area: "universe",
        code: "partial",
        message: "INSIGHTS_UNIVERSE enthält keine gültigen Symbole.",
      });
    }
    return {
      entries: [],
      source: "Konfiguration (INSIGHTS_UNIVERSE)",
      name: configuredName,
      configured: true,
      asOf: null,
      total: parsed.total,
      gaps,
      gapCode: null,
      batch: emptyBatch({ ...baseInfo, batchSize: limit }, parsed.total),
    };
  }
  const page = available.slice(offset, offset + limit);
  const end = offset + page.length;
  const nextOffset = end < available.length ? end : null;
  const missingSectorSymbols = page
    .filter((entry) => !entry.sector)
    .map((entry) => entry.symbol);
  if (missingSectorSymbols.length) {
    gaps.push({
      area: "universe",
      code: "partial",
      message: `Für ${missingSectorSymbols.length} von ${page.length} Symbolen in diesem Batch fehlt die Sektorzuordnung (INSIGHTS_SECTORS).`,
      symbols: missingSectorSymbols.slice(0, 60),
    });
  }
  return {
    entries: page,
    source: "Konfiguration (INSIGHTS_UNIVERSE)",
    name: configuredName,
    configured: true,
    asOf: null,
    total: parsed.total,
    gaps,
    gapCode: null,
    batch: {
      offset,
      cursor,
      batchSize: limit,
      loaded: page.length,
      nextOffset,
      nextCursor: null,
      total: parsed.total,
      done: nextOffset === null,
    },
  };
}

/**
 * Collect a bounded prefix of the configured universe for D00 breadth and the
 * D08 heatmap. The returned total is the full source count when known, so
 * callers can report partial coverage honestly instead of treating the prefix
 * as the whole market. Full-market scans use loadUniverseBatch in D09.
 */
export async function loadUniverse(
  ctx: Context,
  maxEntries: number,
): Promise<UniverseResult> {
  const limit = Math.max(1, Math.trunc(maxEntries));
  const first = await loadUniverseBatch(ctx, {
    offset: 0,
    limit: Math.min(100, limit),
    maxTotal: limit,
  });
  const entries = [...first.entries];
  const gaps: Gap[] = [];
  mergeGaps(gaps, first.gaps);
  let nextOffset = first.batch.nextOffset;
  let nextCursor = first.batch.nextCursor;
  let total = first.total;
  let totalKnown = total !== null;
  let done = first.batch.done;
  let pages = 1;
  let asOf = first.asOf;
  let source = first.source;
  let name = first.name;
  let configured = first.configured;
  while (!done && entries.length < limit && pages < 12) {
    const batch = await loadUniverseBatch(ctx, {
      offset: nextOffset ?? entries.length,
      cursor: nextCursor,
      limit: Math.min(100, limit - entries.length),
      maxTotal: limit,
    });
    mergeGaps(gaps, batch.gaps);
    if (batch.entries.length === 0) {
      done = true;
      break;
    }
    entries.push(...batch.entries);
    pages += 1;
    asOf = batch.asOf ?? asOf;
    source = batch.source;
    name = batch.name;
    configured = batch.configured;
    if (batch.total !== null) {
      total = batch.total;
      totalKnown = true;
    }
    nextOffset = batch.batch.nextOffset;
    nextCursor = batch.batch.nextCursor;
    done = batch.batch.done;
  }
  if (!done && entries.length >= limit) {
    if (total !== null && total > entries.length) {
      mergeGaps(gaps, [
        {
          area: "universe",
          code: "omitted",
          message: `Für diese Ansicht werden ${entries.length} von ${total} Universumtiteln geladen; der Screener prüft das vollständige Universum paginiert in kleinen Batches.`,
        },
      ]);
    } else if (total === null) {
      mergeGaps(gaps, [
        {
          area: "universe",
          code: "omitted",
          message: `Für diese Ansicht werden nur die ersten ${entries.length} Universumtitel geladen; die Gesamtzahl ist unbekannt. Der Screener prüft das Universum paginiert.`,
        },
      ]);
    }
  } else if (!done) {
    mergeGaps(gaps, [
      {
        area: "universe",
        code: "partial",
        message:
          "Universum konnte in diesem Aufruf nicht vollständig gelesen werden; weitere Seiten sind offen.",
      },
    ]);
  }
  const bounded = entries.slice(0, limit);
  const cappedWithUnknownTotal = gaps.some(
    (gap) =>
      gap.area === "universe" &&
      gap.code === "omitted" &&
      gap.message.includes("Gesamtzahl ist unbekannt"),
  );
  if (done && !totalKnown && !cappedWithUnknownTotal) {
    total = bounded.length;
    totalKnown = true;
  }
  const fullTotal = total ?? bounded.length;
  return {
    entries: bounded,
    source,
    name,
    configured,
    asOf,
    total: fullTotal,
    totalKnown,
    complete: done && totalKnown && fullTotal <= bounded.length,
    gaps,
    gapCode: first.gapCode,
  };
}
