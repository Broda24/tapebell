-- Modul pine (Phase 3): Script-Bibliothek, Backtest-Berichte und dauerhafte Alarme.
-- Nutzt script_versions, alerts und alert_events aus 0001_foundation.sql.
-- Zeitangaben in UTC-Sekunden, sofern nicht anders benannt. Keine Secrets in der Datenbank.

-- Verzeichnis eigener Pine-Skripte. Die Quellen selbst liegen versioniert in script_versions.
CREATE TABLE IF NOT EXISTS pine_scripts (
  owner TEXT NOT NULL REFERENCES profiles(owner),
  id TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  kind TEXT NOT NULL CHECK(kind IN ('indicator', 'strategy')),
  active_version BIGINT NOT NULL CHECK(active_version > 0),
  archived BIGINT NOT NULL DEFAULT 0 CHECK(archived IN (0, 1)),
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL,
  PRIMARY KEY(owner, id)
);

CREATE INDEX IF NOT EXISTS idx_pine_scripts_owner
  ON pine_scripts(owner, archived, updated_at DESC);

-- Reproduzierbare Backtest-Berichte (D28). document enthält den vollständigen Bericht.
CREATE TABLE IF NOT EXISTS pine_backtests (
  owner TEXT NOT NULL REFERENCES profiles(owner),
  id TEXT NOT NULL,
  script_id TEXT NOT NULL,
  script_version BIGINT NOT NULL,
  script_hash TEXT NOT NULL,
  symbol TEXT NOT NULL,
  interval TEXT NOT NULL,
  report_hash TEXT NOT NULL,
  document TEXT NOT NULL CHECK(document IS JSON),
  created_at BIGINT NOT NULL,
  PRIMARY KEY(owner, id)
);

CREATE INDEX IF NOT EXISTS idx_pine_backtests_owner
  ON pine_backtests(owner, created_at DESC);

-- Alarme: Regelinhalt bleibt in rule; Prüfstand, Sperre und Zustand liegen daneben.
ALTER TABLE alerts ADD COLUMN name TEXT NOT NULL DEFAULT '';
ALTER TABLE alerts ADD COLUMN kind TEXT NOT NULL DEFAULT 'price' CHECK(kind IN ('price', 'pine'));
ALTER TABLE alerts ADD COLUMN checker TEXT NOT NULL DEFAULT 'companion' CHECK(checker IN ('companion'));
ALTER TABLE alerts ADD COLUMN enabled BIGINT NOT NULL DEFAULT 0 CHECK(enabled IN (0, 1));
ALTER TABLE alerts ADD COLUMN last_status TEXT;
ALTER TABLE alerts ADD COLUMN last_error TEXT;
ALTER TABLE alerts ADD COLUMN last_triggered_at BIGINT;
ALTER TABLE alerts ADD COLUMN last_bar_time BIGINT;
ALTER TABLE alerts ADD COLUMN last_value DOUBLE PRECISION;
ALTER TABLE alerts ADD COLUMN state TEXT NOT NULL DEFAULT '{}' CHECK(state IS JSON);
ALTER TABLE alerts ADD COLUMN next_check_at BIGINT;
ALTER TABLE alerts ADD COLUMN locked_until BIGINT;
ALTER TABLE alerts ADD COLUMN lock_owner TEXT;
ALTER TABLE alerts ADD COLUMN created_at BIGINT NOT NULL DEFAULT 0;
ALTER TABLE alerts ADD COLUMN updated_at BIGINT NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS idx_pine_alerts_due
  ON alerts(enabled, checker, next_check_at, locked_until);

-- Ereignisse: dedupe_key verhindert doppelte Auslösungen je Regel, Bar und Signal.
ALTER TABLE alert_events ADD COLUMN dedupe_key TEXT;
ALTER TABLE alert_events ADD COLUMN event_type TEXT;
ALTER TABLE alert_events ADD COLUMN message TEXT;
ALTER TABLE alert_events ADD COLUMN value DOUBLE PRECISION;
ALTER TABLE alert_events ADD COLUMN payload TEXT CHECK(payload IS NULL OR payload IS JSON);
ALTER TABLE alert_events ADD COLUMN rule_revision BIGINT;
ALTER TABLE alert_events ADD COLUMN created_at BIGINT;

CREATE UNIQUE INDEX IF NOT EXISTS idx_pine_alert_events_dedupe
  ON alert_events(owner, alert, dedupe_key)
  WHERE dedupe_key IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_pine_alert_events_owner
  ON alert_events(owner, occurred_at DESC);

-- Zustellversuche für serverseitige Kanäle (Webhook). In-App-Ereignisse benötigen keine Zeile.
CREATE TABLE IF NOT EXISTS alert_deliveries (
  owner TEXT NOT NULL,
  alert TEXT NOT NULL,
  event TEXT NOT NULL,
  id TEXT NOT NULL,
  channel TEXT NOT NULL CHECK(channel IN ('webhook')),
  status TEXT NOT NULL CHECK(status IN ('pending', 'sent', 'failed')),
  attempts BIGINT NOT NULL DEFAULT 0,
  http_status BIGINT,
  error TEXT,
  created_at BIGINT NOT NULL,
  attempted_at BIGINT,
  locked_until BIGINT,
  lock_owner TEXT,
  PRIMARY KEY(owner, alert, event, id),
  FOREIGN KEY(owner, alert) REFERENCES alerts(owner, id),
  FOREIGN KEY(owner, alert, event) REFERENCES alert_events(owner, alert, id)
);

CREATE INDEX IF NOT EXISTS idx_pine_alert_deliveries_retry
  ON alert_deliveries(status, attempts, attempted_at, locked_until);

-- Letzter Kontakt des Companion (Service-Token geschützt, keine Zugangsdaten).
CREATE TABLE IF NOT EXISTS pine_companion (
  id BIGINT PRIMARY KEY CHECK(id = 1),
  worker_id TEXT,
  version TEXT,
  last_seen_at BIGINT,
  last_error TEXT,
  monitoring_interval_ms BIGINT
);
