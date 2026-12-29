import type { AssistantProviderStatus } from "../assistant/provider";
import type { Context } from "../context";
import { envValue } from "./http";
import type { AlpacaCredentialStatus } from "./secrets";
import type { MarketSettings } from "./types";

export type CredentialWriteReason =
  "https_required" | "origin_unavailable" | "origin";

export interface CredentialWritePolicy {
  allowed: boolean;
  reason: CredentialWriteReason | null;
  message: string;
  steps: string[];
  /** True when writing is allowed over plain HTTP inside a private network. */
  privateHttp: boolean;
}

export const ARCANE_HTTP_STEPS: string[] = [
  "In Arcane einen HTTPS-Reverse-Proxy mit gültigem TLS-Zertifikat vor den Stack setzen und den veröffentlichten App-Port nur lokal oder im privaten Netz belassen.",
  "In der privaten Stack-Konfiguration APP_ORIGIN auf die exakte Browseradresse mit https:// (ohne Pfad und ohne abschließenden Schraubstrich) setzen und den Stack neu erstellen.",
  "Alternativ für lokale Administration: SSH-Tunnel zum Host (z. B. ssh -L 8080:127.0.0.1:8080 <host>) und danach http://127.0.0.1:8080 im Browser öffnen; localhost ist ausgenommen.",
  "HTTP auf öffentlichen Adressen bleibt für die Schlüssel-Eingabe gesperrt. Private LAN- und NetBird-Adressen (RFC1918, 100.64.0.0/10, IPv6-ULA) sind ausgenommen; die Übertragung erfolgt dort ohne TLS und sollte nur im eigenen privaten Netz erfolgen.",
];

function isLoopbackHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return (
    host === "localhost" ||
    host === "127.0.0.1" ||
    host === "::1" ||
    host === "[::1]"
  );
}

function parseIpv4(hostname: string): number[] | null {
  const parts = hostname.split(".");
  if (parts.length !== 4) return null;
  const octets: number[] = [];
  for (const part of parts) {
    if (!/^(?:0|[1-9][0-9]{0,2})$/.test(part)) return null;
    const value = Number(part);
    if (value < 0 || value > 255) return null;
    octets.push(value);
  }
  return octets;
}

/** RFC1918, CGNAT/NetBird 100.64.0.0/10, IPv6 ULA fc00::/7 and link-local fe80::/10. */
function isPrivateNetworkHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  const v4 = parseIpv4(host);
  if (v4) {
    const [a, b] = v4;
    return (
      a === 10 ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127)
    );
  }
  if (!host.includes(":")) return false;
  const first = Number.parseInt(host.split(":")[0] || "0", 16);
  if (!Number.isFinite(first)) return false;
  return (first & 0xfe00) === 0xfc00 || (first & 0xffc0) === 0xfe80;
}

function blocked(
  reason: CredentialWriteReason,
  message: string,
): CredentialWritePolicy {
  return {
    allowed: false,
    reason,
    message,
    steps: ARCANE_HTTP_STEPS,
    privateHttp: false,
  };
}

/**
 * Key/secret input is accepted when APP_ORIGIN is HTTPS, loopback, or plain
 * HTTP on a private LAN/NetBird address, and the request comes from the
 * configured host. Public HTTP addresses are rejected.
 */
export function credentialWritePolicy(ctx: Context): CredentialWritePolicy {
  const rawOrigin = envValue(ctx, "APP_ORIGIN");
  if (!rawOrigin) {
    return blocked(
      "origin_unavailable",
      "APP_ORIGIN ist nicht gesetzt; die sichere Herkunft kann nicht geprüft werden.",
    );
  }
  let origin: URL;
  try {
    origin = new URL(rawOrigin);
  } catch {
    return blocked(
      "origin_unavailable",
      "APP_ORIGIN ist keine gültige Browseradresse.",
    );
  }
  if (origin.protocol !== "https:" && origin.protocol !== "http:") {
    return blocked(
      "origin_unavailable",
      "APP_ORIGIN muss mit https:// oder http:// für localhost oder eine private Adresse beginnen.",
    );
  }
  const loopback = isLoopbackHost(origin.hostname);
  const privateHttp =
    origin.protocol === "http:" &&
    !loopback &&
    isPrivateNetworkHost(origin.hostname);
  if (origin.protocol !== "https:" && !loopback && !privateHttp) {
    return blocked(
      "https_required",
      `Schlüssel-Eingabe über HTTP auf öffentlichen Adressen ist nicht erlaubt (APP_ORIGIN nutzt ${origin.protocol}//${origin.host}). Nutze HTTPS, localhost oder eine private LAN-/NetBird-Adresse.`,
    );
  }
  if (!loopback && !privateHttp) {
    const forwardedProto = ctx.request.headers
      .get("x-forwarded-proto")
      ?.split(",")[0]
      ?.trim()
      .toLowerCase();
    if (forwardedProto && forwardedProto !== "https") {
      return blocked(
        "https_required",
        "Der vorgeschaltete Proxy meldet kein HTTPS (X-Forwarded-Proto). Schlüssel-Eingabe ist gesperrt.",
      );
    }
    const forwarded = ctx.request.headers.get("forwarded");
    if (forwarded) {
      const proto = /(?:^|[;,\s])proto=([^;,\s]+)/i
        .exec(forwarded)?.[1]
        ?.replace(/^"|"$/g, "")
        .toLowerCase();
      if (proto && proto !== "https") {
        return blocked(
          "https_required",
          "Der vorgeschaltete Proxy meldet kein HTTPS (Forwarded: proto). Schlüssel-Eingabe ist gesperrt.",
        );
      }
    }
  }
  const hostHeader = ctx.request.headers.get("host")?.toLowerCase();
  if (
    (hostHeader && hostHeader !== origin.host.toLowerCase()) ||
    ctx.url.host.toLowerCase() !== origin.host.toLowerCase()
  ) {
    return blocked(
      "origin_unavailable",
      "Anfrage-Host passt nicht zu APP_ORIGIN; sichere Herkunft nicht bestätigt.",
    );
  }
  return {
    allowed: true,
    reason: null,
    privateHttp,
    message: loopback
      ? "localhost erkannt; die Schlüssel-Eingabe ist erlaubt."
      : privateHttp
        ? "Private Netzwerkadresse über HTTP erkannt; die Übertragung erfolgt ohne TLS nur im privaten Netz, die Speicherung auf dem Server ist verschlüsselt."
        : "HTTPS erkannt; die Schlüssel-Eingabe ist erlaubt.",
    steps: ARCANE_HTTP_STEPS,
  };
}

export function requestOriginAllowed(ctx: Context): boolean {
  const expected = envValue(ctx, "APP_ORIGIN");
  return Boolean(expected && ctx.request.headers.get("origin") === expected);
}

export type ConfigVarState = "present" | "missing" | "not_visible";

export interface ConfigEnvVar {
  name: string;
  role: "required" | "optional";
  secret: boolean;
  state: ConfigVarState;
}

export type ConfigPathStatus = "configured" | "partial" | "not_configured";

export interface ConfigurationPathEntry {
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

function present(ctx: Context, name: string): boolean {
  return envValue(ctx, name) !== null;
}

function envVar(
  ctx: Context,
  name: string,
  role: "required" | "optional",
  secret: boolean,
): ConfigEnvVar {
  return {
    name,
    role,
    secret,
    state: present(ctx, name) ? "present" : "missing",
  };
}

function visibleSecretPrefixPresent(ctx: Context, prefix: string): boolean {
  return Object.entries(ctx.env).some(
    ([name, value]) =>
      name.startsWith(prefix) &&
      typeof value === "string" &&
      value.trim() !== "",
  );
}

export function configurationPaths(
  ctx: Context,
  alpaca: AlpacaCredentialStatus,
  settings: MarketSettings,
  assistantProvider?: AssistantProviderStatus,
): ConfigurationPathEntry[] {
  const required = "required" as const;
  const optional = "optional" as const;
  const entries: ConfigurationPathEntry[] = [];

  entries.push({
    id: "alpaca",
    label: "Alpaca Marktdaten",
    module: "market · finance · insights",
    purpose:
      "US-Aktien und ETFs: Bars, Quotes, Time & Sales, Marktuniversum und News-Fallback. Nur Datenendpunkte, keine Order-API.",
    editableInD20: true,
    status: alpaca.configured
      ? "configured"
      : alpaca.stored || alpaca.envAvailable || alpaca.envPartial
        ? "partial"
        : "not_configured",
    statusDetail: alpaca.configured
      ? `Aktiv über ${alpaca.source === "stored" ? "verschlüsselt gespeicherten Zugang" : "ENV-Fallback"} · Feed ${settings.alpacaFeed}.`
      : alpaca.stored && !alpaca.storedReadable
        ? "Gespeicherter Zugang vorhanden, aber mit dem aktuellen Masterkey nicht entschlüsselbar; Schlüssel in den Datenquellen ersetzen oder löschen."
        : alpaca.stored || alpaca.envAvailable
          ? "Zugangsdaten vorhanden, aber die Alpaca-Konfiguration ist ungültig (z. B. ALPACA_DATA_URL muss https://data.alpaca.markets sein)."
          : alpaca.envPartial
            ? "ENV-Fallback unvollständig: ALPACA_API_KEY und ALPACA_API_SECRET müssen gemeinsam gesetzt sein."
            : "Weder verschlüsselt in den Datenquellen gespeichert noch vollständig per ENV gesetzt.",
    env: [
      envVar(ctx, "ALPACA_API_KEY", required, true),
      envVar(ctx, "ALPACA_API_SECRET", required, true),
      envVar(ctx, "ALPACA_FEED", optional, false),
      envVar(ctx, "ALPACA_DATA_URL", optional, false),
      envVar(ctx, "ALPACA_IEX_DELAYED", optional, false),
      envVar(ctx, "ALPACA_SIP_REALTIME", optional, false),
      envVar(ctx, "ALPACA_ADJUSTMENT", optional, false),
    ],
    docs: [
      "docs/market.md",
      "docs/insights.md",
      "docs/finance.md",
      "compose.yaml",
    ],
  });

  const companionPresent = present(ctx, "MARKET_COMPANION_TOKEN");
  entries.push({
    id: "yfinance",
    label: "yfinance Companion",
    module: "market · insights",
    purpose:
      "Internationale Titel, Ergänzungshistorie, Suche sowie Research (Financials, Earnings, Options, News) über den internen Dienst http://market:8080.",
    editableInD20: false,
    status: companionPresent ? "configured" : "not_configured",
    statusDetail: companionPresent
      ? "MARKET_COMPANION_TOKEN ist gesetzt; Ziel ist fest http://market:8080 im Compose-Netz."
      : "MARKET_COMPANION_TOKEN fehlt in der Stack-Konfiguration; der Companion bleibt nicht konfiguriert.",
    env: [
      envVar(ctx, "MARKET_COMPANION_TOKEN", required, true),
      envVar(ctx, "MARKET_COMPANION_TIMEOUT", optional, false),
      envVar(ctx, "MARKET_SEARCH_CURRENCY_LOOKUP", optional, false),
    ],
    docs: [
      "docs/market.md",
      "services/market-python/README.md",
      "compose.yaml",
    ],
  });

  const universeUrl = present(ctx, "INSIGHTS_UNIVERSE_URL");
  const universeInline = present(ctx, "INSIGHTS_UNIVERSE");
  entries.push({
    id: "insights-universe",
    label: "Insights Marktuniversum",
    module: "insights",
    purpose:
      "Vollmarkt-Universum für Screener und Heatmap. Feste HTTPS-Quelle (URL) oder Inline-Symbolliste; ohne Quelle bleibt die Abdeckung begrenzt.",
    editableInD20: false,
    status: universeUrl || universeInline ? "configured" : "not_configured",
    statusDetail: universeUrl
      ? "Externe Universums-URL ist gesetzt."
      : universeInline
        ? "Inline-Liste INSIGHTS_UNIVERSE ist gesetzt."
        : "Keine Universumsquelle gesetzt; es werden keine Vollmarktdaten erfunden.",
    env: [
      envVar(ctx, "INSIGHTS_UNIVERSE_URL", required, false),
      envVar(ctx, "INSIGHTS_UNIVERSE_TOKEN", optional, true),
      envVar(ctx, "INSIGHTS_UNIVERSE", optional, false),
      envVar(ctx, "INSIGHTS_SOURCE_TOKEN", optional, true),
    ],
    docs: ["docs/insights.md"],
  });

  const newsUrl = present(ctx, "INSIGHTS_NEWS_URL");
  entries.push({
    id: "insights-news",
    label: "Insights News",
    module: "insights",
    purpose:
      "Nachrichtenquelle als feste HTTPS-JSON-Adresse mit optionalem Bearer-Token; ohne dedizierte URL greift ggf. der Alpaca-Fallback, sofern Alpaca konfiguriert ist.",
    editableInD20: false,
    status: newsUrl ? "configured" : "not_configured",
    statusDetail: newsUrl
      ? "Externe News-URL ist gesetzt."
      : "Keine dedizierte News-URL gesetzt; Schlagzeilen sind dann ggf. eine Lücke.",
    env: [
      envVar(ctx, "INSIGHTS_NEWS_URL", required, false),
      envVar(ctx, "INSIGHTS_NEWS_TOKEN", optional, true),
      envVar(ctx, "INSIGHTS_SOURCE_TOKEN", optional, true),
    ],
    docs: ["docs/insights.md"],
  });

  const calendarUrl = present(ctx, "INSIGHTS_CALENDAR_URL");
  entries.push({
    id: "insights-calendar",
    label: "Insights Makrokalender",
    module: "insights",
    purpose:
      "Makro- und Zentralbanktermine als feste HTTPS-Quelle. Der Python-Companion liefert kind=calendar nicht; ohne URL bleibt der Kalender eine Lücke.",
    editableInD20: false,
    status: calendarUrl ? "configured" : "not_configured",
    statusDetail: calendarUrl
      ? "Externe Kalender-URL ist gesetzt."
      : "Keine Kalender-URL gesetzt (Companion-Fallback nicht implementiert).",
    env: [
      envVar(ctx, "INSIGHTS_CALENDAR_URL", required, false),
      envVar(ctx, "INSIGHTS_CALENDAR_TOKEN", optional, true),
      envVar(ctx, "INSIGHTS_SOURCE_TOKEN", optional, true),
    ],
    docs: ["docs/insights.md"],
  });

  const yieldUrl = present(ctx, "INSIGHTS_YIELD_CURVE_URL");
  entries.push({
    id: "insights-yields",
    label: "Insights Zinskurve",
    module: "insights",
    purpose:
      "Zinskurve als feste HTTPS-Quelle. Der Python-Companion liefert kind=yields nicht; ohne URL bleibt die Kurve eine Lücke.",
    editableInD20: false,
    status: yieldUrl ? "configured" : "not_configured",
    statusDetail: yieldUrl
      ? "Externe Zinskurven-URL ist gesetzt."
      : "Keine Zinskurven-URL gesetzt (Companion-Fallback nicht implementiert).",
    env: [
      envVar(ctx, "INSIGHTS_YIELD_CURVE_URL", required, false),
      envVar(ctx, "INSIGHTS_YIELD_CURVE_TOKEN", optional, true),
      envVar(ctx, "INSIGHTS_SOURCE_TOKEN", optional, true),
    ],
    docs: ["docs/insights.md"],
  });

  const l2Url = present(ctx, "FINANCE_L2_FEED_URL");
  entries.push({
    id: "finance-l2",
    label: "Finanzen Level-2-Tiefe",
    module: "finance",
    purpose:
      "Optionale Markttiefe als feste HTTPS-Adresse ohne lokale/private Ziele; ohne URL bleibt die Tiefe nicht konfiguriert.",
    editableInD20: false,
    status: l2Url ? "configured" : "not_configured",
    statusDetail: l2Url
      ? "FINANCE_L2_FEED_URL ist gesetzt; Gültigkeit prüft das Finanzmodul beim Abruf."
      : "Kein L2-Feed gesetzt; Tiefe wird nicht erfunden. Weitere Finanzparameter stehen in docs/finance.md.",
    env: [
      envVar(ctx, "FINANCE_L2_FEED_URL", required, false),
      envVar(ctx, "FINANCE_L2_FEED_TOKEN", optional, true),
      envVar(ctx, "FINANCE_REVIEW_TTL_SEC", optional, false),
      envVar(ctx, "FINANCE_PRICE_TOLERANCE_BPS", optional, false),
      envVar(ctx, "FINANCE_MAX_QUOTE_AGE_SEC", optional, false),
    ],
    docs: ["docs/finance.md", "compose.yaml"],
  });

  const aiUrl = present(ctx, "ASSISTANT_API_URL");
  const aiKey = present(ctx, "ASSISTANT_API_KEY");
  const aiModel = present(ctx, "ASSISTANT_AI_MODEL");
  const aiCount = [aiUrl, aiKey, aiModel].filter(Boolean).length;
  const aiSaved =
    assistantProvider?.configured === true &&
    assistantProvider.source === "saved";
  const aiEnv =
    assistantProvider?.configured === true &&
    assistantProvider.source === "environment";
  entries.push({
    id: "assistant-ai",
    label: "KI-Endpunkt",
    module: "assistant",
    purpose:
      "OpenAI-kompatible Chat-Completions-URL, API-Key und Modell-ID. Konfiguration in der KI-Ansicht oder per Server-ENV; Aktivierung und Tagesbudgets bleiben im KI-Modul, ohne vollständige Angaben bleibt KI nicht verfügbar.",
    editableInD20: false,
    status:
      aiSaved || aiEnv
        ? "configured"
        : aiCount > 0
          ? "partial"
          : "not_configured",
    statusDetail: aiSaved
      ? `Aktiv über verschlüsselt gespeicherten KI-Endpunkt (Modell ${assistantProvider.model}). ENV-Variablen bleiben Fallback nach dem Löschen.`
      : aiEnv
        ? `Aktiv über ENV-Fallback (ASSISTANT_API_URL, ASSISTANT_API_KEY und ASSISTANT_AI_MODEL; Modell ${assistantProvider.model}).`
        : aiCount === 3
          ? "ASSISTANT_API_URL, ASSISTANT_API_KEY und ASSISTANT_AI_MODEL sind gesetzt, aber die KI-Konfiguration ist ungültig (HTTPS und zulässiger Host prüfen)."
          : aiCount > 0
            ? "KI-Konfiguration unvollständig; benötigt ASSISTANT_API_URL, ASSISTANT_API_KEY und ASSISTANT_AI_MODEL oder einen gespeicherten KI-Endpunkt."
            : "Kein KI-Endpunkt konfiguriert. Konfiguration in der KI-Ansicht oder per ENV; weitere Grenzen und MCP-Regeln stehen in docs/assistant.md.",
    env: [
      envVar(ctx, "ASSISTANT_API_URL", required, false),
      envVar(ctx, "ASSISTANT_API_KEY", required, true),
      envVar(ctx, "ASSISTANT_AI_MODEL", required, false),
      envVar(ctx, "ASSISTANT_DAILY_REQUESTS", optional, false),
      envVar(ctx, "ASSISTANT_DAILY_MCP_CALLS", optional, false),
      envVar(ctx, "ASSISTANT_MAX_TOKENS", optional, false),
    ],
    docs: ["docs/assistant.md"],
  });

  const mcpHosts = present(ctx, "ASSISTANT_MCP_OUTBOUND_HOSTS");
  const mcpTargets = present(ctx, "ASSISTANT_MCP_OUTBOUND_TARGETS");
  entries.push({
    id: "assistant-mcp",
    label: "MCP-Client und Freigaben",
    module: "assistant",
    purpose:
      "Ausgehende MCP-Ziele nur über Host-Allowlist und exakte URL-zu-Secret-Zuordnung; Freigaben und Audit liegen im Assistant-Modul.",
    editableInD20: false,
    status:
      mcpHosts && mcpTargets
        ? "configured"
        : mcpHosts || mcpTargets
          ? "partial"
          : "not_configured",
    statusDetail:
      mcpHosts && mcpTargets
        ? "Host-Allowlist und URL-Zuordnung sind gesetzt; Secrets werden ausschließlich serverseitig zugeordnet."
        : mcpHosts || mcpTargets
          ? "MCP-Konfiguration unvollständig; benötigt ASSISTANT_MCP_OUTBOUND_HOSTS und ASSISTANT_MCP_OUTBOUND_TARGETS."
          : "Keine ausgehenden MCP-Ziele konfiguriert. Details siehe docs/assistant.md.",
    env: [
      envVar(ctx, "ASSISTANT_MCP_OUTBOUND_HOSTS", required, false),
      envVar(ctx, "ASSISTANT_MCP_OUTBOUND_TARGETS", required, false),
      {
        name: "ASSISTANT_MCP_SECRET_*",
        role: optional,
        secret: true,
        state: visibleSecretPrefixPresent(ctx, "ASSISTANT_MCP_SECRET_")
          ? "present"
          : "missing",
      },
    ],
    docs: ["docs/assistant.md"],
  });

  const webhookHosts = present(ctx, "PINE_WEBHOOK_HOSTS");
  entries.push({
    id: "pine-webhooks",
    label: "Pine-Alarme und Webhooks",
    module: "pine",
    purpose:
      "Dauerhafte serverseitige Alarmprüfung im App-Container; Webhook-Ziele nur mit Host-Allowlist und Signaturschlüssel im Alarmprozess.",
    editableInD20: false,
    status: webhookHosts ? "configured" : "not_configured",
    statusDetail: webhookHosts
      ? "PINE_WEBHOOK_HOSTS ist gesetzt; ALERT_WEBHOOK_SECRET wird nur im Alarmprozess gelesen und hier nicht eingesehen."
      : "Keine Webhook-Hosts gesetzt; weitere Alarm- und Zeitgrenzen stehen in docs/pine.md.",
    env: [
      envVar(ctx, "PINE_WEBHOOK_HOSTS", required, false),
      {
        name: "ALERT_WEBHOOK_SECRET",
        role: optional,
        secret: true,
        state: "not_visible",
      },
    ],
    docs: ["docs/pine.md", "docs/betrieb.md"],
  });

  return entries;
}
