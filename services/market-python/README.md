# Marktdienst (yfinance Companion)

FastAPI-Dienst für ergänzende yfinance-Daten (Phase 2). Er verarbeitet keine Orders, hält keine Broker-Zugänge und antwortet ausschließlich mit Markt- und Researchdaten. Der Dienst wird vom Node.js-Backend (`apps/api/src/market/`) und von `insights` ausschließlich intern im Compose-Netz unter `http://market:8080` angesprochen.

## Betrieb

- Container: `docker build -t tapebell-market-python services/market-python`, Start mit gesetztem `MARKET_COMPANION_TOKEN` (mindestens 16 Zeichen, gemeinsames Secret mit dem Node.js-Backend). Port 8080, Healthcheck `GET /healthz` (ohne Authentifizierung, ohne Daten). Im Compose-Netz lauscht der Dienst nur intern; es gibt keine veröffentlichten Ports.
- Nicht als Root: Image benutzt UID/GID 10001, keine Schreibrechte im App-Verzeichnis nötig; funktioniert mit `read_only`, `cap_drop: ALL`, `no-new-privileges` und `tmpfs` für `/tmp` (`XDG_CACHE_HOME=/tmp`, `HOME=/tmp`).
- Alle Datenrouten verlangen `Authorization: Bearer <MARKET_COMPANION_TOKEN>`. Vergleiche laufen zeitkonstant; Fehlermeldungen enthalten keine Upstream-Details.
- Der Companion ist ausschließlich unter der festen internen Adresse `http://market:8080` erreichbar. Node.js-Backend und `insights` senden das Bearer-Secret nur an dieses eine Ziel, niemals an andere Hosts; Weiterleitungen werden nicht verfolgt (`redirect: "error"`). Es gibt keine vorgeschaltete Zugriffssteuerung, keinen Tunnel und keine zusätzlichen Zugriffsheader.
- Keine CORS-Middleware, keine Dokumentationsrouten (`/docs`, `/openapi.json` deaktiviert), keine Zugriffsprotokolle (Symbolabfragen stehen nicht im Log). Timeout pro Anfrage über `MARKET_COMPANION_TIMEOUT` (Standard 20 s).
- Paketversionen in `requirements.txt` sind gepinnt; Installation und Prüfung folgen in Phase 8/9 (lokal keine Installation vorgenommen).

## Routen

Unter `/v1/...` und als Root-Alias (`/bars`, `/quote`, `/meta`, `/search`, `/research`, `/health`) für andere serverseitige Module:

| Route | Zweck |
|---|---|
| `GET /v1/health` | Version von yfinance, für Provider-Diagnose (D20) |
| `GET /v1/bars?symbol=&interval=&limit=&from=&to=` | OHLCV-Bars, `interval` Minutenstring oder `D/W/M`, Zeit ms UTC, `adjustment: "raw"`, `delayed: true` |
| `GET /v1/quote?symbol=` | Letzter Kurs, optional Geld/Brief, Zeit ms UTC; fehlende Werte bleiben `null` |
| `GET /v1/meta?symbol=` | Name, Handelsplatz, Währung, Zeitzone, Anlageklasse, bekannte Sitzung |
| `GET /v1/search?q=&limit=` | Symbolsuche mit Handelsplatz, Währung (soweit ermittelbar), Quelle |
| `GET /v1/research?symbol=&kind=financials\|earnings\|options\|news[&expiration=YYYY-MM-DD]` | Normalisierte Researchdaten; Antwortform siehe `docs/market.md` |

Die Antwortform von `/research` ist mit den Normalisierern von `insights` abgestimmt (`periods` mit `values`, `events`, `expirations`/`chain`/`underlying`, `items`). Makro-Kalender und Zinskurve (`kind=calendar|yields`) gehören nicht zum Phase-2-Vertrag und werden mit 422 abgewiesen; Abstimmung mit `insights` in `docs/market.md` dokumentiert.

## Grenzen

- yfinance ist inoffiziell. Nutzungsrechte, Speicherung, Weitergabe und Rate-Limits sind vor Einsatz zu klären (I05); keine dauerhafte Rohdatenarchivierung.
- Intraday-Historie von Yahoo ist begrenzt (1-Minuten-Daten nur wenige Tage, 5-Minuten rund 60 Tage). Nicht unterstützte Zeiträume werden als `range_unavailable` (HTTP 422) gemeldet.
- Sitzungszeiten sind nur für bekannte US-Börsen (Alpaca-Abdeckung und US-Codes von yfinance) sicher; sonst bleibt `session: null`.
- Geld/Brief-Kurse von yfinance sind unzuverlässig; das Node.js-Backend markiert Ersatzwerte und Verzögerung sichtbar.
