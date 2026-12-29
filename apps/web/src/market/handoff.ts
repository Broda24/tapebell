import type { Vela } from "@luxalgo/vela";
import { symbols as symbolsSchema } from "@tapebell/contracts";
import { toApiInterval } from "./client";

/** Key written by apps/web/src/insights/format.ts openChart(). */
export const INSIGHTS_HANDOFF_KEY = "tapebell:insights:chart-handoff";
export const HANDOFF_MARK_ID = "tapebell-handoff-mark";
const HANDOFF_MARK_GROUP = "tapebell-handoff";
const MAX_TIME_MS = 4_102_444_800_000; // 2100-01-01 UTC

export interface ChartHandoff {
  symbol: string;
  /** Normalized contract/Vela interval: D, W, M or minutes ("1"–"1440"). */
  interval: string;
  feed: string | null;
  source: string | null;
  markTime: number | null;
  markLabel: string | null;
  createdAt: number;
}

export type ChartHandoffConsume = {
  status: "ok" | "partial" | "invalid";
  handoff: ChartHandoff | null;
  /** Raw interval for deviation display when it could not be normalized. */
  requestedInterval: string | null;
  warnings: string[];
} | null;

function cleanText(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  // Strip control characters; keep printable text as data only.
  const text = value
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .trim()
    .slice(0, max);
  return text ? text : null;
}

/**
 * Read and validate the D00 chart handoff once. The sessionStorage key is
 * removed on every read so later D01 visits or reloads never re-apply it.
 */
export function consumeChartHandoff(): ChartHandoffConsume {
  let raw: string | null = null;
  try {
    raw = sessionStorage.getItem(INSIGHTS_HANDOFF_KEY);
    if (raw !== null) sessionStorage.removeItem(INSIGHTS_HANDOFF_KEY);
  } catch {
    return null;
  }
  if (raw === null) return null;
  if (raw.length > 4096) {
    return {
      status: "invalid",
      handoff: null,
      requestedInterval: null,
      warnings: ["Übergabedaten sind zu groß und wurden verworfen."],
    };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return {
      status: "invalid",
      handoff: null,
      requestedInterval: null,
      warnings: ["Übergabe konnte nicht gelesen werden und wurde verworfen."],
    };
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    return {
      status: "invalid",
      handoff: null,
      requestedInterval: null,
      warnings: ["Übergabe hat ein unerwartetes Format und wurde verworfen."],
    };
  }
  const record = parsed as Record<string, unknown>;
  const warnings: string[] = [];

  const rawSymbol =
    typeof record.symbol === "string" ? record.symbol.trim().toUpperCase() : "";
  if (
    !rawSymbol ||
    rawSymbol.length > 31 ||
    !symbolsSchema.safeParse([rawSymbol]).success
  ) {
    return {
      status: "invalid",
      handoff: null,
      requestedInterval: null,
      warnings: [
        rawSymbol
          ? `Symbol „${rawSymbol.slice(0, 40)}“ ist ungültig; Übergabe wurde verworfen.`
          : "Symbol fehlt; Übergabe wurde verworfen.",
      ],
    };
  }

  let requestedInterval: string | null = null;
  let interval: string | null = null;
  if (record.interval === undefined || record.interval === null) {
    interval = "D";
  } else if (typeof record.interval !== "string") {
    warnings.push(
      "Intervall der Übergabe ist ungültig; aktuelles Intervall bleibt erhalten.",
    );
  } else {
    requestedInterval = record.interval.trim();
    const normalized = requestedInterval
      ? toApiInterval(requestedInterval)
      : null;
    if (normalized) {
      interval = normalized;
      requestedInterval = normalized;
    } else {
      warnings.push(
        `Intervall „${requestedInterval.slice(0, 20) || "(leer)"}“ wird nicht unterstützt; aktuelles Intervall bleibt erhalten.`,
      );
    }
  }

  const optionalText = (
    value: unknown,
    max: number,
    warning: string,
  ): string | null => {
    if (value === null || value === undefined) return null;
    if (typeof value === "string" && value.trim() === "") return null;
    const cleaned = cleanText(value, max);
    if (cleaned === null) warnings.push(warning);
    return cleaned;
  };
  const feed = optionalText(
    record.feed,
    120,
    "Feed-Angabe der Übergabe war leer oder ungültig und wurde ignoriert.",
  );
  const source = optionalText(
    record.source,
    160,
    "Quellenangabe der Übergabe war leer oder ungültig und wurde ignoriert.",
  );
  const markLabel = optionalText(
    record.markLabel,
    300,
    "Beschriftung des Zeitpunkts war leer oder ungültig und wurde ignoriert.",
  );

  let markTime: number | null = null;
  if (record.markTime !== null && record.markTime !== undefined) {
    if (
      typeof record.markTime === "number" &&
      Number.isFinite(record.markTime) &&
      record.markTime > 0 &&
      record.markTime < MAX_TIME_MS
    ) {
      markTime = Math.round(record.markTime);
    } else {
      warnings.push(
        "Zeitpunkt der Übergabe ist ungültig und wurde nicht übernommen.",
      );
    }
  }

  let createdAt = 0;
  if (record.createdAt !== undefined && record.createdAt !== null) {
    if (
      typeof record.createdAt === "number" &&
      Number.isFinite(record.createdAt) &&
      record.createdAt >= 0 &&
      record.createdAt < MAX_TIME_MS
    ) {
      createdAt = Math.round(record.createdAt);
      // Real Date.now() timestamps expire; handoffs without a timestamp stay usable.
      if (createdAt >= 1_000_000_000_000) {
        const age = Date.now() - createdAt;
        if (age > 10 * 60_000) {
          return {
            status: "invalid",
            handoff: null,
            requestedInterval,
            warnings: [
              "Übergabe aus Heute ist älter als 10 Minuten und wurde verworfen.",
            ],
          };
        }
        if (age < -5 * 60_000) {
          return {
            status: "invalid",
            handoff: null,
            requestedInterval,
            warnings: [
              "Erstellzeit der Übergabe liegt in der Zukunft; Übergabe wurde verworfen.",
            ],
          };
        }
      }
    } else {
      warnings.push("Erstellzeit der Übergabe ist ungültig.");
    }
  }

  return {
    status: warnings.length ? "partial" : "ok",
    handoff: {
      symbol: rawSymbol,
      // Invalid interval: keep chart interval untouched, only apply symbol.
      interval: interval ?? "",
      feed,
      source,
      markTime,
      markLabel,
      createdAt,
    },
    requestedInterval,
    warnings,
  };
}

export interface SourceExpectation {
  family: "alpaca" | "yfinance" | null;
  venueFeed: "iex" | "sip" | null;
  label: string | null;
}

/** Classify the free-form D00 source/feed labels without guessing a provider. */
export function describeHandoffSource(
  handoff: ChartHandoff,
): SourceExpectation {
  const feed = (handoff.feed ?? "").toLowerCase();
  const source = (handoff.source ?? "").toLowerCase();
  const combined = `${feed} ${source}`.trim();
  let family: "alpaca" | "yfinance" | null = null;
  if (/yfinance/.test(combined)) family = "yfinance";
  else if (/alpaca|market\.quote/.test(combined)) family = "alpaca";
  let venueFeed: "iex" | "sip" | null = null;
  if (/\bsip\b|delayed_sip/.test(combined) || feed === "sip") venueFeed = "sip";
  else if (/\biex\b/.test(combined) || feed === "iex") venueFeed = "iex";
  return {
    family,
    venueFeed,
    label: family || venueFeed ? sourceName(family, venueFeed) : null,
  };
}

function sourceName(family: SourceExpectation["family"], feed: string | null) {
  const venue = feed?.toLowerCase().match(/iex|sip/)?.[0].toUpperCase();
  if (family === "yfinance") return "Yahoo Finance";
  if (family === "alpaca") return venue ? `Alpaca (${venue})` : "Alpaca";
  return venue ?? "unbekannte Quelle";
}

export function chartFeedLabel(feed: string | null | undefined) {
  if (!feed) return "Daten";
  const family = feed.startsWith("alpaca") ? "alpaca"
    : feed.startsWith("yfinance") ? "yfinance" : null;
  return family ? sourceName(family, feed) +
    (feed.includes("replacement") ? " · Ersatzhistorie" : "") : feed;
}

export function handoffMatches(handoff: ChartHandoff, symbol: string, interval: string) {
  return symbol === handoff.symbol &&
    (!handoff.interval || toApiInterval(interval) === handoff.interval);
}

export interface ActualSource {
  known: boolean;
  provider: "alpaca" | "yfinance" | null;
  feed: string | null;
  replacement: boolean;
}

export interface SourceComparison {
  expectedLabel: string | null;
  actualLabel: string;
  diverges: boolean;
  pending: boolean;
  notes: string[];
}

export function compareHandoffSource(
  handoff: ChartHandoff,
  actual: ActualSource,
): SourceComparison {
  const expected = describeHandoffSource(handoff);
  const actualLabel = sourceName(actual.provider, actual.feed);
  const notes: string[] = [];
  if (!expected.label) {
    return {
      expectedLabel: null,
      actualLabel,
      diverges: false,
      pending: false,
      notes,
    };
  }
  if (!actual.known) {
    return {
      expectedLabel: expected.label,
      actualLabel,
      diverges: false,
      pending: true,
      notes,
    };
  }
  const actualFeedLower = (actual.feed ?? "").toLowerCase();
  const actualFamily: "alpaca" | "yfinance" | null =
    actual.provider ??
    (actualFeedLower.startsWith("alpaca")
      ? "alpaca"
      : actualFeedLower.startsWith("yfinance")
        ? "yfinance"
        : null);
  let diverges = false;
  if (actualFamily === null) {
    notes.push(
      `Tatsächliche Chart-Quelle ist nicht bekannt; Heute wünschte ${expected.label}.`,
    );
    return {
      expectedLabel: expected.label,
      actualLabel,
      diverges: true,
      pending: false,
      notes,
    };
  }
  if (expected.family && actualFamily !== expected.family) {
    diverges = true;
    notes.push(
      `Andere Kursquelle: ${actualLabel} im Chart, ${expected.label} im Dashboard.`,
    );
  } else if (
    expected.venueFeed !== null &&
    !actualFeedLower.includes(expected.venueFeed)
  ) {
    diverges = true;
    notes.push(
      `Anderer Kursfeed: ${actualLabel} im Chart, ${expected.label} im Dashboard.`,
    );
  }
  if (actual.replacement) {
    diverges = true;
    notes.push(
      `Der Chart verwendet eine Ersatzhistorie von ${actualLabel}.`,
    );
  }
  return {
    expectedLabel: expected.label,
    actualLabel,
    diverges,
    pending: false,
    notes,
  };
}

/** Add or replace the handoff timeline mark on the chart. */
export function applyHandoffMark(chart: Vela, handoff: ChartHandoff): boolean {
  if (handoff.markTime === null) return true;
  try {
    if (!chart.marks.supported) return false;
    chart.marks.defineGroup({
      id: HANDOFF_MARK_GROUP,
      label: "Übergabe aus Heute",
      visible: true,
    });
    chart.marks.add({
      id: HANDOFF_MARK_ID,
      time: handoff.markTime,
      glyph: { shape: "pin", color: "#86acff", letter: "D" },
      title: handoff.markLabel ?? "Zeitpunkt aus Heute",
      tooltip: `Übergabe aus Heute · ${handoff.symbol}${
        handoff.markLabel ? ` · ${handoff.markLabel}` : ""
      }`,
      group: HANDOFF_MARK_GROUP,
    });
    return true;
  } catch {
    return false;
  }
}

export function removeHandoffMark(chart: Vela): void {
  try {
    chart.marks.remove(HANDOFF_MARK_ID);
  } catch {
    // Marks are renderer-gated; nothing to clear when unsupported.
  }
}

/** Visible window around the handoff time, in chart bar units. */
export function handoffFocusSpanMs(interval: string): number {
  if (/^[1-9][0-9]{0,3}$/.test(interval)) {
    const minutes = Number(interval);
    return Math.max(60_000, minutes * 60_000 * 40);
  }
  if (interval === "D") return 14 * 86_400_000;
  if (interval === "W") return 56 * 86_400_000;
  return 180 * 86_400_000;
}
