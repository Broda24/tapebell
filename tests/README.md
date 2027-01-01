# Tests

Fälle und Nachweise siehe `../testplan.md`. Ausschließlich synthetische Testdepots
verwenden. Private Testdaten und Aufzeichnungen nicht einchecken.

## Regressionstests 0.9.9 bis 0.9.17

Für 0.9.17 erzeugt `fixtures/market-research.py` aus synthetischen
yfinance-Rohdaten die Antworten des Python-Companions. Dafür benötigt
`python3` die Companion-Pakete `pandas` und `yfinance`.
`insights-companion-research.test.ts` prüft über die Node-API leere,
fehlerhafte und gemischte Antworten, die Nachrichtenabdeckung, die
erfolgreich geprüften Optionsketten und den Wechsel des Verfalls.
`insights-audit-news` prüft die Alpaca-Parameter mit einem Fetch-Stub.
`dashboard-coverage` prüft den Hinweis auf unvollständige Optionsdaten.

Für 0.9.16 prüfen `chart-grid` die getrennten Kopplungsgruppen und den Wechsel
zum Vela-Objektbaum, `guide-screener` die Zuordnung von Time & Sales und
`pine-states` die Reihenfolge asynchroner Skriptantworten. `dashboard` prüft
die Rückkehr in die erweiterte Earnings-Liste. `dashboard-coverage`,
`insights-audit-news` und `options-coverage` unterscheiden unbekannte,
fehlerhafte und erfolgreich leere Ergebnisse.

Für 0.9.15 prüft `insights-market-periods` die Kursbasis der Tages-, Wochen-
und Monatsrenditen. `dashboard-coverage`, `dashboard-data` und
`insights-audit-earnings` prüfen die Volumengewichtung, unvollständige
Earnings-Abfragen und das Kalenderlimit.

`browser/chart-grid` prüft mit echtem Vela und isolierter IndexedDB das
Wiederöffnen gekoppelter Zellen, Listener-Abbau und angedockte Werkzeuge.
`browser/guide-screener` prüft Dienstanleitungen und die fixierte Symbolspalte.
`browser/pine-states` simuliert Benachrichtigungsrechte, Replay und Skriptlisten.
`browser/dashboard` prüft zusätzlich Verlauf, Tastatur, Spaltenbreiten und
Optionsabdeckung. `options-coverage.test.ts` trennt erfolgreiche Ketten ohne
Treffer von fehlgeschlagenen Abrufen mit einem lokalen Fetch-Stub.

Für 0.9.14 prüfen `dashboard-coverage` sowie `dashboard-data` und
`insights-audit-earnings` Perioden- und Abdeckungszustände. Die aktualisierten
Browser-Tests `market-routing` und `symbol-preview` prüfen überholte Antworten,
Diagnosen, bestehende Ticker und volle Watchlists.

Für 0.9.13 prüfen `market-search` und `option-draft` die Instrument- und
Kontraktidentität. Die Browser-Tests `market-routing`, `symbol-preview`,
`options-model`, `finance-states`, `dashboard`, `navigation`, `help-palette`
und `chart-workspace` simulieren auch verzögerte Antworten und Dienstfehler.
Kontoformulare verwenden ausschließlich abgefangene Requests.

Für 0.9.12 prüfen `dashboard-localization.test.ts` und die Browser-Tests
`dashboard-localization`, `charts-localization`, `copilot-quota` und
`help-palette` die Optionshinweise, deutschen Zähler, Handelszeiten,
Kontingentwarnungen, Watchlist-Hilfe und alle drei Suchkürzel.

Für 0.9.11 prüft `browser/sidebar-escape.test.cjs` mit der installierten
Vela-Version und synthetischen Kursen das Schließen der Sidebar-Werkzeuge,
die Fokusrückgabe und den Vorrang sichtbarer Dialoge.

Für 0.9.10 prüfen `dashboard-benchmarks.test.ts` und die Dashboard-Fixture
die ETF- und Indexkennzeichnung mit eigenen Benchmarks und fehlenden Kursen.
Die Chart-Fixture prüft die Übergabe bei frühen Metadaten, abweichendem
Intervall und später eintreffenden Kursen aus einem anderen Feed im Cache.

Die neuen `node:test`-Fälle prüfen Chart-Kontext, Übergaben, Werkzeugwechsel,
Zellenauswahl, Dashboard-Ziele, Kursquellen, Benchmarks und Handelsstatus.
Die zusätzlichen Offline-Fixtures in `tests/browser` verwenden `esbuild`,
`playwright-core` und einen lokal verfügbaren Chromium-Testbrowser. Aus dem
Repo-Root: `node --test tests/browser/*.test.cjs`. Optional nutzt
`TAPEBELL_STANDALONE_CHROMIUM=1` ein vorhandenes `@sparticuz/chromium`.
Die Fixtures laufen mit synthetischen Antworten, ohne App-Server. Sie decken
auch Tastaturfokus, Textzoom, Entwürfe und abgelehnte IndexedDB-Schreibvorgänge
ab. Die Live-Abnahme erfolgt getrennt.

## Regressionstests der Vorversion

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
- `insights-audit-news.test.ts`: Marktnachrichten mit `scope=market` ohne
  Watchlist-Bezug, Companion-Fallback nur über konfiguriertes Universum und
  ehrlicher Gap ohne Quelle.
- `insights-audit-earnings.test.ts`: marktweite Earnings heute über Kalender
  oder begrenztes Universum, Leerzustand mit verständlichem Gap und
  Kurz-TTL-Cache für wiederholte Dashboard-Aufrufe.
- `market-quote-validation.test.ts`: gekreuzte/fehlende/zu breite Bücher,
  Spread-Grenzwerte (5 %, 9,9 %, 10 %, 10,1 %), nullable `bid`/`ask` samt
  `book` in `parseQuote`, Ausführungs-Ablehnung mit `invalid_book` und
  Options-IV ohne gültige Marks.
- `market-quote-history-full.test.ts`: `full=1` liest gespeicherte Historie
  ohne zusätzliche Upstream-Last, begrenzt den initialen Abruf und meldet
  unvollständige Historie über `history.limits`/`warning`; PostgreSQL-
  Integration, ohne `TAPEBELL_TEST_DB=1` übersprungen.

Die Tests nutzen `node:test` und werden mit dem vorhandenen `esbuild` gebündelt.
Die PostgreSQL-Tests laufen nur mit `TAPEBELL_TEST_DB=1` gegen eine isolierte
Testdatenbank (privater Unix-Socket, z. B. `@embedded-postgres/linux-x64` in
einem temporären Verzeichnis); ohne diese Variable werden sie übersprungen.
Die Migrationen werden aus `<cwd>/db/migrations` geladen, daher im Repo-Root
ausführen.
