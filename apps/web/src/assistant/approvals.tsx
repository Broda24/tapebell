import { useMemo, useState, type FormEvent } from "react";
import {
  ArrowRight,
  Edit3,
  History,
  RefreshCw,
  Shield,
  ShieldOff,
  ThumbsDown,
  ThumbsUp,
} from "lucide-react";
import { Button, Field, Modal } from "@tapebell/ui";
import { api, type FeatureProps } from "../feature";
import {
  ASSISTANT_HANDOFF_KEY,
  Badge,
  ErrorPanel,
  LoadingLine,
  Notice,
  PageHeader,
  StatusBadges,
  approvalStatusLabels,
  approvalTone,
  auditActionLabel,
  describeOrder,
  errorMessage,
  formatDateTime,
  orderToForm,
  parseOrderForm,
  shortHash,
  toolTitle,
  useResource,
  type Approval,
  type ApprovalsResponse,
  type AssistantStatus,
  type AuditResponse,
  type OrderFormValue,
  type PermissionsResponse,
} from "./shared";

interface HandoffPayload {
  approvalId: string;
  revision: number;
  parametersHash: string;
  tool: string;
  mode: "paper";
  execution: "draft_only";
  parameters: Record<string, unknown>;
  handedOffAt: number;
}

interface ConsumeResponse {
  handoff: { key: string; payload: HandoffPayload };
  item: Approval;
}

function OrderFields({
  form,
  onChange,
  disabled,
}: {
  form: OrderFormValue;
  onChange: (next: OrderFormValue) => void;
  disabled: boolean;
}) {
  const set = (patch: Partial<OrderFormValue>) =>
    onChange({ ...form, ...patch });
  return (
    <>
      <div className="assistant-form-grid">
        <Field label="Symbol">
          <input
            value={form.symbol}
            maxLength={31}
            disabled={disabled}
            onChange={(event) =>
              set({ symbol: event.target.value.toUpperCase() })
            }
          />
        </Field>
        <Field label="Richtung">
          <select
            value={form.side}
            disabled={disabled}
            onChange={(event) =>
              set({ side: event.target.value === "sell" ? "sell" : "buy" })
            }
          >
            <option value="buy">Kauf</option>
            <option value="sell">Verkauf</option>
          </select>
        </Field>
        <Field label="Orderart">
          <select
            value={form.orderType}
            disabled={disabled}
            onChange={(event) =>
              set({
                orderType:
                  event.target.value === "limit" ||
                  event.target.value === "stop"
                    ? event.target.value
                    : "market",
              })
            }
          >
            <option value="market">Market</option>
            <option value="limit">Limit</option>
            <option value="stop">Stop</option>
          </select>
        </Field>
        <Field label="Menge">
          <input
            value={form.quantity}
            inputMode="decimal"
            disabled={disabled}
            onChange={(event) => set({ quantity: event.target.value })}
            placeholder="z. B. 1.5"
          />
        </Field>
        {form.orderType === "limit" && (
          <Field label="Limitpreis">
            <input
              value={form.limitPrice}
              inputMode="decimal"
              disabled={disabled}
              onChange={(event) => set({ limitPrice: event.target.value })}
              placeholder="z. B. 123.45"
            />
          </Field>
        )}
        {form.orderType === "stop" && (
          <Field label="Stoppkurs">
            <input
              value={form.stopPrice}
              inputMode="decimal"
              disabled={disabled}
              onChange={(event) => set({ stopPrice: event.target.value })}
              placeholder="z. B. 118.50"
            />
          </Field>
        )}
      </div>
      <Field label="Begründung (optional)">
        <textarea
          value={form.rationale}
          rows={3}
          maxLength={500}
          disabled={disabled}
          onChange={(event) => set({ rationale: event.target.value })}
          placeholder="Kurze Begründung ohne Kontodaten oder Geheimnisse"
        />
      </Field>
      <small>
        Dezimalwerte mit Komma oder Punkt, höchstens 6 Nachkommastellen. Es
        entsteht ausschließlich ein Papier-Entwurf; keine Order und keine
        Simulation werden hier ausgelöst.
      </small>
    </>
  );
}

export default function ApprovalsPage({
  p,
  go,
}: Pick<FeatureProps, "p" | "go">) {
  const status = useResource<AssistantStatus>("assistant/status");
  const approvals = useResource<ApprovalsResponse>("assistant/approvals");
  const permissions = useResource<PermissionsResponse>("assistant/permissions");
  const audit = useResource<AuditResponse>("assistant/audit?limit=100");
  const [tab, setTab] = useState<"proposals" | "rights" | "audit">("proposals");
  const [filter, setFilter] = useState<"active" | "all">("active");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [actionBusy, setActionBusy] = useState("");
  const [actionError, setActionError] = useState("");
  const [actionNotice, setActionNotice] = useState("");
  const [editTarget, setEditTarget] = useState<Approval | null>(null);
  const [editForm, setEditForm] = useState<OrderFormValue | null>(null);
  const [editError, setEditError] = useState("");
  const [decisionTarget, setDecisionTarget] = useState<{
    approval: Approval;
    decision: "approve" | "reject";
  } | null>(null);
  const [decisionChecked, setDecisionChecked] = useState(false);
  const [decisionReason, setDecisionReason] = useState("");
  const [decisionError, setDecisionError] = useState("");
  const isBusy = actionBusy !== "";

  function reloadAll() {
    status.reload();
    approvals.reload();
    permissions.reload();
    audit.reload();
  }

  const sorted = useMemo(() => {
    const items = approvals.data ? [...approvals.data.items] : [];
    const weight = (approval: Approval) =>
      approval.status === "pending"
        ? 0
        : approval.status === "approved"
          ? 1
          : 2;
    return items.sort((a, b) => {
      const diff = weight(a) - weight(b);
      return diff !== 0 ? diff : b.createdAt - a.createdAt;
    });
  }, [approvals.data]);
  const activeApprovals = sorted.filter(
    (approval) =>
      approval.status === "pending" || approval.status === "approved",
  );
  const visible = filter === "active" ? activeApprovals : sorted;
  const selectedApproval =
    visible.find((approval) => approval.id === selectedId) ??
    visible[0] ??
    null;
  const pendingCount = sorted.filter((a) => a.status === "pending").length;
  const tools = status.data?.tools ?? [];

  function openEdit(approval: Approval) {
    setEditTarget(approval);
    setEditForm(orderToForm(approval.parameters));
    setEditError("");
  }

  function openDecision(approval: Approval, decision: "approve" | "reject") {
    setDecisionTarget({ approval, decision });
    setDecisionChecked(false);
    setDecisionReason("");
    setDecisionError("");
  }

  async function submitDecision(e: FormEvent) {
    e.preventDefault();
    if (!decisionTarget || isBusy) return;
    if (decisionTarget.decision === "approve" && !decisionChecked) return;
    const key = `decision-${decisionTarget.approval.id}`;
    setActionBusy(key);
    setDecisionError("");
    setActionError("");
    setActionNotice("");
    try {
      const body: Record<string, unknown> = {
        decision: decisionTarget.decision,
        revision: decisionTarget.approval.revision,
      };
      if (decisionTarget.decision === "reject" && decisionReason.trim())
        body.reason = decisionReason.trim();
      await api(
        `assistant/approvals/${encodeURIComponent(decisionTarget.approval.id)}/decision`,
        body,
      );
      setActionNotice(
        decisionTarget.decision === "approve"
          ? "Vorschlag einzeln freigegeben. Die Übergabe an die Orderprüfung bleibt ein separater Schritt."
          : "Vorschlag abgelehnt. Die Ablehnung wurde protokolliert.",
      );
      setDecisionTarget(null);
      reloadAll();
    } catch (reason) {
      setDecisionError(errorMessage(reason));
    } finally {
      setActionBusy("");
    }
  }

  async function submitEdit(e: FormEvent) {
    e.preventDefault();
    if (!editTarget || !editForm || isBusy) return;
    const parsed = parseOrderForm(editForm);
    if (!parsed.ok) {
      setEditError(parsed.error);
      return;
    }
    setActionBusy(`edit-${editTarget.id}`);
    setEditError("");
    setActionError("");
    setActionNotice("");
    try {
      await api(
        `assistant/approvals/${encodeURIComponent(editTarget.id)}/edit`,
        {
          parameters: parsed.value,
          expectedRevision: editTarget.revision,
        },
      );
      setActionNotice(
        "Vorschlag geändert. Eine frühere Freigabe ist ungültig; die neue Revision muss einzeln bestätigt werden.",
      );
      setEditTarget(null);
      setEditForm(null);
      reloadAll();
    } catch (reason) {
      setEditError(errorMessage(reason));
    } finally {
      setActionBusy("");
    }
  }

  async function handoff(approval: Approval) {
    if (isBusy) return;
    setActionError("");
    setActionNotice("");
    try {
      sessionStorage.setItem("tapebell.assistant.probe", "1");
      sessionStorage.removeItem("tapebell.assistant.probe");
    } catch {
      setActionError(
        "Der lokale Sitzungsspeicher ist nicht verfügbar. Eine Übergabe an die Orderprüfung ist nicht möglich; die Freigabe wurde nicht verbraucht.",
      );
      return;
    }
    setActionBusy(`handoff-${approval.id}`);
    try {
      const response = await api<ConsumeResponse>(
        `assistant/approvals/${encodeURIComponent(approval.id)}/consume`,
        {
          revision: approval.revision,
          parametersHash: approval.parametersHash,
        },
      );
      if (response.handoff.key !== ASSISTANT_HANDOFF_KEY) {
        setActionError(
          "Unerwarteter Übergabeschlüssel. Die Freigabe wurde verbraucht; bitte Vorschlag neu erzeugen.",
        );
        reloadAll();
        return;
      }
      try {
        sessionStorage.setItem(
          response.handoff.key,
          JSON.stringify(response.handoff.payload),
        );
      } catch {
        setActionError(
          "Die Freigabe wurde verbraucht, aber der Übergabespeicher war nicht beschreibbar. Es wurde nichts ausgeführt; bitte Vorschlag neu erzeugen.",
        );
        reloadAll();
        return;
      }
      const targetSymbol =
        typeof response.handoff.payload.parameters.symbol === "string"
          ? response.handoff.payload.parameters.symbol
          : undefined;
      setActionNotice(
        "Freigabe einmalig verbraucht und Entwurf für die Orderprüfung bereitgestellt. Dort wird erneut geprüft und die Paper-Simulation getrennt ausgelöst.",
      );
      reloadAll();
      go("D11", targetSymbol);
    } catch (reason) {
      setActionError(errorMessage(reason));
      reloadAll();
    } finally {
      setActionBusy("");
    }
  }

  async function togglePermission(tool: string, grant: boolean) {
    if (isBusy) return;
    setActionBusy(`permission-${tool}`);
    setActionError("");
    setActionNotice("");
    try {
      await api("assistant/permissions", {
        principal: "ai",
        tool,
        grant,
      });
      setActionNotice(
        grant
          ? "Recht erteilt. Die KI darf dieses Werkzeug nur im freigegebenen Rahmen nutzen; Entwürfe brauchen weiterhin eine Einzelfreigabe."
          : "Recht entzogen. Die Änderung wirkt sofort serverseitig.",
      );
      reloadAll();
    } catch (reason) {
      setActionError(errorMessage(reason));
    } finally {
      setActionBusy("");
    }
  }

  const aiTools = tools.filter((tool) => tool.aiUsable);

  function renderApproval(approval: Approval) {
    const order = describeOrder(approval.parameters);
    const handoffBusy = actionBusy === `handoff-${approval.id}`;
    return (
      <article
        key={approval.id}
        className={`assistant-card assistant-approval assistant-approval-${approval.status}`}
      >
        <header className="assistant-approval-head">
          <div className="assistant-badges">
            <Badge tone={approvalTone(approval.status)}>
              {approvalStatusLabels[approval.status]}
            </Badge>
            <Badge tone="neutral">{toolTitle(tools, approval.tool)}</Badge>
            <Badge tone="info">Nur Paper · Entwurf</Badge>
          </div>
          <small>
            Quelle: {approval.sourceName} · Revision {approval.revision}
          </small>
        </header>

        <dl className="assistant-dl assistant-dl-inline">
          <dt>Orderentwurf</dt>
          <dd>
            {order.symbol} · {order.side} · {order.orderType} · {order.price} ·
            Menge {order.quantity} · {order.timeInForce}
          </dd>
          <dt>Begründung</dt>
          <dd>{order.rationale}</dd>
          <dt>Parameter-Hash</dt>
          <dd>
            <code>{shortHash(approval.parametersHash)}</code>
          </dd>
          <dt>Zeiten</dt>
          <dd>
            Erstellt {formatDateTime(approval.createdAt, p)}
            {approval.decidedAt
              ? ` · Entschieden ${formatDateTime(approval.decidedAt, p)}`
              : ""}
            {approval.usedAt
              ? ` · Übergeben ${formatDateTime(approval.usedAt, p)}`
              : ""}
            {approval.status === "pending" || approval.status === "approved"
              ? ` · Gültig bis ${formatDateTime(approval.expiresAt, p)}`
              : ""}
          </dd>
        </dl>

        {approval.decisionReason && (
          <p className="assistant-reason">
            Begründung der Entscheidung: {approval.decisionReason}
          </p>
        )}

        {approval.status === "pending" && (
          <div className="assistant-actions assistant-approval-actions">
            <Button disabled={isBusy} onClick={() => openEdit(approval)}>
              <Edit3 />
              Bearbeiten
            </Button>
            <Button
              disabled={isBusy}
              onClick={() => openDecision(approval, "reject")}
            >
              <ThumbsDown />
              Ablehnen
            </Button>
            <Button
              className="primary"
              disabled={isBusy}
              onClick={() => openDecision(approval, "approve")}
            >
              <ThumbsUp />
              Einzeln bestätigen
            </Button>
          </div>
        )}
        {approval.status === "approved" && (
          <>
            <Notice tone="info">
              Freigegeben für genau eine Übergabe. Eine Änderung macht diese
              Freigabe ungültig und erfordert eine erneute Einzelbestätigung.
              Der Assistent selbst führt keine Order aus.
            </Notice>
            <div className="assistant-actions assistant-approval-actions">
              <Button disabled={isBusy} onClick={() => openEdit(approval)}>
                <Edit3 />
                Ändern (Freigabe ungültig machen)
              </Button>
              <Button
                className="primary"
                disabled={isBusy}
                onClick={() => void handoff(approval)}
              >
                <ArrowRight />
                {handoffBusy ? "Wird übergeben …" : "Einmalig übergeben"}
              </Button>
            </div>
          </>
        )}
        {approval.status === "consumed" && (
          <Notice tone="info">
            Einmalig an die Orderprüfung übergeben. Eine erneute Übergabe ist
            gesperrt. Die Paper-Simulation muss dort separat geprüft und
            ausgelöst werden; der Assistent hat nichts ausgeführt.
          </Notice>
        )}
        {approval.status === "rejected" && (
          <Notice tone="info">
            Abgelehnt. Dieser Vorschlag kann nicht freigegeben werden.
          </Notice>
        )}
        {(approval.status === "expired" ||
          approval.status === "superseded") && (
          <Notice tone="warn">
            {approval.status === "expired"
              ? "Abgelaufen. Bitte einen neuen Vorschlag erzeugen."
              : "Ersetzt und ungültig."}
          </Notice>
        )}
      </article>
    );
  }

  return (
    <div className="assistant assistant-approvals">
      <PageHeader
        title="Freigaben & Rechte"
        subtitle="Vorschläge prüfen, ändern, ablehnen oder einmalig an die Orderprüfung übergeben. Rechte und Audit bleiben nachvollziehbar; keine Orderausführung."
      >
        {status.data && <StatusBadges status={status.data} />}
        {!status.data && (
          <>
            <Badge tone="info">Nur Paper</Badge>
            <Badge tone="neutral">Opt-in erforderlich</Badge>
          </>
        )}
      </PageHeader>

      {status.loading && !status.data && (
        <LoadingLine label="Status wird geladen …" />
      )}
      {status.error && (
        <ErrorPanel message={status.error} onRetry={status.reload} />
      )}

      {status.data && (
        <>
          <div
            className="assistant-seg assistant-tabs"
            role="group"
            aria-label="Bereiche"
          >
            <Button
              aria-pressed={tab === "proposals"}
              onClick={() => setTab("proposals")}
            >
              Aufgaben
              <Badge tone={pendingCount ? "warn" : "neutral"}>
                {pendingCount} offen
              </Badge>
            </Button>
            <Button
              aria-pressed={tab === "rights"}
              onClick={() => setTab("rights")}
            >
              Rechte
            </Button>
            <Button
              aria-pressed={tab === "audit"}
              onClick={() => setTab("audit")}
            >
              Audit
            </Button>
          </div>

          {actionError && <Notice tone="danger">{actionError}</Notice>}
          {actionNotice && <Notice tone="ok">{actionNotice}</Notice>}

          {tab === "proposals" && (
            <section
              className="assistant-stack"
              aria-label="Freigabevorschläge"
            >
              <div className="assistant-section-head">
                <div>
                  <h2>Aufgaben &amp; Vorschläge</h2>
                  <small>
                    Aufgabe links wählen, Vorschlag rechts prüfen.
                    Einzelfreigaben sind an Parameter-Hash und Revision
                    gebunden, verfallen automatisch und sind nur einmal
                    verwendbar.
                  </small>
                </div>
                <div className="assistant-actions">
                  <div
                    className="assistant-seg"
                    role="group"
                    aria-label="Filter"
                  >
                    <Button
                      aria-pressed={filter === "active"}
                      onClick={() => setFilter("active")}
                    >
                      Aktiv ({activeApprovals.length})
                    </Button>
                    <Button
                      aria-pressed={filter === "all"}
                      onClick={() => setFilter("all")}
                    >
                      Alle ({sorted.length})
                    </Button>
                  </div>
                  <Button onClick={reloadAll} disabled={approvals.loading}>
                    <RefreshCw />
                    Aktualisieren
                  </Button>
                </div>
              </div>

              {approvals.loading && !approvals.data && (
                <LoadingLine label="Freigaben werden geladen …" />
              )}
              {approvals.error && (
                <ErrorPanel
                  message={approvals.error}
                  onRetry={approvals.reload}
                />
              )}
              {approvals.data && !visible.length && (
                <div className="assistant-empty">
                  <p>
                    {filter === "active"
                      ? "Keine offenen oder freigegebenen Vorschläge. Neue Vorschläge entstehen im KI-Copilot oder über einen freigegebenen MCP-Client."
                      : "Noch keine Freigabevorschläge vorhanden."}
                  </p>
                </div>
              )}
              {visible.length > 0 && (
                <div className="approval-workbench">
                  <div
                    className="approval-tasklist"
                    role="group"
                    aria-label="Aufgaben"
                  >
                    {visible.map((approval) => {
                      const order = describeOrder(approval.parameters);
                      const active = selectedApproval?.id === approval.id;
                      return (
                        <button
                          key={approval.id}
                          type="button"
                          className="approval-task"
                          aria-pressed={active}
                          onClick={() => setSelectedId(approval.id)}
                        >
                          <span className="approval-task-top">
                            <Badge tone={approvalTone(approval.status)}>
                              {approvalStatusLabels[approval.status]}
                            </Badge>
                            <small>Rev. {approval.revision}</small>
                          </span>
                          <span className="approval-task-title">
                            {order.symbol} · {order.side} · {order.orderType}
                          </span>
                          <span className="approval-task-meta">
                            Menge {order.quantity} · {order.price} ·{" "}
                            {approval.sourceName}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                  <div className="approval-detail" aria-label="Vorschlag">
                    {selectedApproval && renderApproval(selectedApproval)}
                  </div>
                </div>
              )}
            </section>
          )}

          {tab === "rights" && (
            <section className="assistant-stack" aria-label="Rechte">
              <section className="assistant-card">
                <div className="assistant-card-title">
                  <span className="assistant-icon">
                    <Shield />
                  </span>
                  <div>
                    <h2>Rechte des KI-Copiloten</h2>
                    <p>
                      Rechte werden einzeln erteilt und entzogen. Ohne Recht
                      lehnt der Server entsprechende Vorschläge ab. Ein Recht
                      auf einen Entwurf erlaubt niemals dessen Ausführung.
                    </p>
                  </div>
                  <Button onClick={reloadAll} disabled={permissions.loading}>
                    <RefreshCw />
                    Aktualisieren
                  </Button>
                </div>

                {permissions.loading && !permissions.data && (
                  <LoadingLine label="Rechte werden geladen …" />
                )}
                {permissions.error && (
                  <ErrorPanel
                    message={permissions.error}
                    onRetry={permissions.reload}
                  />
                )}
                {permissions.data &&
                  aiTools.map((tool) => {
                    const active = permissions.data?.items.some(
                      (permission) =>
                        permission.principal === "ai" &&
                        permission.tool === tool.name,
                    );
                    return (
                      <div key={tool.name} className="assistant-permission-row">
                        <div>
                          <div className="assistant-badges">
                            <strong>{tool.title}</strong>
                            <code>{tool.name}</code>
                            <Badge tone={active ? "ok" : "neutral"}>
                              {active ? "Erteilt" : "Nicht erteilt"}
                            </Badge>
                          </div>
                          <p>{tool.description}</p>
                        </div>
                        <Button
                          className={active ? "" : "primary"}
                          disabled={isBusy}
                          onClick={() =>
                            void togglePermission(tool.name, !active)
                          }
                        >
                          {active ? <ShieldOff /> : <Shield />}
                          {active ? "Entziehen" : "Erteilen"}
                        </Button>
                      </div>
                    );
                  })}
                {permissions.data && !aiTools.length && (
                  <p>Keine KI-Werkzeuge verfügbar.</p>
                )}
                <Notice tone="info">
                  Lesende Werkzeuge sind ausschließlich für MCP-Clients gedacht;
                  die KI erhält nur den pro Anfrage freigegebenen Chartkontext.
                  MCP-Rechte werden getrennt in der MCP-Ansicht verwaltet und
                  dort widerrufen.
                </Notice>
              </section>
            </section>
          )}

          {tab === "audit" && (
            <section className="assistant-stack" aria-label="Auditprotokoll">
              <div className="assistant-section-head">
                <div>
                  <h2>Auditprotokoll</h2>
                  <small>
                    Append-only, neueste 100 Ereignisse. Enthält Entscheidungen,
                    Rechte und Übergaben, jedoch keine Prompts, Chartdaten,
                    Tokens oder Secrets.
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
                  <History />
                  <p>Noch keine Auditereignisse vorhanden.</p>
                </div>
              )}
              {audit.data && audit.data.items.length > 0 && (
                <div className="assistant-card assistant-table-wrap">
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
                            {event.tool
                              ? toolTitle(status.data?.tools ?? [], event.tool)
                              : "—"}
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
          )}
        </>
      )}

      {editTarget && editForm && (
        <Modal
          title={`Vorschlag bearbeiten · Revision ${editTarget.revision}`}
          close={() => {
            if (!isBusy) {
              setEditTarget(null);
              setEditForm(null);
            }
          }}
        >
          <form className="assistant-form" onSubmit={submitEdit}>
            {editTarget.status === "approved" && (
              <Notice tone="warn">
                Diese Freigabe ist bereits erteilt. Eine Änderung macht sie
                sofort ungültig; die neue Revision startet wieder als offen und
                muss erneut einzeln bestätigt werden.
              </Notice>
            )}
            <OrderFields
              form={editForm}
              onChange={setEditForm}
              disabled={isBusy}
            />
            {editError && <Notice tone="danger">{editError}</Notice>}
            <div className="assistant-actions">
              <Button
                disabled={isBusy}
                onClick={() => {
                  setEditTarget(null);
                  setEditForm(null);
                }}
              >
                Abbrechen
              </Button>
              <Button type="submit" className="primary" disabled={isBusy}>
                <Edit3 />
                {isBusy ? "Wird gespeichert …" : "Änderung speichern"}
              </Button>
            </div>
          </form>
        </Modal>
      )}

      {decisionTarget && (
        <Modal
          title={
            decisionTarget.decision === "approve"
              ? "Vorschlag einzeln freigeben"
              : "Vorschlag ablehnen"
          }
          close={() => {
            if (!isBusy) setDecisionTarget(null);
          }}
        >
          <form className="assistant-form" onSubmit={submitDecision}>
            {decisionTarget.decision === "approve" ? (
              <>
                <Notice tone="warn">
                  Die Freigabe gilt nur für exakt die angezeigten Parameter und
                  nur für eine einmalige Übergabe an die Orderprüfung. Sie führt
                  keine Order aus.
                </Notice>
                <dl className="assistant-dl assistant-dl-inline">
                  <dt>Orderentwurf</dt>
                  <dd>
                    {describeOrder(decisionTarget.approval.parameters).symbol} ·{" "}
                    {describeOrder(decisionTarget.approval.parameters).side} ·{" "}
                    {
                      describeOrder(decisionTarget.approval.parameters)
                        .orderType
                    }{" "}
                    · {describeOrder(decisionTarget.approval.parameters).price}{" "}
                    · Menge{" "}
                    {describeOrder(decisionTarget.approval.parameters).quantity}
                  </dd>
                  <dt>Quelle</dt>
                  <dd>{decisionTarget.approval.sourceName}</dd>
                  <dt>Revision / Hash</dt>
                  <dd>
                    {decisionTarget.approval.revision} ·{" "}
                    <code>
                      {shortHash(decisionTarget.approval.parametersHash)}
                    </code>
                  </dd>
                  <dt>Gültig bis</dt>
                  <dd>
                    {formatDateTime(decisionTarget.approval.expiresAt, p)}
                  </dd>
                </dl>
                <label className="assistant-check">
                  <input
                    type="checkbox"
                    checked={decisionChecked}
                    disabled={isBusy}
                    onChange={(event) =>
                      setDecisionChecked(event.target.checked)
                    }
                  />
                  <span>
                    Ich habe Symbol, Richtung, Orderart, Menge und Preis geprüft
                    und gebe genau diesen Papier-Entwurf einmalig frei.
                  </span>
                </label>
              </>
            ) : (
              <>
                <p>
                  Der Vorschlag wird abgelehnt und kann nicht mehr freigegeben
                  werden. Die Entscheidung wird protokolliert.
                </p>
                <Field label="Begründung (optional)">
                  <textarea
                    value={decisionReason}
                    rows={3}
                    maxLength={500}
                    disabled={isBusy}
                    onChange={(event) => setDecisionReason(event.target.value)}
                    placeholder="z. B. Preis nicht mehr aktuell"
                  />
                </Field>
              </>
            )}
            {decisionError && <Notice tone="danger">{decisionError}</Notice>}
            <div className="assistant-actions">
              <Button disabled={isBusy} onClick={() => setDecisionTarget(null)}>
                Abbrechen
              </Button>
              {decisionTarget.decision === "approve" ? (
                <Button
                  type="submit"
                  className="primary"
                  disabled={!decisionChecked || isBusy}
                >
                  <ThumbsUp />
                  {isBusy ? "Wird freigegeben …" : "Einzeln freigeben"}
                </Button>
              ) : (
                <Button type="submit" className="primary" disabled={isBusy}>
                  <ThumbsDown />
                  {isBusy ? "Wird abgelehnt …" : "Verbindlich ablehnen"}
                </Button>
              )}
            </div>
          </form>
        </Modal>
      )}
    </div>
  );
}
