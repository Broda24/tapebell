-- Modul market: persistente Kurshistorie (OHLCV), Abdeckung, Lücken und
-- lokaler Instrumentenkatalog für die Symbolsuche. Quellenbewusst über
-- Provider, Feed und Adjustment; keine Fremdschlüssel auf profiles, damit
-- Historie und Katalog auch vor einem Profil-Upload nutzbar bleiben.
-- Zeiten in ms (UTC). adjustment kennzeichnet die Preisbasis:
-- split (Alpaca split-adjustiert), unverified (yfinance auto_adjust=False;
-- nicht als splitbereinigt belegt), raw (ausdrücklich unangepasst).

CREATE TABLE IF NOT EXISTS market_instrument_catalog (
  symbol TEXT NOT NULL,
  exchange TEXT NOT NULL DEFAULT '',
  exchange_code TEXT,
  name TEXT,
  currency TEXT,
  asset_class TEXT,
  quote_type TEXT,
  provider TEXT,
  provider_symbol TEXT,
  timezone TEXT,
  sector TEXT,
  source TEXT NOT NULL CHECK(source IN ('search','manual','meta','bars')),
  updated_at BIGINT NOT NULL,
  PRIMARY KEY(symbol, exchange)
);

CREATE INDEX IF NOT EXISTS idx_market_instrument_catalog_symbol
  ON market_instrument_catalog(symbol);

CREATE INDEX IF NOT EXISTS idx_market_instrument_catalog_updated
  ON market_instrument_catalog(updated_at DESC);

CREATE TABLE IF NOT EXISTS market_bars (
  provider TEXT NOT NULL CHECK(provider IN ('alpaca','yfinance')),
  feed TEXT NOT NULL,
  adjustment TEXT NOT NULL CHECK(adjustment IN ('raw','split','unverified')),
  symbol TEXT NOT NULL,
  interval TEXT NOT NULL CHECK(interval IN ('D','W','M') OR (interval ~ '^[1-9][0-9]{0,3}$' AND CAST(interval AS INTEGER) BETWEEN 1 AND 1440)),
  time BIGINT NOT NULL,
  open DOUBLE PRECISION NOT NULL CHECK(open > 0),
  high DOUBLE PRECISION NOT NULL CHECK(high > 0),
  low DOUBLE PRECISION NOT NULL CHECK(low > 0),
  close DOUBLE PRECISION NOT NULL CHECK(close > 0),
  volume DOUBLE PRECISION NOT NULL DEFAULT 0 CHECK(volume >= 0),
  fetched_at BIGINT NOT NULL,
  PRIMARY KEY(provider, feed, adjustment, symbol, interval, time)
);

CREATE INDEX IF NOT EXISTS idx_market_bars_lookup
  ON market_bars(symbol, interval, time);

CREATE TABLE IF NOT EXISTS market_history_state (
  provider TEXT NOT NULL CHECK(provider IN ('alpaca','yfinance')),
  feed TEXT NOT NULL,
  adjustment TEXT NOT NULL CHECK(adjustment IN ('raw','split','unverified')),
  symbol TEXT NOT NULL,
  interval TEXT NOT NULL CHECK(interval IN ('D','W','M')),
  currency TEXT,
  covered_from BIGINT,
  covered_to BIGINT,
  tail_fetched_at BIGINT,
  last_success_at BIGINT,
  last_attempt_at BIGINT,
  last_error TEXT,
  backfill_status TEXT NOT NULL DEFAULT 'pending' CHECK(backfill_status IN ('pending','complete','error')),
  backfill_floor BIGINT NOT NULL,
  backfill_chunks BIGINT NOT NULL DEFAULT 0 CHECK(backfill_chunks >= 0),
  earliest_available BIGINT,
  history_complete BIGINT NOT NULL DEFAULT 0 CHECK(history_complete IN (0,1)),
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL,
  PRIMARY KEY(provider, feed, adjustment, symbol, interval)
);

CREATE TABLE IF NOT EXISTS market_history_windows (
  id BIGSERIAL PRIMARY KEY,
  provider TEXT NOT NULL CHECK(provider IN ('alpaca','yfinance')),
  feed TEXT NOT NULL,
  adjustment TEXT NOT NULL CHECK(adjustment IN ('raw','split','unverified')),
  symbol TEXT NOT NULL,
  interval TEXT NOT NULL CHECK(interval IN ('D','W','M')),
  requested_from BIGINT NOT NULL,
  requested_to BIGINT NOT NULL,
  fetched_at BIGINT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('ok','empty','partial','error')),
  bars_count BIGINT NOT NULL CHECK(bars_count >= 0),
  error TEXT,
  CHECK(requested_from < requested_to)
);

CREATE INDEX IF NOT EXISTS idx_market_history_windows_key
  ON market_history_windows(provider, feed, adjustment, symbol, interval, fetched_at DESC);

CREATE TABLE IF NOT EXISTS market_history_gaps (
  provider TEXT NOT NULL CHECK(provider IN ('alpaca','yfinance')),
  feed TEXT NOT NULL,
  adjustment TEXT NOT NULL CHECK(adjustment IN ('raw','split','unverified')),
  symbol TEXT NOT NULL,
  interval TEXT NOT NULL CHECK(interval IN ('D','W','M')),
  from_time BIGINT NOT NULL,
  to_time BIGINT NOT NULL,
  detected_at BIGINT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'candidate',
  PRIMARY KEY(provider, feed, adjustment, symbol, interval, from_time, to_time)
);
