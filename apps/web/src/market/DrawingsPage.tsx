import { useCallback, useEffect, useRef, useState } from "react";
import type { SerializedDrawing } from "@luxalgo/vela";
import { drawingTypes } from "@luxalgo/vela/plugin";
import { Eye, EyeOff, Lock, LockOpen, Trash2 } from "lucide-react";
import { Button, Panel, Tool } from "@tapebell/ui";
import type { FeatureProps } from "../feature";
import { describeMarketError, formatNumber, formatTime } from "./client";
import { FeedStatusPill, WorkspaceActions } from "./components";
import { CUSTOM_DRAWING_TOOLS } from "./drawingTools";
import { bareSymbol } from "./provider";
import { useNavigationSymbol, useWorkspace } from "./useWorkspace";

const TOOL_LABELS: Record<string, string> = {
  trendline: "Trendlinie",
  hline: "Horizontale Linie",
  vline: "Vertikale Linie",
  fibretracement: "Fibonacci-Retracement",
};

interface ToolInfo {
  type: string;
  label: string;
  group: string;
}

const SNAP_ORDER = ["off", "weak", "strong"] as const;
type SnapMode = (typeof SNAP_ORDER)[number];
type DrawMode = "measure" | "eraser" | null;

/** D05 – Zeichnungen: Vela-Werkzeuge, Modi, Undo/Redo und Objektbaum über die SDK-API. */
export function DrawingsPage({ p, symbol }: FeatureProps) {
  const navigationSymbol = useNavigationSymbol(symbol, p);
  const seedSymbol = navigationSymbol || p.watchlist[0] || "";
  const controller = useWorkspace({
    id: "desk",
    layout: false,
    seedSymbol: seedSymbol || undefined,
    symbol: navigationSymbol || undefined,
    timeframe: "D",
    p,
    followSymbol: navigationSymbol !== "",
    drawingToolbar: true,
  });
  const { containerRef, ws, store, ready, initError } = controller;
  const [drawings, setDrawings] = useState<SerializedDrawing[]>([]);
  const [tool, setTool] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [chartSymbol, setChartSymbol] = useState(seedSymbol);
  const [message, setMessage] = useState<string | null>(null);
  const [toolCatalog, setToolCatalog] = useState<ToolInfo[]>([]);
  const [toolFilter, setToolFilter] = useState("");
  const [toolGroup, setToolGroup] = useState("all");
  const [snapMode, setSnapMode] = useState<SnapMode>("off");
  const [stayMode, setStayMode] = useState(false);
  const [drawMode, setDrawMode] = useState<DrawMode>(null);
  const [canUndo, setCanUndo] = useState(false);
  const [canRedo, setCanRedo] = useState(false);
  const refreshRef = useRef<() => void>(() => undefined);

  useEffect(() => {
    if (!ws || !ready) return;
    let disposed = false;
    let chartOffs: Array<() => void> = [];

    const refresh = () => {
      try {
        const chart = ws.chart;
        const list = chart.drawings.all();
        setDrawings(list);
        setSelectedId((current) =>
          current && list.some((item) => item.id === current) ? current : null,
        );
        setTool(chart.drawings.getTool());
        setSnapMode(chart.drawings.getSnapMode());
        setStayMode(chart.drawings.getStayMode());
        setDrawMode(chart.drawings.getMode());
        setCanUndo(chart.drawings.canUndo());
        setCanRedo(chart.drawings.canRedo());
        setChartSymbol(bareSymbol(chart.market.symbol ?? ""));
        const catalog = drawingTypes(chart.i18n);
        setToolCatalog(
          catalog.map((item) => ({
            type: item.type,
            label:
              typeof item.label === "string" ? item.label : String(item.label),
            group: item.group,
          })),
        );
      } catch {
        // Chart replaced during applyState; the next bind refreshes.
      }
    };
    refreshRef.current = refresh;

    const bind = () => {
      if (disposed) return;
      for (const off of chartOffs) off();
      chartOffs = [];
      try {
        const chart = ws.chart;
        const events = [
          "drawing:created",
          "drawing:edited",
          "drawing:removed",
          "drawing:replaced",
          "drawing:history",
          "drawing:groups",
          "drawing:tool",
          "drawing:snap",
          "drawing:stay",
          "drawing:mode",
          "drawing:types",
          "drawing:defaults",
          "drawing:templates",
          "drawing:selected",
          "market:changed",
        ] as const;
        for (const event of events) chartOffs.push(chart.on(event, refresh));
        chartOffs.push(
          chart.on("drawing:selected", ({ id }) => setSelectedId(id)),
        );
      } catch {
        // Chart not ready yet.
      }
      refresh();
    };
    bind();

    const wsOffs = [
      ws.on("cell:created", bind),
      ws.on("cell:destroyed", bind),
      ws.on("cell:active", bind),
      ws.on("locale:changed", refresh),
      ws.on("state:changed", refresh),
    ];
    return () => {
      disposed = true;
      for (const off of chartOffs) off();
      for (const off of wsOffs) off();
      refreshRef.current = () => undefined;
    };
  }, [ws, ready]);

  const refresh = useCallback(() => refreshRef.current(), []);

  function toolLabel(type: string): string {
    return (
      toolCatalog.find((item) => item.type === type)?.label ??
      TOOL_LABELS[type] ??
      type
    );
  }

  function arm(next: string | null) {
    if (!ws) return;
    try {
      // Leaving measure/eraser before arming a tool mirrors the renderer's own exclusivity.
      if (next !== null) ws.chart.drawings.setMode(null);
      ws.chart.drawings.setTool(next);
      refresh();
    } catch (error) {
      setMessage(
        `Werkzeug konnte nicht gewählt werden: ${describeMarketError(error)}`,
      );
    }
  }

  function chooseMode(next: DrawMode) {
    if (!ws) return;
    try {
      ws.chart.drawings.setMode(next);
      refresh();
    } catch (error) {
      setMessage(
        `Modus konnte nicht gewählt werden: ${describeMarketError(error)}`,
      );
    }
  }

  function cycleSnap() {
    if (!ws) return;
    const next =
      SNAP_ORDER[(SNAP_ORDER.indexOf(snapMode) + 1) % SNAP_ORDER.length]!;
    try {
      ws.chart.drawings.setSnapMode(next);
      refresh();
    } catch (error) {
      setMessage(
        `Magnet konnte nicht gesetzt werden: ${describeMarketError(error)}`,
      );
    }
  }

  function toggleStay() {
    if (!ws) return;
    try {
      ws.chart.drawings.setStayMode(!stayMode);
      refresh();
    } catch (error) {
      setMessage(
        `Zeichenmodus konnte nicht gesetzt werden: ${describeMarketError(error)}`,
      );
    }
  }

  function undo() {
    if (!ws || !canUndo) return;
    ws.chart.drawings.undo();
    refresh();
  }

  function redo() {
    if (!ws || !canRedo) return;
    ws.chart.drawings.redo();
    refresh();
  }

  function duplicateSelected() {
    if (!ws || !selectedId) return;
    try {
      const before = ws.chart.drawings.all().length;
      ws.chart.drawings.duplicate([selectedId]);
      const after = ws.chart.drawings.all().length;
      refresh();
      setMessage(
        after > before
          ? "Ausgewählte Zeichnung dupliziert."
          : "Duplizieren wurde vom Renderer nicht ausgeführt.",
      );
    } catch (error) {
      setMessage(`Duplizieren nicht möglich: ${describeMarketError(error)}`);
    }
  }

  function reorderSelected(direction: "front" | "back") {
    if (!ws || !selectedId) return;
    try {
      if (direction === "front") ws.chart.drawings.bringToFront(selectedId);
      else ws.chart.drawings.sendToBack(selectedId);
      refresh();
    } catch (error) {
      setMessage(`Reihenfolge nicht änderbar: ${describeMarketError(error)}`);
    }
  }

  function toggleLock(drawing: SerializedDrawing) {
    if (!ws) return;
    ws.chart.drawings.lock(drawing.id, !drawing.locked);
    refresh();
  }

  function toggleVisible(drawing: SerializedDrawing) {
    if (!ws) return;
    ws.chart.drawings.show(drawing.id, !drawing.visible);
    refresh();
  }

  function remove(drawing: SerializedDrawing) {
    if (!ws) return;
    ws.chart.drawings.remove(drawing.id);
    refresh();
  }

  function clearAll() {
    if (!ws || drawings.length === 0) return;
    if (!window.confirm(`Alle ${drawings.length} Zeichnungen löschen?`)) return;
    ws.chart.drawings.clear();
    refresh();
  }

  const groups = [...new Set(toolCatalog.map((item) => item.group))].sort();
  const filteredTools = toolCatalog.filter((item) => {
    if (toolGroup !== "all" && item.group !== toolGroup) return false;
    const query = toolFilter.trim().toLowerCase();
    if (!query) return true;
    return `${item.label} ${item.type} ${item.group}`
      .toLowerCase()
      .includes(query);
  });
  const selectedDrawing =
    drawings.find((item) => item.id === selectedId) ?? null;

  return (
    <div className="market-root market-drawings">
      <div className="market-toolbar">
        <div className="market-row market-grow">
          <h1>Zeichnungen</h1>
          <span className="market-symbol-badge">
            {chartSymbol || "Kein Symbol"}
          </span>
          <Button
            className={tool === "fibretracement" ? "primary" : ""}
            onClick={() => arm("fibretracement")}
          >
            Fibonacci zeichnen
          </Button>
          <Button
            className={tool === "trendline" ? "primary" : ""}
            onClick={() => arm("trendline")}
          >
            Trendlinie
          </Button>
          {CUSTOM_DRAWING_TOOLS.map((item) => (
            <Button
              key={item.id}
              className={tool === item.id ? "primary" : ""}
              title={item.description}
              onClick={() => arm(item.id)}
            >
              {item.label}
            </Button>
          ))}
          <Button onClick={() => arm(null)}>Auswahl</Button>
          <Button onClick={undo} disabled={!canUndo}>
            Rückgängig
          </Button>
          <Button onClick={redo} disabled={!canRedo}>
            Wiederholen
          </Button>
          <Button onClick={clearAll} disabled={drawings.length === 0}>
            <Trash2 />
            Alles löschen
          </Button>
        </div>
        <FeedStatusPill store={store} symbol={chartSymbol || null} p={p} />
      </div>

      {initError && (
        <p className="market-error" role="alert">
          Chart konnte nicht gestartet werden: {initError}
        </p>
      )}
      {message && (
        <div className="market-banner" role="status">
          <span>{message}</span>
        </div>
      )}
      {(tool || drawMode) && (
        <p className="market-muted market-small">
          {tool
            ? `Aktives Werkzeug: ${toolLabel(tool)}. Anker durch Klicks auf den Chart setzen; Escape beendet das Werkzeug.`
            : drawMode === "measure"
              ? "Messmodus aktiv: Start- und Endpunkt im Chart wählen; Escape beendet die Messung."
              : "Radierer aktiv: Zeichnung anklicken oder über mehrere ziehen; Escape beendet den Modus."}
        </p>
      )}

      <div className="market-split">
        <div className="market-chart-frame">
          <div
            className="market-vela market-vela-single"
            ref={containerRef}
            aria-label="Vela-Chart mit Zeichenwerkzeugen"
          />
        </div>
        <aside className="market-side">
          <Panel title={`Werkzeuge (${toolCatalog.length})`}>
            <div className="market-panel-body">
              <div className="market-row market-wrap">
                <Button
                  className={!tool && !drawMode ? "primary" : ""}
                  onClick={() => {
                    chooseMode(null);
                    arm(null);
                  }}
                >
                  Auswahl
                </Button>
                <Button
                  className={drawMode === "measure" ? "primary" : ""}
                  onClick={() =>
                    chooseMode(drawMode === "measure" ? null : "measure")
                  }
                >
                  Messen
                </Button>
                <Button
                  className={drawMode === "eraser" ? "primary" : ""}
                  onClick={() =>
                    chooseMode(drawMode === "eraser" ? null : "eraser")
                  }
                >
                  Radierer
                </Button>
                <Button onClick={cycleSnap} title="Fangmodus für neue Anker">
                  Magnet:{" "}
                  {snapMode === "off"
                    ? "aus"
                    : snapMode === "weak"
                      ? "schwach"
                      : "stark"}
                </Button>
                <Button
                  className={stayMode ? "primary" : ""}
                  onClick={toggleStay}
                  title="Werkzeug nach dem Zeichnen aktiv lassen"
                >
                  {stayMode
                    ? "Zeichenmodus bleibt an"
                    : "Zeichenmodus bleibt aus"}
                </Button>
              </div>
              <div className="market-row market-wrap">
                <input
                  aria-label="Vela-Werkzeuge filtern"
                  placeholder="Werkzeug suchen (z. B. Fib, Kanal, Text)"
                  value={toolFilter}
                  onChange={(event) => setToolFilter(event.target.value)}
                />
                <select
                  aria-label="Werkzeuggruppe"
                  value={toolGroup}
                  onChange={(event) => setToolGroup(event.target.value)}
                >
                  <option value="all">Alle Gruppen</option>
                  {groups.map((group) => (
                    <option key={group} value={group}>
                      {group === "tapebell" ? "TAPEBELL" : group}
                    </option>
                  ))}
                </select>
              </div>
              <div className="market-tool-catalog">
                {filteredTools.map((item) => (
                  <button
                    key={item.type}
                    type="button"
                    className={
                      tool === item.type
                        ? "market-tool-item market-tool-item-active"
                        : "market-tool-item"
                    }
                    aria-pressed={tool === item.type}
                    title={`${item.label} · ${item.type} · ${item.group}`}
                    onClick={() => arm(item.type)}
                  >
                    <span>{item.label}</span>
                    <small>
                      {item.group === "tapebell" ? "TAPEBELL" : item.group}
                    </small>
                  </button>
                ))}
                {filteredTools.length === 0 && (
                  <p className="market-muted market-small">
                    Keine passenden Vela-Werkzeuge.
                  </p>
                )}
              </div>
              <p className="market-muted market-small">
                Katalog aus <span className="market-mono">drawingTypes()</span>:{" "}
                {toolCatalog.length} Werkzeuge ={" "}
                {toolCatalog.length - CUSTOM_DRAWING_TOOLS.length}{" "}
                Originalwerkzeuge von Vela 0.11.7 (inkl. Werkzeuge außerhalb der
                Standardleiste) + {CUSTOM_DRAWING_TOOLS.length}{" "}
                TAPEBELL-Werkzeuge (Risikozone (%) und Kursziel) aus{" "}
                <span className="market-mono">defineDrawing()</span>. Die native
                Vela-Leiste bleibt verfügbar; die Gruppe TAPEBELL erscheint dort
                ebenfalls.
              </p>
            </div>
          </Panel>

          <Panel
            title={`Objektbaum (${drawings.length})`}
            action={
              <Button onClick={refresh} title="Liste aus dem Chart neu lesen">
                Aktualisieren
              </Button>
            }
          >
            <div className="market-panel-body">
              {selectedDrawing && (
                <div className="market-row market-wrap">
                  <Button onClick={duplicateSelected}>
                    Auswahl duplizieren
                  </Button>
                  <Button onClick={() => reorderSelected("front")}>
                    Nach vorn
                  </Button>
                  <Button onClick={() => reorderSelected("back")}>
                    Nach hinten
                  </Button>
                </div>
              )}
              {drawings.length === 0 && (
                <p className="market-muted">
                  Noch keine Zeichnungen. Wähle links in der Vela-Werkzeugleiste
                  oder oben ein Werkzeug und setze Anker im Chart.
                </p>
              )}
              <ul className="market-tree">
                {drawings.map((drawing) => {
                  const locked = Boolean(drawing.locked);
                  const visible = drawing.visible !== false;
                  const first = drawing.anchors[0];
                  const second = drawing.anchors[1];
                  return (
                    <li
                      key={drawing.id}
                      className={
                        selectedId === drawing.id
                          ? "market-tree-row market-tree-row-selected"
                          : "market-tree-row"
                      }
                    >
                      <div className="market-tree-main">
                        <button
                          type="button"
                          className="market-tree-title"
                          onClick={() => {
                            setSelectedId(drawing.id);
                            try {
                              ws?.chart.drawings.select([drawing.id]);
                            } catch {
                              // Selection is renderer-gated; the row stays inspectable.
                            }
                          }}
                        >
                          {toolLabel(drawing.type)}
                        </button>
                        <small className="market-muted">
                          {visible ? "sichtbar" : "ausgeblendet"} ·{" "}
                          {locked ? "gesperrt" : "bearbeitbar"} · ID{" "}
                          {drawing.id.slice(0, 8)}
                        </small>
                        {first && (
                          <small className="market-mono">
                            Anker: {formatTime(first.time, p.zone, p.locale)} @{" "}
                            {formatNumber(first.price, 4)}
                            {second
                              ? ` → ${formatTime(second.time, p.zone, p.locale)} @ ${formatNumber(second.price, 4)}`
                              : ""}
                          </small>
                        )}
                      </div>
                      <div className="market-row">
                        <Tool
                          label={locked ? "Entsperren" : "Sperren"}
                          onClick={() => toggleLock(drawing)}
                        >
                          {locked ? <Lock /> : <LockOpen />}
                        </Tool>
                        <Tool
                          label={
                            visible
                              ? "Im Objektbaum ausblenden"
                              : "Wiederherstellen"
                          }
                          onClick={() => toggleVisible(drawing)}
                        >
                          {visible ? <Eye /> : <EyeOff />}
                        </Tool>
                        <Tool
                          label={`${toolLabel(drawing.type)} löschen`}
                          onClick={() => remove(drawing)}
                        >
                          <Trash2 />
                        </Tool>
                      </div>
                    </li>
                  );
                })}
              </ul>
              <p className="market-muted market-small">
                Anker werden als Zeit/Preis in Datenkoordinaten gespeichert und
                bleiben nach Zoom, Intervallwechsel und Reload erhalten. Die
                Liste ist mit dem nativen Vela-Objektbaum (Leiste oben)
                synchron; Gruppen, gespeicherte Stile und Einstellungen werden
                über die Vela-Dialoge und den Workspace-Zustand verwahrt.
                Risikozone und Kursziel speichern zusätzlich ihre Props
                (Beschriftung, Rahmen, Füllung) im Zeichnungsobjekt; eigene
                Stile/Vorlagen der Werkzeuge liegen im Workspace und werden über
                „Vorlage speichern“ mitgesichert.
              </p>
            </div>
          </Panel>
          <WorkspaceActions controller={controller} p={p} screenshot={false} />
        </aside>
      </div>
      <p className="market-foot market-muted market-small">
        Vela 0.11.7 liefert 79 Zeichenwerkzeuge; der Katalog oben wird aus dem
        Originalpaket gelesen. Screenshot Studio und Session-Statistiken findest
        du im Chart-Arbeitsbereich. Dazu kommen zwei TAPEBELL-Werkzeuge
        (Risikozone (%) und Kursziel mit Distanz/Prozent) über die öffentliche
        Vela-SDK-API defineDrawing; nicht enthaltene Fremdwerkzeuge werden nicht
        vorgetäuscht.
      </p>
    </div>
  );
}
