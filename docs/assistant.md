# Modul assistant (Phase 5, D15–D17)

Stand 01.01.2027 · Version 0.9.17 · Node.js-Backend, PostgreSQL 18, nur statisch geprüft · funktionale Abnahme offen (I09).

Das Modul liefert den KI-Copiloten mit Pine-Hilfe (D15), Einzelfreigaben, Rechte und Audit (D16) sowie MCP-Server und MCP-Client (D17). Es ist strikt opt-in, führt niemals Orders oder Simulationen aus und kennt keinen Broker- oder Live-Trading-Pfad. Papier-Orderentwürfe sind unverbindliche Vorschläge; D11 öffnet erst nach Einzelfreigabe und einmaliger Übergabe.

## Dateien

| Bereich       | Datei                                                                                                                                                         |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Web (D15–D17) | `apps/web/src/assistant/index.tsx`, `shared.tsx`, `approvals.tsx`, `mcp.tsx`, `assistant.css`                                                                 |
| API           | `apps/api/src/assistant/index.ts` (`handle`), `http.ts`, `core.ts`, `tools.ts`, `ai.ts`, `provider.ts`, `approvals.ts`, `mcp-protocol.ts`, `mcp-inbound.ts`, `mcp-routes.ts` |
| Migration     | zentrale PostgreSQL-18-Migration (außerhalb dieses Moduls; siehe unten)                                                                                       |
| Doku          | `docs/assistant.md`                                                                                                                                           |

Die Web-Komponente `apps/web/src/assistant/index.tsx` exportiert default eine React-Komponente mit `FeatureProps` aus `../feature`. Sie entscheidet anhand von `props.page` über D15, D16 oder D17. Alle CSS-Selektoren liegen unter `.assistant`. Die Shell muss die drei Ansichten auf diese Komponente routen; die Modul-API muss unter `/api/assistant/*` an `handle(ctx)` delegiert werden.

## Sicherheits- und Datenmodell

- **Kein App-Login, festes Einzelprofil:** Das Modul verlangt keine App-Anmeldung. Die Shell setzt das feste Einzelprofil als `ctx.owner`; alle Modulzugriffe sind auf diesen Wert begrenzt. Externe MCP-Clients authentifizieren sich weiterhin ausschließlich mit ihrem eigenen Bearer-Token.
- **Opt-in:** `assistant_settings` startet ohne Zeile als `{aiEnabled:false,mcpEnabled:false}`. Erst ein ausdrücklicher Wechsel über D15/D17 oder `POST /api/assistant/settings` aktiviert KI oder MCP. Widerruf wirkt sofort; MCP sperrt dann alle Tokens und ausgehenden Aufrufe.
- **KI-Kontext:** Pro Anfrage wird nur die aktuelle Eingabe und – nur bei `allowContext:true` – der angezeigte Chartkontext (Symbol, Intervall, höchstens 80 Kerzen, UI nutzt 60) an die konfigurierte OpenAI-kompatible API übertragen. Depot, Watchlist, Skripte, Tokens und Audit werden nicht automatisch mitgesendet. Prompts und Chartdaten werden nicht im Audit und nicht in eigenen Tabellen gespeichert.
- **Paper-only:** Der Werkzeugkatalog enthält keine Order-, Broker- oder Live-Funktion. `paper_order.draft` erzeugt ausschließlich eine offene Freigabe. Die Übergabe an D11 ist ein separater, einmaliger Schritt und führt weiterhin keine Order aus.
- **Keine fremden Tools ohne Freigabe:** Jedes Werkzeug braucht ein aktives Recht für den jeweiligen Agenten (`ai` oder `mcp:<clientId>`). Beim MCP-Server werden nicht freigegebene Werkzeuge weder in `tools/list` gelistet noch bei `tools/call` ausgeführt. Ausgehende MCP-Werkzeuge sind nach der Entdeckung zunächst gesperrt; nur schreibgeschützte Werkzeuge können freigegeben werden, Schreibwerkzeuge bleiben dauerhaft gesperrt.
- **Keine Secrets im Klartext:** MCP-Client-Tokens werden nur einmal ausgegeben und als SHA-256-Hash gespeichert. Das Client-Token ist ein vom Modul für die Client-Anmeldung erzeugtes Zugangsmerkmal, kein Anbieter- oder Server-Secret; es wird nach dem Anlegen nicht erneut auslesbar gespeichert. Externe MCP-Secrets bleiben in der Server-Umgebung (`ASSISTANT_MCP_SECRET_*`) und werden ausschließlich über die serverseitige Zuordnung `ASSISTANT_MCP_OUTBOUND_TARGETS` einer exakten Ziel-URL inklusive Pfad zugeordnet; Client/UI können keine beliebige Kombination aus Host und Secret wählen. Der in der Oberfläche eingegebene KI-API-Key wird pro Eigentümer verschlüsselt (AES-256-GCM mit HKDF-Bindung an Zweck und Eigentümer) in `assistant_ai_provider` gespeichert; der vorhandene Server-Masterkey (`MARKET_MASTER_KEY` oder 0600-Datei im persistenten Volume) liegt getrennt von PostgreSQL und wird nie zurückgegeben oder geloggt. URL, Modell und Key werden nie in Antworten, Audit oder Logs ausgegeben. `ASSISTANT_API_URL`/`ASSISTANT_API_KEY`/`ASSISTANT_AI_MODEL` bleiben vollständiger ENV-Fallback, wenn kein gespeicherter Eintrag vorhanden oder entschlüsselbar ist; gespeicherte und ENV-Felder werden nie gemischt. Auditdetails enthalten keine Tokens, API-Keys, Prompts, Chartdaten oder Argumente.
- **Einzelfreigaben:** Zustimmung ist an Werkzeug, kanonische Parameter (`parameters_hash`) und `revision` gebunden. Sie verfällt nach TTL. `consume` setzt atomar `status='consumed'` und `used_at`; ein zweiter Aufruf schlägt fehl. Eine Bearbeitung erhöht die Revision, setzt eine bestehende Freigabe auf `pending` zurück und protokolliert `approval.invalidated`; alte Revision/Hash sind danach ungültig.
- **Audit:** Append-only. Statuswechsel von Freigaben schreiben Update und Audit in einer PostgreSQL-Batch-Transaktion; `transition_id` verhindert doppelte Auditzeilen bei parallelen Statuswechseln. Lesen, Bearbeiten oder Löschen des Audits über die API gibt es nicht.

## REST-Schnittstellen

Alle Antworten sind JSON mit `Cache-Control: private, no-store` und `X-Content-Type-Options: nosniff`. POST-Anfragen benötigen `Content-Type: application/json` und einen JSON-Objekt-Body; unbekannte Felder werden abgelehnt. Fehler haben die Form `{ "error": "<ApiError>", "code": "<spezifisch>", ... }` (z. B. HTTP 400, 403, 409, 429). Das Modul kennt keine App-Anmeldung; die Shell übergibt das feste Einzelprofil `ctx.owner`, setzt das globale Rate-Limit und stellt `ctx.db` sowie `ctx.readInternal` bereit.

| Methode und Pfad                                 | Zweck / Body                                                                                                                   | Antwort                                                         |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------- |
| `GET /api/assistant/status`                      | Status, Settings, Kontingente, Toolkatalog, aktive Rechte                                                                      | `{settings, ai, mcp, tools, permissions, now}`                  |
| `POST /api/assistant/settings`                   | `{aiEnabled?:boolean, mcpEnabled?:boolean}` mindestens ein Feld                                                                | `{settings}`; Audit `settings.update`                           |
| `GET /api/assistant/provider`                    | aktueller KI-Endpunkt ohne Key                                                                                                 | `{configured, source:"environment"\|"saved"\|"none", url, model}` |
| `POST /api/assistant/provider`                   | `{url, model, apiKey}` (alle Pflicht) oder `{reset:true}` zum Löschen des gespeicherten Eintrags                            | gleiche Antwort wie GET; Key wird nie zurückgegeben             |
| `POST /api/assistant/chat`                       | `{mode:"explain"\|"pine", prompt, allowContext:boolean, context?, allowProposal?:boolean}`                                     | KI-Antwort, siehe unten                                         |
| `GET /api/assistant/approvals?limit=1..100`      | Freigaben (Standard 100)                                                                                                       | `{items, now}`                                                  |
| `POST /api/assistant/approvals/:id/decision`     | `{decision:"approve"\|"reject", revision, reason?}`                                                                            | `{item}`; 409 bei veralteter Revision/Ablauf                    |
| `POST /api/assistant/approvals/:id/edit`         | `{parameters: object, expectedRevision}`                                                                                       | `{item}`; Revision +1, Status `pending`, alte Freigabe ungültig |
| `POST /api/assistant/approvals/:id/consume`      | `{revision, parametersHash}`                                                                                                   | `{handoff:{key,payload}, item}`; genau einmal                   |
| `GET /api/assistant/permissions`                 | aktive Rechte                                                                                                                  | `{items}`                                                       |
| `POST /api/assistant/permissions`                | `{principal:"ai"\|"mcp:<id>", tool, grant:boolean}`                                                                            | `{ok, principal, tool, granted}`                                |
| `GET /api/assistant/audit?limit=1..200`          | Audit (Standard 100)                                                                                                           | `{items}`                                                       |
| `GET /api/assistant/mcp/clients`                 | eingehende Clients ohne Token/Hash                                                                                             | `{items}`                                                       |
| `POST /api/assistant/mcp/clients`                | `{name}`; nur bei aktivem MCP                                                                                                  | `{client, token}` (Token einmalig)                              |
| `POST /api/assistant/mcp/clients/:id/revoke`     | `{}`; sperrt Token und Rechte sofort                                                                                           | `{client}`                                                      |
| `GET /api/assistant/mcp/servers`                 | ausgehende Server inkl. Werkzeuge, Allowlist und serverseitig zugeordneten Zielen                                              | `{items, outbound:{configured,allowedHosts,targets}}`           |
| `POST /api/assistant/mcp/servers`                | `{name, url}`; allowlistgeprüfte HTTPS-URL; `secretEnv` wird abgelehnt und serverseitig aus der exakten Zielzuordnung bestimmt | `{server}`                                                      |
| `POST /api/assistant/mcp/servers/:id/toggle`     | `{enabled:boolean}`                                                                                                            | `{server}`                                                      |
| `POST /api/assistant/mcp/servers/:id/discover`   | `{}`; führt `initialize` + `tools/list` aus                                                                                    | `{server}`; 502 bei Upstream-Fehler                             |
| `POST /api/assistant/mcp/servers/:id/permission` | `{tool, grant:boolean}`; Schreibwerkzeuge immer 403                                                                            | `{tool}`                                                        |
| `POST /api/assistant/mcp/servers/:id/call`       | `{tool, arguments?:object}`; nur freigegebene Lesewerkzeuge                                                                    | `{serverId, tool, result}`                                      |
| `POST /api/assistant/mcp/servers/:id/remove`     | `{}`; entfernt Server und Werkzeugliste                                                                                        | `{removed:true}`                                                |
| `POST /api/assistant/mcp`                        | MCP Streamable HTTP, siehe unten                                                                                               | JSON-RPC-Antwort oder 202                                       |

### Statusform

```json
{
  "settings": { "aiEnabled": false, "mcpEnabled": false },
  "ai": {
    "available": false,
    "model": "gpt-4o-mini",
    "dailyLimit": 40,
    "used": 0,
    "remaining": 40,
    "maxPromptChars": 2000,
    "maxBars": 80,
    "maxTokens": 700
  },
  "mcp": {
    "enabled": false,
    "endpoint": "/api/assistant/mcp",
    "protocolVersion": "2025-06-18",
    "dailyLimit": 120,
    "used": 0,
    "remaining": 120,
    "outbound": {
      "configured": false,
      "allowedHosts": [],
      "targets": []
    }
  },
  "tools": [],
  "permissions": [],
  "now": 1798454400
}
```

`ai.available` ist nur `true`, wenn ein gültiger gespeicherter KI-Endpunkt oder der vollständige ENV-Fallback (URL, API-Key und Modell) konfiguriert ist. `ai.model` ist `null`, wenn kein gültiges Modell konfiguriert ist.

### KI-Endpunkt (`GET`/`POST /api/assistant/provider`)

- **Antwort:** `{configured:boolean, source:"environment"|"saved"|"none", url:string, model:string}`. Bei `source:"none"` sind `url` und `model` leere Strings. Der API-Key wird nie zurückgegeben.
- **Speichern:** `POST` mit `{url, model, apiKey}` verlangt alle drei Felder und lehnt unbekannte Felder ab. Die URL muss absolut `https:` sein, darf keine Zugangsdaten, Query, Fragment oder einen Port außer 443 enthalten, muss auf `/chat/completions` enden und darf weder IP-Literal noch `localhost`, Einzelhostname oder lokale/interne Namen (`.local`, `.internal`, `.home.arpa`, `metadata.google.internal`) verwenden (SSRF-Schutz). Modell und Key entsprechen den Grenzen aus `core.ts` (Modell `[A-Za-z0-9@._:/-]{1,120}`, Key 1–4.096 Zeichen ohne Steuerzeichen). Jeder Speichervorgang ersetzt URL, Modell und Key gemeinsam; ein alter Key wird nie an eine neue URL umgeleitet.
- **Löschen:** `POST` mit `{reset:true}` entfernt ausschließlich den gespeicherten Eintrag; danach greift wieder der vollständige ENV-Fallback oder `source:"none"`.
- **Auflösung:** Ein gültiger gespeicherter Eintrag hat Vorrang und liefert ausschließlich gespeicherte URL, Modell und Key. Fehlt er, nicht entschlüsselbar oder ungültig, wird ausschließlich der vollständige ENV-Fallback verwendet. Aktivierung (`aiEnabled`), Tagesbudget und MCP bleiben unberührt; die Aktivierung muss weiterhin ausdrücklich opt-in erfolgen. Der Status in den Datenquellen zeigt den gespeicherten bzw. ENV-Endpunkt synchron an.

### KI-Anfrage und -Antwort (D15)

Anfrage:

```json
{
  "mode": "explain",
  "prompt": "Erkläre den jüngsten Ausbruch im Chart.",
  "allowContext": true,
  "context": {
    "symbol": "AAPL",
    "interval": "D",
    "bars": [
      {
        "time": 1798416000000,
        "open": 100.0,
        "high": 101.2,
        "low": 99.8,
        "close": 100.9,
        "volume": 1234567
      }
    ]
  }
}
```

- `context` ist nur mit `allowContext:true` zulässig, dann Pflicht und streng auf `symbol`, `interval`, `bars` (1–80 Kerzen mit `time/open/high/low/close/volume`) begrenzt. Zusätzliche Felder werden abgelehnt. Maximale Größe 24.000 Bytes; gesamter Body maximal 65.536 Bytes.
- `prompt`: 1–2.000 Zeichen. `allowProposal:true` verlangt das aktive Recht `ai` auf `paper_order.draft`; sonst HTTP 403 `tool_not_granted` und Audit `ai.tool.denied`.
- Antwort:

```json
{
  "answer": "…",
  "pine": null,
  "structured": true,
  "proposal": {
    "id": "…",
    "tool": "paper_order.draft",
    "revision": 1,
    "status": "pending",
    "expiresAt": 1798455300,
    "parametersHash": "…",
    "parameters": {
      "symbol": "AAPL",
      "side": "buy",
      "orderType": "market",
      "quantity": "1",
      "timeInForce": "day"
    }
  },
  "usage": { "limit": 40, "used": 1, "remaining": 39 },
  "model": "gpt-4o-mini",
  "warning": "optional"
}
```

- **Konfiguration:** `ASSISTANT_API_URL` muss eine absolute `https:`-URL sein, deren Pfad auf `/chat/completions` endet; Zugangsdaten in der URL und Fragmente sind unzulässig. `ASSISTANT_API_KEY` ist ein nicht leerer Server-Key ohne Steuerzeichen. `ASSISTANT_AI_MODEL` muss dem Muster `[A-Za-z0-9@._:/-]{1,120}` entsprechen. Es gibt kein Standardmodell. Fehlt eine der drei Angaben oder ist sie ungültig, bleibt `ai.available=false`; `/chat` liefert dann HTTP 503 `ai_unavailable` ohne Kontingentbuchung.
- **Provider-Aufruf:** Die vollständige URL wird per `POST` ohne Streaming aufgerufen (`Authorization: Bearer <ASSISTANT_API_KEY>`, `Content-Type: application/json`, `Accept: application/json`). Der Body enthält ausschließlich `{model, messages, max_tokens, temperature:0.2, stream:false}`; `messages` enthält den Systemprompt und die aktuelle Eingabe samt optionalem Chartkontext. Der Anfrage-Body ist auf 131.072 Bytes begrenzt.
- **Antwortgrenzen:** Erwartet wird HTTP 2xx mit `Content-Type: application/json`. Die Antwort wird als Stream auf höchstens 262.144 Bytes begrenzt (zusätzlich zur Prüfung von `Content-Length`). Der gesamte Aufruf inklusive Body-Lesen hat ein Zeitlimit von 30 Sekunden. Redirects werden nicht verfolgt (`redirect:"error"`). Die Antwort wird als JSON-Objekt `{answer,pine,proposal}` erwartet; bei unstrukturierter oder ungültiger Modellantwort gibt es klaren `warning`-Hinweis, `pine` bleibt `null` oder `proposal` wird verworfen. Kein Retry, kein automatischer Anbieter- oder Modellwechsel.
- **Fehler:** Provider-Fehler, Redirect, Timeout, zu große oder ungültige Antwort und leere Antwort erstatten die Kontingentbuchung und liefern HTTP 502 `ai_failed` mit Audit `ai.chat`/`error` (`reason` ist `provider_error`, `timeout`, `response_too_large` oder `empty_response`). Antworten und Audit enthalten weder API-Key noch Provider-Body. Ein Konfigurationsfehler vor der Reservierung liefert HTTP 503 `ai_unavailable`.
- Der Pine-Entwurf wird weder ausgeführt noch validiert oder gespeichert. Die Oberfläche kennzeichnet ihn als ungeprüft und bietet nur lokale Navigation nach D18.

### Verwaltete Werkzeuge

| Name                       | Zugriff | KI-fähig | Wirkung                                                                                                                                    |
| -------------------------- | ------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `market.quote.read`        | Lesen   | nein     | ruft die interne Route `GET /api/market/quote?symbol=…` ab; Form gemäß Marktmodul                                                          |
| `market.bars.read`         | Lesen   | nein     | ruft die interne Route `GET /api/market/bars?symbol=…&interval=…` ab; `interval` Minuten 1–1440 oder D/W/M, `limit` 1–200 (Standard 60)    |
| `finance.summary.read`     | Lesen   | nein     | ruft die interne Route `GET /api/finance/summary` ab; Form `{value,day,currency,positions}`; höchstens 500 Positionen werden weitergegeben |
| `assistant.approvals.read` | Lesen   | nein     | liest die letzten 50 Freigaben des Profils aus PostgreSQL                                                                                  |
| `paper_order.draft`        | Entwurf | ja       | legt ausschließlich einen offenen Freigabevorschlag an; führt nichts aus                                                                   |

- Die internen Lese-Werkzeuge rufen ausschließlich `ctx.readInternal(target, signal)` aus `context.ts` für die freigegebenen Pfade `/api/market/quote`, `/api/market/bars` und `/api/finance/summary` auf derselben Herkunft auf. Es gibt **keinen** Netzwerk-`fetch`-Fallback und keine Weitergabe von Auth-Headern oder Tokens durch das Modul: Fehlt `ctx.readInternal`, schlägt der Aufruf geschlossen mit `internal_unavailable` fehl. Ein Fehler, eine Verweigerung der Shell-Allowlist, ein ungültiges Format oder eine zu große Antwort führt zu einem expliziten Werkzeugfehler; es werden keine Daten erfunden. Zeitlimit 8 s, Ergebnisgrenze 65.536 Bytes.
- `paper_order.draft` erlaubt nur `symbol`, `side` (`buy`/`sell`), `orderType` (`market`/`limit`/`stop`), `quantity`, passenden `limitPrice` oder `stopPrice`, `timeInForce:"day"` und optionale `rationale` (max. 500 Zeichen). Beträge sind Dezimalstrings mit höchstens 6 Nachkommastellen; fremde Felder wie `account`, `broker`, `live` oder `execute` werden abgelehnt.
- Werkzeugergebnisse werden auf 65.536 Bytes begrenzt. `tools/call` (eingehend) zählt auf das MCP-Tageskontingent, sobald Berechtigung und Argumentprüfung bestanden sind; auch Werkzeugfehler nach dem Aufruf verbrauchen das Kontingent. Ungültige Argumente und fehlende Rechte verbrauchen kein Kontingent.

## Übergabe an D11 (Schnittstellenvertrag)

Nach `approve` und erfolgreichem `consume` schreibt D16 den vom Server gelieferten Payload unter dem Schlüssel `tapebell.assistant.paperOrderDraft.v1` in `sessionStorage` und navigiert mit `go("D11", symbol)`. Der Schlüssel wird vor dem Verbrauch getestet; schlägt der lokale Speicher fehl, wird die Freigabe nicht verbraucht. Es gibt keine Offline-Warteschlange.

```json
{
  "approvalId": "…",
  "revision": 2,
  "parametersHash": "…",
  "tool": "paper_order.draft",
  "mode": "paper",
  "execution": "draft_only",
  "parameters": {
    "symbol": "AAPL",
    "side": "buy",
    "orderType": "limit",
    "quantity": "1",
    "limitPrice": "100.00",
    "timeInForce": "day"
  },
  "handedOffAt": 1798454700
}
```

**Übergabe an D11:** Finance entfernt den lokalen Entwurf und verifiziert seine Kennung, Revision und seinen Hash gegen die Freigabe. Die verbindlichen Parameter stammen aus PostgreSQL. Auf die Prüfung folgt eine eigene Bestätigung der Simulation mit `reviewId`. Details zu Einmaligkeit, Preisschutz und Audit: [Finance](finance.md).

## MCP-Server `/api/assistant/mcp` (D17, eingehend)

Authentifizierung und Transport:

1. Die Shell prüft Origin und ihr globales Rate-Limit; das Modul setzt keine App-Anmeldung voraus. Zusätzlich prüft der Endpunkt einen vorhandenen `Origin`-Header gegen `ctx.url.origin`.
2. Jeder Aufruf braucht `Authorization: Bearer <Client-Token>` eines nicht widerrufenen Clients desselben festen Profils. Fehler: HTTP 401 mit `WWW-Authenticate: Bearer realm="tapebell-mcp"`. Bei global deaktiviertem MCP: HTTP 403 `mcp_disabled`.
3. Nur `POST` ist erlaubt; `GET`, `DELETE` usw. liefern nach Authentifizierung HTTP 405 mit `Allow: POST`. Es gibt keinen serverinitiierten SSE-Kanal; Antworten sind JSON (`application/json`). Das ist eine zustandslose Streamable-HTTP-Umsetzung ohne `Mcp-Session-Id`.
4. Erforderliche Header: `Content-Type: application/json` (sonst 415) und `Accept` mit beiden Werten `application/json` und `text/event-stream` (sonst 406). Body maximal 65.536 Bytes (sonst 413). `MCP-Protocol-Version` wird, wenn vorhanden, gegen die unterstützten Versionen geprüft.
5. Unterstützte Protokollversionen: `2025-06-18` (Standard) und `2025-03-26`. Auf eine unbekannte angeforderte Version in `initialize` antwortet der Server mit `2025-06-18`.

Methoden (JSON-RPC 2.0, keine Batches):

| Methode                                                               | Verhalten                                                                                                                                   |
| --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `initialize`                                                          | liefert `{protocolVersion, capabilities:{tools:{listChanged:false}}, serverInfo:{name:"tapebell-assistant",version:"0.9.17"}, instructions}` |
| `notifications/initialized` (und andere Benachrichtigungen ohne `id`) | HTTP 202 ohne Body                                                                                                                          |
| `ping`                                                                | `{}`                                                                                                                                        |
| `tools/list`                                                          | nur Werkzeuge mit aktivem Recht für `mcp:<clientId>`; Cursor wird nicht unterstützt                                                         |
| `tools/call`                                                          | Rechteprüfung, Argumentprüfung, Tageskontingent, dann Lesen oder Vorschlag                                                                  |

JSON-RPC-Fehler: `-32700` Parse Error (HTTP 400), `-32600` Invalid Request (HTTP 400), `-32601` Methode unbekannt (HTTP 200), `-32602` ungültige Parameter/Argumente (HTTP 200), `-32002` Kontingent erschöpft mit `data.code="quota_exhausted"`, `-32003` Werkzeug nicht freigegeben mit `data.code="permission_required"`. Werkzeug-Ausführungsfehler sind dagegen ein erfolgreiches JSON-RPC-Ergebnis mit `isError:true`.

`paper_order.draft` über MCP liefert:

```json
{
  "status": "approval_required",
  "message": "Freigabe in TAPEBELL D16 erforderlich. Es wurde keine Order ausgeführt.",
  "approval": {
    "id": "…",
    "tool": "paper_order.draft",
    "revision": 1,
    "status": "pending",
    "expiresAt": 1798455300,
    "parametersHash": "…",
    "parameters": {
      "symbol": "AAPL",
      "side": "buy",
      "orderType": "market",
      "quantity": "1",
      "timeInForce": "day"
    }
  }
}
```

Der Client sieht den Vorschlag in D16; ohne Einzelfreigabe und `consume` passiert nichts. Lesende Werkzeuge liefern `{content:[{type:"text",text:...}], structuredContent:{...}, isError:false}`. Das Ergebnis wird auf 65.536 Bytes begrenzt.

## MCP-Client (D17, ausgehend)

- **Host-Allowlist:** `ASSISTANT_MCP_OUTBOUND_HOSTS` ist eine kommagetrennte Liste exakter Hostnamen. Ist sie leer, sind alle ausgehenden Verbindungen gesperrt (`outbound_not_configured`). Die UI zeigt die erlaubten Hosts an.
- **URL-Regeln:** nur `https:`, kein Benutzer/Passwort, keine Query, kein Fragment, kein expliziter Port außer 443, kein IP-Literal, kein `localhost`, keine `.local`-/`.internal`-/`.home.arpa`-Namen. Der Host muss exakt in der Allowlist stehen. Redirects werden nicht verfolgt. Die URL wird vor jedem Verbindungsaufbau erneut gegen die aktuelle Allowlist geprüft; auch bestehende Zeilen mit nicht mehr erlaubtem Ziel werden gesperrt.
- **Serverseitige Secret-Zuordnung:** `ASSISTANT_MCP_OUTBOUND_TARGETS` ist ein JSON-Objekt, das **exakte kanonische Ziel-URLs inklusive Pfad** auf Secret-Namen unter `ASSISTANT_MCP_SECRET_*` abbildet, z. B. `{"https://mcp.example.com/mcp":"ASSISTANT_MCP_SECRET_EXAMPLE"}`. Nur der Wert der so zugeordneten Umgebungsvariable wird gelesen und als `Authorization: Bearer …` an genau diese kanonische URL gesendet. Der Secret-Name oder das Secret kann nicht über die API oder UI gewählt werden; `POST /api/assistant/mcp/servers` akzeptiert nur `{name,url}` und lehnt `secretEnv` ab. Für nicht zugeordnete URLs wird kein Secret gesendet. Fehlt der Wert der zugeordneten Variable, liefert der Server 503 `secret_not_configured`; ein Secret eines anderen Hosts oder Pfads wird nie verwendet.
- **Fail-closed-Mapping:** Ungültiges JSON, mehr als 100 Einträge, ungültige Secret-Namen, URLs außerhalb der Host-Allowlist oder doppeldeutige kanonische URLs mit unterschiedlichen Secret-Namen werden ignoriert (bei Konflikt wird das Ziel entfernt). Host-Vergleich und Standardport werden kanonisiert; Pfad, abschließender Slash und Groß-/Kleinschreibung des Pfads bleiben Teil des exakten Ziels. `/mcp` und `/mcp/` sind verschiedene Ziele.
- **Bestehende Zeilen und Discovery:** `assistant_mcp_servers.secret_env` ist nicht maßgeblich. Bei Listen, `discover` und `call` wird die Zuordnung immer aktuell aus URL und Serverumgebung berechnet; ein alter gespeicherter `secret_env`-Wert wird ignoriert. Bei erfolgreichem `discover` oder `call` wird die Zeile auf den aktuell zugeordneten Wert (oder `null`) synchronisiert. Eine Altzeile mit URL A und Secret für Ziel B kann Bs Secret daher weder bei Discovery noch bei einem Aufruf verwenden.
- **Ablauf je Operation:** `initialize` → `notifications/initialized` → `tools/list` (maximal 5 Seiten, höchstens 35 Werkzeuge, Schema höchstens 8.192 Zeichen) oder `tools/call`. Sitzungs-ID und ausgehandelte Protokollversion werden nur innerhalb der Operation verwendet. Antworten dürfen JSON oder SSE sein und werden auf 524.288 Bytes begrenzt; Timeout 8 s (Initialisierungs-Benachrichtigung 5 s). Serverinitiierte Nachrichten und GET-Streams werden nicht unterstützt.
- **Schreibschutz:** `readOnly` ist nur `true`, wenn `annotations.readOnlyHint === true` und `annotations.destructiveHint !== true`. Nur solche Werkzeuge können freigegeben werden. Alle anderen bleiben gesperrt; `permission` mit `grant:true` liefert 403 `tool_not_read_only`, `call` liefert 403 `tool_not_read_only`. Es gibt keinen Pfad, ein externes Schreibwerkzeug auszuführen. Nicht freigegebene Lesewerkzeuge liefern 403 `permission_required`.
- **Wiederentdeckung:** Bekannte Werkzeuge behalten ihre Freigabe nur, wenn sie weiterhin schreibgeschützt sind; neue oder umklassifizierte Werkzeuge starten gesperrt. Entfernte Werkzeuge werden gelöscht. Fehlgeschlagene Verbindungen speichern eine kurze, sanitisierte Fehlermeldung in `last_error` und schreiben Audit `mcp.server.discover`/`error`.
- **Kontingent:** Jeder `call` (nach Rechte- und Argumentprüfung) reserviert atomar einen MCP-Aufruf des Tages; bei Erfolg oder Upstream-Fehler bleibt er verbraucht. Entdeckung zählt nicht auf das Tageskontingent, nutzt aber die 8-s-/Größenlimits.
- **UI-Aufruf:** In D17 kann ein freigegebenes Lesewerkzeug mit einem JSON-Objekt als Argumenten getestet werden. Die Antwort wird als ungeprüfte externe Nachricht angezeigt und nicht ins Audit geschrieben. Argumente über 8.192 Bytes werden abgelehnt.

## PostgreSQL-Migration

Die Tabellen `assistant_settings`, `assistant_usage`, `assistant_permissions`, `assistant_approvals`, `assistant_audit_events`, `assistant_mcp_clients`, `assistant_mcp_servers` und `assistant_mcp_server_tools` werden von der zentralen PostgreSQL-18-Migration (`db/migrations/0005_assistant.sql`) angelegt; `assistant_ai_provider` für den verschlüsselten KI-Endpunkt kommt aus `db/migrations/0008_assistant_provider.sql`. Alle Tabellen sind über `owner` (festes Einzelprofil `ctx.owner`) getrennt und haben keine Fremdschlüssel auf `profiles`, damit D15–D17 auch vor dem ersten Profil-Upload funktionieren. Die Tabellen `approvals` und `audit_events` aus `0001_foundation.sql` bleiben unverändert und werden von diesem Modul nicht verwendet. Der Lead muss die Migration in der richtigen Reihenfolge anwenden und die Nummerierung mit den anderen Modulen abgleichen.

Die SQLs dieses Moduls verwenden ausschließlich PostgreSQL-18-Syntax: `?`-Platzhalter mit `.prepare().bind()`, atomare `.batch`-Transaktionen, `meta.changes` für betroffene Zeilen, JSON-Inhalte als `TEXT` (Spaltenprüfung `IS JSON`), ganzzahlige Flags (`0`/`1`) und Zeiten als Epoch-Sekunden in `BIGINT`. Aggregatzählungen werden auf `INTEGER` gecastet.

## Erforderliche Variablen und Kontextwerte

| Name                                     | Pflicht                               | Standard / Grenzen                                                                                 | Bedeutung                                                                                                                                                             |
| ---------------------------------------- | ------------------------------------- | -------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ctx.db` (PostgreSQL 18)                 | ja                                    | von der Shell bereitgestellt                                                                       | alle Modultabellen; `.prepare().bind()` mit `?`, `.run/.batch/.first/.all` und `meta.changes`                                                                         |
| `ctx.owner`                              | ja                                    | festes Einzelprofil der Shell                                                                      | Trennung aller Moduldaten; keine App-Anmeldung im Modul                                                                                                               |
| `ctx.readInternal`                       | für interne Lese-Werkzeuge            | ohne Funktion fail-closed                                                                          | same-origin Zugriff auf freigegebene Markt-/Finance-Routen                                                                                                            |
| `ASSISTANT_API_URL`                      | für KI                                | leer; absolute `https:`-URL, Pfad endet auf `/chat/completions`, keine Zugangsdaten, kein Fragment | vollständige Chat-Completions-URL der OpenAI-kompatiblen API; keine Redirects, 30 s Timeout, 262.144 Bytes Antwortlimit                                               |
| `ASSISTANT_API_KEY`                      | für KI (ENV-Fallback)                 | leer; nicht leer, ohne Steuerzeichen, max. 4.096 Zeichen                                           | Bearer-Key für den ENV-Fallback; ein in der UI gespeicherter Key liegt nur AES-256-GCM-verschlüsselt in `assistant_ai_provider`. Keys werden nie in API, UI, Audit oder Logs zurückgegeben |
| `ASSISTANT_AI_MODEL`                     | für KI                                | leer; Muster `[A-Za-z0-9@._:/-]{1,120}`                                                            | Modell-ID; kein Standardmodell, kein automatischer Anbieter- oder Modellwechsel                                                                                       |
| `ASSISTANT_DAILY_REQUESTS`               | nein                                  | `0`; 0–10.000                                                                                      | KI-Anfragen pro Tag und Profil (UTC); 0 sperrt KI-Anfragen; lokales Budget                                                                                            |
| `ASSISTANT_MAX_TOKENS`                   | nein                                  | `700`; 64–2.048                                                                                    | Ausgabelimit je KI-Anfrage (`max_tokens`)                                                                                                                             |
| `ASSISTANT_DAILY_MCP_CALLS`              | nein                                  | `0`; 0–100.000                                                                                     | MCP-Werkzeugaufrufe pro Tag und Profil (UTC), eingehend und ausgehend                                                                                                 |
| `ASSISTANT_APPROVAL_TTL_SECONDS`         | nein                                  | `900`; 60–86.400                                                                                   | Gültigkeitsdauer neuer oder geänderter Freigaben                                                                                                                      |
| `ASSISTANT_MCP_OUTBOUND_HOSTS`           | für MCP-Client                        | leer; höchstens 50 Hosts                                                                           | exakte Host-Allowlist für ausgehende MCP-Server                                                                                                                       |
| `ASSISTANT_MCP_OUTBOUND_TARGETS`         | für authentifizierte ausgehende Ziele | leer; JSON-Objekt, höchstens 100 Einträge                                                          | serverseitige Zuordnung exakte kanonische URL inklusive Pfad → `ASSISTANT_MCP_SECRET_*`; nicht allowlistete, doppeldeutige oder fehlerhafte Einträge werden ignoriert |
| `ASSISTANT_MCP_SECRET_*` (Server-Secret) | je zugeordnetem Ziel optional         | nur über `ASSISTANT_MCP_OUTBOUND_TARGETS` referenziert, nie in PostgreSQL oder an den Client       | Bearer-Secret für genau die zugeordnete Ziel-URL; `secret_env` in PostgreSQL ist nur ein abgeleiteter, nicht maßgeblicher Wert                                        |

Ungültige Zahlenwerte fallen auf den Standard zurück; `0` bei Kontingenten ist ein gültiger Kill-Schalter. KI ist nur verfügbar, wenn URL, API-Key und Modell gültig konfiguriert sind. Es gibt keine automatische Kostenfreigabe und keinen Modellwechsel bei erschöpftem Kontingent.

**Shell-Integration (Lead):**

- `Context.env` muss die `ASSISTANT_*`-Variablen enthalten. Die Shell muss kein KI-Binding bereitstellen; die KI-Anbindung erfolgt ausschließlich über `ASSISTANT_API_URL`, `ASSISTANT_API_KEY` und `ASSISTANT_AI_MODEL`. `Context.readInternal` muss für interne Lese-Werkzeuge bereitstehen (die Shell implementiert die Ziel-Whitelist). Ohne `readInternal` schlagen Lese-Werkzeuge geschlossen fehl; es gibt keinen Netzwerk-Fallback.
- `ctx.owner` ist das feste Einzelprofil; das Modul führt keine App-Anmeldung durch. Router: `/api/assistant` und alle Unterpfade inklusive `/api/assistant/mcp` an `handle(ctx)` aus `apps/api/src/assistant/index.ts`. Die Origin-Prüfung und das globale Rate-Limit bleiben vorgeschaltet; für `/api/assistant/mcp` darf die Shell keinen JSON-Body vorab verbrauchen. Externe MCP-Clients benötigen weiterhin ein gültiges Client-Bearer-Token.
- Web: D15, D16 und D17 rendern `Assistant` mit `FeatureProps`. Die bisherige Platzhalteransicht in der Shell entfällt für diese drei IDs.
- Node.js-Backend: `ASSISTANT_API_URL`, `ASSISTANT_API_KEY`, `ASSISTANT_AI_MODEL`, `ASSISTANT_*`-Grenzen sowie `ASSISTANT_MCP_*`/`ASSISTANT_MCP_SECRET_*` werden als Server-Umgebungsvariablen gesetzt; keine Secrets ins Repository schreiben. Für den verschlüsselten KI-Endpunkt wird derselbe Server-Masterkey wie für die Marktzugangsdaten verwendet (`MARKET_MASTER_KEY` oder Volume-Datei). Die Modul-Doku nennt nur Namen und Zwecke. Eine gesonderte Plattform-Bindung für die KI oder dieses Modul ist nicht erforderlich.

## Offene Lücken und Risiken

- **I09 / funktionale Abnahme:** Es wurden nur statische Prüfungen durchgeführt; keine Browser-, API-, MCP-, PostgreSQL-, KI- oder Netzwerktests. Modellqualität, Tool-Use, Latenz, Kontingentverbrauch und Verhalten bei Provider-Ausfall sind offen.
- **OpenAI-kompatible API:** Modellverfügbarkeit, Preise, Vertragsbedingungen sowie Datenaufbewahrung und Rechte des Anbieters sind vor Produktivstart zu klären. Das Modul speichert Prompts und Kontext nicht und sendet nur die ausdrücklich angefragten Inhalte, kann die Aufbewahrung beim Anbieter aber nicht zusagen. Das lokale Budget begrenzt Anfragen und Ausgabetokens, nicht die Abrechnung des Anbieters. Strukturierte Ausgaben sind Best-Effort; ein ungültiger Pine- oder Orderentwurf wird verworfen und gemeldet.
- **D11-Abnahme:** Einmalige Übergabe und anschließende Simulation sind getrennte Audit-Ereignisse. In Phase 9 auch parallele Bestätigungen und den Ablauf während der Prüfung abdecken.
- **Interne Lese-Werkzeuge:** Sie rufen ausschließlich `ctx.readInternal(target, signal)` für `/api/market/quote`, `/api/market/bars` und `/api/finance/summary` auf. Fehlt `readInternal`, verweigert die Shell das Ziel oder antworten die Module nicht mit gültigem JSON, liefern die Werkzeuge einen klaren Fehler; es gibt keinen Same-Origin-`fetch`-Fallback und keine Weitergabe von Auth-Headern durch das Modul. Die tatsächliche Bereitstellung und Ziel-Whitelist von `readInternal` liegt in der Shell und ist in Phase 9 zu prüfen.
- **MCP-Konformität:** Die Umsetzung ist absichtlich zustandslos und antwortet nur per JSON; Streamable-HTTP-Pflichten wie POST, Accept/Content-Type, Protokollversion, 202 für Benachrichtigungen und 405 für GET sind umgesetzt, aber nicht gegen reale Clients getestet. Serverinitiierte SSE-Streams, `Mcp-Session-Id`, Resumability, Ressourcen/Prompts und OAuth-Discovery fehlen. Es werden keine CORS-Header gesetzt; Browser-MCP-Clients sind damit auf die eigene Herkunft beschränkt. Externe MCP-Clients authentifizieren sich mit dem TAPEBELL-Bearer-Token; eine App-Anmeldung ist nicht erforderlich. Netzwerkzugriff und globales Rate-Limit liegen in der Shell und sind in Phase 9 zu prüfen.
- **Ausgehender MCP-Client:** Kein OAuth, kein dynamischer Client-Registrierung, keine Sitzungswiederaufnahme, kein GET-Stream, keine Ressourcen/Prompts; nur explizit allowlistete HTTPS-Hosts, Secrets ausschließlich über die serverseitige exakte URL-Zuordnung `ASSISTANT_MCP_OUTBOUND_TARGETS` (inklusive Pfad). Bestehende Zeilen werden bei jeder Nutzung neu bewertet; gespeicherte `secret_env`-Werte sind nicht maßgeblich. DNS-Rebinding auf interne Ziele wird nicht separat aufgelöst, sondern durch Allowlist und Netzgrenzen der Serverumgebung begrenzt; in Phase 9 prüfen. Beschreibungen und Schemas externer Server sind ungeprüfte Fremddaten und werden weder an die KI noch als Anweisung ausgeführt.
- **Kontingente/Rate-Limits:** Tageskontingente sind atomar in PostgreSQL, aber es gibt kein zusätzliches Modul-Rate-Limit pro Minute; das Shell-Limit begrenzt die Gesamtrate. Audit-Aufbewahrung und Bereinigung (Größe, Löschkonzept) sind nicht festgelegt.
- **Tokenverwaltung:** Kein Rotationsendpunkt und keine Wiederherstellung; Rotation erfolgt über Widerruf und neuen Client. Maximal 20 aktive Clients, 10 ausgehende Server. Wenn MCP global deaktiviert ist, kann die UI bestehende Clients nicht widerrufen (API `revoke` und `remove` funktionieren weiterhin); Rechte bleiben bis zum nächsten Aktivieren gesperrt.
- **Audit-Akteur:** Interne Aktorkennungen sind `ai`, `mcp:<clientId>` oder das feste Profil `ctx.owner`; die UI fasst sie als „KI-Copilot“, „MCP-Client“ oder „Eigentümer“ zusammen. Client-Namen und Symbol-/Orderdaten können im Audit stehen; sie sind privat und dürfen nicht in öffentliche Berichte gelangen.
- **Profil-Fremdschlüssel:** Die Legacy-Tabellen aus 0001 bleiben ungenutzt. Falls der Lead stattdessen eine gemeinsame Nutzung mit anderen Modulen beschließt, ist eine eigene Folgemigration nötig.

## Fälle für Phase 9

Alle Fälle sind offen und auf dem privaten Staging-System mit synthetischen Daten und ohne echte Orders auszuführen.

| Bereich                       | Fall                                                                                                                                                                                                                                                                                                                                               | Erwartung                                                                                                                                                                                                                                                                                                                                                                            |
| ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| D15 Opt-in                    | D15 ohne vorherige Aktivierung öffnen; `POST /chat` versuchen                                                                                                                                                                                                                                                                                      | Keine Anfrage an die KI-API; 403 `ai_disabled`; Chart/übrige Ansichten bleiben bedienbar. Aktivierung erst nach Bestätigung; Widerruf wirkt sofort und löscht keine Chartfunktion.                                                                                                                                                                                                   |
| D15 Kontext                   | Checkbox aus, Anfrage senden; danach anhängen, Vorschau prüfen, Anfrage senden                                                                                                                                                                                                                                                                     | Ohne Häkchen kein `context` im Body. Mit Häkchen exakt Symbol, Intervall und letzte 60 OHLCV-Kerzen; keine Depot-/Watchlist-/Skriptdaten; Netzwerkprotokoll im Staging prüfen.                                                                                                                                                                                                       |
| D15 Ausfall/Kontingent        | KI-Konfiguration entfernen (URL/Key/Modell), Provider-Timeout, Redirect, zu große Antwort oder Fehler simulieren, Limit 0 und Limit 1 mit zwei Anfragen                                                                                                                                                                                            | Klarer Status, definierter Fehler, keine erfundene Antwort, kein Redirect-Folgen, kein Retry-Sturm, kein automatischer Anbieter- oder Modellwechsel; Provider-Fehler erstatten Kontingent, Erfolg verbraucht genau 1.                                                                                                                                                                |
| D15 Pine/Ordervorschlag       | Pine-Auftrag senden; danach `allowProposal:true` ohne und mit AI-Recht                                                                                                                                                                                                                                                                             | Pine-Text wird als ungeprüfter Entwurf angezeigt, nicht ausgeführt, nicht gespeichert. Ohne Recht 403 + Audit-Denial; mit Recht entsteht höchstens ein offener Vorschlag, nie eine Order.                                                                                                                                                                                            |
| D16 Entscheidung              | Vorschlag ablehnen, ändern, einzeln bestätigen; zwischendurch Liste neu laden                                                                                                                                                                                                                                                                      | Ablehnen/Ändern/Approve jeweils mit Audit; Genehmigung nur für aktuelle Revision/Hash; Ablauf nach TTL wird als `expired` angezeigt und abgelehnt.                                                                                                                                                                                                                                   |
| D16 Alte Freigabe             | Vorschlag freigeben, dann ändern; alten `consume`-Body (alte Revision/Hash) und danach neuen Body senden                                                                                                                                                                                                                                           | Alter Stand liefert 409; `approval.invalidated` und `approval.edited` im Audit; neue Revision muss erneut bestätigt werden.                                                                                                                                                                                                                                                          |
| D16 Einmaligkeit/Parallelität | Zwei parallele `decision`- oder `consume`-Anfragen mit gleicher Revision                                                                                                                                                                                                                                                                           | Genau eine gewinnt; die andere 409; genau ein `approval.approved`/`paper_order.handoff`-Audit; zweiter `consume` erzeugt keinen zweiten Payload.                                                                                                                                                                                                                                     |
| D16 D11-Übergabe              | Freigeben, „Einmalig an D11 übergeben“, `sessionStorage` blockieren und erneut versuchen                                                                                                                                                                                                                                                           | Bei blockiertem Speicher wird nicht verbraucht. Bei Erfolg genau ein Payload unter `tapebell.assistant.paperOrderDraft.v1`, Navigation nach D11, kein zweiter Payload; D11 führt ohne eigene Bestätigung nichts aus.                                                                                                                                                                 |
| D16 Rechte/Audit              | AI-Recht erteilen/entziehen; Audit lesen; manipulierte Audit-Anfrage                                                                                                                                                                                                                                                                               | Entzug wirkt sofort; Audit append-only, keine Secrets/Prompts/Tokens/API-Keys; unbekannte Felder/IDs werden abgelehnt.                                                                                                                                                                                                                                                               |
| D17 Server-Auth               | `/api/assistant/mcp` ohne/mit falschem/widerrufenem Token; MCP global aus; falscher Origin; falscher Content-Type/Accept; zu großer Body; GET                                                                                                                                                                                                      | 401 mit `WWW-Authenticate`; 403 `mcp_disabled`/Origin; 415/406/413; GET nach Auth 405 mit `Allow: POST`; keine Tokenwerte in Antworten/Logs; ohne App-Login erreichbar, aber nie ohne gültiges Client-Token.                                                                                                                                                                         |
| D17 Protokoll                 | `initialize` mit beiden Versionen und unbekannter Version; `notifications/initialized`; `ping`; `tools/list` vor/nach Rechteentzug; Batch-Array                                                                                                                                                                                                    | Ausgehandelte Version, 202 ohne Body für Benachrichtigungen, `tools/list` zeigt nur freigegebene Werkzeuge, Rechteentzug entfernt sie sofort; Batch wird abgelehnt.                                                                                                                                                                                                                  |
| D17 Tools/Call                | Gesperrtes Werkzeug, freigegebenes Lesewerkzeug mit gültigen/ungültigen Argumenten, Kontingent 0/1, `paper_order.draft`                                                                                                                                                                                                                            | Gesperrt `-32003`, ungültige Argumente `-32602` ohne Kontingentverbrauch, Kontingent `-32002`, Lesefehler als `isError:true`, Entwurf als `approval_required` ohne Ausführung; genau ein offener Vorschlag pro Aufruf.                                                                                                                                                               |
| D17 Client-Token              | Client anlegen, Token kopieren, Modal schließen, DB prüfen, Client widerrufen                                                                                                                                                                                                                                                                      | Token genau einmal sichtbar, in PostgreSQL nur Hash/Präfix; nach Widerruf 401 für das Token und alle Rechte entzogen; Audit ohne Token.                                                                                                                                                                                                                                              |
| D17 Ausgehend                 | Allowlist leer, falscher Host, HTTP-URL, Port/Query/IP/localhost, Secret fehlt, Upstream 401/Timeout                                                                                                                                                                                                                                               | Klare Fehler ohne Secret-Leak; keine Verbindung zu nicht allowlisteten Zielen; `last_error` sanitisiert; keine Schreibausführung.                                                                                                                                                                                                                                                    |
| D17 Secret-Zuordnung          | `ASSISTANT_MCP_OUTBOUND_TARGETS` mit zwei Zielen auf demselben Host aber unterschiedlichen Pfaden; URL mit anderem Pfad, anderem Host, `/mcp` vs `/mcp/`, Groß-/Kleinschreibung des Pfads; `secretEnv` im Anlege-Body; doppelte/fehlerhafte/überzählige Mapping-Einträge; Altzeile mit URL A und gespeichertem Secret B; Discovery und Call prüfen | Jede URL erhält ausschließlich ihr exakt zugeordnetes Secret oder keines; Pfadabweichung nutzt nie das Secret eines anderen Pfads; `secretEnv` im Body wird abgelehnt; Konflikte/ungültige Zuordnungen werden fail-closed ignoriert; Altzeilen verwenden nie das gespeicherte fremde Secret, und erfolgreiche Discovery/Call synchronisieren `secret_env` auf den abgeleiteten Wert. |
| Interne Lese-Werkzeuge        | `ctx.readInternal` fehlt, lehnt Ziel ab, liefert 403/404, Nicht-JSON, zu große Antwort oder Timeout; Modulpfad außerhalb der Whitelist                                                                                                                                                                                                             | Lesewerkzeug liefert `isError:true`/Fehlerobjekt; kein `fetch`-Fallback, keine Weitergabe von Auth-Headern, keine erfundenen Daten; Kontingentverhalten wie dokumentiert.                                                                                                                                                                                                            |
| D17 Ausgehend Rechte          | Server verbinden, Lesewerkzeug entdecken, ohne/mit Freigabe aufrufen, Schreibwerkzeug freigeben versuchen, Verbindung trennen                                                                                                                                                                                                                      | Neue Werkzeuge gesperrt; Freigabe nur für `readOnlyHint:true` ohne `destructiveHint`; Schreibwerkzeug 403; Aufruf zählt Kontingent; Entzug wirkt sofort; Entfernen löscht Werkzeuge, Audit bleibt.                                                                                                                                                                                   |
| Sicherheit                    | Migration anwenden; Antworten und Logs nach Secrets, Tokens, Prompts, API-Keys durchsuchen; interne Werkzeugaufrufe auf Auth-Header/Netzwerk prüfen; alle Routen auf Order-/Broker-Aufrufe prüfen                                                                                                                                                  | Keine Secrets in PostgreSQL/Client/Audit; kein Live- oder Brokerpfad; nur Paper-Entwurf und D11-Übergabe vorhanden; interne Aufrufe laufen ausschließlich über `ctx.readInternal`.                                                                                                                                                                                                   |
