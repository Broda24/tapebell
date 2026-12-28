-- Modul insights: persönliche Dashboard-Präferenzen, serverseitiger Lesestand,
-- gelesene Ereignisse und gespeicherte Screener-Regeln (D00, D09).
-- Keine Marktdaten oder Provider-Rohdaten werden hier gespeichert.
-- Alle Zeitangaben in UTC-Sekunden bzw. als UTC-Millisekunden im Dokument.

CREATE TABLE insights_preferences (
  owner TEXT PRIMARY KEY NOT NULL REFERENCES profiles(owner) ON DELETE CASCADE,
  revision BIGINT NOT NULL CHECK(revision > 0),
  document TEXT NOT NULL CHECK(document IS JSON),
  updated_at BIGINT NOT NULL DEFAULT (floor(extract(epoch from now()))::bigint)
);

CREATE TABLE insights_seen (
  owner TEXT NOT NULL REFERENCES profiles(owner) ON DELETE CASCADE,
  event_id TEXT NOT NULL CHECK(length(event_id) BETWEEN 1 AND 160),
  occurred_at BIGINT NOT NULL CHECK(occurred_at >= 0),
  seen_at BIGINT NOT NULL DEFAULT (floor(extract(epoch from now()))::bigint),
  PRIMARY KEY(owner, event_id)
);

CREATE INDEX insights_seen_owner_seen ON insights_seen(owner, seen_at);

CREATE TABLE insights_read_state (
  owner TEXT PRIMARY KEY NOT NULL REFERENCES profiles(owner) ON DELETE CASCADE,
  last_seen_at BIGINT CHECK(last_seen_at IS NULL OR last_seen_at >= 0),
  updated_at BIGINT NOT NULL DEFAULT (floor(extract(epoch from now()))::bigint)
);

CREATE TABLE insights_screens (
  owner TEXT NOT NULL REFERENCES profiles(owner) ON DELETE CASCADE,
  id TEXT NOT NULL CHECK(length(id) BETWEEN 5 AND 64),
  name TEXT NOT NULL CHECK(length(name) BETWEEN 1 AND 80),
  rule TEXT NOT NULL CHECK(rule IS JSON),
  revision BIGINT NOT NULL CHECK(revision > 0),
  created_at BIGINT NOT NULL DEFAULT (floor(extract(epoch from now()))::bigint),
  updated_at BIGINT NOT NULL DEFAULT (floor(extract(epoch from now()))::bigint),
  PRIMARY KEY(owner, id)
);

CREATE INDEX insights_screens_owner_updated ON insights_screens(owner, updated_at DESC);

-- Höchstens 50 gespeicherte Screens je Eigentümer.
-- Die Sperre auf der Profilzeile serialisiert konkurrierende Einfügungen je Eigentümer.
CREATE FUNCTION insights_screens_limit_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  PERFORM 1 FROM profiles WHERE owner = NEW.owner FOR UPDATE;
  IF (SELECT COUNT(*) FROM insights_screens WHERE owner = NEW.owner) >= 50 THEN
    RAISE EXCEPTION 'insights_screens_limit' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER insights_screens_limit
BEFORE INSERT ON insights_screens
FOR EACH ROW
EXECUTE FUNCTION insights_screens_limit_guard();
