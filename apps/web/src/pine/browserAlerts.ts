import type { Bar, LocalBrowserAlert, PriceCondition } from "./types";

/**
 * Verzögerte, unbekannte oder Ersatz-Feeds dürfen keine Alarme auslösen.
 * @param {{feed?: unknown, delayed?: unknown}} series
 * @returns {string | null}
 */
export function realtimeFeedProblem(series: {
  feed?: unknown;
  delayed?: unknown;
}): string | null {
  const feed =
    typeof series.feed === "string" ? series.feed.trim().toLowerCase() : "";
  if (!feed) {
    return "Feed nicht spezifiziert; Alarme benötigen Echtzeitdaten.";
  }
  if (
    feed.includes("replacement") ||
    feed.includes("fallback") ||
    feed.startsWith("yfinance")
  ) {
    return `Ersatz- oder verzögerter Feed (${feed}) ist für Alarme nicht zulässig.`;
  }
  if (series.delayed !== false) {
    return `Feed ist verzögert oder der Verzögerungsstatus ist unbekannt (${feed}); Alarme benötigen Echtzeitdaten ohne Ersatz.`;
  }
  return null;
}

export interface LocalTrigger {
  occurredAt: number;
  message: string;
  value: number;
  eventType: "price";
  dedupeKey: string;
}

export interface LocalEvaluation {
  alert: LocalBrowserAlert;
  trigger: LocalTrigger | null;
}

function priceSignal(
  condition: PriceCondition,
  price: number,
  previous: number | null,
): boolean {
  const above = condition.crossing === "above";
  if (condition.mode === "level")
    return above ? price > condition.threshold : price < condition.threshold;
  if (previous === null) return false;
  return above
    ? previous <= condition.threshold && price > condition.threshold
    : previous >= condition.threshold && price < condition.threshold;
}

function canTrigger(
  rule: LocalBrowserAlert["rule"],
  state: LocalBrowserAlert["state"],
  occurredAt: number,
): boolean {
  if (rule.repeat === "once" && state.triggered === true) return false;
  if (rule.repeat === "cooldown" && typeof state.lastTriggeredAt === "number") {
    if (occurredAt - state.lastTriggeredAt < rule.cooldownMinutes * 60_000)
      return false;
  }
  return true;
}

function markTriggered(
  rule: LocalBrowserAlert["rule"],
  state: LocalBrowserAlert["state"],
  occurredAt: number,
): void {
  if (rule.repeat === "once") state.triggered = true;
  state.lastTriggeredAt = Math.max(state.lastTriggeredAt ?? 0, occurredAt);
}

function intervalDuration(interval: string): number {
  const numeric = Number(interval);
  if (Number.isInteger(numeric) && numeric > 0) return numeric * 60_000;
  if (interval === "D") return 86_400_000;
  if (interval === "W") return 7 * 86_400_000;
  if (interval === "M") return 30 * 86_400_000;
  return 86_400_000;
}

/**
 * Bewertet eine lokale Browser-Preisregel mit echten Bars. Die zuletzt gelieferte
 * Bar gilt bei Kerzenschluss als laufend; Sessionfilter und Pine-Alarme laufen
 * ausschließlich im Companion.
 */
export function evaluateBrowserPrice(
  alert: LocalBrowserAlert,
  bars: Bar[],
  nowMs: number,
): LocalEvaluation {
  const rule = alert.rule;
  if (rule.kind !== "price" || rule.condition.type !== "price")
    throw new Error("Browserregel ist keine Preisregel.");
  if (!bars.length) throw new Error("Keine Marktdaten verfügbar.");
  const condition = rule.condition;
  const state: LocalBrowserAlert["state"] = { ...alert.state };
  const last = bars[bars.length - 1]!;
  let trigger: LocalTrigger | null = null;

  if (rule.evaluation === "intrabar") {
    const previous =
      typeof state.lastPrice === "number"
        ? state.lastPrice
        : bars.length >= 2
          ? bars[bars.length - 2]!.close
          : null;
    if (
      priceSignal(condition, last.close, previous) &&
      canTrigger(rule, state, nowMs)
    ) {
      const sequence =
        typeof (state as Record<string, unknown>).intrabarSeq === "number"
          ? Number((state as Record<string, unknown>).intrabarSeq) + 1
          : 1;
      (state as Record<string, unknown>).intrabarSeq = sequence;
      const base = `${rule.symbol}|${rule.interval}|intrabar|${last.time}|${condition.mode}|${condition.crossing}|${condition.threshold}|${sequence}`;
      const dedupeKey = `${base}|${rule.repeat}`;
      trigger = {
        occurredAt: nowMs,
        message: `Preis ${last.close} ${condition.crossing === "above" ? "über" : "unter"} Schwelle ${condition.threshold} (Intrabar).`,
        value: last.close,
        eventType: "price",
        dedupeKey,
      };
      markTriggered(rule, state, nowMs);
    }
    state.lastPrice = last.close;
    state.lastBarTime = last.time;
    return {
      alert: {
        ...alert,
        state,
        lastCheck: Math.floor(nowMs / 1000),
        lastError: null,
      },
      trigger,
    };
  }

  const duration = intervalDuration(rule.interval);
  const closed =
    duration && last.time + duration <= nowMs ? bars : bars.slice(0, -1);
  if (!closed.length) {
    return {
      alert: {
        ...alert,
        state,
        lastCheck: Math.floor(nowMs / 1000),
        lastError: "Noch keine abgeschlossene Kerze verfügbar.",
      },
      trigger: null,
    };
  }
  const lastClosed = closed[closed.length - 1]!;
  const known =
    typeof state.lastBarTime === "number" ? state.lastBarTime : null;
  if (known !== null && known >= lastClosed.time) {
    state.lastPrice = last.close;
    return {
      alert: {
        ...alert,
        state,
        lastCheck: Math.floor(nowMs / 1000),
        lastError: null,
      },
      trigger: null,
    };
  }
  const pending =
    known !== null
      ? closed
          .map((bar, index) => ({ bar, index }))
          .filter((entry) => entry.bar.time > known)
      : [{ bar: lastClosed, index: closed.length - 1 }];
  let previousClose =
    typeof state.lastClose === "number"
      ? state.lastClose
      : pending[0] && pending[0].index > 0
        ? closed[pending[0].index - 1]!.close
        : null;
  for (const entry of pending) {
    const bar = entry.bar;
    const nextBar = bars[entry.index + 1];
    const occurredAt = nextBar
      ? nextBar.time
      : bar.time + intervalDuration(rule.interval);
    if (
      priceSignal(condition, bar.close, previousClose) &&
      canTrigger(rule, state, occurredAt)
    ) {
      trigger = {
        occurredAt,
        message: `Kurs ${bar.close} ${condition.crossing === "above" ? "über" : "unter"} Schwelle ${condition.threshold} (Kerzenschluss).`,
        value: bar.close,
        eventType: "price",
        dedupeKey: `${rule.symbol}|${rule.interval}|${bar.time}|${condition.mode}|${condition.crossing}|${condition.threshold}|${rule.repeat}`,
      };
      markTriggered(rule, state, occurredAt);
    }
    previousClose = bar.close;
    state.lastClose = bar.close;
    state.lastBarTime = bar.time;
  }
  state.lastPrice = last.close;
  return {
    alert: {
      ...alert,
      state,
      lastCheck: Math.floor(nowMs / 1000),
      lastError: null,
    },
    trigger,
  };
}
