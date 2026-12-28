-- Modul market (Phase 2): Routing-Einstellungen, Provider-Diagnose, Workspace-Speicher,
-- Workspace-Vorlagen, Feed-Ereignisse und ausgewählte Instrument-Metadaten.
-- Zeitangaben in Millisekunden seit Epoche (UTC). Keine Geheimnisse in diesen Tabellen.
-- Kein Fremdschlüssel auf profiles: Einstellungen, Diagnose und Workspaces müssen auch vor
-- dem ersten Profil-Upload funktionieren, ohne Platzhalterzeilen in profiles anzulegen oder
-- deren Revision zu verändern. Die Foundation-Tabelle workspaces aus 0001 bleibt unberührt.

CREATE TABLE IF NOT EXISTS market_workspaces (
  owner TEXT NOT NULL,
  id TEXT NOT NULL,
  revision BIGINT NOT NULL CHECK(revision > 0),
  schema_version BIGINT NOT NULL,
  vela_version TEXT NOT NULL,
  layout TEXT NOT NULL CHECK(layout IS JSON),
  updated_at BIGINT NOT NULL,
  PRIMARY KEY(owner, id)
);

CREATE TABLE IF NOT EXISTS market_settings (
  owner TEXT PRIMARY KEY NOT NULL,
  preferred TEXT NOT NULL DEFAULT 'auto' CHECK(preferred IN ('auto','alpaca','yfinance')),
  alpaca_feed TEXT NOT NULL DEFAULT 'iex' CHECK(alpaca_feed IN ('iex','sip')),
  alpaca_enabled BIGINT NOT NULL DEFAULT 1 CHECK(alpaca_enabled IN (0,1)),
  yfinance_enabled BIGINT NOT NULL DEFAULT 1 CHECK(yfinance_enabled IN (0,1)),
  updated_at BIGINT NOT NULL
);

CREATE TABLE IF NOT EXISTS market_provider_state (
  owner TEXT NOT NULL,
  provider TEXT NOT NULL CHECK(provider IN ('alpaca','yfinance')),
  status TEXT NOT NULL CHECK(status IN ('not_configured','not_checked','ok','missing_permission','rate_limited','unavailable')),
  detail TEXT NOT NULL,
  checked_at BIGINT NOT NULL,
  PRIMARY KEY(owner, provider)
);

CREATE TABLE IF NOT EXISTS market_templates (
  owner TEXT NOT NULL,
  id TEXT NOT NULL,
  name TEXT NOT NULL,
  document TEXT NOT NULL CHECK(document IS JSON),
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL,
  PRIMARY KEY(owner, id)
);

CREATE INDEX IF NOT EXISTS idx_market_templates_owner_updated
  ON market_templates(owner, updated_at DESC);

CREATE TABLE IF NOT EXISTS market_feed_events (
  owner TEXT NOT NULL,
  id TEXT NOT NULL,
  symbol TEXT NOT NULL,
  provider TEXT NOT NULL,
  feed TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('disconnect','reconnect','gap','replacement','error','probe')),
  detail TEXT NOT NULL,
  occurred_at BIGINT NOT NULL,
  PRIMARY KEY(owner, id)
);

CREATE INDEX IF NOT EXISTS idx_market_feed_events_owner_time
  ON market_feed_events(owner, occurred_at DESC);

CREATE INDEX IF NOT EXISTS idx_market_feed_events_owner_symbol_time
  ON market_feed_events(owner, symbol, occurred_at DESC);

CREATE TABLE IF NOT EXISTS market_instruments (
  owner TEXT NOT NULL,
  instrument_id TEXT NOT NULL,
  symbol TEXT NOT NULL,
  name TEXT,
  exchange TEXT,
  currency TEXT,
  asset_class TEXT,
  provider TEXT,
  provider_symbol TEXT,
  source TEXT NOT NULL CHECK(source IN ('search','manual')),
  selected_at BIGINT NOT NULL,
  PRIMARY KEY(owner, instrument_id)
);

CREATE INDEX IF NOT EXISTS idx_market_instruments_owner_symbol
  ON market_instruments(owner, symbol, selected_at DESC);
