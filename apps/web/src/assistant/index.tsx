import { useEffect, useRef, useState, type FormEvent } from "react";
import {
  ArrowRight,
  Bot,
  Braces,
  ChartNoAxesColumn,
  Check,
  Copy,
  Info,
  Send,
  ShieldCheck,
  Square,
} from "lucide-react";
import { Button, Field, Modal } from "@tapebell/ui";
import { api, bars, type Bar, type FeatureProps } from "../feature";
import ApprovalsPage from "./approvals";
import McpPage from "./mcp";
import { ProviderSettings } from "./ProviderSettings";
import {
  Badge,
  ErrorPanel,
  LoadingLine,
  Notice,
  PageHeader,
  StatusBadges,
  describeOrder,
  errorMessage,
  formatDateTime,
  shortHash,
  toolTitle,
  useResource,
  type AssistantSettings,
  type AssistantStatus,
  type ChatResponse,
} from "./shared";
import "./assistant.css";

const INTERVALS = [
  ["D", "1 Tag"],
  ["W", "1 Woche"],
  ["M", "1 Monat"],
  ["60", "1 Stunde (60 min)"],
  ["15", "15 Minuten"],
  ["5", "5 Minuten"],
] as const;

interface SessionResult {
  id: string;
  response: ChatResponse;
  createdAt: number;
  mode: "explain" | "pine";
  symbolUsed: string | null;
}

interface BarsState {
  status: "idle" | "loading" | "ready" | "error";
  bars: Bar[];
  feed?: string;
  currency?: string;
  delayed?: boolean;
  error?: string;
}

const IDLE_BARS: BarsState = { status: "idle", bars: [] };

function CopilotPage({
  p,
  symbol,
  go,
}: Pick<FeatureProps, "p" | "symbol" | "go">) {
  const status = useResource<AssistantStatus>("assistant/status");
  const [enableOpen, setEnableOpen] = useState(false);
  const [enableChecked, setEnableChecked] = useState(false);
  const [settingsBusy, setSettingsBusy] = useState(false);
  const [settingsError, setSettingsError] = useState("");
  const [mode, setMode] = useState<"explain" | "pine">("explain");
  const [prompt, setPrompt] = useState("");
  const [ctxSymbol, setCtxSymbol] = useState(symbol);
  const [interval, setIntervalValue] = useState<string>("D");
  const [attach, setAttach] = useState(false);
  const [barsState, setBarsState] = useState<BarsState>(IDLE_BARS);
  const [allowProposal, setAllowProposal] = useState(false);
  const [results, setResults] = useState<SessionResult[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [copied, setCopied] = useState("");
  const abortRef = useRef<AbortController | null>(null);
  const resultCounter = useRef(1);

  useEffect(() => {
    setCtxSymbol(symbol);
    setAttach(false);
    setBarsState(IDLE_BARS);
    setAllowProposal(false);
  }, [symbol]);

  const normalizedSymbol = ctxSymbol.trim().toUpperCase();

  useEffect(() => {
    if (!attach) {
      setBarsState(IDLE_BARS);
      return;
    }
    if (!/^[A-Z0-9][A-Z0-9.:^/-]{0,30}$/.test(normalizedSymbol)) {
      setBarsState({
        status: "error",
        bars: [],
        error: "Kein gültiges Symbol für den Chartkontext.",
      });
      return;
    }
    const controller = new AbortController();
    setBarsState({ status: "loading", bars: [] });
    bars(normalizedSymbol, interval, controller.signal)
      .then((series) => {
        if (controller.signal.aborted) return;
        const selected = series.bars.slice(-60);
        if (!selected.length) {
          setBarsState({
            status: "error",
            bars: [],
            error: "Keine Kursdaten für dieses Symbol und Intervall geliefert.",
          });
          return;
        }
        setBarsState({
          status: "ready",
          bars: selected,
          feed: series.feed,
          currency: series.currency,
          delayed: series.delayed,
        });
      })
      .catch((reason: unknown) => {
        if (controller.signal.aborted) return;
        setBarsState({
          status: "error",
          bars: [],
          error: `Kursdaten nicht verfügbar: ${errorMessage(reason)}`,
        });
      });
    return () => controller.abort();
  }, [attach, normalizedSymbol, interval]);

  useEffect(() => {
    return () => abortRef.current?.abort();
  }, []);

  const data = status.data;
  const proposalPermission =
    data?.permissions.some(
      (permission) =>
        permission.principal === "ai" &&
        permission.tool === "paper_order.draft",
    ) ?? false;
  const wantsProposal = allowProposal && proposalPermission;
  const contextReady =
    attach && barsState.status === "ready" && barsState.bars.length > 0;
  const aiReady = Boolean(
    data &&
    data.settings.aiEnabled &&
    data.ai.available &&
    data.ai.remaining > 0,
  );
  const sendDisabled =
    busy || !aiReady || !prompt.trim() || (attach && !contextReady);

  async function enableAi(e: FormEvent) {
    e.preventDefault();
    if (!enableChecked || settingsBusy) return;
    setSettingsBusy(true);
    setSettingsError("");
    try {
      await api<{ settings: AssistantSettings }>("assistant/settings", {
        aiEnabled: true,
      });
      setEnableOpen(false);
      setEnableChecked(false);
      status.reload();
    } catch (reason) {
      setSettingsError(errorMessage(reason));
    } finally {
      setSettingsBusy(false);
    }
  }

  async function disableAi() {
    setSettingsBusy(true);
    setError("");
    setNotice("");
    try {
      await api<{ settings: AssistantSettings }>("assistant/settings", {
        aiEnabled: false,
      });
      abortRef.current?.abort();
      setResults([]);
      setAttach(false);
      setAllowProposal(false);
      status.reload();
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setSettingsBusy(false);
    }
  }

  async function send(e: FormEvent) {
    e.preventDefault();
    if (!data || busy) return;
    const text = prompt.trim();
    if (!text) {
      setError("Bitte eine Frage oder einen Pine-Auftrag eingeben.");
      return;
    }
    if (text.length > data.ai.maxPromptChars) {
      setError(
        `Die Eingabe darf höchstens ${data.ai.maxPromptChars} Zeichen enthalten.`,
      );
      return;
    }
    if (attach && !contextReady) {
      setError(
        "Der Chartkontext ist noch nicht geladen. Bitte warten oder Kontext abwählen.",
      );
      return;
    }
    if (!aiReady) {
      setError(
        data.ai.dailyLimit === 0
          ? "KI-Anfragen sind gesperrt: Das Tageskontingent ist 0."
          : data.ai.remaining <= 0
            ? "Das Tageskontingent für KI-Anfragen ist erschöpft."
            : "KI ist deaktiviert oder nicht verfügbar.",
      );
      return;
    }
    const body: Record<string, unknown> = {
      mode,
      prompt: text,
      allowContext: attach,
      ...(wantsProposal ? { allowProposal: true } : {}),
    };
    if (attach && contextReady) {
      body.context = {
        symbol: normalizedSymbol,
        interval,
        bars: barsState.bars.map((bar) => ({
          time: bar.time,
          open: bar.open,
          high: bar.high,
          low: bar.low,
          close: bar.close,
          volume: bar.volume,
        })),
      };
    }
    const controller = new AbortController();
    abortRef.current = controller;
    setBusy(true);
    setError("");
    setNotice("");
    const modeForResult = mode;
    const symbolUsed = attach ? normalizedSymbol : null;
    try {
      const response = await api<ChatResponse>(
        "assistant/chat",
        body,
        controller.signal,
      );
      const id = `r-${resultCounter.current++}`;
      setResults((previous) =>
        [
          {
            id,
            response,
            createdAt: Date.now(),
            mode: modeForResult,
            symbolUsed,
          },
          ...previous,
        ].slice(0, 8),
      );
      setPrompt("");
      setAttach(false);
      setAllowProposal(false);
      if (response.warning) setNotice(response.warning);
      status.reload();
    } catch (reason) {
      if (controller.signal.aborted) {
        setNotice("Anfrage abgebrochen. Es wurde keine Antwort übernommen.");
      } else {
        setError(errorMessage(reason));
      }
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
      setBusy(false);
    }
  }

  async function copyText(text: string, key: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(key);
    } catch {
      setNotice(
        "Kopieren war in diesem Browser nicht möglich. Text bitte manuell markieren.",
      );
    }
  }

  const previewRequest = {
    mode,
    prompt: prompt.trim() || null,
    allowContext: attach,
    ...(attach
      ? {
          context: {
            symbol: normalizedSymbol || null,
            interval,
            bars: contextReady
              ? `${barsState.bars.length} Kerzen (Zeit, Open, High, Low, Close, Volume)`
              : "noch nicht bereit",
          },
        }
      : {}),
    ...(wantsProposal ? { allowProposal: true } : {}),
  };

  const modeLabel = mode === "pine" ? "Pine-Hilfe" : "Chart erklären";
  const quotaZeroInfo = (
    <details className="assistant-details assistant-inline-details">
      <summary>Technischer Hinweis</summary>
      <code>ASSISTANT_DAILY_REQUESTS=0</code>
    </details>
  );
  const previewCloses = barsState.bars.map((bar) => bar.close);
  const previewMin = previewCloses.length ? Math.min(...previewCloses) : 0;
  const previewMax = previewCloses.length ? Math.max(...previewCloses) : 1;
  const previewSpan = previewMax - previewMin || 1;
  const previewPoints = previewCloses
    .map((close, index) => {
      const x =
        previewCloses.length <= 1
          ? 150
          : (index / (previewCloses.length - 1)) * 300;
      const y = 64 - ((close - previewMin) / previewSpan) * 52;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(" ");

  return (
    <div className="assistant assistant-copilot">
      <PageHeader
        title="KI-Copilot"
        subtitle="Chart erklären und Pine-Entwürfe vorbereiten. Opt-in, nur Paper, keine Orderausführung."
      >
        {data && <StatusBadges status={data} />}
        {!data && (
          <>
            <Badge tone="info">Nur Paper</Badge>
            <Badge tone="neutral">Opt-in erforderlich</Badge>
          </>
        )}
      </PageHeader>

      {status.loading && !data && (
        <LoadingLine label="Assistentenstatus wird geladen …" />
      )}
      {status.error && !data && (
        <ErrorPanel message={status.error} onRetry={status.reload} />
      )}
      {status.error && data && (
        <ErrorPanel message={status.error} onRetry={status.reload} />
      )}

      {data && (
        <>
          {data.ai.used > data.ai.dailyLimit && (
            <Notice tone="warn">
              Die tägliche Nutzung liegt über dem aktuellen Limit. Es werden
              keine weiteren Anfragen gesendet.
            </Notice>
          )}

          {!data.settings.aiEnabled ? (
            <div className="assistant-grid assistant-disabled-grid">
              <section className="assistant-card assistant-optin assistant-optin-compact">
                <div className="assistant-card-title">
                  <span className="assistant-icon">
                    <Bot />
                  </span>
                  <div>
                    <h2>KI ist deaktiviert</h2>
                    <p>
                      Opt-in erforderlich. Ohne Aktivierung werden keine
                      Eingaben oder Chartdaten an einen KI-Dienst gesendet.
                    </p>
                  </div>
                </div>
                {!data.ai.available && (
                  <Notice tone="warn">
                    Kein KI-Anbieter eingerichtet. URL, Modell und API-Key
                    rechts unter „KI-Anbieter“ hinterlegen oder per
                    Serverumgebung setzen. Die Aktivierung bleibt bis dahin
                    gesperrt; Chart und übrige Ansichten bleiben nutzbar.
                  </Notice>
                )}
                {data.ai.dailyLimit === 0 && (
                  <Notice tone="warn">
                    <div className="copilot-quota-note">
                      <span>
                        KI-Anfragen sind gesperrt: Das Tageskontingent ist 0.
                        Speichern des Anbieters bleibt möglich.
                      </span>
                      {quotaZeroInfo}
                    </div>
                  </Notice>
                )}
                <ul className="assistant-list assistant-list-compact">
                  <li>
                    Gesendet werden nur deine Eingabe und – nach Auswahl – der
                    angezeigte Chartkontext.
                  </li>
                  <li>
                    Keine Depots, Watchlisten, Skripte, Zugangsdaten oder
                    MCP-Tokens. Keine Orderausführung.
                  </li>
                  <li>
                    Tageskontingent: {data.ai.dailyLimit} Anfragen; kein
                    automatischer Anbieterwechsel.
                  </li>
                </ul>
                <div className="assistant-actions">
                  <Button
                    className="primary"
                    disabled={!data.ai.available}
                    onClick={() => {
                      setEnableChecked(false);
                      setSettingsError("");
                      setEnableOpen(true);
                    }}
                  >
                    <ShieldCheck />
                    KI ausdrücklich aktivieren
                  </Button>
                  <span className="assistant-hint">
                    Aktivierung und Widerruf werden im Audit protokolliert.
                  </span>
                </div>
              </section>
              <aside className="assistant-side">
                <ProviderSettings onChange={status.reload} />
                <details className="assistant-card assistant-details-card">
                  <summary>Was die Hilfe kann und Ausfallverhalten</summary>
                  <ul className="assistant-list">
                    <li>Chartkontext erklären, nur mit angehängten Kerzen.</li>
                    <li>
                      Pine-v6-Entwürfe als ungeprüften Text vorbereiten, nicht
                      ausführen.
                    </li>
                    <li>
                      Optional einen Papier-Orderentwurf zur Einzelfreigabe
                      vorschlagen, wenn das Recht in den Freigaben erteilt ist.
                    </li>
                  </ul>
                  <p>
                    Ist die KI nicht konfiguriert, das Kontingent erschöpft oder
                    der Dienst gestört, bleiben Chart, Watchlist und alle
                    Kernfunktionen bedienbar. Die Hilfe zeigt den Grund statt
                    erfundener Antworten.
                  </p>
                </details>
              </aside>
            </div>
          ) : (
            <>
              {!data.ai.available && (
                <Notice tone="warn">
                  KI ist aktiviert, aber kein gültiger KI-Anbieter eingerichtet.
                  Es werden keine Anfragen gesendet. Der Chart bleibt unabhängig
                  bedienbar.
                </Notice>
              )}
              {data.ai.dailyLimit === 0 ? (
                <Notice tone="warn">
                  <div className="copilot-quota-note">
                    <span>
                      KI-Anfragen sind gesperrt: Das Tageskontingent ist 0.
                    </span>
                    {quotaZeroInfo}
                  </div>
                </Notice>
              ) : (
                data.ai.available &&
                data.ai.remaining <= 0 && (
                  <Notice tone="warn">
                    Tageskontingent erschöpft ({data.ai.used}/
                    {data.ai.dailyLimit}). Morgen (UTC) steht das Kontingent
                    wieder zur Verfügung. Kein automatischer kostenpflichtiger
                    Wechsel.
                  </Notice>
                )
              )}

              <div className="copilot-layout">
                <div className="copilot-main">
                  <section className="assistant-card copilot-context-card">
                    <div className="assistant-card-title">
                      <span className="assistant-icon">
                        <ChartNoAxesColumn />
                      </span>
                      <div>
                        <h2>Chartkontext</h2>
                        <p>
                          Symbol, Intervall und höchstens 60 Kerzen (UTC, OHLCV)
                          – nur mit Häkchen für die nächste Anfrage.
                        </p>
                      </div>
                    </div>

                    <div className="assistant-consent-block">
                      <label className="assistant-check">
                        <input
                          type="checkbox"
                          checked={attach}
                          disabled={busy}
                          onChange={(event) => setAttach(event.target.checked)}
                        />
                        <span>
                          Chartkontext für diese Anfrage anhängen: Symbol,
                          Intervall und höchstens 60 Kerzen (UTC, OHLCV)
                        </span>
                      </label>
                      <div className="assistant-two">
                        <Field label="Symbol für Kontext">
                          <input
                            value={ctxSymbol}
                            maxLength={31}
                            disabled={busy}
                            onChange={(event) =>
                              setCtxSymbol(event.target.value.toUpperCase())
                            }
                            placeholder="z. B. AAPL"
                          />
                        </Field>
                        <Field label="Intervall">
                          <select
                            value={interval}
                            disabled={busy}
                            onChange={(event) =>
                              setIntervalValue(event.target.value)
                            }
                          >
                            {INTERVALS.map(([value, label]) => (
                              <option key={value} value={value}>
                                {label}
                              </option>
                            ))}
                          </select>
                        </Field>
                      </div>
                      {attach && (
                        <div className="assistant-context-state">
                          {barsState.status === "loading" && (
                            <LoadingLine label="Kursdaten für den Kontext werden geladen …" />
                          )}
                          {barsState.status === "error" && (
                            <Notice tone="danger">{barsState.error}</Notice>
                          )}
                          {barsState.status === "ready" && (
                            <Badge tone="ok">
                              {barsState.bars.length} Kerzen bereit ·{" "}
                              {normalizedSymbol} · {interval}
                              {barsState.feed
                                ? ` · Quelle ${barsState.feed}`
                                : ""}
                              {barsState.delayed ? " · verzögert" : ""}
                            </Badge>
                          )}
                          <small>
                            Es werden ausschließlich Symbol, Intervall und die
                            OHLCV-Zahlen der letzten 60 Kerzen übertragen.
                          </small>
                        </div>
                      )}
                    </div>

                    {attach && barsState.status === "ready" && (
                      <div className="copilot-chart-preview">
                        <svg
                          viewBox="0 0 300 72"
                          preserveAspectRatio="none"
                          role="img"
                          aria-label={`Kursvorschau ${normalizedSymbol}`}
                        >
                          <polyline
                            points={previewPoints}
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="1.6"
                            vectorEffect="non-scaling-stroke"
                          />
                        </svg>
                        <div className="copilot-chart-caption">
                          <strong>
                            {normalizedSymbol} · {interval}
                          </strong>
                          <span>
                            Letzte {barsState.bars.length} Kerzen · lokale
                            Vorschau
                          </span>
                        </div>
                      </div>
                    )}
                  </section>

                  <section className="assistant-card">
                    <h2>Übertragene Daten</h2>
                    <dl className="assistant-dl">
                      <dt>Eingabe</dt>
                      <dd>
                        {prompt.trim()
                          ? `„${prompt.trim().slice(0, 180)}${prompt.trim().length > 180 ? "…" : ""}“`
                          : "noch keine Eingabe"}
                      </dd>
                      <dt>Modus</dt>
                      <dd>{modeLabel}</dd>
                      <dt>Chartkontext</dt>
                      <dd>
                        {!attach
                          ? "nicht angehängt"
                          : contextReady
                            ? `${barsState.bars.length} Kerzen · ${normalizedSymbol} · ${interval}`
                            : "angefordert, noch nicht bereit"}
                      </dd>
                      <dt>Orderentwurf</dt>
                      <dd>
                        {wantsProposal
                          ? "als Vorschlag erlaubt, keine Ausführung"
                          : "nicht angefordert"}
                      </dd>
                    </dl>
                    <p className="assistant-privacy-note">
                      Nicht übertragen: Depot, Watchlist, Skriptbibliothek,
                      Zugangsdaten, Auditprotokoll, MCP-Tokens. Pro Anfrage wird
                      nur die aktuelle Eingabe gesendet, kein Gesprächsverlauf.
                    </p>
                    <details className="assistant-details">
                      <summary>Anfragevorschau ohne Kursdaten</summary>
                      <pre className="assistant-code">
                        {JSON.stringify(previewRequest, null, 2)}
                      </pre>
                    </details>
                  </section>

                  <section className="assistant-card">
                    <h2>Grenzen</h2>
                    <ul className="assistant-list">
                      <li>
                        KI-Anfragen laufen über den konfigurierten Anbieter im
                        Tageskontingent. Bei Erschöpfung gibt es keinen
                        automatischen Anbieter- oder Modellwechsel.
                      </li>
                      <li>
                        Keine Orderausführung, kein Brokerzugriff, kein
                        Live-Trading.
                      </li>
                      <li>
                        Pine-Entwürfe sind ungeprüft. Sie werden hier weder
                        ausgeführt noch gespeichert.
                      </li>
                      <li>
                        Antworten können fehlerhaft sein. Quellen und Zahlen am
                        Chart prüfen.
                      </li>
                    </ul>
                  </section>
                </div>

                <aside
                  className="assistant-side copilot-side"
                  aria-label="Copilot"
                >
                  <section className="assistant-card copilot-composer">
                    <div className="assistant-card-title">
                      <span className="assistant-icon">
                        {mode === "pine" ? <Braces /> : <Bot />}
                      </span>
                      <div>
                        <h2>{mode === "explain" ? "Copilot" : "Pine-Hilfe"}</h2>
                        <p>
                          Aktive KI: {data.ai.model ?? "nicht konfiguriert"} ·
                          Kontingent {data.ai.used}/{data.ai.dailyLimit} heute
                        </p>
                      </div>
                      <Button
                        disabled={settingsBusy || busy}
                        onClick={() => void disableAi()}
                      >
                        KI deaktivieren
                      </Button>
                    </div>

                    <div
                      className="assistant-seg"
                      role="group"
                      aria-label="Art der Hilfe"
                    >
                      <Button
                        aria-pressed={mode === "explain"}
                        disabled={busy}
                        onClick={() => setMode("explain")}
                      >
                        Chart erklären
                      </Button>
                      <Button
                        aria-pressed={mode === "pine"}
                        disabled={busy}
                        onClick={() => setMode("pine")}
                      >
                        Pine-Hilfe
                      </Button>
                    </div>

                    <form className="assistant-form" onSubmit={send}>
                      <Field label="Frage oder Auftrag">
                        <textarea
                          value={prompt}
                          maxLength={data.ai.maxPromptChars}
                          rows={4}
                          disabled={busy}
                          onChange={(event) => setPrompt(event.target.value)}
                          placeholder={
                            mode === "explain"
                              ? "z. B. Erkläre den letzten Ausbruch im angehängten Chart. Welche Risiken sind sichtbar?"
                              : "z. B. Erstelle einen Pine-v6-Entwurf für EMA 20 und RSI 14 mit kurzer Erklärung."
                          }
                        />
                      </Field>
                      <div className="assistant-hint">
                        {prompt.trim().length}/{data.ai.maxPromptChars} Zeichen
                        · Antworten sind ungeprüfte KI-Ausgaben, keine
                        Anlageberatung.
                      </div>

                      <div className="assistant-consent-block">
                        {proposalPermission ? (
                          <label className="assistant-check">
                            <input
                              type="checkbox"
                              checked={allowProposal}
                              disabled={busy}
                              onChange={(event) =>
                                setAllowProposal(event.target.checked)
                              }
                            />
                            <span>
                              Die KI darf optional einen Papier-Orderentwurf als
                              Freigabevorschlag vorschlagen. Es wird nichts
                              ausgeführt; jede Übergabe braucht eine
                              Einzelfreigabe in den Freigaben.
                            </span>
                          </label>
                        ) : (
                          <div className="assistant-inline-note">
                            <Info />
                            <span>
                              Für die KI ist kein Orderentwurf freigegeben.
                            </span>
                            <Button onClick={() => go("D16")}>
                              Rechte verwalten
                            </Button>
                          </div>
                        )}
                      </div>

                      {error && <Notice tone="danger">{error}</Notice>}
                      {notice && (
                        <Notice
                          tone={
                            notice.includes("abgebrochen") ? "info" : "warn"
                          }
                        >
                          {notice}
                        </Notice>
                      )}

                      <div className="assistant-actions">
                        <Button
                          type="submit"
                          className="primary"
                          disabled={sendDisabled}
                        >
                          <Send />
                          Antwort erzeugen
                        </Button>
                        {busy && (
                          <>
                            <Button onClick={() => abortRef.current?.abort()}>
                              <Square />
                              Anfrage abbrechen
                            </Button>
                            <LoadingLine label="Antwort wird erzeugt …" />
                          </>
                        )}
                        {!busy && data.ai.remaining > 0 && (
                          <span className="assistant-hint">
                            Noch {data.ai.remaining} Anfragen heute (UTC).
                          </span>
                        )}
                      </div>
                    </form>
                  </section>

                  <ProviderSettings onChange={status.reload} />
                </aside>
              </div>
            </>
          )}

          <section
            className="assistant-results"
            aria-label="Antworten dieser Sitzung"
          >
            <div className="assistant-section-head">
              <h2>Antworten dieser Sitzung</h2>
              <small>
                Nur lokal im Speicher · nicht persistiert · höchstens 8 Einträge
              </small>
            </div>
            {!results.length ? (
              <div className="assistant-empty">
                <p>
                  Noch keine Anfrage in dieser Sitzung. Gesendete Eingaben
                  erscheinen hier zusammen mit Pine-Entwürfen und
                  Freigabevorschlägen.
                </p>
              </div>
            ) : (
              results.map((result) => {
                const { response } = result;
                const order = response.proposal
                  ? describeOrder(response.proposal.parameters)
                  : null;
                return (
                  <article
                    key={result.id}
                    className="assistant-card assistant-answer-card"
                  >
                    <header className="assistant-answer-head">
                      <div>
                        <Badge
                          tone={result.mode === "pine" ? "info" : "neutral"}
                        >
                          {result.mode === "pine"
                            ? "Pine-Hilfe"
                            : "Chart erklären"}
                        </Badge>
                        <Badge tone={response.structured ? "ok" : "warn"}>
                          {response.structured ? "strukturiert" : "Freitext"}
                        </Badge>
                        {result.symbolUsed && (
                          <Badge tone="neutral">
                            Kontext {result.symbolUsed}
                          </Badge>
                        )}
                      </div>
                      <small>
                        {formatDateTime(Math.floor(result.createdAt / 1000), p)}{" "}
                        · {response.model} · Kontingent {response.usage.used}/
                        {response.usage.limit}
                      </small>
                    </header>
                    {response.warning && (
                      <Notice tone="warn">{response.warning}</Notice>
                    )}
                    <div className="assistant-answer">
                      {response.answer.split(/\n{2,}/).map((part, index) => (
                        <p key={index}>{part}</p>
                      ))}
                    </div>
                    <div className="assistant-actions">
                      <Button
                        onClick={() =>
                          void copyText(
                            response.pine
                              ? `${response.answer}\n\n${response.pine}`
                              : response.answer,
                            `${result.id}-answer`,
                          )
                        }
                      >
                        {copied === `${result.id}-answer` ? (
                          <Check />
                        ) : (
                          <Copy />
                        )}
                        {copied === `${result.id}-answer`
                          ? "Kopiert"
                          : "Antwort kopieren"}
                      </Button>
                    </div>
                    {response.pine && (
                      <div className="assistant-pine">
                        <div className="assistant-pine-head">
                          <div>
                            <strong>Pine-Entwurf</strong>
                            <Badge tone="warn">
                              Ungeprüft · nicht ausgeführt
                            </Badge>
                          </div>
                          <div className="assistant-actions">
                            <Button
                              onClick={() =>
                                void copyText(
                                  response.pine ?? "",
                                  `${result.id}-pine`,
                                )
                              }
                            >
                              {copied === `${result.id}-pine` ? (
                                <Check />
                              ) : (
                                <Copy />
                              )}
                              {copied === `${result.id}-pine`
                                ? "Kopiert"
                                : "Code kopieren"}
                            </Button>
                            <Button onClick={() => go("D18")}>
                              Pine Studio öffnen
                              <ArrowRight />
                            </Button>
                          </div>
                        </div>
                        <pre className="assistant-code">
                          <code>{response.pine}</code>
                        </pre>
                        <p className="assistant-privacy-note">
                          Der Entwurf wurde nicht ausgeführt und nicht in der
                          Skriptbibliothek gespeichert. Vor Übernahme in Pine
                          Studio prüfen und dort bewusst speichern.
                        </p>
                      </div>
                    )}
                    {response.proposal && order && (
                      <div className="assistant-proposal">
                        <div className="assistant-pine-head">
                          <div>
                            <strong>
                              Freigabevorschlag · nichts ausgeführt
                            </strong>
                            <Badge tone="warn">
                              Offen · Einzelfreigabe nötig
                            </Badge>
                          </div>
                          <Button onClick={() => go("D16")}>
                            In Freigaben prüfen
                            <ArrowRight />
                          </Button>
                        </div>
                        <dl className="assistant-dl assistant-dl-inline">
                          <dt>Werkzeug</dt>
                          <dd>
                            {toolTitle(data.tools, response.proposal.tool)}
                          </dd>
                          <dt>Orderentwurf</dt>
                          <dd>
                            {order.symbol} · {order.side} · {order.orderType} ·{" "}
                            {order.price} · Menge {order.quantity} · Paper
                          </dd>
                          <dt>Freigabe-ID</dt>
                          <dd>
                            {shortHash(response.proposal.id)} · Revision{" "}
                            {response.proposal.revision}
                          </dd>
                          <dt>Gültig bis</dt>
                          <dd>
                            {formatDateTime(response.proposal.expiresAt, p)}
                          </dd>
                        </dl>
                        <p className="assistant-privacy-note">
                          Der Vorschlag ist unverbindlich. Erst nach
                          Einzelfreigabe und Übergabe an die Orderprüfung kann
                          die Paper-Simulation den Entwurf erneut prüfen.
                        </p>
                      </div>
                    )}
                  </article>
                );
              })
            )}
          </section>
        </>
      )}

      {enableOpen && (
        <Modal
          title="KI ausdrücklich aktivieren"
          close={() => {
            if (!settingsBusy) setEnableOpen(false);
          }}
        >
          <form className="assistant-form" onSubmit={enableAi}>
            <p>
              Mit der Aktivierung erlaubst du TAPEBELL, deine Eingaben und den
              von dir pro Anfrage ausgewählten Chartkontext an den serverseitig
              konfigurierten OpenAI-kompatiblen KI-Dienst zu senden.
            </p>
            <ul className="assistant-list">
              <li>
                Modell: {data?.ai.model ?? "nicht konfiguriert"} ·
                Tageskontingent {data?.ai.dailyLimit ?? 0} Anfragen · maximal{" "}
                {data?.ai.maxTokens ?? 0} Ausgabetokens pro Anfrage.
              </li>
              <li>
                Es werden keine Depots, Watchlisten, Skripte, Zugangsdaten oder
                MCP-Tokens automatisch übertragen.
              </li>
              <li>
                Keine Orderausführung. Vorschläge landen ausschließlich als
                offene Freigaben und verfallen automatisch.
              </li>
              <li>
                Du kannst die KI jederzeit hier deaktivieren; der Widerruf wird
                sofort serverseitig wirksam und protokolliert.
              </li>
            </ul>
            <label className="assistant-check">
              <input
                type="checkbox"
                checked={enableChecked}
                disabled={settingsBusy}
                onChange={(event) => setEnableChecked(event.target.checked)}
              />
              <span>
                Ich habe verstanden, welche Daten übertragen werden, und
                aktiviere die KI-API für dieses Profil.
              </span>
            </label>
            {settingsError && <Notice tone="danger">{settingsError}</Notice>}
            <div className="assistant-actions">
              <Button
                disabled={settingsBusy}
                onClick={() => setEnableOpen(false)}
              >
                Abbrechen
              </Button>
              <Button
                type="submit"
                className="primary"
                disabled={!enableChecked || settingsBusy}
              >
                <ShieldCheck />
                {settingsBusy ? "Wird aktiviert …" : "KI aktivieren"}
              </Button>
            </div>
          </form>
        </Modal>
      )}
    </div>
  );
}

export default function Assistant(props: FeatureProps) {
  if (props.page === "D15") return <CopilotPage {...props} />;
  if (props.page === "D16") return <ApprovalsPage {...props} />;
  if (props.page === "D17") return <McpPage {...props} />;
  return (
    <div className="assistant">
      <PageHeader title="Assistent" subtitle="Keine Ansicht zugeordnet.">
        <Badge tone="info">Nur Paper</Badge>
      </PageHeader>
      <section className="assistant-card">
        <p>Für diese Ansicht ist keine Assistentenfunktion zugeordnet.</p>
        <div className="assistant-actions">
          <Button onClick={() => props.go("D15")}>KI-Copilot öffnen</Button>
        </div>
      </section>
    </div>
  );
}
