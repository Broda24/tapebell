# PostgreSQL-Betrieb · Datenbankadapter und Migrationen

Die API nutzt PostgreSQL 18 über `pg` (`Pool`). Die Migrationen 0001–0009 wurden für eine frische PostgreSQL-Datenbank in native PostgreSQL-Migrationen umgeschrieben; 0009 ergänzt persistente Kurshistorie, Abdeckung, Lücken und den lokalen Instrumentenkatalog. Eine Übernahme bestehender SQLite-Daten ist nicht enthalten.

## Verwendung

```ts
import {
  openDatabase,
  type Database,
  type PreparedStatement,
  type Result,
} from "./database";

const db = await openDatabase();
// db.prepare(...).bind(...).first<T>() / .all<T>() / .run() / db.batch([...])
await db.close();
```

`openDatabase()` liest ausschließlich `PGHOST`, `PGDATABASE`, `PGUSER`, `PGPASSWORD` und `PGPORT`. Fehlende Werte werden an die Standardwerte von `pg` weitergegeben; ein gesetztes `PGPORT` muss eine ganze Zahl von 1 bis 65535 sein. Weitere Verbindungsoptionen wie TLS oder Connection-Strings werden nicht konfiguriert.

- `db.prepare(sql)` erstellt ein `PreparedStatement`.
- `.bind(...werte)` ersetzt die gebundenen Werte und liefert eine neue Anweisung; die Ausgangsanweisung bleibt unverändert.
- `.first<T>(spaltenname?)` liefert die erste Zeile, mit Spaltenname den Zellwert, sonst `null`.
- `.all<T>()` und `.run()` liefern `{ results, success: true, meta: { changes } }`. `meta.changes` zählt betroffene Zeilen bei `INSERT`, `UPDATE`, `DELETE` und `MERGE`; bei `SELECT` und DDL ist es `0`.
- `db.batch([...])` führt alle Anweisungen in einer Transaktion aus, liefert die Ergebnisse in Eingabereihenfolge und rollt bei jedem Fehler die gesamte Transaktion zurück. Ein leeres Array liefert `[]` ohne Datenbankzugriff.
- `db.close()` beendet den Pool idempotent.

## Parameter und Typen

- `?` wird außerhalb von SQL-Strings, Bezeichnern, Kommentaren und Dollar-Quotes in `$1`, `$2`, … umgewandelt. Die Anzahl gebundener Werte muss exakt der Platzhalteranzahl entsprechen.
- PostgreSQLs `?`-JSON-Operator wird nicht erkannt. Da JSON-Spalten als `TEXT` vorliegen, stattdessen z. B. `jsonb_exists(spalte::jsonb, 'schluessel')` verwenden. Native `$1`-Platzhalter nicht mit `?` mischen.
- Gebundene JavaScript-Booleans werden zu `1`/`0`, `undefined` und `null` zu `NULL`. Dezimalbeträge bleiben Strings.
- `BIGINT` (`int8`, OID 20) wird als JS-`number` geliefert. Werte außerhalb des sicheren ganzzahligen Bereichs lösen einen `RangeError` aus, statt still an Präzision zu verlieren. `int2`, `int4` und `double precision` sind ebenfalls `number`; `numeric` bleibt String.
- `json`/`jsonb` (OID 114/3802) werden roh als Text geliefert. Die Tabellen speichern JSON ohnehin in `TEXT`-Spalten.

## Migrationen

Der Runner startet automatisch in `openDatabase()`, vor der Rückgabe der Datenbank:

1. Verzeichnis: `/app/db/migrations`, falls vorhanden, sonst `<cwd>/db/migrations`. Fehlt das Verzeichnis oder enthält es keine `.sql`-Dateien, bricht der Start ab.
2. Dateien werden nach Namen sortiert. Erforderlich ist das Muster `NNNN_name.sql` mit eindeutiger vierstelliger Nummer. Die Version ist der vollständige Dateiname.
3. Unter einer sessionweiten Advisory-Lock (`pg_advisory_lock(hashtext('tapebell:schema_migrations'), hashtext(current_database()))`) wird `schema_migrations(version TEXT PRIMARY KEY, checksum TEXT NOT NULL, applied_at BIGINT)` angelegt.
4. Die SHA-256-Prüfsumme wird über die exakten Dateibytes gebildet. Weicht eine bereits angewandte Migration ab oder fehlt ihre Datei, bricht der Start ab, bevor neue Migrationen laufen. Angewandte Migrationen niemals nachträglich bearbeiten.
5. Jede ausstehende Migration läuft in einer eigenen Transaktion; der Eintrag in `schema_migrations` wird in derselben Transaktion geschrieben. Bei einem Fehler wird die Migration zurückgerollt und mit Dateiname gemeldet. Die Advisory-Lock wird danach freigegeben; Verbindungsfehler verwerfen den Client und damit auch die Session-Lock.
6. Migrationen müssen transaktional sein, also kein `CREATE INDEX CONCURRENTLY` enthalten.

## Schema-Besonderheiten

- Alle SQLite-`INTEGER`-Spalten sind `BIGINT` (64 Bit), weil Zeitstempel in Millisekunden und Revisionen sonst den 32-Bit-Bereich sprengen. `REAL` wurde zu `DOUBLE PRECISION`.
- JSON-Spalten bleiben `TEXT`, werden aber mit `CHECK(spalte IS JSON)` (SQL/JSON-Prädikat, PostgreSQL 16+) validiert.
- `DEFAULT (unixepoch())` wurde zu `DEFAULT (floor(extract(epoch from now()))::bigint)`. Entsprechende Ausdrücke in Worker-SQL ebenso ersetzen.
- Flags bleiben `BIGINT` mit `CHECK(... IN (0,1))`, keine `BOOLEAN`-Spalten. Vergleiche und Zuweisungen weiter mit `0`/`1`.
- Der SQLite-Trigger `insights_screens_limit` ist eine PL/pgSQL-Funktion mit Trigger. Sie sperrt die Profilzeile (`FOR UPDATE`), damit konkurrierende Einfügungen die Grenze von 50 Screens je Eigentümer nicht überschreiten, und wirft `insights_screens_limit` als `check_violation`.
- Teilindizes (`WHERE ...`) und Fremdschlüssel sind nativ. PostgreSQL prüft Fremdschlüssel immer; SQLite-Optionen wie `PRAGMA foreign_keys` entfallen.
- Übliche SQLite-Dialektunterschiede in Worker-Abfragen: `MAX(a,b)` wird zu `GREATEST(a,b)`, `ON CONFLICT` bleibt, `INSERT OR IGNORE` wird zu `ON CONFLICT ... DO NOTHING`, und `json_valid` entfällt (Prüfung erfolgt über den Spaltentyp). Platzhalter bleiben `?`.

## Sperren und konkurrierende Buchungen

Jede Batch-Transaktion läuft explizit mit `ISOLATION LEVEL READ COMMITTED READ WRITE`. Das ist für die Guard-Updates der Paper-Konten erforderlich: Ein konkurrierender Batch wartet auf der Zeilensperre von `paper_accounts`; nach dem Commit des ersten Batches prüft PostgreSQL die `WHERE version=?`-Bedingung gegen die neue Zeilenversion und liefert `changes = 0`. Alle folgenden guard-konditionierten Anweisungen (`EXISTS (... lock_token=?)`) sehen den fremden Token und werden zu No-Ops. Der zweite Batch schreibt dadurch keine Teilbuchung. Ein `REPEATABLE READ` oder `SERIALIZABLE` würde stattdessen Fehler bzw. veraltete Snapshots erzeugen.

`meta.changes` der einzelnen Batch-Ergebnisse ist deshalb die maßgebliche Guard-Rückmeldung. Ein SQL-Fehler in einer Anweisung bricht die gesamte Transaktion ab; der Adapter rollt zurück und wirft den Fehler weiter.
