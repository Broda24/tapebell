import type { ChartPanelId } from "./ChartPanels";

export type ChartDock = { watchlist: boolean; panel: ChartPanelId | null };

// Keep the watchlist preference while a tool temporarily occupies its column.
export function changeDock(
  state: ChartDock,
  action: ChartPanelId | "watchlist" | "close",
): ChartDock {
  if (action === "watchlist") {
    return { watchlist: Boolean(state.panel) || !state.watchlist, panel: null };
  }
  return {
    watchlist: state.watchlist,
    panel: action === "close" || action === state.panel ? null : action,
  };
}
