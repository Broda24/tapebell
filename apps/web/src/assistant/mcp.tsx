import { useState, type FormEvent } from "react";
import {
  ArrowDownToLine,
  ArrowUpFromLine,
  Check,
  Copy,
  KeyRound,
  Link2,
  Play,
  Plus,
  RefreshCw,
  Server,
  ShieldCheck,
  ShieldOff,
  Trash2,
  Unplug,
} from "lucide-react";
import { Button, Field, Modal } from "@tapebell/ui";
import { api, type FeatureProps } from "../feature";
import {
  Badge,
  ErrorPanel,
  LoadingLine,
  Notice,
  PageHeader,
  StatusBadges,
  auditActionLabel,
  errorMessage,
  formatDateTime,
  shortHash,
  toolAccessLabel,
  toolTitle,
  useResource,
  type AssistantSettings,
  type AssistantStatus,
  type AuditResponse,
  type ClientsResponse,
  type McpClient,
  type McpServer,
  type McpServerTool,
  type ServersResponse,
} from "./shared";

const MAX_SERVERS = 10;

function ToolRow({
  tool,
  granted,
  disabled,
  actionLabel,
  onToggle,
}: {
  tool: McpServerTool;
  granted: boolean;
  disabled: boolean;
  actionLabel: [string, string];
  onToggle: () => void;
}) {
  return (
    <div className="assistant-permission-row assistant-permission-compact">
      <div>
        <div className="assistant-badges">
          <strong>{tool.title ?? tool.name}</strong>
          <code>{tool.name}</code>
          <Badge tone={tool.readOnly ? "ok" : "danger"}>
            {tool.readOnly
              ? "Schreibgeschützt"
              : "Nicht schreibgeschützt · gesperrt"}
          </Badge>
          <Badge tone={granted ? "ok" : "neutral"}>
            {granted ? "Freigegeben" : "Nicht freigegeben"}
          </Badge>
        </div>
        <p>{tool.description || "Keine Beschreibung vom Server geliefert."}</p>
        {!tool.readOnly && (
          <small>
            Schreibwerkzeuge können nicht freigegeben werden. Aufrufe werden
            serverseitig gesperrt.
          </small>
        )}
      </div>
      {tool.readOnly && (
        <Button
          className={granted ? "" : "primary"}
          disabled={disabled}
          onClick={onToggle}
        >
          {granted ? <ShieldOff /> : <ShieldCheck />}
          {granted ? actionLabel[0] : actionLabel[1]}
        </Button>
      )}
    </div>
  );
}

export default function McpPage({ p }: Pick<FeatureProps, "p">) {
  const status = useResource<AssistantStatus>("assistant/status");
  const clients = useResource<ClientsResponse>("assistant/mcp/clients");
  const servers = useResource<ServersResponse>("assistant/mcp/servers");
  const audit = useResource<AuditResponse>("assistant/audit?limit=100");
  const [tab, setTab] = useState<"inbound" | "outbound">("inbound");
  const [optInOpen, setOptInOpen] = useState(false);
  const [optInChecked, setOptInChecked] = useState(false);
  const [settingsError, setSettingsError] = useState("");
  const [actionBusy, setActionBusy] = useState("");
  const [actionError, setActionError] = useState("");
  const [actionNotice, setActionNotice] = useState("");
  const [clientModal, setClientModal] = useState(false);
  const [clientName, setClientName] = useState("");
  const [clientError, setClientError] = useState("");
  const [newClient, setNewClient] = useState<{
    name: string;
    token: string;
  } | null>(null);
  const [copied, setCopied] = useState("");
  const [revokeClientTarget, setRevokeClientTarget] =
    useState<McpClient | null>(null);
  const [serverModal, setServerModal] = useState(false);
  const [serverName, setServerName] = useState("");
  const [serverUrl, setServerUrl] = useState("");
  const [serverError, setServerError] = useState("");
  const [removeTarget, setRemoveTarget] = useState<McpServer | null>(null);
  const [callArgs, setCallArgs] = useState<Record<string, string>>({});
  const [callResults, setCallResults] = useState<
    Record<string, { ok: boolean; text: string }>
  >({});

  const data = status.data;
  const enabled = data?.settings.mcpEnabled ?? false;
  const isBusy = actionBusy !== "";
  const outboundInfo =
    servers.data?.outbound ?? (data ? data.mcp.outbound : null);

  function reloadAll() {
    status.reload();
    clients.reload();
    servers.reload();
    audit.reload();
  }

  async function enableMcp(e: FormEvent) {
    e.preventDefault();
    if (!optInChecked || actionBusy !== "") return;
    setActionBusy("mcp-enable");
    setSettingsError("");
    setActionError("");
    setActionNotice("");
    try {
      await api<{ settings: AssistantSettings }>("assistant/settings", {
        mcpEnabled: true,
      });
      setOptInOpen(false);
      setOptInChecked(false);
      setActionNotice(
        "MCP ist aktiviert. Es sind noch keine Clients, Tools oder Rechte freigegeben.",
      );
      reloadAll();
    } catch (reason) {
      setSettingsError(errorMessage(reason));
    } finally {
      setActionBusy("");
    }
  }

  async function disableMcp() {
    if (isBusy) return;
    setActionBusy("mcp-disable");
    setActionError("");
    setActionNotice("");
    try {
      await api<{ settings: AssistantSettings }>("assistant/settings", {
        mcpEnabled: false,
      });
      setNewClient(null);
      setActionNotice(
        "MCP global deaktiviert. Alle Client-Tokens und ausgehenden Verbindungen sind sofort gesperrt; die Konfiguration bleibt erhalten.",
      );
      reloadAll();
    } catch (reason) {
      setActionError(errorMessage(reason));
    } finally {
      setActionBusy("");
    }
  }

  async function copyText(text: string, key: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(key);
    } catch {
      setActionError(
        "Kopieren war in diesem Browser nicht möglich. Text bitte manuell markieren.",
      );
    }
  }

  async function submitClient(e: FormEvent) {
    e.preventDefault();
    if (isBusy) return;
    const name = clientName.trim();
    if (!name) {
      setClientError("Bitte einen Namen für den Client eingeben.");
      return;
    }
    setActionBusy("client-create");
    setClientError("");
    setActionError("");
    setActionNotice("");
    try {
      const response = await api<{ client: McpClient; token: string }>(
        "assistant/mcp/clients",
        { name },
      );
      setClientModal(false);
      setClientName("");
      setNewClient({ name: response.client.name, token: response.token });
      setActionNotice(
        "Client verbunden. Das Token wird nur einmal angezeigt; es sind noch keine Werkzeuge freigegeben.",
      );
      reloadAll();
    } catch (reason) {
      setClientError(errorMessage(reason));
    } finally {
      setActionBusy("");
    }
  }

  async function revokeClient() {
    if (!revokeClientTarget || isBusy) return;
    const target = revokeClientTarget;
    setActionBusy(`client-revoke-${target.id}`);
    setActionError("");
    setActionNotice("");
    try {
      await api(
        `assistant/mcp/clients/${encodeURIComponent(target.id)}/revoke`,
        {},
      );
      setRevokeClientTarget(null);
      setActionNotice(
        `Client „${target.name}“ widerrufen. Token und alle Rechte sind sofort ungültig.`,
      );
      reloadAll();
    } catch (reason) {
      setActionError(errorMessage(reason));
    } finally {
      setActionBusy("");
    }
  }

  async function toggleClientPermission(
    client: McpClient,
    tool: string,
    grant: boolean,
  ) {
    if (isBusy) return;
    setActionBusy(`client-perm-${client.id}-${tool}`);
    setActionError("");
    setActionNotice("");
    try {
      await api("assistant/permissions", {
        principal: `mcp:${client.id}`,
        tool,
        grant,
      });
      setActionNotice(
        grant
          ? tool === "paper_order.draft"
            ? "Vorschlagsrecht erteilt. Jeder Orderentwurf bleibt ein offener Vorschlag mit Einzelfreigabe in den Freigaben."
            : "Leserecht erteilt. Es gilt nur für diesen Client und dieses Werkzeug."
          : "Recht entzogen. Weitere Aufrufe werden sofort serverseitig abgewiesen.",
      );
      reloadAll();
    } catch (reason) {
      setActionError(errorMessage(reason));
    } finally {
      setActionBusy("");
    }
  }

  async function submitServer(e: FormEvent) {
    e.preventDefault();
    if (isBusy) return;
    const name = serverName.trim();
    const url = serverUrl.trim();
    if (!name || !url) {
      setServerError("Bitte Name und HTTPS-Adresse des Servers eingeben.");
      return;
    }
    setActionBusy("server-create");
    setServerError("");
    setActionError("");
    setActionNotice("");
    try {
      await api("assistant/mcp/servers", { name, url });
      setServerModal(false);
      setServerName("");
      setServerUrl("");
      setActionNotice(
        "MCP-Server hinzugefügt. Ein Secret wird ausschließlich serverseitig über die exakte Ziel-URL zugeordnet. Die Verbindung wird erst durch „Verbinden & Werkzeuge laden“ hergestellt; alle Werkzeuge starten ohne Freigabe.",
      );
      reloadAll();
    } catch (reason) {
      setServerError(errorMessage(reason));
    } finally {
      setActionBusy("");
    }
  }

  async function discoverServer(server: McpServer) {
    if (isBusy) return;
    setActionBusy(`discover-${server.id}`);
    setActionError("");
    setActionNotice("");
    try {
      const response = await api<{ server: McpServer }>(
        `assistant/mcp/servers/${encodeURIComponent(server.id)}/discover`,
        {},
      );
      setActionNotice(
        `Verbindung zu „${server.name}“ hergestellt (${response.server.protocolVersion ?? "Protokoll unbekannt"}). ${response.server.tools.length} Werkzeuge geladen; keine automatische Freigabe.`,
      );
      reloadAll();
    } catch (reason) {
      setActionError(
        `Verbindung zu „${server.name}“ fehlgeschlagen: ${errorMessage(reason)}`,
      );
      reloadAll();
    } finally {
      setActionBusy("");
    }
  }

  async function toggleServer(server: McpServer, nextEnabled: boolean) {
    if (isBusy) return;
    setActionBusy(`toggle-server-${server.id}`);
    setActionError("");
    setActionNotice("");
    try {
      await api(
        `assistant/mcp/servers/${encodeURIComponent(server.id)}/toggle`,
        { enabled: nextEnabled },
      );
      setActionNotice(
        nextEnabled
          ? `Server „${server.name}“ aktiviert. Freigaben gelten erst nach erneutem Laden der Werkzeuge und ausdrücklicher Erteilung.`
          : `Server „${server.name}“ deaktiviert. Ausgehende Aufrufe sind gesperrt.`,
      );
      reloadAll();
    } catch (reason) {
      setActionError(errorMessage(reason));
    } finally {
      setActionBusy("");
    }
  }

  async function removeServer() {
    if (!removeTarget || isBusy) return;
    const target = removeTarget;
    setActionBusy(`remove-server-${target.id}`);
    setActionError("");
    setActionNotice("");
    try {
      await api(
        `assistant/mcp/servers/${encodeURIComponent(target.id)}/remove`,
        {},
      );
      setRemoveTarget(null);
      setActionNotice(
        `Server „${target.name}“ und seine Werkzeugliste entfernt.`,
      );
      reloadAll();
    } catch (reason) {
      setActionError(errorMessage(reason));
    } finally {
      setActionBusy("");
    }
  }

  async function toggleServerTool(
    server: McpServer,
    tool: McpServerTool,
    grant: boolean,
  ) {
    if (isBusy) return;
    const key = `${server.id}:${tool.name}`;
    setActionBusy(`server-tool-${key}`);
    setActionError("");
    setActionNotice("");
    try {
      await api(
        `assistant/mcp/servers/${encodeURIComponent(server.id)}/permission`,
        { tool: tool.name, grant },
      );
      setActionNotice(
        grant
          ? `Lesezugriff auf „${tool.name}“ erteilt. Schreibzugriffe bleiben gesperrt.`
          : `Lesezugriff auf „${tool.name}“ entzogen. Aufrufe werden sofort abgewiesen.`,
      );
      if (!grant)
        setCallResults((previous) => {
          const next = { ...previous };
          delete next[key];
          return next;
        });
      reloadAll();
    } catch (reason) {
      setActionError(errorMessage(reason));
    } finally {
      setActionBusy("");
    }
  }

  async function callServerTool(server: McpServer, tool: McpServerTool) {
    if (isBusy) return;
    const key = `${server.id}:${tool.name}`;
    const raw = (callArgs[key] ?? "{}").trim() || "{}";
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw) as unknown;
    } catch {
      setCallResults((previous) => ({
        ...previous,
        [key]: { ok: false, text: "Argumente sind kein gültiges JSON." },
      }));
      return;
    }
    if (
      typeof parsed !== "object" ||
      parsed === null ||
      Array.isArray(parsed)
    ) {
      setCallResults((previous) => ({
        ...previous,
        [key]: { ok: false, text: "Argumente müssen ein JSON-Objekt sein." },
      }));
      return;
    }
    setActionBusy(`server-call-${key}`);
    setActionError("");
    setActionNotice("");
    try {
      const response = await api<{
        serverId: string;
        tool: string;
        result: unknown;
      }>(`assistant/mcp/servers/${encodeURIComponent(server.id)}/call`, {
        tool: tool.name,
        arguments: parsed,
      });
      setCallResults((previous) => ({
        ...previous,
        [key]: { ok: true, text: JSON.stringify(response.result, null, 2) },
      }));
      setActionNotice(
        `Lesewerkzeug „${tool.name}“ aufgerufen. Das Ergebnis ist eine ungeprüfte Antwort des externen Servers.`,
      );
      reloadAll();
    } catch (reason) {
      setCallResults((previous) => ({
        ...previous,
        [key]: { ok: false, text: errorMessage(reason) },
      }));
      reloadAll();
    } finally {
      setActionBusy("");
    }
  }

  const endpoint = data?.mcp.endpoint ?? "/api/assistant/mcp";
  const endpointUrl =
    typeof window === "undefined"
      ? endpoint
      : `${window.location.origin}${endpoint}`;
  const snippet = [
    `POST ${endpointUrl}`,
    "Authorization: Bearer <Client-Token>",
    "Accept: application/json, text/event-stream",
    "Content-Type: application/json",
    "",
    JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: data?.mcp.protocolVersion ?? "2025-06-18",
        capabilities: {},
        clientInfo: { name: "mein-client", version: "1.0" },
      },
    }),
  ].join("\n");

  return (
    <div className="assistant assistant-mcp">
      <PageHeader
        title="MCP"
        subtitle="MCP-Server für Clients und MCP-Client für externe Server. Opt-in, nur freigegebene Werkzeuge, keine Schreibausführung."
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
        <LoadingLine label="MCP-Status wird geladen …" />
      )}
      {status.error && (
        <ErrorPanel message={status.error} onRetry={status.reload} />
      )}

      {data && !enabled && (
        <div className="assistant-grid assistant-disabled-grid">
          <section className="assistant-card assistant-optin assistant-optin-compact">
            <div className="assistant-card-title">
              <span className="assistant-icon">
                <Server />
              </span>
              <div>
                <h2>MCP ist deaktiviert</h2>
                <p>
                  Opt-in erforderlich. Ohne Aktivierung ist der Endpunkt{" "}
                  {endpoint} für alle Tokens gesperrt; es werden keine
                  ausgehenden Verbindungen aufgebaut.
                </p>
              </div>
            </div>
            <ul className="assistant-list assistant-list-compact">
              <li>
                Eingehend: Clients erhalten nur mit eigenem Token und
                ausdrücklichem Werkzeugrecht Zugriff.
              </li>
              <li>
                Ausgehend: nur erlaubte HTTPS-Server mit serverseitigem Secret;
                Schreibwerkzeuge bleiben gesperrt.
              </li>
              <li>
                Papier-Orderentwürfe sind Vorschläge; Übergabe nur nach
                Einzelfreigabe. Keine Orderausführung.
              </li>
            </ul>
            <details className="assistant-details">
              <summary>Kontingent und Details</summary>
              <p>
                Tageskontingent: {data.mcp.dailyLimit} MCP-Werkzeugaufrufe. Bei
                Erschöpfung klarer Fehler statt kostenpflichtigem Wechsel.
              </p>
            </details>
            <div className="assistant-actions">
              <Button
                className="primary"
                disabled={isBusy}
                onClick={() => {
                  setOptInChecked(false);
                  setSettingsError("");
                  setOptInOpen(true);
                }}
              >
                <ShieldCheck />
                MCP ausdrücklich aktivieren
              </Button>
              <span className="assistant-hint">
                Aktivierung und Widerruf werden im Audit protokolliert.
              </span>
            </div>
          </section>
          <aside className="assistant-side">
            <details className="assistant-card assistant-details-card" open>
              <summary>Getrennte Richtungen und Zugangsdaten</summary>
              <p>
                Eingehende Clients und ausgehende Server werden getrennt
                konfiguriert, getrennt freigegeben und getrennt widerrufen.
                Rechteentzug wirkt sofort für neue Aufrufe.
              </p>
              <p>
                Externe Secrets bleiben auf dem Server und werden der exakten
                Ziel-URL zugeordnet. Im Browser werden weder Secret-Namen noch
                Secrets gewählt oder gespeichert.
              </p>
            </details>
          </aside>
        </div>
      )}

      {data && enabled && (
        <>
          {actionError && <Notice tone="danger">{actionError}</Notice>}
          {actionNotice && <Notice tone="ok">{actionNotice}</Notice>}
          <div className="assistant-row-between">
            <div
              className="assistant-seg assistant-tabs"
              role="group"
              aria-label="MCP-Richtung"
            >
              <Button
                aria-pressed={tab === "inbound"}
                onClick={() => setTab("inbound")}
              >
                <ArrowDownToLine />
                Server (eingehend)
              </Button>
              <Button
                aria-pressed={tab === "outbound"}
                onClick={() => setTab("outbound")}
              >
                <ArrowUpFromLine />
                Client (ausgehend)
              </Button>
            </div>
            <div className="assistant-actions">
              <Button onClick={reloadAll} disabled={isBusy}>
                <RefreshCw />
                Aktualisieren
              </Button>
              <Button disabled={isBusy} onClick={() => void disableMcp()}>
                MCP deaktivieren
              </Button>
            </div>
          </div>

          {tab === "inbound" && (
            <section
              className="assistant-stack"
              aria-label="Eingehender MCP-Server"
            >
              <section className="assistant-card">
                <div className="assistant-card-title">
                  <span className="assistant-icon">
                    <Server />
                  </span>
                  <div>
                    <h2>MCP-Server · {endpoint}</h2>
                    <p>
                      Streamable HTTP per POST, zustandslos. GET und DELETE sind
                      gesperrt.
                    </p>
                  </div>
                </div>
                <dl className="assistant-dl assistant-dl-inline">
                  <dt>Endpunkt</dt>
                  <dd>
                    <code>{endpointUrl}</code>
                  </dd>
                  <dt>Transport</dt>
                  <dd>
                    Streamable HTTP (POST) · Protokoll{" "}
                    {data.mcp.protocolVersion} · JSON oder SSE-Antworten
                  </dd>
                  <dt>Authentifizierung</dt>
                  <dd>
                    Bearer-Token je Client; optional mit Origin-Prüfung bei
                    Browser-Clients
                  </dd>
                  <dt>Kontingent</dt>
                  <dd>
                    {data.mcp.used}/{data.mcp.dailyLimit} MCP-Aufrufe heute
                    (UTC),
                    {` ${data.mcp.remaining} verbleibend`}
                  </dd>
                </dl>
                <details className="assistant-details assistant-snippet-details">
                  <summary>Verbindungsbeispiel und Header</summary>
                  <div className="assistant-pine-head">
                    <strong>Verbindungsbeispiel</strong>
                    <Button onClick={() => void copyText(snippet, "snippet")}>
                      {copied === "snippet" ? <Check /> : <Copy />}
                      {copied === "snippet" ? "Kopiert" : "Beispiel kopieren"}
                    </Button>
                  </div>
                  <pre className="assistant-code assistant-snippet">
                    {snippet}
                  </pre>
                </details>
                <Notice tone="info">
                  Nur freigegebene Werkzeuge werden gelistet und ausgeführt.
                  Content-Type und Accept müssen JSON und text/event-stream
                  zulassen.
                </Notice>
              </section>

              <section className="assistant-stack" aria-label="MCP-Clients">
                <div className="assistant-section-head">
                  <div>
                    <h2>Verbundene MCP-Clients</h2>
                    <small>
                      Jeder Client hat ein eigenes Token und eigene
                      Werkzeugrechte. Widerruf sperrt Token und Rechte sofort.
                    </small>
                  </div>
                  <Button
                    className="primary"
                    disabled={isBusy}
                    onClick={() => {
                      setClientName("");
                      setClientError("");
                      setClientModal(true);
                    }}
                  >
                    <Plus />
                    Client verbinden
                  </Button>
                </div>
                {clients.loading && !clients.data && (
                  <LoadingLine label="MCP-Clients werden geladen …" />
                )}
                {clients.error && (
                  <ErrorPanel
                    message={clients.error}
                    onRetry={clients.reload}
                  />
                )}
                {clients.data && !clients.data.items.length && (
                  <div className="assistant-empty">
                    <p>
                      Noch keine MCP-Clients verbunden. Beim Anlegen wird ein
                      Token genau einmal angezeigt.
                    </p>
                  </div>
                )}
                {clients.data?.items.map((client) => {
                  const grantedCount = data.tools.filter((tool) =>
                    client.permissions.includes(tool.name),
                  ).length;
                  return (
                    <article
                      key={client.id}
                      className={`assistant-card assistant-mcp-client${client.active ? "" : " assistant-muted"}`}
                    >
                      <header className="assistant-approval-head">
                        <div className="assistant-badges">
                          <Badge tone={client.active ? "ok" : "neutral"}>
                            {client.active ? "Aktiv" : "Widerrufen"}
                          </Badge>
                          <strong>{client.name}</strong>
                          <code>{client.tokenPrefix}…</code>
                        </div>
                        {client.active && (
                          <Button
                            disabled={isBusy}
                            onClick={() => setRevokeClientTarget(client)}
                          >
                            <Unplug />
                            Widerrufen
                          </Button>
                        )}
                      </header>
                      <small>
                        Erstellt {formatDateTime(client.createdAt, p)} · Zuletzt
                        verwendet{" "}
                        {client.lastUsedAt
                          ? formatDateTime(client.lastUsedAt, p)
                          : "noch nie"}
                        {client.revokedAt
                          ? ` · Widerrufen ${formatDateTime(client.revokedAt, p)}`
                          : ""}
                      </small>
                      {client.active ? (
                        <details className="assistant-details assistant-client-rights">
                          <summary>
                            Werkzeugrechte dieses Clients ({grantedCount} von{" "}
                            {data.tools.length} erteilt)
                          </summary>
                          <div className="assistant-permission-list">
                            <h3>Werkzeugrechte dieses Clients</h3>
                            {data.tools.map((tool) => {
                              const granted = client.permissions.includes(
                                tool.name,
                              );
                              const draft = tool.access === "draft";
                              return (
                                <div
                                  key={tool.name}
                                  className="assistant-permission-row assistant-permission-compact"
                                >
                                  <div>
                                    <div className="assistant-badges">
                                      <strong>{tool.title}</strong>
                                      <code>{tool.name}</code>
                                      <Badge tone={draft ? "warn" : "neutral"}>
                                        {toolAccessLabel(tool)}
                                      </Badge>
                                      <Badge tone={granted ? "ok" : "neutral"}>
                                        {granted ? "Erteilt" : "Nicht erteilt"}
                                      </Badge>
                                    </div>
                                    <p>{tool.description}</p>
                                  </div>
                                  <Button
                                    className={granted ? "" : "primary"}
                                    disabled={isBusy}
                                    onClick={() =>
                                      void toggleClientPermission(
                                        client,
                                        tool.name,
                                        !granted,
                                      )
                                    }
                                  >
                                    {granted ? <ShieldOff /> : <ShieldCheck />}
                                    {granted
                                      ? draft
                                        ? "Vorschlag entziehen"
                                        : "Leserecht entziehen"
                                      : draft
                                        ? "Vorschlag erlauben"
                                        : "Leserecht erteilen"}
                                  </Button>
                                </div>
                              );
                            })}
                            <small>
                              Ein Vorschlagsrecht erlaubt nur offene
                              Freigabevorschläge. Die Übergabe an die
                              Orderprüfung braucht eine Einzelfreigabe; eine
                              direkte Order- oder Simulationsausführung gibt es
                              nicht.
                            </small>
                          </div>
                        </details>
                      ) : (
                        <p>
                          Dieser Client ist widerrufen. Token und Rechte sind
                          ungültig; die Historie bleibt im Audit erhalten.
                        </p>
                      )}
                    </article>
                  );
                })}
              </section>

              <section className="assistant-card">
                <h2>Werkzeugkatalog (Allowlist)</h2>
                <p>
                  Diese Werkzeuge kann ein MCP-Client nach ausdrücklicher
                  Freigabe nutzen. Nicht freigegebene Werkzeuge werden weder
                  gelistet noch ausgeführt.
                </p>
                <div className="assistant-catalog">
                  {data.tools.map((tool) => (
                    <div key={tool.name} className="assistant-catalog-row">
                      <div>
                        <div className="assistant-badges">
                          <strong>{tool.title}</strong>
                          <code>{tool.name}</code>
                          <Badge
                            tone={tool.access === "draft" ? "warn" : "neutral"}
                          >
                            {toolAccessLabel(tool)}
                          </Badge>
                        </div>
                        <p>{tool.description}</p>
                      </div>
                    </div>
                  ))}
                </div>
              </section>
            </section>
          )}

          {tab === "outbound" && (
            <section
              className="assistant-stack"
              aria-label="Ausgehender MCP-Client"
            >
              {servers.loading && !servers.data && (
                <LoadingLine label="MCP-Server werden geladen …" />
              )}
              {servers.error && (
                <ErrorPanel message={servers.error} onRetry={servers.reload} />
              )}
              {outboundInfo && !outboundInfo.configured && (
                <Notice tone="warn">
                  Ausgehende MCP-Server sind auf dem Server nicht freigegeben.
                  Ohne Host-Allowlist sind keine Verbindungen zugelassen.
                </Notice>
              )}
              {outboundInfo?.configured && (
                <Notice tone="info">
                  Erlaubte Hosts: {outboundInfo.allowedHosts.join(", ")}. Nur
                  HTTPS-Ziele ohne Port, Query, Fragment oder Zugangsdaten.
                  Secrets bleiben serverseitig der exakten Ziel-URL zugeordnet.
                  Zugeordnete Ziele:{" "}
                  {outboundInfo.targets.length
                    ? outboundInfo.targets
                        .map(
                          (target) =>
                            `${target.url} (${target.secretConfigured ? "Secret hinterlegt" : "Secret fehlt"})`,
                        )
                        .join(" · ")
                    : "keine"}
                  .
                </Notice>
              )}

              <div className="assistant-section-head">
                <div>
                  <h2>Ausgehende MCP-Server</h2>
                  <small>
                    Werkzeuge und Beschreibungen stammen ungeprüft vom externen
                    Server. Werkzeuge sind gesperrt, bis sie einzeln freigegeben
                    werden; Schreibwerkzeuge bleiben dauerhaft gesperrt.
                  </small>
                </div>
                <Button
                  className="primary"
                  disabled={
                    isBusy ||
                    !outboundInfo?.configured ||
                    (servers.data?.items.length ?? 0) >= MAX_SERVERS
                  }
                  onClick={() => {
                    setServerName("");
                    setServerUrl("");
                    setServerError("");
                    setServerModal(true);
                  }}
                >
                  <Plus />
                  Server hinzufügen
                </Button>
              </div>

              {servers.data && !servers.data.items.length && (
                <div className="assistant-empty">
                  <p>
                    Noch keine ausgehenden MCP-Server. Zuerst die Host-Allowlist
                    auf dem Server konfigurieren.
                  </p>
                </div>
              )}

              {servers.data?.items.map((server) => {
                const secretMissing =
                  server.targetAllowed &&
                  server.secretEnv !== null &&
                  !server.secretConfigured;
                const targetBlocked = !server.targetAllowed || secretMissing;
                return (
                  <article
                    key={server.id}
                    className="assistant-card assistant-mcp-server"
                  >
                    <header className="assistant-approval-head">
                      <div className="assistant-badges">
                        <Badge tone={server.enabled ? "ok" : "neutral"}>
                          {server.enabled ? "Aktiv" : "Deaktiviert"}
                        </Badge>
                        <strong>{server.name}</strong>
                        <code>{server.url}</code>
                      </div>
                      <div className="assistant-actions">
                        <Button
                          className="primary"
                          disabled={
                            isBusy ||
                            targetBlocked ||
                            !server.enabled ||
                            !outboundInfo?.configured
                          }
                          onClick={() => void discoverServer(server)}
                        >
                          <Link2 />
                          {actionBusy === `discover-${server.id}`
                            ? "Verbinde …"
                            : "Verbinden & Werkzeuge laden"}
                        </Button>
                        <Button
                          disabled={isBusy}
                          onClick={() =>
                            void toggleServer(server, !server.enabled)
                          }
                        >
                          {server.enabled ? "Deaktivieren" : "Aktivieren"}
                        </Button>
                        <Button
                          className="danger"
                          disabled={isBusy}
                          onClick={() => setRemoveTarget(server)}
                        >
                          <Trash2 />
                          Entfernen
                        </Button>
                      </div>
                    </header>

                    <dl className="assistant-dl assistant-dl-inline">
                      <dt>Authentifizierung</dt>
                      <dd>
                        {!server.targetAllowed ? (
                          <Badge tone="danger">
                            Ziel-URL aktuell nicht erlaubt · Verbindung gesperrt
                          </Badge>
                        ) : server.secretEnv ? (
                          <>
                            Serverseitig zugeordnet:{" "}
                            <code>{server.secretEnv}</code> ·{" "}
                            <Badge
                              tone={server.secretConfigured ? "ok" : "danger"}
                            >
                              {server.secretConfigured
                                ? "Secret hinterlegt"
                                : "Secret fehlt"}
                            </Badge>
                          </>
                        ) : (
                          "Kein Secret zugeordnet"
                        )}
                      </dd>
                      <dt>Protokoll</dt>
                      <dd>
                        {server.protocolVersion ?? "noch nicht ausgehandelt"}
                        {server.serverName ? ` · ${server.serverName}` : ""}
                      </dd>
                      <dt>Verbindung</dt>
                      <dd>
                        Zuletzt verbunden{" "}
                        {server.lastConnectedAt
                          ? formatDateTime(server.lastConnectedAt, p)
                          : "noch nie"}
                      </dd>
                      {server.lastError && (
                        <>
                          <dt>Letzter Fehler</dt>
                          <dd>
                            <span role="alert">{server.lastError}</span>
                          </dd>
                        </>
                      )}
                    </dl>

                    {server.tools.length ? (
                      <div className="assistant-permission-list">
                        <h3>Entdeckte Werkzeuge ({server.tools.length})</h3>
                        {server.tools.map((tool) => {
                          const key = `${server.id}:${tool.name}`;
                          const callResult = callResults[key];
                          const callable = tool.readOnly && tool.granted;
                          return (
                            <div
                              key={tool.name}
                              className="assistant-remote-tool"
                            >
                              <ToolRow
                                tool={tool}
                                granted={tool.granted}
                                disabled={isBusy}
                                actionLabel={[
                                  "Lesezugriff entziehen",
                                  "Lesezugriff erteilen",
                                ]}
                                onToggle={() =>
                                  void toggleServerTool(
                                    server,
                                    tool,
                                    !tool.granted,
                                  )
                                }
                              />
                              {tool.readOnly && (
                                <details className="assistant-details">
                                  <summary>Eingabeschema anzeigen</summary>
                                  <pre className="assistant-code">
                                    {JSON.stringify(tool.inputSchema, null, 2)}
                                  </pre>
                                </details>
                              )}
                              {callable && (
                                <div className="assistant-call">
                                  <Field
                                    label={`Argumente als JSON für ${tool.name}`}
                                  >
                                    <textarea
                                      rows={2}
                                      value={callArgs[key] ?? "{}"}
                                      disabled={isBusy}
                                      onChange={(event) =>
                                        setCallArgs((previous) => ({
                                          ...previous,
                                          [key]: event.target.value,
                                        }))
                                      }
                                    />
                                  </Field>
                                  <div className="assistant-actions">
                                    <Button
                                      disabled={isBusy || targetBlocked}
                                      onClick={() =>
                                        void callServerTool(server, tool)
                                      }
                                    >
                                      <Play />
                                      {actionBusy === `server-call-${key}`
                                        ? "Wird aufgerufen …"
                                        : "Lesewerkzeug aufrufen"}
                                    </Button>
                                    <span className="assistant-hint">
                                      Zählt auf das MCP-Tageskontingent.
                                      Argumente werden nicht ins Audit
                                      geschrieben.
                                    </span>
                                  </div>
                                  {callResult && (
                                    <pre
                                      className={`assistant-code assistant-call-result${callResult.ok ? "" : " assistant-code-error"}`}
                                    >
                                      {callResult.text}
                                    </pre>
                                  )}
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    ) : (
                      <p>
                        {server.lastConnectedAt
                          ? "Der Server meldet keine Werkzeuge."
                          : "Noch keine Werkzeuge geladen. Verbindung ausdrücklich herstellen."}
                      </p>
                    )}
                  </article>
                );
              })}
            </section>
          )}

          <section
            className="assistant-card assistant-mcp-audit"
            aria-label="Auditprotokoll"
          >
            <div className="assistant-section-head">
              <div>
                <h2>Auditprotokoll</h2>
                <small>
                  Append-only, neueste 100 Ereignisse zu MCP-Clients,
                  Serverrechten und Aufrufen. Keine Tokens, Secrets, Prompts
                  oder Argumente.
                </small>
              </div>
              <Button onClick={audit.reload} disabled={audit.loading}>
                <RefreshCw />
                Aktualisieren
              </Button>
            </div>
            {audit.loading && !audit.data && (
              <LoadingLine label="Auditprotokoll wird geladen …" />
            )}
            {audit.error && (
              <ErrorPanel message={audit.error} onRetry={audit.reload} />
            )}
            {audit.data && !audit.data.items.length && (
              <div className="assistant-empty">
                <p>Noch keine Auditereignisse vorhanden.</p>
              </div>
            )}
            {audit.data && audit.data.items.length > 0 && (
              <div className="assistant-table-wrap">
                <table className="assistant-table">
                  <thead>
                    <tr>
                      <th>Zeit</th>
                      <th>Aktion</th>
                      <th>Entscheidung</th>
                      <th>Akteur</th>
                      <th>Werkzeug / Vorschlag</th>
                      <th>Details</th>
                    </tr>
                  </thead>
                  <tbody>
                    {audit.data.items.map((event) => (
                      <tr key={event.id}>
                        <td>{formatDateTime(event.createdAt, p)}</td>
                        <td>{auditActionLabel(event.action)}</td>
                        <td>
                          <Badge
                            tone={
                              [
                                "denied",
                                "error",
                                "rejected",
                                "tool_error",
                              ].includes(event.decision)
                                ? "danger"
                                : [
                                      "success",
                                      "approved",
                                      "granted",
                                      "consumed",
                                    ].includes(event.decision)
                                  ? "ok"
                                  : event.decision === "pending"
                                    ? "warn"
                                    : "neutral"
                            }
                          >
                            {event.decision}
                          </Badge>
                        </td>
                        <td>
                          {event.actor === "ai"
                            ? "KI-Copilot"
                            : event.actor.startsWith("mcp:")
                              ? "MCP-Client"
                              : "Eigentümer"}
                        </td>
                        <td>
                          {event.tool ? toolTitle(data.tools, event.tool) : "—"}
                          {event.approvalId && (
                            <small>
                              {" "}
                              · Vorschlag {shortHash(event.approvalId)}
                            </small>
                          )}
                        </td>
                        <td>
                          <code>{JSON.stringify(event.detail)}</code>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </>
      )}

      {optInOpen && (
        <Modal
          title="MCP ausdrücklich aktivieren"
          close={() => {
            if (!isBusy) setOptInOpen(false);
          }}
        >
          <form className="assistant-form" onSubmit={enableMcp}>
            <p>
              Mit der Aktivierung erlaubst du MCP-Zugriffe auf dieses Profil.
              Standardmäßig sind danach weder Clients noch Werkzeuge
              freigegeben.
            </p>
            <ul className="assistant-list">
              <li>
                Eingehend: Du legst Clients selbst an. Jedes Token wird nur
                einmal angezeigt und gehasht gespeichert. Werkzeuge werden
                einzeln freigegeben.
              </li>
              <li>
                Ausgehend: Verbindungen sind nur zu Hosts aus der
                Server-Allowlist erlaubt. Secrets werden ausschließlich
                serverseitig der exakten Ziel-URL inklusive Pfad zugeordnet, nie
                im Browser gewählt. Externe Werkzeuge werden erst nach
                ausdrücklicher Freigabe lesend aufgerufen; Schreibwerkzeuge
                bleiben gesperrt.
              </li>
              <li>
                Keine Orderausführung, kein Live-Trading. Papier-Orderentwürfe
                brauchen immer eine Einzelfreigabe in den Freigaben.
              </li>
              <li>
                Du kannst MCP jederzeit global deaktivieren. Das sperrt alle
                Tokens und Verbindungen sofort.
              </li>
            </ul>
            <label className="assistant-check">
              <input
                type="checkbox"
                checked={optInChecked}
                disabled={isBusy}
                onChange={(event) => setOptInChecked(event.target.checked)}
              />
              <span>
                Ich habe verstanden und aktiviere MCP für dieses Profil.
              </span>
            </label>
            {settingsError && <Notice tone="danger">{settingsError}</Notice>}
            <div className="assistant-actions">
              <Button disabled={isBusy} onClick={() => setOptInOpen(false)}>
                Abbrechen
              </Button>
              <Button
                type="submit"
                className="primary"
                disabled={!optInChecked || isBusy}
              >
                <ShieldCheck />
                {actionBusy === "mcp-enable"
                  ? "Wird aktiviert …"
                  : "MCP aktivieren"}
              </Button>
            </div>
          </form>
        </Modal>
      )}

      {clientModal && (
        <Modal
          title="MCP-Client verbinden"
          close={() => {
            if (!isBusy) setClientModal(false);
          }}
        >
          <form className="assistant-form" onSubmit={submitClient}>
            <p>
              Das Token wird nach dem Anlegen genau einmal angezeigt und
              anschließend ausschließlich als Hash gespeichert. Es können keine
              Tokens wiederhergestellt werden.
            </p>
            <Field label="Name des Clients">
              <input
                value={clientName}
                maxLength={60}
                disabled={isBusy}
                autoComplete="off"
                onChange={(event) => setClientName(event.target.value)}
                placeholder="z. B. Desktop-Agent"
              />
            </Field>
            {clientError && <Notice tone="danger">{clientError}</Notice>}
            <div className="assistant-actions">
              <Button disabled={isBusy} onClick={() => setClientModal(false)}>
                Abbrechen
              </Button>
              <Button type="submit" className="primary" disabled={isBusy}>
                <KeyRound />
                {actionBusy === "client-create"
                  ? "Wird angelegt …"
                  : "Client anlegen & Token zeigen"}
              </Button>
            </div>
          </form>
        </Modal>
      )}

      {newClient && (
        <Modal
          title="Client-Token einmalig"
          close={() => {
            setNewClient(null);
            setCopied("");
          }}
        >
          <div className="assistant-form">
            <Notice tone="warn">
              Dieses Token für „{newClient.name}“ wird nur jetzt angezeigt. Es
              wird nicht erneut auslesbar gespeichert und ist nicht im Audit
              enthalten. Jetzt sicher speichern.
            </Notice>
            <pre className="assistant-code assistant-token">
              <code>{newClient.token}</code>
            </pre>
            <small>
              Falls die Kopierschaltfläche blockiert ist, das Token markieren
              und manuell kopieren. Nach dem Schließen ist es nicht mehr
              abrufbar.
            </small>
            <dl className="assistant-dl">
              <dt>Endpunkt</dt>
              <dd>
                <code>{endpointUrl}</code>
              </dd>
              <dt>Header</dt>
              <dd>
                <code>Authorization: Bearer &lt;Token&gt;</code>
                <br />
                <code>Accept: application/json, text/event-stream</code>
                <br />
                <code>Content-Type: application/json</code>
              </dd>
              <dt>Rechte</dt>
              <dd>
                Noch keine Werkzeuge freigegeben. Rechte nach dem Schließen
                einzeln in der Clientliste erteilen.
              </dd>
            </dl>
            <div className="assistant-actions">
              <Button onClick={() => void copyText(newClient.token, "token")}>
                {copied === "token" ? <Check /> : <Copy />}
                {copied === "token" ? "Token kopiert" : "Token kopieren"}
              </Button>
              <Button
                className="primary"
                onClick={() => {
                  setNewClient(null);
                  setCopied("");
                }}
              >
                Token gespeichert, schließen
              </Button>
            </div>
          </div>
        </Modal>
      )}

      {revokeClientTarget && (
        <Modal
          title="MCP-Client widerrufen"
          close={() => {
            if (!isBusy) setRevokeClientTarget(null);
          }}
        >
          <div className="assistant-form">
            <Notice tone="warn">
              Der Client „{revokeClientTarget.name}“ (
              <code>{revokeClientTarget.tokenPrefix}…</code>) wird sofort
              ungültig. Sein Token und alle Werkzeugrechte werden gesperrt. Das
              kann nicht rückgängig gemacht werden.
            </Notice>
            <div className="assistant-actions">
              <Button
                disabled={isBusy}
                onClick={() => setRevokeClientTarget(null)}
              >
                Abbrechen
              </Button>
              <Button
                className="danger"
                disabled={isBusy}
                onClick={() => void revokeClient()}
              >
                <Unplug />
                {isBusy ? "Wird widerrufen …" : "Endgültig widerrufen"}
              </Button>
            </div>
          </div>
        </Modal>
      )}

      {serverModal && (
        <Modal
          title="Ausgehenden MCP-Server hinzufügen"
          close={() => {
            if (!isBusy) setServerModal(false);
          }}
        >
          <form className="assistant-form" onSubmit={submitServer}>
            <p>
              Nur HTTPS-Adressen erlaubter Hosts ohne Port, Query, Fragment oder
              Zugangsdaten. Secrets werden ausschließlich serverseitig der
              exakten URL zugeordnet und nie im Browser gewählt oder
              gespeichert.
            </p>
            {outboundInfo?.allowedHosts.length ? (
              <small>
                Erlaubte Hosts: {outboundInfo.allowedHosts.join(", ")}
              </small>
            ) : null}
            {outboundInfo?.targets.length ? (
              <div className="assistant-consent-block">
                <strong>Serverseitig zugeordnete Ziele</strong>
                <ul className="assistant-list">
                  {outboundInfo.targets.map((target) => (
                    <li key={target.url}>
                      <code>{target.url}</code> ·{" "}
                      <Badge tone={target.secretConfigured ? "ok" : "danger"}>
                        {target.secretConfigured
                          ? "Secret hinterlegt"
                          : "Secret fehlt"}
                      </Badge>
                    </li>
                  ))}
                </ul>
                <small>
                  Andere URLs werden ohne Secret aufgerufen. Eine Zuordnung für
                  einen anderen Host oder Pfad wird nicht auf dieses Ziel
                  übertragen.
                </small>
              </div>
            ) : (
              <small>
                Keine Ziel-URL mit Secret zugeordnet. Server werden ohne
                Authentifizierung aufgerufen, sofern die URL nicht anderweitig
                geschützt ist.
              </small>
            )}
            <Field label="Name">
              <input
                value={serverName}
                maxLength={60}
                disabled={isBusy}
                autoComplete="off"
                onChange={(event) => setServerName(event.target.value)}
                placeholder="z. B. interner MCP-Server"
              />
            </Field>
            <Field label="HTTPS-Adresse">
              <input
                value={serverUrl}
                maxLength={500}
                disabled={isBusy}
                autoComplete="off"
                onChange={(event) => setServerUrl(event.target.value)}
                placeholder="https://mcp.example.com/mcp"
              />
            </Field>
            {serverError && <Notice tone="danger">{serverError}</Notice>}
            <div className="assistant-actions">
              <Button disabled={isBusy} onClick={() => setServerModal(false)}>
                Abbrechen
              </Button>
              <Button type="submit" className="primary" disabled={isBusy}>
                <Plus />
                {actionBusy === "server-create"
                  ? "Wird gespeichert …"
                  : "Server speichern"}
              </Button>
            </div>
          </form>
        </Modal>
      )}

      {removeTarget && (
        <Modal
          title="MCP-Server entfernen"
          close={() => {
            if (!isBusy) setRemoveTarget(null);
          }}
        >
          <div className="assistant-form">
            <Notice tone="warn">
              Server „{removeTarget.name}“ ({removeTarget.url}) und seine
              Werkzeugliste werden entfernt. Freigaben für externe Werkzeuge
              gehen verloren; Auditereignisse bleiben erhalten.
            </Notice>
            <div className="assistant-actions">
              <Button disabled={isBusy} onClick={() => setRemoveTarget(null)}>
                Abbrechen
              </Button>
              <Button
                className="danger"
                disabled={isBusy}
                onClick={() => void removeServer()}
              >
                <Trash2 />
                {isBusy ? "Wird entfernt …" : "Server entfernen"}
              </Button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}
