import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Bell, BellOff, Pencil, RefreshCw, Trash2 } from "lucide-react";
import { Button } from "@tapebell/ui";
import { bars as fetchBars, newClientId, type FeatureProps } from "../feature";
import { evaluateBrowserPrice, realtimeFeedProblem } from "./browserAlerts";
import {
  BROWSER_ALERTS_KEY,
  BROWSER_EVENTS_KEY,
  errorMessage,
  formatDateTime,
  formatNumber,
  intervalLabel,
  INTERVAL_OPTIONS,
  loadLocalJson,
  parseInputsJson,
  pineAlertsApi,
  pineScriptsApi,
  saveLocalJson,
  SYMBOL_PATTERN,
  type AlertChecker,
  type AlertChannelType,
  type AlertEvaluation,
  type AlertEventRecord,
  type AlertKind,
  type AlertRecord,
  type AlertRepeat,
  type AlertRule,
  type AlertSession,
  type AlertsResponse,
  type Bar,
  type InputValues,
  type LocalBrowserAlert,
  type LocalBrowserEvent,
  type ScriptDetail,
  type ScriptSummary,
} from "./types";

type NotificationState = LocalBrowserEvent["notification"];

interface AlertFormState {
  name: string;
  kind: AlertKind;
  checker: AlertChecker;
  symbol: string;
  interval: string;
  session: AlertSession;
  evaluation: AlertEvaluation;
  mode: "cross" | "level";
  crossing: "above" | "below";
  threshold: string;
  repeat: AlertRepeat;
  cooldownMinutes: string;
  channelType: AlertChannelType;
  webhookUrl: string;
  pineScriptId: string;
  pineVersion: number;
  pineInputsJson: string;
  enabled: boolean;
}

function notificationPermission(): NotificationState {
  if (!window.isSecureContext || typeof Notification === "undefined") return "unsupported";
  return Notification.permission;
}

function loadLocalAlerts(): LocalBrowserAlert[] {
  const raw = loadLocalJson<unknown>(BROWSER_ALERTS_KEY, []);
  if (!Array.isArray(raw)) return [];
  const valid: LocalBrowserAlert[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== "object") continue;
    const alert = entry as Partial<LocalBrowserAlert>;
    const rule = alert.rule;
    if (!rule || typeof rule !== "object") continue;
    if (
      rule.version !== 1 ||
      rule.kind !== "price" ||
      rule.checker !== "browser" ||
      rule.condition?.type !== "price"
    )
      continue;
    if (typeof alert.id !== "string" || typeof rule.name !== "string") continue;
    valid.push({
      id: alert.id,
      rule: { ...rule, channel: { ...rule.channel } },
      lastCheck: typeof alert.lastCheck === "number" ? alert.lastCheck : null,
      lastError: typeof alert.lastError === "string" ? alert.lastError : null,
      lastTriggeredAt:
        typeof alert.lastTriggeredAt === "number"
          ? alert.lastTriggeredAt
          : null,
      state:
        alert.state && typeof alert.state === "object"
          ? { ...alert.state }
          : {},
    });
  }
  return valid.slice(0, 100);
}

function loadLocalEvents(): LocalBrowserEvent[] {
  const raw = loadLocalJson<unknown>(BROWSER_EVENTS_KEY, []);
  if (!Array.isArray(raw)) return [];
  return raw
    .filter(
      (entry): entry is LocalBrowserEvent =>
        Boolean(entry) &&
        typeof entry === "object" &&
        typeof (entry as LocalBrowserEvent).message === "string",
    )
    .slice(0, 100);
}

function cleanBars(raw: Bar[]): Bar[] {
  const byTime = new Map<number, Bar>();
  for (const bar of raw) {
    if (!bar || typeof bar !== "object") continue;
    const time = Number(bar.time);
    const open = Number(bar.open);
    const high = Number(bar.high);
    const low = Number(bar.low);
    const close = Number(bar.close);
    const volume = Number(bar.volume ?? 0);
    if (![time, open, high, low, close, volume].every(Number.isFinite))
      continue;
    if (time <= 0 || open <= 0 || high <= 0 || low <= 0 || close <= 0) continue;
    byTime.set(time, { time, open, high, low, close, volume });
  }
  return [...byTime.values()].sort((a, b) => a.time - b.time);
}

function defaultForm(symbol: string, scripts: ScriptSummary[]): AlertFormState {
  const firstScript = scripts.find((entry) => !entry.archived) ?? scripts[0];
  return {
    name: "Preisalarm",
    kind: "price",
    checker: "companion",
    symbol: symbol.toUpperCase(),
    interval: "D",
    session: "any",
    evaluation: "bar_close",
    mode: "cross",
    crossing: "above",
    threshold: "",
    repeat: "once",
    cooldownMinutes: "5",
    channelType: "inapp",
    webhookUrl: "",
    pineScriptId: firstScript?.id ?? "",
    pineVersion: 0,
    pineInputsJson: "{}",
    enabled: true,
  };
}

function ruleSummary(
  rule: AlertRule,
  scriptNames: Map<string, string>,
): string {
  if (rule.condition.type === "price") {
    const op = rule.condition.crossing === "above" ? "über" : "unter";
    const mode = rule.condition.mode === "cross" ? "kreuzt" : "ist";
    return `${rule.symbol} ${rule.interval}: Preis ${mode} ${rule.condition.threshold} ${op} Schwelle`;
  }
  const name = scriptNames.get(rule.condition.scriptId) ?? "Unbekanntes Skript";
  return `${rule.symbol} ${rule.interval}: Pine „${name}“ V${rule.condition.scriptVersion}`;
}

function repeatText(rule: AlertRule): string {
  if (rule.repeat === "once") return "Einmal";
  if (rule.repeat === "every") return "Jedes Signal";
  return `Ruhezeit ${rule.cooldownMinutes} Min`;
}

function channelText(channel: AlertRule["channel"]): string {
  if (channel.type === "inapp") return "In-App (Serverereignis)";
  if (channel.type === "browser") return "Browser-Benachrichtigung";
  let host = "Webhook";
  try {
    host = `Webhook ${new URL(channel.url ?? "").hostname}`;
  } catch {
    host = "Webhook (Ziel ungültig)";
  }
  return host;
}

function evaluationText(value: AlertEvaluation): string {
  return value === "intrabar"
    ? "Intrabar (letzter verfügbarer Barkurs)"
    : "Kerzenschluss";
}

function sessionText(value: AlertSession): string {
  if (value === "regular") return "Regular Session";
  if (value === "extended") return "Extended Session";
  return "Session laut Feed";
}

function notificationText(value: NotificationState): string {
  if (value === "granted") return "Browser-Hinweis gesendet";
  if (value === "denied")
    return "Browser-Hinweise blockiert (im Browser erlauben)";
  if (value === "unsupported") return "Browser-Hinweise nicht verfügbar";
  if (value === "default") return "Browser-Hinweise nicht erteilt";
  return "Nur In-App";
}

function notificationBadgeText(value: NotificationState): string {
  if (value === "granted") return "Browser-Hinweise erlaubt";
  if (value === "denied") return "Browser-Hinweise blockiert";
  if (value === "unsupported") return "Browser-Hinweise nicht verfügbar";
  return "Browser-Hinweise nicht erteilt";
}

function notificationTooltip(value: NotificationState): string {
  if (value === "granted")
    return "Browser-Benachrichtigungen sind für diese Seite erlaubt.";
  if (value === "denied")
    return "Benachrichtigungen sind für diese Seite im Browser blockiert. Erlaube sie in den Browser-/Seiteneinstellungen; bis dahin erscheinen Auslösungen nur im Verlauf.";
  if (value === "unsupported" && !window.isSecureContext)
    return "Für Browser-Hinweise TAPEBELL über HTTPS öffnen.";
  if (value === "unsupported")
    return "Dieser Browser unterstützt keine Browser-Benachrichtigungen.";
  return "Der Browser fragt beim Speichern einer Browserregel nach der Erlaubnis. Alternativ in den Seiteneinstellungen erlauben.";
}

function formatAgeSeconds(seconds: number): string {
  const rounded = Math.max(0, Math.round(seconds));
  if (rounded < 60) return `vor ${rounded} Sek.`;
  if (rounded < 3600) return `vor ${Math.round(rounded / 60)} Min.`;
  return `vor ${Math.round(rounded / 3600)} Std.`;
}

function deliveryText(
  delivery: AlertEventRecord["deliveries"][number],
): string {
  const status =
    delivery.status === "pending"
      ? "ausstehend"
      : delivery.status === "sent"
        ? "gesendet"
        : delivery.status === "failed"
          ? "fehlgeschlagen"
          : delivery.status;
  const parts = [`${delivery.channel}: ${status}`];
  if (delivery.httpStatus !== null) parts.push(`HTTP ${delivery.httpStatus}`);
  if (delivery.attempts > 0) parts.push(`${delivery.attempts} Versuche`);
  if (delivery.error) parts.push(delivery.error);
  return parts.join(" · ");
}

export function PineAlerts({ p, symbol: activeSymbol }: FeatureProps) {
  const [server, setServer] = useState<AlertsResponse | null>(null);
  const [serverLoading, setServerLoading] = useState(true);
  const [serverError, setServerError] = useState("");
  const [scripts, setScripts] = useState<ScriptSummary[]>([]);
  const [scriptDetail, setScriptDetail] = useState<ScriptDetail | null>(null);
  const [scriptError, setScriptError] = useState("");
  const [form, setForm] = useState<AlertFormState>(() =>
    defaultForm(activeSymbol || p.watchlist[0] || "", []),
  );
  const [editing, setEditing] = useState<{
    origin: "companion" | "browser";
    id: string;
  } | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");
  const [saveMessage, setSaveMessage] = useState("");
  const [localAlerts, setLocalAlerts] = useState<LocalBrowserAlert[]>(() =>
    loadLocalAlerts(),
  );
  const [localEvents, setLocalEvents] = useState<LocalBrowserEvent[]>(() =>
    loadLocalEvents(),
  );
  const [permission, setPermission] = useState<NotificationState>(() =>
    notificationPermission(),
  );
  const [pollNonce, setPollNonce] = useState(0);
  const [browserNote, setBrowserNote] = useState("");

  const mountedRef = useRef(true);
  const pollingRef = useRef(false);
  const refreshingRef = useRef(false);
  const localMutationRef = useRef(0);
  const localAlertsRef = useRef(localAlerts);
  const localEventsRef = useRef(localEvents);
  localAlertsRef.current = localAlerts;
  localEventsRef.current = localEvents;

  const refreshServer = useCallback(async (signal?: AbortSignal) => {
    if (refreshingRef.current) return;
    refreshingRef.current = true;
    try {
      const response = await pineAlertsApi.list(signal);
      if (signal?.aborted || !mountedRef.current) return;
      setServer(response);
      setServerError("");
    } catch (error) {
      if (!signal?.aborted && mountedRef.current) {
        setServerError(errorMessage(error, "Alarm-API nicht verfügbar."));
      }
    } finally {
      refreshingRef.current = false;
      if (mountedRef.current) setServerLoading(false);
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    const controller = new AbortController();
    void refreshServer(controller.signal);
    void (async () => {
      try {
        const response = await pineScriptsApi.list(controller.signal);
        if (controller.signal.aborted || !mountedRef.current) return;
        setScripts(response.scripts);
        setScriptError("");
        const first =
          response.scripts.find((entry) => !entry.archived) ??
          response.scripts[0];
        if (first) {
          setForm((current) =>
            current.pineScriptId
              ? current
              : { ...current, pineScriptId: first.id },
          );
        }
      } catch (error) {
        if (!controller.signal.aborted && mountedRef.current) {
          setScriptError(
            errorMessage(error, "Skriptbibliothek nicht verfügbar."),
          );
        }
      }
    })();
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") void refreshServer();
    }, 20_000);
    return () => {
      mountedRef.current = false;
      controller.abort();
      clearInterval(timer);
    };
  }, [refreshServer]);

  useEffect(() => {
    if (form.kind !== "pine" || !form.pineScriptId) {
      setScriptDetail(null);
      return;
    }
    const controller = new AbortController();
    void (async () => {
      try {
        const detail = await pineScriptsApi.get(
          form.pineScriptId,
          controller.signal,
        );
        if (controller.signal.aborted || !mountedRef.current) return;
        setScriptDetail(detail);
        setForm((current) => {
          const exists = detail.versions.some(
            (entry) => entry.version === current.pineVersion,
          );
          if (exists) return current;
          const fallback =
            detail.versions.find((entry) => entry.active)?.version ??
            detail.versions[0]?.version ??
            0;
          // Beim Bearbeiten einer älteren, nicht mehr gelisteten Version nicht still umbinden.
          return {
            ...current,
            pineVersion: current.pineVersion > 0 ? 0 : fallback,
          };
        });
      } catch (error) {
        if (!controller.signal.aborted && mountedRef.current) {
          setScriptDetail(null);
          setScriptError(
            errorMessage(
              error,
              "Skript konnte für Alarm nicht geladen werden.",
            ),
          );
        }
      }
    })();
    return () => controller.abort();
  }, [form.kind, form.pineScriptId]);

  useEffect(() => {
    function updatePermission() {
      setPermission(notificationPermission());
    }
    window.addEventListener("focus", updatePermission);
    return () => window.removeEventListener("focus", updatePermission);
  }, []);

  useEffect(() => {
    let cancelled = false;
    async function poll() {
      if (pollingRef.current || cancelled) return;
      const snapshot = localAlertsRef.current;
      const active = snapshot.filter((alert) => alert.rule.enabled);
      if (!active.length) return;
      pollingRef.current = true;
      const mutationAtStart = localMutationRef.current;
      const working = snapshot.map((alert) => ({
        ...alert,
        state: { ...alert.state },
      }));
      const newEvents: LocalBrowserEvent[] = [];
      const groups = new Map<string, LocalBrowserAlert[]>();
      for (const alert of active) {
        const key = `${alert.rule.symbol}|${alert.rule.interval}`;
        const group = groups.get(key) ?? [];
        group.push(alert);
        groups.set(key, group);
      }
      for (const group of groups.values()) {
        const first = group[0]!;
        try {
          const series = await fetchBars(
            first.rule.symbol,
            first.rule.interval,
          );
          if (cancelled) return;
          const bars = cleanBars(Array.isArray(series.bars) ? series.bars : []);
          const nowMs = Date.now();
          const feedProblem = realtimeFeedProblem(series);
          if (feedProblem) {
            for (const alert of group) {
              const index = working.findIndex((entry) => entry.id === alert.id);
              if (index >= 0) {
                working[index] = {
                  ...working[index]!,
                  lastCheck: Math.floor(nowMs / 1000),
                  lastError: feedProblem,
                };
              }
            }
            continue;
          }
          for (const alert of group) {
            const index = working.findIndex((entry) => entry.id === alert.id);
            if (index < 0) continue;
            try {
              const evaluation = evaluateBrowserPrice(
                working[index]!,
                bars,
                nowMs,
              );
              working[index] = evaluation.alert;
              if (evaluation.trigger) {
                let notification: NotificationState = "not_requested";
                const channel = alert.rule.channel.type;
                if (channel === "browser") {
                  notification = notificationPermission();
                  if (notification === "granted") {
                    try {
                      new Notification("TAPEBELL Alarm", {
                        body: evaluation.trigger.message,
                      });
                    } catch {
                      notification = "denied";
                    }
                  }
                }
                newEvents.push({
                  id: newClientId(),
                  alertId: alert.id,
                  alertName: alert.rule.name,
                  occurredAt: evaluation.trigger.occurredAt,
                  message: evaluation.trigger.message,
                  value: evaluation.trigger.value,
                  eventType: evaluation.trigger.eventType,
                  channel,
                  dedupeKey: evaluation.trigger.dedupeKey,
                  notification,
                });
                working[index] = {
                  ...working[index]!,
                  lastTriggeredAt: evaluation.trigger.occurredAt,
                };
              }
            } catch (error) {
              working[index] = {
                ...working[index]!,
                lastCheck: Math.floor(nowMs / 1000),
                lastError: errorMessage(
                  error,
                  "Browserregel konnte nicht geprüft werden.",
                ),
              };
            }
          }
        } catch (error) {
          const nowSec = Math.floor(Date.now() / 1000);
          for (const alert of group) {
            const index = working.findIndex((entry) => entry.id === alert.id);
            if (index >= 0) {
              working[index] = {
                ...working[index]!,
                lastCheck: nowSec,
                lastError: errorMessage(error, "Marktdaten nicht verfügbar."),
              };
            }
          }
        }
      }
      if (cancelled) return;
      if (localMutationRef.current === mutationAtStart) {
        setLocalAlerts(working);
        saveLocalJson(BROWSER_ALERTS_KEY, working);
      }
      if (newEvents.length) {
        const merged = [...newEvents, ...localEventsRef.current].slice(0, 100);
        localEventsRef.current = merged;
        setLocalEvents(merged);
        saveLocalJson(BROWSER_EVENTS_KEY, merged);
        setBrowserNote(`${newEvents.length} Browserauslösung(en) verarbeitet.`);
      }
      pollingRef.current = false;
    }
    void poll();
    const timer = setInterval(() => void poll(), 15_000);
    return () => {
      cancelled = true;
      clearInterval(timer);
      pollingRef.current = false;
    };
  }, [pollNonce]);

  function patch(change: Partial<AlertFormState>) {
    setForm((current) => ({ ...current, ...change }));
    setSaveError("");
    setSaveMessage("");
  }

  function changeChecker(next: AlertChecker) {
    if (editing) return;
    if (next === "browser") {
      setForm((current) => ({
        ...current,
        checker: "browser",
        kind: "price",
        session: "any",
        channelType: current.channelType === "browser" ? "browser" : "inapp",
        evaluation:
          current.evaluation === "intrabar" ? "intrabar" : "bar_close",
      }));
    } else {
      setForm((current) => ({
        ...current,
        checker: "companion",
        channelType: current.channelType === "webhook" ? "webhook" : "inapp",
      }));
    }
    setSaveError("");
  }

  function changeKind(next: AlertKind) {
    if (next === "pine") {
      setForm((current) => ({
        ...current,
        kind: "pine",
        checker: "companion",
        evaluation: "bar_close",
        channelType: current.channelType === "webhook" ? "webhook" : "inapp",
        pineScriptId:
          current.pineScriptId ||
          scripts.find((entry) => !entry.archived)?.id ||
          scripts[0]?.id ||
          "",
      }));
    } else {
      setForm((current) => ({ ...current, kind: "price" }));
    }
    setSaveError("");
  }

  function resetForm(message = "") {
    setEditing(null);
    setForm(defaultForm(activeSymbol || p.watchlist[0] || "", scripts));
    setSaveError("");
    setSaveMessage(message);
  }

  function editServer(alert: AlertRecord) {
    const rule = alert.rule;
    if (!rule) {
      setSaveError(
        "Gespeicherte Regel ist beschädigt und kann nicht bearbeitet werden.",
      );
      return;
    }
    setEditing({ origin: "companion", id: alert.id });
    setForm({
      name: rule.name,
      kind: rule.kind,
      checker: "companion",
      symbol: rule.symbol,
      interval: rule.interval,
      session: rule.session,
      evaluation: rule.evaluation,
      mode: rule.condition.type === "price" ? rule.condition.mode : "cross",
      crossing:
        rule.condition.type === "price" ? rule.condition.crossing : "above",
      threshold:
        rule.condition.type === "price" ? String(rule.condition.threshold) : "",
      repeat: rule.repeat,
      cooldownMinutes: String(rule.cooldownMinutes || 5),
      channelType: rule.channel.type === "webhook" ? "webhook" : "inapp",
      webhookUrl: rule.channel.url ?? "",
      pineScriptId:
        rule.condition.type === "pine"
          ? rule.condition.scriptId
          : form.pineScriptId,
      pineVersion:
        rule.condition.type === "pine"
          ? rule.condition.scriptVersion
          : form.pineVersion,
      pineInputsJson:
        rule.condition.type === "pine"
          ? JSON.stringify(rule.condition.inputs)
          : "{}",
      enabled: rule.enabled,
    });
    setSaveError("");
    setSaveMessage(
      "Serverregel wird bearbeitet. Speichern erhöht den Stand und setzt den Prüfstand zurück.",
    );
  }

  function editLocal(alert: LocalBrowserAlert) {
    const rule = alert.rule;
    if (rule.condition.type !== "price") return;
    setEditing({ origin: "browser", id: alert.id });
    setForm({
      name: rule.name,
      kind: "price",
      checker: "browser",
      symbol: rule.symbol,
      interval: rule.interval,
      session: "any",
      evaluation: rule.evaluation,
      mode: rule.condition.mode,
      crossing: rule.condition.crossing,
      threshold: String(rule.condition.threshold),
      repeat: rule.repeat,
      cooldownMinutes: String(rule.cooldownMinutes || 5),
      channelType: rule.channel.type === "browser" ? "browser" : "inapp",
      webhookUrl: "",
      pineScriptId: form.pineScriptId,
      pineVersion: form.pineVersion,
      pineInputsJson: "{}",
      enabled: rule.enabled,
    });
    setSaveError("");
    setSaveMessage("Browserregel wird bearbeitet (nur lokaler Browser).");
  }

  function buildRule():
    { ok: true; rule: AlertRule } | { ok: false; error: string } {
    const name = form.name.trim();
    if (!name || name.length > 80)
      return { ok: false, error: "Name muss 1 bis 80 Zeichen lang sein." };
    const symbol = form.symbol.trim().toUpperCase();
    if (!SYMBOL_PATTERN.test(symbol))
      return { ok: false, error: "Symbol ungültig." };
    const interval = form.interval;
    if (!/^(1|3|5|10|15|30|45|60|120|180|240|D|W|M)$/.test(interval))
      return { ok: false, error: "Intervall ungültig." };
    const repeat = form.repeat;
    const cooldown = Number(form.cooldownMinutes);
    if (
      repeat === "cooldown" &&
      (!Number.isInteger(cooldown) || cooldown < 1 || cooldown > 43_200)
    ) {
      return {
        ok: false,
        error:
          "Ruhezeit muss eine ganze Zahl zwischen 1 und 43200 Minuten sein.",
      };
    }
    const cooldownMinutes = repeat === "cooldown" ? cooldown : 0;

    const checker: AlertChecker =
      editing?.origin === "browser" ? "browser" : form.checker;
    const kind: AlertKind = checker === "browser" ? "price" : form.kind;
    let channelType = form.channelType;
    if (
      checker === "browser" &&
      channelType !== "inapp" &&
      channelType !== "browser"
    )
      channelType = "inapp";
    if (
      checker === "companion" &&
      channelType !== "inapp" &&
      channelType !== "webhook"
    )
      channelType = "inapp";
    if (
      (kind === "pine" || checker === "companion") &&
      channelType === "browser"
    )
      channelType = "inapp";

    let condition: AlertRule["condition"];
    if (kind === "price") {
      const threshold = Number(form.threshold);
      if (!Number.isFinite(threshold) || threshold <= 0)
        return { ok: false, error: "Schwelle muss größer als 0 sein." };
      condition = {
        type: "price",
        mode: form.mode,
        crossing: form.crossing,
        threshold,
      };
    } else {
      const version = scriptDetail?.versions.find(
        (entry) => entry.version === form.pineVersion,
      );
      if (
        !scriptDetail ||
        scriptDetail.script.id !== form.pineScriptId ||
        !version
      ) {
        return {
          ok: false,
          error: "Bitte ein gespeichertes Pine-Skript mit Version wählen.",
        };
      }
      if (
        !/(^|[^A-Za-z0-9_.])(alert|alertcondition)\s*\(/.test(version.source)
      ) {
        return {
          ok: false,
          error:
            "Das gewählte Pine-Skript enthält kein alert() oder alertcondition().",
        };
      }
      if (/(^|\n)[ \t]*import[ \t]+[A-Za-z0-9_]+\//.test(version.source)) {
        return {
          ok: false,
          error:
            "Pine-Bibliotheksimporte werden im Alarmdienst nicht aufgelöst.",
        };
      }
      const inputs = parseInputsJson(form.pineInputsJson);
      if (!inputs.ok) return { ok: false, error: inputs.error };
      condition = {
        type: "pine",
        scriptId: scriptDetail.script.id,
        scriptVersion: version.version,
        scriptHash: version.hash,
        inputs: inputs.value as InputValues,
      };
    }

    let channel: AlertRule["channel"] = { type: channelType };
    if (channelType === "webhook") {
      const urlText = form.webhookUrl.trim();
      let url: URL;
      try {
        url = new URL(urlText);
      } catch {
        return { ok: false, error: "Webhook-URL ist ungültig." };
      }
      if (url.protocol !== "https:" || url.username || url.password) {
        return {
          ok: false,
          error: "Webhook muss HTTPS ohne Zugangsdaten verwenden.",
        };
      }
      if (!server?.webhookConfigured) {
        return {
          ok: false,
          error: "Webhook-Kanal ist serverseitig nicht konfiguriert.",
        };
      }
      channel = { type: "webhook", url: url.toString() };
    }

    return {
      ok: true,
      rule: {
        version: 1,
        name,
        kind,
        checker,
        symbol,
        interval,
        session: checker === "browser" ? "any" : form.session,
        evaluation: kind === "pine" ? "bar_close" : form.evaluation,
        condition,
        repeat,
        cooldownMinutes,
        channel,
        enabled: form.enabled,
      },
    };
  }

  async function ensureNotificationPermission(): Promise<NotificationState> {
    if (!window.isSecureContext || typeof Notification === "undefined") {
      setPermission("unsupported");
      return "unsupported";
    }
    if (Notification.permission !== "default") {
      setPermission(Notification.permission);
      return Notification.permission;
    }
    try {
      const result = await Notification.requestPermission();
      setPermission(result);
      return result;
    } catch {
      setPermission("denied");
      return "denied";
    }
  }

  async function submit() {
    setSaveError("");
    setSaveMessage("");
    const built = buildRule();
    if (!built.ok) {
      setSaveError(built.error);
      return;
    }
    const rule = built.rule;
    if (rule.checker === "browser") {
      if (rule.channel.type === "browser" && permission === "default") {
        await ensureNotificationPermission();
      }
      const id =
        editing?.origin === "browser" ? editing.id : `local-${newClientId()}`;
      const nextAlert: LocalBrowserAlert = {
        id,
        rule,
        lastCheck: null,
        lastError: null,
        lastTriggeredAt: null,
        state: {},
      };
      const next =
        editing?.origin === "browser"
          ? localAlerts.map((entry) => (entry.id === id ? nextAlert : entry))
          : [nextAlert, ...localAlerts];
      localMutationRef.current++;
      localAlertsRef.current = next;
      setLocalAlerts(next);
      saveLocalJson(BROWSER_ALERTS_KEY, next);
      setPollNonce((value) => value + 1);
      const denied =
        rule.channel.type === "browser" &&
        notificationPermission() !== "granted";
      setEditing(null);
      setSaveMessage(
        denied
          ? "Browserregel gespeichert. Browser-Hinweise sind blockiert; Auslösungen erscheinen nur im Verlauf."
          : "Browserregel gespeichert. Sie prüft nur, solange dieser Tab geöffnet ist.",
      );
      return;
    }
    setSaving(true);
    try {
      const response = await pineAlertsApi.save({
        ...(editing?.origin === "companion" ? { id: editing.id } : {}),
        rule,
      });
      await refreshServer();
      if (!mountedRef.current) return;
      setSaveMessage(
        `Serverregel gespeichert (Stand ${response.alert.revision}).`,
      );
      resetForm(`Serverregel gespeichert (Stand ${response.alert.revision}).`);
    } catch (error) {
      if (mountedRef.current) {
        setSaveError(
          `Speichern fehlgeschlagen: ${errorMessage(error)}. Profil eventuell zuerst synchronisieren oder Webhook-Ziel prüfen.`,
        );
      }
    } finally {
      if (mountedRef.current) setSaving(false);
    }
  }

  async function toggleServer(alert: AlertRecord) {
    if (!alert.rule) return;
    setServerError("");
    try {
      const nextRule: AlertRule = {
        ...alert.rule,
        enabled: !alert.rule.enabled,
      };
      const response = await pineAlertsApi.save({
        id: alert.id,
        rule: nextRule,
      });
      if (!mountedRef.current) return;
      setServer((current) =>
        current
          ? {
              ...current,
              alerts: current.alerts.map((entry) =>
                entry.id === alert.id ? response.alert : entry,
              ),
            }
          : current,
      );
      await refreshServer();
    } catch (error) {
      if (mountedRef.current)
        setServerError(`Umschalten fehlgeschlagen: ${errorMessage(error)}`);
    }
  }

  function toggleLocal(alert: LocalBrowserAlert) {
    const nextRule: AlertRule = { ...alert.rule, enabled: !alert.rule.enabled };
    const next = localAlerts.map((entry) =>
      entry.id === alert.id
        ? { ...entry, rule: nextRule, lastError: null }
        : entry,
    );
    localMutationRef.current++;
    localAlertsRef.current = next;
    setLocalAlerts(next);
    saveLocalJson(BROWSER_ALERTS_KEY, next);
    setPollNonce((value) => value + 1);
  }

  function removeLocal(alert: LocalBrowserAlert) {
    const next = localAlerts.filter((entry) => entry.id !== alert.id);
    localMutationRef.current++;
    localAlertsRef.current = next;
    setLocalAlerts(next);
    saveLocalJson(BROWSER_ALERTS_KEY, next);
    if (editing?.origin === "browser" && editing.id === alert.id)
      resetForm("Browserregel entfernt.");
  }

  const scriptNames = useMemo(
    () => new Map(scripts.map((entry) => [entry.id, entry.name])),
    [scripts],
  );
  const intervalChoices = useMemo(
    () => [...new Set<string>([...INTERVAL_OPTIONS, form.interval])],
    [form.interval],
  );
  const companion = server?.companion ?? null;
  const companionAge =
    server &&
    companion?.lastSeenAt !== null &&
    companion?.lastSeenAt !== undefined
      ? Math.max(0, server.serverTime - companion.lastSeenAt)
      : null;
  const companionHealthy = companionAge !== null && companionAge <= 90;
  const serverAlerts = server?.alerts ?? [];
  const events = useMemo(() => {
    const serverEvents = (server?.events ?? []).map((event) => ({
      key: `server-${event.id}`,
      source: "Server" as const,
      occurredAt: event.occurredAt * 1000,
      name: event.alertName,
      message: event.message ?? event.type ?? "Ereignis",
      value: event.value,
      detail: event.deliveries.map(deliveryText).join(" | "),
      detailError: event.deliveries.some(
        (delivery) => delivery.status === "failed",
      ),
    }));
    const browserEvents = localEvents.map((event) => ({
      key: `browser-${event.id}`,
      source: "Browser" as const,
      occurredAt: event.occurredAt,
      name: event.alertName,
      message: event.message,
      value: event.value,
      detail: notificationText(event.notification),
      detailError: event.notification === "denied",
    }));
    return [...serverEvents, ...browserEvents]
      .sort((a, b) => b.occurredAt - a.occurredAt)
      .slice(0, 80);
  }, [server, localEvents]);

  const channelChoices = useMemo(() => {
    const checker: AlertChecker =
      editing?.origin === "browser" ? "browser" : form.checker;
    if (checker === "browser") {
      return [
        { value: "inapp" as const, label: "In-App / Verlauf (nur Tab)" },
        {
          value: "browser" as const,
          label: "Browser-Benachrichtigung (nur Tab)",
        },
      ];
    }
    return [
      { value: "inapp" as const, label: "In-App / Serverereignis" },
      { value: "webhook" as const, label: "Webhook (signiert)" },
    ];
  }, [editing, form.checker]);

  const lockedChecker = editing !== null;
  const effectiveChecker =
    editing?.origin === "browser" ? "browser" : form.checker;
  const effectiveKind = effectiveChecker === "browser" ? "price" : form.kind;
  const symbolValid = SYMBOL_PATTERN.test(form.symbol.trim().toUpperCase());
  const nameValid =
    form.name.trim().length >= 1 && form.name.trim().length <= 80;
  const thresholdValue = Number(form.threshold);
  const thresholdInvalid =
    effectiveKind === "price" &&
    form.threshold.trim() !== "" &&
    (!Number.isFinite(thresholdValue) || thresholdValue <= 0);
  const cooldownValue = Number(form.cooldownMinutes);
  const cooldownInvalid =
    form.repeat === "cooldown" &&
    (!Number.isInteger(cooldownValue) ||
      cooldownValue < 1 ||
      cooldownValue > 43_200);
  const pineInputsState = parseInputsJson(form.pineInputsJson);
  let webhookError = "";
  if (form.channelType === "webhook" && effectiveChecker === "companion") {
    const urlText = form.webhookUrl.trim();
    if (!urlText) {
      webhookError = "Webhook-URL fehlt (HTTPS).";
    } else {
      try {
        const url = new URL(urlText);
        if (url.protocol !== "https:" || url.username || url.password)
          webhookError = "Webhook muss HTTPS ohne Zugangsdaten verwenden.";
      } catch {
        webhookError = "Webhook-URL ist ungültig.";
      }
    }
  }

  return (
    <div className="pine-module pine-alerts">
      <header className="pine-head pine-head-compact">
        <div>
          <h1>Alarme</h1>
          <p>
            Serverregeln dauerhaft, Browserregeln nur bei offenem Tab.
            Webhook-Zustellung mit Signatur.
          </p>
        </div>
        <div className="pine-head-tags">
          <span className="pine-tag">Prüfstand auf dem Server</span>
          <span className="pine-tag">Pine-Serveralarme</span>
          <span className="pine-tag">Webhook HMAC</span>
        </div>
      </header>

      <div className="pine-alerts-body">
        <aside className="pine-panel pine-alert-form">
          <header className="pine-panel-head">
            <h2>
              {editing
                ? editing.origin === "companion"
                  ? "Serverregel bearbeiten"
                  : "Browserregel bearbeiten"
                : "Neue Regel"}
            </h2>
          </header>
          <div className="pine-form-scroll">
            <label className="pine-field">
              <span>Name</span>
              <input
                value={form.name}
                maxLength={80}
                onChange={(event) => patch({ name: event.target.value })}
                aria-label="Alarmname"
                aria-invalid={!nameValid}
              />
              {!nameValid && (
                <small className="pine-field-hint pine-error-inline">
                  Name muss 1 bis 80 Zeichen lang sein.
                </small>
              )}
            </label>
            <div className="pine-field-row">
              <label className="pine-field pine-grow">
                <span>Prüfer</span>
                <select
                  value={effectiveChecker}
                  onChange={(event) =>
                    changeChecker(event.target.value as AlertChecker)
                  }
                  disabled={lockedChecker || saving}
                  aria-label="Prüfer"
                >
                  <option value="companion">Serverregel (aktiv)</option>
                  <option value="browser">Browser (nur offener Tab)</option>
                </select>
              </label>
              <label className="pine-field pine-grow">
                <span>Alarmart</span>
                <select
                  value={effectiveKind}
                  onChange={(event) =>
                    changeKind(event.target.value as AlertKind)
                  }
                  disabled={
                    effectiveChecker === "browser" || lockedChecker || saving
                  }
                  aria-label="Alarmart"
                >
                  <option value="price">Preis</option>
                  <option value="pine">Pine-Skript</option>
                </select>
              </label>
            </div>
            <p className="pine-muted pine-small">
              {effectiveChecker === "companion"
                ? "Wird auf dem Server geprüft, auch bei geschlossenem Browser."
                : "Nur in diesem Tab und Browserprofil aktiv; kein Webhook."}
            </p>
            <div className="pine-field-row">
              <label className="pine-field pine-grow">
                <span>Symbol</span>
                <input
                  list="pine-alert-symbols"
                  value={form.symbol}
                  onChange={(event) =>
                    patch({ symbol: event.target.value.trim().toUpperCase() })
                  }
                  aria-label="Symbol"
                  aria-invalid={!symbolValid}
                />
                {!symbolValid && (
                  <small className="pine-field-hint pine-error-inline">
                    {form.symbol.trim()
                      ? "Symbol ungültig (A–Z, 0–9, . : ^ / -)."
                      : "Symbol erforderlich."}
                  </small>
                )}
                <datalist id="pine-alert-symbols">
                  {[
                    ...new Set([activeSymbol, ...p.watchlist].filter(Boolean)),
                  ].map((entry) => (
                    <option key={entry} value={entry} />
                  ))}
                </datalist>
              </label>
              <label className="pine-field">
                <span>Intervall</span>
                <select
                  value={form.interval}
                  onChange={(event) => patch({ interval: event.target.value })}
                  aria-label="Intervall"
                >
                  {intervalChoices.map((option) => (
                    <option key={option} value={option}>
                      {intervalLabel(option)}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            {effectiveKind === "price" ? (
              <>
                <div className="pine-field-row">
                  <label className="pine-field pine-grow">
                    <span>Bedingung</span>
                    <select
                      value={form.mode}
                      onChange={(event) =>
                        patch({ mode: event.target.value as "cross" | "level" })
                      }
                      aria-label="Bedingungstyp"
                    >
                      <option value="cross">Kreuzung</option>
                      <option value="level">Schwelle</option>
                    </select>
                  </label>
                  <label className="pine-field pine-grow">
                    <span>Richtung</span>
                    <select
                      value={form.crossing}
                      onChange={(event) =>
                        patch({
                          crossing: event.target.value as "above" | "below",
                        })
                      }
                      aria-label="Richtung"
                    >
                      <option value="above">über / nach oben</option>
                      <option value="below">unter / nach unten</option>
                    </select>
                  </label>
                </div>
                <label className="pine-field">
                  <span>Schwelle</span>
                  <input
                    type="number"
                    min="0"
                    step="any"
                    value={form.threshold}
                    onChange={(event) =>
                      patch({ threshold: event.target.value })
                    }
                    aria-label="Schwelle"
                    aria-invalid={thresholdInvalid}
                    placeholder="z. B. 150"
                  />
                  {form.threshold.trim() === "" ? (
                    <small className="pine-field-hint">
                      Erforderlich: Zahl größer als 0.
                    </small>
                  ) : thresholdInvalid ? (
                    <small className="pine-field-hint pine-error-inline">
                      Schwelle muss eine Zahl größer als 0 sein.
                    </small>
                  ) : null}
                </label>
                <p className="pine-muted pine-small">
                  Bewertet wird der Schlusskurs der letzten gelieferten Bar.
                </p>
              </>
            ) : (
              <>
                <label className="pine-field">
                  <span>Pine-Skript</span>
                  <select
                    value={form.pineScriptId}
                    onChange={(event) =>
                      patch({
                        pineScriptId: event.target.value,
                        pineVersion: 0,
                      })
                    }
                    disabled={!scripts.length || saving}
                    aria-label="Pine-Skript"
                  >
                    {!scripts.length && (
                      <option value="">Keine Skripte verfügbar</option>
                    )}
                    {scripts.map((entry) => (
                      <option key={entry.id} value={entry.id}>
                        {entry.name}
                        {entry.archived ? " (archiviert)" : ""}
                      </option>
                    ))}
                  </select>
                </label>
                {scriptDetail &&
                  scriptDetail.script.id === form.pineScriptId && (
                    <label className="pine-field">
                      <span>Skriptversion (Fixierung)</span>
                      <select
                        value={form.pineVersion}
                        onChange={(event) =>
                          patch({ pineVersion: Number(event.target.value) })
                        }
                        disabled={saving}
                        aria-label="Pine-Skriptversion"
                      >
                        {form.pineVersion === 0 && (
                          <option value={0}>
                            Version wählen (nicht in letzten 50 gelistet)
                          </option>
                        )}
                        {scriptDetail.versions.map((version) => (
                          <option key={version.version} value={version.version}>
                            V{version.version}
                            {version.active ? " (aktiv)" : ""} ·{" "}
                            {version.hash.slice(0, 10)}…
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                {scriptError && (
                  <p className="pine-error-inline">{scriptError}</p>
                )}
                <label className="pine-field">
                  <span>Eingaben (optional, JSON)</span>
                  <textarea
                    rows={2}
                    value={form.pineInputsJson}
                    onChange={(event) =>
                      patch({ pineInputsJson: event.target.value })
                    }
                    spellCheck={false}
                    aria-label="Pine-Eingaben"
                    aria-invalid={!pineInputsState.ok}
                    placeholder='{"RSI-Laenge": 14}'
                  />
                  {!pineInputsState.ok ? (
                    <small className="pine-field-hint pine-error-inline">
                      {pineInputsState.error}
                    </small>
                  ) : Object.keys(pineInputsState.value).length > 0 ? (
                    <small className="pine-field-hint">
                      {Object.keys(pineInputsState.value).length} Override(s)
                      gültig.
                    </small>
                  ) : (
                    <small className="pine-field-hint">
                      Leer oder {"{}"} nutzt die Standardwerte des Skripts.
                      Beispiel: {'{"RSI-Laenge": 14}'}
                    </small>
                  )}
                </label>
                <p className="pine-muted pine-small">
                  Nutzt <code>alert()</code>/<code>alertcondition()</code> bei
                  Kerzenschluss; Version und Prüfsumme sind gebunden.
                </p>
              </>
            )}

            <div className="pine-field-row">
              {effectiveKind === "price" && (
                <label className="pine-field pine-grow">
                  <span>Auswertung</span>
                  <select
                    value={form.evaluation}
                    onChange={(event) =>
                      patch({
                        evaluation: event.target.value as AlertEvaluation,
                      })
                    }
                    aria-label="Auswertung"
                  >
                    <option value="bar_close">Kerzenschluss</option>
                    <option value="intrabar">Intrabar (letzter Barkurs)</option>
                  </select>
                </label>
              )}
              <label className="pine-field pine-grow">
                <span>Session</span>
                <select
                  value={effectiveChecker === "browser" ? "any" : form.session}
                  onChange={(event) =>
                    patch({ session: event.target.value as AlertSession })
                  }
                  disabled={effectiveChecker === "browser"}
                  aria-label="Session"
                >
                  <option
                    value="any"
                    title="Kein Sessionfilter: Es gilt die Session des Markt-Feeds."
                  >
                    Session laut Feed
                  </option>
                  <option value="regular">Regular Session</option>
                  <option value="extended">Extended Session</option>
                </select>
              </label>
            </div>
            {effectiveChecker === "companion" && form.session !== "any" && (
              <p className="pine-muted pine-small">
                Sessionfilter gilt nur für Serverregeln und benötigt{" "}
                <code>ALERT_SESSION_TIMEZONE</code>.
              </p>
            )}
            <div className="pine-field-row">
              <label className="pine-field pine-grow">
                <span>Wiederholung</span>
                <select
                  value={form.repeat}
                  onChange={(event) =>
                    patch({ repeat: event.target.value as AlertRepeat })
                  }
                  aria-label="Wiederholung"
                >
                  <option value="once">Einmal</option>
                  <option value="cooldown">Mit Ruhezeit</option>
                  <option value="every">Jedes Signal</option>
                </select>
              </label>
              {form.repeat === "cooldown" && (
                <label className="pine-field">
                  <span>Ruhezeit (Min.)</span>
                  <input
                    type="number"
                    min="1"
                    max="43200"
                    step="1"
                    value={form.cooldownMinutes}
                    onChange={(event) =>
                      patch({ cooldownMinutes: event.target.value })
                    }
                    aria-label="Ruhezeit Minuten"
                    aria-invalid={cooldownInvalid}
                  />
                  {cooldownInvalid && (
                    <small className="pine-field-hint pine-error-inline">
                      Ganze Zahl von 1 bis 43200.
                    </small>
                  )}
                </label>
              )}
            </div>
            <div className="pine-field-row">
              <label className="pine-field pine-grow">
                <span>Kanal</span>
                <select
                  value={
                    channelChoices.some(
                      (choice) => choice.value === form.channelType,
                    )
                      ? form.channelType
                      : "inapp"
                  }
                  onChange={(event) =>
                    patch({
                      channelType: event.target.value as AlertChannelType,
                    })
                  }
                  aria-label="Kanal"
                >
                  {channelChoices.map((choice) => (
                    <option key={choice.value} value={choice.value}>
                      {choice.label}
                    </option>
                  ))}
                </select>
              </label>
              <label className="pine-check pine-check-compact">
                <input
                  type="checkbox"
                  checked={form.enabled}
                  onChange={(event) => patch({ enabled: event.target.checked })}
                />
                <span>Aktiv</span>
              </label>
            </div>
            {form.channelType === "webhook" &&
              effectiveChecker === "companion" && (
                <label className="pine-field">
                  <span>Webhook-URL (HTTPS)</span>
                  <input
                    type="url"
                    value={form.webhookUrl}
                    onChange={(event) =>
                      patch({ webhookUrl: event.target.value })
                    }
                    placeholder="https://alerts.example.com/tapebell"
                    aria-label="Webhook-URL"
                    aria-invalid={Boolean(
                      webhookError && form.webhookUrl.trim(),
                    )}
                  />
                  <small
                    className={`pine-field-hint ${
                      webhookError && form.webhookUrl.trim()
                        ? "pine-error-inline"
                        : ""
                    }`}
                  >
                    {webhookError && form.webhookUrl.trim()
                      ? webhookError
                      : "HTTPS-URL ohne Zugangsdaten, z. B. https://alerts.example.com/tapebell"}
                  </small>
                </label>
              )}
            {effectiveChecker === "browser" &&
              form.channelType === "browser" && (
                <p
                  className={`pine-muted pine-small ${permission === "denied" ? "pine-error-inline" : ""}`}
                >
                  Browser-Hinweise:{" "}
                  {permission === "granted"
                    ? "erlaubt"
                    : permission === "denied"
                      ? "blockiert – Benachrichtigungen im Browser für diese Seite erlauben; bis dahin erscheinen Auslösungen nur im Verlauf"
                      : permission === "unsupported"
                        ? notificationTooltip(permission)
                        : "noch nicht erteilt – der Browser fragt beim Speichern"}
                </p>
              )}
            {saveError && (
              <div className="pine-error-box" role="alert">
                <span>{saveError}</span>
              </div>
            )}
            {saveMessage && (
              <p className="pine-status" role="status">
                {saveMessage}
              </p>
            )}
            <div className="pine-actions pine-actions-wrap">
              <Button
                onClick={() => void submit()}
                disabled={saving}
                className="primary"
              >
                {saving
                  ? "Speichert …"
                  : editing
                    ? "Änderung speichern"
                    : effectiveChecker === "companion"
                      ? "Serverregel speichern"
                      : "Browserregel speichern"}
              </Button>
              {editing && (
                <Button onClick={() => resetForm()} disabled={saving}>
                  Abbrechen
                </Button>
              )}
            </div>
            <p className="pine-muted pine-small">
              {effectiveChecker === "companion"
                ? "Wird nach dem Speichern auf dem Server aktiv."
                : "Prüft alle 15 Sekunden, solange der Tab sichtbar ist."}
            </p>
          </div>
        </aside>

        <div className="pine-alert-main">
          <section className="pine-panel pine-alert-lists">
            <div className="pine-alert-list-scroll">
              {serverError && (
                <div className="pine-banner pine-banner-error" role="alert">
                  <span>{serverError}</span>
                  <Button onClick={() => void refreshServer()}>
                    <RefreshCw />
                    Erneut laden
                  </Button>
                </div>
              )}
              <section className="pine-result-section">
                <header className="pine-panel-head">
                  <h2>
                    Dauerhafte Alarme{" "}
                    {serverLoading ? "…" : `(${serverAlerts.length})`}
                  </h2>
                  <Button
                    onClick={() => void refreshServer()}
                    disabled={refreshingRef.current}
                  >
                    <RefreshCw />
                    Aktualisieren
                  </Button>
                </header>
                {!serverAlerts.length && !serverLoading && (
                  <p className="pine-muted">
                    Noch keine Serverregeln. Neue Regeln werden rechts angelegt
                    und erst nach bestätigtem Speichern aktiv.
                  </p>
                )}
                <div className="pine-alert-cards">
                  {serverAlerts.map((alert) => {
                    const rule = alert.rule;
                    const overdue =
                      alert.enabled &&
                      alert.lastCheck !== null &&
                      server !== null &&
                      server.serverTime - alert.lastCheck > 120;
                    return (
                      <article
                        key={alert.id}
                        title={`Regel-ID: ${alert.id}`}
                        className={`pine-alert-card ${alert.enabled ? "" : "pine-alert-off"}`}
                      >
                        <header className="pine-alert-card-head">
                          <div>
                            <strong>{rule?.name ?? alert.name}</strong>
                            <div className="pine-badge-row">
                              <span className="pine-tag pine-tag-server">
                                serverseitig
                              </span>
                              <span
                                className={`pine-tag ${alert.enabled ? "pine-tag-ok" : ""}`}
                              >
                                {alert.enabled ? "aktiv" : "pausiert"}
                              </span>
                              <span className="pine-tag">
                                Rev. {alert.revision}
                              </span>
                              {rule?.kind === "pine" && (
                                <span className="pine-tag pine-tag-strategy">
                                  Pine
                                </span>
                              )}
                            </div>
                          </div>
                          <div className="pine-actions">
                            <Button
                              onClick={() => editServer(alert)}
                              disabled={!rule || saving}
                            >
                              <Pencil />
                              Bearbeiten
                            </Button>
                            <Button
                              onClick={() => void toggleServer(alert)}
                              disabled={!rule || saving}
                            >
                              {alert.enabled ? <BellOff /> : <Bell />}
                              {alert.enabled ? "Pausieren" : "Aktivieren"}
                            </Button>
                          </div>
                        </header>
                        {rule ? (
                          <>
                            <p className="pine-alert-condition">
                              {ruleSummary(rule, scriptNames)}
                            </p>
                            <dl className="pine-alert-facts">
                              <div>
                                <dt>Auswertung</dt>
                                <dd>
                                  {evaluationText(rule.evaluation)} ·{" "}
                                  {sessionText(rule.session)}
                                </dd>
                              </div>
                              <div>
                                <dt>Wiederholung</dt>
                                <dd>{repeatText(rule)}</dd>
                              </div>
                              <div>
                                <dt>Kanal</dt>
                                <dd>{channelText(rule.channel)}</dd>
                              </div>
                              <div>
                                <dt>Letzte Prüfung</dt>
                                <dd>
                                  {alert.lastCheck !== null
                                    ? `${formatDateTime(alert.lastCheck * 1000, p.locale, p.zone)} · ${alert.lastStatus ?? "—"}`
                                    : "noch nicht geprüft"}
                                  {overdue && (
                                    <span className="pine-error-inline">
                                      {" "}
                                      · Prüfung überfällig
                                    </span>
                                  )}
                                </dd>
                              </div>
                              <div>
                                <dt>Letzte Auslösung</dt>
                                <dd>
                                  {alert.lastTriggeredAt !== null
                                    ? formatDateTime(
                                        alert.lastTriggeredAt * 1000,
                                        p.locale,
                                        p.zone,
                                      )
                                    : "noch keine"}
                                  {alert.lastValue !== null
                                    ? ` · Wert ${formatPriceOrNumber(alert.lastValue, p.locale)}`
                                    : ""}
                                </dd>
                              </div>
                              {alert.lastError && (
                                <div>
                                  <dt>Letzter Fehler</dt>
                                  <dd className="pine-error-inline">
                                    {alert.lastError}
                                  </dd>
                                </div>
                              )}
                            </dl>
                          </>
                        ) : (
                          <p className="pine-error-inline">
                            Regelinhalt ist beschädigt.
                          </p>
                        )}
                      </article>
                    );
                  })}
                </div>
              </section>

              <section className="pine-result-section">
                <header className="pine-panel-head">
                  <h2>Browser-Alarme ({localAlerts.length})</h2>
                  <div className="pine-actions">
                    {permission === "default" && (
                      <Button
                        onClick={() => void ensureNotificationPermission()}
                      >
                        <Bell />
                        Browser-Hinweise erlauben
                      </Button>
                    )}
                    <span
                      className={`pine-tag ${permission === "denied" ? "pine-tag-warn" : permission === "granted" ? "pine-tag-ok" : ""}`}
                      title={notificationTooltip(permission)}
                    >
                      {notificationBadgeText(permission)}
                    </span>
                  </div>
                </header>
                <p className="pine-muted pine-small">
                  Nur im offenen Tab; Auslösungen bleiben im Verlauf sichtbar. Serverregeln laufen unabhängig davon.
                </p>
                {permission === "unsupported" && <p role="status">{notificationTooltip(permission)}</p>}
                {permission === "denied" && (
                  <p
                    className="pine-alert-hint"
                    role="status"
                    title={notificationTooltip(permission)}
                  >
                    Browser-Hinweise sind blockiert. Erlaube Benachrichtigungen
                    in den Browser-Einstellungen für diese Seite – bis dahin
                    bleiben Auslösungen im Verlauf sichtbar.
                  </p>
                )}
                {browserNote && <p className="pine-status">{browserNote}</p>}
                {!localAlerts.length && (
                  <p className="pine-muted">
                    Noch keine Browserregeln. Rechts „Browser (nur offener Tab)“
                    wählen und eine Preisregel speichern.
                  </p>
                )}
                <div className="pine-alert-cards">
                  {localAlerts.map((alert) => (
                    <article
                      key={alert.id}
                      title={`Regel-ID: ${alert.id}`}
                      className={`pine-alert-card ${alert.rule.enabled ? "" : "pine-alert-off"}`}
                    >
                      <header className="pine-alert-card-head">
                        <div>
                          <strong>{alert.rule.name}</strong>
                          <div className="pine-badge-row">
                            <span className="pine-tag pine-tag-browser">
                              nur offener Tab · Browser
                            </span>
                            <span
                              className={`pine-tag ${alert.rule.enabled ? "pine-tag-ok" : ""}`}
                            >
                              {alert.rule.enabled ? "aktiv" : "pausiert"}
                            </span>
                          </div>
                        </div>
                        <div className="pine-actions">
                          <Button onClick={() => editLocal(alert)}>
                            <Pencil />
                            Bearbeiten
                          </Button>
                          <Button onClick={() => toggleLocal(alert)}>
                            {alert.rule.enabled ? <BellOff /> : <Bell />}
                            {alert.rule.enabled ? "Pausieren" : "Aktivieren"}
                          </Button>
                          <Button
                            onClick={() => removeLocal(alert)}
                            className="danger"
                          >
                            <Trash2 />
                            Entfernen
                          </Button>
                        </div>
                      </header>
                      <p className="pine-alert-condition">
                        {ruleSummary(alert.rule, scriptNames)}
                      </p>
                      <dl className="pine-alert-facts">
                        <div>
                          <dt>Auswertung</dt>
                          <dd>
                            {evaluationText(alert.rule.evaluation)} · Preise aus
                            Markt-API
                          </dd>
                        </div>
                        <div>
                          <dt>Wiederholung</dt>
                          <dd>{repeatText(alert.rule)}</dd>
                        </div>
                        <div>
                          <dt>Kanal</dt>
                          <dd>{channelText(alert.rule.channel)}</dd>
                        </div>
                        <div>
                          <dt>Letzte Prüfung</dt>
                          <dd>
                            {alert.lastCheck !== null
                              ? formatDateTime(
                                  alert.lastCheck * 1000,
                                  p.locale,
                                  p.zone,
                                )
                              : "noch nicht geprüft"}
                          </dd>
                        </div>
                        <div>
                          <dt>Letzte Auslösung</dt>
                          <dd>
                            {alert.lastTriggeredAt !== null
                              ? formatDateTime(
                                  alert.lastTriggeredAt,
                                  p.locale,
                                  p.zone,
                                )
                              : "noch keine"}
                          </dd>
                        </div>
                        {alert.lastError && (
                          <div>
                            <dt>Letzter Fehler</dt>
                            <dd className="pine-error-inline">
                              {alert.lastError}
                            </dd>
                          </div>
                        )}
                      </dl>
                    </article>
                  ))}
                </div>
              </section>
            </div>
          </section>

          <aside className="pine-panel pine-alert-history">
            <header className="pine-panel-head">
              <h2>Webhook- &amp; Alarmereignisse ({events.length})</h2>
              <span
                className={`pine-tag ${companionHealthy ? "pine-tag-ok" : companion?.configured ? "pine-tag-warn" : ""}`}
              >
                {!server
                  ? "lädt …"
                  : !companion?.configured
                    ? "Dienst nicht konfiguriert"
                    : companion.lastSeenAt === null
                      ? "kein Kontakt"
                      : companionHealthy
                        ? "Dienst verbunden"
                        : "Dienst nicht erreichbar"}
              </span>
            </header>
            <div className="pine-alert-history-meta">
              <span>
                Webhooks:{" "}
                {server?.webhookConfigured
                  ? "konfiguriert (Hostfreigabe + Signatur)"
                  : "nicht konfiguriert"}
              </span>
              {companion?.configured && companion.lastSeenAt !== null && (
                <span>
                  Letzter Kontakt{" "}
                  {formatDateTime(
                    companion.lastSeenAt * 1000,
                    p.locale,
                    p.zone,
                  )}
                  {companionAge !== null
                    ? ` (${formatAgeSeconds(companionAge)})`
                    : ""}
                  {companion.workerId ? ` · ${companion.workerId}` : ""}
                </span>
              )}
            </div>
            <div className="pine-history-list">
              {!events.length && (
                <p className="pine-muted">
                  Noch keine Auslösungen. Es werden keine Beispielereignisse
                  angezeigt.
                </p>
              )}
              {events.map((event) => (
                <article
                  key={event.key}
                  title={`Ereignis-ID: ${event.key}`}
                  className="pine-event-card"
                >
                  <header>
                    <strong>{event.name}</strong>
                    <span
                      className={`pine-tag ${event.source === "Server" ? "pine-tag-server" : "pine-tag-browser"}`}
                    >
                      {event.source === "Server" ? "serverseitig" : "nur Tab"}
                    </span>
                  </header>
                  <time>
                    {formatDateTime(event.occurredAt, p.locale, p.zone)}
                  </time>
                  <p>{event.message}</p>
                  <footer>
                    <span>
                      {event.value !== null
                        ? `Wert ${formatPriceOrNumber(event.value, p.locale)}`
                        : "ohne Wert"}
                    </span>
                    {event.detail && (
                      <span
                        className={event.detailError ? "pine-error-inline" : ""}
                      >
                        {event.detail}
                      </span>
                    )}
                  </footer>
                </article>
              ))}
            </div>
          </aside>
        </div>
      </div>
    </div>
  );
}

function formatPriceOrNumber(value: number, locale: string): string {
  return Math.abs(value) >= 1
    ? formatNumber(value, 4, locale)
    : formatNumber(value, 6, locale);
}
