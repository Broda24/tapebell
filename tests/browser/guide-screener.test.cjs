const test = require("node:test");
const assert = require("node:assert/strict");
const { offlinePage, mount } = require("./offline.cjs");

test("D20: targeted server instructions focus and return; normal overview stays closed", async (t) => {
  const page = await offlinePage(t);
  page.setDefaultTimeout(4500);
  page.on("pageerror", (e) => t.diagnostic(e.message));
  await page.route("https://guide.invalid/", (r) =>
    r.fulfill({ body: "<!doctype html>", contentType: "text/html" }),
  );
  await page.goto("https://guide.invalid/#dashboard");
  await mount(
    page,
    `
    import {createRoot} from "react-dom/client";
    import {defaults} from "@tapebell/contracts";
    import {ProvidersPage} from "./apps/web/src/market/ProvidersPage";
    import {DepthPage} from "./apps/web/src/finance/DepthPage";
    import {openGuide} from "./apps/web/src/providerGuide";
    const root = createRoot(document.querySelector("main"));
    window.fetch = async path => path.includes("market/depth") ? Response.json({
      symbol:"AAPL",quote:null,depth:{available:true,bids:[],asks:[],feed:"TEST",time:Date.now()},
      trades:{available:false,configured:false,trades:[]}
    }) : path.includes("bars") ? Response.json({},{status:503}) : Response.json({
      providers:["yfinance","alpaca"].map(id=>({id,name:id,role:"Test",status:"not_configured",
        feeds:[],requiredEnv:[],requiredPermissions:[],endpoints:[],notes:[]})),futureModules:[],preferred:"auto",
      configurationPaths:["insights-universe","insights-news","insights-calendar","insights-yields","finance-l2"]
        .map(id=>({id,label:id,purpose:"Test",status:"missing",docs:[],env:[]}))});
    const go = () => location.hash="providers";
    window.openService = id => openGuide(go,id,"Test",{symbol:"AAPL"});
    window.orderBook = () => root.render(<DepthPage p={defaults} symbol="AAPL" go={go}/>);
    window.onhashchange = () => root.render(location.hash==="#providers" ?
      <ProvidersPage p={defaults} go={go}/> : <span>Zurück im Test</span>);
  `,
    ["style.css", "market/market.css", "market/providers.css"],
  );
  for (const id of [
    "insights-universe",
    "insights-news",
    "insights-calendar",
    "insights-yields",
    "finance-l2",
  ]) {
    await page.evaluate((id) => window.openService(id), id);
    await page
      .locator("details[open] summary:focus")
      .filter({ hasText: id })
      .waitFor();
    await page.getByText("Zurück: Test").click();
    await page.getByText("Zurück im Test").waitFor();
    assert.equal(
      await page.evaluate(() => history.state.filters.symbol),
      "AAPL",
    );
  }
  await page.evaluate(() => window.orderBook());
  await page.getByText("Time & Sales: Alpaca-Zugang und Feed prüfen").click();
  await page.locator("h2:focus").filter({hasText:"Time & Sales über Alpaca"}).waitFor();
  assert.equal(await page.locator(".providers-more details[open]").count(), 0);
  await page.getByText("Zurück: Orderbuch").click();
  await page.getByText("Zurück im Test").waitFor();
  assert.equal(await page.evaluate(()=>history.state.filters.active),"AAPL");
  await page.evaluate(() => (location.hash = "providers"));
  await page.locator(".providers-more").waitFor();
  assert.equal(await page.locator(".providers-more details[open]").count(), 0);
});

test("D09: sticky chart action and header remain visible at full scroll", async (t) => {
  const page = await offlinePage(t);
  page.setDefaultTimeout(4500);
  page.on("pageerror", (e) => t.diagnostic(e.message));
  await mount(
    page,
    `
    import {createRoot} from "react-dom/client";
    import {defaults} from "@tapebell/contracts";
    import {ScreenerResults} from "./apps/web/src/insights/Screener";
    const rows = Array.from({length:40},(_,i)=>({symbol:"LONGTICKER."+i,name:"Test",sector:null,
      source:"Test",metrics:{},sparkline:[],delayed:true}));
    createRoot(document.querySelector("main")).render(<div className="insights-root insights-screener">
      <ScreenerResults profile={defaults} result={{rule:{universe:"watchlist",limit:40},rows,sources:[],
        coverage:{matched:40,returned:40,total:40,processed:40},gaps:[]}} go={(s,symbol)=>window.target=symbol}/>
    </div>);
  `,
    ["style.css", "insights/insights.css"],
    [
      {
        name: "screener-env",
        setup(build) {
          build.initialOptions.define["import.meta.url"] =
            '"https://screener.invalid/"';
        },
      },
    ],
  );
  const area = page.locator(".screener-results");
  for (const width of [1024, 1280]) {
    await page.setViewportSize({ width, height: 800 });
    await page.addStyleTag({
      content: `main{width:${width - 300}px;font-size:125%}`,
    });
    await area.focus();
    assert.ok(
      await area.evaluate((el) => {
        el.scrollTop = el.scrollLeft = 9999;
        const box = el.getBoundingClientRect();
        const header = el.querySelector("th").getBoundingClientRect();
        const ticker = el
          .querySelector("tbody tr:last-child button")
          .getBoundingClientRect();
        return (
          el === document.activeElement &&
          el.scrollLeft > 0 &&
          el.scrollTop > 0 &&
          header.top >= box.top - 1 &&
          ticker.left >= box.left - 1 &&
          ticker.right <= box.right
        );
      }),
    );
    await area.getByRole("button").last().press("Enter");
    assert.equal(await page.evaluate(() => window.target), "LONGTICKER.39");
  }
});
