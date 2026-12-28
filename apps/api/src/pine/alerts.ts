import type { Context } from "../context";
import type { PreparedStatement } from "../database";
import {
  companionStatus,
  fail,
  json,
  nowSec,
  parseJsonObject,
  readJsonBody,
  sha256Hex,
} from "./http";
import {
  asFiniteNumber,
  asInteger,
  asString,
  isRecord,
  parseRule,
  type AlertRow,
  type AlertRule,
} from "./types";

const MAX_ALERT_BODY = 64_000;
const MAX_CHECK_BODY = 256_000;
const MAX_LEASE_BODY = 16_000;
const MAX_COMPANION_LIMIT = 50;
const MAX_DELIVERY_ATTEMPTS = 3;
const LEASE_SECONDS = 180;

function parseJson<T>(text: string | null, fallback: T): T {
  if (!text) return fallback;
  try {
    return JSON.parse(text) as T;
  } catch {
    return fallback;
  }
}

function serializeAlert(row: AlertRow) {
  const rule = parseJson<AlertRule | null>(row.rule, null);
  const state = parseJson<Record<string, unknown>>(row.state, {});
  return {
    id: row.id,
    revision: row.revision,
    name: row.name,
    kind: row.kind,
    checker: "companion",
    enabled: row.enabled === 1,
    rule,
    lastCheck: row.last_check,
    lastStatus: row.last_status,
    lastError: row.last_error,
    lastTriggeredAt: row.last_triggered_at,
    lastValue: row.last_value,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    state,
  };
}

async function fetchAlert(ctx: Context, id: string): Promise<AlertRow | null> {
  return ctx.db
    .prepare("SELECT * FROM alerts WHERE owner=? AND id=?")
    .bind(ctx.owner, id)
    .first<AlertRow>();
}

async function profileExists(ctx: Context): Promise<boolean> {
  const row = await ctx.db
    .prepare("SELECT 1 AS present FROM profiles WHERE owner=?")
    .bind(ctx.owner)
    .first<{ present: number }>();
  return row?.present === 1;
}

export async function listAlerts(ctx: Context): Promise<Response> {
  const alertRows = await ctx.db
    .prepare(
      "SELECT * FROM alerts WHERE owner=? ORDER BY updated_at DESC, id ASC LIMIT 200",
    )
    .bind(ctx.owner)
    .all<AlertRow>();
  const alerts = (alertRows.results ?? []).map(serializeAlert);

  const eventRows = await ctx.db
    .prepare(
      `SELECT e.id, e.alert, e.occurred_at, e.status, e.dedupe_key, e.event_type, e.message, e.value, e.rule_revision, a.name AS alert_name
       FROM alert_events e JOIN alerts a ON a.owner=e.owner AND a.id=e.alert
       WHERE e.owner=? ORDER BY e.occurred_at DESC LIMIT 100`,
    )
    .bind(ctx.owner)
    .all<{
      id: string;
      alert: string;
      occurred_at: number;
      status: string;
      dedupe_key: string | null;
      event_type: string | null;
      message: string | null;
      value: number | null;
      rule_revision: number | null;
      alert_name: string;
    }>();

  const deliveryRows = await ctx.db
    .prepare(
      `SELECT owner, alert, event, id, channel, status, attempts, http_status, error, created_at, attempted_at
       FROM alert_deliveries WHERE owner=? ORDER BY created_at DESC LIMIT 400`,
    )
    .bind(ctx.owner)
    .all<{
      owner: string;
      alert: string;
      event: string;
      id: string;
      channel: string;
      status: string;
      attempts: number;
      http_status: number | null;
      error: string | null;
      created_at: number;
      attempted_at: number | null;
    }>();

  const deliveriesByEvent = new Map<string, unknown[]>();
  for (const delivery of deliveryRows.results ?? []) {
    const key = `${delivery.alert}|${delivery.event}`;
    const list = deliveriesByEvent.get(key) ?? [];
    list.push({
      id: delivery.id,
      channel: delivery.channel,
      status: delivery.status,
      attempts: delivery.attempts,
      httpStatus: delivery.http_status,
      error: delivery.error,
      createdAt: delivery.created_at,
      attemptedAt: delivery.attempted_at,
    });
    deliveriesByEvent.set(key, list);
  }

  const events = (eventRows.results ?? []).map((event) => ({
    id: event.id,
    alertId: event.alert,
    alertName: event.alert_name,
    occurredAt: event.occurred_at,
    status: event.status,
    type: event.event_type,
    message: event.message,
    value: event.value,
    ruleRevision: event.rule_revision,
    deliveries: deliveriesByEvent.get(`${event.alert}|${event.id}`) ?? [],
  }));

  const status = await companionStatus(ctx.db);
  return json({
    alerts,
    events,
    companion: {
      ...status,
      configured: Boolean(
        ctx.env.PINE_SERVICE_TOKEN && ctx.env.PINE_SERVICE_TOKEN.length >= 32,
      ),
    },
    webhookConfigured: Boolean(
      ctx.env.PINE_SERVICE_TOKEN &&
      ctx.env.PINE_SERVICE_TOKEN.length >= 32 &&
      ctx.env.PINE_WEBHOOK_HOSTS?.split(",").some((host) => host.trim()),
    ),
    serverTime: nowSec(),
  });
}

export async function saveAlert(
  ctx: Context,
  idFromPath?: string,
): Promise<Response> {
  const body = await readJsonBody(ctx.request, MAX_ALERT_BODY);
  if (!body.ok) return body.response;
  if (!isRecord(body.data)) return fail("invalid", 400, "Alarmdaten fehlen.");
  const idFromBody = asString(body.data.id, 80);
  const id = idFromPath ?? idFromBody ?? null;
  const parsed = parseRule(body.data.rule, ctx.env.PINE_WEBHOOK_HOSTS);
  if (!parsed.ok) return fail("invalid", 400, parsed.message);
  const rule = parsed.value;

  if (rule.kind === "pine" && rule.condition.type === "pine") {
    const versionRow = await ctx.db
      .prepare(
        "SELECT source FROM script_versions WHERE owner=? AND script=? AND version=?",
      )
      .bind(ctx.owner, rule.condition.scriptId, rule.condition.scriptVersion)
      .first<{ source: string }>();
    if (!versionRow)
      return fail(
        "invalid",
        400,
        "Gebundenes Pine-Skript wurde nicht gefunden.",
      );
    const hash = await sha256Hex(versionRow.source);
    if (hash !== rule.condition.scriptHash) {
      return fail(
        "invalid",
        400,
        "Pine-Skriptversion wurde geändert. Alarm bitte neu anlegen.",
      );
    }
  }

  const now = nowSec();
  const ruleText = JSON.stringify(rule);
  if (id) {
    const existing = await fetchAlert(ctx, id);
    if (!existing) return fail("not_found", 404, "Alarm nicht gefunden.");
    // Regeländerung: Revision erhöhen, Prüfstand zurücksetzen und offene
    // Zustellungen der alten Revision endgültig verwerfen (kein Versand an ein
    // neues Webhook-Ziel für ein altes Ereignis).
    await ctx.db.batch([
      ctx.db
        .prepare(
          `UPDATE alerts SET revision=revision+1, rule=?, name=?, kind=?, enabled=?, checker='companion',
            last_check=NULL, last_status=NULL, last_error=NULL, last_triggered_at=NULL, last_bar_time=NULL,
            last_value=NULL, state='{}', next_check_at=NULL, locked_until=NULL, lock_owner=NULL, updated_at=?
           WHERE owner=? AND id=?`,
        )
        .bind(
          ruleText,
          rule.name,
          rule.kind,
          rule.enabled ? 1 : 0,
          now,
          ctx.owner,
          id,
        ),
      ctx.db
        .prepare(
          `UPDATE alert_deliveries
           SET status='failed', attempts=?, error=?, attempted_at=COALESCE(attempted_at, ?),
               locked_until=NULL, lock_owner=NULL
           WHERE owner=? AND alert=? AND status IN ('pending','failed') AND attempts < ?`,
        )
        .bind(
          MAX_DELIVERY_ATTEMPTS,
          "Regel geändert oder pausiert – Zustellung verworfen.",
          now,
          ctx.owner,
          id,
          MAX_DELIVERY_ATTEMPTS,
        ),
    ]);
    const updated = await fetchAlert(ctx, id);
    return updated
      ? json({ alert: serializeAlert(updated) })
      : fail("unavailable", 503);
  }

  if (!(await profileExists(ctx))) {
    return fail(
      "conflict",
      409,
      "Profil zuerst synchronisieren, bevor Alarme gespeichert werden.",
    );
  }
  const newId = crypto.randomUUID();
  await ctx.db
    .prepare(
      `INSERT INTO alerts(owner, id, revision, rule, last_check, name, kind, checker, enabled, state, created_at, updated_at)
       VALUES(?, ?, 1, ?, NULL, ?, ?, 'companion', ?, '{}', ?, ?)`,
    )
    .bind(
      ctx.owner,
      newId,
      ruleText,
      rule.name,
      rule.kind,
      rule.enabled ? 1 : 0,
      now,
      now,
    )
    .run();
  const created = await fetchAlert(ctx, newId);
  return created
    ? json({ alert: serializeAlert(created) }, 201)
    : fail("unavailable", 503);
}

interface LeaseBody {
  workerId: string;
  version?: string;
  limit: number;
  monitoringIntervalMs?: number;
}

function parseLeaseBody(raw: unknown): LeaseBody | null {
  if (!isRecord(raw)) return null;
  const workerId = asString(raw.workerId, 80);
  if (!workerId) return null;
  const version =
    raw.version === undefined
      ? undefined
      : (asString(raw.version, 40) ?? undefined);
  const limit =
    raw.limit === undefined ? 20 : asInteger(raw.limit, 1, MAX_COMPANION_LIMIT);
  if (!limit) return null;
  const monitoringIntervalMs =
    raw.monitoringIntervalMs === undefined
      ? undefined
      : (asInteger(raw.monitoringIntervalMs, 5_000, 3_600_000) ?? undefined);
  return { workerId, version, limit, monitoringIntervalMs };
}

async function companionLease(ctx: Context): Promise<Response> {
  const body = await readJsonBody(ctx.request, MAX_LEASE_BODY);
  if (!body.ok) return body.response;
  const input = parseLeaseBody(body.data);
  if (!input) return fail("invalid", 400, "Lease-Anfrage ungültig.");
  const now = nowSec();
  const lockUntil = now + LEASE_SECONDS;

  await ctx.db
    .prepare(
      `INSERT INTO pine_companion(id, worker_id, version, last_seen_at, last_error, monitoring_interval_ms)
       VALUES(1, ?, ?, ?, NULL, ?)
       ON CONFLICT(id) DO UPDATE SET worker_id=excluded.worker_id, version=excluded.version,
         last_seen_at=excluded.last_seen_at, last_error=NULL, monitoring_interval_ms=excluded.monitoring_interval_ms`,
    )
    .bind(
      input.workerId,
      input.version ?? null,
      now,
      input.monitoringIntervalMs ?? null,
    )
    .run();

  const candidates = await ctx.db
    .prepare(
      `SELECT * FROM alerts WHERE owner=? AND enabled=1 AND checker='companion'
       AND (locked_until IS NULL OR locked_until < ?) AND (next_check_at IS NULL OR next_check_at <= ?)
       ORDER BY COALESCE(last_check, 0) ASC, id ASC LIMIT ?`,
    )
    .bind(ctx.owner, now, now, input.limit)
    .all<AlertRow>();

  const alerts: unknown[] = [];
  for (const candidate of candidates.results ?? []) {
    const lock = await ctx.db
      .prepare(
        `UPDATE alerts SET lock_owner=?, locked_until=? WHERE owner=? AND id=? AND revision=? AND enabled=1
         AND checker='companion' AND (locked_until IS NULL OR locked_until < ?)`,
      )
      .bind(
        input.workerId,
        lockUntil,
        ctx.owner,
        candidate.id,
        candidate.revision,
        now,
      )
      .run();
    if (lock.meta.changes !== 1) continue;
    const savedRule = parseRule(
      parseJson<unknown>(candidate.rule, null),
      ctx.env.PINE_WEBHOOK_HOSTS,
    );
    let script: {
      source: string;
      hash: string;
      version: number;
      verified: boolean;
    } | null = null;
    let scriptError: string | null = null;
    if (
      savedRule.ok &&
      savedRule.value.kind === "pine" &&
      savedRule.value.condition.type === "pine"
    ) {
      const condition = savedRule.value.condition;
      const row = await ctx.db
        .prepare(
          "SELECT source FROM script_versions WHERE owner=? AND script=? AND version=?",
        )
        .bind(ctx.owner, condition.scriptId, condition.scriptVersion)
        .first<{ source: string }>();
      if (!row) {
        scriptError = "Gebundenes Skript wurde nicht gefunden.";
      } else {
        const hash = await sha256Hex(row.source);
        if (hash !== condition.scriptHash) {
          scriptError = "Skript-Hash stimmt nicht mit der Regel überein.";
        } else {
          script = {
            source: row.source,
            hash,
            version: condition.scriptVersion,
            verified: true,
          };
        }
      }
    }
    alerts.push({
      owner: ctx.owner,
      id: candidate.id,
      revision: candidate.revision,
      name: candidate.name,
      rule: savedRule.ok ? savedRule.value : null,
      ruleError: savedRule.ok ? null : savedRule.message,
      state: parseJson<Record<string, unknown>>(candidate.state, {}),
      lastCheck: candidate.last_check,
      script,
      scriptError,
    });
  }

  const deliveryRows = await ctx.db
    .prepare(
      `SELECT d.owner, d.alert, d.event, d.id AS delivery_id, d.attempts, d.status, d.error AS last_error,
              d.attempted_at, a.revision, a.rule, a.name, a.enabled,
              e.occurred_at, e.status AS event_status, e.event_type, e.message, e.value, e.payload, e.dedupe_key
       FROM alert_deliveries d
       JOIN alerts a ON a.owner=d.owner AND a.id=d.alert
       JOIN alert_events e ON e.owner=d.owner AND e.alert=d.alert AND e.id=d.event
       WHERE d.owner=? AND d.channel='webhook' AND d.status IN ('pending','failed') AND d.attempts < ?
         AND a.enabled=1 AND a.checker='companion' AND e.rule_revision=a.revision
         AND (d.locked_until IS NULL OR d.locked_until < ?)
         AND (d.status='pending' OR d.attempted_at IS NULL OR d.attempted_at <= ? - (60 * d.attempts))
       ORDER BY d.created_at ASC LIMIT 20`,
    )
    .bind(ctx.owner, MAX_DELIVERY_ATTEMPTS, now, now)
    .all<{
      owner: string;
      alert: string;
      event: string;
      delivery_id: string;
      attempts: number;
      status: string;
      last_error: string | null;
      attempted_at: number | null;
      revision: number;
      rule: string;
      name: string;
      enabled: number;
      occurred_at: number;
      event_status: string;
      event_type: string | null;
      message: string | null;
      value: number | null;
      payload: string | null;
      dedupe_key: string | null;
    }>();

  const deliveries: unknown[] = [];
  for (const row of deliveryRows.results ?? []) {
    const lock = await ctx.db
      .prepare(
        `UPDATE alert_deliveries SET lock_owner=?, locked_until=?
         WHERE owner=? AND alert=? AND event=? AND id=?
         AND status IN ('pending','failed') AND attempts < ? AND (locked_until IS NULL OR locked_until < ?)
         AND EXISTS (
           SELECT 1 FROM alert_events e JOIN alerts a ON a.owner=e.owner AND a.id=e.alert
           WHERE e.owner=alert_deliveries.owner AND e.alert=alert_deliveries.alert AND e.id=alert_deliveries.event
             AND e.rule_revision=a.revision AND a.enabled=1 AND a.checker='companion'
         )`,
      )
      .bind(
        input.workerId,
        lockUntil,
        ctx.owner,
        row.alert,
        row.event,
        row.delivery_id,
        MAX_DELIVERY_ATTEMPTS,
        now,
      )
      .run();
    if (lock.meta.changes !== 1) continue;
    const savedRule = parseRule(
      parseJson<unknown>(row.rule, null),
      ctx.env.PINE_WEBHOOK_HOSTS,
    );
    deliveries.push({
      owner: ctx.owner,
      alertId: row.alert,
      eventId: row.event,
      deliveryId: row.delivery_id,
      alertRevision: row.revision,
      rule: savedRule.ok ? savedRule.value : null,
      event: {
        id: row.event,
        occurredAt: row.occurred_at,
        status: row.event_status,
        type: row.event_type,
        message: row.message,
        value: row.value,
        payload: parseJson<Record<string, unknown> | null>(row.payload, null),
        dedupeKey: row.dedupe_key,
      },
    });
  }

  return json({ serverTime: now, lockedUntil: lockUntil, alerts, deliveries });
}

interface TriggerCandidate {
  occurredAt: number;
  value: number | null;
  message: string | null;
  dedupeKey: string;
  eventType: string;
  payload: Record<string, unknown> | null;
}

function parseTrigger(raw: unknown): TriggerCandidate | null {
  if (!isRecord(raw)) return null;
  const occurredAt = asInteger(raw.occurredAt, 0, 4_102_444_800);
  const dedupeKey = asString(raw.dedupeKey, 250);
  if (occurredAt === null || !dedupeKey) return null;
  const value = raw.value === undefined ? null : asFiniteNumber(raw.value);
  if (raw.value !== undefined && value === null) return null;
  if (raw.message !== undefined && typeof raw.message !== "string") return null;
  const message =
    typeof raw.message === "string" ? raw.message.slice(0, 500) : null;
  let eventType = "alert";
  if (raw.eventType !== undefined) {
    const parsedType = asString(raw.eventType, 60);
    if (!parsedType) return null;
    eventType = parsedType;
  }
  let payload: Record<string, unknown> | null = null;
  if (raw.payload !== undefined) {
    if (!isRecord(raw.payload)) return null;
    let text = "";
    try {
      text = JSON.stringify(raw.payload);
    } catch {
      return null;
    }
    if (!text || text.length > 8000) return null;
    payload = raw.payload;
  }
  return { occurredAt, value, message, dedupeKey, eventType, payload };
}

async function companionChecks(ctx: Context): Promise<Response> {
  const body = await readJsonBody(ctx.request, MAX_CHECK_BODY);
  if (!body.ok) return body.response;
  if (!isRecord(body.data) || !Array.isArray(body.data.results))
    return fail("invalid", 400, "Prüfergebnisse fehlen.");
  const workerId = asString(body.data.workerId, 80);
  if (!workerId) return fail("invalid", 400, "workerId fehlt.");
  if (body.data.results.length > 100)
    return fail("invalid", 400, "Zu viele Prüfergebnisse.");
  const now = nowSec();
  const lockUntil = now + LEASE_SECONDS;
  const responses: unknown[] = [];

  for (const raw of body.data.results) {
    if (!isRecord(raw)) {
      responses.push({
        owner: ctx.owner,
        applied: false,
        reason: "invalid",
        triggers: [],
      });
      continue;
    }
    const alertId = asString(raw.alertId, 80);
    const revision = asInteger(raw.revision, 1, 1_000_000);
    const checkedAt = asInteger(raw.checkedAt, 0, 4_102_444_800);
    const status = raw.status;
    const base = { owner: ctx.owner, alertId };
    // Der Aufrufer darf niemals einen fremden Eigentümer adressieren.
    if (raw.owner !== undefined && raw.owner !== ctx.owner) {
      responses.push({
        ...base,
        applied: false,
        reason: "owner_mismatch",
        triggers: [],
      });
      continue;
    }
    if (
      !alertId ||
      !revision ||
      checkedAt === null ||
      (status !== "ok" && status !== "no_data" && status !== "error")
    ) {
      responses.push({
        ...base,
        applied: false,
        reason: "invalid",
        triggers: [],
      });
      continue;
    }

    let invalidReason: string | null = null;
    let lastPrice: number | null | undefined = undefined;
    if (raw.lastPrice !== undefined) {
      lastPrice = asFiniteNumber(raw.lastPrice);
      if (lastPrice === null) invalidReason = "invalid";
    }
    let lastValue: number | null | undefined = undefined;
    if (raw.lastValue !== undefined) {
      lastValue = asFiniteNumber(raw.lastValue);
      if (lastValue === null) invalidReason = "invalid";
    }
    let lastBarTime: number | null | undefined = undefined;
    if (raw.lastBarTime !== undefined) {
      lastBarTime = asInteger(raw.lastBarTime, 0, 8_640_000_000_000);
      if (lastBarTime === null) invalidReason = "invalid";
    }
    let nextCheckAt: number | null = null;
    if (raw.nextCheckAt !== undefined && raw.nextCheckAt !== null) {
      const parsedNext = asInteger(raw.nextCheckAt, 0, 4_102_444_800);
      if (parsedNext === null) invalidReason = "invalid";
      else nextCheckAt = parsedNext;
    }
    if (raw.error !== undefined && typeof raw.error !== "string") {
      invalidReason = "invalid";
    }
    const errorText =
      typeof raw.error === "string" ? raw.error.slice(0, 500) : null;

    // State niemals abschneiden: JSON muss vollständig und gültig bleiben.
    let nextState: string | null = null;
    if (raw.state !== undefined) {
      if (!isRecord(raw.state)) {
        invalidReason = "invalid_state";
      } else {
        let serialized = "";
        try {
          serialized = JSON.stringify(raw.state);
        } catch {
          invalidReason = "invalid_state";
        }
        if (!invalidReason) {
          if (!serialized || serialized.length > 16_000) {
            invalidReason = "invalid_state";
          } else {
            nextState = serialized;
          }
        }
      }
    }

    let triggers: TriggerCandidate[] | null = [];
    if (raw.triggers !== undefined) {
      if (!Array.isArray(raw.triggers) || raw.triggers.length > 20) {
        triggers = null;
      } else {
        for (const item of raw.triggers) {
          const trigger = parseTrigger(item);
          if (!trigger) {
            triggers = null;
            break;
          }
          triggers.push(trigger);
        }
      }
    }
    if (!triggers) invalidReason = invalidReason ?? "invalid";
    if (invalidReason || !triggers) {
      responses.push({
        ...base,
        applied: false,
        reason: invalidReason ?? "invalid",
        triggers: [],
      });
      continue;
    }

    const row = await ctx.db
      .prepare("SELECT * FROM alerts WHERE owner=? AND id=?")
      .bind(ctx.owner, alertId)
      .first<AlertRow>();
    if (!row || row.revision !== revision || row.checker !== "companion") {
      responses.push({
        ...base,
        applied: false,
        reason: "stale",
        triggers: [],
      });
      continue;
    }
    if (row.enabled !== 1) {
      responses.push({
        ...base,
        applied: false,
        reason: "inactive",
        triggers: [],
      });
      continue;
    }
    if (
      row.lock_owner !== workerId ||
      row.locked_until === null ||
      row.locked_until <= now
    ) {
      responses.push({
        ...base,
        applied: false,
        reason: "lease_invalid",
        triggers: [],
      });
      continue;
    }
    const savedRule = parseRule(
      parseJson<unknown>(row.rule, null),
      ctx.env.PINE_WEBHOOK_HOSTS,
    );
    if (triggers.length > 0 && !savedRule.ok) {
      responses.push({
        ...base,
        applied: false,
        reason: "invalid_rule",
        triggers: [],
      });
      continue;
    }
    const needsWebhook =
      savedRule.ok && savedRule.value.channel.type === "webhook";

    const statements: PreparedStatement[] = [];
    const plan: Array<{
      trigger: TriggerCandidate;
      eventId: string;
      eventIndex: number;
      deliveryId: string | null;
      deliveryIndex: number | null;
    }> = [];
    let maxTriggeredAt = 0;
    for (const trigger of triggers) {
      const eventId = crypto.randomUUID();
      maxTriggeredAt = Math.max(maxTriggeredAt, trigger.occurredAt);
      statements.push(
        ctx.db
          .prepare(
            `INSERT INTO alert_events(owner, alert, id, occurred_at, status, dedupe_key, event_type, message, value, payload, rule_revision, created_at)
             SELECT ?, ?, ?, ?, 'triggered', ?, ?, ?, ?, ?, ?, ?
             WHERE EXISTS (
               SELECT 1 FROM alerts a
               WHERE a.owner=? AND a.id=? AND a.revision=? AND a.enabled=1 AND a.checker='companion'
                 AND a.lock_owner=? AND a.locked_until>?
             )
             ON CONFLICT DO NOTHING`,
          )
          .bind(
            ctx.owner,
            alertId,
            eventId,
            trigger.occurredAt,
            trigger.dedupeKey,
            trigger.eventType,
            trigger.message,
            trigger.value,
            trigger.payload ? JSON.stringify(trigger.payload) : null,
            revision,
            now,
            ctx.owner,
            alertId,
            revision,
            workerId,
            now,
          ),
      );
      const eventIndex = statements.length - 1;
      let deliveryId: string | null = null;
      let deliveryIndex: number | null = null;
      if (needsWebhook) {
        deliveryId = crypto.randomUUID();
        statements.push(
          ctx.db
            .prepare(
              `INSERT INTO alert_deliveries(owner, alert, event, id, channel, status, attempts, created_at, locked_until, lock_owner)
               SELECT ?, ?, ?, ?, 'webhook', 'pending', 0, ?, ?, ?
               WHERE EXISTS (
                 SELECT 1 FROM alert_events e WHERE e.owner=? AND e.alert=? AND e.id=?
               )`,
            )
            .bind(
              ctx.owner,
              alertId,
              eventId,
              deliveryId,
              now,
              lockUntil,
              workerId,
              ctx.owner,
              alertId,
              eventId,
            ),
        );
        deliveryIndex = statements.length - 1;
      }
      plan.push({ trigger, eventId, eventIndex, deliveryId, deliveryIndex });
    }

    const effectiveStatus = errorText ? "error" : status;
    statements.push(
      ctx.db
        .prepare(
          `UPDATE alerts SET last_check=?, last_status=?, last_error=?, last_value=?, last_bar_time=?,
            last_triggered_at=CASE WHEN CAST(? AS BIGINT)>0 THEN GREATEST(COALESCE(last_triggered_at, 0), ?) ELSE last_triggered_at END,
            state=COALESCE(?, state), next_check_at=?, locked_until=NULL, lock_owner=NULL
           WHERE owner=? AND id=? AND revision=? AND enabled=1 AND checker='companion'
             AND lock_owner=? AND locked_until>?`,
        )
        .bind(
          checkedAt,
          effectiveStatus,
          errorText,
          lastValue ?? lastPrice ?? row.last_value,
          lastBarTime ?? row.last_bar_time,
          maxTriggeredAt,
          maxTriggeredAt,
          nextState,
          nextCheckAt,
          ctx.owner,
          alertId,
          revision,
          workerId,
          now,
        ),
    );
    const updateIndex = statements.length - 1;

    let results;
    try {
      results = await ctx.db.batch(statements);
    } catch {
      responses.push({
        ...base,
        applied: false,
        reason: "write_failed",
        triggers: [],
      });
      continue;
    }
    const applied = results[updateIndex]?.meta.changes === 1;
    const triggerResponses = plan.map((entry) => {
      if (!applied) {
        return {
          dedupeKey: entry.trigger.dedupeKey,
          accepted: false,
          reason: "lease_invalid",
        };
      }
      const eventCreated = results[entry.eventIndex]?.meta.changes === 1;
      if (!eventCreated) {
        return {
          dedupeKey: entry.trigger.dedupeKey,
          accepted: false,
          reason: "duplicate",
        };
      }
      const deliveryCreated =
        entry.deliveryIndex !== null &&
        results[entry.deliveryIndex]?.meta.changes === 1;
      return {
        dedupeKey: entry.trigger.dedupeKey,
        accepted: true,
        eventId: entry.eventId,
        deliveryId:
          entry.deliveryId && deliveryCreated ? entry.deliveryId : null,
      };
    });
    responses.push({
      ...base,
      applied,
      reason: applied ? null : "lease_invalid",
      triggers: triggerResponses,
    });
  }

  await ctx.db
    .prepare("UPDATE pine_companion SET last_seen_at=? WHERE id=1")
    .bind(now)
    .run();
  return json({ applied: true, results: responses });
}

async function companionDeliveries(ctx: Context): Promise<Response> {
  const body = await readJsonBody(ctx.request, 64_000);
  if (!body.ok) return body.response;
  if (!isRecord(body.data) || !Array.isArray(body.data.results))
    return fail("invalid", 400, "Zustellergebnisse fehlen.");
  const workerId = asString(body.data.workerId, 80);
  if (!workerId) return fail("invalid", 400, "workerId fehlt.");
  if (body.data.results.length > 100)
    return fail("invalid", 400, "Zu viele Zustellergebnisse.");
  const now = nowSec();
  const responses: unknown[] = [];

  for (const raw of body.data.results) {
    if (!isRecord(raw)) {
      responses.push({
        owner: ctx.owner,
        applied: false,
        reason: "invalid",
      });
      continue;
    }
    const alertId = asString(raw.alertId, 80);
    const eventId = asString(raw.eventId, 80);
    const deliveryId = asString(raw.deliveryId, 80);
    const status = raw.status;
    const attemptedAt = asInteger(raw.attemptedAt, 0, 4_102_444_800);
    const base = {
      owner: ctx.owner,
      alertId: alertId ?? undefined,
      eventId: eventId ?? undefined,
      deliveryId: deliveryId ?? undefined,
    };
    if (raw.owner !== undefined && raw.owner !== ctx.owner) {
      responses.push({ ...base, applied: false, reason: "owner_mismatch" });
      continue;
    }
    if (
      !alertId ||
      !eventId ||
      !deliveryId ||
      (status !== "sent" && status !== "failed") ||
      attemptedAt === null
    ) {
      responses.push({ ...base, applied: false, reason: "invalid" });
      continue;
    }
    const httpStatus =
      raw.httpStatus === undefined || raw.httpStatus === null
        ? null
        : asInteger(raw.httpStatus, 100, 599);
    if (
      raw.httpStatus !== undefined &&
      raw.httpStatus !== null &&
      httpStatus === null
    ) {
      responses.push({ ...base, applied: false, reason: "invalid" });
      continue;
    }
    if (raw.error !== undefined && typeof raw.error !== "string") {
      responses.push({ ...base, applied: false, reason: "invalid" });
      continue;
    }
    const error =
      typeof raw.error === "string" ? raw.error.slice(0, 500) : null;
    let update;
    try {
      update = await ctx.db
        .prepare(
          `UPDATE alert_deliveries
           SET status=?, attempts=attempts+1, http_status=?, error=?, attempted_at=?,
               locked_until=NULL, lock_owner=NULL
           WHERE owner=? AND alert=? AND event=? AND id=?
             AND status IN ('pending','failed') AND attempts < ?
             AND lock_owner=? AND locked_until>?
             AND EXISTS (
               SELECT 1 FROM alert_events e JOIN alerts a ON a.owner=e.owner AND a.id=e.alert
               WHERE e.owner=alert_deliveries.owner AND e.alert=alert_deliveries.alert AND e.id=alert_deliveries.event
                 AND e.rule_revision=a.revision AND a.enabled=1 AND a.checker='companion'
             )`,
        )
        .bind(
          status,
          httpStatus,
          status === "sent" ? null : (error ?? "Zustellung fehlgeschlagen."),
          attemptedAt,
          ctx.owner,
          alertId,
          eventId,
          deliveryId,
          MAX_DELIVERY_ATTEMPTS,
          workerId,
          now,
        )
        .run();
    } catch {
      responses.push({ ...base, applied: false, reason: "write_failed" });
      continue;
    }
    responses.push({
      ...base,
      applied: update.meta.changes === 1,
      reason: update.meta.changes === 1 ? null : "lease_invalid",
    });
  }

  await ctx.db
    .prepare("UPDATE pine_companion SET last_seen_at=? WHERE id=1")
    .bind(now)
    .run();
  return json({ applied: true, results: responses });
}

export async function companionHandler(
  ctx: Context,
  action: string,
): Promise<Response> {
  if (ctx.request.method !== "POST")
    return fail("invalid", 405, "POST erwartet.");
  if (action === "lease") return companionLease(ctx);
  if (action === "checks") return companionChecks(ctx);
  if (action === "deliveries") return companionDeliveries(ctx);
  return fail("not_found", 404);
}

export { parseJsonObject };
