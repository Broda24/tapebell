-- Modul finance (Phase 4): Paper-Trading, manuelles Portfolio, CSV-Importe, FX-Kurse und Bewertungen.
-- Nutzt die in 0001 angelegten Tabellen portfolios, bookings, paper_accounts, paper_orders und paper_fills.
-- Zeitangaben in UTC: fachliche Tage und Sekunden als Unixzeit, Replay-Uhr und Marktzeiten in Millisekunden.
-- Beträge, Gebühren, Kurse, Stückzahlen und FX-Kurse bleiben als Dezimalstrings gespeichert.

-- Manuelle Depots: Erstellzeit und Buchungs-Fingerabdruck für die Dublettenerkennung beim CSV-Import.
ALTER TABLE portfolios ADD COLUMN created_at BIGINT NOT NULL DEFAULT 0;

ALTER TABLE bookings ADD COLUMN fingerprint TEXT;
ALTER TABLE bookings ADD COLUMN created_at BIGINT NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS idx_fin_bookings_order
  ON bookings(owner, portfolio, booked_at, id);
CREATE INDEX IF NOT EXISTS idx_fin_bookings_import
  ON bookings(owner, portfolio, import_id);
CREATE INDEX IF NOT EXISTS idx_fin_bookings_fingerprint
  ON bookings(owner, portfolio, fingerprint);

-- Paper- und Replay-Konten: Gebühren, Slippage, Liquiditätsgrenze und getrennte Replay-Uhr.
-- version/lock_token sind die optimistische Schreibsperre je Konto: Jede Buchung
-- (Order, Replay, Storno, Verarbeitung) erhöht version in derselben Transaktion erst
-- nach erfolgreichem Guard und setzt lock_token auf eine einmalige Transaktions-ID.
ALTER TABLE paper_accounts ADD COLUMN name TEXT NOT NULL DEFAULT '';
ALTER TABLE paper_accounts ADD COLUMN fee_bps TEXT NOT NULL DEFAULT '0';
ALTER TABLE paper_accounts ADD COLUMN slippage_bps TEXT NOT NULL DEFAULT '0';
ALTER TABLE paper_accounts ADD COLUMN participation_bps TEXT NOT NULL DEFAULT '1000';
ALTER TABLE paper_accounts ADD COLUMN clock BIGINT;
ALTER TABLE paper_accounts ADD COLUMN replay_start BIGINT;
ALTER TABLE paper_accounts ADD COLUMN replay_end BIGINT;
ALTER TABLE paper_accounts ADD COLUMN created_at BIGINT NOT NULL DEFAULT 0;
ALTER TABLE paper_accounts ADD COLUMN version BIGINT NOT NULL DEFAULT 0;
ALTER TABLE paper_accounts ADD COLUMN lock_token TEXT;

-- Orders: stornierter/verbrauchter Rest (OCO und Storno), Änderungszeit und
-- Schreib-Token der anlegenden Transaktion (schützt konditionierte Folge-Writes).
ALTER TABLE paper_orders ADD COLUMN voided_qty TEXT NOT NULL DEFAULT '0';
ALTER TABLE paper_orders ADD COLUMN updated_at BIGINT NOT NULL DEFAULT 0;
ALTER TABLE paper_orders ADD COLUMN write_token TEXT;

CREATE INDEX IF NOT EXISTS idx_fin_paper_orders_account
  ON paper_orders(owner, account, state, created_at);
CREATE INDEX IF NOT EXISTS idx_fin_paper_fills_account
  ON paper_fills(owner, account, filled_at);

-- CSV-Importgruppen je Depot. Rücknahme entfernt die zugehörigen Buchungen und markiert den Import.
CREATE TABLE IF NOT EXISTS finance_imports (
  owner TEXT NOT NULL,
  portfolio TEXT NOT NULL,
  id TEXT NOT NULL,
  file_name TEXT NOT NULL,
  row_count BIGINT NOT NULL,
  imported_count BIGINT NOT NULL,
  skipped_count BIGINT NOT NULL,
  created_at BIGINT NOT NULL,
  reverted_at BIGINT,
  PRIMARY KEY(owner, portfolio, id),
  FOREIGN KEY(owner, portfolio) REFERENCES portfolios(owner, id)
);

-- Ausschließlich manuell gepflegte FX-Kurse (kein automatischer Anbieterabruf).
CREATE TABLE IF NOT EXISTS finance_fx_rates (
  owner TEXT NOT NULL,
  base TEXT NOT NULL,
  quote TEXT NOT NULL,
  as_of BIGINT NOT NULL,
  rate TEXT NOT NULL,
  source TEXT NOT NULL CHECK(source IN ('manual')),
  created_at BIGINT NOT NULL,
  PRIMARY KEY(owner, base, quote, as_of)
);

-- Idempotente Verarbeitung von Kurs- und Bar-Ereignissen je Paper-Konto.
CREATE TABLE IF NOT EXISTS finance_paper_marks (
  owner TEXT NOT NULL,
  account TEXT NOT NULL,
  kind TEXT NOT NULL,
  key TEXT NOT NULL,
  created_at BIGINT NOT NULL,
  PRIMARY KEY(owner, account, kind, key),
  FOREIGN KEY(owner, account) REFERENCES paper_accounts(owner, id)
);

-- Tagesbewertung des persönlichen Depots für GET finance/summary (D00).
CREATE TABLE IF NOT EXISTS finance_valuations (
  owner TEXT NOT NULL,
  as_of BIGINT NOT NULL,
  currency TEXT NOT NULL,
  value TEXT NOT NULL,
  recorded_at BIGINT NOT NULL,
  PRIMARY KEY(owner, as_of)
);

-- Einmalige Übernahme verifizierter D16-Einzelfreigaben (paper_order.draft) in
-- die Paper-Simulation. Primärschlüssel (owner, approval_id) verhindert eine
-- zweite Übernahme; Parameter werden ausschließlich serverseitig aus
-- assistant_approvals übernommen und hier unverändert festgehalten.
CREATE TABLE IF NOT EXISTS finance_handoffs (
  owner TEXT NOT NULL,
  approval_id TEXT NOT NULL,
  revision BIGINT NOT NULL CHECK(revision > 0),
  parameters_hash TEXT NOT NULL,
  parameters TEXT NOT NULL CHECK(parameters IS JSON),
  tool TEXT NOT NULL CHECK(tool = 'paper_order.draft'),
  account TEXT NOT NULL,
  order_id TEXT NOT NULL,
  claimed_at BIGINT NOT NULL,
  claim_token TEXT NOT NULL,
  PRIMARY KEY(owner, approval_id),
  FOREIGN KEY(owner, account) REFERENCES paper_accounts(owner, id)
);

-- Serverseitig verbindliche, kurzlebige Order-Reviews (D11). Binden Kontonummer,
-- normalisierte Parameter, Kurs-Snapshot, Preisschutz und Ablaufzeit. Die
-- Bestätigung (POST /paper/orders) verwendet ausschließlich diese Serverdaten.
CREATE TABLE IF NOT EXISTS finance_reviews (
  owner TEXT NOT NULL,
  id TEXT NOT NULL,
  account TEXT NOT NULL,
  mode TEXT NOT NULL CHECK(mode IN ('paper', 'replay')),
  order_id TEXT NOT NULL,
  draft TEXT NOT NULL CHECK(draft IS JSON),
  quote TEXT CHECK(quote IS NULL OR quote IS JSON),
  reference_price TEXT,
  tolerance_bps TEXT NOT NULL,
  handoff_approval_id TEXT,
  handoff_revision BIGINT,
  handoff_parameters_hash TEXT,
  created_at BIGINT NOT NULL,
  expires_at BIGINT NOT NULL,
  consumed_at BIGINT,
  PRIMARY KEY(owner, id),
  FOREIGN KEY(owner, account) REFERENCES paper_accounts(owner, id)
);
CREATE INDEX IF NOT EXISTS idx_fin_reviews_account
  ON finance_reviews(owner, account, created_at DESC);

-- Finance-Audit (u. a. bestätigte Freigabeübernahme in die Papier-Simulation).
CREATE TABLE IF NOT EXISTS finance_audit_events (
  owner TEXT NOT NULL,
  id TEXT NOT NULL,
  action TEXT NOT NULL,
  decision TEXT NOT NULL,
  approval_id TEXT,
  order_id TEXT,
  account TEXT,
  detail TEXT NOT NULL DEFAULT '{}' CHECK(detail IS JSON),
  created_at BIGINT NOT NULL,
  PRIMARY KEY(owner, id)
);
CREATE INDEX IF NOT EXISTS idx_fin_audit_owner_created
  ON finance_audit_events(owner, created_at DESC);
-- Höchstens ein Bestätigungs-Audit je D16-Freigabe.
CREATE UNIQUE INDEX IF NOT EXISTS idx_fin_audit_handoff
  ON finance_audit_events(owner, approval_id)
  WHERE action = 'paper.order.handoff';
