import type { Bar } from "./types";

export interface NormalizedBars {
  bars: Bar[];
  received: number;
  invalidDropped: number;
  duplicatesDropped: number;
}

function validBar(value: Bar): boolean {
  const prices = [value.open, value.high, value.low, value.close];
  if (!prices.every((n) => Number.isFinite(n) && n > 0)) return false;
  if (!Number.isFinite(value.time) || value.time <= 0) return false;
  if (!Number.isFinite(value.volume) || value.volume < 0) return false;
  if (value.high < value.low) return false;
  return true;
}

/**
 * Validate, sort ascending by open time and drop duplicate timestamps.
 * A duplicate timestamp keeps the last observation (forming candle update).
 */
export function normalizeBars(rows: readonly Bar[]): NormalizedBars {
  const clean: Bar[] = [];
  for (const row of rows) {
    if (validBar(row)) {
      clean.push({
        time: row.time,
        open: row.open,
        high: row.high,
        low: row.low,
        close: row.close,
        volume: row.volume,
      });
    }
  }
  clean.sort((a, b) => a.time - b.time);
  const byTime = new Map<number, Bar>();
  for (const bar of clean) byTime.set(bar.time, bar);
  const bars = [...byTime.values()].sort((a, b) => a.time - b.time);
  return {
    bars,
    received: rows.length,
    invalidDropped: rows.length - clean.length,
    duplicatesDropped: clean.length - bars.length,
  };
}

/** Aggregate sorted bars into fixed UTC-aligned buckets. */
export function aggregateBars(bars: readonly Bar[], intervalMs: number): Bar[] {
  const buckets = new Map<number, Bar>();
  for (const bar of bars) {
    const bucket = Math.floor(bar.time / intervalMs) * intervalMs;
    const existing = buckets.get(bucket);
    if (existing) {
      existing.high = Math.max(existing.high, bar.high);
      existing.low = Math.min(existing.low, bar.low);
      existing.close = bar.close;
      existing.volume += bar.volume;
    } else {
      buckets.set(bucket, {
        time: bucket,
        open: bar.open,
        high: bar.high,
        low: bar.low,
        close: bar.close,
        volume: bar.volume,
      });
    }
  }
  return [...buckets.values()].sort((a, b) => a.time - b.time);
}

export function rangeBars(
  bars: readonly Bar[],
  from: number | null,
  to: number | null,
  limit: number,
): Bar[] {
  let result: readonly Bar[] = bars;
  if (from !== null) result = result.filter((bar) => bar.time >= from);
  if (to !== null) result = result.filter((bar) => bar.time <= to);
  return result.length > limit
    ? result.slice(result.length - limit)
    : [...result];
}

/** Candidate gaps between consecutive bars; holidays and sessions remain possible causes. */
export function candidateGaps(
  bars: readonly Bar[],
  minutes: number | null,
  interval: string,
): Array<{ from: number; to: number }> {
  const gaps: Array<{ from: number; to: number }> = [];
  for (let i = 1; i < bars.length && gaps.length < 20; i += 1) {
    const prev = bars[i - 1]!;
    const next = bars[i]!;
    const delta = next.time - prev.time;
    let threshold: number;
    if (minutes !== null) {
      threshold = minutes * 60_000 * 1.5;
      if (delta <= threshold) continue;
      if (
        Math.floor(prev.time / 86_400_000) !==
        Math.floor(next.time / 86_400_000)
      ) {
        continue;
      }
    } else if (interval === "D") {
      threshold = 4 * 86_400_000;
      if (delta <= threshold) continue;
    } else if (interval === "W") {
      if (delta <= 14 * 86_400_000) continue;
    } else {
      if (delta <= 45 * 86_400_000) continue;
    }
    gaps.push({ from: prev.time, to: next.time });
  }
  return gaps;
}
