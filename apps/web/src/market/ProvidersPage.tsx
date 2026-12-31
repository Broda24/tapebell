import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
} from "react";
import {
  AlertTriangle,
  Bot,
  CheckCircle2,
  KeyRound,
  RefreshCw,
  Save,
  Search,
  Trash2,
} from "lucide-react";
import { Button } from "@tapebell/ui";
import { ProviderSettings } from "../assistant/ProviderSettings";
import "./providers.css";
import type { FeatureProps } from "../feature";
import {
  MarketError,
  describeMarketError,
  marketRequest,
  probeProvider,
} from "./client";
import type { ProviderCard, ProvidersResponse, ProviderStatus } from "./types";

const STATUS_LABELS: Record<ProviderStatus, string> = {
  not_configured: "Nicht konfiguriert",
  not_checked: "Nicht geprüft",
  ok: "Bereit",
  missing_permission: "Rechte fehlen",
  rate_limited: "Abruflimit",
  unavailable: "Nicht erreichbar",
};

function statusClass(status: ProviderStatus): string {
  if (status === "ok") return "market-pill market-pill-ok";
  if (status === "not_checked" || status === "not_configured")
    return "market-pill";
  return "market-pill market-pill-error";
}

function ProviderStatusBadge({ card }: { card: ProviderCard }) {
  return (
    <span className={statusClass(card.status)}>
      {card.status === "ok" ? (
        <CheckCircle2 />
      ) : card.status === "not_checked" ||
        card.status === "not_configured" ? null : (
        <AlertTriangle />
      )}
      {STATUS_LABELS[card.status]}
    </span>
  );
}

interface CredentialWritePolicy {
  allowed: boolean;
  reason: "https_required" | "origin_unavailable" | "origin" | null;
  message: string;
  steps: string[];
  privateHttp?: boolean;
}

interface MasterKeyInfo {
  source:
    | "stack_secret"
    | "volume_file"
    | "volume_file_pending"
    | "invalid"
    | "unavailable";
  ready: boolean;
  writable: boolean;
  detail: string;
}

interface AlpacaCredentialStatus {
  configured: boolean;
  source: "stored" | "env" | "none";
  stored: boolean;
  storedReadable: boolean;
  storedUpdatedAt: number | null;
  envAvailable: boolean;
  envPartial: boolean;
  storageError: boolean;
  masterKey: MasterKeyInfo;
}

type AlpacaProviderCard = ProviderCard & {
  credentials?: AlpacaCredentialStatus;
  configPath?: string;
  docs?: string[];
};

type ConfigVarState = "present" | "missing" | "not_visible";

interface ConfigEnvVar {
  name: string;
  role: "required" | "optional";
  secret: boolean;
  state: ConfigVarState;
}

type ConfigPathStatus = "configured" | "partial" | "not_configured";

interface ConfigurationPathEntry {
  id: string;
  label: string;
  module: string;
  purpose: string;
  status: ConfigPathStatus;
  statusDetail: string;
  env: ConfigEnvVar[];
  docs: string[];
}

interface ProvidersPageResponse extends ProvidersResponse {
  providers: AlpacaProviderCard[];
  credentialWrite: CredentialWritePolicy;
  configurationPaths?: ConfigurationPathEntry[];
}

const MASTER_KEY_LABELS: Record<MasterKeyInfo["source"], string> = {
  stack_secret: "Serverschlüssel",
  volume_file: "Persistentes Volume",
  volume_file_pending: "Volume (wird beim Speichern angelegt)",
  invalid: "Ungültig – Speichern gesperrt",
  unavailable: "Nicht verfügbar – Speichern gesperrt",
};

const CONFIG_STATUS_LABELS: Record<ConfigPathStatus, string> = {
  configured: "Konfiguriert",
  partial: "Unvollständig",
  not_configured: "Nicht konfiguriert",
};

function configStatusClass(status: ConfigPathStatus): string {
  if (status === "configured") return "market-pill market-pill-ok";
  if (status === "partial") return "market-pill market-pill-warn";
  return "market-pill";
}

function credentialErrorMessage(error: unknown): string {
  if (error instanceof MarketError) {
    switch (error.reason) {
      case "https_required":
        return "Schlüssel-Eingabe über öffentliche HTTP-Adressen ist gesperrt. Bitte HTTPS verwenden.";
      case "origin_unavailable":
        return "Sichere Herkunft konnte nicht bestätigt werden.";
      case "origin":
        return "Anfrage-Herkunft passt nicht zur Serveradresse.";
      case "api_key":
        return "API Key ID ungültig: 8–128 sichtbare ASCII-Zeichen ohne Leerzeichen.";
      case "api_secret":
        return "API Secret ungültig: 16–256 sichtbare ASCII-Zeichen ohne Leerzeichen.";
      case "alpaca_feed":
        return "Feed ungültig: nur IEX oder SIP erlaubt.";
      case "master_key_invalid":
        return "Masterkey ungültig. Serverkonfiguration prüfen.";
      case "master_key_unavailable":
        return "Masterkey nicht beschreibbar. Serverkonfiguration prüfen.";
      case "storage":
        return "Datenbank nicht verfügbar; die Zugangsdaten wurden nicht gespeichert.";
      default:
        return describeMarketError(error);
    }
  }
  return describeMarketError(error);
}

// Older provider responses include internal screen references in display text.
function displayText(text: string) {
  return text
    .replace(/\s*\(D\d{2}(?:[/–-]D\d{2})*\)/g, "")
    .replace(/\bD20\b/g, "den Datenquellen")
    .replace(/\bD\d{2}\b/g, "")
    .trim();
}

function monogram(id: ProviderCard["id"]): string {
  return id === "alpaca" ? "AL" : "YF";
}

function formatStamp(ms: number | null, zone: string, locale: string): string {
  if (ms === null) return "—";
  try {
    return new Date(ms).toLocaleString(locale, {
      timeZone: zone,
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: false,
    });
  } catch {
    return new Date(ms).toISOString();
  }
}

interface Draft {
  preferred: "auto" | "alpaca" | "yfinance";
  alpacaFeed: "iex" | "sip";
  alpacaEnabled: boolean;
  yfinanceEnabled: boolean;
}

type StatusFilter = "all" | "configured" | "open" | "unchecked";

/** Datenquellen: Anbieter-Kartenraster, Detailkonfiguration, Routing und KI-Zugang. */
export function ProvidersPage({ p, go }: FeatureProps) {
  const [data, setData] = useState<ProvidersPageResponse | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [probing, setProbing] = useState<"alpaca" | "yfinance" | null>(null);
  const [keyId, setKeyId] = useState("");
  const [apiSecret, setApiSecret] = useState("");
  const [credBusy, setCredBusy] = useState<"save" | "delete" | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [credentialMessage, setCredentialMessage] = useState<string | null>(
    null,
  );
  const [credentialError, setCredentialError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [guide] = useState<{ service: string; origin: string } | undefined>(() => history.state?.guide);
  const [selectedId, setSelectedId] = useState<ProviderCard["id"] | null>(
    guide?.service === "alpaca" ? "alpaca" : null,
  );
  const [aiOpen, setAiOpen] = useState(false);
  const aiRef = useRef<HTMLDivElement>(null);

  const fetchHub = useCallback(
    () => marketRequest<ProvidersPageResponse>("market/providers"),
    [],
  );

  const apply = useCallback((response: ProvidersPageResponse) => {
    setData(response);
    const alpaca = response.providers.find((item) => item.id === "alpaca");
    const yfinance = response.providers.find((item) => item.id === "yfinance");
    setDraft({
      preferred: response.preferred,
      alpacaFeed: alpaca?.feed === "sip" ? "sip" : "iex",
      alpacaEnabled: alpaca?.enabled ?? true,
      yfinanceEnabled: yfinance?.enabled ?? true,
    });
  }, []);

  const refreshAfterCredential = useCallback(
    (response: ProvidersPageResponse, feedSaved: boolean) => {
      setData(response);
      const alpaca = response.providers.find((item) => item.id === "alpaca");
      setDraft((previous) => {
        if (!previous) {
          return {
            preferred: response.preferred,
            alpacaFeed: alpaca?.feed === "sip" ? "sip" : "iex",
            alpacaEnabled: alpaca?.enabled ?? true,
            yfinanceEnabled:
              response.providers.find((item) => item.id === "yfinance")
                ?.enabled ?? true,
          };
        }
        return feedSaved && alpaca
          ? { ...previous, alpacaFeed: alpaca.feed === "sip" ? "sip" : "iex" }
          : previous;
      });
    },
    [],
  );

  const alpaca = data?.providers.find((item) => item.id === "alpaca");
  const yfinance = data?.providers.find((item) => item.id === "yfinance");
  const credentials = alpaca?.credentials;
  const writePolicy = data?.credentialWrite;
  const writeAllowed = Boolean(writePolicy?.allowed);
  const busy = loading || saving || !!probing || !!credBusy;
  const inputsDisabled = !writeAllowed || busy;
  const dirty = Boolean(
    data &&
    draft &&
    (draft.preferred !== data.preferred ||
      draft.alpacaFeed !== alpaca?.feed ||
      draft.alpacaEnabled !== alpaca?.enabled ||
      draft.yfinanceEnabled !== yfinance?.enabled),
  );
  const hasCredentialInput =
    keyId.trim().length > 0 && apiSecret.trim().length > 0;
  const saveDisabled =
    !writeAllowed ||
    busy ||
    !credentials?.masterKey.writable ||
    !hasCredentialInput;

  const providers = data?.providers ?? [];
  const normalizedQuery = query.trim().toLowerCase();
  const filtered = providers.filter((card) => {
    const feedText = card.id === "alpaca" ? card.feed : "yfinance";
    const haystack =
      `${card.name} ${card.id} ${displayText(card.role)} ${feedText} ${STATUS_LABELS[card.status]}`.toLowerCase();
    if (normalizedQuery && !haystack.includes(normalizedQuery)) return false;
    if (statusFilter === "configured") return card.configured;
    if (statusFilter === "open") return !card.configured;
    if (statusFilter === "unchecked") return card.status === "not_checked";
    return true;
  });
  const selected =
    filtered.find((card) => card.id === selectedId) ?? filtered[0] ?? null;
  const filterCounts: Record<StatusFilter, number> = {
    all: providers.length,
    configured: providers.filter((card) => card.configured).length,
    open: providers.filter((card) => !card.configured).length,
    unchecked: providers.filter((card) => card.status === "not_checked").length,
  };
  const filters: Array<{ id: StatusFilter; label: string }> = [
    { id: "all", label: "Alle" },
    { id: "configured", label: "Konfiguriert" },
    { id: "open", label: "Offen" },
    { id: "unchecked", label: "Ungetestet" },
  ];

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      apply(await fetchHub());
    } catch (err) {
      setError(describeMarketError(err));
    } finally {
      setLoading(false);
    }
  }, [apply, fetchHub]);

  useEffect(() => {
    void load();
  }, [load]);

  async function save() {
    if (!draft) return;
    setSaving(true);
    setMessage(null);
    setError(null);
    try {
      const response = await marketRequest<ProvidersPageResponse>(
        "market/providers",
        draft,
      );
      apply(response);
      setMessage("Marktdaten-Einstellungen gespeichert.");
    } catch (err) {
      setError(`Speichern fehlgeschlagen: ${describeMarketError(err)}`);
    } finally {
      setSaving(false);
    }
  }

  async function saveCredentials(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!draft || saveDisabled) return;
    setCredentialMessage(null);
    setCredentialError(null);
    const apiKey = keyId.trim();
    const apiSecretValue = apiSecret.trim();
    if (!apiKey || !apiSecretValue) {
      setCredentialError("API Key ID und API Secret sind erforderlich.");
      return;
    }
    setCredBusy("save");
    try {
      const response = await marketRequest<ProvidersPageResponse>(
        "market/providers/credentials",
        {
          action: "save",
          apiKey,
          apiSecret: apiSecretValue,
          feed: draft.alpacaFeed,
        },
      );
      refreshAfterCredential(response, true);
      setKeyId("");
      setApiSecret("");
      setConfirmDelete(false);
      const status = response.providers.find(
        (item) => item.id === "alpaca",
      )?.credentials;
      setCredentialMessage(
        status?.source === "stored"
          ? status.envAvailable
            ? "Alpaca-Zugang gespeichert und Feed übernommen. Serverzugang bleibt als Reserve."
            : "Alpaca-Zugang gespeichert und Feed übernommen."
          : "Zugang verarbeitet.",
      );
    } catch (err) {
      setKeyId("");
      setApiSecret("");
      setCredentialError(credentialErrorMessage(err));
    } finally {
      setCredBusy(null);
    }
  }

  async function deleteCredentials() {
    if (credBusy) return;
    setCredBusy("delete");
    setCredentialMessage(null);
    setCredentialError(null);
    try {
      const response = await marketRequest<ProvidersPageResponse>(
        "market/providers/credentials",
        { action: "delete" },
      );
      refreshAfterCredential(response, false);
      setKeyId("");
      setApiSecret("");
      setConfirmDelete(false);
      const status = response.providers.find(
        (item) => item.id === "alpaca",
      )?.credentials;
      if (status?.source === "env") {
        setCredentialMessage(
          "Gespeicherte Schlüssel gelöscht. Serverzugang bleibt aktiv.",
        );
      } else if (status?.envPartial) {
        setCredentialMessage(
          "Gespeicherte Schlüssel gelöscht. Serverzugang ist unvollständig; Alpaca ist nicht konfiguriert.",
        );
      } else {
        setCredentialMessage(
          "Gespeicherte Schlüssel gelöscht. Alpaca ist nicht konfiguriert.",
        );
      }
    } catch (err) {
      setCredentialError(credentialErrorMessage(err));
    } finally {
      setCredBusy(null);
    }
  }

  async function probe(provider: "alpaca" | "yfinance") {
    setProbing(provider);
    setMessage(null);
    setError(null);
    try {
      const result = await probeProvider(provider);
      setMessage(
        `${provider === "alpaca" ? "Alpaca" : "yfinance Companion"}: ${STATUS_LABELS[result.status]} (${result.latencyMs} ms) – ${displayText(result.detail)}`,
      );
      const refreshed = await fetchHub().catch(() => null);
      if (refreshed && !dirty) apply(refreshed);
      else if (refreshed) {
        setData(refreshed);
      } else if (data) {
        setData({
          ...data,
          providers: data.providers.map((card) =>
            card.id === provider
              ? {
                  ...card,
                  status: result.status,
                  statusDetail: result.detail,
                  checkedAt: result.checkedAt,
                }
              : card,
          ),
        });
      }
    } catch (err) {
      setError(`Diagnose fehlgeschlagen: ${describeMarketError(err)}`);
    } finally {
      setProbing(null);
    }
  }

  const paths =
    data?.configurationPaths?.filter(
      (item) => !["alpaca", "yfinance", "assistant-ai"].includes(item.id),
    ) ?? [];

  const guideRef = useRef<HTMLDetailsElement>(null);
  const tradeGuideRef = useRef<HTMLHeadingElement>(null);
  const tradeGuide = guide?.service === "alpaca" && selected?.id === "alpaca";
  const guideAvailable = paths.some(item => item.id === guide?.service);
  useEffect(() => {
    const detail = tradeGuide ? tradeGuideRef.current : guideRef.current;
    if (!detail || (!tradeGuide && !guideAvailable)) return;
    if (detail instanceof HTMLDetailsElement) detail.open = true;
    const frame = requestAnimationFrame(() => {
      (detail.querySelector("summary") ?? detail).focus({ preventScroll: true });
      detail.scrollIntoView({ block: "center" });
    });
    return () => cancelAnimationFrame(frame);
  }, [guideAvailable, tradeGuide]);

  const selectedIsAlpaca = selected?.id === "alpaca";
  const selectedEnabled =
    selected && draft
      ? selectedIsAlpaca
        ? draft.alpacaEnabled
        : draft.yfinanceEnabled
      : false;

  return (
    <div className="market-root market-providers provider-hub">
      <div className="market-toolbar">
        <div>
          <h1>Datenquellen</h1>
          <p className="market-muted market-small">
            Anbieter, Zugänge, Routing und KI-Anbindung
          </p>
        </div>
        <div className="providers-toolbar-actions">
          <Button
            aria-expanded={aiOpen}
            aria-controls="providers-ai"
            title={
              aiOpen ? "KI-Zugang-Panel ausblenden" : "KI-Zugang-Panel anzeigen"
            }
            onClick={() => {
              const next = !aiOpen;
              setAiOpen(next);
              if (next) {
                requestAnimationFrame(() =>
                  aiRef.current?.scrollIntoView({
                    behavior: "smooth",
                    block: "start",
                  }),
                );
              }
            }}
          >
            <Bot />
            {aiOpen ? "KI-Zugang schließen" : "KI-Zugang"}
          </Button>
          <Button disabled={busy || dirty} onClick={() => void load()}>
            <RefreshCw />
            Aktualisieren
          </Button>
        </div>
      </div>

      {loading && !data && (
        <p role="status" className="market-muted">
          Lade Datenquellen …
        </p>
      )}
      {error && (
        <p role="alert" className="market-error">
          {displayText(error)}
        </p>
      )}
      {message && (
        <div role="status" className="market-banner">
          <CheckCircle2 />
          <span>{displayText(message)}</span>
        </div>
      )}

      {data && draft && (
        <>
          <div className="provider-hub-layout">
            <section
              className="providers-block provider-hub-list"
              aria-label="Verfügbare Anbieter"
            >
              <div className="provider-list-head">
                <h2>Anbieter</h2>
                <span className="market-muted market-small">
                  {filtered.length} von {providers.length}
                </span>
              </div>
              <div className="provider-search">
                <Search aria-hidden="true" />
                <input
                  type="search"
                  value={query}
                  aria-label="Anbieter suchen"
                  placeholder="Anbieter suchen …"
                  onChange={(event) => setQuery(event.target.value)}
                />
              </div>
              <div
                className="provider-filters"
                role="group"
                aria-label="Nach Status filtern"
              >
                {filters.map((filter) => (
                  <button
                    key={filter.id}
                    type="button"
                    aria-pressed={statusFilter === filter.id}
                    onClick={() => setStatusFilter(filter.id)}
                  >
                    {filter.label}
                    <span>{filterCounts[filter.id]}</span>
                  </button>
                ))}
              </div>
              <div className="provider-cards">
                {filtered.map((card) => {
                  const isAlpaca = card.id === "alpaca";
                  const active = selected?.id === card.id;
                  const enabled =
                    card.id === "alpaca"
                      ? draft.alpacaEnabled
                      : draft.yfinanceEnabled;
                  const feed =
                    card.id === "alpaca"
                      ? draft.alpacaFeed.toUpperCase()
                      : "verzögert";
                  return (
                    <button
                      key={card.id}
                      type="button"
                      className={`provider-card${active ? " is-selected" : ""}`}
                      aria-pressed={active}
                      onClick={() => setSelectedId(card.id)}
                    >
                      <span
                        className={`provider-monogram provider-monogram-${card.id}`}
                        aria-hidden="true"
                      >
                        {monogram(card.id)}
                      </span>
                      <span className="provider-card-main">
                        <span className="provider-card-title">
                          <strong>
                            {isAlpaca ? "Alpaca" : "yfinance Companion"}
                          </strong>
                          <ProviderStatusBadge card={card} />
                        </span>
                        <span className="provider-card-meta">
                          {enabled ? "Aktiv" : "Deaktiviert"} ·{" "}
                          {isAlpaca ? `Feed ${feed}` : feed}
                        </span>
                      </span>
                    </button>
                  );
                })}
              </div>
              {!filtered.length && (
                <p className="provider-empty" role="status">
                  Kein Anbieter passt zu Suche und Filter.
                </p>
              )}
              <p className="market-muted market-small provider-list-note">
                Nur echte, in TAPEBELL verfügbare Anbieter. Status und Feed
                stammen aus der Serverkonfiguration.
              </p>
            </section>

            <section
              className="providers-block provider-detail"
              aria-label="Ausgewählter Anbieter"
            >
              {!selected ? (
                <div className="provider-empty">
                  <p>
                    Wähle links einen Anbieter aus, um seine Konfiguration zu
                    sehen.
                  </p>
                </div>
              ) : (
                <>
                  <header className="provider-detail-head">
                    <span
                      className={`provider-monogram provider-monogram-lg provider-monogram-${selected.id}`}
                      aria-hidden="true"
                    >
                      {monogram(selected.id)}
                    </span>
                    <div>
                      <h2>
                        {selectedIsAlpaca ? "Alpaca" : "yfinance Companion"}
                      </h2>
                      <p>{displayText(selected.role)}</p>
                    </div>
                    <ProviderStatusBadge card={selected} />
                  </header>

                  {tradeGuide && (
                    <div className="provider-detail-controls">
                      <h2 tabIndex={-1} ref={tradeGuideRef}>Time &amp; Sales über Alpaca</h2>
                      <p>Prüfe hier den Alpaca-Zugang und den gewählten Feed. Die Berechtigung für Trades vergibt Alpaca.</p>
                      <Button onClick={() => history.back()}>Zurück: {guide.origin}</Button>
                    </div>
                  )}
                  <div className="provider-detail-controls">
                    <label className="market-check">
                      <input
                        type="checkbox"
                        disabled={busy}
                        checked={selectedEnabled}
                        onChange={(event) =>
                          setDraft({
                            ...draft,
                            [selectedIsAlpaca
                              ? "alpacaEnabled"
                              : "yfinanceEnabled"]: event.target.checked,
                          })
                        }
                        aria-label={`${selected.name} für Abrufe aktivieren`}
                      />
                      Für Abrufe aktiv
                    </label>
                    {selectedIsAlpaca && (
                      <label className="market-inline-field">
                        Feed
                        <select
                          value={draft.alpacaFeed}
                          disabled={busy}
                          onChange={(event) =>
                            setDraft({
                              ...draft,
                              alpacaFeed:
                                event.target.value === "sip" ? "sip" : "iex",
                            })
                          }
                        >
                          <option value="iex">IEX · Teilmarkt</option>
                          <option value="sip">
                            SIP · US-Gesamtmarkt mit Abo
                          </option>
                        </select>
                      </label>
                    )}
                    <Button
                      disabled={busy}
                      onClick={() => void probe(selected.id)}
                    >
                      {probing === selected.id
                        ? "Prüfe …"
                        : "Verbindung testen"}
                    </Button>
                  </div>
                  {!selectedIsAlpaca && (
                    <p className="market-muted market-small">
                      Suche, Research und internationale Titel · immer
                      verzögert.
                    </p>
                  )}

                  {dirty && (
                    <div className="providers-line provider-dirty-row">
                      <span className="market-muted market-small">
                        Ungespeicherte Änderungen – Speichern unten unter
                        Routing oder hier.
                      </span>
                      <Button
                        className="primary"
                        disabled={busy}
                        onClick={() => void save()}
                      >
                        <Save />
                        {saving ? "Speichere …" : "Speichern"}
                      </Button>
                    </div>
                  )}

                  <details className="provider-meta">
                    <summary>Details und Rechte</summary>
                    <p>{displayText(selected.role)}</p>
                    <p>
                      {selected.checkedAt
                        ? formatStamp(selected.checkedAt, p.zone, p.locale)
                        : "Noch nicht geprüft"}{" "}
                      ·{" "}
                      {displayText(
                        selected.statusDetail ?? STATUS_LABELS[selected.status],
                      )}
                    </p>
                    {selected.plan && (
                      <p>
                        {selected.plan} {displayText(selected.planNote)}
                      </p>
                    )}
                    {selected.feeds.map((feed) => (
                      <p key={feed.id}>
                        {feed.id} · {displayText(feed.note)}
                        {feed.delayed ? " · verzögert" : ""}
                      </p>
                    ))}
                    <p>
                      Konfiguration: {selected.requiredEnv.join(", ")} · Rechte:{" "}
                      {selected.requiredPermissions
                        .map(displayText)
                        .join(" · ")}
                    </p>
                    <p className="market-mono market-small">
                      {selected.endpoints.join(" · ")}
                    </p>
                    {selected.notes.map((note) => (
                      <p key={note}>{displayText(note)}</p>
                    ))}
                  </details>

                  {selectedIsAlpaca && credentials && writePolicy && (
                    <div className="provider-subsection">
                      <div className="providers-line">
                        <h2>Alpaca-Zugang</h2>
                        <span className="market-muted market-small">
                          {credentials.source === "stored"
                            ? "Gespeichert"
                            : credentials.source === "env"
                              ? "Serverumgebung"
                              : "Nicht eingerichtet"}
                        </span>
                      </div>
                      <p className="market-muted market-small">
                        Nur Marktdaten. Ein neuer Schlüssel ersetzt den
                        gespeicherten Zugang; der gewählte Feed wird übernommen.
                      </p>

                      {credentials.storageError && (
                        <p
                          className="market-banner market-banner-warn"
                          role="alert"
                        >
                          <AlertTriangle />
                          <span>
                            Datenbank nicht erreichbar; gespeicherte Schlüssel
                            können nicht gelesen werden. Ein vollständiger
                            Serverzugang bleibt wirksam.
                          </span>
                        </p>
                      )}
                      {credentials.stored &&
                        !credentials.storedReadable &&
                        !credentials.storageError && (
                          <p
                            className="market-banner market-banner-warn"
                            role="alert"
                          >
                            <AlertTriangle />
                            <span>
                              Gespeicherte Schlüssel sind mit dem aktuellen
                              Masterkey nicht lesbar. Zugang ersetzen oder
                              löschen; ein vollständiger Serverzugang gilt als
                              Reserve.
                            </span>
                          </p>
                        )}
                      {credentials.envPartial && (
                        <p
                          className="market-banner market-banner-warn"
                          role="alert"
                        >
                          <AlertTriangle />
                          <span>
                            Serverzugang unvollständig: beide Alpaca-Schlüssel
                            müssen gesetzt sein.
                          </span>
                        </p>
                      )}
                      {!credentials.masterKey.writable && (
                        <p
                          className="market-banner market-banner-warn"
                          role="alert"
                        >
                          <AlertTriangle />
                          <span>
                            Neues Speichern ist gesperrt, bis der Masterkey
                            gültig und beschreibbar ist. Löschen bleibt möglich.
                          </span>
                        </p>
                      )}

                      {!writePolicy.allowed ? (
                        <div
                          className="market-banner market-banner-warn market-credential-notice"
                          role="alert"
                        >
                          <AlertTriangle />
                          <div>
                            <strong>
                              Schlüssel-Eingabe über diese Adresse gesperrt
                            </strong>
                            <p>{displayText(writePolicy.message)}</p>
                          </div>
                        </div>
                      ) : (
                        <>
                          {writePolicy.privateHttp && (
                            <p
                              className="market-banner market-banner-warn"
                              role="note"
                            >
                              <AlertTriangle />
                              <span>
                                HTTP im privaten Netz: Key und Secret werden
                                ohne TLS übertragen. Nur im vertrauenswürdigen
                                LAN verwenden, sonst HTTPS.
                              </span>
                            </p>
                          )}
                          <form
                            className="market-form market-credential-form"
                            onSubmit={(event) => void saveCredentials(event)}
                            autoComplete="off"
                          >
                            <div className="market-credential-grid">
                              <label className="market-field">
                                <span>Alpaca API Key ID</span>
                                <input
                                  type="password"
                                  name="alpaca-api-key-id"
                                  value={keyId}
                                  onChange={(event) =>
                                    setKeyId(event.target.value)
                                  }
                                  placeholder={
                                    credentials.stored
                                      ? "Neue Key ID (ersetzt gespeicherte)"
                                      : "API Key ID"
                                  }
                                  minLength={8}
                                  maxLength={128}
                                  autoComplete="new-password"
                                  autoCapitalize="none"
                                  spellCheck={false}
                                  disabled={inputsDisabled}
                                  required
                                />
                              </label>
                              <label className="market-field">
                                <span>Alpaca API Secret</span>
                                <input
                                  type="password"
                                  name="alpaca-api-secret"
                                  value={apiSecret}
                                  onChange={(event) =>
                                    setApiSecret(event.target.value)
                                  }
                                  placeholder={
                                    credentials.stored
                                      ? "Neues Secret (ersetzt gespeichertes)"
                                      : "API Secret"
                                  }
                                  minLength={16}
                                  maxLength={256}
                                  autoComplete="new-password"
                                  spellCheck={false}
                                  disabled={inputsDisabled}
                                  required
                                />
                              </label>
                            </div>
                            {!hasCredentialInput &&
                              credentials.masterKey.writable && (
                                <p className="market-muted market-small provider-credential-hint">
                                  Key ID und Secret eingeben, damit „
                                  {credentials.stored
                                    ? "Schlüssel ersetzen"
                                    : "Zugang speichern"}
                                  “ aktiv wird. Beide Felder werden nie
                                  angezeigt.
                                </p>
                              )}
                            <div className="market-row market-wrap market-credential-actions">
                              <Button
                                type="submit"
                                className="primary"
                                disabled={saveDisabled}
                                title={
                                  saveDisabled && !hasCredentialInput
                                    ? "Key ID und Secret sind erforderlich"
                                    : undefined
                                }
                              >
                                <KeyRound />
                                {credBusy === "save"
                                  ? "Speichere verschlüsselt …"
                                  : credentials.stored
                                    ? "Schlüssel ersetzen"
                                    : "Zugang speichern"}
                              </Button>
                              {credentials.stored &&
                                (confirmDelete ? (
                                  <div
                                    className="provider-delete-confirm"
                                    role="alertdialog"
                                    aria-label="Gespeicherte Alpaca-Schlüssel löschen"
                                  >
                                    <p className="market-small">
                                      <strong>
                                        Gespeicherte Schlüssel endgültig
                                        löschen?
                                      </strong>{" "}
                                      Ohne Serverzugang ist Alpaca danach nicht
                                      mehr konfiguriert. Ein vorhandener
                                      Serverzugang bleibt als Reserve aktiv.
                                      Löschen kann nicht rückgängig gemacht
                                      werden.
                                    </p>
                                    <div className="market-row market-wrap">
                                      <Button
                                        type="button"
                                        className="danger"
                                        disabled={inputsDisabled}
                                        onClick={() => void deleteCredentials()}
                                      >
                                        <Trash2 />
                                        {credBusy === "delete"
                                          ? "Lösche …"
                                          : "Endgültig löschen"}
                                      </Button>
                                      <Button
                                        type="button"
                                        autoFocus
                                        disabled={credBusy !== null}
                                        onClick={() => setConfirmDelete(false)}
                                      >
                                        Abbrechen
                                      </Button>
                                    </div>
                                  </div>
                                ) : (
                                  <Button
                                    type="button"
                                    disabled={inputsDisabled}
                                    onClick={() => setConfirmDelete(true)}
                                  >
                                    <Trash2 />
                                    Schlüssel löschen
                                  </Button>
                                ))}
                            </div>
                          </form>
                        </>
                      )}

                      {credentialError && (
                        <p className="market-error" role="alert">
                          {displayText(credentialError)}
                        </p>
                      )}
                      {credentialMessage && (
                        <div className="market-banner" role="status">
                          <span>{credentialMessage}</span>
                        </div>
                      )}

                      <details>
                        <summary>Verschlüsselung</summary>
                        <p>
                          AES-256-GCM in PostgreSQL. Der Masterkey liegt
                          getrennt auf dem Server. Gespeicherte Schlüssel haben
                          Vorrang vor Servervariablen.
                        </p>
                        <dl className="market-facts">
                          <div>
                            <dt>Aktive Quelle</dt>
                            <dd>
                              {credentials.source === "stored"
                                ? "verschlüsselt gespeichert"
                                : credentials.source === "env"
                                  ? "Servervariablen"
                                  : "nicht konfiguriert"}
                            </dd>
                          </div>
                          <div>
                            <dt>Gespeichert</dt>
                            <dd>
                              {credentials.stored
                                ? credentials.storedReadable
                                  ? `vorhanden und lesbar${
                                      credentials.storedUpdatedAt
                                        ? ` (${formatStamp(credentials.storedUpdatedAt, p.zone, p.locale)})`
                                        : ""
                                    }`
                                  : "vorhanden, nicht lesbar"
                                : "nicht gespeichert"}
                            </dd>
                          </div>
                          <div>
                            <dt>Serverzugang</dt>
                            <dd>
                              {credentials.envAvailable
                                ? "gesetzt"
                                : credentials.envPartial
                                  ? "unvollständig"
                                  : "nicht gesetzt"}
                            </dd>
                          </div>
                          <div>
                            <dt>Verschlüsselung</dt>
                            <dd>
                              {MASTER_KEY_LABELS[credentials.masterKey.source]}
                            </dd>
                          </div>
                        </dl>
                      </details>
                    </div>
                  )}
                </>
              )}
            </section>
          </div>

          <div className={`providers-bottom${aiOpen ? "" : " is-ai-closed"}`}>
            <section
              className="providers-block providers-routing"
              aria-label="Datenrouting"
            >
              <div className="providers-line">
                <div>
                  <h2>Routing</h2>
                  <p className="market-muted market-small">
                    Bevorzugte Datenquelle für neue Abrufe. Kein automatischer
                    Wechsel bei laufenden Abrufen.
                  </p>
                </div>
                <Button onClick={() => go("D21")}>Routingdetails öffnen</Button>
              </div>
              <div className="providers-line">
                <label className="market-inline-field">
                  Bevorzugte Quelle
                  <select
                    value={draft.preferred}
                    disabled={busy}
                    onChange={(event) =>
                      setDraft({
                        ...draft,
                        preferred: event.target.value as Draft["preferred"],
                      })
                    }
                  >
                    <option value="auto">Automatisch</option>
                    <option value="alpaca">Alpaca</option>
                    <option value="yfinance">yfinance</option>
                  </select>
                </label>
                <span className="market-muted market-small providers-routing-note">
                  {draft.preferred === "auto"
                    ? "US-Aktien über Alpaca, wenn verfügbar. yfinance dient international und als Ersatz."
                    : draft.preferred === "alpaca"
                      ? "Alpaca zuerst für US-Aktien. Ohne Zugang startet yfinance, wenn aktiv."
                      : "yfinance zuerst – auch für US-Aktien; Kurse sind verzögert."}
                </span>
              </div>
              <div className="providers-line providers-routing-footer">
                <span className="market-muted market-small">
                  {dirty
                    ? "Ungespeicherte Änderungen"
                    : data.updatedAt
                      ? `Gespeichert ${formatStamp(data.updatedAt, p.zone, p.locale)}`
                      : "Noch nicht gespeichert"}
                </span>
                <Button
                  className="primary"
                  disabled={!dirty || busy}
                  onClick={() => void save()}
                >
                  <Save />
                  {saving ? "Speichere …" : "Einstellungen speichern"}
                </Button>
              </div>
            </section>

            {aiOpen && (
              <div className="providers-ai" id="providers-ai" ref={aiRef}>
                <ProviderSettings key="ai-provider-open" />
              </div>
            )}
          </div>

          <section className="providers-block providers-more">
            <div>
              <h2>Weitere Dienste &amp; Konfigurationswege</h2>
              <p className="market-muted market-small">
                Serverkonfiguration für weitere Module. Werte bleiben verborgen;
                technische Variablen stehen in den Details.
              </p>
            </div>
            {paths.map((item) => (
              <details key={item.id} ref={item.id === guide?.service ? guideRef : undefined}>
                <summary>
                  <span>{displayText(item.label)}</span>
                  <span className={configStatusClass(item.status)}>
                    {CONFIG_STATUS_LABELS[item.status]}
                  </span>
                </summary>
                {guide?.service === item.id && <Button onClick={() => history.back()}>Zurück: {guide.origin}</Button>}
                <p>Nur Anleitung · Einrichtung auf dem Server. {displayText(item.purpose)}</p>
                {item.statusDetail && (
                  <p className="market-small">
                    {displayText(item.statusDetail)}
                  </p>
                )}
                <div className="market-config-env">
                  {item.env.map((env) => (
                    <span
                      key={env.name}
                      className={
                        env.state === "present"
                          ? "market-env-chip market-env-chip-on"
                          : "market-env-chip"
                      }
                    >
                      <code>{env.name}</code>
                      <small>
                        {env.role === "required" ? "erforderlich" : "optional"}
                        {env.secret ? " · Secret" : ""} ·{" "}
                        {env.state === "present"
                          ? "gesetzt"
                          : env.state === "missing"
                            ? "fehlt"
                            : "nicht einsehbar"}
                      </small>
                    </span>
                  ))}
                </div>
                {item.docs.length > 0 && (
                  <p className="market-small">
                    Doku: {item.docs.map(displayText).join(", ")}
                  </p>
                )}
              </details>
            ))}
            {data.futureModules.length > 0 && (
              <details>
                <summary>Nicht freigeschaltete Module</summary>
                {data.futureModules.map((item) => (
                  <p key={item.id}>
                    <strong>{displayText(item.label)}</strong> ·{" "}
                    {displayText(item.reason)}
                  </p>
                ))}
              </details>
            )}
          </section>
        </>
      )}
    </div>
  );
}
