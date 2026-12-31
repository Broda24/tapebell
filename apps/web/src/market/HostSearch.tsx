import { useState } from "react";
import type { Profile } from "@tapebell/contracts";
import { Button, Modal, Tool } from "@tapebell/ui";
import { X } from "lucide-react";
import { SymbolSearchPanel } from "./components";
import type { WorkspaceController, ComparePlacement } from "./useWorkspace";

/**
 * Shared symbol search for every Vela entry point (topbar symbol, keyboard
 * typing, compare button, indicator symbol input, context menu, multi-chart).
 * It queries the real /api/market/search endpoint through SymbolSearchPanel
 * and distinguishes loading, errors and empty result sets.
 */
export function HostSearchModal({
  controller,
  p,
}: {
  controller: WorkspaceController;
  p: Profile;
}) {
  const request = controller.searchRequest;
  if (!request) return null;
  return (
    <HostSearchDialog
      key={request.id}
      controller={controller}
      p={p}
      mode={request.mode}
      initialQuery={request.query}
    />
  );
}

function HostSearchDialog({
  controller,
  p,
  mode,
  initialQuery,
}: {
  controller: WorkspaceController;
  p: Profile;
  mode: "symbol" | "compare" | "input";
  initialQuery: string;
}) {
  const [placement, setPlacement] = useState<ComparePlacement>("same");
  const [tick, setTick] = useState(0);
  void tick;
  let compareItems: ReturnType<
    NonNullable<WorkspaceController["ws"]>["active"]["compareItems"]
  > = [];
  try {
    compareItems = controller.ws?.active.compareItems() ?? [];
  } catch {
    compareItems = [];
  }

  function removeCompare(id: string) {
    controller.removeCompare(id);
    setTick((value) => value + 1);
  }

  let activeSymbol = "";
  try {
    const raw = controller.ws?.active.chart.market.symbol ?? "";
    activeSymbol = raw.replace(/^tapebell:/i, "").toUpperCase();
  } catch {
    activeSymbol = "";
  }

  return (
    <Modal
      title={mode === "compare" ? "Vergleich hinzufügen" : "Symbolsuche"}
      close={controller.closeSearch}
    >
      {mode === "compare" && (
        <div className="host-compare-panel">
          <div className="host-compare-active">
            {compareItems.length === 0 ? (
              <span className="market-muted market-small">
                Noch keine Vergleichssymbole.
              </span>
            ) : (
              compareItems.map((item) => (
                <span key={item.id} className="host-compare-chip">
                  <i
                    className="host-compare-dot"
                    style={{ background: item.color }}
                    aria-hidden="true"
                  />
                  <span>{item.title}</span>
                  <Tool
                    label={`${item.title} aus Vergleich entfernen`}
                    onClick={() => removeCompare(item.id)}
                  >
                    <X />
                  </Tool>
                </span>
              ))
            )}
          </div>
          <label className="market-inline-field host-compare-placement">
            <span>Platzierung</span>
            <select
              aria-label="Platzierung des Vergleichs"
              value={placement}
              onChange={(event) =>
                setPlacement(event.target.value as ComparePlacement)
              }
            >
              <option value="same">Gleiche %-Skala</option>
              <option value="new-scale">Neue Preisskala</option>
              <option value="new-pane">Neues Panel</option>
            </select>
          </label>
        </div>
      )}
      {mode === "symbol" && <p className="market-muted market-small">
        Der Chart lädt den Ticker über das Datenrouting. Die Auswahl speichert
        keine Instrumentzuordnung und ändert die Watchlist nicht.
      </p>}
      <SymbolSearchPanel
        p={p}
        initialQuery={initialQuery}
        selectedSymbol={activeSymbol}
        onPick={(result) => {
          if (mode === "compare") {
            controller.addCompare(result.symbol, placement);
            controller.closeSearch();
          } else {
            controller.pickSearch(result.symbol);
          }
        }}
      />
      <div className="host-search-foot">
        <span className="market-muted market-small">
          {mode === "compare"
            ? "Wähle ein Instrument, um es dem aktiven Chart als Vergleich hinzuzufügen."
            : mode === "input"
              ? "Auswahl wird für das Symbolfeld übernommen."
              : "Auswahl wechselt das Instrument im aktiven Chart."}
        </span>
        <Button onClick={controller.closeSearch}>Abbrechen</Button>
      </div>
    </Modal>
  );
}
