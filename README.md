# TAPEBELL · 0.9.15

Selbst gehostete Desktop-Webanwendung für Aktienanalyse, Vela-Charts, PineTS, manuelle Portfolios und Paper Trading. Keine Broker-Orders. Diese Vorabversion ist für eine private Testumgebung vorgesehen. Die fachliche Abnahme der 29 Ansichten steht aus.

**Kein Login.** Wer den App-Port erreicht, kann alle Daten einsehen und ändern. Nur an eine private, zugriffsbeschränkte Schnittstelle binden. Keine öffentliche Portweiterleitung.

## Installation mit Arcane oder Docker Compose

1. [compose.yaml](compose.yaml) als neues Compose-Projekt `tapebell` übernehmen. Voraussetzung: Linux x86-64, Docker Compose ab 2.23.1 mit `configs.content`. Kein lokaler Build nötig.
2. Die [Variablen](deploy/arcane.example) in der privaten Stack-Konfiguration hinterlegen. Zwei voneinander unabhängige Zufallswerte mit je 64 Hexzeichen für `TAPEBELL_DB_PASSWORD` und `MARKET_COMPANION_TOKEN` erzeugen. Für den direkten Zugriff über ein privates Netz die IP der betreffenden **Host-Schnittstelle** als `TAPEBELL_BIND_IP` und die exakte Browseradresse einschließlich Protokoll und Port als `APP_ORIGIN` setzen. Standard: nur `http://127.0.0.1:8080`. `TAPEBELL_PORT` bestimmt den Host-Port.
3. Beide Images mit derselben `TAPEBELL_VERSION` beziehen: `0.9.15` für diese Version oder `latest` für die Update-Erkennung. PostgreSQL 18 verwendet ein eigenes Volume. Sofern die Pakete auf GHCR privat sind, muss Arcane zum Abruf bei `ghcr.io` mit `read:packages` angemeldet sein.
4. Stack starten, bis die Healthchecks erfolgreich sind. D23 abschließen und in D22 das erste Profil zum Server hochladen. Bei vorhandenen Daten zuerst den Serverstand prüfen. D20/D21 zeigen die Datenquellen. Für die Abnahme synthetische Depotdaten verwenden.

Details zu Ports, Updates und optionalen Anbietern: [Betrieb](docs/betrieb.md). [Sicherheitsgrenzen](SECURITY.md) und [Testplan](testplan.md) vor produktiver Nutzung lesen.

## Komponenten

| Dienst   | Aufgabe                                                                                                |
| -------- | ------------------------------------------------------------------------------------------------------ |
| `app`    | `ghcr.io/broda24/tapebell-app` · Frontend, Node.js-API, Datenbankmigrationen, Alarmprozess, KI und MCP |
| `market` | `ghcr.io/broda24/tapebell-market` · Python, FastAPI und yfinance, intern mit Diensttoken               |
| `db`     | `postgres:18-bookworm` · eigene Datenbank ohne veröffentlichten Port                                   |

Die verfügbaren Marktdaten hängen von externen Anbietern, Region und Nutzungsrechten ab. Für Level 2, Nachrichten, Vollmarkt, Kalender und Zinskurve sind teils separate Feeds erforderlich. KI und MCP haben standardmäßig kein Aufrufkontingent.

## Aus dem Quellcode bauen

Am gewünschten Versions-Tag `docker build -t tapebell-app .` und `docker build -t tapebell-market services/market-python` ausführen. Für lokale statische Prüfungen mit Node.js 26.15.1 oder neuer und Python 3.12: `npm ci --include=dev --ignore-scripts`, dann `npm run check`. Das Web-Bundle liegt unter `apps/web/dist`, das API-Bundle unter `apps/api/dist/server.mjs`. Die Dockerfiles installieren die jeweiligen Laufzeitabhängigkeiten.

## Lizenz

[AGPL-3.0-only](LICENSE). Der Quellcode zum Build ist unter [v0.9.15](https://github.com/Broda24/tapebell/tree/v0.9.15) zugänglich. Die Lizenzen der Drittanbieter gelten weiterhin. [Vela](https://velacharts.dev) stammt von LuxAlgo. Die eingebaute Chart-Attribution bleibt erhalten. Der Build erzeugt `/NOTICE.txt` mit Drittanbieterhinweisen.
