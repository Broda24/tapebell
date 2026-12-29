import { useCallback, useEffect, useState, type FormEvent } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  KeyRound,
  RefreshCw,
  Save,
  Trash2,
} from "lucide-react";
import { Button } from "@tapebell/ui";
import { ProviderSettings } from "../assistant/ProviderSettings";
import "./providers.css";
import type { FeatureProps } from "../feature";
import {
  MarketError,
  describeMarketError,
  formatTime,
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

interface Draft {
  preferred: "auto" | "alpaca" | "yfinance";
  alpacaFeed: "iex" | "sip";
  alpacaEnabled: boolean;
  yfinanceEnabled: boolean;
}

/** Datenquellen: Status, Feed-Wahl, sichere Alpaca-Schlüssel, KI-Anbieter und Routing-Präferenz. */
export function ProvidersPage({ p }: FeatureProps) {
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
  const saveDisabled =
    !writeAllowed ||
    busy ||
    !credentials?.masterKey.writable ||
    !keyId.trim() ||
    !apiSecret.trim();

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

  return (
    <div className="market-root market-providers">
      <div className="market-toolbar">
        <div>
          <h1>Datenquellen</h1>
          <p className="market-muted market-small">
            Marktdaten, KI-Anbieter und Zugänge
          </p>
        </div>
        <Button disabled={busy || dirty} onClick={() => void load()}>
          <RefreshCw />
          Aktualisieren
        </Button>
      </div>

      <div className="providers-layout">
        <div className="providers-main">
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
            <section className="providers-block">
              <div className="providers-line">
                <h2>Marktdaten</h2>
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
              </div>
              <p className="market-muted market-small">
                {draft.preferred === "auto"
                  ? "US-Aktien über Alpaca, wenn verfügbar. yfinance dient international und als Ersatz."
                  : draft.preferred === "alpaca"
                    ? "Alpaca zuerst für US-Aktien. Ohne Zugang startet yfinance, wenn aktiv."
                    : "yfinance zuerst – auch für US-Aktien; Kurse sind verzögert."}{" "}
                Kein automatischer Wechsel bei laufenden Abrufen.
              </p>

              {data.providers.map((card) => {
                const isAlpaca = card.id === "alpaca";
                const field = isAlpaca ? "alpacaEnabled" : "yfinanceEnabled";
                return (
                  <article className="providers-source" key={card.id}>
                    <div className="providers-line">
                      <div className="market-row market-wrap">
                        <strong>
                          {isAlpaca ? "Alpaca" : "yfinance Companion"}
                        </strong>
                        <ProviderStatusBadge card={card} />
                      </div>
                      <label className="market-check">
                        <input
                          type="checkbox"
                          disabled={busy}
                          checked={draft[field]}
                          onChange={(event) =>
                            setDraft({
                              ...draft,
                              [field]: event.target.checked,
                            })
                          }
                          aria-label={`${card.name} für Abrufe aktivieren`}
                        />
                        Aktiv
                      </label>
                    </div>
                    <div className="providers-line">
                      {isAlpaca ? (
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
                      ) : (
                        <span className="market-muted market-small">
                          Suche, Research und internationale Titel · verzögert
                        </span>
                      )}
                      <Button
                        disabled={busy}
                        onClick={() => void probe(card.id)}
                      >
                        {probing === card.id
                          ? "Prüfe …"
                          : "Verbindung testen"}
                      </Button>
                    </div>
                    <details>
                      <summary>Details und Rechte</summary>
                      <p>{displayText(card.role)}</p>
                      <p>
                        {card.checkedAt
                          ? formatTime(card.checkedAt, p.zone, p.locale)
                          : "Noch nicht geprüft"}{" "}
                        ·{" "}
                        {displayText(
                          card.statusDetail ?? STATUS_LABELS[card.status],
                        )}
                      </p>
                      {card.plan && (
                        <p>
                          {card.plan} {displayText(card.planNote)}
                        </p>
                      )}
                      {card.feeds.map((feed) => (
                        <p key={feed.id}>
                          {feed.id} · {displayText(feed.note)}
                          {feed.delayed ? " · verzögert" : ""}
                        </p>
                      ))}
                      <p>
                        Konfiguration: {card.requiredEnv.join(", ")} · Rechte:{" "}
                        {card.requiredPermissions
                          .map(displayText)
                          .join(" · ")}
                      </p>
                      <p className="market-mono market-small">
                        {card.endpoints.join(" · ")}
                      </p>
                      {card.notes.map((note) => (
                        <p key={note}>{displayText(note)}</p>
                      ))}
                    </details>
                  </article>
                );
              })}

              <div className="providers-line">
                <span className="market-muted market-small">
                  {dirty
                    ? "Ungespeicherte Änderungen"
                    : data.updatedAt
                      ? `Gespeichert ${formatTime(data.updatedAt, p.zone, p.locale)}`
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
          )}
        </div>

        <aside className="providers-side">
          <ProviderSettings />
          {credentials && writePolicy && (
            <section className="providers-block">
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
                Nur Marktdaten. Ein neuer Schlüssel ersetzt den gespeicherten
                Zugang; der gewählte Feed wird übernommen.
              </p>

              {credentials.storageError && (
                <p
                  className="market-banner market-banner-warn"
                  role="alert"
                >
                  <AlertTriangle />
                  <span>
                    Datenbank nicht erreichbar; gespeicherte Schlüssel können
                    nicht gelesen werden. Ein vollständiger Serverzugang bleibt
                    wirksam.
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
                      Gespeicherte Schlüssel sind mit dem aktuellen Masterkey
                      nicht lesbar. Zugang ersetzen oder löschen; ein
                      vollständiger Serverzugang gilt als Reserve.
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
                    Serverzugang unvollständig: beide Alpaca-Schlüssel müssen
                    gesetzt sein.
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
                    Neues Speichern ist gesperrt, bis der Masterkey gültig und
                    beschreibbar ist. Löschen bleibt möglich.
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
                        HTTP im privaten Netz: Key und Secret werden ohne TLS
                        übertragen. Nur im vertrauenswürdigen LAN verwenden,
                        sonst HTTPS.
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
                          onChange={(event) => setKeyId(event.target.value)}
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
                          onChange={(event) => setApiSecret(event.target.value)}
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
                    <div className="market-row market-wrap market-credential-actions">
                      <Button
                        type="submit"
                        className="primary"
                        disabled={saveDisabled}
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
                          <span className="market-row market-wrap market-danger-row">
                            <span className="market-small">
                              Gespeicherte Schlüssel wirklich löschen?
                            </span>
                            <Button
                              type="button"
                              className="danger"
                              disabled={inputsDisabled}
                              onClick={() => void deleteCredentials()}
                            >
                              <Trash2 />
                              {credBusy === "delete"
                                ? "Lösche …"
                                : "Löschen bestätigen"}
                            </Button>
                            <Button
                              type="button"
                              disabled={credBusy !== null}
                              onClick={() => setConfirmDelete(false)}
                            >
                              Abbrechen
                            </Button>
                          </span>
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
                  AES-256-GCM in PostgreSQL. Der Masterkey liegt getrennt auf
                  dem Server. Gespeicherte Schlüssel haben Vorrang vor
                  Servervariablen.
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
                                ? ` (${formatTime(credentials.storedUpdatedAt, p.zone, p.locale)})`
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
                    <dd>{MASTER_KEY_LABELS[credentials.masterKey.source]}</dd>
                  </div>
                </dl>
              </details>
            </section>
          )}
        </aside>

        {data && (
          <section className="providers-block providers-more">
            <div>
              <h2>Weitere Dienste</h2>
              <p className="market-muted market-small">
                Serverkonfiguration für weitere Module. Werte bleiben verborgen.
              </p>
            </div>
            {paths.map((item) => (
              <details key={item.id}>
                <summary>
                  <span>{displayText(item.label)}</span>
                  <span className={configStatusClass(item.status)}>
                    {CONFIG_STATUS_LABELS[item.status]}
                  </span>
                </summary>
                <p>{displayText(item.purpose)}</p>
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
                        {env.role === "required"
                          ? "erforderlich"
                          : "optional"}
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
        )}
      </div>
    </div>
  );
}
