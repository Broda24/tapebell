import { useEffect, useMemo, useState } from "react";
import { ArrowRight, CheckCircle2, Plus, Search } from "lucide-react";
import { tickerSymbol } from "@tapebell/contracts";
import { Button, Panel } from "@tapebell/ui";
import type { FeatureProps } from "../feature";
import {
  describeMarketError,
  getInstruments,
  getMeta,
  MarketError,
  openMarketPage,
  reasonLabel,
  saveInstrument,
} from "./client";
import {
  assetLabel,
  formatFullTimestamp,
  SymbolSearchPanel,
  WatchlistEditor,
} from "./components";
import { searchResultProvider } from "../symbolSearch";
import type { InstrumentMeta, InstrumentRecord, SearchResult } from "./types";
import { useNavigationSymbol } from "./useWorkspace";
import { addSymbolToActive, readWatchlists } from "./watchlists";

function providerLabel(provider: string | null | undefined): string {
  const key = (provider ?? "").trim().toLowerCase();
  if (key === "yfinance") return "Yahoo Finance";
  if (key === "alpaca") return "Alpaca";
  if (key === "local") return "lokale Instrumente";
  return provider?.trim() || "unbekannt";
}

function sourceText(
  source: string | null | undefined,
  provider?: string | null,
): string {
  const raw = (source ?? "").trim();
  if (!raw) return providerLabel(provider);
  const parts = raw
    .split("+")
    .map((item) => providerLabel(item))
    .filter(Boolean);
  return [...new Set(parts)].join(" + ");
}

function feedDetail(feed: string | null | undefined, provider?: string | null): string | null {
  const value = (feed ?? "").trim();
  if (!value) return null;
  const lower = value.toLowerCase();
  if (provider && lower === provider.toLowerCase()) return null;
  if (lower === "alpaca_iex" || lower === "iex") return "IEX";
  if (lower === "alpaca_sip" || lower === "sip" || lower === "delayed_sip")
    return "SIP";
  return value;
}

function zoneLabel(zone: string | null | undefined): string {
  const value = (zone ?? "").trim();
  if (!value) return "unbekannt";
  if (/^utc$/i.test(value)) return "UTC";
  const city = value.split("/").pop()?.replace(/_/g, " ").trim();
  return city || value;
}

function sessionRange(value: string | null | undefined): string | null {
  const raw = (value ?? "").trim();
  if (!raw) return null;
  return raw.replace(
    /(\d{1,2}:\d{2})\s*[-–—]\s*(\d{1,2}:\d{2})/,
    "$1–$2",
  );
}

/** D03 – Symbolsuche: equal tickers with venue, currency and source; named profile watchlists. */
export function SearchPage({ p, symbol, go, commit }: FeatureProps) {
  const navigationSymbol = useNavigationSymbol(symbol, p);
  const initial = navigationSymbol || p.watchlist[0] || "";
  const [selection, setSelection] = useState<{
    symbol: string;
    picked?: SearchResult;
    manual?: boolean;
  }>({ symbol: initial });
  const { symbol: selectedSymbol, picked } = selection;
  const [lookup, setLookup] = useState<{
    selection: typeof selection;
    meta?: InstrumentMeta;
    error?: string;
  } | null>(null);
  const current = lookup?.selection === selection ? lookup : null;
  const meta = current?.meta;
  const metaError = current?.error;
  const loading = Boolean(selectedSymbol && !current);
  const [instruments, setInstruments] = useState<InstrumentRecord[]>([]);
  const [recordsState, setRecordsState] = useState<"loading" | "ready" | "error">("loading");
  const [saving, setSaving] = useState<string | null>(null);
  const [saveNotice, setSaveNotice] = useState<{ text: string; failed: boolean } | null>(null);
  const [addition, setAddition] = useState<{
    symbol: string;
    text: string;
    failed: boolean;
  } | null>(null);
  const [manual, setManual] = useState("");
  const [formatError, setFormatError] = useState(false);
  const [busy, setBusy] = useState(false);
  const [justAdded, setJustAdded] = useState<string[]>([]);

  useEffect(() => {
    if (!selectedSymbol) return;
    const controller = new AbortController();
    void getMeta(selectedSymbol, undefined, controller.signal, true)
      .then((metaResult) => {
        if (controller.signal.aborted) return;
        if (metaResult?.symbol !== selectedSymbol || !Array.isArray(metaResult.missing))
          throw new Error("Die Instrumentdaten sind unvollständig oder gehören zu einem anderen Symbol.");
        setLookup({ selection, meta: metaResult });
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        setLookup({
          selection,
          error: error instanceof MarketError
            ? reasonLabel(error.reason) || error.message
            : describeMarketError(error),
        });
      });
    return () => controller.abort();
  }, [selection, selectedSymbol]);

  useEffect(() => {
    const controller = new AbortController();
    void getInstruments()
      .then((result) => {
        if (controller.signal.aborted) return;
        if (!Array.isArray(result?.instruments)) throw new Error("Fehlende Zuordnungen");
        setInstruments(result.instruments);
        setRecordsState("ready");
      })
      .catch(() => {
        if (!controller.signal.aborted) setRecordsState("error");
      });
    return () => controller.abort();
  }, []);

  useEffect(() => {
    setJustAdded((previous) =>
      previous.filter((item) => !p.watchlist.includes(item)),
    );
  }, [p.watchlist]);

  const watchlistNow = useMemo(
    () => [...new Set([...p.watchlist, ...justAdded])],
    [p.watchlist, justAdded],
  );

  const tracked = useMemo(
    () =>
      instruments.find(
        (item) =>
          item.symbol.trim().toUpperCase() === selectedSymbol.toUpperCase(),
      ) ?? null,
    [instruments, selectedSymbol],
  );

  // The quote endpoint resolves tickers, not venues. Never fill gaps in a
  // selected search hit from a different venue or from a saved assignment.
  const preview = picked ?? meta;
  // The server keys assignments by exchange + ticker. A display name can
  // describe several distinct exchange codes.
  const venue = picked?.exchangeCode?.trim() || preview?.exchange?.trim() || null;

  const inWatchlist =
    selectedSymbol !== "" &&
    watchlistNow.includes(selectedSymbol.trim().toUpperCase());

  async function add(symbolToAdd: string) {
    if (busy) return;
    const clean = symbolToAdd.trim().toUpperCase();
    const fail = (text: string) => {
      setAddition({ symbol: clean, text, failed: true });
      return false;
    };
    if (watchlistNow.includes(clean))
      return fail(`${clean} ist bereits in der aktiven Watchlist.`);
    const built = addSymbolToActive(p, clean);
    if (!built.ok) return fail(`${clean}: ${built.error}`);
    setAddition(null);
    setBusy(true);
    try {
      const ok = await commit(built.profile).catch(() => false);
      if (!ok) return fail(`${clean}: Lokales Speichern der Watchlist fehlgeschlagen.`);
      setJustAdded((previous) =>
        previous.includes(clean) ? previous : [...previous, clean],
      );
      setAddition({ symbol: clean, text: `${clean} zur lokalen Watchlist hinzugefügt.`, failed: false });
      return true;
    } finally {
      setBusy(false);
    }
  }

  function select(next: typeof selection) {
    setSelection(next);
    setAddition(null);
    setFormatError(false);
    setSaveNotice(null);
  }

  function manualCheck() {
    const clean = manual.trim().toUpperCase();
    if (!tickerSymbol.safeParse(clean).success) {
      select({ symbol: "" });
      setFormatError(true);
      return;
    }
    select({ symbol: clean, manual: true });
  }

  async function savePreview() {
    if (!preview || !venue || saving || recordsState === "loading") return;
    const label = `${selectedSymbol} · ${venue}`;
    setSaving(label);
    setSaveNotice(null);
    try {
      const { instrument } = await saveInstrument({
        symbol: selectedSymbol,
        name: preview.name,
        exchange: venue,
        currency: preview.currency,
        assetClass: preview.assetClass ?? picked?.quoteType,
        provider: picked ? searchResultProvider(picked) : meta?.provider,
        providerSymbol: selectedSymbol,
        source: picked ? "search" : "manual",
      });
      if (!instrument.instrumentId || instrument.symbol !== selectedSymbol ||
          instrument.exchange !== venue || !Number.isFinite(instrument.selectedAt))
        throw new Error("Der Server hat die Zuordnung nicht bestätigt.");
      setInstruments((previous) => [
        instrument,
        ...previous.filter((item) => item.instrumentId !== instrument.instrumentId),
      ]);
      setSaveNotice({ text: `${label}: Zuordnung auf dem Server gespeichert.`, failed: false });
    } catch (error) {
      setSaveNotice({
        text: `${label}: Speichern der Zuordnung fehlgeschlagen. ${describeMarketError(error)}`,
        failed: true,
      });
    } finally {
      setSaving(null);
    }
  }

  const savedRows = useMemo(() => {
    const order = new Map(
      [...new Set([...p.watchlist, selectedSymbol])].map(
        (item, index) => [item.toUpperCase(), index],
      ),
    );
    return instruments
      .filter((item) => order.has(item.symbol.trim().toUpperCase()))
      .sort(
        (a, b) =>
          (order.get(a.symbol.trim().toUpperCase()) ?? 0) -
          (order.get(b.symbol.trim().toUpperCase()) ?? 0),
      );
  }, [instruments, p.watchlist, selectedSymbol]);

  const dataSource = meta
    ? [
        providerLabel(meta.provider),
        feedDetail(meta.feed, meta.provider),
        meta.replacement ? "Ersatzhistorie" : null,
      ]
        .filter(Boolean)
        .join(" · ")
    : metaError
      ? "nicht verfügbar"
      : "—";
  const regularSession = sessionRange(meta?.session?.regular);
  const extendedSession = sessionRange(meta?.session?.extended);
  const sessionValue = meta
    ? [
        zoneLabel(meta.timezone ?? meta.session?.timezone),
        regularSession ?? (meta.session ? null : "Sitzung unbekannt"),
        extendedSession ? `erweitert ${extendedSession}` : null,
      ]
        .filter(Boolean)
        .join(" · ")
    : "unbekannt";

  return (
    <div className="market-root market-search-page">
      <div className="market-toolbar">
        <div className="market-row market-grow">
          <h1>Symbolsuche</h1>
          <span className="market-muted">
            Handelsplatz, Währung und Quelle je Instrument · benannte Watchlists
          </span>
        </div>
      </div>

      {addition && (
        <div
          id="watchlist-addition"
          className={`market-banner${addition.failed ? " market-banner-warn" : ""}`}
          role={addition.failed ? "alert" : "status"}
        >
          <span>{addition.text}</span>
        </div>
      )}

      <div className="market-two-column">
        <div className="market-column">
          <Panel title="Instrumente suchen">
            <div className="market-panel-body">
              <p className="market-muted market-small">
                Auswahl und Prüfung zeigen eine Vorschau. „Zur Watchlist“ ergänzt
                nur den Ticker in der lokalen Liste. Eine Zuordnung zum Handelsplatz
                speicherst du separat auf dem Server.
              </p>
              <SymbolSearchPanel
                p={p}
                selectedResult={picked ?? null}
                onPick={(result) => select({ symbol: result.symbol, picked: result })}
                onAdd={(result) => void add(result.symbol)}
                canAdd={() => !busy}
                addLabel="Zur Watchlist"
                watchlistSymbols={watchlistNow}
              />
              <div className="market-manual">
                <h2>Symbol direkt prüfen</h2>
                <p className="market-muted market-small">
                  Exaktes Tickerkürzel eingeben. Die Abfrage funktioniert auch
                  für vorhandene Ticker und bei voller Watchlist.
                </p>
                <div className="market-row">
                  <input
                    aria-label="Symbol exakt eingeben"
                    aria-invalid={formatError}
                    aria-describedby={formatError ? "ticker-format-error" : undefined}
                    placeholder="z. B. SAP.DE"
                    value={manual}
                    onChange={(event) => {
                      setManual(event.target.value.toUpperCase());
                      setFormatError(false);
                      setAddition(null);
                      if (selection.manual) select({ symbol: "" });
                    }}
                    onKeyDown={(event) => {
                      if (event.key === "Enter" && !event.nativeEvent.isComposing)
                        manualCheck();
                    }}
                  />
                  <Button onClick={manualCheck}>
                    <Search />
                    Prüfen
                  </Button>
                </div>
                {formatError && (
                  <p id="ticker-format-error" className="market-error" role="alert">
                    Ungültiges Tickerformat. 1–31 Zeichen, zuerst Buchstabe oder
                    Ziffer, danach auch Punkt, Doppelpunkt, ^, / oder Bindestrich.
                  </p>
                )}
                {!formatError && selection.manual && manual.trim() === selectedSymbol && (
                  <p role="status" className="market-small">
                    {loading ? `Prüfe ${selectedSymbol} …` : meta
                      ? `${selectedSymbol}: Instrumentdaten abgerufen. ${inWatchlist ? "Bereits in der aktiven Watchlist." : ""}`
                      : `Prüfung für ${selectedSymbol} fehlgeschlagen.`}
                  </p>
                )}
              </div>
            </div>
          </Panel>

          <Panel title="Instrumentvorschau">
            <div className="market-panel-body">
              {saving && (
                <p className="market-small" role="status">
                  {saving}: Speichere Zuordnung auf dem Server …
                </p>
              )}
              {saveNotice && (
                <p className={saveNotice.failed ? "market-error" : "market-small"}
                  role={saveNotice.failed ? "alert" : "status"}>{saveNotice.text}</p>
              )}
              {!selectedSymbol && (
                <p className="market-muted">
                  Wähle einen Suchtreffer oder ein Symbol aus der Watchlist.
                </p>
              )}
              {selectedSymbol && (
                <>
                  <div className="market-detail-head">
                    <span className="market-symbol-badge market-symbol-badge-large">
                      {selectedSymbol}
                    </span>
                    <strong>{preview?.name ?? "Name unbekannt"}</strong>
                    {loading && (
                      <span className="market-muted">
                        Instrumentdaten werden geladen …
                      </span>
                    )}
                  </div>
                  <dl className="market-facts">
                    <div>
                      <dt>Handelsplatz</dt>
                      <dd>
                        {preview?.exchange || venue || "unbekannt"}
                        {preview?.exchange && venue !== preview.exchange ? ` (${venue})` : ""}
                      </dd>
                    </div>
                    <div>
                      <dt>Währung</dt>
                      <dd>{preview?.currency ?? "unbekannt"}</dd>
                    </div>
                    <div>
                      <dt>Anlageklasse</dt>
                      <dd>{assetLabel(picked?.quoteType ?? preview?.assetClass ?? null)}</dd>
                    </div>
                    {picked && (
                      <div>
                        <dt>Suchquelle</dt>
                        <dd>{sourceText(picked.source)}</dd>
                      </div>
                    )}
                    <div>
                      <dt>Kursabfrage für {selectedSymbol}</dt>
                      <dd>{dataSource}{meta && ` · ${meta.exchange ?? "Handelsplatz unbekannt"} · ${meta.currency ?? "Währung unbekannt"}`}</dd>
                    </div>
                    <div>
                      <dt>Verzögerung</dt>
                      <dd>
                        {meta
                          ? meta.delayed
                            ? "verzögert"
                            : "nicht verzögert"
                          : "—"}
                      </dd>
                    </div>
                    <div>
                      <dt>Zeitzone / Sitzung</dt>
                      <dd title={sessionValue}>{sessionValue}</dd>
                    </div>
                    <div>
                      <dt>Abrufstand</dt>
                      <dd>
                        {meta
                          ? formatFullTimestamp(meta.fetchedAt, p)
                          : "—"}
                      </dd>
                    </div>
                  </dl>
                  {meta && meta.missing.length > 0 && (
                    <p className="market-muted market-small">
                      Fehlende Angaben der Quelle: {meta.missing.join(", ")}
                    </p>
                  )}
                  {metaError && (
                    <p className="market-error" role="alert">
                      Instrumentdaten nicht verfügbar: {metaError}
                    </p>
                  )}
                  <p className="market-small">
                    Zuletzt auf dem Server bestätigt für {selectedSymbol}:{" "}
                    {tracked
                      ? `${tracked.exchange ?? "Handelsplatz unbekannt"} · ${tracked.currency ?? "Währung unbekannt"} · ${providerLabel(tracked.provider)} · ${formatFullTimestamp(tracked.selectedAt, p)}`
                      : recordsState === "loading" ? "wird geladen …"
                        : recordsState === "error" ? "Abruf fehlgeschlagen"
                          : "keine Zuordnung im abgerufenen Stand"}
                  </p>
                  <div className="market-row market-wrap">
                    <Button
                      className="primary"
                      disabled={busy || inWatchlist || !preview}
                      aria-describedby={addition?.symbol === selectedSymbol ? "watchlist-addition" : undefined}
                      onClick={() => void add(selectedSymbol)}
                    >
                      {inWatchlist ? <CheckCircle2 /> : <Plus />}
                      {inWatchlist ? "In Watchlist" : "Zur Watchlist"}
                    </Button>
                    <Button disabled={!venue || saving !== null || recordsState === "loading"}
                      onClick={() => void savePreview()}>
                      Zuordnung auf Server speichern
                    </Button>
                    {preview && !venue && <span className="market-muted market-small">
                      Ohne Handelsplatz kann keine Zuordnung gespeichert werden.
                    </span>}
                    <Button onClick={() => select({ symbol: "" })}>
                      Vorschau schließen
                    </Button>
                    <Button
                      onClick={() => openMarketPage(go, "D01", selectedSymbol)}
                    >
                      <ArrowRight />
                      Im Chart öffnen
                    </Button>
                    <Button
                      onClick={() => openMarketPage(go, "D02", selectedSymbol)}
                    >
                      <ArrowRight />
                      Im Multi-Chart
                    </Button>
                  </div>
                </>
              )}
            </div>
          </Panel>
        </div>

        <div className="market-column">
          <Panel
            title={`Watchlist „${readWatchlists(p).active}“ (${p.watchlist.length}/100)`}
          >
            <div className="market-panel-body">
              <WatchlistEditor
                p={p}
                commit={commit}
                activeSymbol={selectedSymbol}
                busy={busy}
                onSelect={(item) => select({ symbol: item })}
                onOpenChart={(item) => openMarketPage(go, "D01", item)}
              />
            </div>
          </Panel>
          {savedRows.length > 0 && (
            <Panel
              title={`Gespeicherte Instrumentzuordnung (${savedRows.length})`}
            >
              <div className="market-panel-body">
                <div className="market-table-scroll">
                  <table className="market-table">
                    <thead>
                      <tr>
                        <th>Instrument</th>
                        <th>Handelsplatz</th>
                        <th>Währung</th>
                        <th>Quelle</th>
                        <th>Herkunft</th>
                      </tr>
                    </thead>
                    <tbody>
                      {savedRows.map((item) => (
                        <tr key={item.instrumentId}>
                          <td>{item.symbol}</td>
                          <td>{item.exchange ?? "unbekannt"}</td>
                          <td>{item.currency ?? "unbekannt"}</td>
                          <td>{providerLabel(item.provider)}</td>
                          <td>
                            {item.source === "manual"
                              ? "manuelle Prüfung"
                              : "Suche"}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <p className="market-muted market-small">
                  Bestätigte Serverdaten zur aktiven Watchlist und Vorschau.
                  Die Watchlist speichert lokal nur Ticker und Reihenfolge.
                </p>
              </div>
            </Panel>
          )}
        </div>
      </div>
    </div>
  );
}
