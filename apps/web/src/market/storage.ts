import { openDB } from "idb";
import type { Series } from "./types";

/** Local IndexedDB cache of the market module (separate DB from the shell profile DB). */
const db = openDB("tapebell-market", 1, {
  upgrade(database) {
    database.createObjectStore("workspaces");
    database.createObjectStore("conflicts");
    database.createObjectStore("series");
  },
});

export interface LocalWorkspace {
  id: string;
  state: unknown;
  revision: number;
  savedAt: number;
  dirty: boolean;
}

export async function loadLocalWorkspace(
  id: string,
): Promise<LocalWorkspace | null> {
  const record = await (await db).get("workspaces", id);
  if (!record || typeof record !== "object") return null;
  const candidate = record as Partial<LocalWorkspace>;
  if (
    typeof candidate.savedAt !== "number" ||
    typeof candidate.revision !== "number" ||
    candidate.state === undefined
  ) {
    return null;
  }
  return {
    id,
    state: candidate.state,
    revision: candidate.revision,
    savedAt: candidate.savedAt,
    dirty: Boolean(candidate.dirty),
  };
}

export async function saveLocalWorkspace(
  record: LocalWorkspace,
): Promise<void> {
  await (await db).put("workspaces", record, record.id);
}

export async function saveConflictCopy(
  id: string,
  state: unknown,
  revision: number,
): Promise<void> {
  const savedAt = Date.now();
  await (
    await db
  ).put("conflicts", { id, state, revision, savedAt }, `${id}:${savedAt}`);
}

export interface CachedSeries {
  series: Series;
  fetchedAt: number;
  interval: string;
}

function seriesKey(symbol: string, interval: string): string {
  return `${symbol.toUpperCase()}|${interval}`;
}

export async function cacheSeries(
  symbol: string,
  interval: string,
  series: Series,
): Promise<void> {
  if (!series.bars.length) return;
  const record: CachedSeries = { series, fetchedAt: Date.now(), interval };
  await (await db).put("series", record, seriesKey(symbol, interval));
}

export async function readCachedSeries(
  symbol: string,
  interval: string,
): Promise<CachedSeries | null> {
  const record = await (await db).get("series", seriesKey(symbol, interval));
  if (!record || typeof record !== "object") return null;
  const candidate = record as Partial<CachedSeries>;
  if (!candidate.series || !Array.isArray(candidate.series.bars)) return null;
  if (typeof candidate.fetchedAt !== "number") return null;
  return {
    series: candidate.series,
    fetchedAt: candidate.fetchedAt,
    interval,
  };
}
