const test = require("node:test");
const assert = require("node:assert/strict");
const { offlinePage, mount } = require("./offline.cjs");

async function shell(t) {
  const page = await offlinePage(t);
  page.setDefaultTimeout(3500);
  page.on("pageerror", (e) => t.diagnostic(e.message));
  await page.route("https://nav.invalid/", (route) =>
    route.fulfill({ contentType: "text/html", body: "<!doctype html>" }),
  );
  await page.goto("https://nav.invalid/#/settings");
  await mount(
    page,
    `
    import {load,save} from "./apps/web/src/storage";
    document.body.style.margin="0";
    document.body.innerHTML='<div id="root"></div>';
    window.fetch=async path => {
      if (!path.includes("/market/search?")) return Response.json({revision:0});
      await new Promise(resolve => window.finishSearch=resolve);
      return Response.json({results:[{symbol:"D02",name:"Test",exchange:"US",source:"yfinance"}]});
    };
    load().then(async prev=>{
      await save({...prev,profile:{...prev.profile,ready:true,shortcut:"k",watchlist:["AAPL","NVDA","SAP.DE"]}},prev);
      await import("./apps/web/src/main.tsx");
    });
  `,
    ["style.css", "profile.css"],
    [
      {
        name: "navigation",
        setup(build) {
          build.onResolve(
            { filter: /^\.\/(market|pine|finance|assistant|insights)$/ },
            (args) =>
              args.kind === "dynamic-import"
                ? { path: args.path, namespace: "stub" }
                : undefined,
          );
          build.onLoad({ filter: /.*/, namespace: "stub" }, () => ({
            contents: "export default ({page}) => page;",
          }));
        },
      },
    ],
  );
  await page.locator(".profile-cats").waitFor();
  return page;
}

test("Settings: all nine targets keep focus and selection across columns, zoom and scroll", async (t) => {
  const page = await shell(t);
  for (const width of [1280, 1024, 800, 390, 320]) {
    await page.setViewportSize({ width, height: 800 });
    await page.emulateMedia({
      reducedMotion: width < 900 ? "reduce" : "no-preference",
    });
    await page.evaluate(() => document.fonts.ready);
    for (const selector of ["html", "main", ".top", ".statusbar"]) {
      const size = await page
        .locator(selector)
        .evaluate((el) => [el.scrollWidth, el.clientWidth]);
      assert.ok(size[0] <= size[1] + 1, `${selector} at ${width}: ${size}`);
    }
    for (const selector of [".page-switch", ".profile-btn", ".search"]) {
      const box = await page.locator(selector).boundingBox();
      assert.ok(box && box.x >= 0 && box.x + box.width <= width);
    }
    const buttons = page.locator(".profile-cats button");
    assert.equal(await buttons.count(), 9);
    for (let i = 0; i < 9; i++) {
      const button = buttons.nth(i);
      if (i % 2) await button.click();
      else await button.press("Enter");
      await page.evaluate(
        () =>
          new Promise((r) =>
            requestAnimationFrame(() => requestAnimationFrame(r)),
          ),
      );
      const target = await button.evaluate((el) => {
        const h = document.activeElement;
        const box = h.getBoundingClientRect();
        const rect = el.getBoundingClientRect();
        return [
          el.getAttribute("aria-current"),
          h.tagName,
          h.textContent,
          box.top >=
            document.querySelector(".profile-toolbar").getBoundingClientRect()
              .bottom -
              1,
          box.bottom <=
            document.querySelector("main").getBoundingClientRect().bottom + 1,
          rect.left >= 0 && rect.right <= innerWidth + 1,
        ];
      });
      assert.deepEqual(
        target,
        ["location", "H2", await button.innerText(), true, true, true],
        `width ${width}, target ${i}: ${target}`,
      );
    }
    await page.locator("main").evaluate((el) => (el.scrollTop = 0));
    await page.waitForFunction(() =>
      document
        .querySelector(".profile-cats button")
        .hasAttribute("aria-current"),
    );
  }
  // 1280 × 800 at 200% zoom: halve the CSS viewport and double pixel density.
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Emulation.setDeviceMetricsOverride", {
    width: 640,
    height: 400,
    deviceScaleFactor: 2,
    mobile: false,
  });
  await page.locator(".profile-cats button").last().press("Enter");
  assert.ok(
    await page.evaluate(() => {
      const box = document.activeElement.getBoundingClientRect();
      return (
        box.top >=
          document.querySelector(".profile-toolbar").getBoundingClientRect()
            .bottom &&
        box.bottom <=
          document.querySelector("main").getBoundingClientRect().bottom &&
        document.documentElement.scrollWidth <= innerWidth
      );
    }),
  );
});

test("Page menu and palette: reachable routes, exact aliases and delayed symbols", async (t) => {
  const page = await shell(t);
  const menu = page.locator(".page-switch");
  for (const width of [1366, 1024, 800, 390]) {
    await page.setViewportSize({ width, height: 800 });
    for (const route of [
      "charts",
      "charts/multi",
      "replay",
      "studio",
      "studio/debugger",
      "studio/backtests",
      "copilot",
      "copilot/approvals",
      "copilot/mcp",
      "orders",
      "system/providers",
      "settings",
    ]) {
      await menu.press("Enter");
      const links = page.locator("#page-menu a");
      assert.equal(await links.count(), 27);
      assert.equal(
        await page.locator("#page-menu a[aria-current]").getAttribute("href"),
        new URL(page.url()).hash,
      );
      const previous = await page.locator("main").elementHandle();
      const link = page.locator(`#page-menu a[href="#/${route}"]`);
      if (width === 1024) await link.press("Enter");
      else await link.click();
      await page.waitForURL(`**/#/${route}`);
      await page.waitForFunction((el) => !el.isConnected, previous);
      await page.locator("#page-menu").waitFor({ state: "detached" });
    }
  }
  await menu.press("Enter");
  await page.keyboard.press("Escape");
  assert.ok(await menu.evaluate((el) => el === document.activeElement));
  await page.keyboard.press("Alt+k");
  const input = page.locator("dialog input");
  const views = page.locator(".result-screen");
  for (const query of ["multi Chart", "MULTICHART", "Multi-Chart", "Chart"]) {
    await input.fill(query);
    assert.ok((await views.allTextContents()).includes("Multi-Chart"));
  }
  await input.fill("D23");
  assert.equal(await views.count(), 0);
  await input.fill("d08");
  assert.deepEqual(await views.allTextContents(), ["Dashboard"]);
  await page.evaluate(() => delete window.finishSearch);
  await input.fill("D02");
  await page.waitForFunction(() => Boolean(window.finishSearch));
  await page.evaluate(() => window.finishSearch());
  await page.locator(".result-symbol").waitFor();
  assert.match(
    await page.locator("[aria-selected=true]").innerText(),
    /Multi-Chart/,
  );
  await input.press("ArrowDown");
  assert.match(await page.locator("[aria-selected=true]").innerText(), /D02/);
  await input.press("ArrowUp");
  await input.press("Enter");
  await page.waitForURL("**/#/charts/multi");
});
