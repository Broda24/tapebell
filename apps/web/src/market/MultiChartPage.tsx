import { useCallback, useEffect, useMemo, useState } from "react";
import type { CellSeed } from "@luxalgo/vela/workspace";
import { Save, X } from "lucide-react";
import { Button, Tool } from "@tapebell/ui";
import type { FeatureProps } from "../feature";
import { FeedStatusPill, WorkspaceActions } from "./components";
import { HostSearchModal } from "./HostSearch";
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
  const [panelOpen, setPanelOpen] = useState(false);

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

  // Give every empty Vela cell its own clickable placeholder and keep the
  // shared topbar symbol button labelled instead of blank while it is active.
  useEffect(() => {
    const root = containerRef.current;
    if (!root || !ws || !ready) return;
    const infoById = new Map(cellInfos.map((cell) => [cell.id, cell]));
    const openPicker = (cellId: string) => {
      try {
        ws.setActiveCell(cellId);
      } catch {
        // The cell may have changed; the shared picker still opens.
      }
      const symbolButton = root.querySelector<HTMLButtonElement>(
        ".vela-widget-topbar .vela-widget-symbol, .vela-widget-symbol",
      );
      if (symbolButton) {
        symbolButton.click();
        return;
      }
      try {
        const internals = ws as unknown as {
          symbolPicker?: { open?: () => void };
        };
        internals.symbolPicker?.open?.();
      } catch {
        // No picker available; keep the placeholder inert.
      }
    };
    const syncEmptyCells = () => {
      root
        .querySelectorAll<HTMLElement>(".vela-cell[data-cell-id]")
        .forEach((cellEl) => {
          const cellId = cellEl.dataset.cellId ?? "";
          const info = infoById.get(cellId);
          const empty = Boolean(info && !info.symbol);
          const existing = cellEl.querySelector<HTMLElement>(
            ":scope > .market-cell-empty",
          );
          if (empty && !existing) {
            const overlay = document.createElement("div");
            overlay.className = "market-cell-empty";
            const strong = document.createElement("strong");
            strong.textContent = "Kein Symbol";
            const button = document.createElement("button");
            button.type = "button";
            button.className = "market-cell-empty-button";
            button.textContent = "Symbol wählen";
            button.setAttribute(
              "aria-label",
              `Symbol für Zelle ${cellId.toUpperCase() || "?"} wählen`,
            );
            button.title = "Symbolsuche für diese Zelle öffnen";
            button.addEventListener("click", (event) => {
              event.preventDefault();
              event.stopPropagation();
              openPicker(cellId);
            });
            overlay.append(strong, button);
            cellEl.appendChild(overlay);
          } else if (!empty && existing) {
            existing.remove();
          }
        });
      const activeInfo = cellInfos.find((cell) => cell.active);
      const topSymbol = root.querySelector<HTMLButtonElement>(
        ".vela-widget-topbar .vela-widget-symbol, .vela-widget-symbol",
      );
      if (topSymbol) {
        if (activeInfo && !activeInfo.symbol) {
          topSymbol.textContent = "Symbol wählen";
          topSymbol.classList.add("market-symbol-empty");
          topSymbol.setAttribute(
            "aria-label",
            "Symbol wählen (Symbolsuche öffnen)",
          );
          topSymbol.title = "Symbol wählen";
        } else {
          const symbol = activeInfo?.symbol ?? "";
          if (topSymbol.classList.contains("market-symbol-empty")) {
            topSymbol.classList.remove("market-symbol-empty");
            topSymbol.textContent = symbol;
          }
          topSymbol.setAttribute(
            "aria-label",
            symbol ? `Symbol ${symbol} wechseln` : "Symbol wählen",
          );
          topSymbol.title = symbol ? `Symbol wechseln (${symbol})` : "Symbol wählen";
        }
      }
    };
    syncEmptyCells();
    const grid = root.querySelector(".vela-ws-grid") ?? root;
    const observer = new MutationObserver(syncEmptyCells);
    observer.observe(grid, { childList: true });
    return () => {
      observer.disconnect();
      root
        .querySelectorAll(".market-cell-empty")
        .forEach((element) => element.remove());
    };
  }, [containerRef, ws, ready, cellInfos]);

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
  const firstTwo = cellInfos.slice(0, 2);
  const firstTwoSymbols = firstTwo.filter((cell) => Boolean(cell.symbol));
  const canCoupleFirstTwo =
    Boolean(ws) &&
    firstTwo.length === 2 &&
    firstTwoSymbols.length === 2;
  const coupleTitle = !ws
    ? "Multi-Chart wird geladen"
    : firstTwo.length < 2
      ? "Mindestens zwei Zellen nötig"
      : firstTwoSymbols.length < 2
        ? "Zellen A und B müssen zuerst ein Symbol haben"
        : "Zellen A und B zu Gruppe A koppeln (Symbol, Intervall, Ansicht, Fadenkreuz)";

  return (
    <div className="market-root market-multichart">
      <div className="market-toolbar market-multichart-toolbar">
        <div className="market-row market-grow">
          <h1>Multi-Chart</h1>
          <select
            className="market-multichart-layout"
            aria-label="Layout wählen"
            value={layoutId}
            onChange={(event) => {
              ws?.setLayout(event.target.value);
              refresh();
            }}
          >
            {LAYOUTS.map((layout) => (
              <option key={layout.id} value={layout.id}>
                {layout.label}
              </option>
            ))}
          </select>
          <div
            className="market-coupling"
            role="group"
            aria-label="Kopplung"
            title="Gruppe A teilt Symbol, Intervall, Ansicht und Fadenkreuz. Einzelne Zellen bleiben unabhängig; Intervallwechsel betreffen nur die Gruppe."
          >
            <span className="market-coupling-label">Kopplung</span>
            {cellInfos.map((cell) => (
              <label
                key={cell.id}
                className={
                  grouped[cell.id]
                    ? "market-chip market-chip-active market-coupling-chip"
                    : "market-chip market-coupling-chip"
                }
                title={`Zelle ${cell.id.toUpperCase()} koppeln · ${cell.symbol || "leer"}`}
              >
                <input
                  type="checkbox"
                  checked={Boolean(grouped[cell.id])}
                  aria-label={`Zelle ${cell.id.toUpperCase()} koppeln${
                    cell.symbol ? ` (${cell.symbol})` : ""
                  }`}
                  onChange={() => toggleGroup(cell.id)}
                />
                <span>
                  {cell.id.toUpperCase()} · {cell.symbol || "leer"}
                  {cell.active ? " · aktiv" : ""}
                </span>
              </label>
            ))}
            <Button
              onClick={coupleFirstTwo}
              disabled={!canCoupleFirstTwo}
              title={coupleTitle}
              aria-label="Zellen A und B koppeln"
            >
              A + B koppeln
            </Button>
          </div>
        </div>
        <div className="market-row market-multichart-meta">
          {symbolsForPills.map((item) => (
            <FeedStatusPill key={item} store={store} symbol={item} p={p} />
          ))}
          <Tool
            label={
              panelOpen
                ? "Arbeitsbereich schließen"
                : "Arbeitsbereich & Vorlagen"
            }
            aria-expanded={panelOpen}
            onClick={() => setPanelOpen((value) => !value)}
          >
            <Save />
          </Tool>
        </div>
      </div>

      {initError && (
        <p className="market-error market-multichart-error" role="alert">
          Multi-Chart konnte nicht gestartet werden: {initError}
        </p>
      )}

      <div className="market-chart-frame">
        <div
          className="market-vela market-vela-grid"
          ref={containerRef}
          aria-label="Vela Multi-Chart-Arbeitsfläche"
        />
      </div>

      {panelOpen && (
        <div
          className="market-rail-panel"
          role="dialog"
          aria-label="Arbeitsbereich"
        >
          <header>
            <strong>Arbeitsbereich</strong>
            <Tool label="Schließen" onClick={() => setPanelOpen(false)}>
              <X />
            </Tool>
          </header>
          <WorkspaceActions
            controller={controller}
            p={p}
            templates={false}
            screenshot
          />
        </div>
      )}
      <HostSearchModal controller={controller} p={p} />
    </div>
  );
}
