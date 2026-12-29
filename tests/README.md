# Tests

Fälle und Nachweise siehe `../testplan.md`. Ausschließlich synthetische Testdepots
verwenden. Private Testdaten und Aufzeichnungen nicht einchecken.

## Neue Regressionstests (Welle 0.9.7)

- `routes.test.ts`: lesbare Routen, kanonische Legacy-Auflösung, D08-Merge,
  Alias-Routen und Eindeutigkeit.
- `market-search.test.ts`: Ranking für Teilbegriffe, Firmennamen, unscharfe
  Präfixe/Tippfehler und ETF-Metadaten der lokalen SQL-Suche.
- `dashboard-data.test.ts`: FX-Vorrang (neuerer Inverskurs), negative
  Cash-Gewichte/HHI, Basisschock auf Basiswährung, unvollständige FX,
  Xetra-Handelstag/Vortag, Bar-Fallback ohne Vortag, Options-Bid-0/Short-Leg.
- `market-history.test.ts`: PostgreSQL-Integration für Cache-Wiederverwendung,
  Live-Tail, Stale-Verhalten ohne falsche Aktualität, Rate-Limit-Fehler,
  gestaffelten IPO-Backfill mit >5000 Bars, Upsert/Duplikate, parallele
  Single-Flight-Anfragen, Lücken und Cache-Identität (Feed, Adjustment,
  Intervall).
- `search-catalog.test.ts`: lokaler SQL-Katalog mit >500 Instrumenten, Fuzzy-Treffer für ältere Einträge.
- `summary-data.test.ts`: kein Altwert nach Entfernen aller Buchungen,
  Basisdatum/-wert und Zahlungsfluss-Hinweis, Performance-Kennzeichnung und
  Ausblenden eines währungsfremden Benchmarks.

Die Tests nutzen `node:test` und werden mit dem vorhandenen `esbuild` gebündelt.
Die PostgreSQL-Tests laufen nur mit `TAPEBELL_TEST_DB=1` gegen eine isolierte
Testdatenbank (privater Unix-Socket, z. B. `@embedded-postgres/linux-x64` in
einem temporären Verzeichnis); ohne diese Variable werden sie übersprungen.
Die Migrationen werden aus `<cwd>/db/migrations` geladen, daher im Repo-Root
ausführen.
