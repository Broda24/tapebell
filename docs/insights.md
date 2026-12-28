# Modul insights · D00, D08, D09, D25, D26, D27

Stand 28.12.2026 · Phase 6. Das Backend läuft auf Node.js mit PostgreSQL 18; der Markt-Companion ist ausschließlich intern unter `http://market:8080` im Compose-Netz erreichbar. Umsetzung ohne Beispielmarktdaten. Jede fehlende Quelle, jeder fehlgeschlagene Abruf und jede nicht berechenbare Kennzahl wird als Datenlücke (`gaps`) oder `null`/`—` ausgewiesen. Es gibt keine erfundenen Preise, Kurse, Gewinne oder neutralen Ersatzsignale.

## 1. Umfang und Dateien

| Bereich | Dateien                                                                                                                                                                                                   | Inhalt                                                                                                                                                                                                                     |
| ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Web     | `apps/web/src/insights/index.tsx`, `Dashboard.tsx`, `Markets.tsx`, `Screener.tsx`, `Calendar.tsx`, `Fundamentals.tsx`, `Options.tsx`, `charts.tsx`, `shared.tsx`, `format.ts`, `types.ts`, `insights.css` | Default-Export `Insights` mit Props `FeatureProps`; eigene CSS vollständig unter `.insights-*`; Original-Vela (`@luxalgo/vela`) für den Kurschart, ECharts für Depotvergleich, Sektorperformance, Zinskurve, Payoff und IV |
| API     | `apps/api/src/insights/index.ts` und Untermodule `http.ts`, `calendar.ts`, `market.ts`, `research.ts`, `analytics.ts`, `service.ts`, `store.ts`, `types.ts`                                               | `export async function handle(ctx: Context): Promise<Response>` für `/api/insights/*`; Auth, Origin und Rate-Limit bleiben in der Shell                                                                                    |
| PostgreSQL | `db/migrations/0002_insights.sql`                                                                                                                                                                         | `insights_preferences`, `insights_seen`, `insights_read_state`, `insights_screens` (inkl. Index und 50er-Limit-Trigger)                                                                                                    |
| Doku    | `docs/insights.md`                                                                                                                                                                                        | dieser Vertrag                                                                                                                                                                                                             |

**Lead-Integration (nicht in diesem Modul geändert):**

1. Shell importiert `Insights` als Default aus `apps/web/src/insights` und rendert es für D00, D08, D09, D25, D26 und D27 mit `FeatureProps`. Die alte `apps/web/src/Dashboard.tsx` wird nicht mehr importiert und kann durch dieses Modul ersetzt werden.
2. Node.js-API-Router ruft `handle(ctx)` für Pfade unter `/api/insights/` auf. Die Shell setzt vorher Authentifizierungs-, Origin- und Rate-Limit-Prüfung durch.
3. Migration einspielen. `0002_insights.sql` ist in der fertigen Migrationsfolge eindeutig (`0001_foundation`, `0002_insights`, `0003_market`, `0004_finance`, `0005_assistant`, `0006_pine`) und referenziert `profiles(owner)` aus `0001_foundation.sql`. Die fertigen Migrationen `0004_finance.sql` und `0006_pine.sql` sind für die von D00 gelesenen Tabellen `finance_valuations`, `paper_orders`/`paper_accounts` sowie `alerts`/`alert_events` geprüft (Abschnitt 7).
4. Zusätzliche Variablen aus Abschnitt 4 bei Bedarf in der privaten Stack-Konfiguration und `compose.yaml` ergänzen.
5. D01-Übergabe ist market-seitig angebunden (Abschnitt 3.3): Die Shell ruft `go("D01", symbol)` mit Symbol auf; Modul market (`handoff.ts`, eingebunden in `ChartsPage.tsx`) konsumiert `sessionStorage["tapebell:insights:chart-handoff"]` einmalig und validiert Symbol, Intervall, Quelle/Feed und Zeitmarke (Details `docs/market.md`). Die Shell bündelt den Pine-Worker über `vite.config.mjs` unter `/compute/`; `/compute/*` trägt die CSP `default-src 'none'; script-src 'self' 'unsafe-eval'; connect-src 'none'; worker-src 'none'`.

## 2. Verhalten der Ansichten

### D00 · Heute

- **Tageskopf:** Datum, Marktsitzung je Börse (Status, nächstes Öffnen/Schließen, Feiertag, verkürzter Handelstag), Paper-Status, Basiswährung, Privatsphäre-Modus, letzter erfolgreicher Datenabruf. Die Sitzungsberechnung ist eine lokale Kalenderberechnung mit IANA-Zeitzonen und Feiertagsregeln (siehe Abschnitt 6) und als solche gekennzeichnet. Die globale Systemleiste (Provider, Sync, Uhrzeit, Verbindungsfehler) bleibt Bestandteil der Shell; das Modul liefert im Tageskopf und in den Quellenlisten die modulbezogenen Datenstände.
- **Kennzahlen:** Depotwert, Tagesergebnis absolut und in Prozent, Marktindizes und Marktstimmung, jeweils mit Quelle, Stand und Link (D13/D24/D08). Ohne Depot keine Nullwerte, sondern „—“ und Einstieg in D13/D14. Die Stimmung erklärt Komponenten, Abdeckung, Datenuniversum, Methode und Quellen; bei reiner Watchlist-Datenbasis heißt sie „Stimmung meiner Liste“, ohne ausreichende Daten „nicht verfügbar“. Fehlende Komponenten werden nicht als neutral gewertet.
- **Watchlist:** Favoriten der aktiven Watchlist mit Kurs, Tagesänderung, Sparkline (letzte 20 Tagesschlusskurse), Alarmstatus und Entfernen. Sortierung nach eigener Reihenfolge oder Tagesänderung auf-/absteigend (in PostgreSQL gespeichert). Klick auf Zeile/Symbol wählt die Vorschau, Doppelklick oder Enter auf dem Symbol öffnet D01. Auswahl und Scrollposition werden in `sessionStorage` wiederhergestellt. Symbol hinzufügen/entfernen nutzt weiterhin `commit(profile)` und die Profilvalidierung (`symbols`, max. 100).
- **Chart:** Original-Vela mit Kursbars aus `bars(symbol, interval)` (D/W/M). Umschaltbar auf „Depot vs. Benchmark“ (ECharts, indexierte Prozent aus `finance_valuations` und Benchmark-Bars über `ctx.readInternal`). Öffnen in D01 übergibt Symbol, Intervall, Quelle/Feed und optional markierten Zeitpunkt. Vela-Attribution ist sichtbar; die eingebaute Vela-Attribution wird nicht deaktiviert. **D00-Auswahl bei D01-Handoff:** Eine gültige Session-Auswahl (`sessionStorage["tapebell:insights:state:D00"].selected`) hat Vorrang; fehlt sie oder ist das Symbol nicht mehr in der Watchlist, gilt `FeatureProps.symbol` (von der Shell aus `navigate("D01", symbol)` gesetzt), sofern es in der Watchlist liegt, sonst das erste Watchlist-Symbol. Ein Watchlist-Öffnen speichert die Auswahl vor der Navigation; ein Alarm für ein Nicht-Watchlist-Symbol öffnet D01 mit diesem Symbol, lässt die D00-Watchlist-Vorschau aber unverändert. Rückkehr aus D01 stellt Auswahl, Sortierung und Scrollposition wieder her (Details Abschnitt 3.3).
- **Heute wichtig:** Tabs für Alarme, offene Paper-Orders, Risiken und Feed-Ausfälle. „Gelesen“ speichert nur den Lesestand (`insights_seen`); „Alarm deaktivieren (D06)“ ist eine getrennte Aktion und öffnet D06, ohne Regeln in D00 zu verändern. „Im Chart öffnen“ springt zum Symbol und setzt eine Vela-Zeitmarke. Alarme werden read-only aus den fertigen Spalten von `alerts`/`alert_events` gelesen (Name, Art `price`/`pine`, Prüfer `companion`, `enabled`, `last_check`, `last_triggered_at`, `last_status`, `last_error`, letzte Ereignismeldung/-wert). Offene Paper-Orders werden read-only aus `paper_orders` (nur Zustände `open`/`partial` gemäß Finance-Engine) im Join mit `paper_accounts` gelesen (Kontoname/-modus, Parameter, `created_at`, `updated_at`, `voided_qty`). D00 sendet keine Orders.
- **Nächste Earnings:** Termine für Depot- und Watchlist-Symbole mit Datum/lokaler Zeit, Zeitlage (vor/nach/während/unbekannt), Status (bestätigt/geschätzt/unbekannt), Periode und Quelle.
- **Chancen:** deklarative Treffer aus gespeicherten D09-Regeln auf Depot- und Watchlist-Symbole (Server wertet nur deklarative Bedingungen aus). Je Treffer: Auslöser, beobachteter Wert, Vergleichswert, Zeitpunkt, Datenalter, Quelle, Regelname, nächster Earnings-Termin (aus dem Dashboard geladen oder „nicht geladen“). Aktionen: Chart in D01 mit Zeitmarke, Regel in D09 öffnen, Gelesen. **Pine-Chancen (Watchlist):** Gespeicherte eigene D09-Pine-Regeln werden in D00 ausschließlich nach ausdrücklichem Klick („Pine-Chancen für Watchlist berechnen“) berechnet – keine automatische Ausführung beim Laden. Die Berechnung ist strikt auf die Watchlist begrenzt (auch bei gespeichertem Universum `market`), im UI als „Nur Watchlist · PineTS · Browser-Worker · Manuell ausgelöst · Keine Server-Pine-Ausführung“ gekennzeichnet und wiederverwendet die D09-Batch-/Worker-Logik (`runBatchedScreen` + `PineFilterClient`, `/compute/`-Worker). Je Treffer werden Auslöser (Plot, Operator, Schwelle, beobachteter Wert), Zeitpunkt, Datenalter, Quelle, nächster Earnings-Termin, Chart-Link mit Zeitmarke, Detail-Link „Regel-Details in D09“ und Gelesen angeboten. „Pine-Chancen abbrechen“ bricht Requests ab und beendet den Worker sofort; Teilergebnisse und Lücken bleiben sichtbar. Zeitbudget 3 Minuten für den gesamten D00-Pine-Lauf, maximal 50 Regeln, keine automatische Wiederholung/Fortsetzung; 429 wird über die D09-Batchlogik begrenzt wiederholt.
- **Nachrichten:** nach deterministischer Relevanz geordnet (Depot vor Watchlist vor Gesamtmarkt, dann Aktualität), Duplikate über URL/Titel gebündelt, Quelle, Zeit, Originallink (falls vorhanden), Symbols und Kennzeichnung „KI-Zusammenfassung“ nur wenn die Quelle `aiSummary` liefert. Keine KI-Zusammenfassung wird selbst erzeugt. Ein Nachrichtenausfall blockiert Kennzahlen, Stimmung, Chancen und Termine nicht, da jeder Bereich eigene Requests/Fehlerzustände besitzt.
- **Details:** Tabs „Seit dem letzten Besuch“, „Positionen“, „Termine“. „Seit dem letzten Besuch“ zeigt nur Ereignisse aus erfolgreich geladenen Modulen (Alarme mit Ereignis, Paper-Orders, Nachrichten, Chancen), filterbar nach Depot/Watchlist/Paper/Gesamtmarkt. „Sichtbare als gesehen markieren“ sendet nur diese geladenen Ereignisse mit `advance:true`; fehlgeschlagene Module erzeugen keine Lesemarke. Einzelne „Gelesen“-Aktionen senden `advance:false`. „Positionen“ zeigt ohne Depot einen Einstieg in D13/D14, mit Depot Positionswerte nur bei bekannter gleicher Währung (sonst Lücke FX). „Termine“ listet Earnings-Termine mit lokaler Zeit und Status.
- **Personalisierung:** „Anpassen“ speichert Reihenfolge und Sichtbarkeit der sechs Module (`metrics`, `watchlist`, `chart`, `today`, `opportunities`, `news`) sowie die Watchlist-Sortierung serverseitig mit Revision. Feste Modulgrößen, Gruppen Hauptbereich/Unterbereich; Zurücksetzen möglich. Beide Spaltentrenner sind per Zeiger und Pfeiltasten bedienbar und speichern `left`/`right` im Profil. Bei Konflikt (HTTP 409) bleibt die Änderung ungespeichert und die Meldung fordert zum Neuladen auf.
- **Privatsphäre:** Geldbeträge (Depotwert, Tagesergebnis, Positionswerte, Depotentwicklung) werden ausgeblendet; Prozente und Kennzahlen bleiben sichtbar.

### D08 · Märkte

- Universum konfigurierbar (`INSIGHTS_UNIVERSE`/`INSIGHTS_UNIVERSE_URL`/`INSIGHTS_SECTORS`), Heatmap nach Sektor mit gleichgewichteter Ø-Änderung, Abdeckung, Gewinner/Verlierer, fehlenden Kacheln („keine Daten“) und „Sektor unbekannt“, wenn die Zuordnung fehlt. Die Heatmap lädt höchstens `INSIGHTS_HEATMAP_UNIVERSE_LIMIT` Titel (Default 250, max. 1000) als Stichprobe; ist das gemeldete Gesamtuniversum größer, zeigen Metrik, Lücke und Hinweis „X von Y geladen; D09 prüft das Gesamtuniversum paginiert“. Die Marktbreite bezieht die Abdeckung auf das Gesamtuniversum, nicht auf die Stichprobe.
- Indizes, Volatilität, Marktbreite und Marktstimmung mit Komponenten, Abdeckung, Vergleichszeit, Session, Quellen und Lücken. Perioden `1D`, `1W` (5 Handelstage), `1M` (21 Handelstage).
- ECharts-Balkendiagramm der Sektorperformance. Klick auf eine Kachel öffnet D01.
- Ohne Universum: expliziter Leerzustand mit Konfigurationshinweis, keine Beispielsektoren.

### D09 · Screener

- Deklarative Regel: `version:1`, `universe:"watchlist"|"market"`, `match:"all"|"any"`, 0–8 Bedingungen (Feld, Operator, Wert), optionaler `pine`-Filter, Sortierung, Limit 1–200. Ohne Pine sind 1–8 Bedingungen Pflicht; mit Pine darf die deklarative Bedingungsliste leer sein (dann sind alle Titel eines Batches Kandidaten für PineTS).
- Felder: `price`, `changePercent`, `volume`, `avgVolume20`, `volumeRatio20`, `dollarVolume`, `rsi14`, `sma20`, `sma50`, `priceVsSma20Percent`, `priceVsSma50Percent`, `high20`, `distanceToHigh20Percent`, `breakout20` (boolean), `momentum20Percent`, `momentum60Percent`, `atr14Percent`. Operatoren: `gt`, `gte`, `lt`, `lte`, `eq`, `neq` (boolean nur `eq`/`neq`).
- **Eigener Pine-Filter (PineTS im Browser-Worker):** Optionales `pine`-Objekt `{ source, plot:string|null, operator, value:number, attested:boolean }` (gültig und speicherbar nur mit `attested:true`). Die UI verlangt eine ausdrückliche Bestätigung („eigenes oder von mir geprüftes Skript“, keine Fremd-/KI-ungeprüften Skripte); der Server prüft `attested:true` und verbietet statisch `strategy()`/`library()`, `import`, `request.*`, `alert()`/`alertcondition()`, Netzwerk-/JS-Muster und verlangt `//@version=5|6`, `indicator()` und mindestens ein `plot()`. Drei eigene Vorlagen (Trend+Momentum, 20-Tage-Hoch mit Volumen, RSI-Erholung) sind enthalten; der Quelltext bleibt editierbar. Die echte Berechnung läuft ausschließlich im dedizierten Vite-Worker (`new Worker(new URL("./pineFilter.worker.ts", import.meta.url))`), der als `compute/pineFilter.worker-<hash>.js` gebaut wird und unter `/compute/*` die CSP `script-src 'self' 'unsafe-eval'; connect-src 'none'; worker-src 'none'` erhält. Der Worker-Quelltext enthält keinen Netzwerkaufruf; Bars und Skript kommen per `postMessage` aus der UI. Die gebündelte Pinets-Bibliothek enthält zwar generische Provider-/Importpfade, wird aber durch die statische Quelltextprüfung (kein `import`, kein `request.*`), den Offline-Provider (leere Sekundärserien) und `connect-src 'none'` von Netzwerkzugriffen isoliert. Je Kandidat wird PineTS auf den Tagesbars ausgeführt, der letzte Wert des Plots (Titel `plot` oder erster Plot) gegen `operator`/`value` geprüft und als `{value, plotKey, matched, error}` an die Zeile gehängt. Fehlende/zu kurze Bars, Compile-/Laufzeitfehler, fehlender Plot, `NaN` oder Zeitüberschreitung (20 s je Pine-Job) erscheinen als Lücken `area:"pine"`; der Worker wird bei Abbruch oder Timeout per `terminate()` beendet. Eine deklarative Bedingungsliste wirkt als Vorfilter (Kandidaten), PineTS als finale Bedingung. Serverseitig läuft kein Pine; D00 berechnet gespeicherte Pine-Regeln nur auf ausdrückliche Benutzeranforderung für die Watchlist im Browser-Worker (D00-Abschnitt).
- **Vollmarkt paginiert in kleinen Batches, kapazitätsbegrenzt:** Der Client fordert Batches über `POST /screens/run` mit `{ rule, symbols, batchSize:20, offset, cursor }` an. Der Server begrenzt jeden Batch auf die tatsächliche Kapazität `screenBatchCapacity` (mit Alpaca 40; ohne Alpaca `min(INSIGHTS_INTERNAL_SYMBOL_LIMIT, INSIGHTS_INTERNAL_BARS_LIMIT)`, Default min(20, 12) = **12**), meldet die verwendete `batch.batchSize` und erhöht `nextOffset` um die tatsächlich geladenen Symbole. Der Client übernimmt die gemeldete Batchgröße für alle Folgebatches; dadurch werden bei einem 20er-Wunsch ohne Alpaca niemals systematisch 8 Titel pro Batch übersprungen. Überliefert eine Universumsquelle mehr Einträge als angefordert, kürzt der Server auf die Kapazität und setzt per `offset` fort (nie per Cursor über den Rest hinweg). Das Universum wird über `offset`/`limit`/`cursor` paginiert (`nextOffset`/`nextCursor`/`total`/`done`); Quellen ohne Pagination werden serverseitig in Seiten zerlegt. Globale Sortierung und Limit werden über alle Batches angewendet. „Abbrechen“ bricht den laufenden Batch-Request ab und beendet den Pine-Worker; Treffer, Abdeckung, Batchanzahl und Lücken bleiben als Teilergebnis sichtbar. `INSIGHTS_UNIVERSE_LIMIT` ist bis 20.000 konfigurierbar; das Client-Sicherheitslimit beträgt 20.000 Batches (mindestens 20.000 Titel auch bei Kapazität 1) – kein Abbruch bei 10.000.
- **Rate-Limit, Pacing und Zeitbudget:** Die Node.js-API-Shell erlaubt 60 Anfragen/Minute je Eigentümer. Sequenzielle Batches werden deshalb mit mindestens 1,1 s Abstand gestartet (≈ 54,5 Batches/Minute inkl. Reserve für andere Shell-Aufrufe). HTTP 429 wird höchstens zweimal (insgesamt 3 Versuche) mit begrenztem Backoff 2 s / 4 s wiederholt; danach bricht der Lauf mit Fehlermeldung und Teilergebnis ab (keine Endlosschleife). Ein Zeitbudget von 5 Minuten je Abschnitt wird vor jedem Batch und während Wartezeiten geprüft; ein laufender Batch (Fetch max. 45 s, Pine max. 20 s) darf zu Ende laufen. Bei Erreichen des Budgets entsteht ein expliziter Zwischenstand mit „Fortsetzen“-Button (setzt am nächsten `offset`/`cursor` mit aggregierten Treffern fort) – keine automatische Fortsetzung. Der Client hat zusätzlich ein Sicherheitslimit von 20.000 Batches; nicht fortschreitende Pagination wird mit Lücke beendet.
- Gespeicherte Screens in PostgreSQL (max. 50 je Eigentümer), Revisionierung, Konfliktmeldung bei 409. Dieselbe gespeicherte Regel kann in D09 auf Watchlist oder Markt laufen; D00 wendet Regeln ohne Pine auf Depot+Watchlist an.
- Ergebnis zeigt Abdeckung (angefragt/bewertet/deklarative Kandidaten/finale Treffer/zurückgegeben/ohne Daten, Batches, geprüfte Titel, bekannte Gesamtzahl), Fortschritt während des Laufs, Sparkline, Kennzahlen, Quelle/Stand/Verzögerung und bei Pine-Regeln die PineTS-Ausgabe. Fehlende Historie, zu kurze Historie (<61 Tagesbars), fehlende Kurse und Pine-Fehler stehen in den Hinweisen. Klick auf Symbol öffnet D01 mit Symbol, Intervall D und Quelle.

### D25 · Kalender

- Makro-/Zentralbanktermine mit Typ, Region, Bedeutung, Periode, Status, Actual/Estimate/Previous, Einheit, Revision, Änderungszeit, Quelle, Stand und Originallink. Filter nach Typ, Bedeutung, Region; Zeitraum -7/+30 Tage als Standard, anwendbar, maximal 400 Tage.
- Alle Zeiten werden UTC gespeichert und mit `Intl`/IANA-Zeitzone des Profils inklusive Sommerzeit angezeigt; die UTC-Zeit steht zusätzlich in der Zeile. Ganztägige Termine werden nicht in eine Zeitzone verschoben.
- Zinskurve: Laufzeiten mit Rendite, Stand je Laufzeit, Quelle, As-of und Revision, zusätzlich ECharts-Linie ohne Interpolation. Fehlende Laufzeiten bleiben leer.
- Quellen: `INSIGHTS_CALENDAR_URL`/`INSIGHTS_YIELD_CURVE_URL` als externe, feste HTTPS-JSON-Quellen (empfohlen; optionale Bearer-Token) oder Companion-Fallback `kind=calendar`/`kind=yields`. Externe feste HTTPS-URLs sind für D25 ausdrücklich zulässig; das Companion-Token wird ausschließlich an den Companion gesendet, nicht an diese Quellen. Der Companion aus Phase 2 implementiert `calendar`/`yields` nicht und antwortet mit 422; die Lücke wird dann explizit angezeigt (siehe `docs/market.md`).

### D26 · Fundamentaldaten

- Symbolwahl aus Watchlist oder Eingabe; Quelle ist der yfinance Companion (`kind=financials` und `kind=earnings`, getrennt geladen).
- Periodenvergleich (Quartale/Geschäftsjahre) mit zwei auswählbaren Perioden, Berichtsende, Einheit, Währung, fehlenden Werten („nicht gemeldet“), Differenz und Prozentänderung nur bei gleicher Währung/Einheit. Berechnete Margen (Brutto, operativ, Netto, FCF, Cash Conversion) nur aus gemeldeten Werten.
- Earnings-Tabelle mit lokalem Datum/Uhrzeit, Status bestätigt/geschätzt/unbekannt, Zeitlage vor/nach/während/unbekannt, Periode, EPS-/Umsatz-Schätzung und -Ist, Quelle/Stand. Datum ohne Uhrzeit bleibt ohne Uhrzeit.
- Companion liefert keine verlässliche Uhrzeit vor/nach Börsenschluss: `session:"unknown"` bleibt sichtbar; `confirmed` nur bei berichtetem EPS. Es werden keine Termine oder Werte ergänzt.

### D27 · Optionsanalyse

- Symbol und Verfall wählen; Kette von Companion `kind=options` (max. 300 Kontrakte je Seite laut Companion; `truncated` wird als Lücke gemeldet). Basiswertkurs, Feed und Verzögerung (`delayed`) werden angezeigt; fehlende Verzögerungsangabe heißt „Verzögerung unbekannt“.
- Kette mit Strike, ITM, Bid/Ask/Mark/Last, IV, Delta/Gamma/Theta/Vega, Open Interest, Volumen. Fehlende Griechen (yfinance) bleiben „—“.
- Kontrakte lassen sich als Kauf/Verkauf-Legs hinzufügen (Kauf zu Ask, Fallback Mark; Verkauf zu Bid, Fallback Mark). Schnellauswahl: Long Call ATM, Long Put ATM, Straddle ATM. Verfallswechsel leert Legs.
- Szenario bei Verfall: Innerer Wert je Leg minus Einstiegsprämie, Multiplikator und Menge; Netto-Prämie (Credit/Debit), Break-even im dargestellten Bereich, max. Gewinn/Verlust („unbegrenzt“ bei Short Calls mit Netto-Call-Exposure), Zielkurs-Szenario und +/−-Prozent-Szenarien, ECharts-Payoff und Ergebnistabelle. Keine Gebühren, Steuern, Zinsen, Volatilitätseffekte oder Frühausübung; ausdrücklich Modellrechnung, keine Anlageberatung und keine Order.
- Kettenkennzahlen aus echten Daten: Put/Call-OI-Verhältnis, Max Pain (Minimierung der Halterverluste aus OI × innerer Wert), ATM-Straddle-Mark am nächsten Strike mit erwarteter Bewegung in Prozent, ATM-IV Call/Put. IV-Streuung nach Strike als ECharts-Scatter. Fehlende Eingaben ergeben „—“ mit Begründung.

## 3. Schnittstellen

Alle Antworten sind JSON mit `Cache-Control: private, no-store`, `X-Content-Type-Options: nosniff`; Fehler `{ error: <ApiError>, message?: string, ... }`. Die Shell prüft Authentifizierung, Origin und Rate-Limit. Schreibende Aufrufe verlangen `Content-Type: application/json` und maximal 32 KiB Body.

### 3.1 Client-Helfer

- Gemeinsame Helfer `api<T>(path, body?, signal?)` (GET oder POST JSON) und `bars(symbol, interval?, signal?)` aus `apps/web/src/feature.ts`.
- Da `api` nur GET/POST sendet, sind alle Mutationen zusätzlich als POST erreichbar (`POST /preferences`, `POST /screens/:id`, `POST /screens/:id/delete`). Die REST-Varianten `PUT`/`DELETE` bleiben ebenfalls verfügbar.
- Das Modul nutzt `bars()` für D00/D08-Charts und `api()` für alle eigenen Endpunkte. Jede Ressource hat einen eigenen Abort-Controller, ein Zeitlimit und einen Fehlerzustand; vorherige Daten bleiben bei fehlgeschlagener Aktualisierung mit Stale-Hinweis sichtbar.

### 3.2 API-Endpunkte unter `/api/insights/`

| Methode   | Pfad                                                                 | Zweck                                                                                                                                            |
| --------- | -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| GET       | `config`                                                             | Konfigurationsstatus (nur Booleans, Limits, Index-/Volatilitäts-/Benchmark-Symbol; keine Secrets)                                                |
| GET       | `dashboard?symbols=AAPL,MSFT&market=USA&zone=Europe/Berlin`          | D00-Aggregat: Sitzung, Depot, Watchlist, Indizes, Volatilität, Stimmung, Alarme/Orders/Risiken/Feed-Lücken, Earnings, Lesestand, Quellen, Lücken |
| GET       | `market?symbols=<watchlist>&period=1D\|1W\|1M&market=USA`            | D08: Universum, Sektoren, Heatmap-Zellen, Indizes, Volatilität, Stimmung, Abdeckung                                                              |
| GET       | `opportunities?portfolio=AAPL&watchlist=MSFT,NVDA`                   | D00-Chancen aus deklarativen D09-Regeln (Server); Pine-Regeln werden nur im Browser auf Klick berechnet (D00)                                    |
| GET       | `news?portfolio=AAPL&watchlist=MSFT&limit=30`                        | Nachrichten für Depot, Watchlist, Gesamtmarkt (max. 60)                                                                                          |
| GET       | `performance?range=1M&benchmark=SPY&currency=EUR`                    | Depotentwicklung gegen Benchmark aus `finance_valuations` + Benchmark-Bars via `ctx.readInternal`                                                |
| GET       | `preferences`                                                        | `{ prefs, revision, updatedAt }`                                                                                                                 |
| PUT, POST | `preferences`                                                        | Body `{ prefs, revision }`; Revision 0 legt an, sonst optimistisches Update; 409 bei Konflikt                                                    |
| GET       | `seen`                                                               | `{ lastSeenAt, seenCount, seenIds }` (`seenIds`: bis 500 zuletzt gelesene Ereignisse der letzten 30 Tage)                                        |
| POST      | `seen`                                                               | Body `{ events:[{id,time}], advance?:boolean }`; max. 200 Ereignisse; `advance:true` hebt `lastSeenAt` zusätzlich an                             |
| GET       | `screens`                                                            | `{ screens: SavedScreen[] }`                                                                                                                     |
| POST      | `screens`                                                            | Body `{ name, rule }`; legt an (201), max. 50                                                                                                    |
| PUT, POST | `screens/:id`                                                        | Body `{ name, rule, revision }`; 404/409                                                                                                         |
| DELETE    | `screens/:id?revision=N`                                             | Löschen mit Revision                                                                                                                             |
| POST      | `screens/:id/delete`                                                 | Body `{ revision }`; Löschen über den gemeinsamen POST-Helfer                                                                                    |
| POST      | `screens/run`                                                        | Batch: Body `{ rule, symbols:string[], batchSize?:1..40, offset?:>=0, cursor?:string                                                             | null }`; liefert Kandidaten, `series`(bei Pine),`batch:{nextOffset,nextCursor,total,done}` |
| GET       | `calendar?from=YYYY-MM-DD&to=YYYY-MM-DD&types=macro,centralbank,...` | D25: Termine, Zinskurve, Quellen, Lücken; Standard -7/+30 Tage, max. 400 Tage                                                                    |
| GET       | `fundamentals?symbol=AAPL`                                           | D26: Perioden, Kennzahlen, Earnings-Termine, Lücken                                                                                              |
| GET       | `options?symbol=AAPL&expiration=YYYY-MM-DD`                          | D27: Basiswert, Verfälle, Kette, Lücken                                                                                                          |

**Wesentliche Antwortformen (gekürzt):**

```ts
type Gap = {
  area: string;
  code:
    | "unconfigured"
    | "unavailable"
    | "invalid_response"
    | "timeout"
    | "partial"
    | "omitted";
  message: string;
  symbols?: string[];
};
type SourceStatus = {
  name: string;
  role: string;
  configured: boolean;
  ok: boolean;
  asOf: number | null;
  message?: string;
};

type Dashboard = {
  generatedAt: number;
  lastSuccessAt: number | null;
  market: string;
  zone: string;
  sessions: VenueSession[];
  session: VenueSession;
  portfolio: {
    available: boolean;
    value: number | null;
    day: number | null;
    dayPercent: number | null;
    currency: string | null;
    positions: {
      symbol: string;
      quantity: number;
      price: number | null;
      currency: string | null;
      changePercent: number | null;
      value: number | null;
      time: number | null;
      source: string | null;
    }[];
    source: string | null;
    asOf: number | null;
    gap: string | null;
  };
  watchlist: {
    symbol: string;
    price: number | null;
    change: number | null;
    changePercent: number | null;
    currency: string | null;
    time: number | null;
    feed: string | null;
    delayed: boolean | null;
    source: string | null;
    sparkline: number[] | null;
    alerts: { active: number; lastEventAt: number | null };
  }[];
  indices: IndexQuote[];
  volatility: { symbol: string; label: string; quote: Quote | null };
  sentiment: Sentiment;
  benchmark: string;
  today: {
    alerts: AlertItem[];
    orders: PaperOrderItem[];
    risks: RiskItem[];
    feedFailures: Gap[];
  };
  earnings: EarningsEvent[];
  readState: {
    lastSeenAt: number | null;
    seenCount: number;
    seenIds: string[];
  };
  universe: {
    name: string;
    source: string;
    configured: boolean;
    total: number;
  };
  gaps: Gap[];
  sources: SourceStatus[];
};

type VenueSession = {
  exchange: string;
  timezone: string;
  state: "open" | "pre" | "post" | "closed";
  nextOpen: number | null;
  nextClose: number | null;
  asOf: number;
  earlyClose: boolean;
  holiday: string | null;
  source: string;
  coverage: string;
};

type Sentiment = {
  basis: "market" | "watchlist" | "unavailable";
  score: number | null;
  label: string;
  method: string;
  components: {
    indices: {
      available: boolean;
      score: number | null;
      averageChangePercent: number | null;
      coverage: number;
      total: number;
      missing: string[];
    };
    breadth: {
      available: boolean;
      score: number | null;
      advancers: number;
      decliners: number;
      unchanged: number;
      coverage: number;
      total: number;
      reason: string | null;
    };
    volatility: {
      available: boolean;
      score: number | null;
      level: number | null;
      changePercent: number | null;
      symbol: string;
      reason: string | null;
    };
  };
  asOf: number | null;
  sources: string[];
};

type ScreenerPine = {
  source: string;
  plot: string | null;
  operator: "gt" | "gte" | "lt" | "lte" | "eq" | "neq";
  value: number;
  attested: boolean;
};
type ScreenerRule = {
  version: 1;
  universe: "watchlist" | "market";
  match: "all" | "any";
  conditions: {
    field: string;
    operator: "gt" | "gte" | "lt" | "lte" | "eq" | "neq";
    value: number | boolean;
  }[];
  pine: ScreenerPine | null;
  sort: { field: string; direction: "asc" | "desc" };
  limit: number;
};
// POST /screens/run: ein Batch; der Client aggregiert Batches, sortiert global und limitiert.
type ScreenRunBatch = {
  generatedAt: number;
  asOf: number | null;
  rule: ScreenerRule;
  universe: string;
  batch: {
    scope: "watchlist" | "market";
    offset: number;
    cursor: string | null;
    batchSize: number;
    loaded: number;
    nextOffset: number | null;
    nextCursor: string | null;
    total: number | null;
    done: boolean;
  };
  rows: ScreenerRow[]; // deklarative Kandidaten (ohne Pine: Treffer im Batch)
  series: {
    symbol: string;
    bars: DailyBar[];
    source: string;
    time: number | null;
    delayed: boolean | null;
  }[]; // nur bei Pine
  coverage: {
    requested: number;
    evaluated: number;
    matched: number;
    returned: number;
    missing: number;
  };
  gaps: Gap[];
  sources: SourceStatus[];
};
```

`SavedScreen` = `{ id: "scr_<uuid>", name, rule, revision, createdAt, updatedAt }`. `DashboardPreferences` = `{ version:1, moduleOrder: ModuleId[], hiddenModules: ModuleId[], watchlistSort:"custom"|"change-desc"|"change-asc" }` mit allen sechs Modulen als eindeutiger Permutation.

**Gemeinsame Request-Verträge (Client ↔ API):**

- `Quote`: `{ symbol, price:number|null, previousClose:number|null, change:number|null, changePercent:number|null, bid:number|null, ask:number|null, time:number|null, feed:string|null, delayed:boolean|null, currency:string|null, source:string }`.
- `EarningsEvent`: `{ symbol, date:"YYYY-MM-DD"|null, time:number|null, session:"before"|"after"|"during"|"unknown", status:"confirmed"|"estimated"|"unknown", fiscalPeriod:string|null, epsEstimate, epsActual, revenueEstimate, revenueActual, source, updatedAt:number|null }`.
- `FinancialPeriod`: `{ periodEnd, fiscalPeriod, periodType:"quarter"|"annual", reportedAt:number|null, currency:string|null, unit:string, values:{ revenue, grossProfit, operatingIncome, netIncome, epsDiluted, totalAssets, totalLiabilities, totalEquity, operatingCashFlow, capitalExpenditure, freeCashFlow, dividendsPerShare } }` (Werte `number|null`).
- `OptionContract`: `{ contractSymbol, type:"call"|"put", strike, expiration, bid, ask, last, mark, impliedVolatility, delta, gamma, theta, vega, rho, openInterest, volume, inTheMoney, multiplier, currency }`; `impliedVolatility` ist ein Dezimalverhältnis (0,25 = 25 %).
- `CalendarEvent`, `YieldCurve`, `YieldPoint`, `NewsItem`, `MarketSector`, `MarketCell` sind in `apps/web/src/insights/types.ts` und `apps/api/src/insights/types.ts` spiegelbildlich definiert. Änderungen müssen in beiden Dateien und in diesem Dokument erfolgen.

**Fehlercodes:** 400 `invalid` (ungültige Parameter/Regel/Body), 404 `not_found`, 405 `invalid` mit `Allow`-Header, 409 `conflict` (Revision, Limit), 413 `invalid` (Body zu groß), 415 `invalid` (kein JSON), 503 `unavailable` (unerwarteter Fehler). Fachliche Datenlücken sind kein HTTP-Fehler, sondern `200` mit `gaps`.

### 3.3 Übergabe an andere Ansichten

- `openChart(go, symbol, { interval, feed, source, markTime, markLabel })` speichert `{ symbol, interval, feed, source, markTime, markLabel, createdAt }` unter `sessionStorage["tapebell:insights:chart-handoff"]` und ruft `go("D01", symbol)`. Die Shell setzt damit `chosen` und übergibt das Symbol als `FeatureProps.symbol` an D01. **Market konsumiert die Übergabe jetzt vollständig:** `apps/web/src/market/handoff.ts` / `ChartsPage.tsx` lesen und validieren den Schlüssel einmalig (Symbol, Intervall, Quelle/Feed, Zeitmarke, Ablauf), stellen Intervall/Quelle ein und setzen die Zeitmarke samt sichtbarem Bereich; Abweichungen werden angezeigt (`docs/market.md`). Die D00-Vorschauauswahl wird vor dem Öffnen in `sessionStorage["tapebell:insights:state:D00"]` gesichert; eine gültige gespeicherte Auswahl hat beim Zurückkehren Vorrang vor `FeatureProps.symbol`, danach gilt das übergebene Symbol (falls in der Watchlist), sonst das erste Watchlist-Symbol. Ein Nicht-Watchlist-Alarm öffnet D01 nur mit dem Symbol und verändert die D00-Watchlist-Vorschau nicht.
- `openScreenerRule(go, ruleId)` speichert `sessionStorage["tapebell:insights:screener-handoff"]`; D09 liest die ID beim Laden, wählt die gespeicherte Regel, stellt auch den Pine-Filter wieder her und startet den Batchlauf.
- D00-Lesestand/Layout: `sessionStorage["tapebell:insights:state:D00"]` enthält `{ selected, scroll }`; Profil `left`/`right` bleibt über `commit(profile)` gespeichert; Modulpräferenzen liegen in PostgreSQL.

### 3.4 Modulübergreifende Aufrufe und Abhängigkeiten

| Aufruf                                                                                 | Vertrag                                                                                                                                                                                      | Verhalten bei Fehlen                                                                    |
| -------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| `GET /api/finance/summary` über `ctx.readInternal`                                     | `{ value:number\|null, day:number\|null, currency:string, positions:{symbol:string, quantity:number}[] }`                                                                                    | `portfolio.available=false`, explizite Lücke; keine erfundenen Werte                    |
| `finance_valuations` (PostgreSQL, lesend, nur `ctx.owner`; bestätigt)                          | Spalten `owner, as_of (UTC-Sekunden), currency, value (Dezimalstring)` aus `0004_finance.sql`                                                                                                | weniger als 2 Bewertungen im Zeitraum → Lücke; keine Schätzung aus aktuellen Positionen |
| Benchmark `GET /api/market/bars?symbol=<benchmark>&interval=D` über `ctx.readInternal` | `Series` wie `feature.ts`                                                                                                                                                                    | Benchmark-Linie fehlt, Lücke mit Grund; keine Portfolio-Schätzung                       |
| `GET /api/market/quote?symbol=` über `ctx.readInternal`                                | `{ symbol, bid, ask, price, time, feed, delayed, currency }`                                                                                                                                 | Symbol gilt als nicht verfügbar; keine stillen Ersatzdaten                              |
| `GET /api/market/bars?symbol=&interval=D` über `ctx.readInternal`                      | `Series` wie `feature.ts`                                                                                                                                                                    | Bars/Sparkline/Benchmark fehlen, Lücke                                                  |
| PostgreSQL `alerts`, `alert_events` (lesend; `0001` + `0006_pine.sql`)                         | `name, kind, checker, enabled, last_check, last_triggered_at, last_status, last_error, rule`; Ereignisse `message, value, occurred_at`                                                       | Lesefehler wird als Lücke in „Heute wichtig“ gemeldet                                   |
| PostgreSQL `paper_orders` + `paper_accounts` (lesend; `0001` + `0004_finance.sql`)             | nur `state IN ('open','partial')`; `instrument, parameters, created_at, updated_at, voided_qty`, Kontoname/-modus                                                                            | Lesefehler wird als Lücke in „Heute wichtig“ gemeldet                                   |
| PostgreSQL `insights_*` (lesend/schreibend)                                                    | eigene Migration `0002_insights.sql`                                                                                                                                                         | siehe Abschnitt 7                                                                       |
| Companion `http://market:8080/v1/research` (festes internes Ziel) | Bearer `MARKET_COMPANION_TOKEN`; `redirect:"error"`; keine weiteren Header | ohne Token unkonfiguriert, keine Anfrage; Weiterleitungen werden abgelehnt |
| Externe feste HTTPS-Quellen (D25 Kalender/Zinskurve, News, Universum)                  | `INSIGHTS_CALENDAR_URL`, `INSIGHTS_YIELD_CURVE_URL`, `INSIGHTS_NEWS_URL`, `INSIGHTS_UNIVERSE_URL`                                                                                            | Lücke; kein Same-Origin-Ersatz                                                          |

**Interne Aufrufe:** Es gibt keinen Same-Origin-Netzwerkaufruf mit weitergeleitetem JWT/Cookie mehr. `internalGetJson` nutzt ausschließlich `ctx.readInternal(target, signal)` der Shell (in-process, mit Timeout und JSON-Prüfung); fehlt `ctx.readInternal`, wird der Aufruf fail-closed als Lücke gemeldet. Die aktuelle Shell-Allowlist umfasst `/api/market/bars`, `/api/market/quote` und `/api/finance/summary`; weitere Pfade werden nicht aufgerufen. Ohne Alpaca sind interne Abrufe auf `INSIGHTS_INTERNAL_SYMBOL_LIMIT` (Default 20) bzw. `INSIGHTS_INTERNAL_BARS_LIMIT` (Default 12) begrenzt und weisen Auslassungen aus. Bei konfiguriertem Alpaca werden Kurse/Bars direkt bei Alpaca geladen (Chunks von 50 Symbolen bzw. 20 Symbolen für Bars, max. 3 Seiten je Chunk); Sonderzeichen-Symbole mit `^` (z. B. `^VIX`) werden bei Alpaca nicht unterstützt und über `ctx.readInternal` an `/api/market/quote` versucht. Es findet kein stiller Feedwechsel statt; jede Quote trägt `source`, `feed`, `delayed`.

**Depotentwicklung (bestätigt):** Es wird kein optionaler `/api/finance/performance`-Endpunkt aufgerufen. `fetchPortfolioPerformance` liest ausschließlich `finance_valuations` für `ctx.owner` und die Benchmark-Tagesbars über `ctx.readInternal` (`/api/market/bars`), indexiert beide Reihen auf 0 % zum ersten Bewertungstag und kennzeichnet die Quelle `finance_valuations + market.bars`. Ohne mindestens zwei Bewertungen oder passende Benchmark-Kurse bleibt die ECharts-Kurve eine sichtbare Lücke.

**Companion-Zugriff (direkt):** `research.ts` sendet bei direkten Aufrufen ausschließlich an das feste Ziel `http://market:8080/v1/research` den Header `Authorization: Bearer <MARKET_COMPANION_TOKEN>`; es gibt keine Companion-URL-Variable, keine Token-Aliase und keine zusätzlichen Zugriffsheader. Das Secret kann nur an dieses Ziel gelangen. Alle Companion-Fetches nutzen `redirect:"error"`; Weiterleitungen werden abgelehnt. Die generischen Quellen (`configuredSource`) und Alpaca erhalten dieses Token nicht. `fetchCalendar`/`fetchYieldCurve` nutzen den Companion nur als Fallback, falls keine dedizierte URL gesetzt ist; der Phase-2-Companion lehnt `calendar`/`yields` mit 422 ab, was als Lücke sichtbar wird.

## 4. Umgebungsvariablen (nur serverseitig)

Keine Werte im Repository, keine Secrets im Client oder in Antworten. `GET /api/insights/config` meldet nur Konfigurationsstatus und Limits.

| Variable                                                                                          | Verwendung                                                                                                                                                                                                                                                                                      |
| ------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ALPACA_API_KEY`, `ALPACA_API_SECRET`                                                             | Alpaca-Marktdatenschlüssel; fehlen sie, gilt Alpaca als nicht konfiguriert. Kein Trading-/Paper-Host                                                                                                                                                                                            |
| `ALPACA_DATA_URL` (Alias `ALPACA_DATA_BASE_URL`)                                                  | Nur `https://data.alpaca.markets`, ohne Weiterleitungen.                                                                                                                                                                                                                                        |
| `ALPACA_FEED`                                                                                     | `iex` (Teilmarkt, Verzögerung über `ALPACA_IEX_DELAYED`), `sip` (Echtzeit nur mit `ALPACA_SIP_REALTIME=true`), `delayed_sip` und `otc` (als verzögert gekennzeichnet).                                                                                                                          |
| `ALPACA_ADJUSTMENT`                                                                               | `all` (Default), `split`, `dividend`, `raw` für Tagesbars                                                                                                                                                                                                                                       |
| `MARKET_COMPANION_TOKEN` | Bearer-Token Node.js-Backend/`insights` ↔ Companion; einziges Companion-Secret, festes Ziel `http://market:8080` im Compose-Netz; keine Aliase |
| `INSIGHTS_CALENDAR_URL` / `INSIGHTS_CALENDAR_TOKEN`                                               | dedizierte feste HTTPS-JSON-Kalenderquelle (D25, empfohlen); Token optional, Fallback `INSIGHTS_SOURCE_TOKEN`                                                                                                                                                                                   |
| `INSIGHTS_YIELD_CURVE_URL` / `INSIGHTS_YIELD_CURVE_TOKEN`                                         | dedizierte feste HTTPS-JSON-Zinskurvenquelle (D25); Token optional, Fallback `INSIGHTS_SOURCE_TOKEN`                                                                                                                                                                                            |
| `INSIGHTS_NEWS_URL` / `INSIGHTS_NEWS_TOKEN`                                                       | dedizierte Nachrichtenquelle; hat Vorrang vor Alpaca/Companion; Token optional, Fallback `INSIGHTS_SOURCE_TOKEN`                                                                                                                                                                                |
| `INSIGHTS_UNIVERSE_URL` / `INSIGHTS_UNIVERSE_TOKEN`                                               | optionales Marktuniversum als JSON, Pagination über `offset`/`limit`/`cursor`; Token optional, Fallback `INSIGHTS_SOURCE_TOKEN`                                                                                                                                                                 |
| `INSIGHTS_SOURCE_TOKEN`                                                                           | gemeinsamer Bearer-Token für dedizierte JSON-Quellen, falls kein quellspezifischer Token gesetzt ist (wird nie an den Companion gesendet)                                                                                                                                                                     |
| `INSIGHTS_UNIVERSE`                                                                               | kommagetrennte Symbole (bis `INSIGHTS_UNIVERSE_LIMIT`; vollständige Listen statt harter 100-Grenze möglich)                                                                                                                                                                                     |
| `INSIGHTS_UNIVERSE_NAME`                                                                          | Anzeigename des Universums                                                                                                                                                                                                                                                                      |
| `INSIGHTS_SECTORS`                                                                                | JSON-Objekt `{ "AAPL": "Technology", ... }`; fehlende Zuordnung wird als „Sektor unbekannt“ und Lücke gemeldet                                                                                                                                                                                  |
| `INSIGHTS_UNIVERSE_LIMIT`                                                                         | Gesamtlimit für Universum/D09-Batches: 1–20.000, Default 5000; Überschreitung wird als Lücke `omitted` gemeldet                                                                                                                                                                                 |
| `INSIGHTS_DASHBOARD_UNIVERSE_LIMIT`                                                               | Stichprobe für D00-Marktbreite: 1–200, Default 50; Gesamtzahl bleibt sichtbar, Abdeckung wird auf das Gesamtuniversum bezogen                                                                                                                                                                   |
| `INSIGHTS_HEATMAP_UNIVERSE_LIMIT`                                                                 | Stichprobe für D08-Heatmap: 1–1000, Default 250; D09 prüft das Gesamtuniversum paginiert                                                                                                                                                                                                        |
| `INSIGHTS_INDEX_SYMBOLS`                                                                          | Standard `SPY,QQQ,DIA,IWM`; `none` deaktiviert Indizes; max. 8                                                                                                                                                                                                                                  |
| `INSIGHTS_VOLATILITY_SYMBOL`                                                                      | Standard `^VIX`; erfordert Marktroute/Companion, Alpaca-Snapshots unterstützen `^` nicht                                                                                                                                                                                                        |
| `INSIGHTS_BENCHMARK`                                                                              | Standard `SPY`                                                                                                                                                                                                                                                                                  |
| `INSIGHTS_EARNINGS_SYMBOL_LIMIT`                                                                  | 1–20, Default 10; Begrenzung der Companion-Earnings-Abfragen je Dashboard                                                                                                                                                                                                                       |
| `INSIGHTS_INTERNAL_SYMBOL_LIMIT`                                                                  | 1–40, Default 20; Limit interner Kursabfragen ohne Alpaca                                                                                                                                                                                                                                       |
| `INSIGHTS_INTERNAL_BARS_LIMIT`                                                                    | 1–40, Default 12; Limit interner Tagesbars-Abfragen ohne Alpaca                                                                                                                                                                                                                                 |

**D09-Batchkapazität:** `screenBatchCapacity = 40` mit Alpaca, sonst `min(40, INSIGHTS_INTERNAL_SYMBOL_LIMIT, INSIGHTS_INTERNAL_BARS_LIMIT)` (Default `min(20, 12) = 12`). `/api/insights/config` meldet `limits.screenBatchSize = min(20, Kapazität)` und `limits.screenBatchMax = Kapazität`; `POST /screens/run` begrenzt jeden Batch auf diese Kapazität und liefert die tatsächliche `batch.batchSize`. Die Node.js-API-Shell begrenzt auf 60 Anfragen/Minute; der Client wartet sequenziell mindestens 1,1 s zwischen Batches, wiederholt 429 höchstens zweimal (2 s/4 s Backoff) und beendet nach 5 Minuten je Abschnitt mit ausdrücklichem „Fortsetzen“ (siehe D09).

Dedizierte JSON-Quellen müssen HTTPS nutzen (ausgenommen `localhost`/`127.0.0.1` für lokale Entwicklung), dürfen keine Zugangsdaten in der URL tragen und werden mit Timeout (9–12 s) und 2-MB-Antwortgrenze gelesen. Sie sind ausschließlich serverseitig konfiguriert; es werden keine benutzergesteuerten URLs abgerufen (kein SSRF-Pfad).

## 5. Erwartete Datenformate der Quellen

### 5.1 yfinance Companion

Der Companion aus `services/market-python` liefert `/v1/research` (Root-Alias `/research`) direkt mit `symbol`, `kind`, `source`, `fetchedAt`, `asOf`, `delayed`, `missing`, `gaps` und den Nutzdaten. **Direkter Zugriff:** `research.ts` sendet `Authorization: Bearer <MARKET_COMPANION_TOKEN>` ausschließlich an das feste Ziel `http://market:8080/v1/research`; es gibt keine Companion-URL-Variable, keine Token-Aliase und keine zusätzlichen Zugriffsheader. Alle Aufrufe nutzen `redirect:"error"`; Weiterleitungen werden nicht verfolgt. Die Normalisierer in `apps/api/src/insights/research.ts` sind mit `docs/market.md` Abschnitt 3.4 abgestimmt:

- `financials`: `periods[]` mit `periodEnd`, `periodType`, `fiscalPeriod`, `reportedAt`, `currency`, `unit`, `values` (inkl. `dividendsPerShare: null` und zusätzlicher Felder, die ignoriert werden). Höchstens 5 Jahres- und 8 Quartalsperioden; keine Skalierung.
- `earnings`: `events[]` mit `date`, `time:null`, `session:"unknown"`, `status`, `epsEstimate`, `epsActual`, `revenueEstimate`, `revenueActual:null`, `fiscalPeriod:null`, `source`; `calendar` wird nicht als Ereignis erfunden (der Companion fügt `nextDate` bereits als `estimated` in `events` ein).
- `options`: `underlying`, `expirations` (ISO-Daten oder Objekte), `expiration`, `chain:{ expiration, asOf, delayed, feed, source, calls, puts, truncated }`; Optionszeilen mit `strike`, `expiration`, `lastPrice`/`last`, `bid`, `ask`, `volume`, `openInterest`, `impliedVolatility`, `inTheMoney`, `currency`, `multiplier`; Griechen fehlen und bleiben `null`.
- `news`: `items[]` mit `id`, `title`, `publisher`/`source`, `publishedAt`, `link`/`url`, `summary`, `symbols`.

Nicht unterstützte oder fehlende Felder werden nicht erfunden. Der Companion liefert `kind=calendar`/`kind=yields` derzeit nicht; hierfür sind die dedizierten Quellen zu verwenden (Companion-Aufruf führt zu expliziter Lücke).

### 5.2 Dedizierte JSON-Quellen

**Kalender (`INSIGHTS_CALENDAR_URL`)** – Parameter `from`, `to` (YYYY-MM-DD):

```json
{
  "source": "Anzeigename",
  "asOf": "2026-12-28T10:00:00Z",
  "events": [
    {
      "id": "optional-stabile-id",
      "type": "macro | centralbank | dividend | earnings | other",
      "title": "Text",
      "country": "US",
      "currency": "USD",
      "importance": "high | medium | low | unknown",
      "time": "2026-12-30T13:30:00Z",
      "date": "2026-12-30",
      "allDay": false,
      "status": "confirmed | estimated | unknown",
      "period": "optional",
      "actual": 2.1,
      "estimate": 2.0,
      "previous": 1.9,
      "unit": "%",
      "revision": 2,
      "revisedAt": "2026-12-28T09:00:00Z",
      "updatedAt": "2026-12-28T10:00:00Z",
      "source": "Quelle je Eintrag optional",
      "url": "https://..."
    }
  ],
  "gaps": ["optionale Hinweise"]
}
```

Ohne `time` oder mit `allDay:true` gilt der Termin als ganztägig; `date` bleibt dann unverschoben. Fehlt `id`, wird eine stabile ID aus Typ, Titel, Datum, Zeit und Region gebildet. Einträge ohne Titel oder ohne Datum/Zeit werden ausgelassen und als Lücke gemeldet.

**Zinskurve (`INSIGHTS_YIELD_CURVE_URL`)**:

```json
{
  "source": "Anzeigename",
  "asOf": "2026-12-28T10:00:00Z",
  "currency": "USD",
  "revision": 1,
  "points": [
    {
      "maturityMonths": 3,
      "yieldPercent": 4.2,
      "updatedAt": "2026-12-28T10:00:00Z",
      "source": "optional"
    }
  ]
}
```

Laufzeiten außerhalb 0–600 Monate oder ohne positive Monatsangabe werden verworfen; doppelte Laufzeiten werden nur einmal übernommen. Fehlende `yieldPercent` bleiben `null` (keine Interpolation).

**Nachrichten (`INSIGHTS_NEWS_URL`)** – Parameter `symbols`, `limit`: `{ source?, items: [{ id?, title, summary?, url?/link?, source?/publisher?, publishedAt?, symbols?, aiSummary?: string | { text, model? } }] }` (auch `news`/`articles` als Listenname oder reine Liste). Nur `http(s)`-Links werden übernommen. `aiSummary`/`ai_summary` wird ausschließlich als Kennzeichnung einer vorhandenen KI-Zusammenfassung übernommen, nie erzeugt.

**Universum (`INSIGHTS_UNIVERSE_URL`)**: Request-Parameter `offset` (ab 0), `limit` (Seitengröße, serverseitig 1–100) und optional `cursor` (aus vorherigem `nextCursor`). Antwort entweder `{ source?, name?, asOf?, total?, nextOffset?, nextCursor?, hasMore?, items|universe|symbols: [{ symbol, name?, sector? }] }` oder eine reine Liste. Quellen, die `offset`/`limit`/`cursor` auswerten, müssen mindestens eines der Pagination-Felder `nextOffset`, `nextCursor`, `hasMore` oder `total` liefern; sonst gilt die Antwort als ungepagte Gesamtliste und wird serverseitig in Seiten zerlegt (die URL wird dann je Batch erneut geladen). `total` bezeichnet die Gesamtzahl vor dem Cap `INSIGHTS_UNIVERSE_LIMIT`; `nextCursor` wird bevorzugt an die nächste Anfrage weitergegeben, `offset` wird parallel fortgeschrieben. Fehlende Fortschritte (`nextOffset <= offset` oder identischer Cursor) beenden die Pagination mit Lücke. Ungültige/doppelte Einträge werden ausgelassen und gemeldet; Überschreitungen des Gesamtlimits ergeben `omitted` mit Anzahl. D08/D00 laden nur eine konfigurierte Stichprobe (`INSIGHTS_HEATMAP_UNIVERSE_LIMIT`/`INSIGHTS_DASHBOARD_UNIVERSE_LIMIT`) und zeigen `loaded`/`total` sowie `totalKnown` getrennt (bei unbekannter Gesamtzahl bleibt die Marktbreite als nicht belastbar markiert); D09 nutzt die Batch-Pagination über `POST /screens/run`.

## 6. Berechnungsregeln und Datenqualität

- **Technische Kennzahlen:** Tagesbars aufsteigend. SMA20/50 und RSI14 (Wilder) über Schlusskurse inklusive letzter Bar; ATR14 (Wilder) in Prozent des letzten Schlusskurses; Momentum 20/60 = Schlusskurs gegen Schlusskurs vor 20/60 Handelstagen; 20-Tage-Hoch, Ø Volumen 20 und Volumenverhältnis 20 nutzen die 20 abgeschlossenen Tage **vor** der letzten Bar (kein Look-ahead); `breakout20 = Kurs > 20-Tage-Hoch`. Zu kurze Historie ergibt `null` und einen Hinweis, keine 0-Werte.
- **Marktstimmung (`computeSentiment`):** Indexkomponente `tanh(Ø Tagesänderung / 1,2 %)`; Marktbreite `(Gewinner − Verlierer) / gültige Titel`, nur bei Universum ≥ 3 Titeln und Abdeckung ≥ 60 %; Volatilität `0,5·clamp((20 − Stand)/10) + 0,5·clamp(−Tagesänderung/8 %)` (nur Stand, falls Tagesänderung fehlt). Gewichte 45 %/35 %/20 %, fehlende Komponenten werden nur bei mindestens zwei verfügbaren Komponenten renormiert. Sonst Watchlist-Fallback (`0,5·tanh(Ø/1,2 %) + 0,5·(Gewinner−Verlierer)/Titel`) mit Label „Stimmung meiner Liste“; sonst „nicht verfügbar“. Der vollständige Text steht in `method`.
- **Depotwert/Tagesergebnis:** aus `/api/finance/summary`; Tagesprozent = `day / (value − day) × 100`, nur bei positivem Vorwert. Positionswerte nur bei Kurs und gleicher Währung wie Depotwährung; sonst Lücke (FX fehlt).
- **Depotentwicklung:** `finance_valuations` (nur `ctx.owner`, Tageswerte in `as_of`) und Benchmark-Tagesbars über `ctx.readInternal` werden auf 0 % zum ersten Bewertungstag indexiert; nur wenn mindestens zwei Bewertungen und passende Benchmark-Kurse vorliegen. Keine Schätzung aus aktuellen Positionen, kein Finance-Performance-Endpunkt.
- **Screener-Batches/PineTS:** Jeder Batch ist auf die tatsächliche Kapazität begrenzt (Default 12 ohne Alpaca, 40 mit Alpaca), liefert deklarative Kandidaten (bei Pine zusätzlich Tagesbars je Kandidat) und schreitet lückenlos per `nextOffset`/`nextCursor` fort. Der Client übernimmt die gemeldete Batchgröße, wartet 1,1 s zwischen sequenziellen Batches, begrenzt 429-Wiederholungen auf zwei (2 s/4 s Backoff), prüft ein 5-Minuten-Zeitbudget je Abschnitt und setzt nur auf ausdrücklichen Klick am Zwischenstand fort. PineTS läuft je Kandidat im dedizierten Worker auf den letzten bis zu 260 Tagesbars (max. 20.000 Schleifendurchläufe, 20 s Zeitlimit je Pine-Job); der letzte Plotwert wird mit `operator`/`value` verglichen. Fehler/NaN/zu wenig Bars ergeben Lücken, keine Treffer. D00 berechnet Pine-Regeln nur auf ausdrückliche Benutzeranforderung für die Watchlist im Browser-Worker (D09-Logik); der Server führt kein Pine aus.
- **Risiken in D00:** nur einfache Konzentration (größte Positionsgewichtung > 25 % Hinweis, > 40 % Warnung) und fehlende Bewertungen aus gemeldeten Positionswerten; ausdrücklich keine vollständige D24-Kennzahl.
- **Kalender:** Datum/Zeit werden als UTC übernommen; Anzeige in der Profilzeitzone über `Intl.DateTimeFormat`. Die Sitzungsberechnung in `calendar.ts` nutzt IANA-Zeitzonen, US-Feiertagsregeln (MLK, Presidents, Good Friday, Memorial, Juneteenth, Independence, Labor, Thanksgiving, Weihnachten; beobachtete feste Feiertage) und Xetra-Regeln; verkürzte US-Tage (Tag nach Thanksgiving, 24.12./3.7. wenn Werktag) werden markiert. Das ist eine lokale Näherung, kein vom Provider verifizierter Börsenkalender.
- **Optionen:** siehe D27; alle Ergebnisse sind Modellwerte bei Verfall aus echten Kettenpreisen, ohne Gebühren/Frühausübung. Fehlende Bid/Ask/Mark/IV/OI werden nicht durch 0 ersetzt.

## 7. Datenbankmigration und Schemaprüfung

`db/migrations/0002_insights.sql` (eindeutig in der fertigen Migrationsfolge; keine Umnummerierung nötig):

| Tabelle                | Schlüssel              | Zweck                                                                                                                                                |
| ---------------------- | ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `insights_preferences` | `owner` PK             | `revision`, `document` (JSON-Präferenzen), `updated_at`; optimistische Revision                                                                      |
| `insights_seen`        | `(owner, event_id)` PK | einzeln gelesene Ereignisse, `occurred_at`, `seen_at`; Index `(owner, seen_at)`                                                                      |
| `insights_read_state`  | `owner` PK             | `last_seen_at` für „Seit dem letzten Besuch“                                                                                                         |
| `insights_screens`     | `(owner, id)` PK       | `name`, `rule` (JSON inkl. optionalem Pine-Filter), `revision`, Zeitstempel; Index `(owner, updated_at DESC)`; Trigger begrenzt auf 50 je Eigentümer |

Alle Tabellen referenzieren `profiles(owner)` mit `ON DELETE CASCADE`. Es werden keine Marktdaten, Rohdaten, Secrets oder Kontodaten gespeichert. PostgreSQL 18 speichert nur nutzereigene Regeln (inkl. eigenem Pine-Quelltext und Bestätigung), Lesestand und Layout; JSON-Dokumente liegen als Text, Flags als Integer 0/1 und Zeitangaben als UTC-Sekunden (Epoch) vor. Die SQL-Abfragen nutzen den nativen PostgreSQL-Dialekt (u. a. `floor(extract(epoch from now()))::bigint`, `GREATEST`, `DISTINCT ON`, `COUNT(*)::int`) mit weiterhin `?`-Platzhaltern.

**Geprüfte Fremdtabellen (nur lesend, immer `owner=?`):**

- `finance_valuations` aus `0004_finance.sql`: `owner, as_of, currency, value, recorded_at`; `as_of` in UTC-Sekunden wird für die Anzeige in Millisekunden umgerechnet. Bestätigt für die Depotentwicklung; keine Schreibzugriffe.
- `paper_orders` aus `0001_foundation.sql` + `0004_finance.sql` (`voided_qty`, `updated_at`) und `paper_accounts` (`name`, `mode`): D00 liest ausschließlich `state IN ('open','partial')` – die einzigen aktiven Zustände aus `apps/api/src/finance/paper.ts` (`OrderState = open|partial|filled|cancelled|expired`) – und joint über `owner`/`account`. `created_at`/`updated_at` sind UTC-Sekunden.
- `alerts`/`alert_events` aus `0001_foundation.sql` + `0006_pine.sql`: D00 nutzt die Spalten `name, kind, checker, enabled, last_check, last_triggered_at, last_status, last_error, rule` sowie je Alarm das jüngste Ereignis (`occurred_at`, `message`, `value`). `enabled` ist Integer 0/1; Zeitangaben sind UTC-Sekunden. Die alte heuristische Erkennung aus `rule` entfällt bis auf Symbol/Schwellen-Fallback, wenn `name` leer ist.

Es gibt keine Schreibzugriffe auf Tabellen anderer Module; „Alarm deaktivieren“ bleibt eine Navigation nach D06.

## 8. Offene Lücken und Risiken

1. **Keine Funktionsnachweise:** Nur statische Prüfungen (TypeScript, ESLint, Prettier, Build, SQL-Dialekt); keine Browser-, Netzwerk-, PostgreSQL- oder Companion-Tests; CSP und Browser-Worker wurden nur statisch geprüft. Alpaca-/Companion-/PineTS-Laufzeitverhalten ist gegen die dokumentierten APIs implementiert, nicht funktional verifiziert.
2. **Companion `calendar`/`yields`:** Der Phase-2-Companion weist diese Arten mit 422 ab. D25 benötigt deshalb `INSIGHTS_CALENDAR_URL` und `INSIGHTS_YIELD_CURVE_URL` als externe, feste HTTPS-Quellen oder eine Companion-Erweiterung. Externe feste HTTPS-URLs sind für D25 zulässig; das Companion-Token geht ausschließlich an den Companion, externe Quellen erhalten es nicht.
3. **Companion-Zugriff:** Das Bearer-Secret `MARKET_COMPANION_TOKEN` wird nur an das feste Ziel `http://market:8080` im Compose-Netz gesendet; `redirect:"error"` verhindert Weiterleitungen. Ohne Token gilt der Companion als nicht konfiguriert; es gibt keine Companion-URL-Variable und keine Token-Aliase.
4. **Börsenkalender:** lokale Feiertags-/Sitzungsberechnung, nicht providergeprüft; verkürzte Tage, Sonderfeiertage und Börsen außerhalb US/Xetra sind Näherungen. Keine Handelsfreigabe daraus ableiten.
5. **Interne Aufrufe:** Es wird ausschließlich `ctx.readInternal` genutzt (kein Same-Origin-Fetch mit JWT/Cookie). Fehlt `ctx.readInternal` oder liefert es keinen JSON-Erfolg, bleibt die betroffene Kennzahl eine Lücke. Die Shell-Allowlist deckt `/api/market/bars`, `/api/market/quote`, `/api/finance/summary` ab; ohne Alpaca begrenzen `INSIGHTS_INTERNAL_SYMBOL_LIMIT`/`INSIGHTS_INTERNAL_BARS_LIMIT` die Abfragen und melden Auslassungen. Bei Alpaca werden große Batches in Chunks geladen; `^`-Symbole benötigen die Marktroute.
6. **Depotentwicklung:** ausschließlich `finance_valuations` (bestätigt, owner-begrenzt) + Benchmark-Bars über `ctx.readInternal`; kein optionaler Finance-Endpunkt. Ohne mindestens zwei Bewertungen im Zeitraum oder passende Benchmark-Kurse bleibt die ECharts-Kurve eine angezeigte Lücke. Die Indexierung ist eine Vergleichsdarstellung ohne Dividenden-/Cash-Anpassung.
7. **Pine-Screener:** Die echte PineTS-Ausführung läuft nur im Browser-Worker unter `/compute/`; die CSP `script-src 'self' 'unsafe-eval'` muss für diesen Pfad ausgeliefert werden (öffentliche `_headers`, Vite-Build). Ohne funktionierende CSP/Worker zeigt die UI eine Lücke. Die statische Quelltextprüfung ist kein vollständiger Sprachsandbox-Ersatz; erlaubt sind nur eigene geprüfte `indicator()`-Skripte ohne `import`, `request.*`, Alerts oder Netzwerk-/JS-Muster, mit ausdrücklicher Bestätigung. Kein serverseitiges Pine: D00 berechnet gespeicherte Pine-Regeln ausschließlich nach ausdrücklichem Klick für die Watchlist im Browser-Worker (D09-Batch-/Worker-Logik, max. 50 Regeln, 3 Minuten Budget, Abbruch, Teilergebnisse), nicht für Depot-Symbole und nicht automatisch. Keine fremden oder ungeprüften KI-Skripte, max. 10.000 Zeichen/300 Zeilen, letzte 260 Tagesbars, 20 s Zeitlimit je Pine-Job, harter Worker-Terminate bei Abbruch. Die Pinets-Bibliothek enthält generische Provider-/Importpfade; der Offline-Provider liefert für Sekundärserien leere Daten, die Quelltextprüfung verbietet `request.*`/`import`, und `connect-src 'none'` blockiert Netzwerk im Worker.
8. **Vollmarkt/Pagination und Rate-Limit:** D09 fordert standardmäßig 20 Titel je Batch an; der Server begrenzt auf die tatsächliche Kapazität (ohne Alpaca Default 12 aus `min(INSIGHTS_INTERNAL_SYMBOL_LIMIT, INSIGHTS_INTERNAL_BARS_LIMIT)`, mit Alpaca bis 40) und setzt `nextOffset` um die tatsächlich geladene Anzahl fort. Dadurch entstehen keine systematischen 8er-Lücken; Quotes und Tagesbars werden für jeden Batch vollständig im Kapazitätsrahmen geladen. `INSIGHTS_UNIVERSE_LIMIT` reicht bis 20.000 Titel; das Client-Sicherheitslimit liegt bei 20.000 Batches (kein 10.000-Abbruch). Die Shell erlaubt 60 Anfragen/Minute: sequenzielle Batches warten mindestens 1,1 s, HTTP 429 wird höchstens zweimal mit 2 s/4 s Backoff wiederholt und führt danach zu einem sichtbaren Fehler mit Teilergebnis (keine Endlosschleife). Das Zeitbudget von 5 Minuten je Abschnitt wird zwischen Batches und in Wartezeiten geprüft; ein laufender Batch darf zu Ende laufen. „Fortsetzen“ ist ein ausdrücklicher Klick am gespeicherten Zwischenstand. Quellen ohne Pagination werden bei jedem Batch erneut geladen (korrekt, aber lastreich); für große Universen sollte die URL `nextCursor`/`nextOffset`/`total` liefern. D08-Heatmap und D00-Marktbreite nutzen konfigurierte Stichproben (`INSIGHTS_HEATMAP_UNIVERSE_LIMIT`/`INSIGHTS_DASHBOARD_UNIVERSE_LIMIT`) und weisen loaded/total sowie Abdeckung ehrlich aus; nur D09 durchsucht das Gesamtuniversum.
9. **Alarm deaktivieren:** D00 bietet die getrennte Aktion nur als Navigation nach D06 an; die Regeländerung selbst gehört zum Alarmmodul (D06/pine). Lesen wird in `insights_seen` gespeichert, nicht in `alert_events`.
10. **Datenrechte (I05):** Alpaca-Feeds (IEX/SIP), yfinance, Nachrichten-, Kalender-, Zins- und Optionsquellen sind vor Produktivbetrieb hinsichtlich Rechten, Limits, Verzögerung, Speicherung und Weitergabe zu prüfen. Keine dauerhafte Rohdatenarchivierung in diesem Modul.
11. **`^VIX` und Indizes:** Alpaca-Snapshots unterstützen keine `^`-Symbole; ohne Marktroute/Companion bleibt die Volatilitätskomponente eine Lücke. Standardindizes sind ETFs (`SPY,QQQ,DIA,IWM`), keine offiziellen Indexstände.
12. **Optionsdaten:** yfinance liefert keine Griechen; Ketten sind ggf. gekürzt (`truncated`), Quotes verzögert (`delayed:true`). Max Pain/ATM-Straddle/IV sind modellhafte Auswertungen der Kette, keine Empfehlung. Amerikanische Optionen und Frühausübung sind im Payoff nicht modelliert.
13. **Earnings:** Companion liefert Termine ohne verlässliche Uhrzeit und ohne Umsatz-Ist je Termin; Status „geschätzt“/„unbekannt“ bleibt sichtbar. Für US-Berichte ist die Primärquelle SEC laut Plan erst in Phase 9 zu prüfen.
14. **Personalisierung:** Reihenfolge wird gruppenweise wirksam (Hauptbereich: Watchlist/Chart/Heute wichtig; unterer Bereich: Chancen/Nachrichten; Kennzahlen oben). Freies Drag & Drop ist laut Plan erst bei Bedarf vorgesehen. Gleichzeitige Änderungen in zwei Tabs werden über Revision/409 erkannt, nicht automatisch zusammengeführt.
15. **Nachrichten-KI:** `aiSummary` wird nur angezeigt, wenn eine Quelle sie liefert; es gibt keine eigene KI-Zusammenfassung in D00.
16. **D01-Handoff (angebunden):** Symbol erreicht D01 über die Shell (`navigate`/`FeatureProps.symbol`); Intervall, Quelle und Zeitmarke werden von Modul market (`handoff.ts`/`ChartsPage.tsx`) aus `tapebell:insights:chart-handoff` einmalig validiert und konsumiert (Details `docs/market.md`). D00-Auswahlregeln bei Rückkehr sind in Abschnitt 3.3 dokumentiert; die gespeicherte D00-Auswahl hat Vorrang, danach `FeatureProps.symbol` (falls Watchlist), sonst erstes Watchlist-Symbol. Funktionale Prüfung der Übergabe bleibt Phase 9.
17. **Bundle/Last:** ECharts, Vela und der Pine-Worker (gebündeltes Pinets, ca. 0,8 MB) sind umfangreiche Client-Artefakte; der Worker wird lazy über `/compute/` geladen. Bundle-Größe und Ladezeit sind in Phase 9 zu messen (Ziel: gespeichertes Dashboard < 2 s).
18. **Sprache:** Oberfläche Deutsch, Gebietsschema betrifft Zahlen/Datum. Native Vela-Dialoge können Englisch bleiben.

## 9. Fälle für Phase 9 (funktionale Abnahme, offen)

**D00 (Testplan D00):** Ohne Depot starten (Finance-Summary nicht verfügbar oder leer) → Kennzahlen „—“ ohne erfundene Gewinne, Einstieg D13/D14, Marktüberblick/Watchlist bleiben nutzbar. Watchlist wählen, Zeile per Klick wählen, per Doppelklick/Enter D01 öffnen; Symbol, Intervall, Quelle und optionaler Alarmzeitpunkt kommen an (Market-Handoff). Rückkehr aus D01 stellt Auswahl, Sortierung und Scrollposition wieder her. **Handoff-Auswahl gezielt prüfen:** (a) Auswahl in D00, Öffnen per Watchlist-Zeile → D01 erhält Symbol und Intervall/Quelle/Zeitmarke aus dem Handoff; Rückkehr zeigt dieselbe Auswahl. (b) D00 ohne Session-Auswahl, `FeatureProps.symbol` aus Shell in Watchlist → D00 wählt dieses Symbol. (c) gespeicherte Auswahl A, Shell-`symbol` B → A bleibt. (d) Alarm für Nicht-Watchlist-Symbol → D01 öffnet Symbol, D00-Vorschau bleibt unverändert. News-Ausfall (z. B. `INSIGHTS_NEWS_URL` fehlerhaft) → Kennzahlen, Stimmung, Chancen, Termine und Watchlist bleiben bedienbar, Lücke anzeigen. **Pine-Chancen:** Beim Laden von D00 läuft kein PineTS (keine automatische Ausführung, kein Worker-Start). Klick „Pine-Chancen für Watchlist berechnen“ → nur gespeicherte Pine-Regeln, strikt auf Watchlist (auch bei Regel-Universum `market`), Kennzeichnung „Nur Watchlist · PineTS · Browser-Worker · Manuell ausgelöst · Keine Server-Pine-Ausführung“; Treffer zeigen Auslöser (Plot/Operator/Schwelle/beobachteter Wert), Zeit, Quelle, Detail-Link nach D09 und Chart-Link; „Abbrechen“ beendet Request und Worker sofort, Teilergebnisse bleiben; keine Regeln/leere Watchlist → klare Meldung ohne Worker; 429/Fehler/Zeitlimit (3 min, max. 50 Regeln) sichtbar, keine automatische Wiederholung; D09-Serverroute führt weiterhin kein Pine aus. Zusätzlich: Marktstimmung mit fehlenden Komponenten (kein neutrales Signal), Watchlist-Sortierung und Spaltentrenner per Tastatur + Neuladen, Personalisierung speichern/Reset/409-Konflikt, Privatsphäre-Modus, „Seit dem letzten Besuch“ mit Teilausfall (nur geladene Ereignisse werden markiert), „Gelesen“ vs. „Alarm deaktivieren (D06)“, Alarme mit `kind`/`checker`/`status`/`error` und Paper-Orders nur `open`/`partial` inkl. Kontoname/-modus, Earnings lokal/Status, Nachrichtenduplikate und KI-Kennzeichnung, Alpaca vs. `ctx.readInternal` vs. fehlendes `readInternal` (fail closed, explizite Lücken), Depot vs. Benchmark mit 0/1/2+ `finance_valuations`-Bewertungen und fehlenden Benchmark-Bars.

**D08:** Universum teilweise abgedeckt → Abdeckung, fehlende Titel, Sektor „unbekannt“, Session und Vergleichszeit sichtbar. **Stichprobe bei großem Universum:** `loaded < total` → Meta zeigt „X von Y geladen“, Lücke `omitted`, D09-Verweis; Marktbreite bezieht Abdeckung auf `total` und ist bei <60 % nicht verfügbar. Unvollständige Indizes/Volatilität → Komponentenlücke, Stimmung ohne falsches Neutral. Ohne Universum → Leerzustand mit Konfigurationshinweis, keine Beispielsektoren. Zeitraumwechsel 1D/1W/1M; Kachel-Klick öffnet D01; Watchlist-Abgleich.

**D09:** Gespeicherte Regel anlegen, neu laden, ausführen, ändern (Revision), löschen, 409 bei veralteter Revision, 50er-Limit. Dieselbe Regel auf Watchlist und Markt; Markt ohne Universum → Lücke. **Kapazität/keine Lücken:** Ohne Alpaca fordert der Client 20 Titel je Batch an; Server begrenzt auf 12 (Default `min(20, 12)`), meldet `batch.batchSize=12` und `nextOffset=12`; alle 12 erhalten Quotes und Tagesbars, keine `omitted`-Lücken pro Batch; Folgebatches nutzen 12, `processed == total`. Mit `INSIGHTS_INTERNAL_BARS_LIMIT=20`/`INSIGHTS_INTERNAL_SYMBOL_LIMIT=20` steigt die Kapazität auf 20, mit Alpaca auf bis zu 40. Übervolle Universumsantworten (> angeforderte Kapazität) werden gekürzt und per `offset` lückenlos fortgesetzt; `batchSize` 0/41, negativer Offset, zu langer/ungültiger Cursor → 400. **20.000 Titel:** `INSIGHTS_UNIVERSE_LIMIT=20000` und ein Universum mit >10.000 Titeln werden nicht bei 10.000 abgeschnitten; Fortschritt läuft bis 20.000 bzw. bis Zeitbudget mit Zwischenstand. **Pacing/Rate-Limit:** mindestens 1,1 s zwischen sequenziellen Batches; HTTP 429 → höchstens zwei Wiederholungen mit 2 s/4 s Backoff, danach Fehler mit Teilergebnis, keine Endlosschleife. **Zeitbudget/Fortsetzen:** 5 Minuten je Abschnitt; Stopp zwischen Batches mit sichtbarem Zwischenstand, „Fortsetzen“ setzt am nächsten `offset`/`cursor` mit aggregierten Treffern fort; ohne Klick keine automatische Fortsetzung; „Abbrechen“ stoppt sofort. **Vollmarkt/Pagination:** Universum mit >100 (z. B. 250) Titeln in Env-Liste und URL-Quelle (a) ohne Pagination, (b) `nextCursor`, (c) `nextOffset`/`total`, (d) übervolle Antwort → alle Titel lückenlos, globale Sortierung/Limit korrekt; gleicher Cursor/`nextOffset <= offset` → Lücke und Stopp; `INSIGHTS_UNIVERSE_LIMIT` niedriger als Gesamtzahl → `omitted`-Lücke. **Abbruch:** während Fetch und während PineTS „Abbrechen“ → laufender Request abgebrochen, Worker-Terminate, Teilergebnis sichtbar, neuer Lauf startet frischen Worker. **Pine-Filter:** Vorlage wählen, Bestätigung erforderlich (ohne Bestätigung 400/UI-Fehler), eigenes Skript mit `strategy`/`import`/`request.security`/`alert` wird abgelehnt; echtes Skript mit Plot „Signal“ liefert Treffer nur bei letztem Wert gemäß Operator/Schwelle; nur Pine ohne deklarative Bedingung; Plotname nicht gefunden, zu wenig Bars, NaN, Laufzeitfehler und Timeout erscheinen als Lücken, keine Treffer; gespeicherte Pine-Regel wird mit Quelltext, Bestätigung und Plot wiederhergestellt. CSP-Negativprobe: Worker ohne `/compute/*`-CSP (`unsafe-eval` fehlt) → klare Fehlermeldung, restliche UI bedienbar. Fehlende/zu kurze Historie → Kennzahlen `null`, Hinweise, keine 0-Werte. Grenzfälle: 0/1/8/9 Bedingungen, Boolean-Operatoren, ungültige Felder/Werte, Limit 1/200/201. Übergabe aus D00 (Regel öffnen) und Klick auf Treffer nach D01.

**D25:** Zeitumstellung (EU/US) mit Terminen vor/nach der Umstellung öffnen → lokale Zeit und UTC stimmen mit Quelle überein; ganztägige Termine unverschoben. Revision > 1 mit `revisedAt`, Actual/Estimate/Previous und Einheit. Externe feste HTTPS-Quelle (`INSIGHTS_CALENDAR_URL`) und Companion-422-Lücke, ungültiger Zeitraum (> 400 Tage, from > to), Typ-/Bedeutungs-/Regionsfilter. Zinskurve: externe HTTPS-Quelle, Revision, As-of, Laufzeit-Stände, fehlende Laufzeit, nicht konfigurierte Quelle; sicherstellen, dass an diese Quellen weder Companion-Token noch zusätzliche Zugriffsheader gesendet werden.

**D26:** Zwei Quartale vergleichen (Differenz/Prozent), gleiche Periode, verschiedene Währungen/Einheiten (keine Differenz), fehlende Werte („nicht gemeldet“), nur eine Periode, keine Perioden. Geschäftsjahr/Quartal umschalten. Earnings: bestätigt/geschätzt/unbekannt, Zeitlage unbekannt, Datum ohne Uhrzeit, EPS-Schätzung/-Ist, Umsatz-Ist fehlt. Companion nicht konfiguriert/ungültiges Format, ohne `MARKET_COMPANION_TOKEN` nicht konfiguriert (fail closed), Weiterleitungen werden abgelehnt.

**D27:** Verfall wechseln (Legs werden geleert), Kette laden, Call/Put-Legs kaufen/verkaufen, ATM-Schnellauswahl, Long Call/Long Put/Straddle/Bull-Call-Spread manuell, Zielkurs und Prozent-Szenarien, Break-even, max. Gewinn/Verlust inkl. unbegrenzt, Gebührenhinweis. Verzögerte Quotes (`delayed:true`), Verzögerung unbekannt, fehlende Bid/Ask/Mark/Griechen/OI, gekürzte Kette (`truncated`), nicht verfügbarer Verfall, Basiswert fehlt, keine IV. Kettenwerte gegen Referenz prüfen; keine Orderauslösung.

**API/Sicherheit:** Ungültige Methoden (405 + `Allow`), Content-Type (415), zu großer Body (413), ungültige IDs/Symbole/Daten/Regeln/Pine-Quellen/Batch-Parameter (400), fremde Owner-Daten (nur `ctx.owner`), Revisionskonflikte (409), Lesestand mit `advance:false` vs. `true`, max. 200 Ereignisse, 30-Tage-`seenIds`-Grenze, keine Secrets in Antworten/Logs. **Companion-Zugriff:** Fester Ziel-Endpunkt `http://market:8080/v1/research`; nur `Authorization: Bearer <MARKET_COMPANION_TOKEN>`, `redirect:"error"`; ohne Token keine Anfrage; keine Companion-URL-Variable, keine Token-Aliase und keine zusätzlichen Zugriffsheader; das Secret gelangt nur an dieses Ziel; Alpaca und `INSIGHTS_*_URL`-Quellen erhalten es nicht. **Interne Aufrufe:** Nur `ctx.readInternal`; `fetch`/JWT-Weiterleitung an eigene API nicht vorhanden; fehlendes `readInternal` → Lücke. **Schema:** D00 liest Alarme aus `alerts`/`alert_events` inkl. `0006_pine`-Spalten und Paper-Orders aus `paper_orders`/`paper_accounts` nur `open`/`partial`; `finance_valuations` nur für `ctx.owner`.
