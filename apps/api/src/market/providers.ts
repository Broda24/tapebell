import { resolveAssistantProvider } from "../assistant/provider";
import type { Context } from "../context";
import { buildAlpacaConfig, alpacaDelayed, alpacaQuote } from "./alpaca";
import { candidateGaps } from "./bars";
import {
  companionConfig,
  companionConfigured,
  companionHealth,
} from "./companion";
import { configurationPaths, credentialWritePolicy } from "./configuration";
import {
  configuredProviders,
  loadMeta,
  loadSeries,
  planRoute,
} from "./routing";
import { resolveAlpacaCredentials } from "./secrets";
import {
  listFeedEvents,
  loadProviderStates,
  loadSettings,
  saveProviderState,
} from "./settings";
import type {
  ProviderId,
  ProviderState,
  ProviderStatus,
  SessionWindow,
} from "./types";
import type { ParsedInterval } from "./validate";

export interface ProbeResult extends ProviderState {
  latencyMs: number;
}

export async function probeProvider(
  ctx: Context,
  provider: ProviderId,
): Promise<ProbeResult> {
  const started = Date.now();
  let status: ProviderStatus;
  let detail: string;
  if (provider === "alpaca") {
    const resolved = await resolveAlpacaCredentials(ctx);
    const config = buildAlpacaConfig(ctx, resolved.credentials);
    if (!config) {
      status = "not_configured";
      detail = resolved.credentials
        ? "Alpaca-Daten-URL ist ungültig (ALPACA_DATA_URL muss https://data.alpaca.markets sein)."
        : resolved.status.stored && !resolved.status.storedReadable
          ? "Alpaca ist nicht konfiguriert: Gespeicherte Schlüssel können mit dem aktuellen Masterkey nicht entschlüsselt werden (in den Datenquellen ersetzen oder löschen); ENV-Fallback fehlt."
          : "Alpaca ist nicht konfiguriert (Schlüssel in den Datenquellen verschlüsselt speichern oder ALPACA_API_KEY und ALPACA_API_SECRET serverseitig setzen).";
    } else {
      const settings = await loadSettings(ctx);
      const result = await alpacaQuote(config, "AAPL", settings.alpacaFeed);
      if (result.ok) {
        status = "ok";
        detail = `Marktdatenabruf erfolgreich (Feed ${settings.alpacaFeed}, letzter AAPL-Snapshot).`;
      } else if (result.reason === "missing_permission") {
        status = "missing_permission";
        detail = `Alpaca hat den Marktdatenabruf abgelehnt (HTTP ${result.status}). Berechtigung für Feed ${settings.alpacaFeed} und die Marktdaten-Endpunkte prüfen.`;
      } else if (result.reason === "rate_limit") {
        status = "rate_limited";
        detail =
          "Alpaca meldet das Abruflimit (HTTP 429). Später erneut prüfen.";
      } else if (result.reason === "timeout") {
        status = "unavailable";
        detail = "Zeitüberschreitung beim Marktdatenabruf.";
      } else if (result.reason === "quote_incomplete") {
        status = "unavailable";
        detail =
          "Alpaca lieferte keinen vollständigen Snapshot (Geld/Brief oder Zeit fehlen).";
      } else {
        status = "unavailable";
        detail = `Marktdatenabruf nicht möglich (HTTP ${result.status || "Netzwerkfehler"}).`;
      }
    }
  } else {
    const config = companionConfig(ctx);
    if (!config) {
      status = "not_configured";
      detail =
        "yfinance Companion ist nicht konfiguriert (MARKET_COMPANION_TOKEN serverseitig setzen; Ziel ist der interne Dienst http://market:8080 im Compose-Netz).";
    } else {
      const result = await companionHealth(config);
      if (result.ok && result.data.status === "ok") {
        status = "ok";
        detail = `Companion erreichbar (yfinance ${result.data.yfinanceVersion ?? "Version unbekannt"}).`;
      } else if (!result.ok && result.reason === "companion_auth") {
        status = "unavailable";
        detail =
          "Companion hat das Token abgelehnt (HTTP 401/403). Gemeinsames Secret prüfen.";
      } else if (!result.ok && result.reason === "companion_timeout") {
        status = "unavailable";
        detail = "Zeitüberschreitung beim Companion-Healthcheck.";
      } else if (!result.ok && result.reason === "companion_rate_limit") {
        status = "rate_limited";
        detail = "Companion meldet ein Abruflimit (HTTP 429).";
      } else {
        status = "unavailable";
        detail = "Companion ist nicht erreichbar oder antwortet unerwartet.";
      }
    }
  }
  const checkedAt = Date.now();
  try {
    return {
      ...(await saveProviderState(ctx, provider, status, detail)),
      latencyMs: checkedAt - started,
    };
  } catch {
    return {
      provider,
      status,
      detail,
      checkedAt,
      latencyMs: checkedAt - started,
    };
  }
}

export async function providerHub(
  ctx: Context,
): Promise<Record<string, unknown>> {
  const settings = await loadSettings(ctx);
  const states = await loadProviderStates(ctx);
  const resolvedAlpaca = await resolveAlpacaCredentials(ctx);
  const assistantProvider = await resolveAssistantProvider(ctx, ctx.owner);
  const alpacaRuntime = buildAlpacaConfig(ctx, resolvedAlpaca.credentials);
  const configured = {
    alpaca: alpacaRuntime !== null,
    yfinance: companionConfigured(ctx),
  };
  const credentialStatus = {
    ...resolvedAlpaca.status,
    configured: configured.alpaca,
  };
  const alpacaState = states.alpaca;
  const yfinanceState = states.yfinance;
  const notConfiguredDetail = (id: ProviderId): string => {
    if (id !== "alpaca") {
      return "MARKET_COMPANION_TOKEN fehlt serverseitig; der Companion ist nur intern unter http://market:8080 im Compose-Netz erreichbar.";
    }
    if (resolvedAlpaca.credentials && !alpacaRuntime) {
      return "Alpaca-Daten-URL ist ungültig (ALPACA_DATA_URL muss https://data.alpaca.markets sein).";
    }
    if (credentialStatus.storageError) {
      return "Datenbank nicht erreichbar; gespeicherte Alpaca-Schlüssel können nicht gelesen werden. ENV-Fallback ALPACA_API_KEY/ALPACA_API_SECRET fehlt.";
    }
    if (credentialStatus.stored && !credentialStatus.storedReadable) {
      return "Gespeicherte Alpaca-Schlüssel können mit dem aktuellen Masterkey nicht entschlüsselt werden. Schlüssel in den Datenquellen ersetzen oder löschen; ENV-Fallback fehlt.";
    }
    if (credentialStatus.envPartial) {
      return "ENV-Fallback unvollständig: ALPACA_API_KEY und ALPACA_API_SECRET müssen gemeinsam gesetzt sein. Alternativ Schlüssel in den Datenquellen verschlüsselt speichern.";
    }
    return "Alpaca ist nicht konfiguriert: Schlüssel in den Datenquellen verschlüsselt speichern oder ALPACA_API_KEY und ALPACA_API_SECRET serverseitig setzen.";
  };
  const effectiveStatus = (
    id: ProviderId,
    isConfigured: boolean,
  ): {
    status: ProviderStatus;
    statusDetail: string | null;
    checkedAt: number | null;
  } => {
    const state = id === "alpaca" ? alpacaState : yfinanceState;
    if (!isConfigured) {
      return {
        status: "not_configured",
        statusDetail: notConfiguredDetail(id),
        checkedAt: state?.checkedAt ?? null,
      };
    }
    return {
      status: state?.status ?? "not_checked",
      statusDetail: state?.detail ?? null,
      checkedAt: state?.checkedAt ?? null,
    };
  };
  const alpaca = effectiveStatus("alpaca", configured.alpaca);
  const yfinance = effectiveStatus("yfinance", configured.yfinance);
  return {
    preferred: settings.preferred,
    updatedAt: settings.updatedAt,
    credentialWrite: credentialWritePolicy(ctx),
    configurationPaths: configurationPaths(
      ctx,
      credentialStatus,
      settings,
      assistantProvider.status,
    ),
    providers: [
      {
        id: "alpaca",
        name: "Alpaca",
        role: "Marktdaten für US-Aktien und ETFs",
        configured: configured.alpaca,
        enabled: settings.alpacaEnabled,
        feed: settings.alpacaFeed,
        configPath:
          "In den Datenquellen verschlüsselt (AES-256-GCM; Masterkey im persistenten Volume oder Stack-Secret MARKET_MASTER_KEY) mit ENV-Fallback ALPACA_API_KEY/ALPACA_API_SECRET",
        docs: ["docs/market.md", "docs/betrieb.md", "compose.yaml"],
        credentials: credentialStatus,
        feeds: [
          {
            id: "iex",
            label: "IEX",
            delayed: alpacaDelayed(ctx, "iex"),
            note: "Teilmarkt, kein vollständiges US-Konsolidat. Echtzeit nur gemäß Kontoberechtigung.",
          },
          {
            id: "sip",
            label: "SIP",
            delayed: alpacaDelayed(ctx, "sip"),
            note: "Konsolidierter US-Feed. Erfordert passendes Abo; sonst verzögert oder abgelehnt.",
          },
        ],
        requiredEnv: ["ALPACA_API_KEY", "ALPACA_API_SECRET"],
        requiredPermissions: [
          "Marktdaten-Zugriff (data.alpaca.markets)",
          "Berechtigung für den gewählten Feed (IEX oder SIP)",
          "Keine Order- oder Trading-Berechtigung erforderlich oder implementiert",
        ],
        endpoints: [
          "GET /v2/stocks/{symbol}/bars",
          "GET /v2/stocks/{symbol}/snapshot",
        ],
        tradingAccess: false,
        plan: null,
        planNote:
          "Tarif wird nicht automatisch abgefragt. Rechte ergeben sich aus Anbieterkonto und Feed; Abfragen werden serverseitig mit den hinterlegten Schlüsseln geprüft.",
        status: alpaca.status,
        statusDetail: alpaca.statusDetail,
        checkedAt: alpaca.checkedAt,
        notes: [
          "Schlüssel bleiben ausschließlich serverseitig (Node.js-Backend).",
          "Ausschließlich Datenendpunkte; keine Order-, Konto- oder Trading-API.",
          "IEX ist ein Teilmarkt; SIP nur mit Berechtigung nutzbar (I05 vor Aktivierung klären).",
        ],
      },
      {
        id: "yfinance",
        name: "yfinance Companion",
        role: "Internationale Titel, Ergänzungshistorie, Suche und Research",
        configured: configured.yfinance,
        enabled: settings.yfinanceEnabled,
        feed: "yfinance",
        configPath:
          "Stack-ENV MARKET_COMPANION_TOKEN in der privaten Arcane-/Compose-Konfiguration; interner Dienst market (http://market:8080)",
        docs: [
          "docs/market.md",
          "services/market-python/README.md",
          "compose.yaml",
        ],
        feeds: [
          {
            id: "yfinance",
            label: "yfinance",
            delayed: true,
            note: "Inoffizielle Quelle; Kurse sind verzögert und nicht für Echtzeit- oder Paper-Ausführungen geeignet.",
          },
        ],
        requiredEnv: ["MARKET_COMPANION_TOKEN"],
        requiredPermissions: [
          "Interner Companion unter http://market:8080 mit gültigem Bearer-Token",
          "Nutzungs- und Speicherrechte der Quelle vor Einsatz klären (I05)",
        ],
        endpoints: [
          "GET /v1/bars",
          "GET /v1/quote",
          "GET /v1/meta",
          "GET /v1/search",
          "GET /v1/research",
        ],
        tradingAccess: false,
        plan: null,
        planNote:
          "Kein Tarif. yfinance ist inoffiziell; Rate-Limits, Nutzungsrechte und Speicherung sind offen (I05).",
        status: yfinance.status,
        statusDetail: yfinance.statusDetail,
        checkedAt: yfinance.checkedAt,
        notes: [
          "Das Companion-Token bleibt serverseitig zwischen Node.js-Backend und Companion; das Ziel ist fest http://market:8080 im internen Compose-Netz, ohne zusätzliche Zugriffstoken und ohne Redirects.",
          "Ersatzhistorie wird nur explizit oder als Startquelle ohne Alpaca-Zugang genutzt und im Feed-Feld markiert.",
          "Keine Order- oder Kontoendpunkte im Companion.",
        ],
      },
    ],
    futureModules: [
      {
        id: "depth",
        label: "Markttiefe / Level 2 / Time & Sales",
        status: "disabled",
        reason:
          "Kein freigegebener Feed; Rechte, Tiefe und Kosten offen (I05).",
      },
      {
        id: "indices",
        label: "Indizes und Market Breadth",
        status: "disabled",
        reason:
          "Keine Quelle freigegeben; Index-Symbole sind in der Watchlist-Grammatik nicht abgebildet (I05).",
      },
      {
        id: "crypto-fx-futures",
        label: "Krypto, Forex, Futures, Prediction Markets",
        status: "disabled",
        reason:
          "Für 1.0 nicht freigegeben; nur nach Rechte- und Sicherheitsprüfung (phase-0.md).",
      },
    ],
  };
}

export async function feedStatus(
  ctx: Context,
  symbol: string,
  interval: ParsedInterval,
  explicit: ProviderId | null,
): Promise<Record<string, unknown>> {
  const settings = await loadSettings(ctx);
  const configured = await configuredProviders(ctx);
  const planResult = planRoute(ctx, settings, configured, symbol, explicit);
  const eventsPromise = listFeedEvents(ctx, symbol, 12).catch(() => []);
  const providerInfo = {
    alpaca: {
      configured: configured.alpaca,
      enabled: settings.alpacaEnabled,
      feed: settings.alpacaFeed,
      delayed: alpacaDelayed(ctx, settings.alpacaFeed),
    },
    yfinance: {
      configured: configured.yfinance,
      enabled: settings.yfinanceEnabled,
      feed: "yfinance",
      delayed: true,
    },
  };
  if (!planResult.ok) {
    return {
      symbol,
      interval: interval.interval,
      preferred: settings.preferred,
      providers: providerInfo,
      provider: null,
      feed: null,
      replacement: false,
      routeReason: "unavailable",
      delayed: null,
      currency: null,
      exchange: null,
      name: null,
      timezone: null,
      session: null,
      adjustment: null,
      barsCount: 0,
      duplicatesDropped: 0,
      invalidDropped: 0,
      firstBarTime: null,
      lastBarTime: null,
      ageMs: null,
      lastFetchAt: Date.now(),
      status: "error",
      reason: planResult.reason,
      gaps: [],
      gapsAreCandidates: true,
      events: await eventsPromise,
    };
  }
  const plan = planResult.plan;
  const [seriesOutcome, metaOutcome] = await Promise.all([
    loadSeries(ctx, symbol, interval, {
      from: null,
      to: null,
      limit: 200,
      provider: explicit,
    }),
    loadMeta(ctx, symbol, explicit).catch(() => null),
  ]);
  const meta = metaOutcome && metaOutcome.ok ? metaOutcome.meta : null;
  const session: SessionWindow | null = meta?.session ?? null;
  const common = {
    symbol,
    interval: interval.interval,
    preferred: settings.preferred,
    providers: providerInfo,
    provider: plan.provider,
    feed: plan.feed,
    replacement: plan.replacement,
    routeReason: plan.routeReason,
    delayed: plan.delayed,
    currency: meta?.currency ?? null,
    exchange: meta?.exchange ?? null,
    name: meta?.name ?? null,
    timezone: meta?.timezone ?? session?.timezone ?? null,
    session,
    lastFetchAt: Date.now(),
    events: await eventsPromise,
  };
  if (!seriesOutcome.ok) {
    return {
      ...common,
      adjustment: null,
      barsCount: 0,
      duplicatesDropped: 0,
      invalidDropped: 0,
      firstBarTime: null,
      lastBarTime: null,
      ageMs: null,
      status: "error",
      reason: seriesOutcome.reason,
      gaps: [],
      gapsAreCandidates: true,
    };
  }
  const { series, meta: seriesMeta } = seriesOutcome;
  const bars = series.bars;
  const first = bars.length ? bars[0]!.time : null;
  const last = bars.length ? bars[bars.length - 1]!.time : null;
  const fetchedAt = Date.now();
  return {
    ...common,
    currency: series.currency,
    delayed: series.delayed,
    lastFetchAt: fetchedAt,
    adjustment: seriesMeta.adjustment,
    barsCount: bars.length,
    duplicatesDropped: seriesMeta.duplicatesDropped,
    invalidDropped: seriesMeta.invalidDropped,
    firstBarTime: first,
    lastBarTime: last,
    ageMs: last !== null ? Math.max(0, fetchedAt - last) : null,
    status: "ok",
    reason: null,
    gaps: candidateGaps(bars, interval.minutes, interval.interval),
    gapsAreCandidates: true,
  };
}
