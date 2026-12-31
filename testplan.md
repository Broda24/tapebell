# TAPEBELL · Abnahmematrix 1.0

**Stand 0.9.4: 0 von 29 funktional geprüft.** Ausführung erst in Phase 9 im privaten Docker-Stack. Wiederholung nach Korrekturen in Phase 10. Bis dahin nur statische Prüfungen und Build. Die Phasennummer bezeichnet die Umsetzung.

### Integrationsfälle aus der Codeprüfung 0.9.0

1. D23 → D22 → D03: Profil erstmalig hochladen, vier Watchlists wechseln und über zwei Tabs widersprüchlich speichern. Konflikt muss sichtbar bleiben. D00 → D01: Ereignis, Symbol, Intervall, Zeitmarke und Quellenabweichung prüfen.
2. D02 mit vier unterschiedlichen Serien bei sichtbarem und verborgenem Fenster messen. Verbindungsabbruch und 429 provozieren, Nachladen ohne doppelte Bars prüfen. Screenshot Studio auf Quellenangabe, Attribution und ausgeschlossene Ebenen prüfen.
3. D04/D09/D18/D28: CSP je Worker-URL kontrollieren, keine dynamische Ausführung auf der Hauptseite. Abbruch, Timeout, unvollständige Historie und `request.security` vor dem simulierten Zeitpunkt. Großes Universum vollständig paginieren; Stichprobe und Gesamtheit unterscheiden.
4. D16 → D11: Einmalfreigabe gegen veränderte Parameter, abgelaufene Frist und fremdes Konto prüfen. Bei ungünstiger Kursänderung mit 0 bp keine Ausführung. Parallel zwei Bestätigungen, Storno und Verarbeitung auslösen. Keine doppelten Buchungen, kein negativer Bestand, keine Teilbuchungen bei PostgreSQL-Konflikten.
5. Zugangsmatrix prüfen: Benutzer, fremde Identität, Alarmdienst, Marktdienst und MCP-Client. Entzug einer Berechtigung und Entfernen der Secret-Zuordnung müssen wirksam sein. Companion bei geschlossenem Browser prüfen, einschließlich Neustart, verspäteter Daten und doppelter Zustellung.
6. Details und zusätzliche Fälle in [Market](docs/market.md), [Pine](docs/pine.md), [Finance](docs/finance.md), [Assistant](docs/assistant.md), [Insights](docs/insights.md) und [Betrieb](docs/betrieb.md).
7. D07 → D14 → D11 → D14: Kerzenschluss bei unterschiedlichen Browser- und Börsenzeitzonen prüfen, auch bei Zeitumstellung. Keine automatische Kontobuchung, kein Übertrag lokaler Trades. Konto und Symbol müssen bei der Orderprüfung identisch bleiben.

### Zusätzliche Fälle aus Phase 1 (offen)

- D23 nach bestätigtem Schritt neu laden, fortsetzen und abschließen. Ungültige Symbole und Startbeträge müssen die Übernahme verhindern. Bei gesperrtem IndexedDB verständliche Meldung prüfen.
- D22: Alt+K ändern, Darstellung und Zeitzone speichern, Startansicht ohne URL-Fragment öffnen. Löschen abbrechen und anschließend bestätigen. Serverprofil muss erhalten bleiben.
- D00: Watchlist per Dialog ändern, bei drei sichtbaren Spalten ab 1161 px beide Trenner ziehen und per Pfeiltasten verschieben, „Heute“ sortieren, neu laden, lokale Werte und unveränderte Symbolreihenfolge prüfen. Standardwerte wiederherstellen. Alle freigegebenen D-Nummern über Schnellzugriff finden. Keine fiktiven Kurse oder Depotwerte.
- Profil-API: Einzelprofil, Host, Origin, Größenlimit, ungültige Daten und Rate-Limit prüfen. Zwei Profile mit identischer Revision speichern: nur der erste Schreibvorgang darf erfolgreich sein. Beim Konflikt keine lokale Kopie verlieren.
- PostgreSQL: Migrationen beim Erststart und erneutem Start prüfen, verwaiste Buchungen abweisen und getrennte Schlüsselräume für Paper-Konten und Portfolios bestätigen.

### Abnahme je Ansicht

Referenzen und Datenrechte: [Marktdaten](docs/market.md). A = Alpaca, Y = yfinance, F = gesondert zu klärender Feed, P = private oder interne Daten, K = KI/MCP. PNG bezeichnet eine lokale Aufnahme mit simulierten Daten. „Entwurf“ bedeutet, dass keine eigene lokale Aufnahme vorliegt. Alle folgenden Abnahmekriterien sind offen.

| ID  | Phase | Referenz                 | Daten   | Testfall und erwartetes Ergebnis                                                                                                                                       |
| --- | ----: | ------------------------ | ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D00 |     6 | Dashboard-Entwurf        | A/Y/F/P | Ohne Depot starten, Watchlist wählen, Ereignis öffnen. Chart übernimmt Symbol und Zeit. Bei News-Ausfall bleiben Kennzahlen, Stimmung, Chancen und Termine nutzbar.    |
| D01 |     2 | D01-btc.png              | A/P     | Symbol und Intervall ändern, zeichnen, Vorlage und Screenshot speichern. Zweites Profil stellt Workspace und Zeichnungen wieder her.                                   |
| D02 |     2 | D02-grid.png             | A/P     | Vier Charts öffnen, zwei koppeln. Intervallwechsel betrifft nur die Gruppe. Layout nach Neustart identisch.                                                            |
| D03 |     2 | D03-symbol.png           | A/Y     | Gleichnamige Ticker suchen. Handelsplatz, Währung und Quelle bleiben nach Auswahl eindeutig.                                                                           |
| D04 |     2 | D04-ind.png              | A/P     | Chartarten und Indikatoren je Referenzversion aufrufen, Parameter speichern, Ergebnis mit festen Kerzen vergleichen. Plugin-Lücken erfassen.                           |
| D05 |     2 | D05-fib.png              | P       | Fibonacci zeichnen, sperren, im Objektbaum ausblenden und wiederherstellen. Anker bleiben nach Zoom und Reload korrekt.                                                |
| D06 |     3 | Entwurf                  | A/P     | Schwelle bei geschlossenem Tab kreuzen. Companion meldet einmal, Browserregel pausiert. Webhook-Fehler, Ruhezeit und verweigerte Benachrichtigung prüfen.              |
| D07 |     3 | D07-replay.png           | A/P     | Replay pausieren, vorspulen und Order simulieren. Keine künftigen Bars, keine Änderung am normalen Paper-Konto.                                                        |
| D08 |     6 | Entwurf                  | A/F     | Sektor-Heatmap mit unvollständiger Abdeckung öffnen. Universum, Ausfälle, Session und Vergleichszeit sind ersichtlich.                                                 |
| D09 |     6 | Entwurf                  | A/F/P   | Watchlist und Vollmarkt mit derselben Pine-Regel filtern. Treffer mit vorbereiteten Sollwerten vergleichen, Regel erneut laden.                                        |
| D10 |     4 | Entwurf                  | P       | Offene Order stornieren und neu laden. Positionen, Status und Journal stimmen überein.                                                                                 |
| D11 |     4 | D11-aapl.png             | A/P     | Market, Limit, Stop und Bracket prüfen. Doppelklick erzeugt eine Order, veralteter Kurs keine Ausführung.                                                              |
| D12 |     4 | D12-dom.png              | F       | Mehrere Preisstufen und Time & Sales gegen berechtigten Feed vergleichen. Fehlende Tiefe wird eindeutig ausgewiesen.                                                   |
| D13 |     4 | Entwurf                  | P/F     | Zwei Depots anlegen. CSV mit Dezimalkomma, Dublette und Fehler importieren, exportieren und zurücknehmen. Manuelle Buchungen bleiben erhalten.                         |
| D14 |     4 | D14-eth.png              | A/P     | Teilfüllung, Gebühren, Slippage und Neustart simulieren. Stückzahl und Cash stimmen, keine doppelte Buchung.                                                           |
| D15 |     5 | D15-ai.png               | K/P     | Chart erklären und Pine-Vorschlag erzeugen. Nur freigegebener Kontext wird übertragen. Bei Ausfall bleibt der Chart bedienbar.                                         |
| D16 |     5 | Entwurf                  | K/P     | Vorschlag ablehnen, ändern und einzeln bestätigen. Alte Freigabe ist ungültig. Audit zeigt Entscheidung und genau eine Simulation.                                     |
| D17 |     5 | Entwurf                  | K/P     | MCP-Client und -Server getrennt verbinden, Leserecht erteilen und entziehen. Schreibzugriff ohne Freigabe bleibt gesperrt.                                             |
| D18 |     3 | D18-studio.png           | P       | Eigenes Skript speichern, ändern und frühere Version wiederherstellen. Fehler zeigt Position, letzte gültige Vorschau bleibt erkennbar.                                |
| D19 |     3 | D19-debug.png, nur Chart | P       | Haltepunkt setzen, Variablen je Bar prüfen, Profil erstellen und Berechnung abbrechen. UI bleibt bedienbar.                                                            |
| D20 |     2 | Entwurf                  | A/Y/F   | Provider ohne Berechtigung wählen. Tarif, Status und fehlende Rechte sind sichtbar, Schlüssel bleiben serverseitig.                                                    |
| D21 |     2 | Entwurf                  | A/Y     | Feed unterbrechen und wiederverbinden. Lücken ergänzen, Duplikate verwerfen und Ersatzhistorie markieren.                                                              |
| D22 |     1 | Entwurf                  | P       | Zeitzone, Shortcuts und Startansicht ändern. Konflikte melden, Einstellungen synchronisieren und zurücksetzen.                                                         |
| D23 |     1 | Entwurf                  | P/A     | Erststart abbrechen, fortsetzen und Watchlist anlegen. Kein Depotzwang, keine Trading-Schlüssel.                                                                       |
| D24 |     4 | Entwurf                  | P/F     | Mehrwährungsdepot mit Gebühren und Dividenden gegen Handrechnung prüfen. Konzentration, FX-Effekt und Stresstest nachvollziehen.                                       |
| D25 |     6 | Entwurf                  | F       | Kalender über Zeitumstellung öffnen. Lokale Zeit, Revisionen und Laufzeiten der Zinskurve stimmen mit Quelle überein.                                                  |
| D26 |     6 | Entwurf                  | Y/F     | Zwei Quartale vergleichen. Berichtsperiode, Einheit, fehlender Wert und geschätzter Earnings-Termin bleiben unterscheidbar.                                            |
| D27 |     6 | Entwurf                  | F       | Verfall wechseln, Strike und Szenario auswählen. Optionskette und Ergebnis gegen Referenz prüfen, verzögerte Quotes kennzeichnen.                                      |
| D28 |     3 | Entwurf                  | P/A     | Strategie zweimal mit identischen Daten und Parametern rechnen. Handelsliste, Kennzahlen und Bericht stimmen überein. Parametervergleich und zeitliche Grenzen prüfen. |

## Reihenfolge ab Phase 9

1. **Zugang:** Staging isolieren, nur synthetische Testdepots nutzen. Zugriff ohne Login ausschließlich über die freigegebene Schnittstelle. Keine veröffentlichten Ports für DB und Marktdienst. Keine Secrets in Browser, Logs oder Artefakten. Nur Marktdatenaufrufe an externe Finanzdienste zulassen.
2. **Erster Ablauf:** D23 → D00 → Watchlist → echter freigegebener Alpaca-Kurs → D01 → Zeichnung → zweites Browserprofil. Bei Fehler zuerst Ursache und betroffene Ansichten dokumentieren.
3. **Fachlogik:** Unit- und Vertragstests mit festen Eingaben, anschließend alle 29 Fälle. Je Ansicht Tastatur, Laden, leere Daten, Fehler, fehlende Rechte und relevante Persistenz prüfen. Fehlender Pflichtfeed zählt als blockiert.
4. **Robustheit:** Offline, konkurrierende Tabs, abgelaufene Sitzung, HTTP 429, Feed-Lücke, Neustart, UTC/Sommerzeit und Splits. Keine doppelten Ereignisse oder nachgesendeten Orders.
5. **Browser und Betrieb:** Vier Charts unter Last, geschlossener Browser, Companion-Neustart, Zustellung und Speicher dokumentieren. Datenbestand nach einem Containerwechsel bestätigen.
6. **Phase 10:** Fehler privat mit ID aufnehmen, korrigieren, betroffenen Fall und abhängige Abläufe erneut prüfen. Erst nach 29 bestandenen Ansichten und bestandenen übergreifenden Prüfungen Freigabe für 1.0 anfragen.

Pro Lauf erfassen: Datum, Build, Browser, Umgebung, Test-ID, Feed und Datenstand, Eingabe, Soll, Ist, Ergebnis (bestanden/fehlgeschlagen/blockiert), bereinigter Nachweis, Issue-ID und Nachtest. Keine privaten Daten in öffentliche Berichte übernehmen.
