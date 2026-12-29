import { defineConfig } from "vite";
import { readFileSync } from "node:fs";
import ts from "typescript";

// The pinned addon embeds its classic worker as a literal. Read that literal
// without executing the package or changing the installed distribution.
function originalPineWorker() {
  const file = import.meta.resolve("@luxalgo/vela-pinets");
  const source = ts.createSourceFile(
    file,
    readFileSync(new URL(file), "utf8"),
    ts.ScriptTarget.Latest,
    false,
    ts.ScriptKind.JS,
  );
  for (const statement of source.statements) {
    if (!ts.isVariableStatement(statement)) continue;
    for (const d of statement.declarationList.declarations) {
      if (
        ts.isIdentifier(d.name) &&
        d.name.text === "worker_default" &&
        d.initializer &&
        ts.isStringLiteral(d.initializer)
      )
        return d.initializer.text;
    }
  }
  throw Error("Vela-PineTS: eingebettetes Workerformat prüfen");
}
const runtime = originalPineWorker();
const fileName = "compute/vela-pinets-0.3.8.js";
export default defineConfig({
  build: { assetsInlineLimit: (file) => /\.woff2?$/i.test(file) ? false : undefined },
  define: {
    "import.meta.env.VITE_VELA_PINE_WORKER_URL": JSON.stringify("/" + fileName),
  },
  worker: {
    rolldownOptions: {
      output: {
        entryFileNames: (chunk) =>
          chunk.name === "engine.worker"
            ? "history-worker/[name]-[hash].js"
            : "compute/[name]-[hash].js",
      },
    },
  },
  plugins: [
    {
      name: "tapebell-vela-worker",
      configureServer(server) {
        server.middlewares.use("/" + fileName, (_request, response) => {
          response.setHeader("Content-Type", "text/javascript");
          response.end(runtime);
        });
      },
      generateBundle() {
        this.emitFile({ type: "asset", fileName, source: runtime });
      },
    },
  ],
});
