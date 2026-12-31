import type { Context } from "../context";
import { positiveInteger, SYMBOL_PATTERN } from "./http";
import { fetchCalendar, fetchEarnings } from "./research";
import type {
  CalendarEvent,
  EarningsEvent,
  Gap,
  MarketEarningsBlock,
} from "./types";

export type MarketEarningsUniverse = {
  configured: boolean;
  complete?: boolean;
  gapCode?: Gap["code"] | null;
  entries: { symbol: string; name: string | null }[];
};

const NO_SOURCE_MESSAGE =
  "Für alle Earnings heute ist eine Kalenderquelle oder ein Marktuniversum nötig.";

export function localDateInZone(ms: number, zone: string): string {
  try {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: zone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date(ms));
  } catch {
    return new Date(ms).toISOString().slice(0, 10);
  }
}

function isTodayEvent(
  date: string | null,
  time: number | null,
  today: string,
  zone: string,
): boolean {
  if (date !== null) return date === today;
  return time !== null && localDateInZone(time, zone) === today;
}

function symbolFromTitle(title: string): string | null {
  const candidate = /^([A-Z][A-Z0-9.:-]{0,14})(?:\s|$|[:·-])/.exec(
    title.trim(),
  )?.[1];
  return candidate && SYMBOL_PATTERN.test(candidate) ? candidate : null;
}

function findUniverseMatch(
  title: string,
  name: string | null,
  universe: MarketEarningsUniverse,
): { symbol: string | null; name: string | null } {
  const probe = (name ?? title).trim().toLowerCase();
  if (probe) {
    const match = universe.entries.find((entry) => {
      if (!entry.name) return false;
      const candidate = entry.name.trim().toLowerCase();
      return candidate === probe || probe.startsWith(`${candidate} `);
    });
    if (match) return { symbol: match.symbol, name: match.name };
  }
  const symbolCandidate = symbolFromTitle(title);
  if (symbolCandidate) {
    const match = universe.entries.find(
      (entry) => entry.symbol === symbolCandidate,
    );
    return { symbol: symbolCandidate, name: match?.name ?? name };
  }
  return { symbol: null, name: name ?? null };
}

function calendarToEarnings(
  events: CalendarEvent[],
  today: string,
  zone: string,
  universe: MarketEarningsUniverse,
  fallbackSource: string,
): EarningsEvent[] {
  const result: EarningsEvent[] = [];
  const seen = new Set<string>();
  for (const event of events) {
    if (event.type !== "earnings") continue;
    if (!isTodayEvent(event.date, event.time, today, zone)) continue;
    const matched = event.symbol
      ? {
          symbol: event.symbol,
          name:
            universe.entries.find((entry) => entry.symbol === event.symbol)
              ?.name ??
            event.name ??
            null,
        }
      : findUniverseMatch(event.title, event.name ?? null, universe);
    const symbol = matched.symbol ?? "";
    const name =
      event.name ??
      matched.name ??
      (event.title.trim() && event.title.trim().toUpperCase() !== symbol
        ? event.title.trim()
        : null);
    const date =
      event.date ??
      (event.time !== null ? localDateInZone(event.time, zone) : today);
    const key = `${symbol}|${name ?? ""}|${date}|${event.time ?? event.session ?? ""}`;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push({
      symbol,
      name,
      date,
      time: event.time,
      session: event.session ?? "unknown",
      status: event.status,
      fiscalPeriod: event.period,
      epsEstimate: event.epsEstimate ?? event.estimate,
      epsActual: event.epsActual ?? event.actual,
      revenueEstimate: event.revenueEstimate ?? null,
      revenueActual: event.revenueActual ?? null,
      source: event.source || fallbackSource,
      updatedAt: event.updatedAt,
    });
  }
  return result;
}

async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  run: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  async function worker() {
    for (;;) {
      const index = next;
      next += 1;
      if (index >= items.length) return;
      results[index] = await run(items[index]!);
    }
  }
  await Promise.all(
    Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, () =>
      worker(),
    ),
  );
  return results;
}

function sortEvents(events: EarningsEvent[]): EarningsEvent[] {
  return events.sort((a, b) => {
    const at = a.time ?? (a.date ? Date.parse(`${a.date}T12:00:00Z`) : 0);
    const bt = b.time ?? (b.date ? Date.parse(`${b.date}T12:00:00Z`) : 0);
    return at - bt || a.symbol.localeCompare(b.symbol);
  });
}

/**
 * Market-wide earnings for today. Calendar first, then a bounded sweep over the
 * configured universe; otherwise report honestly that no source is configured.
 */
export async function buildMarketEarnings(
  ctx: Context,
  params: {
    now: number;
    zone: string;
    universe?: MarketEarningsUniverse;
  },
): Promise<MarketEarningsBlock> {
  const today = localDateInZone(params.now, params.zone);
  const universe: MarketEarningsUniverse = params.universe ?? {
    configured: false,
    entries: [],
  };
  const calendar = await fetchCalendar(ctx, today, today, ["earnings"], params.zone);
  if (calendar.configured && calendar.asOf !== null) {
    const events = sortEvents(
      calendarToEarnings(calendar.events, today, params.zone, universe, calendar.source),
    );
    return {
      date: today,
      events,
      source: calendar.source,
      configured: true,
      asOf: calendar.asOf,
      gaps: calendar.gaps.map((gap) => ({ ...gap, area: "earnings" })),
    };
  }

  const universeConfigured = universe.configured && universe.entries.length > 0;
  if (universeConfigured) {
    const limit = positiveInteger(
      ctx.env.INSIGHTS_MARKET_EARNINGS_SYMBOL_LIMIT,
      15,
      1,
      60,
    );
    const selected = universe.entries.slice(0, limit);
    const gaps: Gap[] =
      calendar.configured && calendar.asOf === null
        ? calendar.gaps.map((gap) => ({ ...gap, area: "earnings" }))
        : [];
    if (universe.entries.length > selected.length) {
      gaps.push({
        area: "earnings",
        code: "omitted",
        message: `Weitere ${universe.entries.length - selected.length} Universumssymbole überschreiten das Markt-Earnings-Limit von ${limit} und wurden für Earnings heute nicht geprüft.`,
        symbols: universe.entries.slice(limit, limit + 20).map((entry) => entry.symbol),
      });
    }
    if (universe.complete === false) {
      gaps.push({
        area: "earnings",
        code: "partial",
        message: "Das Marktuniversum wurde nur teilweise geladen.",
      });
    }
    const results = await mapWithConcurrency(selected, 3, async (entry) => ({
      entry,
      result: await fetchEarnings(ctx, entry.symbol),
    }));
    let configured = false;
    let ok = false;
    let asOf: number | null = null;
    const events: EarningsEvent[] = [];
    const seenGaps = new Set<string>(
      gaps.map((gap) => `${gap.code}|${gap.message}`),
    );
    for (const { entry, result } of results) {
      if (result.configured) configured = true;
      if (result.ok) {
        ok = true;
        if (result.asOf !== null)
          asOf = asOf === null ? result.asOf : Math.max(asOf, result.asOf);
        for (const event of result.events) {
          if (!isTodayEvent(event.date, event.time, today, params.zone)) continue;
          events.push({
            ...event,
            date:
              event.date ??
              (event.time !== null
                ? localDateInZone(event.time, params.zone)
                : today),
            name: entry.name ?? event.name ?? null,
          });
        }
      }
      for (const gap of result.gaps) {
        if (gap.code === "unconfigured" && gap.message.includes("MARKET_COMPANION_TOKEN")) {
          // One clear gap for the missing companion instead of one per symbol.
          const dedupeKey = "companion_unconfigured";
          if (!seenGaps.has(dedupeKey)) {
            seenGaps.add(dedupeKey);
            gaps.push({
              area: "earnings",
              code: "unconfigured",
              message:
                "Für Earnings fehlt eine erreichbare Datenquelle. Richte eine Kalenderquelle oder den Companion in den Datenquellen ein.",
            });
          }
          continue;
        }
        const key = `${gap.code}|${gap.message}`;
        if (seenGaps.has(key) || gaps.length >= 30) continue;
        seenGaps.add(key);
        gaps.push({ ...gap, area: "earnings" });
      }
    }
    if (!configured) {
      if (!gaps.some((gap) => gap.code === "unconfigured")) {
        gaps.unshift({
          area: "earnings",
          code: "unconfigured",
          message: NO_SOURCE_MESSAGE,
        });
      }
    }
    return {
      date: today,
      events: sortEvents(events),
      source: "Marktuniversum · yfinance Companion (earnings)",
      configured,
      asOf: ok ? (asOf ?? params.now) : null,
      gaps,
    };
  }

  if (calendar.configured && calendar.asOf === null) {
    const gaps = calendar.gaps.map((gap) => ({ ...gap, area: "earnings" }));
    if (!gaps.length) {
      gaps.push({
        area: "earnings",
        code: "unavailable",
        message:
          "Die Kalenderquelle ist derzeit nicht erreichbar; ein Marktuniversum als Fallback ist nicht konfiguriert.",
      });
    }
    return {
      date: today,
      events: [],
      source: calendar.source,
      configured: true,
      asOf: null,
      gaps,
    };
  }

  if (universe.configured && universe.gapCode && universe.gapCode !== "unconfigured") {
    return {
      date: today,
      events: [],
      source: "Marktuniversum",
      configured: true,
      asOf: null,
      gaps: [{
        area: "earnings",
        code: universe.gapCode,
        message: "Das Marktuniversum für die Earnings-Abfrage konnte nicht geladen werden.",
      }],
    };
  }

  return {
    date: today,
    events: [],
    source: "Earnings heute",
    configured: false,
    asOf: null,
    gaps: [
      {
        area: "earnings",
        code: "unconfigured",
        message: NO_SOURCE_MESSAGE,
      },
    ],
  };
}
