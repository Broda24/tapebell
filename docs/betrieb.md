# Betrieb · Docker Compose

## Einrichtung

Nur der App-Port wird veröffentlicht. `TAPEBELL_BIND_IP` ist eine lokale IPv4-Adresse des Docker-Hosts. Für direkten NetBird-Zugriff dort die NetBird-Adresse einsetzen. `APP_ORIGIN` muss der tatsächlich eingegebenen Adresse entsprechen, etwa `http://100.90.10.20:8080` bei der **Beispieladresse** `100.90.10.20`. Kein Pfad und kein abschließender Slash. Die Adresse muss beim Containerstart vorhanden sein. Auf dem Host die Erreichbarkeit auf die autorisierten Geräte begrenzen. DNS, Firewall und Netzrichtlinien verwaltet der Betreiber.

Bei vorgeschaltetem HTTPS-Proxy muss dieser den ursprünglichen Host einschließlich eines abweichenden Ports erhalten. Für Benachrichtigungen und andere Browserfunktionen, die einen sicheren Kontext benötigen, HTTPS verwenden. Der App-Container selbst spricht HTTP. Ohne private Schnittstelle bleibt das Standardbinding auf Loopback. `0.0.0.0` und öffentliche Proxys sind ungeeignet.

Der Stack benötigt zwei Geheimnisse. Passwörter und Tokens ausschließlich in der privaten Stack-Konfiguration speichern. Das Datenbankpasswort wird beim ersten Start für die Rolle `tapebell` verwendet. Bei bestehendem Volume ändert eine neue Umgebungsvariable das Kennwort in PostgreSQL nicht. Kennwortwechsel mit dem Datenbankadministrator abstimmen. Das Superuser-Passwort wird beim erstmaligen Initialisieren zufällig erzeugt. Lokale Administration erfolgt über den Unix-Socket im DB-Container. Keine bestehende Datenbank einbinden.

`pgdata` wird für PostgreSQL 18 unter `/var/lib/postgresql` eingehängt. Der Projektname bestimmt den Volume-Namen. Beim Update Projektname und Volume beibehalten, niemals „Volumes löschen“ wählen. Datensicherung und Wiederherstellung sind Aufgaben der Hostumgebung. Es gibt keinen Sicherungsdienst im Stack. Lokale Entwürfe und IndexedDB liegen auf dem jeweiligen Browsergerät.

## Marktdaten einrichten

Über **Einstellungen → Datenquellen** oder den Link in der Fußzeile öffnet sich D20. Für yfinance ist kein API-Key erforderlich. Über die Symbolsuche ein Instrument auswählen. Für den Dashboard-Chart das Instrument zusätzlich zur Watchlist hinzufügen.

Bei Zugriff über eine HTTP-Adresse im LAN in Arcane die privaten Stack-Variablen `ALPACA_API_KEY` (Key ID), `ALPACA_API_SECRET` und `ALPACA_FEED` (`iex` oder `sip`) setzen und den App-Container neu erstellen. Anschließend den Status in D20 prüfen. Keine Schlüssel in die Compose-Datei schreiben.

Über HTTPS, localhost oder eine private LAN-/NetBird-Adresse kann D20 die Zugangsdaten direkt speichern. Bei HTTP im privaten Netz werden Key und Secret ohne TLS übertragen; die App zeigt diese Warnung an. Nur in einem vertrauenswürdigen privaten Netz verwenden. Öffentliche HTTP-Adressen bleiben gesperrt. Die App speichert die Werte AES-256-GCM-verschlüsselt in PostgreSQL. Die aktuelle Compose-Datei ergänzt dafür das Volume `market_secrets`. Beim Upgrade die Compose-Datei übernehmen und das Volume zusammen mit der Datenbank erhalten. Alternativ `MARKET_MASTER_KEY` einmalig mit 64 zufälligen Hexzeichen setzen und dauerhaft sicher verwahren. Ohne den ursprünglichen Schlüssel sind gespeicherte Zugangsdaten unlesbar. D20-Einträge haben Vorrang vor den Stack-Variablen. Löschen eines Eintrags aktiviert wieder den Stack-Fallback. Andere Provider und Research-Quellen werden in der privaten Stack-Konfiguration als ENV gesetzt; D20 zeigt die Variablennamen, den Status und die zuständigen Dokumentationspfade.

## Aktualisierung

GitHub Actions baut bei Push auf `main` beide Images für `linux/amd64`. Nur ein passender Release-Tag `vX.Y.Z` am Stand von `main` veröffentlicht beide Images in GHCR, zuerst mit Versionsnummer, danach als `latest`. Der Workflow startet keine Anwendungsdienste und hat keinen Zugang zum Zielhost. Die Sichtbarkeit der Pakete wird in GitHub Packages separat verwaltet.

Seit 0.9.4 gehören das Volume `market_secrets` und die optionalen Variablen `MARKET_MASTER_KEY`/`MARKET_MASTER_KEY_FILE` zur Compose-Datei. Beim Update die aktuelle [compose.yaml](../compose.yaml) übernehmen und das Volume zusammen mit der Datenbank beibehalten. Ohne dieses Volume (und ohne gesetztes `MARKET_MASTER_KEY`) kann D20 neue Alpaca-Schlüssel nicht speichern; die ENV-Variablen `ALPACA_API_KEY`/`ALPACA_API_SECRET` funktionieren weiterhin als Fallback. Ein zusätzlicher Volume-Name verändert die bestehende Datenbank nicht.

In Arcane das vollständige Projekt aktualisieren: beide Images beziehen, Stack mit den vorhandenen Variablen neu erstellen. Bei `latest` vor dem Update den erfolgreichen Abschluss des Workflows prüfen. Für reproduzierbare Updates `TAPEBELL_VERSION` auf die gewünschte Versionsnummer setzen. Änderungen an der Compose-Datei separat übernehmen. PostgreSQL bleibt auf Hauptversion 18. Wechsel der Hauptversion erfordern eine geplante Datenmigration.

Der App-Start wartet auf PostgreSQL und wendet fehlende [Migrationen](postgres.md) an. Bei Prüfsummenfehlern Start anhalten und unveränderte Migrationsdateien verwenden. Ein älteres Image stellt kein älteres Datenbankschema wieder her. Nur bei kompatibler Datenbank beide Images gemeinsam zurücksetzen. Andernfalls vor dem Start den zugehörigen Datenstand durch den Betreiber wiederherstellen lassen.

## Diagnose

- `403`: Browseradresse, Host-Port, `APP_ORIGIN` und gegebenenfalls Proxy-Host prüfen. Der Server akzeptiert für Browser-Schreibzugriffe nur den konfigurierten Origin.
- `db` bleibt ungesund: Passwort und Volume-Zuordnung prüfen. Ein existierendes Volume wird nicht erneut initialisiert.
- `app` bleibt ungesund: Migrationen und Alarmprozess prüfen. Der lokale Healthcheck kontrolliert PostgreSQL und den Alarmdienst. Verlässt der Alarmdienst den Prozess, startet Docker den App-Container neu. Ein negativer Healthcheck allein löst keinen Docker-Neustart aus.
- `market` bleibt ungesund: Token, temporären Cache und Python-Start prüfen. Keine echten Zugangsdaten in Diagnoseausgaben veröffentlichen.
- Fehlende Kurse: D20 und D21 prüfen. Der Healthcheck bestätigt keine Feedberechtigungen. Die Vorlage markiert IEX als verzögert. Erst nach Bestätigung der tatsächlichen Rechte `ALPACA_IEX_DELAYED=false` bzw. `ALPACA_SIP_REALTIME=true` setzen.

## Optionale Konfiguration

Die Variablen in [compose.yaml](../compose.yaml) werden an die jeweils zuständigen Prozesse übergeben. Zusätzliche Spezialparameter aus der Moduldokumentation bei Bedarf explizit in `environment` aufnehmen.

- [Marktdaten](market.md) und [Insights](insights.md): Alpaca-Schlüssel nur für Marktdaten, Ergänzung durch yfinance. Der Dienst erhält keine Alpaca-Schlüssel. Externe Feeds separat konfigurieren.
- [Finanzen](finance.md): Preisschutz standardmäßig 0 Basispunkte, Prüffrist 60 Sekunden. Keine Live-Orders.
- [Pine](pine.md): Alarme über einen lokalen Prozess mit neuem internem Token je App-Start. Nur eigene geprüfte Skripte. Webhooks benötigen eine Hostliste und einen eigenen Signaturschlüssel.
- [KI/MCP](assistant.md): vollständige HTTPS-Adresse bis `/chat/completions`, API-Key, Modell und Tagesbudget. Aktivierung in der Anwendung erforderlich. MCP verwendet separate Tokens und Werkzeugrechte. Geheimnisse jeweils einer exakten Ziel-URL zuordnen.
