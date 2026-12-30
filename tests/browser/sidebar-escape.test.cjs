const test = require("node:test");
const assert = require("node:assert/strict");
const { offlinePage, mount } = require("./offline.cjs");

test("D01: Escape restores the sidebar with real Vela dialogs mounted", async (t) => {
  const page = await offlinePage(t);
  page.setDefaultTimeout(5000);
  page.on("pageerror", error => t.diagnostic(error.message));
  // Give IndexedDB a disposable origin. Keep Vela and its DOM event handlers real.
  await page.route("https://chart.invalid/", route =>
    route.fulfill({ contentType: "text/html", body: "<!doctype html>" }));
  await page.goto("https://chart.invalid/");
  await mount(page, `
    import {createRoot} from "react-dom/client";
    import {defaults} from "@tapebell/contracts";
    import {ChartsPage} from "./apps/web/src/market/ChartsPage";
    const watchlist = ["AAPL", ...Array.from({length:40}, (_,i) => "T"+i)];
    window.fetch = async path => {
      const {pathname,searchParams} = new URL(path,location.href);
      const symbol = searchParams.get("symbol");
      const meta = {symbol, provider:"alpaca", feed:"alpaca:iex", currency:"USD"};
      if (pathname === "/api/market/meta") return Response.json(meta);
      if (pathname === "/api/market/bars") return Response.json({...meta,
        bars: searchParams.has("to") ? [] : Array.from({length:100}, (_,i) => ({
          time:Date.UTC(2026,0,i+1),open:100,high:105,low:98,close:102,volume:300,
        }))});
      return Response.json({}, {status:503});
    };
    createRoot(document.querySelector("main")).render(<ChartsPage
      p={{...defaults,watchlist}} symbol="AAPL"/>);
  `, ["style.css","market/market.css"]);
  await page.addStyleTag({content:"main{height:850px}"});
  const tool = name => page.locator(".market-tool-rail").getByRole("button",{name,exact:true});
  const panel = page.locator(".market-chart-panel");
  const scroll = page.locator(".market-watchlist-table-wrap");
  await page.locator(".market-status-dot.ok").waitFor();
  await page.locator('.vela-dialog[aria-modal="true"]').first().waitFor({state:"attached"});
  const closePanel = async name => {
    await page.keyboard.press("Escape");
    await panel.waitFor({state:"detached"});
    assert.ok(await tool(name).evaluate(el => el === document.activeElement));
  };
  for (const width of [1024,1280,1584]) {
    await page.setViewportSize({width,height:960});
    await scroll.evaluate(el => {el.scrollTop=100;});
    await tool("Layout").press("Enter");
    await panel.waitFor();
    assert.ok(await panel.evaluate(el => el === document.activeElement));
    const chart = await page.locator(".market-desk-left").boundingBox();
    assert.ok((await panel.boundingBox()).x >= chart.x + chart.width - 1);
    await closePanel("Layout");
    assert.equal(await scroll.evaluate(el => el.scrollTop),100);
    await tool("Watchlist ausblenden").click();
    await tool("Hilfe").click();
    await panel.waitFor();
    await page.keyboard.press("Tab");
    await closePanel("Hilfe");
    await page.locator(".sidebar-closed").waitFor();
    await tool("Watchlist einblenden").click();
  }
  await tool("Layout").click();
  await tool("Symbolsuche").click();
  await page.locator("dialog[open]").waitFor();
  await page.keyboard.press("Escape");
  await page.locator("dialog[open]").waitFor({state:"detached"});
  assert.ok(await panel.isVisible());
  await page.locator(".vela-widget-topbar").getByRole("button",{name:"Indikatoren",exact:true}).click();
  const indicators = page.locator('.vela-dialog[aria-modal="true"]:visible');
  await indicators.waitFor();
  await page.keyboard.press("Escape");
  await indicators.waitFor({state:"hidden"});
  assert.ok(await panel.isVisible());
  await closePanel("Layout");
});
