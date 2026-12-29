import type { Profile, Screen } from "@tapebell/contracts";
export function newClientId(): string {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
export type SimulationContext = {
  accountId?: string;
  interval?: string;
  start?: number;
};
export interface FeatureProps {
  page: Screen;
  p: Profile;
  symbol: string;
  chartRequest?: { symbol: string };
  simulation?: SimulationContext;
  go: (page: Screen, symbol?: string, simulation?: SimulationContext) => void;
  commit: (profile: Profile) => Promise<boolean>;
  onActiveSymbol?: (symbol: string) => void;
}
export type Bar = {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
};
export type Series = {
  symbol: string;
  feed: string;
  currency: string;
  delayed: boolean;
  bars: Bar[];
  stale?: boolean;
  history?: unknown;
};
export async function api<T>(
  path: string,
  body?: unknown,
  signal?: AbortSignal,
): Promise<T> {
  const response = await fetch("/api/" + path, {
    method: body === undefined ? "GET" : "POST",
    headers: body === undefined ? {} : { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    cache: "no-store",
    redirect: "error",
    signal,
  });
  if (
    !response.ok ||
    !response.headers.get("content-type")?.includes("application/json")
  )
    throw new Error(`Dienst nicht verfügbar (${response.status})`);
  return response.json();
}
// UTC milliseconds, oldest first; intervals are Vela minutes or D/W/M.
export function bars(
  symbol: string,
  interval = "D",
  signal?: AbortSignal,
  options?: { full?: boolean; limit?: number },
) {
  const params = new URLSearchParams({ symbol, interval });
  if (options?.full) params.set("full", "1");
  if (
    options?.limit !== undefined &&
    Number.isFinite(options.limit) &&
    options.limit > 0
  ) {
    params.set("limit", String(Math.round(options.limit)));
  }
  return api<Series>("market/bars?" + params.toString(), undefined, signal);
}
