# Oberfläche, Routen und Datenwelle 0.9.17

Stand: 01.01.2027. Implementierungsstand 0.9.17.

## Änderungen in 0.9.17

- Nachrichten: Verwirft der Python-Companion fehlerhafte Meldungen, bleibt
  die Datenlücke bis ins Dashboard erkennbar. Eine gültige leere Liste
  bedeutet weiterhin, dass die Quelle keine Meldungen geliefert hat.
- Optionsaktivität: Ein Basiswert mit einer gültigen leeren Kette zählt als
  geprüft. Fehlen die Tabellen oder sind alle gelieferten Kontrakte ungültig,
  zählt der Basiswert nicht zu den erfolgreichen Abfragen.
- Für Alpaca News fordert die API die Artikel ohne Volltext an.

## Änderungen in 0.9.16

- Im Multi-Chart bleiben die anderen Gruppen beim Lösen einer Zelle erhalten.
  Die Angaben zum Feed weichen den Kopplungsschaltern bei wenig Platz aus.
- Die Chart-Werkzeugleiste bricht bei Bedarf um. Solange der Vela-Objektbaum
  geöffnet ist, übernimmt er die Zeichnungsliste. Beim Schließen erscheint
  der zuvor aktive Seitenbereich wieder.
- Die Heatmap kennzeichnet eine unbekannte Gesamtzahl. Verwirft der Companion
  Nachrichten ohne Titel, meldet das Dashboard unvollständige Abdeckung.
- Bei fehlenden Trades führt das Orderbuch zur Alpaca-Konfiguration.
  Für fehlende Markttiefe bleibt die Level-2-Anleitung zuständig.
- Debugger und Backtests verwerfen verspätete Antworten nach einem Skriptwechsel.
- Browser-Zurück stellt auch die erweiterte Earnings-Liste und den gewählten
  Termin wieder her. Fehlt der Termin inzwischen, erhält die Überschrift den Fokus.
- Eine erfolgreich geprüfte leere Optionskette zählt zum geprüften Umfang.
  Fehlen alle Antworten, weist das Dashboard auf die fehlgeschlagene Prüfung hin.

## Änderungen in 0.9.15

- Multi-Chart stellt gekoppelte Zellen wieder her und zeigt Datenquelle und
  Abrufzeit je Zelle. Die Indikatorenauswahl öffnet sich am Rand.
- Die Heatmap verwendet bei veralteten Kursen den jüngsten verfügbaren Tagesbar.
  Die Kachelbreite berücksichtigt auch Unterschiede bei hohen Handelsvolumen.
- Der Kalender filtert nach Typ und Zeitraum, bevor er die Ergebniszahl begrenzt.
  Bei Teilausfällen zeigt das Dashboard die unvollständige Earnings-Abdeckung an.
- Beim Zurückgehen vom Chart stellt das Dashboard Tab und Zeile wieder her.
  Spaltenbreiten und Watchlist-Sortierung werden lokal im Browser gespeichert.
  Die Optionsaktivität nennt die abgefragten und erfolgreich geladenen Basiswerte.
- Tabellen und Tabs sind per Tastatur besser erreichbar. Im Screener bleibt
  das Symbol beim Scrollen sichtbar. Einrichtungslinks öffnen die passende Anleitung.
- Alarme unterscheiden fehlendes HTTPS und verweigerte Berechtigungen.
  Bar Replay prüft die Start-Bar. Debugger und Backtests zeigen an, wenn ein
  Skript oder eine Strategie fehlt.

## Änderungen in 0.9.14

- Datenrouting kennzeichnet Status und Diagnose mit dem geprüften Symbol,
  Intervall und Anbieter. Veraltete Anfragen werden abgebrochen.
- Die Heatmap zeigt Zeitraum und Gewichtung passend zu den Daten. Ohne Daten
  erscheinen keine irreführende Skala und keine leere Vergrößerung.
- Dashboard-Module unterscheiden fehlende, ladende, teilweise, fehlerhafte und
  erfolgreich leere Daten. Die Marktstimmung erklärt ihre verfügbare Grundlage.
- Die Symbol-Direktprüfung ist unabhängig von Watchlist-Duplikaten und
  Kapazität. Aufnahmefehler werden konkret und zugänglich gemeldet.

## Änderungen in 0.9.13

- Die Symbolsuche trennt Vorschau, lokale Watchlist und Serverzuordnung.
  Der Routingstatus gilt jeweils für Symbol, Intervall und Anbieter.
- Die Optionsanalyse hält Modellstrategien je Symbol und Verfall im Tab.
  Änderungen lassen sich direkt rückgängig machen.
- Orderprüfung und Orderbuch unterscheiden Ausgangszustand, Abruf und Ergebnis.
  Die Kontoanlage zeigt Replay-Felder nur für Replay und weist auf abweichende
  Instrumentwährung sowie verzögerte Kurse hin.
- Das Dashboard unterscheidet fehlende und leere Depots, fehlende Bewertung
  und Dienstfehler. „Depot anlegen“ öffnet bei leerer Depotliste das Formular.
- „Seiten“ öffnet die Navigation mit dem aktuellen Bereich zuerst. Die Palette
  akzeptiert Schreibvarianten und D-IDs. In den Einstellungen setzt ein Sprung
  den Fokus auf die Überschrift. Schmale Fenster nutzen kompaktere Bedienelemente.

## Änderungen in 0.9.12

- Die Optionsaktivität zeigt Preis und Volumen im Zahlenformat des Profils.
  Der Hinweis nennt die Preisbasis und kennzeichnet fehlende Währungen.
- Bei einem Tageskontingent von null zeigt der Copilot die Warnung einmal.
  Das separate Anbieterformular behält den Hinweis.
- Die Hilfe nennt den Watchlist-Schalter rechts im Chart. Die geöffnete
  Befehlspalette zeigt das aktive Suchkürzel auch bei schmaler Kopfzeile.
- Die deutschen Zähler unterscheiden Einzahl und Mehrzahl. Das Chart-Menü
  erklärt die regulären (RTH) und erweiterten Handelszeiten (ETH).

## Änderungen in 0.9.11

- Escape schließt das offene Werkzeug in der Chart-Sidebar und gibt den Fokus
  an den Auslöser zurück. Ein sichtbarer Dialog hat Vorrang. Ausgeblendete
  Vela-Dialoge blockieren die Taste nicht mehr.

## Änderungen in 0.9.10

- Beim Wechsel vom Dashboard zum Chart prüft TAPEBELL die Quelle der ersten
  geladenen Kursreihe für das angeforderte Symbol und Intervall. Das gilt auch
  für Kurse aus dem lokalen Cache. Ein späterer manueller Wechsel beendet den Hinweis.
- Das Dashboard kennzeichnet SPY, QQQ, DIA, IWM, VOO, IVV und VTI auch bei
  leerem Instrumentenkatalog als ETF. Für weitere Benchmarks aus
  `INSIGHTS_INDEX_SYMBOLS` nutzt es die eindeutige Instrumentart im lokalen
  Katalog. Fehlt diese oder widersprechen sich Einträge, bleibt die Art offen.
  Indexstände erscheinen in Punkten.

## Änderungen in 0.9.9

- Die rechte Chartspalte wechselt zwischen Watchlist und Werkzeugen. Escape
  kehrt zum vorherigen Zustand zurück. Statistik und Kamera sind modale Dialoge.
  Hinweise zur Dashboard-Übergabe stehen bei Abweichungen unter dem Chart.
- Neue Alarm- und Studioansichten übernehmen den zuletzt bestätigten Ticker.
  Die Symbolsuche im Multi-Chart bleibt an die gewählte Zelle gebunden.
- Das Dashboard reserviert Platz für Ladezustände und zeigt ETF-Symbole,
  Indexeinheiten und den bestätigten Handelsstatus. In gemischten Watchlists
  stehen Währungen am Kurs. Der Fokus auf ein Symbol zeigt Quelle und Stand.
  Tabellenaktionen öffnen per Tastatur oder Klick denselben Tageschart.
- Studio- und Einstellungsentwürfe überstehen interne Seitenwechsel im
  Arbeitsspeicher. Ein Neuladen oder Schließen des Tabs beendet die Sitzung.
  Lokale Chart-Sicherungen werden erst nach dem Schreiben bestätigt. Bei
  einem Fehler bleibt die Wiederholung im Chart erreichbar.

Die Live-Abnahme der P1-Änderungen steht aus.

## Lesbare Routen

Alle 29 Ansichten besitzen stabile, lesbare Hash-Routen. Alte `#Dxx`-Links werden
nur noch als Eingabe akzeptiert und sofort per `history.replaceState` auf die
kanonische Route umgeschrieben (auch bei Start, Reload, Zurück/Vorwärts,
internen Links und Such-/Chart-Übergaben). Die URL enthält danach kein `Dxx`.
`D08` (Märkte) ist in das Dashboard integriert; alte `#D08`- und `#/markets`-Links
landen kanonisch auf `#/dashboard`.

| Ansicht | Kanonische Route | Inhalt |
| --- | --- | --- |
| D00 / D08 | `#/dashboard` | Zusammengeführtes Dashboard (Heute + Märkte) |
| D01 | `#/charts` | Vela-Chart mit rechter Werkzeugleiste |
| D02 | `#/charts/multi` | Multi-Chart |
| D03 | `#/symbols` | Symbolsuche und Watchlist |
| D04 | `#/charts/indicators` | Indikatoren und Chartarten |
| D05 | `#/charts/drawings` | Zeichnungen und Objektbaum |
| D06 | `#/alerts` | Alarme |
| D07 | `#/replay` | Bar Replay |
| D09 | `#/screener` | Screener |
| D10 | `#/orders` | Orders |
| D11 | `#/orders/review` | Orderprüfung |
| D12 | `#/orders/depth` | Orderbuch |
| D13 | `#/portfolio` | Portfolio |
| D14 | `#/orders/simulation` | Handel/Replay |
| D15 | `#/copilot` | KI-Copilot |
| D16 | `#/copilot/approvals` | Freigaben |
| D17 | `#/copilot/mcp` | MCP |
| D18 | `#/studio` | Pine Studio |
| D19 | `#/studio/debugger` | Debugger |
| D20 | `#/system/providers` | Datenquellen |
| D21 | `#/system/routing` | Datenrouting |
| D22 | `#/settings` | Einstellungen |
| D23 | `#/setup` | Einrichtung (nur ohne fertiges Profil) |
| D24 | `#/portfolio/risk` | Risiko |
| D25 | `#/calendar` | Kalender |
| D26 | `#/fundamentals` | Fundamentaldaten |
| D27 | `#/options` | Optionen |
| D28 | `#/studio/backtests` | Backtests |

Zusätzliche Lesbarkeits-Aliase: `#/heute`, `#/maerkte`, `#/markets` →
`#/dashboard`; `#/multi-chart` → `#/charts/multi`; `#/search` → `#/symbols`;
`#/paper` → `#/orders/simulation`; `#/data-providers` → `#/system/providers`;
`#/data-routing` → `#/system/routing`. Ein fertiges Profil auf `#/setup` wird
auf `#/dashboard` umgestellt.

## Dashboard (D00 = Heute + Märkte)

Das Dashboard folgt den OpenPencil-Frames `Dashboard · Desktop Pro · 1440`
(`906227429:152`) und `1280` (`906227429:417`) sowie der Original-Desktop-Pro-
Seite (`981628585:53826`): Tageskopf, Kennzahlenleiste, Watchlist,
Sektor-Heatmap, Heute wichtig, Nächste Earnings, Chancen, Nachrichten, Gewinner,
Verlierer, Optionsaktivität (geschätzt), Konjunktur. Es gibt keine zweite Chartansicht
im Dashboard; Chartaktionen übergeben wie bisher Symbol/Quelle/Zeit an D01.
„Anpassen“ blendet Module lokal ein/aus; „Mein Depot“ öffnet eine schließbare
Depotübersicht; die Heatmap ist vergrößerbar und nach Zeitraum/Volumen
umschaltbar.

Datenwahrheit:

- **Depotwert / Heute:** `finance/analytics.ts` liefert neben `value` und `day`
  das Basisdatum `dayBaseAsOf`, den Basiswert `dayBaseValue` und
  `dayIncludesCashflows`. `day` ist die Differenz zur letzten gespeicherten
  Vorbewertung inklusive Zahlungsflüssen, keine bereinigte Tagesrendite. UI und
  Tooltip nennen Basisdatum, Basiswert und den Hinweis auf Zahlungsflüsse.
- **Kein Altwert nach Entfernen aller Buchungen:** Ohne Buchungen liefert
  `summaryData` `value: null, day: null` und die Notiz „Keine Buchungen im
  Depot; keine aktuelle Bewertung vorhanden.“; gespeicherte Altbewertungen
  werden nicht mehr als aktueller Depotwert ausgegeben.
- **Depotwertentwicklung statt Rendite:** `insights/performance?range=YTD`
  bezeichnet die Kennzahl als Veränderung der Depotbewertung inkl.
  Zahlungsflüsse ohne Renditeanspruch. Ein Benchmark in anderer Währung als die
  Depotbasis wird nicht als vergleichbar dargestellt (`benchmarkComparable:
  false`, `benchmarkNote`, Benchmark-Reihe `null`). Fehlende Bars werden weder
  als flache Linie noch durch einen Future-Bar ersetzt.
- **Depotbasis und fehlende FX:** Fehlende Kurse/FX-Raten stehen in `missing`
  und `notes` (Summary, Dashboard, Depot-Dialog, Quellen-Dialog). Konzentration
  und Gewichte werden nur bei vollständiger Bewertung berechnet.
- **Negative Cash:** Liquidität (auch negativ) ist in Gewichten und HHI
  enthalten; die Gewichte summieren sich weiterhin auf 100 % des Depotwerts.
- **Basisschock:** Währungsschocks auf die Basiswährung werden für Positionen
  und Cash in Basiswährung ignoriert (kein Schock gegen sich selbst).
- **FX-Buch:** Bei Direkt- und Inverskurs zählt der neuere Kurs; bei gleichem
  Datum hat der Direktkurs Vorrang.
- **Optionsaktivität:** Die Dashboard-Karte „Optionsaktivität (geschätzt)“ ist ausdrücklich als Schätzung aus einem Optionsketten-Snapshot gekennzeichnet (Volumen × Preis – Mark oder Letzter – × Multiplikator, kein Tick-Handel); die Spalte heißt „Prämienvolumen (geschätzt)“, die Aktion „Optionen öffnen“.
- **Optionen:** `normalizeContracts` übernimmt kein `bid <= 0`/`ask <= 0` als
  gültigen Kurs und leitet aus Bid 0 keinen Phantom-Mid ab. Ein Verkaufs-Leg
  benötigt einen positiven Bid (`optionsMath.ts`), sonst wird es deaktiviert.
- **EPS:** Verwässertes EPS fällt nicht mehr auf „Basic EPS“ zurück.
- **Quellen/Einheiten/Lücken:** Karten zeigen Quelle, Stand, Währung/Einheit und
  Hinweise; fehlende Werte bleiben `—` bzw. „keine Daten“.

## Rechte Werkzeugleiste im Chart

Die senkrechte Leiste rechts in D01 enthält Watchlist, Suche, Alarme, Objekte,
Layout, Kalender, Notizen, Chat, Statistik, Kamera, Verbindungen, Einstellungen,
Speichern und Hilfe. Keine dieser Aktionen navigiert oder öffnet eine neue Seite
oder einen Tab; der Vela-Chart bleibt im selben DOM-Knoten gemountet
(Zeichnungen, Zoom und Zustand bleiben erhalten). Kontextuelle Panels sind
schließbar (X oder Escape) und funktional: Alarme anlegen/pausieren,
Zeichnungen/Indikatoren verwalten, Vorlagen/Server-Sync, Kalender aus
`/api/insights/calendar`, lokale Notizen, KI-Chat mit Opt-in und Chartkontext,
Session-Statistik, Screenshot Studio, Feed-/Historienstatus, lokale
Schnelleinstellungen, direkte lokale Sicherung und Hilfe.

## Symbolsuche

Gemeinsame Quelle ist `GET /api/market/search?q=…&limit=…`. Der Server fragt die
externe Companion-Suche und den lokalen PostgreSQL-Instrumentenkatalog
(`market_instrument_catalog`, Migration 0009) parallel ab, führt Ergebnisse
zusammen und bewertet lokale Treffer nach Ticker, Firmenname, Token-Präfix und
kleinen Tippfehlern. Bei fehlender/fehlerhafter/ratenbegrenzter externer Quelle
liefert er lokale Treffer mit `degraded: true` und `message`; ohne lokale
Treffer bleibt der echte Fehlerstatus erhalten. Kopfpalette, Vela-Suche,
Watchlist, Vergleich, Symbolseite und Dashboard nutzen denselben Hook mit
Debounce, AbortController/Sequenzschutz gegen Races, Pfeiltasten/Home/End/Enter
und sichtbarem Fehler-/Retry-Zustand. Das aktiv gewählte Chart-Symbol wird über
`onActiveSymbol` an die Kopfpalette und als `selectedSymbol` an die Suchdialoge
weitergegeben.

Die Suchfelder und die Direktprüfung auf der Symbolseite setzen `preview=1`
für `market/search` bzw. `market/meta`. Dabei bleibt auch der Suchkatalog
unverändert. Treffer mit gleichem Ticker bleiben je Börsencode getrennt.
Nur „Zuordnung auf Server speichern“ übernimmt die angezeigte Zuordnung.
„Zur Watchlist“ ergänzt lokal den Ticker. Der Chart lädt Kurse nach den
Routingregeln für den Ticker; die Börse eines Suchtreffers bindet den Feed nicht.

## Optionsanalyse

„Laden“ übernimmt Symbol und Verfall gemeinsam. Während des Abrufs und bei
Fehlern bleibt die angezeigte Kette mit ihrem Entwurf verfügbar. „Abbrechen“
stellt die Auswahl der angezeigten Kette wieder her. Der Tab hält pro Symbol
und Verfall Kontraktmerkmale, Richtung, Menge und Zielkurs im `sessionStorage`.
Beim erneuten Laden gelten die Kurse der geladenen Kette. Fehlt ein passender
Kontrakt oder sein Preis, pausiert die Berechnung für die gesamte Strategie.
„Rückgängig“ stellt die Legs vor der letzten Änderung wieder her, auch nach
einer ATM-Vorlage. Alle Änderungen an der Modellrechnung bleiben lokal.

## Kurshistorie in PostgreSQL

`db/migrations/0009_market_history.sql` ergänzt `market_bars`,
`market_history_state`, `market_history_windows`, `market_history_gaps` und
`market_instrument_catalog`. Der Cache-Schlüssel umfasst Provider, Feed,
Adjustment, Symbol und Intervall. `adjustment` ist `split` (Alpaca, auch
Insights-Standard; explizites `ALPACA_ADJUSTMENT` überschreibt und wird in der
Quelle benannt) oder `unverified` (yfinance `auto_adjust=False` belegt keine
fehlende Splitbereinigung; es wird keine zweite Anpassung angewandt) bzw.
ausdrücklich `raw`.

- `GET /api/market/bars` nutzt für D/W/M die Historie: frische Abdeckung wird
  aus PostgreSQL beantwortet; fehlende Bereiche oder ein veralteter Tail werden
  beim Anbieter geholt und per Upsert gespeichert. Tail-Frische ist über
  `MARKET_HISTORY_TAIL_TTL_SEC` (Standard 60 s) begrenzt; `live=1` erzwingt
  eine Tail-Aktualisierung für das Chart-Polling. `full=1` liefert alle
  gespeicherten Bars. Ein fehlgeschlagener Refresh darf vorhandene Bars mit
  `stale: true` und `lastFetchAt` des letzten Erfolgs ausliefern; ohne Cache
  bleibt es beim Fehler. `last_success_at`/`last_fetched_at` werden nie durch
  einen Fehlversuch vorgerückt.
- `GET /api/market/history?symbol=…&interval=D|W|M` liefert Abdeckung,
  Baranzahl, frühesten/spätesten Bar, Backfill-Zustand, Tail-Frische und
  Kandidatenlücken. `POST /api/market/history/backfill` lädt gestaffelt einen
  weiteren älteren Abschnitt (D: 5 Jahre, W: 10, M: 20) bis zur Erstnotiz
  (oder leerer älterer Fenster) und liefert ehrliche Zähler ohne erfundenen
  Fortschrittsprozent. Anbieterlimits: Alpaca max. 10.000 Bars je Seite,
  yfinance Companion max. 5.000 je Aufruf; Fenster bleiben darunter.
- Ein Provider-Limit wird beim Abriß nicht als Abdeckung ausgegeben: Beginnt ein geliefertes Fenster wegen des Limits später als angefragt, gilt die erste gelieferte Bar als untere Abdeckungsgrenze; der Backfill setzt exakt dort an und läuft weiter, statt Lücken zu überspringen. Gleichzeitige identische Loads teilen sich ein Promise (`inflightLoads`);
  Schreib-/Backfill-Operationen je Quelle werden serialisiert; Fenster werden
  in `market_history_windows` protokolliert, Lücken als Kandidaten in
  `market_history_gaps`. Rate-Limits (HTTP 429) werden mit `Retry-After`
  beantwortet und als Fehlerzustand mit Retry angeboten.
- Orderprüfung: `/api/market/quote` bleibt ein Live-Abruf ohne DB- oder
  Historien-Fallback. `alpacaQuote`/`loadQuote` erhalten den Vortag; die
  Finanzprüfung lehnt weiterhin verzögerte, Ersatz- und veraltete Kurse ab.
  Die Insights-Vortags-/Periodenberechnung nutzt Börsen-Handelstage über
  `tradingDate` (z. B. Xetra `.DE` in `Europe/Berlin`) statt UTC-Kalendertage.
- Chart-Ladeanzeige: dezente, nicht blockierende Linienanimation für Erstabruf
  und gestaffeltes Nachladen mit echten Barzahlen/frühestem Datum, reduzierter
  Bewegung unter `prefers-reduced-motion`, Fehlerhinweis mit Retry. Der Chart
  bleibt währenddessen bedienbar.

## Isolierter Testbetrieb / Browse-Hinweis

Für einen isolierten Lauf ohne Veröffentlichung:

```sh
APP_ORIGIN=http://<browser-erreichbare-adresse>:8080 \
PGHOST=/pfad/zum/socket PGPORT=<port> PGDATABASE=<testdb> PGUSER=<user> \
node apps/api/dist/server.mjs
```

Der Server bindet auf `0.0.0.0:8080` und akzeptiert nur den exakten Host aus
`APP_ORIGIN`. Im aktuellen Entwicklungscontainer ist `172.28.0.2:8080` vom
Browse-Browser nicht erreichbar (`ERR_ADDRESS_UNREACHABLE`); `127.0.0.1:8080`
des Browsers ist ein anderer Host (`ERR_CONNECTION_REFUSED`). Für eine
Browse-Abnahme muss derselbe Build auf einem vom Browser aus erreichbaren Host
laufen (z. B. direkt auf dem Browser-Host oder über eine private
Container-Portfreigabe auf der Host-IP) und `APP_ORIGIN` exakt diese Adresse
sein. Kein öffentlicher Tunnel, keine produktiven Zugriffe.
