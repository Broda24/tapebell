import { useEffect, useState } from "react";
import type { CellSeed } from "@luxalgo/vela/workspace";
import { Save, X } from "lucide-react";
import { Button, Tool } from "@tapebell/ui";
import type { FeatureProps } from "../feature";
import { FeedStatusPill, WorkspaceActions } from "./components";
import { toApiInterval } from "./client";
import { HostSearchModal } from "./HostSearch";
import { openCellPicker } from "./cellPicker";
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
  label: string;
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
  const { containerRef, ws, store, ready, initError, openSymbolSearch } = controller;
  const [layoutId, setLayoutId] = useState("4");
  const [cellInfos, setCellInfos] = useState<CellInfo[]>([]);
  const [grouped, setGrouped] = useState<Record<string, string>>({});
  const [panelOpen, setPanelOpen] = useState(false);

  useEffect(() => {
    if (!ws || !ready) return;
    // Vela emits cell events mid-rebuild and during destroy, before cleanup.
    let disposed = false;
    let queued = false;
    const refresh = () => {
      if (queued || disposed) return;
      queued = true;
      queueMicrotask(() => {
        queued = false;
        if (disposed) return;
        let activeId: string;
        try {
          activeId = ws.active.id;
        } catch {
          // No nullable active getter. The next activation retries the snapshot.
          return;
        }
        const live = ws.cells();
        if (!live.some(cell => cell.id === activeId)) return;
        const link = ws.sync.state().timeframe;
        const next: Record<string, string> = {};
        for (const { id } of live) {
          // A single selection remains checked while the user picks a peer.
          if (link && typeof link === "object") {
            const group = link[id];
            if (group && group !== `solo_${id}`) next[id] = group;
          } else if (link === true) next[id] = "a";
        }
        setGrouped(next);
        setCellInfos(live.map((cell, index) => ({
          label: `C${index + 1}`,
          id: cell.id,
          symbol: bareSymbol(cell.chart.market.symbol ?? ""),
          timeframe: cell.chart.market.timeframe ?? "",
          active: cell.id === activeId,
        })));
        setLayoutId(ws.layout.id);
      });
    };
    refresh();
    const offs = [
      ws.on("layout:changed", refresh),
      ws.on("cell:created", refresh),
      ws.on("cell:destroyed", refresh),
      ws.on("cell:active", refresh),
      ws.on("state:changed", refresh),
    ];
    return () => {
      disposed = true;
      offs.forEach((off) => off());
    };
  }, [ws, ready]);

  // Give every empty Vela cell its own clickable placeholder and keep the
  // shared topbar symbol button labelled instead of blank while it is active.
  useEffect(() => {
    const root = containerRef.current;
    if (!root || !ws || !ready) return;
    const infoById = new Map(cellInfos.map((cell) => [cell.id, cell]));
    const syncEmptyCells = () => {
      root
        .querySelectorAll<HTMLElement>(".vela-cell[data-cell-id]")
        .forEach((cellEl) => {
          const cellId = cellEl.dataset.cellId ?? "";
          const info = infoById.get(cellId);
          if (!info) return;
          const empty = !info.symbol;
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
              `Symbol für Zelle ${info.label} wählen`,
            );
            button.title = "Symbolsuche für diese Zelle öffnen";
            button.addEventListener("click", (event) => {
              event.preventDefault();
              event.stopPropagation();
              openCellPicker(ws, cellId, openSymbolSearch);
            });
            overlay.append(strong, button);
            cellEl.appendChild(overlay);
          } else if (empty && existing) {
            existing.querySelector("button")?.setAttribute(
              "aria-label", `Symbol für Zelle ${info.label} wählen`,
            );
          } else if (existing) {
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
    return () => observer.disconnect();
  }, [containerRef, ws, ready, cellInfos, openSymbolSearch]);

  // Pointer-down can activate a cell before click. Keep its actual button mounted.
  useEffect(() => {
    const root = containerRef.current;
    if (!root || !ws) return;
    return () => {
      root
        .querySelectorAll(".market-cell-empty")
        .forEach((element) => element.remove());
    };
  }, [containerRef, ws]);

  const active = cellInfos.find(cell => cell.active);
  const joinGroup = (active && grouped[active.id]) || Object.values(grouped)[0] || "a";
  const multipleGroups = new Set(Object.values(grouped)).size > 1;

  function toggleGroup(id: string) {
    if (!ws) return;
    const next = { ...grouped };
    if (grouped[id]) delete next[id];
    else next[id] = joinGroup;
    // Persisted workspaces can have distinct maps for each kind of sync.
    // A checkbox edits only its own cell, including when leaving a group.
    const previous = ws.sync.state();
    for (const kind of SYNC_KINDS) {
      const link = previous[kind];
      if (!link && !next[id]) continue;
      const map = typeof link === "object" && link
        ? { ...link }
        : Object.fromEntries(ws.cells().map(cell => [cell.id, link ? "a" : `solo_${cell.id}`]));
      map[id] = next[id] ?? `solo_${id}`;
      ws.sync.set(kind, map);
    }
    setGrouped(next);
  }

  function coupleFirstTwo() {
    if (!ws) return;
    const ids = ws.cells().map(cell => cell.id);
    if (ids.length < 2) return;
    const map = Object.fromEntries(ids.map((id, i) => [id, i < 2 ? "a" : `solo_${id}`]));
    for (const kind of SYNC_KINDS) ws.sync.set(kind, map);
    setGrouped({ [ids[0]!]: "a", [ids[1]!]: "a" });
  }

  const feeds = new Map<string, { cell: CellInfo; labels: string[] }>();
  for (const cell of cellInfos) {
    if (!cell.symbol) continue;
    const key = `${cell.symbol}|${cell.timeframe}`;
    const entry = feeds.get(key) ?? { cell, labels: [] };
    entry.labels.push(cell.label);
    feeds.set(key, entry);
  }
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
        ? "Zellen C1 und C2 müssen zuerst ein Symbol haben"
        : "Zellen C1 und C2 koppeln, übrige Zellen lösen (Symbol, Intervall, Ansicht, Fadenkreuz)";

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
            title="Die Gruppe teilt Symbol, Intervall, Ansicht und Fadenkreuz. Einzelne Zellen bleiben unabhängig; Intervallwechsel betreffen nur die Gruppe."
          >
            <span className="market-coupling-label" id="coupling-scope">
              Gemeinsam: Symbol, Intervall, Ansicht und Fadenkreuz
              {multipleGroups && ` · Neue Kopplung mit Gruppe ${joinGroup}`}
            </span>
            {cellInfos.map((cell) => (
              <label
                key={cell.id}
                className={
                  grouped[cell.id]
                    ? "market-chip market-chip-active market-coupling-chip"
                    : "market-chip market-coupling-chip"
                }
                title={`Zelle ${cell.label} · ${cell.symbol || "leer"} · ${grouped[cell.id] ? `Aus Gruppe ${grouped[cell.id]} lösen` : `Mit Gruppe ${joinGroup} koppeln`}`}
              >
                <input
                  type="checkbox"
                  aria-describedby="coupling-scope"
                  checked={Boolean(grouped[cell.id])}
                  aria-label={`Zelle ${cell.label} koppeln (${cell.symbol || "leer"}${cell.active ? ", aktiv" : ""}${grouped[cell.id] ? `, Gruppe ${grouped[cell.id]}` : ""})`}
                  onChange={() => toggleGroup(cell.id)}
                />
                <span>
                  {cell.label}{multipleGroups && grouped[cell.id] ? ` · ${grouped[cell.id]}` : ""}{cell.active ? " · aktiv" : ""} · {cell.symbol || "leer"}
                </span>
              </label>
            ))}
            <Button
              onClick={coupleFirstTwo}
              disabled={!canCoupleFirstTwo}
              title={coupleTitle}
              aria-describedby="coupling-scope"
              aria-label="C1 + C2 koppeln, übrige Zellen lösen"
            >
              C1 + C2 koppeln
            </Button>
          </div>
        </div>
        <div className="market-row market-multichart-meta">
          {Array.from(feeds, ([key, { cell, labels }]) => (
            <span className="market-cell-feed" key={key} tabIndex={0}>
              {labels.join("/")} · {cell.symbol}
              <FeedStatusPill store={store} symbol={cell.symbol} p={p}
                interval={toApiInterval(cell.timeframe) ?? cell.timeframe} />
            </span>
          ))}
          <Button disabled={!active?.symbol} onClick={() => active && ws?.cell(active.id)?.resetView()}
            title="Ansicht der aktiven Zelle auf die gesamte Historie zurücksetzen">
            {active?.label} · Letzte Kerze
          </Button>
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
