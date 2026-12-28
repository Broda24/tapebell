import type { Database } from "../database";
import { validateScreenerRule, validateSort } from "./analytics";
import type {
  AlertItem,
  DashboardPreferences,
  ModuleId,
  PaperOrderItem,
  ScreenerRule,
  WatchlistSort,
} from "./types";

export const MODULE_IDS: ModuleId[] = [
  "metrics",
  "watchlist",
  "chart",
  "today",
  "opportunities",
  "news",
];

export const DEFAULT_PREFERENCES: DashboardPreferences = {
  version: 1,
  moduleOrder: [...MODULE_IDS],
  hiddenModules: [],
  watchlistSort: "custom",
};

export function validatePreferences(
  input: unknown,
): { ok: true; prefs: DashboardPreferences } | { ok: false; message: string } {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return { ok: false, message: "Präferenzen müssen ein Objekt sein." };
  }
  const rec = input as Record<string, unknown>;
  if (rec.version !== 1)
    return { ok: false, message: "Präferenzversion muss 1 sein." };
  if (
    !Array.isArray(rec.moduleOrder) ||
    rec.moduleOrder.length !== MODULE_IDS.length
  ) {
    return { ok: false, message: "moduleOrder muss alle Module enthalten." };
  }
  const order = rec.moduleOrder.filter(
    (m): m is ModuleId => typeof m === "string",
  );
  if (
    order.length !== MODULE_IDS.length ||
    new Set(order).size !== MODULE_IDS.length ||
    !order.every((m) => MODULE_IDS.includes(m))
  ) {
    return {
      ok: false,
      message:
        "moduleOrder muss eine eindeutige Permutation aller Module sein.",
    };
  }
  if (!Array.isArray(rec.hiddenModules)) {
    return { ok: false, message: "hiddenModules muss eine Liste sein." };
  }
  const hidden = rec.hiddenModules.filter(
    (m): m is ModuleId => typeof m === "string",
  );
  if (
    hidden.length !== rec.hiddenModules.length ||
    new Set(hidden).size !== hidden.length ||
    !hidden.every((m) => MODULE_IDS.includes(m))
  ) {
    return {
      ok: false,
      message: "hiddenModules enthält ungültige oder doppelte Module.",
    };
  }
  const sort: WatchlistSort | null = validateSort(rec.watchlistSort);
  if (!sort) return { ok: false, message: "watchlistSort ist ungültig." };
  return {
    ok: true,
    prefs: {
      version: 1,
      moduleOrder: order,
      hiddenModules: hidden,
      watchlistSort: sort,
    },
  };
}

export function validateScreenerName(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim().replace(/\s+/g, " ");
  return trimmed.length >= 1 && trimmed.length <= 80 ? trimmed : null;
}

export const SCREEN_ID_PATTERN = /^scr_[a-zA-Z0-9-]{1,60}$/;

/* ------------------------------------------------------------------ */
/* Preferences                                                         */
/* ------------------------------------------------------------------ */

export async function getPreferences(
  db: Database,
  owner: string,
): Promise<{
  prefs: DashboardPreferences;
  revision: number;
  updatedAt: number | null;
}> {
  const row = await db
    .prepare(
      "SELECT revision, document, updated_at FROM insights_preferences WHERE owner=?",
    )
    .bind(owner)
    .first<{ revision: number; document: string; updated_at: number }>();
  if (!row) return { prefs: DEFAULT_PREFERENCES, revision: 0, updatedAt: null };
  let parsed: unknown = null;
  try {
    parsed = JSON.parse(row.document);
  } catch {
    parsed = null;
  }
  const valid = validatePreferences(parsed);
  return {
    prefs: valid.ok ? valid.prefs : DEFAULT_PREFERENCES,
    revision: row.revision,
    updatedAt: row.updated_at * 1000,
  };
}

export async function putPreferences(
  db: Database,
  owner: string,
  prefs: DashboardPreferences,
  revision: number,
): Promise<
  | { ok: true; revision: number; updatedAt: number }
  | { ok: false; conflict: true; currentRevision: number }
> {
  const doc = JSON.stringify(prefs);
  if (revision === 0) {
    const result = await db
      .prepare(
        "INSERT INTO insights_preferences(owner,revision,document,updated_at) VALUES(?,1,?,floor(extract(epoch from now()))::bigint) ON CONFLICT(owner) DO NOTHING",
      )
      .bind(owner, doc)
      .run();
    if (result.meta.changes === 1) {
      return { ok: true, revision: 1, updatedAt: Date.now() };
    }
    const row = await db
      .prepare("SELECT revision FROM insights_preferences WHERE owner=?")
      .bind(owner)
      .first<{ revision: number }>();
    return { ok: false, conflict: true, currentRevision: row?.revision ?? 0 };
  }
  const result = await db
    .prepare(
      "UPDATE insights_preferences SET revision=revision+1, document=?, updated_at=floor(extract(epoch from now()))::bigint WHERE owner=? AND revision=?",
    )
    .bind(doc, owner, revision)
    .run();
  if (result.meta.changes === 1) {
    return { ok: true, revision: revision + 1, updatedAt: Date.now() };
  }
  const row = await db
    .prepare("SELECT revision FROM insights_preferences WHERE owner=?")
    .bind(owner)
    .first<{ revision: number }>();
  return { ok: false, conflict: true, currentRevision: row?.revision ?? 0 };
}

/* ------------------------------------------------------------------ */
/* Read state                                                          */
/* ------------------------------------------------------------------ */

export async function getReadState(
  db: Database,
  owner: string,
): Promise<{
  lastSeenAt: number | null;
  seenCount: number;
  seenIds: string[];
}> {
  const state = await db
    .prepare("SELECT last_seen_at FROM insights_read_state WHERE owner=?")
    .bind(owner)
    .first<{ last_seen_at: number | null }>();
  const count = await db
    .prepare("SELECT COUNT(*)::int AS n FROM insights_seen WHERE owner=?")
    .bind(owner)
    .first<{ n: number }>();
  const recent = await db
    .prepare(
      "SELECT event_id FROM insights_seen WHERE owner=? AND seen_at >= floor(extract(epoch from now()))::bigint - 30*86400 ORDER BY seen_at DESC LIMIT 500",
    )
    .bind(owner)
    .all<{ event_id: string }>();
  return {
    lastSeenAt: state?.last_seen_at ?? null,
    seenCount: count?.n ?? 0,
    seenIds: (recent.results ?? []).map((row) => row.event_id),
  };
}

export const EVENT_ID_PATTERN = /^[a-zA-Z0-9:_.^/-]{1,160}$/;

export async function markSeen(
  db: Database,
  owner: string,
  events: { id: string; time: number }[],
  now: number,
  advance: boolean,
): Promise<{ lastSeenAt: number | null; marked: number; seenIds: string[] }> {
  if (events.length) {
    const limited = events.slice(0, 200);
    const statements = limited.map((event) =>
      db
        .prepare(
          "INSERT INTO insights_seen(owner,event_id,occurred_at,seen_at) VALUES(?,?,?,floor(extract(epoch from now()))::bigint) ON CONFLICT(owner,event_id) DO UPDATE SET seen_at=excluded.seen_at, occurred_at=GREATEST(insights_seen.occurred_at, excluded.occurred_at)",
        )
        .bind(owner, event.id, event.time),
    );
    if (advance) {
      statements.push(
        db
          .prepare(
            "INSERT INTO insights_read_state(owner,last_seen_at,updated_at) VALUES(?,?,floor(extract(epoch from now()))::bigint) ON CONFLICT(owner) DO UPDATE SET last_seen_at=GREATEST(COALESCE(insights_read_state.last_seen_at,0),excluded.last_seen_at), updated_at=floor(extract(epoch from now()))::bigint",
          )
          .bind(owner, Math.min(now, Math.max(...limited.map((e) => e.time)))),
      );
    }
    await db.batch(statements);
  }
  const state = await getReadState(db, owner);
  return {
    lastSeenAt: state.lastSeenAt,
    marked: Math.min(events.length, 200),
    seenIds: state.seenIds,
  };
}

/* ------------------------------------------------------------------ */
/* Saved screens                                                       */
/* ------------------------------------------------------------------ */

export type SavedScreen = {
  id: string;
  name: string;
  rule: ScreenerRule;
  revision: number;
  createdAt: number;
  updatedAt: number;
};

type ScreenRow = {
  id: string;
  name: string;
  rule: string;
  revision: number;
  created_at: number;
  updated_at: number;
};

function toSavedScreen(row: ScreenRow): SavedScreen | null {
  const valid = validateScreenerRule(JSON.parse(row.rule));
  if (!valid.ok) return null;
  return {
    id: row.id,
    name: row.name,
    rule: valid.rule,
    revision: row.revision,
    createdAt: row.created_at * 1000,
    updatedAt: row.updated_at * 1000,
  };
}

export async function listScreens(
  db: Database,
  owner: string,
): Promise<SavedScreen[]> {
  const rows = await db
    .prepare(
      "SELECT id, name, rule, revision, created_at, updated_at FROM insights_screens WHERE owner=? ORDER BY updated_at DESC, id LIMIT 50",
    )
    .bind(owner)
    .all<ScreenRow>();
  const result: SavedScreen[] = [];
  for (const row of rows.results ?? []) {
    try {
      const parsed = toSavedScreen(row);
      if (parsed) result.push(parsed);
    } catch {
      // A corrupted saved rule is skipped; the rest remain usable.
    }
  }
  return result;
}

export async function createScreen(
  db: Database,
  owner: string,
  name: string,
  rule: ScreenerRule,
): Promise<{ ok: true; screen: SavedScreen } | { ok: false; reason: "limit" }> {
  const count = await db
    .prepare("SELECT COUNT(*)::int AS n FROM insights_screens WHERE owner=?")
    .bind(owner)
    .first<{ n: number }>();
  if ((count?.n ?? 0) >= 50) return { ok: false, reason: "limit" };
  const id = `scr_${crypto.randomUUID()}`;
  try {
    await db
      .prepare(
        "INSERT INTO insights_screens(owner,id,name,rule,revision,created_at,updated_at) VALUES(?,?,?,?,1,floor(extract(epoch from now()))::bigint,floor(extract(epoch from now()))::bigint)",
      )
      .bind(owner, id, name, JSON.stringify(rule))
      .run();
  } catch (error) {
    if (
      error instanceof Error &&
      error.message.includes("insights_screens_limit")
    ) {
      return { ok: false, reason: "limit" };
    }
    throw error;
  }
  return {
    ok: true,
    screen: {
      id,
      name,
      rule,
      revision: 1,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    },
  };
}

export async function updateScreen(
  db: Database,
  owner: string,
  id: string,
  name: string,
  rule: ScreenerRule,
  revision: number,
): Promise<
  | { ok: true; screen: SavedScreen }
  | { ok: false; reason: "not_found" | "conflict"; currentRevision?: number }
> {
  const existing = await db
    .prepare(
      "SELECT revision, created_at FROM insights_screens WHERE owner=? AND id=?",
    )
    .bind(owner, id)
    .first<{ revision: number; created_at: number }>();
  if (!existing) return { ok: false, reason: "not_found" };
  const result = await db
    .prepare(
      "UPDATE insights_screens SET name=?, rule=?, revision=revision+1, updated_at=floor(extract(epoch from now()))::bigint WHERE owner=? AND id=? AND revision=?",
    )
    .bind(name, JSON.stringify(rule), owner, id, revision)
    .run();
  if (result.meta.changes !== 1) {
    return {
      ok: false,
      reason: "conflict",
      currentRevision: existing.revision,
    };
  }
  return {
    ok: true,
    screen: {
      id,
      name,
      rule,
      revision: revision + 1,
      createdAt: existing.created_at * 1000,
      updatedAt: Date.now(),
    },
  };
}

export async function deleteScreen(
  db: Database,
  owner: string,
  id: string,
  revision: number,
): Promise<{ ok: true } | { ok: false; reason: "not_found" | "conflict" }> {
  const existing = await db
    .prepare("SELECT revision FROM insights_screens WHERE owner=? AND id=?")
    .bind(owner, id)
    .first<{ revision: number }>();
  if (!existing) return { ok: false, reason: "not_found" };
  const result = await db
    .prepare(
      "DELETE FROM insights_screens WHERE owner=? AND id=? AND revision=?",
    )
    .bind(owner, id, revision)
    .run();
  if (result.meta.changes !== 1) return { ok: false, reason: "conflict" };
  return { ok: true };
}

/* ------------------------------------------------------------------ */
/* Foundation data used by "Heute wichtig"                             */
/* ------------------------------------------------------------------ */

function findRuleValue(
  rule: unknown,
  keys: string[],
  depth = 0,
): string | null {
  if (depth > 4 || !rule || typeof rule !== "object") return null;
  if (Array.isArray(rule)) {
    for (const item of rule.slice(0, 20)) {
      const found = findRuleValue(item, keys, depth + 1);
      if (found !== null) return found;
    }
    return null;
  }
  const rec = rule as Record<string, unknown>;
  for (const key of keys) {
    const value = rec[key];
    if (typeof value === "string" && value.trim()) return value.trim();
    if (typeof value === "number" && Number.isFinite(value))
      return String(value);
  }
  for (const value of Object.values(rec).slice(0, 30)) {
    const found = findRuleValue(value, keys, depth + 1);
    if (found !== null) return found;
  }
  return null;
}

function toMillis(value: number | null | undefined): number | null {
  if (
    value === null ||
    value === undefined ||
    !Number.isFinite(value) ||
    value <= 0
  ) {
    return null;
  }
  return value < 100_000_000_000 ? value * 1000 : value;
}

/**
 * Read-only projection of the finished migrations:
 * - alerts/alert_events: 0001_foundation.sql + 0006_pine.sql (name, kind,
 *   checker, enabled, last_check, last_triggered_at, last_status, last_error;
 *   event message/value/occurred_at)
 * - paper_orders: 0001 + 0004_finance.sql (states open/partial are the only
 *   active states in apps/api/src/finance/paper.ts), joined with paper_accounts
 */
export async function loadTodayItems(
  db: Database,
  owner: string,
): Promise<{ alerts: AlertItem[]; orders: PaperOrderItem[]; gaps: string[] }> {
  const gaps: string[] = [];
  const alerts: AlertItem[] = [];
  const orders: PaperOrderItem[] = [];
  try {
    const rows = await db
      .prepare(
        "SELECT id, name, kind, checker, enabled, last_check, last_triggered_at, last_status, last_error, rule FROM alerts WHERE owner=? ORDER BY COALESCE(last_triggered_at, last_check, 0) DESC, id LIMIT 30",
      )
      .bind(owner)
      .all<{
        id: string;
        name: string;
        kind: string;
        checker: string;
        enabled: number;
        last_check: number | null;
        last_triggered_at: number | null;
        last_status: string | null;
        last_error: string | null;
        rule: string;
      }>();
    const eventRows = await db
      .prepare(
        "SELECT DISTINCT ON (e.alert) e.alert AS alert, e.occurred_at AS last, e.message AS message, e.value AS value FROM alert_events e WHERE e.owner=? ORDER BY e.alert, e.occurred_at DESC, e.id DESC",
      )
      .bind(owner)
      .all<{
        alert: string;
        last: number | null;
        message: string | null;
        value: number | null;
      }>();
    const eventMap = new Map(
      (eventRows.results ?? []).map((row) => [
        row.alert,
        {
          time: toMillis(row.last),
          message: row.message,
          value: row.value,
        },
      ]),
    );
    for (const row of rows.results ?? []) {
      let rule: unknown = null;
      try {
        rule = JSON.parse(row.rule);
      } catch {
        rule = null;
      }
      const symbolRaw = findRuleValue(rule, [
        "symbol",
        "instrument",
        "ticker",
        "underlying",
      ]);
      const symbol = symbolRaw ? symbolRaw.toUpperCase().slice(0, 31) : null;
      const name =
        row.name.trim() || findRuleValue(rule, ["name", "title", "label"]);
      const threshold = findRuleValue(rule, [
        "threshold",
        "level",
        "target",
        "price",
      ]);
      const event = eventMap.get(row.id);
      const triggered = toMillis(row.last_triggered_at);
      const lastEventAt = event?.time ?? triggered;
      alerts.push({
        id: row.id,
        title:
          name ??
          (symbol
            ? `${symbol} · Alarm${threshold ? ` ${threshold}` : ""}`
            : `Alarm ${row.id}`),
        symbol,
        kind:
          row.kind === "pine" ? "pine" : row.kind === "price" ? "price" : null,
        checker: row.checker || null,
        enabled: row.enabled === 1,
        status: row.last_status,
        error: row.last_error,
        lastCheck: toMillis(row.last_check),
        lastEventAt,
        lastMessage: event?.message ?? null,
        lastValue: event?.value ?? null,
        rule,
      });
    }
  } catch {
    gaps.push("Alarmdaten konnten nicht aus PostgreSQL gelesen werden.");
  }
  try {
    const rows = await db
      .prepare(
        "SELECT o.id, o.account, a.name AS account_name, a.mode AS account_mode, o.instrument, o.state, o.parameters, o.created_at, o.updated_at, o.voided_qty FROM paper_orders o LEFT JOIN paper_accounts a ON a.owner=o.owner AND a.id=o.account WHERE o.owner=? AND o.state IN ('open','partial') ORDER BY o.created_at DESC, o.id DESC LIMIT 30",
      )
      .bind(owner)
      .all<{
        id: string;
        account: string;
        account_name: string | null;
        account_mode: string | null;
        instrument: string;
        state: string;
        parameters: string;
        created_at: number;
        updated_at: number | null;
        voided_qty: string | null;
      }>();
    for (const row of rows.results ?? []) {
      let parameters: unknown = null;
      try {
        parameters = JSON.parse(row.parameters);
      } catch {
        parameters = row.parameters;
      }
      orders.push({
        id: row.id,
        account: row.account,
        accountName: row.account_name?.trim() || null,
        accountMode: row.account_mode,
        instrument: row.instrument,
        state: row.state,
        parameters,
        createdAt: toMillis(row.created_at) ?? 0,
        updatedAt: toMillis(row.updated_at),
        voidedQuantity: row.voided_qty,
      });
    }
  } catch {
    gaps.push("Paper-Orders konnten nicht aus PostgreSQL gelesen werden.");
  }
  return { alerts, orders, gaps };
}

export function extractRuleSymbols(rule: unknown): string[] {
  const found = new Set<string>();
  const visit = (value: unknown, depth: number) => {
    if (depth > 4 || value === null || typeof value !== "object") return;
    if (Array.isArray(value)) {
      for (const item of value.slice(0, 20)) visit(item, depth + 1);
      return;
    }
    for (const [key, child] of Object.entries(
      value as Record<string, unknown>,
    ).slice(0, 40)) {
      if (
        ["symbol", "instrument", "ticker", "underlying", "symbols"].includes(
          key.toLowerCase(),
        )
      ) {
        if (
          typeof child === "string" &&
          /^[A-Z0-9][A-Z0-9.:^/-]{0,30}$/i.test(child.trim())
        ) {
          found.add(child.trim().toUpperCase());
        } else if (Array.isArray(child)) {
          for (const item of child.slice(0, 30)) {
            if (
              typeof item === "string" &&
              /^[A-Z0-9][A-Z0-9.:^/-]{0,30}$/i.test(item.trim())
            ) {
              found.add(item.trim().toUpperCase());
            }
          }
        }
      } else {
        visit(child, depth + 1);
      }
    }
  };
  visit(rule, 0);
  return [...found];
}

export { findRuleValue };
