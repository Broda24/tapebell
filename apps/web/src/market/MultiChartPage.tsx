import { useCallback, useEffect, useMemo, useState } from "react";
import type { CellSeed } from "@luxalgo/vela/workspace";
import { Button } from "@tapebell/ui";
import type { FeatureProps } from "../feature";
import { FeedStatusPill, WorkspaceActions } from "./components";
import { bareSymbol, velaSymbol } from "./provider";
import { useNavigationSymbol, useWorkspace } from "./useWorkspace";

const LAYOUTS = [
  { id: "1", label: "1 Chart" },
  { id: "2h", label: "2 nebeneinander" },
  { id: "2v", label: "2 übereinander" },
  { id: "4", label: "4 Charts (2×2)" },
  { id: "8", label: "8 Charts" },
];
const SYNC_KINDS = ["symbol", "timeframe", "viewport", "crosshair"] as const;

interface CellInfo {
  id: string;
  symbol: string;
  timeframe: string;
  active: boolean;
}

/** D02 – Multi-Chart: Vela grid, group sync (symbol/timeframe/viewport/crosshair), layout persistence. */
export function MultiChartPage({ p, symbol }: FeatureProps) {
  const navigationSymbol = useNavigationSymbol(symbol, p);
  const [cells] = useState<Record<string, CellSeed>>(() => {
    const symbols = [
      ...new Set(
        [navigationSymbol, ...p.watchlist].filter(Boolean).slice(0, 4),
      ),
    ];
    const names = ["a", "b", "c", "d"];
    const seeds: Record<string, CellSeed> = {};
    symbols.forEach((item, index) => {
      seeds[names[index]!] = { symbol: velaSymbol(item), timeframe: "60" };
    });
    return seeds;
  });
  const seedSymbol = navigationSymbol || p.watchlist[0] || "";
  const controller = useWorkspace({
    id: "grid",
    layout: "4",
    cells,
    seedSymbol: seedSymbol || undefined,
    symbol: navigationSymbol || undefined,
    timeframe: "60",
    p,
    followSymbol: navigationSymbol !== "",
    drawingToolbar: true,
  });
  const { containerRef, ws, store, ready, initError } = controller;
  const [layoutId, setLayoutId] = useState("4");
  const [cellInfos, setCellInfos] = useState<CellInfo[]>([]);
  const [grouped, setGrouped] = useState<Record<string, boolean>>({});

  const refresh = useCallback(() => {
    if (!ws) return;
    const activeId = ws.active.id;
    setCellInfos(
      ws.cells().map((cell) => ({
        id: cell.id,
        symbol: bareSymbol(cell.chart.market.symbol ?? ""),
        timeframe: cell.chart.market.timeframe ?? "",
        active: cell.id === activeId,
      })),
    );
    setLayoutId(ws.layout.id);
  }, [ws]);

  useEffect(() => {
    if (!ws) return;
    refresh();
    const offs = [
      ws.on("layout:changed", refresh),
      ws.on("cell:created", refresh),
      ws.on("cell:destroyed", refresh),
      ws.on("cell:active", refresh),
      ws.on("state:changed", refresh),
    ];
    return () => offs.forEach((off) => off());
  }, [ws, ready, refresh]);

  // Derive the coupling switches from restored sync state after a workspace load.
  useEffect(() => {
    if (!ws || !ready) return;
    const state = ws.sync.state();
    const link = state.timeframe;
    const next: Record<string, boolean> = {};
    const ids = ws.cells().map((cell) => cell.id);
    if (link === true) {
      for (const id of ids) next[id] = true;
    } else if (link && typeof link === "object") {
      const counts = new Map<string, number>();
      for (const id of ids) {
        const group = link[id];
        if (group) counts.set(group, (counts.get(group) ?? 0) + 1);
      }
      for (const id of ids) {
        const group = link[id];
        next[id] = Boolean(group && (counts.get(group) ?? 0) > 1);
      }
    }
    setGrouped(next);
  }, [ws, ready]);

  const applySync = useCallback(
    (nextGrouped: Record<string, boolean>) => {
      if (!ws) return;
      const ids = ws.cells().map((cell) => cell.id);
      const anyGrouped = ids.some((id) => nextGrouped[id]);
      for (const kind of SYNC_KINDS) {
        if (!anyGrouped) {
          ws.sync.set(kind, false);
          continue;
        }
        const map: Record<string, string> = {};
        for (const id of ids) {
          map[id] = nextGrouped[id] ? "a" : `solo_${id}`;
        }
        ws.sync.set(
          kind as "symbol" | "timeframe" | "viewport" | "crosshair",
          map,
        );
      }
    },
    [ws],
  );

  function toggleGroup(id: string) {
    const next = { ...grouped, [id]: !grouped[id] };
    setGrouped(next);
    applySync(next);
  }

  function coupleFirstTwo() {
    const ids = ws?.cells().map((cell) => cell.id) ?? [];
    const next: Record<string, boolean> = {};
    for (const id of ids) next[id] = false;
    if (ids[0]) next[ids[0]] = true;
    if (ids[1]) next[ids[1]] = true;
    setGrouped(next);
    applySync(next);
  }

  const symbolsForPills = useMemo(
    () => [...new Set(cellInfos.map((cell) => cell.symbol).filter(Boolean))],
    [cellInfos],
  );
  const hasSymbols = Object.keys(cells).length > 0;

  return (
    <div className="market-root market-multichart">
      <div className="market-toolbar">
        <div className="market-row market-grow">
          <h1>Multi-Chart</h1>
          <div
            className="market-segmented"
            role="group"
            aria-label="Layout wählen"
          >
            {LAYOUTS.map((layout) => (
              <button
                key={layout.id}
                type="button"
                className={
                  layoutId === layout.id
                    ? "market-segment market-segment-active"
                    : "market-segment"
                }
                aria-pressed={layoutId === layout.id}
                onClick={() => {
                  ws?.setLayout(layout.id);
                  refresh();
                }}
              >
                {layout.label}
              </button>
            ))}
          </div>
        </div>
        <div className="market-row">
          {symbolsForPills.map((item) => (
            <FeedStatusPill key={item} store={store} symbol={item} p={p} />
          ))}
        </div>
      </div>

      {initError && (
        <p className="market-error" role="alert">
          Multi-Chart konnte nicht gestartet werden: {initError}
        </p>
      )}

      <div className="market-sync-bar">
        <div className="market-row market-grow">
          <strong>Kopplung</strong>
          <span className="market-muted market-small">
            Gruppe A teilt Symbol, Intervall, Ansicht und Fadenkreuz. Einzelne
            Zellen bleiben unabhängig; Intervallwechsel betreffen nur die
            Gruppe.
          </span>
        </div>
        <div className="market-row">
          {cellInfos.map((cell) => (
            <label
              key={cell.id}
              className={
                grouped[cell.id]
                  ? "market-chip market-chip-active"
                  : "market-chip"
              }
              title={`Zelle ${cell.id} · ${cell.symbol || "leer"}`}
            >
              <input
                type="checkbox"
                checked={Boolean(grouped[cell.id])}
                onChange={() => toggleGroup(cell.id)}
              />
              {cell.id.toUpperCase()} · {cell.symbol || "leer"}
              {cell.active ? " · aktiv" : ""}
            </label>
          ))}
          <Button
            onClick={coupleFirstTwo}
            disabled={!ws || cellInfos.length < 2}
            title="Erste zwei Zellen zu Gruppe A koppeln"
          >
            Erste zwei koppeln
          </Button>
        </div>
      </div>

      <div className="market-chart-frame">
        <div
          className="market-vela market-vela-grid"
          ref={containerRef}
          aria-label="Vela Multi-Chart-Arbeitsfläche"
        />
        {!hasSymbols && (
          <div className="market-chart-overlay">
            <h2>Keine Symbole für den Multi-Chart</h2>
            <p className="market-muted">
              Füge Instrumente über die Symbolsuche (D03) zur Watchlist hinzu
              oder öffne ein Symbol von dort im Chart. Leere Zellen bleiben ohne
              Kursdaten.
            </p>
          </div>
        )}
      </div>

      <WorkspaceActions
        controller={controller}
        p={p}
        templates={false}
        screenshot
      />
      <p className="market-foot market-muted market-small">
        Layout, Zellenzustand, Zeichnungen und Kopplung werden im Workspace
        „grid“ lokal und optional auf dem Server gespeichert. Der
        Layout-Dropdown der Vela-Leiste bleibt verfügbar (auch für eigene Raster
        wie 3×2).
      </p>
    </div>
  );
}
