const test = require("node:test");
const assert = require("node:assert/strict");
const { offlinePage, mount } = require("./offline.cjs");

const stubs = {
  storage: `
    export const loadLocalWorkspace = async () => null;
    export const saveLocalWorkspace = async record => {
      if (window.rejectWrites) throw new DOMException("Full", "QuotaExceededError");
      window.saved = record;
    };
    export const saveConflictCopy = async () => {};
    export const readCachedSeries = async () => null;
    export const cacheSeries = async () => {};
  `,
  vela: `
    export const CHART_HISTORY_BARS=5000, CHART_MULTI_HISTORY_BARS=500;
    export const localeOptions=()=>({});
    export function createMarketWorkspace(root, options) {
      window.feedStore = options.provider.store;
      const events = new EventTarget();
      const on = (name, fn) => {
        const handler = event => fn(event.detail);
        events.addEventListener(name,handler);
        return () => events.removeEventListener(name,handler);
      };
      let version=0;
      window.changeLayout = () => {
        version++;
        events.dispatchEvent(new CustomEvent("state:changed"));
      };
      const chart = {on, market:{symbol:"TAPEBELL:AAPL",timeframe:"D",bars:5000},
        setMarket: async next => Object.assign(chart.market,next)};
      window.paint = () => events.dispatchEvent(new CustomEvent("load:end", {
        detail:{symbol:chart.market.symbol,bars:200,timeframe:"D"}
      }));
      const active = {chart,timeframe:"D"};
      return {on,active,chart,cells:()=>[active], setTimezone(){},setLocale(){},
        getState:()=>({version}),destroy(){}};
    }
  `,
};

const workspaceFixture = {name:"workspace-fixture",setup(build) {
  build.onResolve({filter:/^\.\/(storage|vela)$/}, args =>
    args.importer.includes("/market/") ? {path:args.path.slice(2),namespace:"fixture"} : null);
  build.onLoad({filter:/.*/,namespace:"fixture"}, args => ({contents:stubs[args.path]}));
}};

test("D01: chart preview and dismiss never save assignments; only the separate button adds a ticker", async (t) => {
  const page = await offlinePage(t);
  page.setDefaultTimeout(4500);
  await mount(page, `
    import {createRoot} from "react-dom/client";
    import {defaults} from "@tapebell/contracts";
    import {ChartsPage} from "./apps/web/src/market/ChartsPage";
    window.posts = [];
    window.adds = [];
    window.fetch = async (path, init) => {
      if (init?.method === "POST") window.posts.push(path);
      if (path.includes("market/search?")) return Response.json({results:
        ["Nasdaq","London"].map(exchange=>({symbol:"ABC",exchange,source:"yfinance"}))
      });
      return Response.json({}, {status:503});
    };
    createRoot(document.querySelector("main")).render(<ChartsPage
      p={{...defaults,watchlist:["AAPL","NVDA"]}} symbol=""
      commit={async next => {window.adds.push(next.watchlist); return true;}}/>);
  `, ["style.css","market/market.css"], [workspaceFixture]);
  const open = async name => {
    await page.getByRole("button",{name,exact:true}).first().click();
    await page.getByLabel("Symbol suchen").fill("abc");
    await page.getByRole("option",{name:/London/}).waitFor();
    await page.getByText(/Instrumentzuordnung bleibt/).waitFor();
  };
  await open("Symbolsuche");
  await page.getByRole("option",{name:/London/}).click();
  await open("Symbol hinzufügen");
  await page.keyboard.press("Escape");
  await open("Symbol hinzufügen");
  await page.getByLabel("Symbol suchen").press("Enter");
  assert.deepEqual(await page.evaluate(() => [window.adds,window.posts]), [[],[]]);
  await open("Symbol hinzufügen");
  await page.locator(".market-result").filter({hasText:"Nasdaq"}).getByRole("button",{name:/Zur Watchlist/}).click();
  assert.deepEqual(await page.evaluate(() => [window.adds,window.posts]), [[["AAPL","NVDA","ABC"]],[]]);
});

test("D01: late cached bars override the planned route for the initial handoff", async (t) => {
  const page = await offlinePage(t);
  page.setDefaultTimeout(5000);
  await mount(page, `
    import {createRoot} from "react-dom/client";
    import {defaults} from "@tapebell/contracts";
    import {ChartsPage} from "./apps/web/src/market/ChartsPage";
    import {INSIGHTS_HANDOFF_KEY} from "./apps/web/src/market/handoff";
    const store = new Map([[INSIGHTS_HANDOFF_KEY, JSON.stringify({
      symbol:"AAPL", interval:"D", feed:"alpaca:iex"
    })]]);
    Object.defineProperty(window,"sessionStorage",{value:{
      getItem:key=>store.get(key)??null, removeItem:key=>store.delete(key)
    }});
    window.fetch = async path => {
      if (path.includes("market/meta?")) {
        window.metaRequested = true;
        return Response.json({symbol:"AAPL",provider:"alpaca",feed:"alpaca:iex"});
      }
      return Response.json({}, {status:503});
    };
    createRoot(document.querySelector("main")).render(<ChartsPage
      p={{...defaults,watchlist:["AAPL","NVDA"]}} symbol="AAPL"/>);
  `, ["style.css","market/market.css"], [workspaceFixture]);
  const notice = page.locator(".market-handoff");
  await page.waitForFunction(() => window.metaRequested && window.feedStore);
  await page.evaluate(() => {
    window.feedStore.success("AAPL",{feed:"alpaca:iex",interval:"W",fetchedAt:Date.now()});
  });
  await page.getByText("Alpaca (IEX)",{exact:true}).first().waitFor();
  await page.evaluate(() => window.feedStore.begin("AAPL","D"));
  await page.locator(".market-status-dot.loading").waitFor();
  assert.equal(await notice.count(),0);
  await page.evaluate(() => window.feedStore.cacheUsed("AAPL",{
    feed:"yfinance",interval:"D",cachedAt:Date.now(),delayed:true,
  }));
  assert.match(await notice.innerText(), /Yahoo Finance im Chart, Alpaca \(IEX\) im Dashboard/);
  await page.locator(".market-watch-symbol-link").nth(1).click();
  await notice.waitFor({state:"detached"});
  await page.locator(".market-watch-symbol-link").first().click();
  assert.equal(await notice.count(),0);
});

test("D01: quota errors survive manual and automatic saves; retry confirms the latest edit", async (t) => {
  const page = await offlinePage(t);
  page.setDefaultTimeout(5000);
  page.on("pageerror", e => t.diagnostic(e.message));
  await mount(page, `
    import {createRoot} from "react-dom/client";
    import {defaults} from "@tapebell/contracts";
    import {ChartsPage} from "./apps/web/src/market/ChartsPage";
    window.fetch = async () => Response.json({}, {status:503});
    const watchlist = ["AAPL","NVDA", ...Array.from({length:40},(_,i)=>"T"+i)];
    createRoot(document.querySelector("main")).render(<ChartsPage
      p={{...defaults,watchlist}} symbol="" onActiveSymbol={s=>window.ticker=s}/>);
  `, ["style.css","market/market.css"], [workspaceFixture]);
  const tool = name => page.getByRole("button",{name,exact:true});
  const status = page.locator(".market-status-local");
  await tool("Speichern").click();
  await page.locator('[data-status="saved"]').waitFor();
  const last = await status.getAttribute("title");
  const previous = await page.evaluate(() => window.saved.savedAt);
  await page.evaluate(() => {window.rejectWrites=true; window.changeLayout();});
  await page.locator('[data-status="changed"]').waitFor();
  await tool("Speichern").click();
  await tool("Erneut speichern").waitFor();
  assert.match(await page.locator(".market-toast").innerText(), /fehlgeschlagen/);
  assert.equal(await status.getAttribute("title"), last);
  await page.evaluate(() => {window.rejectWrites=false;});
  await tool("Erneut speichern").click();
  await page.locator('[data-status="saved"]').waitFor();
  assert.ok(await page.evaluate(() => window.saved.savedAt) > previous);
  await page.evaluate(() => {window.rejectWrites=true; window.changeLayout();});
  await tool("Erneut speichern").waitFor();
  await page.evaluate(() => {window.rejectWrites=false; window.changeLayout();});
  await page.locator('[data-status="saved"]').waitFor();
  assert.equal(await page.evaluate(() => window.saved.state.version),3);
  await page.evaluate(() => window.paint());
  await page.waitForFunction(() => window.ticker === "AAPL");
  await page.locator(".market-watch-symbol-link").nth(1).click();
  assert.equal(await page.evaluate(() => window.ticker), "AAPL");
  await page.evaluate(() => window.paint());
  await page.waitForFunction(() => window.ticker === "NVDA");
  await page.addStyleTag({content:"main{height:850px}"});
  const scroll = page.locator(".market-watchlist-table-wrap");
  for (const width of [1024,1280,1584]) {
    await page.setViewportSize({width,height:960});
    await scroll.evaluate(el => {el.scrollTop=100;});
    await tool("Layout").press("Enter");
    const panel = page.locator(".market-chart-panel");
    await panel.waitFor();
    assert.ok(await panel.evaluate(el => el===document.activeElement));
    const chart = await page.locator(".market-desk-left").boundingBox();
    assert.ok((await panel.boundingBox()).x >= chart.x + chart.width - 1);
    await page.keyboard.press("Escape");
    assert.ok(await tool("Layout").evaluate(el => el===document.activeElement));
    assert.equal(await scroll.evaluate(el => el.scrollTop),100);
    await tool("Watchlist ausblenden").click();
    await tool("Hilfe").click();
    await panel.waitFor();
    await tool("Hilfe").click();
    await page.locator(".sidebar-closed").waitFor();
    await tool("Watchlist einblenden").click();
  }
});
