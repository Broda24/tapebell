-- Modul market (D20): verschlüsselte Alpaca-Zugangsdaten (API Key ID und Secret).
-- In envelope liegt ausschließlich das AES-256-GCM-Chiffrat als JSON-Text. Der
-- zufällige Masterkey liegt getrennt davon in einem persistenten Docker-Volume
-- oder als explizites Stack-Secret (MARKET_MASTER_KEY) und niemals in der Datenbank.
-- Kein Klartext, keine Schlüsselfragmente, keine abgeleiteten Klartext-Metadaten.

CREATE TABLE IF NOT EXISTS market_secrets (
  owner TEXT NOT NULL,
  provider TEXT NOT NULL CHECK(provider IN ('alpaca')),
  envelope TEXT NOT NULL CHECK(envelope IS JSON),
  version BIGINT NOT NULL DEFAULT 1 CHECK(version > 0),
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL,
  PRIMARY KEY(owner, provider)
);
