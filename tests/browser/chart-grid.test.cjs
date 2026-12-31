const test = require("node:test");
const assert = require("node:assert/strict");
const { offlinePage, mount } = require("./offline.cjs");

test("D01/D02/D04/D05: real Vela restore, layout lifecycle, docks and keyboard tabs", async (t) => {
  const page = await offlinePage(t);
  page.setDefaultTimeout(12000);
  const errors = [];
  page.on("pageerror", (e) => {
    t.diagnostic(e.message);
    errors.push(e.message);
  });
  page.on("console", (m) => {
    if (/no active cell|handler error/i.test(m.text())) errors.push(m.text());
  });
  await page.route("https://grid.invalid/", (r) =>
    r.fulfill({ body: "<!doctype html>", contentType: "text/html" }),
  );
  await page.goto("https://grid.invalid/");
  await mount(
    page,
    `
    import {createRoot} from "react-dom/client";
    import {defaults} from "@tapebell/contracts";
    import {ChartsPage} from "./apps/web/src/market/ChartsPage";
    import {MultiChartPage} from "./apps/web/src/market/MultiChartPage";
    import {IndicatorsPage} from "./apps/web/src/market/IndicatorsPage";
    import {DrawingsPage} from "./apps/web/src/market/DrawingsPage";
    import {loadLocalWorkspace} from "./apps/web/src/market/storage";
    import {VelaWorkspace} from "@luxalgo/vela/workspace";
    const subscribe = VelaWorkspace.prototype.on;
    window.gridSubscriptions = 0;
    VelaWorkspace.prototype.on = function(name, listener) {
      const off = subscribe.call(this, name, listener);
      if (name !== "cell:created" || !document.querySelector(".market-multichart")) return off;
      window.grid = this;
      window.gridSubscriptions++;
      return () => { window.gridSubscriptions--; off(); };
    };
    window.gridState = async () => (await loadLocalWorkspace("grid"))?.state;
    window.fetch = async path => {
      const {pathname,searchParams} = new URL(path,location.href);
      const symbol = searchParams.get("symbol");
      const meta = {symbol,provider:"alpaca",feed:symbol==="AAPL"?"alpaca:iex":"yfinance",delayed:symbol!=="AAPL",currency:"USD"};
      if (pathname.endsWith("/meta")) return Response.json(meta);
      if (pathname.endsWith("/bars")) return Response.json({...meta,
        bars: searchParams.has("to") ? [] : Array.from({length:100}, (_,i) => ({
          time:Date.UTC(2026,0,i+1),open:100,high:105,low:98,close:102,volume:300,
        }))});
      return Response.json({}, {status:503});
    };
    const root = createRoot(document.querySelector("main"));
    window.show = n => {
      const Page = [ChartsPage,MultiChartPage,IndicatorsPage,DrawingsPage][n];
      root.render(<Page p={{...defaults,watchlist:["AAPL","LONGTICKER.DE"]}} symbol=""/>);
    };
    window.show(0);
  `,
    ["style.css", "market/market.css"],
  );
  await page.addStyleTag({ content: "main{height:95vh}" });
  const show = (n) => page.evaluate((n) => window.show(n), n);
  for (const width of [1280, 1024]) {
    await page.setViewportSize({ width, height: 800 });
    await page.locator(".market-desk-left").waitFor();
    await show(1);
    const chips = page.locator(".market-coupling input");
    await chips.nth(3).waitFor();
    // One subscription for bar depth (useWorkspace), one for grid state.
    assert.equal(await page.evaluate(() => window.gridSubscriptions), 2);
    if (width === 1024) {
      assert.ok(
        await page.evaluate(
          async () => (await window.gridState())?.sync?.timeframe,
        ),
      );
      await page.locator(".market-coupling input:checked").first().waitFor();
    }
    for (const [layout, count] of [
      ["2h", 2],
      ["8", 8],
      ["4", 4],
    ]) {
      await page.getByLabel("Layout wählen").selectOption(layout);
      await page.waitForFunction(
        (count) =>
          document.querySelectorAll(".market-coupling input").length === count,
        count,
      );
      assert.equal(
        await page
          .locator(".market-coupling-chip")
          .filter({ hasText: "aktiv" })
          .count(),
        1,
      );
      assert.match(
        await chips.last().getAttribute("aria-label"),
        new RegExp("C" + count),
      );
      if (count > 2)
        await page
          .getByRole("button", { name: `Symbol für Zelle C${count} wählen` })
          .waitFor();
    }
    await page
      .locator(".market-cell-feed")
      .filter({ hasText: /C1.*AAPL.*Abruf/ })
      .waitFor();
    if (width === 1280)
      await page
        .locator(".market-cell-feed")
        .filter({ hasText: /C2.*verzögert/ })
        .waitFor();
    if (width === 1280) {
      await page.setViewportSize({width:1024,height:800});
      await page.evaluate(() => {
        const ws = window.grid;
        const groups = Object.fromEntries(ws.cells().map(({id}, i) => [id, i < 2 ? "left" : "right"]));
        for (const kind of ["timeframe","viewport","crosshair","symbol"]) ws.sync.set(kind, groups);
      });
      await page.locator('.market-coupling input:checked').nth(3).waitFor();
      await chips.first().click({timeout:3000});
      assert.deepEqual(await page.evaluate(() => {
        const ws = window.grid;
        return ws.cells().slice(1).map(({id}) => ws.sync.state().timeframe[id]);
      }), ["left","right","right"]);
      assert.equal(await chips.first().isChecked(), false);
      await page.locator(".market-coupling-chip span").first().click({timeout:3000});
      assert.ok(await chips.first().isChecked());
      await page.setViewportSize({width,height:800});
    }
    await page.getByRole("button", { name: /C1 \+ C2 koppeln/ }).click();
    assert.ok(await chips.first().isChecked());
    await page.getByRole("button", { name: /Letzte Kerze/ }).click();
    await show(0);
    await page.waitForFunction(() => window.gridSubscriptions === 0);
  }
  await page.locator(".market-desk-left").waitFor();
  for (const width of [390, 800, 1024, 1280, 1366]) {
    await page.setViewportSize({ width, height: 800 });
    await show(2);
    const dock = await page.locator(".market-indicator-dock").boundingBox();
    const frame = await page
      .locator(".market-indicator-stage .market-chart-frame")
      .boundingBox();
    assert.ok(
      dock.x >= frame.x + frame.width - 1 ||
        dock.y >= frame.y + frame.height - 1,
    );
    const toolbar = page.locator(".market-indicator-stage .vela-widget-topbar");
    await toolbar.waitFor();
    if (width === 1280) {
      await toolbar.getByRole("button", { name: /Objektbaum/ }).click();
      await page.locator(".vela-ot:visible").first().waitFor();
    }
    assert.ok(
      await toolbar.evaluate((el) =>
        [...el.querySelectorAll("button")].every((button) => {
          const { x, y, width, height } = button.getBoundingClientRect();
          if (!width || !height) return true;
          const hit = document.elementFromPoint(x + width / 2, y + height / 2);
          return !!hit && !hit.closest(".market-indicator-dock");
        }),
      ),
    );
    for (const n of [2, 3]) {
      if (n === 3) {
        await show(3);
        if (width === 1280) {
          await page
            .locator(".market-drawings .vela-ot:visible")
            .first()
            .waitFor();
          assert.equal(await page.locator(".market-drawings-side").isVisible(), false);
          await page
            .locator(".market-drawings .vela-widget-topbar")
            .getByRole("button", { name: /Objektbaum/ })
            .click();
          await page.locator(".market-drawings-side").waitFor();
        }
      }
      const list = page.locator(
        n === 2 ? ".market-indicator-dock-tabs" : ".market-drawings-side-tabs",
      );
      const tabs = list.getByRole("tab");
      await tabs.first().press("End");
      assert.ok(
        await tabs
          .last()
          .evaluate(
            (el) =>
              el === document.activeElement &&
              el.tabIndex === 0 &&
              document
                .getElementById(el.getAttribute("aria-controls"))
                .getAttribute("aria-labelledby") === el.id,
          ),
      );
      await page.keyboard.press("ArrowRight");
      assert.ok(
        await tabs.first().evaluate((el) => el === document.activeElement),
      );
      assert.equal(await list.locator('[tabindex="0"]').count(), 1);
    }
  }
  assert.deepEqual(errors, []);
});
