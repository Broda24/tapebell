import { useCallback, useEffect, useState, type FormEvent } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  KeyRound,
  RefreshCw,
  Save,
  ShieldCheck,
  Trash2,
} from "lucide-react";
import { Button, Panel } from "@tapebell/ui";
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
  editableInD20: boolean;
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
  stack_secret: "Stack-Secret MARKET_MASTER_KEY",
  volume_file: "Persistentes Volume",
  volume_file_pending: "Volume (wird beim ersten Speichern erzeugt)",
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
        return "Schlüssel-Eingabe über öffentliche HTTP-Adressen ist gesperrt. HTTPS, localhost oder eine private LAN-/NetBird-Adresse in APP_ORIGIN verwenden.";
      case "origin_unavailable":
        return "Sichere Herkunft konnte nicht bestätigt werden (APP_ORIGIN/Host prüfen).";
      case "origin":
        return "Anfrage-Herkunft passt nicht zu APP_ORIGIN.";
      case "api_key":
        return "API Key ID ungültig: 8–128 sichtbare ASCII-Zeichen ohne Leerzeichen erforderlich.";
      case "api_secret":
        return "API Secret ungültig: 16–256 sichtbare ASCII-Zeichen ohne Leerzeichen erforderlich.";
      case "alpaca_feed":
        return "Feed ungültig: nur IEX oder SIP erlaubt.";
      case "master_key_invalid":
        return "Masterkey ist ungültig. MARKET_MASTER_KEY in der Stack-Konfiguration prüfen (32 Byte: 64 Hexzeichen oder Base64url).";
      case "master_key_unavailable":
        return "Masterkey-Volume ist nicht beschreibbar. Volume market_secrets/Rechte prüfen oder explizites Stack-Secret MARKET_MASTER_KEY setzen.";
      case "storage":
        return "Datenbank nicht verfügbar; die Zugangsdaten wurden nicht gespeichert.";
      default:
        return describeMarketError(error);
    }
  }
  return describeMarketError(error);
}

interface Draft {
  preferred: "auto" | "alpaca" | "yfinance";
  alpacaFeed: "iex" | "sip";
  alpacaEnabled: boolean;
  yfinanceEnabled: boolean;
}

/** D20 – Datenanbieter: Status, Feed-Wahl, sichere Alpaca-Schlüssel, Berechtigungen und Routing-Präferenz. */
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
      setMessage("Routing-Einstellungen in PostgreSQL gespeichert.");
    } catch (err) {
      setError(`Speichern fehlgeschlagen: ${describeMarketError(err)}`);
    } finally {
      setSaving(false);
    }
  }

  async function saveCredentials(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!draft || credBusy) return;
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
            ? "Alpaca-Zugang verschlüsselt gespeichert und Feed übernommen. Der gespeicherte Zugang hat Vorrang; ENV-Fallback bleibt als Reserve."
            : "Alpaca-Zugang verschlüsselt gespeichert und Feed übernommen."
          : "Zugang verarbeitet.",
      );
    } catch (err) {
      // Secret nicht im UI-Zustand belassen; Key ID darf zur Korrektur stehen bleiben.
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
          "Gespeicherte Schlüssel gelöscht. Der ENV-Fallback ALPACA_API_KEY/ALPACA_API_SECRET bleibt aktiv.",
        );
      } else if (status?.envPartial) {
        setCredentialMessage(
          "Gespeicherte Schlüssel gelöscht. Der ENV-Fallback ist unvollständig; Alpaca ist nicht konfiguriert.",
        );
      } else {
        setCredentialMessage(
          "Gespeicherte Schlüssel gelöscht. Alpaca ist ohne gültigen ENV-Fallback nicht konfiguriert.",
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
        `${provider === "alpaca" ? "Alpaca" : "yfinance Companion"}: ${STATUS_LABELS[result.status]} (${result.latencyMs} ms) – ${result.detail}`,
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

  const alpaca = data?.providers.find((item) => item.id === "alpaca");
  const yfinance = data?.providers.find((item) => item.id === "yfinance");
  const credentials = alpaca?.credentials;
  const writePolicy = data?.credentialWrite;
  const writeAllowed = Boolean(writePolicy?.allowed);
  const inputsDisabled = !writeAllowed || credBusy !== null;
  const saveDisabled =
    !writeAllowed ||
    credBusy !== null ||
    !credentials?.masterKey.writable ||
    !keyId.trim() ||
    !apiSecret.trim();
  const dirty = Boolean(
    data &&
    draft &&
    (draft.preferred !== data.preferred ||
      draft.alpacaFeed !== alpaca?.feed ||
      draft.alpacaEnabled !== alpaca?.enabled ||
      draft.yfinanceEnabled !== yfinance?.enabled),
  );

  return (
    <div className="market-root market-providers">
      <div className="market-toolbar">
        <div className="market-row market-grow">
          <h1>Datenanbieter</h1>
          <span className="market-muted">
            Marktdaten und Research · Alpaca ausschließlich Daten · Schlüssel
            bleiben serverseitig
          </span>
        </div>
        <Button disabled={loading} onClick={() => void load()}>
          <RefreshCw />
          Aktualisieren
        </Button>
      </div>

      {error && (
        <p className="market-error" role="alert">
          {error}
        </p>
      )}
      {message && (
        <div className="market-banner" role="status">
          <span>{message}</span>
        </div>
      )}
      {loading && !data && (
        <p className="market-muted">Provider-Status wird geladen …</p>
      )}

      {data && draft && (
        <>
          <Panel title="Routing-Präferenz">
            <div className="market-panel-body">
              <div
                className="market-choice-row"
                role="radiogroup"
                aria-label="Routing-Präferenz"
              >
                {(
                  [
                    [
                      "auto",
                      "Automatisch",
                      "US-Ticker ohne Börsenzusatz über Alpaca (falls konfiguriert), sonst yfinance; internationale/dotierte Ticker über yfinance.",
                    ],
                    [
                      "alpaca",
                      "Alpaca bevorzugen",
                      "Alpaca zuerst für US-Ticker; ohne nutzbares Alpaca startet yfinance, sofern aktiviert. Fehler bei aktivem Alpaca lösen keinen stillen Wechsel aus.",
                    ],
                    [
                      "yfinance",
                      "yfinance bevorzugen",
                      "yfinance zuerst, auch für US-Ticker (verzögert, inoffiziell); Alpaca nur als Startquelle, wenn yfinance fehlt.",
                    ],
                  ] as const
                ).map(([value, label, hint]) => (
                  <label
                    key={value}
                    className={
                      draft.preferred === value
                        ? "market-choice market-choice-active"
                        : "market-choice"
                    }
                  >
                    <input
                      type="radio"
                      name="preferred"
                      value={value}
                      checked={draft.preferred === value}
                      onChange={() => setDraft({ ...draft, preferred: value })}
                    />
                    <span>
                      <strong>{label}</strong>
                      <small>{hint}</small>
                    </span>
                  </label>
                ))}
              </div>
              <p className="market-muted market-small">
                Eine Ersatzhistorie wird nur explizit gesetzt oder als
                Startquelle ohne konfigurierten Alpaca-Zugang genutzt. Das
                Feed-Feld kennzeichnet sie dann als „yfinance-replacement“ bzw.
                „…:replacement“; es gibt keinen stillen Feedwechsel innerhalb
                einer Serie.
              </p>
            </div>
          </Panel>

          <div className="market-two-column">
            {alpaca && (
              <Panel
                title="Alpaca · Marktdaten"
                action={<ProviderStatusBadge card={alpaca} />}
              >
                <div className="market-panel-body">
                  <p className="market-muted">{alpaca.role}</p>
                  <dl className="market-facts">
                    <div>
                      <dt>Serverzugang</dt>
                      <dd>
                        {alpaca.configured
                          ? "konfiguriert (Schlüssel nur im Backend)"
                          : `nicht konfiguriert – benötigt ${alpaca.requiredEnv.join(", ")} oder verschlüsselte Speicherung in D20`}
                      </dd>
                    </div>
                    <div>
                      <dt>Tarif</dt>
                      <dd>{alpaca.plan ?? "nicht abgefragt"}</dd>
                    </div>
                    <div>
                      <dt>Letzte Prüfung</dt>
                      <dd>
                        {alpaca.checkedAt
                          ? formatTime(alpaca.checkedAt, p.zone, p.locale)
                          : "noch nicht geprüft"}
                      </dd>
                    </div>
                    <div>
                      <dt>Status</dt>
                      <dd>
                        {alpaca.statusDetail ?? STATUS_LABELS[alpaca.status]}
                      </dd>
                    </div>
                  </dl>
                  <p className="market-muted market-small">{alpaca.planNote}</p>

                  <label className="market-check">
                    <input
                      type="checkbox"
                      checked={draft.alpacaEnabled}
                      onChange={(event) =>
                        setDraft({
                          ...draft,
                          alpacaEnabled: event.target.checked,
                        })
                      }
                    />
                    Alpaca für Abrufe aktivieren
                  </label>

                  {credentials && writePolicy && (
                    <div className="market-subsection">
                      <h2>Zugang und Verschlüsselung</h2>
                      <dl className="market-facts">
                        <div>
                          <dt>Aktive Quelle</dt>
                          <dd>
                            {credentials.source === "stored"
                              ? "verschlüsselt in PostgreSQL gespeichert (D20)"
                              : credentials.source === "env"
                                ? "ENV-Fallback ALPACA_API_KEY / ALPACA_API_SECRET"
                                : "nicht konfiguriert"}
                          </dd>
                        </div>
                        <div>
                          <dt>Gespeicherter Zugang</dt>
                          <dd>
                            {credentials.stored
                              ? credentials.storedReadable
                                ? `vorhanden und entschlüsselbar${credentials.storedUpdatedAt ? ` (Stand ${formatTime(credentials.storedUpdatedAt, p.zone, p.locale)})` : ""}`
                                : "vorhanden, aber mit aktuellem Masterkey nicht entschlüsselbar"
                              : "nicht gespeichert"}
                          </dd>
                        </div>
                        <div>
                          <dt>ENV-Fallback</dt>
                          <dd>
                            {credentials.envAvailable
                              ? "ALPACA_API_KEY und ALPACA_API_SECRET gesetzt"
                              : credentials.envPartial
                                ? "unvollständig (nur eine der beiden Variablen gesetzt)"
                                : "nicht gesetzt"}
                          </dd>
                        </div>
                        <div>
                          <dt>Masterkey</dt>
                          <dd>
                            {MASTER_KEY_LABELS[credentials.masterKey.source]} ·{" "}
                            {credentials.masterKey.detail}
                          </dd>
                        </div>
                      </dl>

                      {credentials.storageError && (
                        <p
                          className="market-banner market-banner-warn"
                          role="alert"
                        >
                          <AlertTriangle />
                          <span>
                            Datenbank nicht erreichbar; gespeicherte Schlüssel
                            können aktuell nicht gelesen werden. ENV-Fallback
                            bleibt wirksam, sofern vollständig gesetzt.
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
                              Gespeicherte Schlüssel können mit dem aktuellen
                              Masterkey nicht entschlüsselt werden (Masterkey
                              gewechselt oder Volume ersetzt?). Zugang ersetzen
                              oder löschen; bei vollständigem ENV-Fallback gilt
                              dieser.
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
                            ENV-Fallback unvollständig: ALPACA_API_KEY und
                            ALPACA_API_SECRET müssen gemeinsam gesetzt sein.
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
                            gültig ist (MARKET_MASTER_KEY korrigieren oder
                            beschreibbares Volume market_secrets bereitstellen).
                            Löschen eines vorhandenen gespeicherten Zugangs
                            bleibt möglich.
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
                            <p>{writePolicy.message}</p>
                            <p className="market-small">
                              Arcane-Anleitung für HTTP:
                            </p>
                            <ol className="market-list market-small">
                              {writePolicy.steps.map((step) => (
                                <li key={step}>{step}</li>
                              ))}
                            </ol>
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
                                Unverschlüsselte HTTP-Verbindung im privaten
                                Netz: Key und Secret werden ohne TLS an den
                                Server übertragen. Nur in einem
                                vertrauenswürdigen privaten Netz verwenden; für
                                öffentliche Netze HTTPS einsetzen.
                              </span>
                            </p>
                          )}
                          <p className="market-muted market-small market-secure-hint">
                            <ShieldCheck />
                            <span>
                              {writePolicy.message} Key und Secret werden nie an
                              den Browser zurückgegeben, nicht geloggt und nicht
                              in Browser-Speichern (localStorage,
                              sessionStorage, IndexedDB) abgelegt.
                            </span>
                          </p>
                        </>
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
                              type="text"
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
                              autoComplete="off"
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

                        <fieldset className="market-fieldset">
                          <legend>Alpaca-Feed</legend>
                          {(
                            [
                              [
                                "iex",
                                "IEX (Teilmarkt, kein vollständiges US-Konsolidat)",
                              ],
                              [
                                "sip",
                                "SIP (konsolidiert, Abo/Berechtigung erforderlich)",
                              ],
                            ] as const
                          ).map(([feed, label]) => {
                            const meta = alpaca.feeds.find(
                              (item) => item.id === feed,
                            );
                            return (
                              <label
                                key={feed}
                                className={
                                  draft.alpacaFeed === feed
                                    ? "market-choice market-choice-active"
                                    : "market-choice"
                                }
                              >
                                <input
                                  type="radio"
                                  name="alpacaFeed"
                                  value={feed}
                                  checked={draft.alpacaFeed === feed}
                                  onChange={() =>
                                    setDraft({ ...draft, alpacaFeed: feed })
                                  }
                                />
                                <span>
                                  <strong>{label}</strong>
                                  <small>
                                    {meta?.note ?? ""} · Kennzeichnung:{" "}
                                    {meta?.delayed
                                      ? "verzögert laut Konfiguration"
                                      : "nicht verzögert laut Konfiguration"}
                                  </small>
                                </span>
                              </label>
                            );
                          })}
                        </fieldset>

                        <p className="market-muted market-small">
                          Speicherung: AES-256-GCM in PostgreSQL-Tabelle
                          market_secrets; der zufällige Masterkey liegt separat
                          als Stack-Secret MARKET_MASTER_KEY oder im
                          persistenten Volume
                          (/home/node/.tapebell-secrets/master.key). Beim
                          Speichern wird der gewählte Feed mit übernommen; die
                          Routing-Einstellungen lassen sich weiterhin mit
                          „Einstellungen speichern“ sichern.
                        </p>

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
                                : "Zugang verschlüsselt speichern"}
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
                                  disabled={!writeAllowed || credBusy !== null}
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
                                disabled={!writeAllowed || credBusy !== null}
                                onClick={() => setConfirmDelete(true)}
                              >
                                <Trash2 />
                                Gespeicherte Schlüssel löschen
                              </Button>
                            ))}
                        </div>
                      </form>

                      {credentialError && (
                        <p className="market-error" role="alert">
                          {credentialError}
                        </p>
                      )}
                      {credentialMessage && (
                        <div className="market-banner" role="status">
                          <span>{credentialMessage}</span>
                        </div>
                      )}
                    </div>
                  )}

                  <div className="market-subsection">
                    <h2>Erforderliche Rechte</h2>
                    <ul className="market-list">
                      {alpaca.requiredPermissions.map((item) => (
                        <li key={item}>{item}</li>
                      ))}
                    </ul>
                    <h2>Genutzte Endpunkte</h2>
                    <ul className="market-list market-mono">
                      {alpaca.endpoints.map((item) => (
                        <li key={item}>{item}</li>
                      ))}
                    </ul>
                    <p className="market-muted market-small">
                      Handelszugriff:{" "}
                      {alpaca.tradingAccess
                        ? "aktiv"
                        : "ausgeschlossen (nur Daten)"}{" "}
                      · Schlüsselvariablen: {alpaca.requiredEnv.join(", ")}{" "}
                      (Werte werden nie an den Client übertragen)
                    </p>
                  </div>

                  <div className="market-row">
                    <Button
                      disabled={probing !== null}
                      onClick={() => void probe("alpaca")}
                    >
                      <RefreshCw />
                      {probing === "alpaca" ? "Prüfe …" : "Verbindung testen"}
                    </Button>
                  </div>
                  <ul className="market-list market-small market-muted">
                    {alpaca.notes.map((note) => (
                      <li key={note}>{note}</li>
                    ))}
                  </ul>
                </div>
              </Panel>
            )}

            {yfinance && (
              <Panel
                title="yfinance Companion · Ergänzung"
                action={<ProviderStatusBadge card={yfinance} />}
              >
                <div className="market-panel-body">
                  <p className="market-muted">{yfinance.role}</p>
                  <dl className="market-facts">
                    <div>
                      <dt>Serverzugang</dt>
                      <dd>
                        {yfinance.configured
                          ? "konfiguriert (URL und Token nur serverseitig)"
                          : `nicht konfiguriert – benötigt ${yfinance.requiredEnv.join(", ")}`}
                      </dd>
                    </div>
                    <div>
                      <dt>Konfigurationsweg</dt>
                      <dd>
                        {yfinance.configPath ??
                          "Stack-ENV MARKET_COMPANION_TOKEN"}
                      </dd>
                    </div>
                    <div>
                      <dt>Feed</dt>
                      <dd>yfinance · immer verzögert gekennzeichnet</dd>
                    </div>
                    <div>
                      <dt>Letzte Prüfung</dt>
                      <dd>
                        {yfinance.checkedAt
                          ? formatTime(yfinance.checkedAt, p.zone, p.locale)
                          : "noch nicht geprüft"}
                      </dd>
                    </div>
                    <div>
                      <dt>Status</dt>
                      <dd>
                        {yfinance.statusDetail ??
                          STATUS_LABELS[yfinance.status]}
                      </dd>
                    </div>
                  </dl>
                  <p className="market-muted market-small">
                    {yfinance.planNote}
                  </p>

                  <label className="market-check">
                    <input
                      type="checkbox"
                      checked={draft.yfinanceEnabled}
                      onChange={(event) =>
                        setDraft({
                          ...draft,
                          yfinanceEnabled: event.target.checked,
                        })
                      }
                    />
                    yfinance Companion aktivieren (Suche, Research,
                    internationale Titel)
                  </label>

                  <div className="market-subsection">
                    <h2>Erforderliche Rechte</h2>
                    <ul className="market-list">
                      {yfinance.requiredPermissions.map((item) => (
                        <li key={item}>{item}</li>
                      ))}
                    </ul>
                    <h2>Genutzte Endpunkte</h2>
                    <ul className="market-list market-mono">
                      {yfinance.endpoints.map((item) => (
                        <li key={item}>{item}</li>
                      ))}
                    </ul>
                    <p className="market-muted market-small">
                      Handelszugriff:{" "}
                      {yfinance.tradingAccess
                        ? "aktiv"
                        : "ausgeschlossen (nur Daten)"}{" "}
                      · Schlüsselvariablen: {yfinance.requiredEnv.join(", ")}
                    </p>
                  </div>

                  <div className="market-row">
                    <Button
                      disabled={probing !== null}
                      onClick={() => void probe("yfinance")}
                    >
                      <RefreshCw />
                      {probing === "yfinance" ? "Prüfe …" : "Verbindung testen"}
                    </Button>
                  </div>
                  <ul className="market-list market-small market-muted">
                    {yfinance.notes.map((note) => (
                      <li key={note}>{note}</li>
                    ))}
                  </ul>
                </div>
              </Panel>
            )}
          </div>

          <div className="market-row market-save-row">
            <Button
              className="primary"
              disabled={!dirty || saving}
              onClick={() => void save()}
            >
              <Save />
              {saving ? "Speichere …" : "Einstellungen speichern"}
            </Button>
            {dirty && (
              <span className="market-muted market-small">
                Ungespeicherte Änderungen
              </span>
            )}
            {data.updatedAt && (
              <span className="market-muted market-small">
                Zuletzt gespeichert{" "}
                {formatTime(data.updatedAt, p.zone, p.locale)}
              </span>
            )}
          </div>

          <Panel title="Weitere Provider und Konfigurationswege">
            <div className="market-panel-body">
              <div className="market-config-paths">
                <div className="market-config-path">
                  <strong>D20 · verschlüsselt</strong>
                  <span>
                    Alpaca API Key ID und Secret werden mit AES-256-GCM
                    verschlüsselt in PostgreSQL gespeichert. Der zufällige
                    Masterkey liegt getrennt davon im persistenten Docker-Volume
                    market_secrets oder im expliziten Stack-Secret
                    MARKET_MASTER_KEY. ENV ALPACA_API_KEY/ALPACA_API_SECRET
                    bleibt Fallback; gespeicherte Schlüssel haben Vorrang.
                  </span>
                </div>
                <div className="market-config-path">
                  <strong>Stack-Konfiguration (Arcane / compose.yaml)</strong>
                  <span>
                    Alle übrigen Provider und Grenzwerte werden in der privaten
                    Stack-Konfiguration als ENV gesetzt. D20 zeigt nur
                    Variablennamen und Vorhandensein (nie Werte) sowie den
                    zuständigen Modulpfad; Secrets gehören nicht ins Repository.
                    Details: deploy/arcane.example, docs/betrieb.md,
                    docs/market.md.
                  </span>
                </div>
                <div className="market-config-path">
                  <strong>Modul-Einstellungen</strong>
                  <span>
                    Aktivierung, Freigaben und Budgets werden in den jeweiligen
                    Ansichten verwaltet (z. B. KI/MCP in D15–D17, Alarme in
                    D06/D07, Finanzen in D10–D14). Feed-Wahl und
                    Routing-Präferenz für den Markt bleiben in D20.
                  </span>
                </div>
              </div>
              <p className="market-muted market-small">
                Übersicht der vorhandenen Provider und Konfigurationswege.
                Status wird aus der Server-Umgebung gelesen; „nicht einsehbar“
                bedeutet, dass die Variable nur in einem anderen Prozess (z. B.
                Alarmdienst) gelesen wird.
              </p>
              <div className="market-config-list">
                {(data.configurationPaths ?? []).map((item) => (
                  <article key={item.id} className="market-config-card">
                    <div className="market-config-head">
                      <div>
                        <strong>{item.label}</strong>
                        <span className="market-muted market-small">
                          {item.module}
                        </span>
                      </div>
                      <span className={configStatusClass(item.status)}>
                        {CONFIG_STATUS_LABELS[item.status]}
                      </span>
                    </div>
                    <p className="market-muted market-small">{item.purpose}</p>
                    <p className="market-small">{item.statusDetail}</p>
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
                    <p className="market-muted market-small">
                      {item.editableInD20
                        ? "In D20 bearbeitbar."
                        : "Nur Stack-ENV; nicht in D20 bearbeitbar."}{" "}
                      · Dokumentation: {item.docs.join(", ")}
                    </p>
                  </article>
                ))}
              </div>
            </div>
          </Panel>

          <Panel title="Nicht freigegebene Datenmodule">
            <div className="market-panel-body">
              <ul className="market-list">
                {data.futureModules.map((item) => (
                  <li key={item.id}>
                    <strong>{item.label}</strong> — deaktiviert: {item.reason}
                  </li>
                ))}
              </ul>
              <p className="market-muted market-small">
                Fehlende Quellen werden nicht durch Demo- oder Zufallsdaten
                ersetzt. Rechte, Tarife, Speicherung und Weitergabe sind vor
                Aktivierung zu belegen (I05).
              </p>
            </div>
          </Panel>
        </>
      )}
    </div>
  );
}
