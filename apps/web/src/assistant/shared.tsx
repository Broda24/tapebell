import { useCallback, useEffect, useState, type ReactNode } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Info,
  LoaderCircle,
  RefreshCw,
  XCircle,
} from "lucide-react";
import type { Profile } from "@tapebell/contracts";
import { Button } from "@tapebell/ui";
import { api } from "../feature";

export type AssistantSettings = {
  aiEnabled: boolean;
  mcpEnabled: boolean;
};

export type ToolInfo = {
  name: string;
  title: string;
  description: string;
  access: "read" | "draft";
  aiUsable: boolean;
  inputSchema: Record<string, unknown>;
};

export type PermissionView = {
  principal: string;
  principalName: string;
  tool: string;
  grantedAt: number;
};

export type OutboundTargetInfo = {
  url: string;
  secretConfigured: boolean;
};

export type AssistantStatus = {
  settings: AssistantSettings;
  ai: {
    available: boolean;
    model: string | null;
    dailyLimit: number;
    used: number;
    remaining: number;
    maxPromptChars: number;
    maxBars: number;
    maxTokens: number;
  };
  mcp: {
    enabled: boolean;
    endpoint: string;
    protocolVersion: string;
    dailyLimit: number;
    used: number;
    remaining: number;
    outbound: {
      configured: boolean;
      allowedHosts: string[];
      targets: OutboundTargetInfo[];
    };
  };
  tools: ToolInfo[];
  permissions: PermissionView[];
  now: number;
};

export type ApprovalStatus =
  "pending" | "approved" | "rejected" | "consumed" | "expired" | "superseded";

export type Approval = {
  id: string;
  tool: string;
  sourcePrincipal: string;
  sourceName: string;
  parameters: Record<string, unknown>;
  parametersHash: string;
  revision: number;
  status: ApprovalStatus;
  createdAt: number;
  updatedAt: number;
  expiresAt: number;
  decidedAt: number | null;
  usedAt: number | null;
  decisionReason: string | null;
};

export type AuditEvent = {
  id: string;
  action: string;
  decision: string;
  actor: string;
  tool: string | null;
  approvalId: string | null;
  detail: Record<string, unknown>;
  createdAt: number;
};

export type ApprovalsResponse = { items: Approval[]; now: number };
export type PermissionsResponse = { items: PermissionView[] };
export type AuditResponse = { items: AuditEvent[] };

export type McpClient = {
  id: string;
  name: string;
  tokenPrefix: string;
  createdAt: number;
  lastUsedAt: number | null;
  revokedAt: number | null;
  active: boolean;
  permissions: string[];
};

export type ClientsResponse = { items: McpClient[] };

export type McpServerTool = {
  name: string;
  title: string | null;
  description: string;
  inputSchema: Record<string, unknown>;
  readOnly: boolean;
  granted: boolean;
  discoveredAt: number;
};

export type McpServer = {
  id: string;
  name: string;
  url: string;
  targetAllowed: boolean;
  secretEnv: string | null;
  secretConfigured: boolean;
  enabled: boolean;
  protocolVersion: string | null;
  serverName: string | null;
  lastError: string | null;
  lastConnectedAt: number | null;
  createdAt: number;
  updatedAt: number;
  tools: McpServerTool[];
};

export type ServersResponse = {
  items: McpServer[];
  outbound: {
    configured: boolean;
    allowedHosts: string[];
    targets: OutboundTargetInfo[];
  };
};

export type ChatProposal = {
  id: string;
  tool: string;
  revision: number;
  status: string;
  expiresAt: number;
  parametersHash: string;
  parameters: Record<string, unknown>;
};

export type ChatResponse = {
  answer: string;
  pine: string | null;
  structured: boolean;
  proposal: ChatProposal | null;
  usage: { limit: number; used: number; remaining: number };
  model: string;
  warning?: string;
};

export type OrderParameters = {
  symbol: string;
  side: "buy" | "sell";
  orderType: "market" | "limit" | "stop";
  quantity: string;
  timeInForce: "day";
  limitPrice?: string;
  stopPrice?: string;
  rationale?: string;
};

export type OrderFormValue = {
  symbol: string;
  side: "buy" | "sell";
  orderType: "market" | "limit" | "stop";
  quantity: string;
  limitPrice: string;
  stopPrice: string;
  rationale: string;
};

export const SYMBOL_PATTERN = /^[A-Z0-9][A-Z0-9.:^/-]{0,30}$/;
export const QUANTITY_RE = /^(?:0|[1-9]\d{0,8})(?:\.\d{1,6})?$/;
export const PRICE_RE = /^(?:0|[1-9]\d{0,11})(?:\.\d{1,6})?$/;
export const ASSISTANT_HANDOFF_KEY = "tapebell.assistant.paperOrderDraft.v1";

export const sideLabels: Record<string, string> = {
  buy: "Kauf",
  sell: "Verkauf",
};

export const orderTypeLabels: Record<string, string> = {
  market: "Market",
  limit: "Limit",
  stop: "Stop",
};

export const approvalStatusLabels: Record<ApprovalStatus, string> = {
  pending: "Offen",
  approved: "Freigegeben",
  rejected: "Abgelehnt",
  consumed: "An Orderprüfung übergeben",
  expired: "Abgelaufen",
  superseded: "Ersetzt",
};

export function approvalTone(
  status: ApprovalStatus,
): "neutral" | "ok" | "warn" | "danger" | "info" {
  switch (status) {
    case "pending":
      return "warn";
    case "approved":
      return "ok";
    case "consumed":
      return "info";
    case "rejected":
    case "expired":
    case "superseded":
      return "neutral";
  }
}

export function errorMessage(error: unknown): string {
  const raw = error instanceof Error ? error.message : "";
  const status = /\((\d{3})\)/.exec(raw)?.[1];
  switch (status) {
    case "401":
      return "Zugriff nicht möglich oder Token ungültig. Bitte Seite neu laden.";
    case "403":
      return "Aktion nicht freigegeben oder Funktion ist deaktiviert.";
    case "404":
      return "Eintrag nicht gefunden. Bitte Liste neu laden.";
    case "406":
    case "415":
      return "Format der Anfrage wurde nicht akzeptiert.";
    case "409":
      return "Stand ist veraltet, Konflikt oder Freigabe abgelaufen. Bitte neu laden.";
    case "413":
      return "Die Anfrage ist zu groß.";
    case "429":
      return "Tageskontingent erschöpft. Es erfolgt kein automatischer kostenpflichtiger Wechsel.";
    case "502":
    case "503":
      return "Dienst nicht verfügbar. Bitte später erneut versuchen.";
    default:
      return raw.startsWith("Dienst nicht verfügbar") || !raw
        ? "Dienst nicht verfügbar. Bitte später erneut versuchen."
        : raw;
  }
}

export function useResource<T>(path: string | null) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(Boolean(path));
  const [version, setVersion] = useState(0);
  useEffect(() => {
    if (!path) return;
    const controller = new AbortController();
    setLoading(true);
    setError("");
    api<T>(path, undefined, controller.signal)
      .then((value) => {
        if (controller.signal.aborted) return;
        setData(value);
        setLoading(false);
      })
      .catch((reason: unknown) => {
        if (controller.signal.aborted) return;
        setError(errorMessage(reason));
        setLoading(false);
      });
    return () => controller.abort();
  }, [path, version]);
  const reload = useCallback(() => setVersion((value) => value + 1), []);
  const replace = useCallback((value: T) => setData(value), []);
  return { data, error, loading, reload, replace };
}

export function formatDateTime(
  seconds: number | null | undefined,
  p: Pick<Profile, "locale" | "zone">,
): string {
  if (!seconds) return "—";
  try {
    return new Date(seconds * 1000).toLocaleString(p.locale, {
      timeZone: p.zone,
      day: "2-digit",
      month: "2-digit",
      year: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return new Date(seconds * 1000).toISOString();
  }
}

export function shortHash(value: string): string {
  return value.length > 12 ? `${value.slice(0, 12)}…` : value;
}

export function toolTitle(tools: ToolInfo[], name: string): string {
  return tools.find((tool) => tool.name === name)?.title ?? name;
}

export function toolAccessLabel(tool: ToolInfo): string {
  if (tool.access === "draft") return "Entwurf, Einzelfreigabe nötig";
  return "Schreibgeschützt";
}

export function Badge({
  tone = "neutral",
  children,
}: {
  tone?: "neutral" | "ok" | "warn" | "danger" | "info";
  children: ReactNode;
}) {
  return (
    <span className={`assistant-badge assistant-badge-${tone}`}>
      {children}
    </span>
  );
}

export function Notice({
  tone,
  children,
}: {
  tone: "info" | "ok" | "warn" | "danger";
  children: ReactNode;
}) {
  const Icon =
    tone === "ok"
      ? CheckCircle2
      : tone === "warn"
        ? AlertTriangle
        : tone === "danger"
          ? XCircle
          : Info;
  return (
    <div
      className={`assistant-notice assistant-notice-${tone}`}
      role={tone === "danger" ? "alert" : "status"}
    >
      <Icon />
      <div>{children}</div>
    </div>
  );
}

export function LoadingLine({ label }: { label: string }) {
  return (
    <div className="assistant-loading" role="status">
      <LoaderCircle className="assistant-spin" />
      <span>{label}</span>
    </div>
  );
}

export function ErrorPanel({
  message,
  onRetry,
}: {
  message: string;
  onRetry: () => void;
}) {
  return (
    <Notice tone="danger">
      <div className="assistant-error-row">
        <span>{message}</span>
        <Button onClick={onRetry}>
          <RefreshCw />
          Erneut laden
        </Button>
      </div>
    </Notice>
  );
}

export function PageHeader({
  title,
  subtitle,
  children,
}: {
  title: string;
  subtitle: string;
  children?: ReactNode;
}) {
  return (
    <header className="assistant-head">
      <div>
        <h1>{title}</h1>
        <p>{subtitle}</p>
      </div>
      {children && <div className="assistant-badges">{children}</div>}
    </header>
  );
}

export function StatusBadges({ status }: { status: AssistantStatus }) {
  return (
    <>
      <Badge tone={status.settings.aiEnabled ? "ok" : "neutral"}>
        KI: {status.settings.aiEnabled ? "Opt-in aktiv" : "aus (Opt-in)"}
      </Badge>
      <Badge tone={status.settings.mcpEnabled ? "ok" : "neutral"}>
        MCP: {status.settings.mcpEnabled ? "Opt-in aktiv" : "aus (Opt-in)"}
      </Badge>
      <Badge tone="info">Nur Paper</Badge>
      <Badge tone="neutral">
        KI-Kontingent {status.ai.used}/{status.ai.dailyLimit}
      </Badge>
      <Badge tone="neutral">
        MCP-Kontingent {status.mcp.used}/{status.mcp.dailyLimit}
      </Badge>
    </>
  );
}

export function orderToForm(
  parameters: Record<string, unknown>,
): OrderFormValue {
  return {
    symbol: typeof parameters.symbol === "string" ? parameters.symbol : "",
    side: parameters.side === "sell" ? "sell" : "buy",
    orderType:
      parameters.orderType === "limit" || parameters.orderType === "stop"
        ? parameters.orderType
        : "market",
    quantity:
      typeof parameters.quantity === "string" ? parameters.quantity : "",
    limitPrice:
      typeof parameters.limitPrice === "string" ? parameters.limitPrice : "",
    stopPrice:
      typeof parameters.stopPrice === "string" ? parameters.stopPrice : "",
    rationale:
      typeof parameters.rationale === "string" ? parameters.rationale : "",
  };
}

function normalizeDecimal(value: string): string {
  return value.trim().replace(",", ".");
}

function isPositiveDecimal(value: string, pattern: RegExp): boolean {
  return pattern.test(value) && /[1-9]/.test(value);
}

export type OrderFormResult =
  { ok: true; value: OrderParameters } | { ok: false; error: string };

export function parseOrderForm(form: OrderFormValue): OrderFormResult {
  const symbol = form.symbol.trim().toUpperCase();
  if (!SYMBOL_PATTERN.test(symbol))
    return { ok: false, error: "Symbol ist ungültig." };
  const quantity = normalizeDecimal(form.quantity);
  if (!isPositiveDecimal(quantity, QUANTITY_RE))
    return {
      ok: false,
      error:
        "Menge muss positiv sein, höchstens 9 Vorkommastellen und 6 Nachkommastellen haben.",
    };
  const value: OrderParameters = {
    symbol,
    side: form.side,
    orderType: form.orderType,
    quantity,
    timeInForce: "day",
  };
  if (form.orderType === "limit") {
    const price = normalizeDecimal(form.limitPrice);
    if (!isPositiveDecimal(price, PRICE_RE))
      return {
        ok: false,
        error: "Limitpreis ist positiv und als Dezimalwert nötig.",
      };
    value.limitPrice = price;
  } else if (form.orderType === "stop") {
    const price = normalizeDecimal(form.stopPrice);
    if (!isPositiveDecimal(price, PRICE_RE))
      return {
        ok: false,
        error: "Stoppkurs ist positiv und als Dezimalwert nötig.",
      };
    value.stopPrice = price;
  }
  const rationale = form.rationale.trim();
  if (rationale.length > 500)
    return { ok: false, error: "Begründung darf höchstens 500 Zeichen haben." };
  if (rationale) value.rationale = rationale;
  return { ok: true, value };
}

export function describeOrder(parameters: Record<string, unknown>): {
  symbol: string;
  side: string;
  orderType: string;
  quantity: string;
  price: string;
  timeInForce: string;
  rationale: string;
} {
  const orderType =
    typeof parameters.orderType === "string"
      ? (orderTypeLabels[parameters.orderType] ?? parameters.orderType)
      : "—";
  let price = "—";
  if (typeof parameters.limitPrice === "string")
    price = `Limit ${parameters.limitPrice}`;
  else if (typeof parameters.stopPrice === "string")
    price = `Stop ${parameters.stopPrice}`;
  return {
    symbol: typeof parameters.symbol === "string" ? parameters.symbol : "—",
    side:
      typeof parameters.side === "string"
        ? (sideLabels[parameters.side] ?? parameters.side)
        : "—",
    orderType,
    quantity:
      typeof parameters.quantity === "string" ? parameters.quantity : "—",
    price,
    timeInForce:
      parameters.timeInForce === "day"
        ? "Day"
        : String(parameters.timeInForce ?? "—"),
    rationale:
      typeof parameters.rationale === "string" && parameters.rationale
        ? parameters.rationale
        : "—",
  };
}

export function auditActionLabel(action: string): string {
  const labels: Record<string, string> = {
    "settings.update": "Einstellung geändert",
    "ai.chat": "KI-Anfrage",
    "ai.tool.denied": "KI-Werkzeug verweigert",
    "approval.created": "Vorschlag erstellt",
    "approval.approved": "Vorschlag freigegeben",
    "approval.rejected": "Vorschlag abgelehnt",
    "approval.edited": "Vorschlag geändert",
    "approval.invalidated": "Freigabe ungültig",
    "paper_order.handoff": "Übergabe an Orderprüfung",
    "permission.grant": "Recht erteilt",
    "permission.revoke": "Recht entzogen",
    "mcp.client.create": "MCP-Client verbunden",
    "mcp.client.revoke": "MCP-Client widerrufen",
    "mcp.server.create": "MCP-Server hinzugefügt",
    "mcp.server.toggle": "MCP-Server umgeschaltet",
    "mcp.server.discover": "MCP-Server verbunden",
    "mcp.server.permission": "MCP-Server-Recht",
    "mcp.server.tool.call": "MCP-Client-Aufruf",
    "mcp.server.remove": "MCP-Server entfernt",
    "mcp.tool.call": "MCP-Server-Aufruf",
  };
  return labels[action] ?? action;
}
