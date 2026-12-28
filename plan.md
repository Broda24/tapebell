# TAPEBELL · Projektplan

## Ziel und Architektur

0.9.4 ist eine Vorabversion zum Selbsthosting für einen Benutzer. Alle 29 Desktop-Ansichten bleiben im Umfang von 1.0. Mobile Spezialansichten folgen später. React, TypeScript, Vite, CodeMirror, Vela, Vela-PineTS und PineTS bleiben erhalten. Keine Änderungen an Upstream-Paketen. Deutsche Oberfläche mit Inter und JetBrains Mono, Europe/Berlin, EUR und 24-Stunden-Uhr als Ausgangskonfiguration. Die Paper-Simulation ist vom persönlichen Portfolio getrennt.

Die App liefert statische Assets und `/api/*` auf demselben Host. Das Einzelprofil wird in D22 manuell synchronisiert. Die Serverdaten liegen in einer dedizierten PostgreSQL-18-Instanz; IndexedDB enthält lokale Browserdaten. Der Python-Dienst ergänzt Marktdaten. Im App-Container prüft ein Node-Prozess dauerhafte Alarme. Alle Zugriffs- und Betriebsvoraussetzungen stehen im [Betriebshandbuch](docs/betrieb.md).

## Umfang

| Bereich                | Ansichten           | Abnahme                                                                                                            |
| ---------------------- | ------------------- | ------------------------------------------------------------------------------------------------------------------ |
| Dashboard und Research | D00, D08–09, D25–27 | Watchlist, Marktbreite, Pine-Filter, Kalender, Earnings, Optionen und Datenabdeckung                               |
| Charting und Daten     | D01–05, D20–21      | Original-Workspace, 2×2-Raster, Instrumente, Indikatoren, Zeichnungen, Vorlagen, Screenshots, Sessions und Routing |
| Pine                   | D06–07, D18–19, D28 | Preis- und Skriptalarme, Replay, Versionen, Editor, Profiler, Debugger, Backtests und Handelslisten                |
| Finanzen               | D10–14, D24         | Manuelle Portfolios, CSV, Risiko, Simulation, Freigabe, Gebühren, OCO, Teilfüllungen, Replay und Tiefe             |
| KI/MCP                 | D15–17              | Freiwillige Aktivierung, begrenzte Kontexte, Vorschau, Einmalfreigabe, Widerruf, Audit und Ausfälle                |
| Profil                 | D22–23              | Ersteinrichtung, Tastatur, Konflikte, Watchlists und Persistenz                                                    |

## Phasen

0–1: Planung und Fundament. 2–6: Fachmodule. 7: Deployment-Vorbereitung einschließlich der Umstellung auf Docker, PostgreSQL, GitHub Actions und GHCR. Kein automatisches Deployment.

8. Private Installation in Arcane durch den Betreiber. Zugriffsschutz und Host-Sicherung liegen außerhalb der App.
9. [Abnahme](testplan.md) aller 29 Ansichten mit synthetischen Testdaten. Zugriff, Datenanbieter, Wiederanlauf und Performance prüfen.
10. Fehler korrigieren, betroffene Abläufe und Regressionen erneut prüfen. Offene Pflichtfeeds und fehlende Rechte blockieren die jeweilige Abnahme.
11. Version 1.0.0 erst nach 29 bestandenen Ansichten und ausdrücklicher Produktivfreigabe.

## Grenzen

Polling ist nicht tickgenau. Anbieterrechte, zeitliche Abdeckung und Last unter Parallelbetrieb sind zu prüfen. Simulierte und verzögerte Daten kennzeichnen. Keine stillen Feedwechsel für Orders oder Alarme. Keine automatische Wiederholung zeitkritischer Schreibvorgänge nach einem Offline-Zeitraum. Für zusätzliche Kontingente und kostenpflichtige Dienste ist eine Freigabe nötig.
