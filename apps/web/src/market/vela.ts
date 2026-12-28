import { PineWorkerEngine } from "@luxalgo/vela-pinets";
import { registerLocale, registerSymbolRanking } from "@luxalgo/vela/plugin";
import de from "@luxalgo/vela/locales/de";
import {
  VelaWorkspace,
  type CellSeed,
  type SyncOptions,
  type VelaWorkspaceOptions,
} from "@luxalgo/vela/workspace";
import type { Profile } from "@tapebell/contracts";
import type { TapebellProvider } from "./provider";
import { PROVIDER_NAME } from "./provider";

let localeRegistered = false;

export function ensureVelaLocale(): void {
  if (localeRegistered) return;
  registerLocale(de);
  // Die leere Ticker-ID hält leere Chartzellen ohne Vela-Fehlertoast
  // auflösbar, darf aber nicht im Symbol-Picker erscheinen.
  registerSymbolRanking((pool) =>
    pool.filter((symbol) => symbol.ticker.trim() !== ""),
  );
  localeRegistered = true;
}

export interface MarketWorkspaceOptions {
  layout: false | string;
  cells?: Record<string, CellSeed>;
  symbol?: string;
  timeframe?: string;
  provider: TapebellProvider;
  p: Profile;
  drawingToolbar?: boolean;
  sync?: SyncOptions;
}

export function createMarketWorkspace(
  container: HTMLElement,
  options: MarketWorkspaceOptions,
): VelaWorkspace {
  ensureVelaLocale();
  const workspaceOptions: VelaWorkspaceOptions = {
    layout: options.layout,
    cells: options.cells,
    timeframe: options.timeframe ?? "D",
    bars: 500,
    theme: "dark",
    locale: options.p.locale,
    hourCycle: options.p.clock24 ? "h23" : "h12",
    timezone: options.p.zone,
    providers: { [PROVIDER_NAME]: () => options.provider },
    engines: {
      pine: () =>
        new PineWorkerEngine({ workerUrl: "/compute/vela-pinets-0.3.8.js" }),
    },
    drawingToolbar: options.drawingToolbar ?? true,
    sync: options.sync,
    persist: false,
    layoutMode: "desktop",
    symbolMenuFromKey: true,
  };
  if (options.layout === false) {
    // Single-chart mode seeds the one chart from top-level options.
    workspaceOptions.symbol = options.symbol;
  }
  return new VelaWorkspace(container, workspaceOptions);
}

export function localeOptions(p: Profile) {
  return {
    locale: p.locale,
    hourCycle: p.clock24 ? ("h23" as const) : ("h12" as const),
  };
}
