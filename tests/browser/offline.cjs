const { chromium } = require("playwright-core");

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
