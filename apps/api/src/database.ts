import { createHash } from "node:crypto";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { Pool, types } from "pg";
import type {
  CustomTypesConfig,
  PoolClient,
  PoolConfig,
  QueryResult,
  QueryResultRow,
} from "pg";

export interface ResultMeta {
  changes: number;
}

export interface Result<T = Record<string, unknown>> {
  results: T[];
  success: boolean;
  meta: ResultMeta;
}

interface CompiledStatement {
  text: string;
  values: unknown[];
}

interface MigrationFile {
  version: string;
  checksum: string;
  sql: string;
}

const INT8_OID = 20;
const JSON_OID = 114;
const JSONB_OID = 3802;
const MIGRATION_FILENAME = /^\d{4}_.+\.sql$/;
const MIGRATION_LOCK_SQL =
  "SELECT pg_advisory_lock(hashtext('tapebell:schema_migrations'), hashtext(current_database()))";
const MIGRATION_UNLOCK_SQL =
  "SELECT pg_advisory_unlock(hashtext('tapebell:schema_migrations'), hashtext(current_database())) AS unlocked";

function asError(value: unknown): Error {
  return value instanceof Error ? value : new Error(String(value));
}

function parseSafeInt8(value: string): number {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed)) {
    throw new RangeError(
      `PostgreSQL-int8-Wert außerhalb des sicheren number-Bereichs: ${value}`,
    );
  }
  return parsed;
}

function parseJsonAsText(value: string): string {
  return value;
}

const poolTypes: CustomTypesConfig = {
  getTypeParser: ((oid: number, format?: "text" | "binary") => {
    if (format !== "binary") {
      if (oid === INT8_OID) return parseSafeInt8;
      if (oid === JSON_OID || oid === JSONB_OID) return parseJsonAsText;
    }
    return types.getTypeParser(oid as never, format as never);
  }) as CustomTypesConfig["getTypeParser"],
};

function normalizeValue(value: unknown): unknown {
  if (value === undefined) return null;
  if (typeof value === "boolean") return value ? 1 : 0;
  return value;
}

function isIdentifierChar(value: string | undefined): boolean {
  return value !== undefined && /[A-Za-z0-9_$]/.test(value);
}

/**
 * Ersetzt `?`-Platzhalter außerhalb von SQL-Strings, Bezeichnern und Kommentaren
 * durch `$1`, `$2`, ... .
 */
export function replacePlaceholders(sql: string): {
  text: string;
  count: number;
} {
  let text = "";
  let count = 0;
  let index = 0;
  while (index < sql.length) {
    const char = sql[index];

    if (char === "'") {
      const escapeString =
        index > 0 &&
        (sql[index - 1] === "E" || sql[index - 1] === "e") &&
        (index < 2 || !isIdentifierChar(sql[index - 2]));
      const start = index;
      index += 1;
      while (index < sql.length) {
        const current = sql[index];
        if (escapeString && current === "\\") {
          index += 2;
          continue;
        }
        if (current === "'") {
          if (sql[index + 1] === "'") {
            index += 2;
            continue;
          }
          index += 1;
          break;
        }
        index += 1;
      }
      text += sql.slice(start, index);
      continue;
    }

    if (char === '"') {
      const start = index;
      index += 1;
      while (index < sql.length) {
        if (sql[index] === '"') {
          if (sql[index + 1] === '"') {
            index += 2;
            continue;
          }
          index += 1;
          break;
        }
        index += 1;
      }
      text += sql.slice(start, index);
      continue;
    }

    if (char === "-" && sql[index + 1] === "-") {
      const start = index;
      index += 2;
      while (index < sql.length && sql[index] !== "\n") index += 1;
      text += sql.slice(start, index);
      continue;
    }

    if (char === "/" && sql[index + 1] === "*") {
      const start = index;
      index += 2;
      let depth = 1;
      while (index < sql.length && depth > 0) {
        if (sql[index] === "/" && sql[index + 1] === "*") {
          depth += 1;
          index += 2;
        } else if (sql[index] === "*" && sql[index + 1] === "/") {
          depth -= 1;
          index += 2;
        } else {
          index += 1;
        }
      }
      text += sql.slice(start, index);
      continue;
    }

    if (char === "$") {
      const match = /^\$([A-Za-z_][A-Za-z0-9_]*)?\$/.exec(sql.slice(index));
      if (match) {
        const tag = match[0];
        const close = sql.indexOf(tag, index + tag.length);
        const end = close === -1 ? sql.length : close + tag.length;
        text += sql.slice(index, end);
        index = end;
        continue;
      }
    }

    if (char === "?") {
      count += 1;
      text += `$${count}`;
      index += 1;
      continue;
    }

    text += char;
    index += 1;
  }
  return { text, count };
}

function compileStatement(
  sql: string,
  bound: readonly unknown[],
): CompiledStatement {
  const replaced = replacePlaceholders(sql);
  if (replaced.count !== bound.length) {
    throw new Error(
      `Parameteranzahl passt nicht: SQL enthält ${replaced.count} Platzhalter (?), gebunden sind ${bound.length}.`,
    );
  }
  return {
    text: replaced.text,
    values: bound.map((value) => normalizeValue(value)),
  };
}

function affectedRows(result: QueryResult): number {
  switch (result.command) {
    case "INSERT":
    case "UPDATE":
    case "DELETE":
    case "MERGE":
      return result.rowCount ?? 0;
    default:
      return 0;
  }
}

function toResult<T>(result: QueryResult<QueryResultRow>): Result<T> {
  return {
    results: result.rows as T[],
    success: true,
    meta: { changes: affectedRows(result) },
  };
}

export class PreparedStatement {
  private readonly database: Database;
  private readonly sql: string;
  private readonly bound: readonly unknown[];

  /** @internal */
  constructor(database: Database, sql: string, bound: readonly unknown[] = []) {
    this.database = database;
    this.sql = sql;
    this.bound = bound;
  }

  bind(...values: unknown[]): PreparedStatement {
    return new PreparedStatement(this.database, this.sql, values);
  }

  /** @internal */
  compile(): CompiledStatement {
    return compileStatement(this.sql, this.bound);
  }

  async first<T = Record<string, unknown>>(
    colName?: string,
  ): Promise<T | null> {
    const result = await this.database.executePrepared<T>(this);
    const row = result.results[0];
    if (row === undefined || row === null) return null;
    if (colName === undefined) return row;
    return ((row as unknown as Record<string, unknown>)[colName] ??
      null) as T | null;
  }

  async all<T = Record<string, unknown>>(): Promise<Result<T>> {
    return this.database.executePrepared<T>(this);
  }

  async run(): Promise<Result<Record<string, unknown>>> {
    return this.database.executePrepared<Record<string, unknown>>(this);
  }
}

export class Database {
  private readonly pool: Pool;
  private closing: Promise<void> | null = null;

  /** @internal */
  constructor(pool: Pool) {
    this.pool = pool;
  }

  prepare(sql: string): PreparedStatement {
    if (typeof sql !== "string" || sql.trim() === "") {
      throw new Error("SQL-Text darf nicht leer sein.");
    }
    return new PreparedStatement(this, sql);
  }

  /** @internal */
  async executePrepared<T = Record<string, unknown>>(
    statement: PreparedStatement,
  ): Promise<Result<T>> {
    const compiled = statement.compile();
    const result = await this.pool.query<QueryResultRow>({
      text: compiled.text,
      values: compiled.values,
    });
    return toResult<T>(result);
  }

  /**
   * Führt alle Anweisungen atomar in einer Transaktion aus (READ COMMITTED).
   * Bei einem Fehler wird die gesamte Transaktion zurückgerollt.
   */
  async batch(
    statements: readonly PreparedStatement[],
  ): Promise<Result<Record<string, unknown>>[]> {
    if (statements.length === 0) return [];
    const compiled = statements.map((statement) => {
      if (!(statement instanceof PreparedStatement)) {
        throw new TypeError(
          "batch erwartet PreparedStatement-Instanzen aus db.prepare().",
        );
      }
      return statement.compile();
    });

    const client = await this.pool.connect();
    let released = false;
    const release = (error?: Error): void => {
      if (released) return;
      released = true;
      if (error) client.release(error);
      else client.release();
    };

    try {
      await client.query("BEGIN ISOLATION LEVEL READ COMMITTED READ WRITE");
      const results: Result<Record<string, unknown>>[] = [];
      try {
        for (const statement of compiled) {
          const result = await client.query<QueryResultRow>({
            text: statement.text,
            values: statement.values,
          });
          results.push(toResult<Record<string, unknown>>(result));
        }
      } catch (error) {
        try {
          await client.query("ROLLBACK");
          release();
        } catch (rollbackError) {
          release(asError(rollbackError));
        }
        throw error;
      }

      try {
        await client.query("COMMIT");
      } catch (error) {
        try {
          await client.query("ROLLBACK");
        } catch {
          // Verbindung wird ohnehin verworfen.
        }
        release(asError(error));
        throw error;
      }

      release();
      return results;
    } catch (error) {
      if (!released) release(asError(error));
      throw error;
    }
  }

  close(): Promise<void> {
    if (!this.closing) this.closing = this.pool.end();
    return this.closing;
  }
}

function migrationDirectory(): string {
  const appDirectory = "/app/db/migrations";
  try {
    if (statSync(appDirectory).isDirectory()) return appDirectory;
  } catch {
    // Fallback auf das Arbeitsverzeichnis.
  }
  const localDirectory = resolve(process.cwd(), "db/migrations");
  try {
    if (statSync(localDirectory).isDirectory()) return localDirectory;
  } catch {
    // Fehlermeldung unten.
  }
  throw new Error(
    `Migrationsverzeichnis nicht gefunden: ${appDirectory} oder ${localDirectory}.`,
  );
}

function loadMigrations(directory: string): MigrationFile[] {
  const names = readdirSync(directory, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".sql"))
    .map((entry) => entry.name)
    .sort();
  if (names.length === 0) {
    throw new Error(`Keine SQL-Migrationen gefunden in ${directory}.`);
  }
  const versions = new Set<string>();
  return names.map((name) => {
    if (!MIGRATION_FILENAME.test(name)) {
      throw new Error(`Ungültiger Migrationsdateiname: ${name}.`);
    }
    const prefix = name.slice(0, 4);
    if (versions.has(prefix)) {
      throw new Error(`Doppelte Migrationsversion ${prefix}: ${name}.`);
    }
    versions.add(prefix);
    const raw = readFileSync(resolve(directory, name));
    return {
      version: name,
      checksum: createHash("sha256").update(raw).digest("hex"),
      sql: raw.toString("utf8"),
    };
  });
}

async function applyMigrations(
  client: PoolClient,
  migrations: readonly MigrationFile[],
): Promise<void> {
  await client.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version TEXT PRIMARY KEY,
      checksum TEXT NOT NULL,
      applied_at BIGINT NOT NULL DEFAULT (floor(extract(epoch from now()))::bigint)
    )
  `);
  const appliedResult = await client.query<{
    version: string;
    checksum: string;
  }>("SELECT version, checksum FROM schema_migrations ORDER BY version");
  const applied = new Map(
    appliedResult.rows.map((row) => [row.version, row.checksum]),
  );
  const available = new Map(
    migrations.map((migration) => [migration.version, migration]),
  );

  for (const [version, checksum] of applied) {
    const migration = available.get(version);
    if (!migration) {
      throw new Error(
        `Bereits angewandte Migration fehlt im Verzeichnis: ${version}.`,
      );
    }
    if (migration.checksum !== checksum) {
      throw new Error(
        `Prüfsumme der Migration ${version} weicht ab (gespeichert ${checksum}, Datei ${migration.checksum}).`,
      );
    }
  }

  for (const migration of migrations) {
    if (applied.has(migration.version)) continue;
    await client.query("BEGIN");
    try {
      await client.query(migration.sql);
      await client.query(
        "INSERT INTO schema_migrations(version, checksum) VALUES ($1, $2)",
        [migration.version, migration.checksum],
      );
      await client.query("COMMIT");
    } catch (error) {
      try {
        await client.query("ROLLBACK");
      } catch {
        // Ursprünglichen Fehler weiterreichen.
      }
      throw new Error(
        `Migration ${migration.version} fehlgeschlagen: ${asError(error).message}`,
        { cause: error },
      );
    }
  }
}

async function runMigrations(pool: Pool): Promise<void> {
  const directory = migrationDirectory();
  const migrations = loadMigrations(directory);
  const client = await pool.connect();
  let released = false;
  const release = (error?: Error): void => {
    if (released) return;
    released = true;
    if (error) client.release(error);
    else client.release();
  };

  try {
    await client.query(MIGRATION_LOCK_SQL);
    let applyError: Error | undefined;
    try {
      await applyMigrations(client, migrations);
    } catch (error) {
      applyError = asError(error);
    }
    let unlockError: Error | undefined;
    try {
      const unlock = await client.query<{ unlocked: boolean }>(
        MIGRATION_UNLOCK_SQL,
      );
      if (unlock.rows[0]?.unlocked === false) {
        unlockError = new Error(
          "Advisory-Lock für Migrationen war nicht mehr aktiv.",
        );
      }
    } catch (error) {
      unlockError = asError(error);
    }
    if (applyError || unlockError) {
      const failure = applyError ?? unlockError!;
      release(failure);
      throw failure;
    }
    release();
  } catch (error) {
    if (!released) release(asError(error));
    throw error;
  }
}

function readPoolConfig(): PoolConfig {
  const portText = process.env.PGPORT;
  let port: number | undefined;
  if (portText !== undefined && portText !== "") {
    port = Number(portText);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      throw new Error("PGPORT muss eine ganze Zahl zwischen 1 und 65535 sein.");
    }
  }
  return {
    host: process.env.PGHOST,
    database: process.env.PGDATABASE,
    user: process.env.PGUSER,
    password: process.env.PGPASSWORD,
    port,
    connectionTimeoutMillis: 10000,
    statement_timeout: 60000,
    idle_in_transaction_session_timeout: 30000,
    types: poolTypes,
  };
}

export async function openDatabase(): Promise<Database> {
  const pool = new Pool(readPoolConfig());
  pool.on("error", (error) => {
    console.error("PostgreSQL-Poolfehler:", error.name);
  });
  try {
    await runMigrations(pool);
  } catch (error) {
    await pool.end().catch(() => undefined);
    throw error;
  }
  return new Database(pool);
}
