const test = require("node:test");
const assert = require("node:assert/strict");
const { offlinePage, mount } = require("./offline.cjs");

async function setup(t, watchlist) {
  const page = await offlinePage(t);
  page.setDefaultTimeout(4500);
  await page.route("https://symbols.invalid/", route =>
    route.fulfill({ contentType: "text/html", body: "<!doctype html>" }));
  await page.goto("https://symbols.invalid/");
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  t.after(() => assert.deepEqual(errors, []));
  await mount(page, `
    import {createRoot} from "react-dom/client";
    import {useState} from "react";
    import {defaults} from "@tapebell/contracts";
    import {SearchPage} from "./apps/web/src/market/SearchPage";
    window.reads = [];
    window.writes = [];
    window.commits = [];
    const hit = exchange => ({symbol:"ABC", name:"ABC " + exchange, exchange,
      currency:exchange === "London" ? "GBP" : "USD",source:"yfinance",assetClass:"EQUITY"});
    window.fetch = async (path, init) => {
      const {pathname,searchParams} = new URL(path,"https://offline.invalid");
      const symbol = searchParams.get("symbol");
      if ((pathname.endsWith("search") || pathname.endsWith("meta")) && searchParams.get("preview") !== "1")
        return Response.json({error:"preview_required"}, {status:400});
      if (init.method === "POST") {
        const record = JSON.parse(init.body);
        window.writes.push({path,record});
        if (window.reject) return Response.json({error:"unavailable"}, {status:503});
        if (window.pause) await new Promise(resolve => window.saved = resolve);
        return Response.json({instrument:{...record,instrumentId:record.exchange+":"+record.symbol,selectedAt:Date.now()}});
      }
      if (pathname.endsWith("instruments"))
        return Response.json({instruments:[{...hit("Berlin"),instrumentId:"Berlin:ABC",selectedAt:1000,provider:"alpaca"}]});
      if (pathname.endsWith("search") && searchParams.get("q") === "dual")
        return Response.json({results:["XLON", "XNYS", null].map(exchangeCode => ({
          ...hit("ABC"),exchange:exchangeCode ? "Market" : null,exchangeCode,currency:null,
        }))});
      if (pathname.endsWith("search"))
        return Response.json({results:[hit("London"),hit("Nasdaq")]});
      if (pathname.endsWith("meta")) {
        window.reads.push(symbol);
        if (symbol === "SLOW") await new Promise(resolve => window.resume = resolve);
        if (symbol === "FAIL") return Response.json({error:"unavailable"}, {status:503});
        return Response.json({symbol,exchange:"NYSE",provider:"alpaca",currency:"USD",name:"Quote "+symbol,
          fetchedAt:Date.now(),missing:[]});
      }
      return Response.json({}, {status:503});
    };
    function App() {
      const [p,setP] = useState({...defaults,watchlist:${JSON.stringify(watchlist)}});
      window.list = p.watchlist;
      return <SearchPage p={p} symbol="" commit={async next => {
        if (window.failLocal) throw new Error("local quota");
        window.commits.push(next.watchlist); setP(next); return true;
      }}/>;
    }
    createRoot(document.querySelector("main")).render(<App/>);
  `, ["style.css", "market/market.css"], [{
    name: "no-chart-storage",
    setup(build) {
      build.onLoad({filter: /\/market\/storage\.ts$/}, () => ({
        contents: `export const loadLocalWorkspace = async () => null,
          saveLocalWorkspace = async () => {}, saveConflictCopy = async () => {},
          readCachedSeries = async () => null, cacheSeries = async () => {};`,
      }));
    },
  }]);
  await page.locator(".market-detail-head").getByText("Quote " + watchlist[0]).waitFor();
  return page;
}

test("D03: failed local addition and rejected direct check cannot publish new state", async (t) => {
  const page = await setup(t, ["NVDA"]);
  const input = page.getByLabel("Symbol exakt eingeben");
  const add = page.getByRole("button", {name:"Zur Watchlist",exact:true});
  await page.evaluate(() => window.failLocal = true);
  await input.fill("NEW");
  await input.press("Enter");
  await add.click();
  await page.getByText(/Lokales Speichern der Watchlist fehlgeschlagen/).waitFor();
  await input.fill("FAIL");
  await input.press("Enter");
  await page.getByText(/Prüfung für FAIL fehlgeschlagen/).waitFor();
  assert.ok(await page.getByRole("button", {name:"Zuordnung auf Server speichern"}).isDisabled());
  assert.ok(await add.isDisabled());
  assert.deepEqual(await page.evaluate(() => [window.list,window.commits,window.writes]), [["NVDA"],[],[]]);
});

for (const size of [2, 100]) {
  test(`D03: click and Enter validate a single ticker independently of ${size} watchlist entries`, async (t) => {
    const list = ["NVDA", ...Array.from({length:size - 1}, (_,i) => "T" + i)];
    const page = await setup(t, list);
    const input = page.getByLabel("Symbol exakt eingeben");
    const expected = ["NVDA"];
    for (const submit of [
      () => page.getByRole("button", {name:"Prüfen", exact:true}).click(),
      () => input.press("Enter"),
    ]) {
      await input.fill("??");
      await submit();
      assert.equal(await input.getAttribute("aria-invalid"), "true");
      const error = page.locator("#" + await input.getAttribute("aria-describedby"));
      assert.match(await error.innerText(), /Tickerformat/);
      assert.equal(await page.locator(".market-detail-head").count(), 0);
      assert.deepEqual(await page.evaluate(() => window.reads), expected);
      for (const ticker of ["NVDA", "MSFT"]) {
        await input.fill(ticker.toLowerCase());
        await submit();
        await page.getByText(new RegExp(ticker + ": Instrumentdaten abgerufen")).waitFor();
        assert.equal(await input.getAttribute("aria-invalid"), "false");
        expected.push(ticker);
        assert.deepEqual(await page.evaluate(() => window.reads), expected);
        if (ticker === "NVDA") {
          assert.ok(await page.getByRole("button", {name:"In Watchlist", exact:true}).isDisabled());
          assert.match(await page.locator(".market-manual").innerText(), /Bereits in der aktiven Watchlist/);
        }
      }
    }
    assert.deepEqual(await page.evaluate(() => [window.list,window.commits,window.writes]), [list,[],[]]);
    const add = page.getByRole("button", {name:"Zur Watchlist",exact:true});
    await add.press("Enter");
    if (size === 100) {
      const notice = page.getByRole("alert").filter({hasText:/Watchlist ist voll/});
      await notice.waitFor();
      assert.equal(await add.getAttribute("aria-describedby"), await notice.getAttribute("id"));
      assert.match(await notice.innerText(), /MSFT:.*100 Symbole/);
      await input.fill("??");
      assert.equal(await notice.count(), 0);
      await input.press("Enter");
      assert.equal(await input.getAttribute("aria-invalid"), "true");
      assert.deepEqual(await page.evaluate(() => window.list), list);
      assert.deepEqual(await page.evaluate(() => window.commits), []);
    } else {
      await page.getByText(/lokalen Watchlist hinzugefügt/).waitFor();
      assert.deepEqual(await page.evaluate(() => window.commits), [[...list,"MSFT"]]);
    }
    assert.deepEqual(await page.evaluate(() => window.writes), []);
  });
}

test("D03: previews, confirmed server assignments and ticker-only additions stay separate", async (t) => {
  const page = await setup(t, ["NVDA"]);
  const input = page.getByLabel("Symbol exakt eingeben");
  const button = name => page.getByRole("button", {name,exact:true});
  const save = button("Zuordnung auf Server speichern");
  const last = page.getByText(/Zuletzt auf dem Server bestätigt/);
  await input.fill("SLOW");
  await input.press("Enter");
  await page.waitForFunction(() => !!window.resume);
  await page.getByLabel("Symbol suchen").fill("abc");
  const london = page.getByRole("option", {name:/London/});
  const nasdaq = page.getByRole("option", {name:/Nasdaq/});
  await london.click();
  await page.evaluate(() => window.resume());
  await page.getByText(/Alpaca · NYSE/).waitFor();
  assert.equal(await page.locator(".market-result-selected").count(), 1);
  assert.match(await last.innerText(), /Berlin/);
  assert.match(await page.locator(".market-detail-head").innerText(), /ABC London/);
  await button("Vorschau schließen").click();
  await nasdaq.click();
  await london.click();
  assert.deepEqual(await page.evaluate(() => [window.writes,window.commits]), [[],[]]);
  await page.evaluate(() => window.pause = true);
  await save.click();
  await page.waitForFunction(() => !!window.saved);
  await nasdaq.click();
  assert.ok(await save.isDisabled());
  await page.getByText(/London: Speichere Zuordnung/).waitFor();
  await page.evaluate(() => { window.saved(); window.pause = false; window.reject = true; });
  await page.getByText(/London: Zuordnung auf dem Server gespeichert/).waitFor();
  assert.match(await last.innerText(), /London · GBP/);
  assert.match(await page.locator(".market-detail-head").innerText(), /ABC Nasdaq/);
  await save.click();
  await page.getByText(/Nasdaq: Speichern der Zuordnung fehlgeschlagen/).waitFor();
  assert.match(await last.innerText(), /London · GBP/);
  assert.doesNotMatch(await page.locator(".market-table tbody").innerText(), /Nasdaq/);
  await input.fill("ABC");
  await input.press("Enter");
  await page.getByText(/ABC: Instrumentdaten abgerufen/).waitFor();
  assert.match(await page.locator(".market-detail-head").innerText(), /Quote ABC/);
  assert.match(await last.innerText(), /London · GBP/);
  await page.evaluate(() => window.reject = false);
  await save.click();
  await page.getByText(/NYSE: Zuordnung auf dem Server gespeichert/).waitFor();
  assert.match(await last.innerText(), /NYSE · USD/);
  assert.deepEqual(await page.evaluate(() => window.commits), []);
  await page.locator(".market-result").filter({hasText:"London"}).getByRole("button", {name:/Zur Watchlist/}).click();
  await page.getByText(/lokalen Watchlist hinzugefügt/).waitFor();
  assert.deepEqual(await page.evaluate(() => window.commits), [["NVDA","ABC"]]);
  assert.deepEqual(await page.evaluate(() => window.writes.map(({path,record:r}) =>
    [path,r.symbol,r.exchange,r.source])), [
    ["/api/market/instruments","ABC","London","search"],
    ["/api/market/instruments","ABC","Nasdaq","search"],
    ["/api/market/instruments","ABC","NYSE","manual"],
  ]);
});

test("D03: same venue labels use the selected exchange code and never borrow quote data", async t => {
  const page = await setup(t, ["NVDA"]);
  const save = page.getByRole("button", {name:"Zuordnung auf Server speichern"});
  await page.getByLabel("Symbol suchen").fill("dual");
  await page.getByRole("option", {name:/XLON/}).click();
  await page.getByText(/Alpaca · NYSE/).waitFor();
  await save.click();
  await page.getByText(/XLON: Zuordnung auf dem Server gespeichert/).waitFor();
  await page.getByRole("option", {name:/XNYS/}).click();
  assert.equal(await page.locator(".market-result-selected").count(), 1);
  await save.click();
  await page.getByText(/XNYS: Zuordnung auf dem Server gespeichert/).waitFor();
  await page.getByRole("option", {name:/Handelsplatz unbekannt/}).click();
  await page.getByText(/Alpaca · NYSE/).waitFor();
  assert.ok(await save.isDisabled());
  assert.deepEqual(await page.evaluate(() => window.writes.map(({record}) =>
    [record.exchange, record.currency])), [["XLON",null],["XNYS",null]]);
  assert.deepEqual(await page.evaluate(() => window.commits), []);
});
