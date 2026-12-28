-- Festes Einzelprofil. Zeitangaben in UTC, Beträge als Dezimalstrings.
-- Das versionierte Profil enthält Einstellungen und die erste geordnete Watchlist.
CREATE TABLE profiles (
  owner TEXT PRIMARY KEY NOT NULL,
  revision BIGINT NOT NULL CHECK(revision > 0),
  document TEXT NOT NULL CHECK(document IS JSON),
  updated_at BIGINT NOT NULL DEFAULT (floor(extract(epoch from now()))::bigint)
);
CREATE TABLE workspaces (
  owner TEXT NOT NULL REFERENCES profiles(owner), id TEXT NOT NULL,
  revision BIGINT NOT NULL, schema_version BIGINT NOT NULL, vela_version TEXT NOT NULL,
  layout TEXT NOT NULL CHECK(layout IS JSON), PRIMARY KEY(owner,id)
);
CREATE TABLE portfolios (
  owner TEXT NOT NULL REFERENCES profiles(owner), id TEXT NOT NULL,
  name TEXT NOT NULL, currency TEXT NOT NULL, PRIMARY KEY(owner,id)
);
CREATE TABLE bookings (
  owner TEXT NOT NULL, portfolio TEXT NOT NULL, id TEXT NOT NULL,
  source TEXT NOT NULL CHECK(source IN ('manual','csv')), import_id TEXT,
  kind TEXT NOT NULL, instrument TEXT, quantity TEXT, amount TEXT NOT NULL,
  currency TEXT NOT NULL, fee TEXT NOT NULL, booked_at BIGINT NOT NULL,
  PRIMARY KEY(owner,portfolio,id), FOREIGN KEY(owner,portfolio) REFERENCES portfolios(owner,id)
);
CREATE TABLE paper_accounts (
  owner TEXT NOT NULL REFERENCES profiles(owner), id TEXT NOT NULL,
  mode TEXT NOT NULL CHECK(mode IN ('paper','replay')), capital TEXT NOT NULL,
  currency TEXT NOT NULL, PRIMARY KEY(owner,id)
);
CREATE TABLE paper_orders (
  owner TEXT NOT NULL, account TEXT NOT NULL, id TEXT NOT NULL,
  instrument TEXT NOT NULL, state TEXT NOT NULL, parameters TEXT NOT NULL CHECK(parameters IS JSON),
  created_at BIGINT NOT NULL, PRIMARY KEY(owner,account,id),
  FOREIGN KEY(owner,account) REFERENCES paper_accounts(owner,id)
);
CREATE TABLE paper_fills (
  owner TEXT NOT NULL, account TEXT NOT NULL, order_id TEXT NOT NULL, id TEXT NOT NULL,
  price TEXT NOT NULL, quantity TEXT NOT NULL, fee TEXT NOT NULL, filled_at BIGINT NOT NULL,
  PRIMARY KEY(owner,account,order_id,id), FOREIGN KEY(owner,account,order_id) REFERENCES paper_orders(owner,account,id)
);
CREATE TABLE script_versions (
  owner TEXT NOT NULL REFERENCES profiles(owner), script TEXT NOT NULL, version BIGINT NOT NULL,
  source TEXT NOT NULL, created_at BIGINT NOT NULL, PRIMARY KEY(owner,script,version)
);
CREATE TABLE alerts (
  owner TEXT NOT NULL REFERENCES profiles(owner), id TEXT NOT NULL,
  revision BIGINT NOT NULL, rule TEXT NOT NULL CHECK(rule IS JSON), last_check BIGINT,
  PRIMARY KEY(owner,id)
);
CREATE TABLE alert_events (
  owner TEXT NOT NULL, alert TEXT NOT NULL, id TEXT NOT NULL, occurred_at BIGINT NOT NULL,
  status TEXT NOT NULL, PRIMARY KEY(owner,alert,id), FOREIGN KEY(owner,alert) REFERENCES alerts(owner,id)
);
CREATE TABLE approvals (
  owner TEXT NOT NULL REFERENCES profiles(owner), id TEXT NOT NULL,
  tool TEXT NOT NULL, parameters_hash TEXT NOT NULL, expires_at BIGINT NOT NULL, used_at BIGINT,
  PRIMARY KEY(owner,id)
);
CREATE TABLE audit_events (
  owner TEXT NOT NULL REFERENCES profiles(owner), id TEXT NOT NULL, action TEXT NOT NULL,
  decision TEXT NOT NULL, created_at BIGINT NOT NULL, PRIMARY KEY(owner,id)
);
CREATE TABLE providers (
  owner TEXT NOT NULL REFERENCES profiles(owner), name TEXT NOT NULL, feed TEXT NOT NULL,
  enabled BIGINT NOT NULL DEFAULT 0 CHECK(enabled IN (0,1)), PRIMARY KEY(owner,name)
);
