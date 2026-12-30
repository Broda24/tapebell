const test = require("node:test");
const assert = require("node:assert/strict");
const { offlinePage, mount } = require("./offline.cjs");

test("D01: German trading-session menu and chart help watchlist labels", async (t) => {
  const page = await offlinePage(t);
  page.setDefaultTimeout(6000);
  page.on("pageerror", (error) => t.diagnostic(error.message));
  await page.route("https://chart.invalid/", (route) =>
    route.fulfill({ contentType: "text/html", body: "<!doctype html>" }),
  );
  await page.goto("https://chart.invalid/");
  await mount(page, `
    import {createRoot} from "react-dom/client";
    import {defaults} from "@tapebell/contracts";
    import {ChartsPage} from "./apps/web/src/market/ChartsPage";
    const watchlist = ["AAPL", "MSFT"];
    window.fetch = async path => {
      const {pathname, searchParams} = new URL(path, location.href);
      if (pathname === "/api/pine/alerts") return Response.json({
        alerts: Array.from({length:window.alertCount}, (_,i) => ({id:String(i), name:"Test"+i})),
        events:[],
      });
      const symbol = searchParams.get("symbol");
      const meta = {symbol, provider:"alpaca", feed:"alpaca:iex", currency:"USD",
        timezone:"America/New_York",
        session:{regular:"0930-1600",extended:"0400-2000",timezone:"America/New_York"}};
      if (pathname === "/api/market/meta") return Response.json(meta);
      if (pathname === "/api/market/bars") return Response.json({...meta,
        bars: searchParams.has("to") ? [] : Array.from({length:100}, (_,i) => ({
          time:Date.UTC(2026,0,i+1),open:100,high:105,low:98,close:102,volume:300,
        }))});
      return Response.json({}, {status:503});
    };
    createRoot(document.querySelector("main")).render(<ChartsPage
      p={{...defaults,ready:true,watchlist}} symbol="AAPL"/>);
  `, ["style.css", "market/market.css"]);
  await page.addStyleTag({ content: "main{height:850px}" });
  await page.locator(".market-status-dot.ok").waitFor();
  await page.locator('.vela-dialog[aria-modal="true"]').first().waitFor({ state: "attached" });
  const session = page.locator("#vela-bb-session");
  await session.waitFor();
  assert.equal(await session.isVisible(), true);
  assert.match(
    await session.getAttribute("aria-label"),
    /Handelssitzung – reguläre \(RTH\) oder erweiterte \(ETH\) Handelszeiten/,
  );
  assert.equal((await session.innerText()).trim(), "RTH");
  await session.click();
  const menu = page.locator(".vela-menu:visible");
  await menu.waitFor();
  const labels = await menu.locator(".vela-menu-label").allInnerTexts();
  assert.ok(labels.includes("Reguläre Handelszeiten (RTH)"), labels.join("|"));
  assert.ok(labels.includes("Erweiterte Handelszeiten (ETH)"), labels.join("|"));
  for (const name of ["Reguläre Handelszeiten (RTH)", "Erweiterte Handelszeiten (ETH)"]) {
    assert.ok(await menu.getByRole("menuitem", {name, exact:true}).isVisible(), await menu.ariaSnapshot());
  }
  assert.equal(labels.some((label) => /Regular trading hours|Extended trading hours/.test(label)), false);
  await page.keyboard.press("Escape");

  const tool = name => page.locator(".market-tool-rail").getByRole("button", {name,exact:true});
  const panel = page.locator(".market-help-panel");
  for (const width of [1024, 1280, 1366]) {
    await page.setViewportSize({width, height:960});
    for (const toggle of ["Watchlist ausblenden", "Watchlist einblenden"]) {
      await tool(toggle).waitFor();
      await tool("Hilfe").press("Enter");
      await panel.waitFor();
      const helpText = await panel.innerText();
      assert.match(helpText, /Werkzeugleiste rechts/);
      assert.match(helpText, /„Watchlist ausblenden“/);
      assert.match(helpText, /„Watchlist einblenden“/);
      await page.keyboard.press("Escape");
      await panel.waitFor({state:"detached"});
      await tool(toggle).click();
    }
  }
  for (const [count, text] of [[0, "0 Alarme"], [1, "1 Alarm"], [2, "2 Alarme"]]) {
    await page.evaluate(n => {window.alertCount = n;}, count);
    await tool("Alarme").click();
    await page.locator(".market-chart-panel").getByText(new RegExp(`· ${text}$`)).waitFor();
    await page.keyboard.press("Escape");
    await page.locator(".market-chart-panel").waitFor({state:"detached"});
  }
});
