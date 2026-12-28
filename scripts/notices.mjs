import { readFileSync, readdirSync, writeFileSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

// Include transitive runtime notices too, even if a particular build tree-shakes them.
const root = fileURLToPath(new URL("../", import.meta.url));
const lock = JSON.parse(readFileSync(join(root, "package-lock.json"), "utf8"));
const version = lock.version;
const notices = [
  `TAPEBELL ${version} · AGPL-3.0-only
Quellcode und Build-Anleitung: https://github.com/Broda24/tapebell/tree/v${version}

Drittanbieterhinweise`,
];
for (const [path, entry] of Object.entries(lock.packages)) {
  if (!path.includes("node_modules/") || entry.dev || entry.link) continue;
  const dir = join(root, path);
  if (entry.optional && !statSync(dir, { throwIfNoEntry: false })) continue;
  const files = readdirSync(dir).filter(
    (name) =>
      /^(licen[cs]e|notice|copying)([.-]|$)/i.test(name) &&
      statSync(join(dir, name)).isFile(),
  );
  if (
    !files.length &&
    ["node_modules/pg-types", "node_modules/pgpass"].includes(path)
  ) {
    const readme = readFileSync(join(dir, "README.md"), "utf8");
    const license = readme.slice(readme.indexOf("Copyright (c)"));
    if (
      !license.includes("Permission is hereby granted") ||
      !license.includes("THE SOFTWARE IS PROVIDED")
    )
      throw Error(`Unvollständige MIT-Lizenz: ${path}`);
    notices.push(`${path.split("/").pop()} ${entry.version} · MIT`, license);
    continue;
  }
  if (!files.length) throw Error(`Lizenzhinweis fehlt: ${path}`);
  notices.push(
    `${path.split("node_modules/").pop()} ${entry.version} · ${entry.license ?? "siehe Lizenztext"}`,
  );
  for (const name of files) notices.push(readFileSync(join(dir, name), "utf8"));
}
writeFileSync(join(root, "apps/web/dist/NOTICE.txt"), notices.join("\n\n"));
