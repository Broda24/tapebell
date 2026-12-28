-- Modul assistant (Phase 5, D15-D17).
-- Festes Einzelprofil. Zeiten sind UTC in Unix-Sekunden.
-- Keine Secrets, Prompts, Chartkontexte oder MCP-Tokens werden im Klartext gespeichert.
-- Die Tabellen aus 0001 (approvals, audit_events) bleiben unangetastet; dieses Modul
-- verwendet eigene, präfixierte Tabellen ohne FK auf profiles, damit D15-D17 auch
-- vor dem ersten Profil-Upload funktionieren.

CREATE TABLE assistant_settings (
  owner TEXT PRIMARY KEY NOT NULL,
  ai_enabled BIGINT NOT NULL DEFAULT 0 CHECK(ai_enabled IN (0, 1)),
  mcp_enabled BIGINT NOT NULL DEFAULT 0 CHECK(mcp_enabled IN (0, 1)),
  updated_at BIGINT NOT NULL DEFAULT (floor(extract(epoch from now()))::bigint)
);

-- Tageskontingent je Eigentümer und Art. day ist YYYY-MM-DD in UTC.
CREATE TABLE assistant_usage (
  owner TEXT NOT NULL,
  day TEXT NOT NULL CHECK(length(day) = 10),
  kind TEXT NOT NULL CHECK(kind IN ('ai', 'mcp')),
  used BIGINT NOT NULL DEFAULT 0 CHECK(used >= 0),
  updated_at BIGINT NOT NULL DEFAULT (floor(extract(epoch from now()))::bigint),
  PRIMARY KEY (owner, day, kind)
);

-- Aktive Rechte je Agent (principal = 'ai' oder 'mcp:<clientId>') und Werkzeug.
-- Widerruf setzt revoked_at; die Zeile bleibt für die Nachvollziehbarkeit erhalten.
CREATE TABLE assistant_permissions (
  owner TEXT NOT NULL,
  principal TEXT NOT NULL,
  tool TEXT NOT NULL,
  granted_at BIGINT NOT NULL,
  revoked_at BIGINT,
  PRIMARY KEY (owner, principal, tool),
  CHECK (principal = 'ai' OR principal LIKE 'mcp:%')
);

-- Einzelfreigaben. Die Zustimmung ist an Werkzeug, kanonische Parameter,
-- parameters_hash und revision gebunden. transition_id verhindert doppelte
-- Audit-Einträge bei konkurrierenden Statuswechseln.
CREATE TABLE assistant_approvals (
  owner TEXT NOT NULL,
  id TEXT NOT NULL,
  tool TEXT NOT NULL,
  parameters TEXT NOT NULL CHECK(parameters IS JSON),
  parameters_hash TEXT NOT NULL,
  revision BIGINT NOT NULL CHECK(revision > 0),
  status TEXT NOT NULL CHECK(status IN ('pending', 'approved', 'rejected', 'consumed', 'expired', 'superseded')),
  source_principal TEXT NOT NULL,
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL,
  expires_at BIGINT NOT NULL,
  decided_at BIGINT,
  used_at BIGINT,
  decision_reason TEXT,
  transition_id TEXT,
  PRIMARY KEY (owner, id)
);
CREATE INDEX assistant_approvals_owner_created
  ON assistant_approvals(owner, created_at DESC);
CREATE INDEX assistant_approvals_owner_status
  ON assistant_approvals(owner, status, expires_at);

-- Append-only Auditprotokoll. detail enthält nur sanitisierte, flache Angaben.
CREATE TABLE assistant_audit_events (
  owner TEXT NOT NULL,
  id TEXT NOT NULL,
  action TEXT NOT NULL,
  decision TEXT NOT NULL,
  actor TEXT NOT NULL,
  tool TEXT,
  approval_id TEXT,
  detail TEXT NOT NULL DEFAULT '{}' CHECK(detail IS JSON),
  created_at BIGINT NOT NULL,
  PRIMARY KEY (owner, id)
);
CREATE INDEX assistant_audit_owner_created
  ON assistant_audit_events(owner, created_at DESC);

-- Eingehende MCP-Clients: Token nur als SHA-256-Hash, Präfix zur Anzeige.
CREATE TABLE assistant_mcp_clients (
  owner TEXT NOT NULL,
  id TEXT NOT NULL,
  name TEXT NOT NULL,
  token_prefix TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  created_at BIGINT NOT NULL,
  last_used_at BIGINT,
  revoked_at BIGINT,
  PRIMARY KEY (owner, id)
);
CREATE INDEX assistant_mcp_clients_owner_created
  ON assistant_mcp_clients(owner, created_at DESC);

-- Ausgehende MCP-Server. Secret-Umgebungsvariablen werden nur als Name gespeichert;
-- der Wert bleibt in der Server-Umgebung (ASSISTANT_MCP_SECRET_*).
CREATE TABLE assistant_mcp_servers (
  owner TEXT NOT NULL,
  id TEXT NOT NULL,
  name TEXT NOT NULL,
  url TEXT NOT NULL,
  secret_env TEXT,
  enabled BIGINT NOT NULL DEFAULT 1 CHECK(enabled IN (0, 1)),
  protocol_version TEXT,
  server_name TEXT,
  last_error TEXT,
  last_connected_at BIGINT,
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL,
  PRIMARY KEY (owner, id)
);

-- Entdeckte Werkzeuge externer Server. Standardmäßig nicht freigegeben (granted = 0).
-- Nur Werkzeuge mit readOnlyHint = true und ohne destructiveHint dürfen freigegeben werden.
CREATE TABLE assistant_mcp_server_tools (
  owner TEXT NOT NULL,
  server_id TEXT NOT NULL,
  name TEXT NOT NULL,
  title TEXT,
  description TEXT NOT NULL DEFAULT '',
  input_schema TEXT NOT NULL CHECK(input_schema IS JSON),
  read_only BIGINT NOT NULL DEFAULT 0 CHECK(read_only IN (0, 1)),
  granted BIGINT NOT NULL DEFAULT 0 CHECK(granted IN (0, 1)),
  discovered_at BIGINT NOT NULL,
  PRIMARY KEY (owner, server_id, name),
  FOREIGN KEY (owner, server_id) REFERENCES assistant_mcp_servers(owner, id) ON DELETE CASCADE
);
