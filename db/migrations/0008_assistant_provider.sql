-- Modul assistant: verschlüsselter KI-Endpunkt (URL, Modell, API-Key) je Nutzer.
-- In envelope liegt ausschließlich das AES-256-GCM-Chiffrat als JSON-Text.
-- Der Masterkey liegt getrennt davon wie bei den Marktzugangsdaten im
-- persistenten Volume oder als Stack-Secret (MARKET_MASTER_KEY) und niemals
-- in der Datenbank. Kein Klartext, keine Schlüsselfragmente, keine Logs.

CREATE TABLE IF NOT EXISTS assistant_ai_provider (
  owner TEXT PRIMARY KEY NOT NULL,
  envelope TEXT NOT NULL CHECK(envelope IS JSON),
  version BIGINT NOT NULL DEFAULT 1 CHECK(version > 0),
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL
);
