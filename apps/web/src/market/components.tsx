import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  Download,
  FolderOpen,
  Plus,
  RefreshCw,
  Save,
  Search,
  Trash2,
  X,
} from "lucide-react";
import type { Profile } from "@tapebell/contracts";
import { Button, Modal, Panel, Tool } from "@tapebell/ui";
import {
  deleteTemplate,
  describeMarketError,
  formatTime,
  getTemplates,
  saveTemplate,
} from "./client";
import { exchangeLabel, uniqueSymbolHit, useSymbolSearch } from "../symbolSearch";
export { useSymbolSearch };
import type { MarketStatusStore, TickerFeedState } from "./status";
import type { SearchResult, TemplateRecord } from "./types";
import {
  buildWatchlistProfile,
  cleanName,
  MAX_TOTAL_SYMBOLS,
  MAX_WATCHLISTS,
  moveItem,
  nameError,
  readWatchlists,
  suggestedListName,
  withActiveSymbols,
  type BuildResult,
  type NamedWatchlist,
} from "./watchlists";
import type { WorkspaceController } from "./useWorkspace";

/** Localized timestamp with a four-digit year (API/search meta "Abrufstand"). */
export function formatFullTimestamp(
  ms: number | null | undefined,
  p: Pick<Profile, "locale" | "zone" | "clock24">,
): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return "—";
  try {
    return new Intl.DateTimeFormat(p.locale, {
      timeZone: p.zone,
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: p.clock24 ? "h23" : "h12",
    }).format(new Date(ms));
  } catch {
    return new Date(ms).toISOString();
  }
}

function sourceDisplayNames(
  source: string,
  sources: string[] = [],
): string[] {
  const raw = sources.length
    ? sources
    : source
        .split("+")
        .map((item) => item.trim())
        .filter(Boolean);
  const seen = new Set<string>();
  const labels: string[] = [];
  for (const item of raw) {
    const key = item.trim().toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    if (key === "yfinance" || key === "yahoo") labels.push("Yahoo Finance");
    else if (key === "alpaca") labels.push("Alpaca");
    else if (key === "local") labels.push("lokale Instrumente");
    else labels.push(item.trim());
  }
  return labels;
}

export function useTickerFeed(
  store: MarketStatusStore,
  symbol: string | null,
): TickerFeedState | undefined {
  const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot);
  return symbol ? snapshot.get(symbol.toUpperCase()) : undefined;
}

export function FeedStatusPill({
  store,
  symbol,
  p,
  interval,
  className = "",
}: {
  store: MarketStatusStore;
  symbol: string | null;
  p: Profile;
  interval?: string;
  className?: string;
}) {
  const latest = useTickerFeed(store, symbol);
  const state = interval && symbol ? store.getSeries(symbol, interval) : latest;
  if (!state || state.state === "idle") {
    return (
      <span className={`market-pill ${className}`} title="Kein Feed aktiv">
        Kein Feed aktiv
      </span>
    );
  }
  if (state.state === "loading") {
    return (
      <span
        className={`market-pill ${className}`}
        title="Daten werden geladen"
      >
        Daten werden geladen …
      </span>
    );
  }
  const delay = state.delayed ? " · verzögert" : interval
    ? state.delayed === false ? " · nicht als verzögert markiert" : " · Verzögerung unbekannt"
    : "";
  const source = `${state.feed ?? "Feed"}${delay}`;
  if (state.state === "cache") {
    const text = `${interval ? `${source} · ` : ""}Offline-Stand ${formatTime(state.cachedAt, p.zone, p.locale)}`;
    return (
      <span
        className={`market-pill market-pill-warn ${className}`}
        title={text}
      >
        <AlertTriangle />
        {text}
      </span>
    );
  }
  if (state.state === "error") {
    const text = `Feedfehler${state.lastError ? `: ${state.lastError}` : ""}`;
    return (
      <span
        className={`market-pill market-pill-error ${className}`}
        role="alert"
        title={text}
      >
        <AlertTriangle />
        {text}
      </span>
    );
  }
  const text = `${source}${
    state.lastFetch ? ` · ${interval ? "Abruf " : ""}${formatTime(state.lastFetch, p.zone, p.locale)}` : ""
  }`;
  return (
    <span
      className={`market-pill market-pill-ok ${className}`}
      title={text}
    >
      <CheckCircle2 />
      {text}
    </span>
  );
}

export function assetLabel(value: string | null): string {
  const key = (value ?? "").toUpperCase();
  if (key === "EQUITY") return "Aktie";
  if (key === "ETF") return "ETF";
  if (key === "MUTUALFUND") return "Fonds";
  if (key === "INDEX") return "Index";
  if (key === "CRYPTOCURRENCY") return "Krypto";
  if (key === "CURRENCY") return "Devisen";
  if (key === "FUTURE") return "Future";
  return value ?? "unbekannt";
}

const SEARCH_FILTERS: Array<{
  id: string;
  label: string;
  types: string[] | null;
}> = [
  { id: "all", label: "Alle", types: null },
  { id: "equity", label: "Aktien", types: ["EQUITY"] },
  { id: "etf", label: "ETFs", types: ["ETF"] },
  { id: "fund", label: "Fonds", types: ["MUTUALFUND"] },
  { id: "index", label: "Indizes", types: ["INDEX"] },
  { id: "crypto", label: "Krypto", types: ["CRYPTOCURRENCY"] },
  { id: "currency", label: "Devisen", types: ["CURRENCY"] },
];

export function SymbolSearchPanel({
  p,
  selectedSymbol,
  selectedResult,
  onPick,
  onOpenChart,
  onAdd,
  canAdd,
  addLabel = "Zur Watchlist",
  initialQuery = "",
  watchlistSymbols,
}: {
  p: Profile;
  selectedSymbol?: string | null;
  selectedResult?: SearchResult | null;
  onPick?: (result: SearchResult) => void;
  onOpenChart?: (result: SearchResult) => void;
  onAdd?: (result: SearchResult) => void;
  canAdd?: (result: SearchResult) => boolean;
  addLabel?: string;
  initialQuery?: string;
  /** Optional optimistic watchlist; defaults to the profile watchlist. */
  watchlistSymbols?: string[];
}) {
  const [query, setQuery] = useState(initialQuery);
  const [filter, setFilter] = useState("all");
  const [active, setActive] = useState(0);
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const search = useSymbolSearch(query, 12);
  const chartHit = uniqueSymbolHit(search.results, selectedSymbol);
  const { loading, error, fetchedAt } = search;
  const filtered = useMemo(() => {
    const spec = SEARCH_FILTERS.find((entry) => entry.id === filter);
    if (!spec?.types) return search.results;
    return search.results.filter((item) =>
      spec.types!.includes(
        (item.quoteType ?? item.assetClass ?? "").toUpperCase(),
      ),
    );
  }, [filter, search.results]);
  const hasQuery = query.trim().length > 0;
  const activeIndex =
    filtered.length === 0 ? -1 : Math.min(active, filtered.length - 1);

  useEffect(() => {
    setActive(0);
  }, [query, filter]);

  useEffect(() => {
    if (activeIndex < 0) return;
    optionRefs.current[activeIndex]?.scrollIntoView({ block: "nearest" });
  }, [activeIndex, filtered.length]);

  return (
    <div className="market-search">
      <div className="market-search-input">
        <Search aria-hidden="true" />
        <input
          aria-label="Symbol suchen"
          placeholder="Ticker, Firmenname oder Teilbegriff, z. B. AAPL, Apple, Nvid"
          value={query}
          maxLength={64}
          autoFocus
          role="combobox"
          aria-expanded={filtered.length > 0}
          aria-controls="market-search-results"
          aria-autocomplete="list"
          aria-activedescendant={
            activeIndex >= 0 ? `market-search-option-${activeIndex}` : undefined
          }
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            if (!filtered.length) return;
            if (event.key === "ArrowDown") {
              event.preventDefault();
              setActive((value) =>
                (Math.min(value, filtered.length - 1) + 1) % filtered.length,
              );
            } else if (event.key === "ArrowUp") {
              event.preventDefault();
              setActive(
                (value) =>
                  (Math.min(value, filtered.length - 1) - 1 + filtered.length) %
                  filtered.length,
              );
            } else if (event.key === "Home") {
              event.preventDefault();
              setActive(0);
            } else if (event.key === "End") {
              event.preventDefault();
              setActive(filtered.length - 1);
            } else if (event.key === "Enter") {
              const target = filtered[activeIndex] ?? filtered[0];
              if (target && onPick) {
                event.preventDefault();
                onPick(target);
              }
            }
          }}
        />
      </div>
      {loading && (
        <p
          className="market-muted market-small market-search-status"
          role="status"
          aria-live="polite"
        >
          Suche läuft …
        </p>
      )}
      <div
        className="market-tabs"
        role="tablist"
        aria-label="Anlageklasse filtern"
      >
        {SEARCH_FILTERS.map((entry) => (
          <button
            key={entry.id}
            type="button"
            role="tab"
            aria-selected={filter === entry.id}
            className={
              filter === entry.id
                ? "market-tab market-tab-active"
                : "market-tab"
            }
            onClick={() => setFilter(entry.id)}
          >
            {entry.label}
          </button>
        ))}
      </div>
      {search.degraded && !loading && (
        <p className="market-muted market-small" role="status">
          {search.message ??
            "Externe Suche nicht verfügbar – lokale SQL-Instrumente als Fallback."}
          {search.localCount > 0 ? ` (${search.localCount} lokal)` : ""}
        </p>
      )}
      {error && !loading && (
        <div className="market-error market-search-error" role="alert">
          <span>{error}</span>
          <Button type="button" onClick={search.retry}>
            Erneut versuchen
          </Button>
        </div>
      )}
      {!hasQuery && (
        <p className="market-muted">
          Suche nach Ticker, Firmenname oder Teilbegriff. Treffer erscheinen
          während der Eingabe; mit Pfeiltasten wählen und Enter übernimmt.
          Handelsplatz, Währung und Quelle stehen je Treffer.
        </p>
      )}
      {hasQuery &&
        !loading &&
        !error &&
        search.searchedQuery &&
        !filtered.length && (
          <p className="market-muted" role="status">
            Keine Treffer für „{search.searchedQuery}“
            {filter !== "all" ? " in diesem Filter" : ""}.
          </p>
        )}
      {filtered.length > 0 && (
        <ul
          id="market-search-results"
          className="market-results"
          role="listbox"
          aria-label="Suchergebnisse"
        >
          {filtered.map((result, index) => {
            const selected = selectedResult === undefined
              ? chartHit === result
              : selectedResult?.symbol === result.symbol &&
                selectedResult.exchange === result.exchange &&
                selectedResult.exchangeCode === result.exchangeCode &&
                selectedResult.source === result.source;
            const currentWatchlist = watchlistSymbols ?? p.watchlist;
            const inWatchlist = currentWatchlist.includes(
              result.symbol.trim().toUpperCase(),
            );
            const addAllowed =
              !inWatchlist && (canAdd ? canAdd(result) : true);
            const activeOption = index === activeIndex;
            const venue = exchangeLabel(result);
            const currencyLabel = result.currency ?? "Währung unbekannt";
            const assetText = assetLabel(
              result.quoteType ?? result.assetClass,
            );
            const sourceLabel =
              result.source === "local"
                ? "lokale Instrumente"
                : result.source === "yfinance"
                  ? "Yahoo Finance"
                  : result.source === "alpaca"
                    ? "Alpaca"
                    : result.source;
            const metaTitle = `${venue} · ${currencyLabel} · ${assetText} · Quelle ${sourceLabel}`;
            return (
              <li
                key={`${result.exchangeCode ?? result.exchange ?? ""}:${result.symbol}:${index}`}
                className={[
                  "market-result",
                  selected ? "market-result-selected" : "",
                  activeOption ? "market-result-active" : "",
                ]
                  .filter(Boolean)
                  .join(" ")}
                role="presentation"
              >
                <button
                  ref={(node) => {
                    optionRefs.current[index] = node;
                  }}
                  id={`market-search-option-${index}`}
                  type="button"
                  role="option"
                  aria-selected={activeOption}
                  className="market-result-main"
                  title={metaTitle}
                  onMouseEnter={() => setActive(index)}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => onPick?.(result)}
                  onFocus={() => setActive(index)}
                >
                  <span className="market-result-head">
                    <span className="market-symbol">{result.symbol}</span>
                    <span
                      className="market-result-name"
                      title={result.name ?? "Name unbekannt"}
                    >
                      {result.name ?? "Name unbekannt"}
                    </span>
                  </span>
                  <span className="market-result-meta" title={metaTitle}>
                    <span>{venue}</span>
                    <span aria-hidden="true">·</span>
                    <span>{currencyLabel}</span>
                    <span aria-hidden="true">·</span>
                    <span>{assetText}</span>
                    {result.source ? (
                      <>
                        <span aria-hidden="true">·</span>
                        <span>{sourceLabel}</span>
                      </>
                    ) : null}
                  </span>
                </button>
                {(onAdd || onOpenChart) && (
                  <div className="market-result-actions">
                    {onAdd && (
                      <Button
                        disabled={!addAllowed}
                        aria-label={
                          inWatchlist
                            ? `${result.symbol} ist bereits in der Watchlist`
                            : `${result.symbol} ${addLabel}`
                        }
                        title={
                          inWatchlist
                            ? "Bereits in der Watchlist"
                            : addAllowed
                              ? "In Watchlist aufnehmen"
                              : "Aufnahme derzeit nicht möglich"
                        }
                        onClick={() => onAdd(result)}
                      >
                        {inWatchlist ? <CheckCircle2 /> : <Plus />}
                        <span>{inWatchlist ? "In Watchlist" : addLabel}</span>
                      </Button>
                    )}
                    {onOpenChart && (
                      <Button
                        onClick={() => onOpenChart(result)}
                        title={`${result.symbol} im Chart öffnen`}
                      >
                        Im Chart
                      </Button>
                    )}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {fetchedAt !== null && filtered.length > 0 && (
        <p className="market-muted market-small market-search-source">
          Quelle:{" "}
          {sourceDisplayNames(search.source, search.sources).join(" + ") ||
            "Symbolsuche"}{" "}
          · Stand {formatFullTimestamp(fetchedAt, p)}
          {search.missing.length
            ? ` · unvollständige Angaben: ${search.missing.slice(0, 4).join(", ")}`
            : ""}
        </p>
      )}
    </div>
  );
}

export function SymbolSearchModal({
  p,
  onClose,
  onPick,
  title = "Symbolsuche",
  initialQuery = "",
}: {
  p: Profile;
  onClose: () => void;
  onPick: (result: SearchResult) => void;
  title?: string;
  initialQuery?: string;
}) {
  return (
    <Modal title={title} close={onClose}>
      <SymbolSearchPanel p={p} onPick={onPick} initialQuery={initialQuery} />
    </Modal>
  );
}

function TemplateDialog({
  mode,
  ws,
  p,
  onClose,
  showNotice,
}: {
  mode: "save" | "load";
  ws: NonNullable<WorkspaceController["ws"]>;
  p: Profile;
  onClose: () => void;
  showNotice: (message: string) => void;
}) {
  const [name, setName] = useState("");
  const [templates, setTemplates] = useState<TemplateRecord[] | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(async () => {
    try {
      const response = await getTemplates();
      setTemplates(response.templates);
    } catch (err) {
      setError(describeMarketError(err));
    }
  }, []);

  useEffect(() => {
    if (mode === "load") void refresh();
  }, [mode, refresh]);

  async function save() {
    const clean = name.trim();
    if (!clean) {
      setError("Bitte einen Namen angeben.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const response = await saveTemplate(clean, ws.getState());
      showNotice(`Vorlage „${response.template.name}“ gespeichert.`);
      onClose();
    } catch (err) {
      setError(describeMarketError(err));
    } finally {
      setBusy(false);
    }
  }

  async function load(template: TemplateRecord) {
    if (
      !window.confirm(
        `Vorlage „${template.name}“ laden? Der aktuelle Arbeitsbereich wird ersetzt; lokale und Serverkopie bleiben als Vorlage erhalten.`,
      )
    ) {
      return;
    }
    ws.applyState(template.state);
    showNotice(`Vorlage „${template.name}“ geladen.`);
    onClose();
  }

  async function remove(template: TemplateRecord) {
    if (!window.confirm(`Vorlage „${template.name}“ löschen?`)) return;
    setBusy(true);
    try {
      await deleteTemplate(template.id);
      await refresh();
    } catch (err) {
      setError(describeMarketError(err));
    } finally {
      setBusy(false);
    }
  }

  if (mode === "save") {
    return (
      <Modal title="Vorlage speichern" close={onClose}>
        <form
          className="market-form"
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <label className="market-field">
            <span>Name der Vorlage (Layout, Zeichnungen, Indikatoren)</span>
            <input
              value={name}
              maxLength={64}
              onChange={(event) => setName(event.target.value)}
              placeholder="z. B. Fib-Setup NVDA"
              autoFocus
            />
          </label>
          {error && <p className="market-error">{error}</p>}
          <p className="market-muted">
            Vorlagen werden gespeichert (max. 20). Bei gleichem Namen wird die
            Vorlage ersetzt.
          </p>
          <Button type="submit" className="primary" disabled={busy}>
            <Save />
            Speichern
          </Button>
        </form>
      </Modal>
    );
  }

  return (
    <Modal title="Vorlage laden" close={onClose}>
      <div className="market-template-list">
        {error && <p className="market-error">{error}</p>}
        {templates === null && !error && (
          <p className="market-muted">Vorlagen werden geladen …</p>
        )}
        {templates !== null && templates.length === 0 && (
          <p className="market-muted">Keine gespeicherten Vorlagen.</p>
        )}
        {templates?.map((template) => (
          <div key={template.id} className="market-template-row">
            <div>
              <strong>{template.name}</strong>
              <small>
                Geändert {formatTime(template.updatedAt, p.zone, p.locale)}
                {template.velaVersion ? ` · Vela ${template.velaVersion}` : ""}
              </small>
            </div>
            <div className="market-row">
              <Button disabled={busy} onClick={() => void load(template)}>
                <FolderOpen />
                Laden
              </Button>
              <Tool
                label={`${template.name} löschen`}
                disabled={busy}
                onClick={() => void remove(template)}
              >
                <Trash2 />
              </Tool>
            </div>
          </div>
        ))}
      </div>
    </Modal>
  );
}

export function WorkspaceActions({
  controller,
  p,
  templates = true,
  screenshot = true,
  onScreenshotStudio,
}: {
  controller: WorkspaceController;
  p: Profile;
  templates?: boolean;
  screenshot?: boolean;
  onScreenshotStudio?: () => void;
}) {
  const [dialog, setDialog] = useState<"save" | "load" | null>(null);
  const { ws, ready, savedAt, revision, dirty, syncing, conflict, notice } =
    controller;
  const disabled = !ws || !ready || syncing;

  return (
    <div className="market-workspace-actions">
      <span className="market-muted market-small">
        Lokal:{" "}
        {savedAt
          ? formatTime(savedAt, p.zone, p.locale)
          : "noch nicht gespeichert"}{" "}
        · Server: {revision > 0 ? `Stand ${revision}` : "nicht gesichert"}
        {dirty ? " · Serverabgleich ausstehend" : ""}
        {controller.localStatus === "error" && " · lokale Sicherung fehlgeschlagen"}
      </span>
      <div className="market-row">
        {templates && (
          <>
            <Button disabled={disabled} onClick={() => setDialog("save")}>
              <Save />
              Vorlage speichern
            </Button>
            <Button disabled={disabled} onClick={() => setDialog("load")}>
              <FolderOpen />
              Vorlage laden
            </Button>
          </>
        )}
        {screenshot && (
          <Button
            disabled={disabled}
            onClick={() =>
              onScreenshotStudio
                ? onScreenshotStudio()
                : ws?.downloadScreenshot()
            }
          >
            <Download />
            {onScreenshotStudio ? "Screenshot Studio" : "Screenshot"}
          </Button>
        )}
        <Button
          disabled={disabled}
          onClick={() => void controller.saveServer()}
        >
          <Save />
          Auf Server sichern
        </Button>
        <Button
          disabled={disabled}
          onClick={() => {
            if (
              window.confirm(
                "Serverstand laden? Der aktuelle lokale Arbeitsbereich wird ersetzt und vorher als Kopie gesichert.",
              )
            ) {
              void controller.loadServer();
            }
          }}
        >
          <RefreshCw />
          Serverstand laden
        </Button>
      </div>
      {conflict && (
        <div className="market-banner market-banner-warn" role="alert">
          <AlertTriangle />
          <span>
            Serverstand ist neuer. Dein lokaler Stand bleibt erhalten.
          </span>
          <Button disabled={disabled} onClick={() => setDialog("save")}>
            Als Vorlage sichern
          </Button>
          <Button
            disabled={disabled}
            onClick={() => {
              if (
                window.confirm("Serverstand laden und lokalen Stand ersetzen?")
              ) {
                void controller.loadServer();
              }
            }}
          >
            Serverstand laden
          </Button>
          <Tool label="Hinweis schließen" onClick={controller.clearConflict}>
            <X />
          </Tool>
        </div>
      )}
      {notice && (
        <div className="market-banner" role="status">
          <span>{notice}</span>
          <Tool label="Meldung schließen" onClick={controller.dismissNotice}>
            <X />
          </Tool>
        </div>
      )}
      {dialog && ws && (
        <TemplateDialog
          mode={dialog}
          ws={ws}
          p={p}
          onClose={() => setDialog(null)}
          showNotice={controller.showNotice}
        />
      )}
    </div>
  );
}

export function WatchlistEditor({
  p,
  commit,
  activeSymbol,
  onOpenChart,
  onSelect,
  busy,
}: {
  p: Profile;
  commit: (profile: Profile) => Promise<boolean>;
  activeSymbol?: string | null;
  onOpenChart?: (symbol: string) => void;
  onSelect?: (symbol: string) => void;
  busy?: boolean;
}) {
  const state = readWatchlists(p);
  const { lists, active } = state;
  const activeIndex = lists.findIndex((list) => list.name === active);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [dialog, setDialog] = useState<"new" | "rename" | null>(null);
  const [draftName, setDraftName] = useState("");
  const [dialogError, setDialogError] = useState<string | null>(null);
  const disabled = pending || Boolean(busy);
  const total = lists.reduce(
    (sum, list) =>
      sum + (list.name === active ? p.watchlist.length : list.symbols.length),
    0,
  );
  const activeSymbols = p.watchlist;

  function currentLists(): NamedWatchlist[] {
    return lists.map((list) => ({
      name: list.name,
      symbols: list.name === active ? [...p.watchlist] : [...list.symbols],
    }));
  }

  async function run(
    result: BuildResult,
    success: string,
  ): Promise<string | null> {
    if (!result.ok) return result.error;
    setPending(true);
    setError(null);
    setMessage(null);
    try {
      const ok = await commit(result.profile);
      if (!ok) {
        return "Lokales Speichern fehlgeschlagen. Die Änderung wurde nicht übernommen; bitte Browser-Speicher prüfen.";
      }
      setMessage(success);
      return null;
    } catch {
      return "Lokales Speichern fehlgeschlagen. Die Änderung wurde nicht übernommen.";
    } finally {
      setPending(false);
    }
  }

  function apply(result: BuildResult, success: string): void {
    void run(result, success).then((problem) => {
      if (problem) setError(problem);
    });
  }

  function switchList(name: string): void {
    if (name === active || disabled) return;
    const result = buildWatchlistProfile(p, currentLists(), name);
    apply(result, `Watchlist „${name}“ ist jetzt aktiv.`);
  }

  function openNew(): void {
    if (lists.length >= MAX_WATCHLISTS) {
      setError(`Höchstens ${MAX_WATCHLISTS} Watchlists werden unterstützt.`);
      return;
    }
    setError(null);
    setDraftName(suggestedListName(lists));
    setDialogError(null);
    setDialog("new");
  }

  function openRename(): void {
    setError(null);
    setDraftName(active);
    setDialogError(null);
    setDialog("rename");
  }

  async function submitDialog(): Promise<void> {
    const name = cleanName(draftName);
    const invalid = nameError(name);
    if (invalid) {
      setDialogError(invalid);
      return;
    }
    const duplicate = lists.some(
      (list) =>
        list.name.toLowerCase() === name.toLowerCase() &&
        !(dialog === "rename" && list.name === active),
    );
    if (duplicate) {
      setDialogError(`Der Name „${name}“ wird bereits verwendet.`);
      return;
    }
    let result: BuildResult;
    let success: string;
    if (dialog === "new") {
      result = buildWatchlistProfile(
        p,
        [...currentLists(), { name, symbols: [] }],
        name,
      );
      success = `Watchlist „${name}“ angelegt und aktiviert.`;
    } else {
      result = buildWatchlistProfile(
        p,
        currentLists().map((list) =>
          list.name === active ? { ...list, name } : list,
        ),
        name,
      );
      success = `Watchlist in „${name}“ umbenannt.`;
    }
    if (!result.ok) {
      setDialogError(result.error);
      return;
    }
    const problem = await run(result, success);
    if (problem) setDialogError(problem);
    else setDialog(null);
  }

  function removeList(): void {
    if (lists.length <= 1) {
      setError("Mindestens eine Watchlist muss bleiben.");
      return;
    }
    if (
      !window.confirm(
        `Watchlist „${active}“ mit ${activeSymbols.length} Symbolen entfernen? Die übrigen Listen bleiben erhalten.`,
      )
    ) {
      return;
    }
    const nextLists = currentLists().filter((list) => list.name !== active);
    const nextActive =
      nextLists[Math.min(Math.max(activeIndex, 0), nextLists.length - 1)]!.name;
    apply(
      buildWatchlistProfile(p, nextLists, nextActive),
      `Watchlist „${active}“ entfernt; „${nextActive}“ ist jetzt aktiv.`,
    );
  }

  function moveList(direction: -1 | 1): void {
    const nextLists = moveItem(
      currentLists(),
      activeIndex,
      activeIndex + direction,
    );
    apply(
      buildWatchlistProfile(p, nextLists, active),
      "Reihenfolge der Watchlists gespeichert.",
    );
  }

  function updateSymbols(nextSymbols: string[], success: string): void {
    apply(withActiveSymbols(p, nextSymbols), success);
  }

  return (
    <div className="market-watchlist">
      <div className="market-list-tabs" role="tablist" aria-label="Watchlists">
        {lists.map((list) => {
          const count =
            list.name === active ? p.watchlist.length : list.symbols.length;
          const selected = list.name === active;
          return (
            <button
              key={list.name}
              type="button"
              role="tab"
              aria-selected={selected}
              disabled={disabled}
              className={
                selected
                  ? "market-list-tab market-list-tab-active"
                  : "market-list-tab"
              }
              onClick={() => switchList(list.name)}
              title={`${list.name} · ${count} Symbole`}
            >
              {list.name}
              <span>{count}</span>
            </button>
          );
        })}
        <Button
          disabled={disabled || lists.length >= MAX_WATCHLISTS}
          title={
            lists.length >= MAX_WATCHLISTS
              ? `Höchstens ${MAX_WATCHLISTS} Watchlists`
              : "Neue benannte Watchlist anlegen und aktivieren"
          }
          onClick={openNew}
        >
          <Plus />
          Neue Liste
        </Button>
      </div>

      <div className="market-row market-wrap market-watch-tools">
        <Button
          disabled={disabled || !active}
          title={`Aktive Liste „${active}“ umbenennen`}
          onClick={openRename}
        >
          Umbenennen
        </Button>
        <Tool
          label="Aktive Watchlist nach oben"
          disabled={disabled || activeIndex <= 0}
          onClick={() => moveList(-1)}
        >
          <ArrowUp />
        </Tool>
        <Tool
          label="Aktive Watchlist nach unten"
          disabled={
            disabled || activeIndex < 0 || activeIndex >= lists.length - 1
          }
          onClick={() => moveList(1)}
        >
          <ArrowDown />
        </Tool>
        <Button
          disabled={disabled || lists.length <= 1}
          title={
            lists.length <= 1
              ? "Mindestens eine Watchlist muss bleiben"
              : "Aktive Watchlist entfernen"
          }
          onClick={removeList}
        >
          <Trash2 />
          Entfernen
        </Button>
        <span className="market-muted market-small">
          Aktiv: {active} · {total}/{MAX_TOTAL_SYMBOLS} Symbole · {lists.length}/
          {MAX_WATCHLISTS} Listen
        </span>
      </div>

      {error && (
        <p className="market-error" role="alert">
          {error}
        </p>
      )}
      {message && (
        <p className="market-muted market-small" role="status">
          {message}
        </p>
      )}

      {activeSymbols.length === 0 && (
        <p className="market-muted">
          Die aktive Liste „{active}“ ist leer. Nutze die Symbolsuche, um ein
          Instrument aufzunehmen, oder wechsle die Watchlist.
        </p>
      )}
      <ul className="market-watchlist-list">
        {activeSymbols.map((symbol, index) => (
          <li
            key={symbol}
            className={
              activeSymbol === symbol
                ? "market-watch-row market-watch-row-active"
                : "market-watch-row"
            }
          >
            <button
              type="button"
              className="market-watch-symbol"
              onClick={() => onSelect?.(symbol)}
              onDoubleClick={() => onOpenChart?.(symbol)}
              title="Auswählen; Doppelklick öffnet den Chart"
            >
              {symbol}
            </button>
            <div className="market-row">
              {onOpenChart && (
                <Button
                  disabled={disabled}
                  title={`${symbol} im Chart öffnen`}
                  aria-label={`${symbol} im Chart öffnen`}
                  onClick={() => onOpenChart(symbol)}
                >
                  Chart
                </Button>
              )}
              <Tool
                label={`${symbol} nach oben`}
                disabled={disabled || index === 0}
                onClick={() => {
                  const next = moveItem(activeSymbols, index, index - 1);
                  updateSymbols(
                    next,
                    `Reihenfolge in „${active}“ gespeichert.`,
                  );
                }}
              >
                <ArrowUp />
              </Tool>
              <Tool
                label={`${symbol} nach unten`}
                disabled={disabled || index === activeSymbols.length - 1}
                onClick={() => {
                  const next = moveItem(activeSymbols, index, index + 1);
                  updateSymbols(
                    next,
                    `Reihenfolge in „${active}“ gespeichert.`,
                  );
                }}
              >
                <ArrowDown />
              </Tool>
              <Tool
                label={`${symbol} aus „${active}“ entfernen`}
                disabled={disabled}
                onClick={() =>
                  updateSymbols(
                    activeSymbols.filter((item) => item !== symbol),
                    `${symbol} aus „${active}“ entfernt.`,
                  )
                }
              >
                <X />
              </Tool>
            </div>
          </li>
        ))}
      </ul>
      <p className="market-muted market-small">
        Lokal gespeichert: maximal {MAX_WATCHLISTS} Listen, 100 Symbole je Liste
        und {MAX_TOTAL_SYMBOLS} Symbole insgesamt. Die aktive Liste gilt für
        alle Ansichten.
      </p>

      {dialog && (
        <Modal
          title={dialog === "new" ? "Neue Watchlist" : "Watchlist umbenennen"}
          close={() => setDialog(null)}
        >
          <form
            className="market-form"
            onSubmit={(event) => {
              event.preventDefault();
              void submitDialog();
            }}
          >
            <label className="market-field">
              <span>Name der Watchlist (1–32 Zeichen)</span>
              <input
                value={draftName}
                maxLength={32}
                autoFocus
                onChange={(event) => setDraftName(event.target.value)}
              />
            </label>
            {dialogError && (
              <p className="market-error" role="alert">
                {dialogError}
              </p>
            )}
            {dialog === "new" && (
              <p className="market-muted market-small">
                Die neue Liste startet leer und wird sofort zur aktiven Liste.
                Bestehende Symbole bleiben in ihren Listen.
              </p>
            )}
            <div className="market-row">
              <Button type="submit" className="primary" disabled={disabled}>
                {dialog === "new" ? "Anlegen" : "Umbenennen"}
              </Button>
              <Button onClick={() => setDialog(null)}>Abbrechen</Button>
            </div>
          </form>
        </Modal>
      )}
    </div>
  );
}

export function PanelSection({
  title,
  action,
  children,
  className = "",
}: {
  title: string;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={`market-panel ${className}`}>
      <Panel title={title} action={action}>
        {children}
      </Panel>
    </div>
  );
}
