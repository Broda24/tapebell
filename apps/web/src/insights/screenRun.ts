import { api } from "../feature";
import { messageOf, timedSignal } from "./format";
import type { PineFilterClient } from "./pineFilterClient";
import type { PineFilterSymbolResult } from "./pineFilterProtocol";
import type {
  Gap,
  ScreenRunResponse,
  ScreenerField,
  ScreenerRow,
  ScreenerRule,
  SourceStatus,
} from "./types";

export const SCREENER_BATCH_SIZE = 20;
/**
 * Worker shell rate limit is 60 requests/minute per owner. Sequential batches
 * are spaced by 1100 ms (<= ~54.5 batches/min) to leave headroom for other
 * shell calls; 429 responses get at most two bounded exponential retries.
 */
export const SCREENER_MIN_REQUEST_INTERVAL_MS = 1100;
export const SCREENER_TIME_BUDGET_MS = 5 * 60_000;
export const SCREENER_MAX_429_RETRIES = 2;
const MAX_BATCHES = 20_000; // covers 20,000 symbols even at batch capacity 1
const BATCH_TIMEOUT_MS = 45_000;
const PINE_TIMEOUT_MS = 20_000;

export type ScreenRunStatus =
  "complete" | "cancelled" | "failed" | "time_limited";

export type ScreenRunProgress = {
  processed: number;
  total: number | null;
  batches: number;
  candidates: number;
  matched: number;
  batchSize: number;
  phase: "fetch" | "pine";
};

export type ScreenRunCoverage = {
  requested: number;
  evaluated: number;
  candidates: number;
  matched: number;
  returned: number;
  missing: number;
  batches: number;
  processed: number;
  total: number | null;
  batchSize: number;
};

export type ScreenResumePoint = {
  nextOffset: number;
  nextCursor: string | null;
  offsetCursor: number;
  batchSize: number;
  processed: number;
  total: number | null;
  batches: number;
  requested: number;
  evaluated: number;
  candidates: number;
  missing: number;
  rows: ScreenerRow[];
  gaps: Gap[];
  sources: SourceStatus[];
  asOf: number | null;
  generatedAt: number;
  universe: string;
  pineFailures: { symbol: string; message: string }[];
};

export type ScreenRunResult = {
  generatedAt: number;
  asOf: number | null;
  rule: ScreenerRule;
  universe: string;
  rows: ScreenerRow[];
  coverage: ScreenRunCoverage;
  gaps: Gap[];
  sources: SourceStatus[];
  status: ScreenRunStatus;
  partial: boolean;
  error: string | null;
  pineFailures: { symbol: string; message: string }[];
  resume: ScreenResumePoint | null;
};

class ScreenTimeLimitError extends Error {
  constructor() {
    super("Zeitlimit für den Chargenlauf erreicht.");
    this.name = "ScreenTimeLimitError";
  }
}

function chargeLabel(count: number): string {
  return `${count} ${count === 1 ? "Charge" : "Chargen"}`;
}

function abortError(): Error {
  const error = new Error("Berechnung abgebrochen.");
  error.name = "AbortError";
  return error;
}

function isAbort(error: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) return true;
  return error instanceof Error && error.message === "Berechnung abgebrochen.";
}

function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortError());
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortError());
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

async function waitWithinBudget(
  ms: number,
  signal: AbortSignal | undefined,
  deadline: number,
): Promise<void> {
  if (ms <= 0) {
    if (Date.now() >= deadline) throw new ScreenTimeLimitError();
    return;
  }
  const remaining = deadline - Date.now();
  if (remaining <= 0) throw new ScreenTimeLimitError();
  if (ms >= remaining) {
    await abortableSleep(remaining, signal);
    if (signal?.aborted) throw abortError();
    throw new ScreenTimeLimitError();
  }
  await abortableSleep(ms, signal);
  if (signal?.aborted) throw abortError();
  if (Date.now() >= deadline) throw new ScreenTimeLimitError();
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
        existing.symbols = [
          ...new Set([...(existing.symbols ?? []), ...gap.symbols]),
        ].slice(0, 80);
      }
    } else if (target.length < 160) {
      target.push(
        gap.symbols
          ? { ...gap, symbols: [...new Set(gap.symbols)].slice(0, 80) }
          : { ...gap },
      );
    }
  }
}

function mergeSource(
  map: Map<string, SourceStatus>,
  source: SourceStatus,
): void {
  const key = `${source.name}|${source.role}`;
  const previous = map.get(key);
  if (!previous) {
    map.set(key, { ...source });
    return;
  }
  const asOf =
    previous.asOf === null
      ? source.asOf
      : source.asOf === null
        ? previous.asOf
        : Math.max(previous.asOf, source.asOf);
  map.set(key, {
    ...source,
    ok: previous.ok && source.ok,
    asOf,
    message: previous.message ?? source.message,
  });
}

function compareMetric(
  a: number | boolean | null,
  b: number | boolean | null,
): number {
  if (a === null && b === null) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  if (typeof a === "boolean" || typeof b === "boolean") {
    return Number(a) - Number(b);
  }
  return a - b;
}

function sortRows(rows: ScreenerRow[], rule: ScreenerRule): ScreenerRow[] {
  const field: ScreenerField = rule.sort.field;
  const factor = rule.sort.direction === "asc" ? 1 : -1;
  return [...rows].sort((a, b) => {
    const av = a.metrics[field];
    const bv = b.metrics[field];
    if (av === null && bv === null) return a.symbol.localeCompare(b.symbol);
    if (av === null) return 1;
    if (bv === null) return -1;
    const diff = compareMetric(av, bv);
    if (diff !== 0) return diff * factor;
    return a.symbol.localeCompare(b.symbol);
  });
}

export type RunBatchedScreenOptions = {
  rule: ScreenerRule;
  watchlist: string[];
  pineClient?: Pick<PineFilterClient, "run" | "cancel"> | null;
  signal?: AbortSignal;
  batchSize?: number;
  timeBudgetMs?: number;
  minRequestIntervalMs?: number;
  resume?: ScreenResumePoint | null;
  onProgress?: (progress: ScreenRunProgress) => void;
};

/**
 * Run a screener rule in small sequential batches. The server clamps each
 * batch to its real quote/bar capacity and reports the effective batchSize;
 * the client adopts it for subsequent requests. Paging is paced below the
 * 60/min shell limit, retries HTTP 429 at most twice with bounded backoff, has
 * a soft per-segment time budget (checked between batches and during waits)
 * and keeps an explicit resumable checkpoint. User cancellation aborts the
 * in-flight request and terminates the PineTS worker immediately.
 */
export async function runBatchedScreen(
  options: RunBatchedScreenOptions,
): Promise<ScreenRunResult> {
  const { rule, signal, onProgress } = options;
  const resume = options.resume ?? null;
  const watchlist = [
    ...new Set(options.watchlist.map((s) => s.toUpperCase())),
  ].slice(0, 100);
  const requestedBatchSize = Math.max(
    1,
    Math.min(40, Math.trunc(options.batchSize ?? SCREENER_BATCH_SIZE)),
  );
  const timeBudgetMs = Math.max(
    5_000,
    Math.min(
      3_600_000,
      Math.trunc(options.timeBudgetMs ?? SCREENER_TIME_BUDGET_MS),
    ),
  );
  const minIntervalMs = Math.max(
    0,
    Math.min(
      10_000,
      Math.trunc(
        options.minRequestIntervalMs ?? SCREENER_MIN_REQUEST_INTERVAL_MS,
      ),
    ),
  );
  const startedAt = Date.now();
  const deadline = startedAt + timeBudgetMs;
  let nextAllowedAt = 0;

  const rowsAccum: ScreenerRow[] = resume
    ? resume.rows.map((row) => ({ ...row }))
    : [];
  const gaps: Gap[] = resume
    ? resume.gaps.map((gap) => ({
        ...gap,
        ...(gap.symbols ? { symbols: [...gap.symbols] } : {}),
      }))
    : [];
  const sourceMap = new Map<string, SourceStatus>(
    (resume?.sources ?? []).map((source) => [
      `${source.name}|${source.role}`,
      { ...source },
    ]),
  );
  const pineFailures: { symbol: string; message: string }[] = resume
    ? resume.pineFailures.map((failure) => ({ ...failure }))
    : [];
  let batches = resume?.batches ?? 0;
  let processed = resume?.processed ?? 0;
  let requested = resume?.requested ?? 0;
  let evaluated = resume?.evaluated ?? 0;
  let candidates = resume?.candidates ?? 0;
  let missing = resume?.missing ?? 0;
  let total: number | null = resume?.total ?? null;
  let asOf: number | null = resume?.asOf ?? null;
  let generatedAt = resume?.generatedAt ?? startedAt;
  let universe =
    resume?.universe ??
    (rule.universe === "watchlist" ? "Watchlist" : "Marktuniversum");
  let nextOffset: number | null = resume ? resume.nextOffset : 0;
  let nextCursor: string | null = resume ? resume.nextCursor : null;
  let offsetCursor = resume ? resume.offsetCursor : 0;
  let effectiveBatchSize = resume ? resume.batchSize : requestedBatchSize;
  let status: ScreenRunStatus = "complete";
  let error: string | null = null;

  const report = (phase: ScreenRunProgress["phase"]) => {
    onProgress?.({
      processed,
      total,
      batches,
      candidates,
      matched: rowsAccum.length,
      batchSize: effectiveBatchSize,
      phase,
    });
  };

  try {
    for (;;) {
      if (signal?.aborted) throw abortError();
      if (nextOffset === null && nextCursor === null) break;
      if (batches >= MAX_BATCHES) {
        mergeGaps(gaps, [
          {
            area: "screener",
            code: "omitted",
            message: `Chargenlimit von ${MAX_BATCHES} erreicht; weitere Symbole wurden nicht geprüft.`,
          },
        ]);
        break;
      }
      if (Date.now() >= deadline) throw new ScreenTimeLimitError();
      report("fetch");

      let response: ScreenRunResponse | null = null;
      for (let attempt = 0; ; attempt += 1) {
        const now = Date.now();
        if (now >= deadline) throw new ScreenTimeLimitError();
        const pacingWait = Math.max(0, nextAllowedAt - now);
        await waitWithinBudget(pacingWait, signal, deadline);
        const remaining = deadline - Date.now();
        if (remaining <= 0) throw new ScreenTimeLimitError();
        const timed = timedSignal(
          signal,
          Math.min(BATCH_TIMEOUT_MS, remaining),
        );
        const requestStartedAt = Date.now();
        try {
          response = await api<ScreenRunResponse>(
            "insights/screens/run",
            {
              rule,
              symbols: watchlist,
              batchSize: effectiveBatchSize,
              offset: nextOffset ?? offsetCursor,
              cursor: nextCursor,
            },
            timed.signal,
          );
          nextAllowedAt = requestStartedAt + minIntervalMs;
          break;
        } catch (caught) {
          if (signal?.aborted) throw abortError();
          if (Date.now() >= deadline) throw new ScreenTimeLimitError();
          const message = messageOf(caught);
          if (message.includes("(429)")) {
            if (attempt >= SCREENER_MAX_429_RETRIES) {
              throw new Error(
                `Rate-Limit (HTTP 429) nach ${attempt + 1} Versuchen abgebrochen; keine weiteren automatischen Wiederholungen.`,
              );
            }
            const delayMs = Math.min(8_000, 2_000 * 2 ** attempt);
            nextAllowedAt = Date.now() + delayMs;
            mergeGaps(gaps, [
              {
                area: "screener",
                code: "partial",
                message: `Rate-Limit 429: Charge wird nach ${Math.round(delayMs / 1000)} s wiederholt (Versuch ${attempt + 2} von ${SCREENER_MAX_429_RETRIES + 1}).`,
              },
            ]);
            continue;
          }
          if (
            caught instanceof Error &&
            (caught.name === "AbortError" || message.includes("Zeitlimit"))
          ) {
            if (remaining < BATCH_TIMEOUT_MS || Date.now() >= deadline) {
              throw new ScreenTimeLimitError();
            }
            throw new Error(
              `Zeitlimit von ${Math.round(BATCH_TIMEOUT_MS / 1000)} s für eine Charge überschritten.`,
            );
          }
          throw caught;
        } finally {
          timed.done();
        }
      }
      if (!response) throw new Error("Leere Chargenantwort.");
      if (signal?.aborted) throw abortError();
      // Adopt the server's real capacity (e.g. 12 without Alpaca, 40 with
      // Alpaca) for all following batches. The server already advanced
      // nextOffset by the symbols actually loaded, so nothing is skipped.
      effectiveBatchSize = Math.max(
        1,
        Math.min(40, Math.trunc(response.batch.batchSize)),
      );
      batches += 1;
      generatedAt = response.generatedAt;
      if (response.asOf !== null) {
        asOf = asOf === null ? response.asOf : Math.max(asOf, response.asOf);
      }
      if (response.universe) universe = response.universe;
      requested += response.coverage.requested;
      evaluated += response.coverage.evaluated;
      missing += response.coverage.missing;
      const batchCandidates = response.rows;
      candidates += batchCandidates.length;
      mergeGaps(gaps, response.gaps);
      for (const source of response.sources) mergeSource(sourceMap, source);
      processed += response.batch.loaded;
      if (response.batch.total !== null) total = response.batch.total;
      offsetCursor = response.batch.offset + response.batch.loaded;
      nextOffset = response.batch.nextOffset;
      nextCursor = response.batch.nextCursor;
      // Cursor-only pagination: advance offset as well for the overall cap.
      if (nextCursor !== null && nextOffset === null) nextOffset = offsetCursor;

      if (rule.pine) {
        const seriesMap = new Map(
          response.series.map((series) => [series.symbol, series]),
        );
        const withSeries: ScreenerRow[] = [];
        const withoutSeries: string[] = [];
        for (const row of batchCandidates) {
          const series = seriesMap.get(row.symbol);
          if (series && series.bars.length >= 2) withSeries.push(row);
          else withoutSeries.push(row.symbol);
        }
        if (withoutSeries.length) {
          mergeGaps(gaps, [
            {
              area: "pine",
              code: "partial",
              message:
                "PineTS nicht auswertbar: keine oder zu wenige Tagesbars für Kandidaten.",
              symbols: withoutSeries,
            },
          ]);
        }
        if (withSeries.length && options.pineClient) {
          report("pine");
          try {
            const result = await options.pineClient.run(
              {
                source: rule.pine.source,
                plot: rule.pine.plot,
                operator: rule.pine.operator,
                value: rule.pine.value,
                symbols: withSeries.map((row) => ({
                  symbol: row.symbol,
                  bars: seriesMap.get(row.symbol)?.bars ?? [],
                })),
              },
              { signal, timeoutMs: PINE_TIMEOUT_MS },
            );
            if (!result.ok) {
              mergeGaps(gaps, [
                {
                  area: "pine",
                  code: "unavailable",
                  message: `PineTS: ${result.error}`,
                },
              ]);
              for (const row of withSeries) {
                pineFailures.push({
                  symbol: row.symbol,
                  message: result.error,
                });
              }
            } else {
              const bySymbol = new Map<string, PineFilterSymbolResult>(
                result.results.map((item) => [item.symbol, item]),
              );
              for (const row of withSeries) {
                const pine = bySymbol.get(row.symbol);
                if (!pine) {
                  pineFailures.push({
                    symbol: row.symbol,
                    message:
                      "Kein PineTS-Ergebnis für dieses Symbol geliefert.",
                  });
                  continue;
                }
                const pineValue = {
                  value: pine.value,
                  plotKey: pine.plotKey,
                  matched: pine.matched,
                  error: pine.error,
                };
                if (pine.error) {
                  pineFailures.push({
                    symbol: row.symbol,
                    message: pine.error,
                  });
                  continue;
                }
                if (pine.value === null) {
                  pineFailures.push({
                    symbol: row.symbol,
                    message:
                      "PineTS lieferte keinen numerischen Wert (zu wenig Bars oder NaN).",
                  });
                  continue;
                }
                if (pine.matched) {
                  rowsAccum.push({ ...row, pine: pineValue });
                }
              }
            }
          } catch (caught) {
            if (signal?.aborted) throw abortError();
            const message = messageOf(caught);
            mergeGaps(gaps, [
              {
                area: "pine",
                code: "unavailable",
                message: `PineTS-Ausführung fehlgeschlagen: ${message}`,
              },
            ]);
            for (const row of withSeries) {
              pineFailures.push({ symbol: row.symbol, message });
            }
          }
        } else if (withSeries.length && !options.pineClient) {
          mergeGaps(gaps, [
            {
              area: "pine",
              code: "unavailable",
              message: "PineTS-Rechenclient ist nicht verfügbar.",
            },
          ]);
          for (const row of withSeries) {
            pineFailures.push({
              symbol: row.symbol,
              message: "PineTS-Rechenclient ist nicht verfügbar.",
            });
          }
        }
      } else {
        rowsAccum.push(...batchCandidates);
      }

      report("pine");
      if (response.batch.done) {
        nextOffset = null;
        nextCursor = null;
        break;
      }
      if (response.batch.loaded === 0 && nextCursor === null) {
        mergeGaps(gaps, [
          {
            area: "screener",
            code: "partial",
            message:
              "Universumsquelle lieferte eine leere Seite trotz weiterer Pagination; Lauf wurde beendet.",
          },
        ]);
        break;
      }
    }
  } catch (caught) {
    if (caught instanceof ScreenTimeLimitError) {
      status = "time_limited";
      error = null;
      mergeGaps(gaps, [
        {
          area: "screener",
          code: "partial",
          message: `Zeitlimit von ${Math.round(timeBudgetMs / 1000)} s erreicht nach ${processed}${total !== null ? ` von ${total}` : ""} Titeln und ${chargeLabel(batches)}. Der Zwischenstand kann ausdrücklich fortgesetzt werden; keine automatische Fortsetzung.`,
        },
      ]);
    } else if (isAbort(caught, signal)) {
      status = "cancelled";
      error = null;
      mergeGaps(gaps, [
        {
          area: "screener",
          code: "partial",
          message: `Lauf abgebrochen nach ${processed}${total !== null ? ` von ${total}` : ""} Titeln und ${chargeLabel(batches)}; Teilergebnisse bleiben sichtbar.`,
        },
      ]);
      try {
        options.pineClient?.cancel();
      } catch {
        // Client may already be terminated.
      }
    } else {
      status = "failed";
      error = messageOf(caught);
      mergeGaps(gaps, [
        {
          area: "screener",
          code: "unavailable",
          message: `Lauf nach ${chargeLabel(batches)} fehlgeschlagen: ${error}`,
        },
      ]);
      try {
        options.pineClient?.cancel();
      } catch {
        // Client may already be terminated.
      }
    }
  }

  // Replace previous per-segment Pine failure summary with the current one.
  for (let index = gaps.length - 1; index >= 0; index -= 1) {
    if (
      gaps[index].area === "pine" &&
      gaps[index].message.includes("Symbole konnten nicht per PineTS")
    ) {
      gaps.splice(index, 1);
    }
  }
  if (pineFailures.length) {
    const first = pineFailures[0];
    mergeGaps(gaps, [
      {
        area: "pine",
        code: "partial",
        message: `${pineFailures.length} Symbole konnten nicht per PineTS ausgewertet werden (z. B. ${first.message.slice(0, 160)}).`,
        symbols: pineFailures.map((failure) => failure.symbol),
      },
    ]);
  }

  const sorted = sortRows(rowsAccum, rule);
  const rows = sorted.slice(0, rule.limit);
  const partial = status !== "complete";
  const hasMorePages = nextOffset !== null || nextCursor !== null;
  const resumePoint: ScreenResumePoint | null =
    status === "time_limited" && hasMorePages
      ? {
          nextOffset: nextOffset ?? offsetCursor,
          nextCursor,
          offsetCursor,
          batchSize: effectiveBatchSize,
          processed,
          total,
          batches,
          requested,
          evaluated,
          candidates,
          missing,
          rows: rowsAccum.map((row) => ({ ...row })),
          gaps: gaps.map((gap) => ({
            ...gap,
            ...(gap.symbols ? { symbols: [...gap.symbols] } : {}),
          })),
          sources: [...sourceMap.values()],
          asOf,
          generatedAt,
          universe,
          pineFailures: pineFailures.map((failure) => ({ ...failure })),
        }
      : null;
  return {
    generatedAt,
    asOf,
    rule,
    universe,
    rows,
    coverage: {
      requested,
      evaluated,
      candidates,
      matched: sorted.length,
      returned: rows.length,
      missing,
      batches,
      processed,
      total,
      batchSize: effectiveBatchSize,
    },
    gaps,
    sources: [...sourceMap.values()],
    status,
    partial,
    error,
    pineFailures,
    resume: resumePoint,
  };
}
