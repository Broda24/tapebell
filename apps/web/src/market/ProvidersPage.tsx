import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, CheckCircle2, RefreshCw, Save } from "lucide-react";
import { Button, Panel } from "@tapebell/ui";
import type { FeatureProps } from "../feature";
import {
  describeMarketError,
  formatTime,
  getProviders,
  probeProvider,
  saveProviders,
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

interface Draft {
  preferred: "auto" | "alpaca" | "yfinance";
  alpacaFeed: "iex" | "sip";
  alpacaEnabled: boolean;
  yfinanceEnabled: boolean;
}

/** D20 – Datenanbieter: Status, Feed-Wahl, Berechtigungen und Routing-Präferenz ohne Secrets. */
export function ProvidersPage({ p }: FeatureProps) {
  const [data, setData] = useState<ProvidersResponse | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [probing, setProbing] = useState<"alpaca" | "yfinance" | null>(null);

  const apply = useCallback((response: ProvidersResponse) => {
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

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      apply(await getProviders());
    } catch (err) {
      setError(describeMarketError(err));
    } finally {
      setLoading(false);
    }
  }, [apply]);

  useEffect(() => {
    void load();
  }, [load]);

  async function save() {
    if (!draft) return;
    setSaving(true);
    setMessage(null);
    setError(null);
    try {
      const response = await saveProviders(draft);
      apply(response);
      setMessage("Routing-Einstellungen in PostgreSQL gespeichert.");
    } catch (err) {
      setError(`Speichern fehlgeschlagen: ${describeMarketError(err)}`);
    } finally {
      setSaving(false);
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
      const refreshed = await getProviders().catch(() => null);
      if (refreshed && !dirty) apply(refreshed);
      else if (refreshed && data) {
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
                          : `nicht konfiguriert – benötigt ${alpaca.requiredEnv.join(", ")}`}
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

                  <fieldset className="market-fieldset">
                    <legend>Feed</legend>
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
