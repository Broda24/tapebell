const { chromium } = require("playwright-core");
const { build } = require("esbuild");
const { readFileSync } = require("node:fs");

// Use an installed local Chromium, or a cached standalone build on headless Linux.
exports.offlinePage = async (t) => {
  const standalone = process.env.TAPEBELL_STANDALONE_CHROMIUM === "1"
    ? require("@sparticuz/chromium").default : null;
  const browser = await chromium.launch(standalone ? {
    executablePath: await standalone.executablePath(),
    args: standalone.args,
  } : {});
  t.after(() => browser.close());
  return browser.newPage({ offline: true });
};

exports.mount = async (page, contents, styles = [], plugins = []) => {
  const { outputFiles } = await build({
    stdin: { contents, loader: "tsx", resolveDir: process.cwd() },
    jsx: "automatic", bundle: true, write: false, plugins,
    define: { "process.env.NODE_ENV": '"production"' },
    loader: { ".css": "empty" },
  });
  await page.setContent('<main tabindex="-1"></main>');
  for (const style of styles)
    await page.addStyleTag({ content: readFileSync(`apps/web/src/${style}`, "utf8") });
  await page.addScriptTag({ content: outputFiles[0].text });
};
