import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const read = (file) => readFileSync(join(root, file), "utf8");
const web = "apps/web/dist/";
const files = readdirSync(join(root, web), {
  recursive: true,
  encoding: "utf8",
});
const checks = [
  /^index\.html$/,
  /^NOTICE\.txt$/,
  /^_headers$/,
  /^compute\/vela-pinets-0\.3\.8\.js$/,
  /^compute\/pineFilter\.worker-[\w-]+\.js$/,
  /^history-worker\/engine\.worker-[\w-]+\.js$/,
];
for (const expected of checks) {
  if (!files.some((name) => expected.test(name.replaceAll("\\", "/"))))
    throw Error(`Web-Artefakt fehlt: ${expected}`);
}
for (const name of files) {
  if (
    /(^|[\\/])(?:\.env|\.dev\.vars|private|backups|node_modules)|\.(?:csv|sqlite|pem|key|sql|map|har|db)$/i.test(
      name,
    )
  )
    throw Error("Unerwartete private Datei oder Quellartefakt im Web-Build.");
}
const html = read(web + "index.html");
if (!html.includes("Content-Security-Policy") || html.includes("unsafe-eval"))
  throw Error("Dokument-CSP prüfen");
const headers = read(web + "_headers").replaceAll("\r\n", "\n");
for (const [path, connect] of [
  ["compute", "none"],
  ["history-worker", "self"],
]) {
  const expected = `/${path}/*\n  Content-Security-Policy: default-src 'none'; script-src 'self' 'unsafe-eval'; connect-src '${connect}'; worker-src 'none'`;
  if (!headers.includes(expected)) throw Error(`Worker-CSP prüfen: ${path}`);
}
const { version } = JSON.parse(read("package.json"));
for (const folder of [
  "apps/api",
  "apps/web",
  "packages/contracts",
  "packages/ui",
  "services/alerts",
]) {
  const manifest = JSON.parse(read(`${folder}/package.json`));
  if (manifest.version !== version)
    throw Error(`Abweichende Version: ${folder}`);
}
if (!read("apps/api/dist/server.mjs").trim()) throw Error("API-Bundle fehlt");
const notice = read(web + "NOTICE.txt");
if (
  !notice.includes("ATTRIBUTION REQUIREMENT") ||
  !notice.includes("GNU AFFERO GENERAL PUBLIC LICENSE")
)
  throw Error("Vela- oder Pine-Lizenzhinweise fehlen");
const migrations = readdirSync(join(root, "db/migrations"))
  .filter((file) => file.endsWith(".sql"))
  .sort();
const tables = new Set();
for (const [i, name] of migrations.entries()) {
  if (!name.startsWith(String(i + 1).padStart(4, "0") + "_"))
    throw Error(`Migration prüfen: ${name}`);
  const sql = read(`db/migrations/${name}`);
  for (const [, table] of sql.matchAll(
    /CREATE TABLE (?:IF NOT EXISTS )?(\w+)/gi,
  )) {
    if (tables.has(table)) throw Error(`Doppelte Tabelle: ${table}`);
    tables.add(table);
  }
}
if (migrations.length < 6) throw Error("Unvollständige Migrationen");
console.log(
  `Artefakte und Hinweise vorhanden · ${migrations.length} Migrationen · ${tables.size} Tabellen`,
);
