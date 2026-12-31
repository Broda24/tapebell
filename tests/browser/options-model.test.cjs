const test = require("node:test");
const assert = require("node:assert/strict");
const { offlinePage, mount } = require("./offline.cjs");

const first = "2027-01-15", second = "2027-02-19";
async function options(t) {
  const page = await offlinePage(t);
  page.setDefaultTimeout(3500);
  await page.setViewportSize({ width: 1280, height: 800 });
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  t.after(() => assert.deepEqual(errors, []));
  await page.route("https://options.invalid/", route =>
    route.fulfill({ contentType: "text/html", body: "<!doctype html>" }));
  await page.goto("https://options.invalid/");
  await mount(page, `
    import {createRoot} from "react-dom/client";
    import {defaults} from "@tapebell/contracts";
    import {InsightsOptions} from "./apps/web/src/insights/Options";
    const dates = ${JSON.stringify([first, second])};
    window.calls = [];
    window.fetch = async (path, opts) => {
      const {pathname,searchParams:q} = new URL(path, location.href);
      const symbol = q.get("symbol"), expiration = q.get("expiration") || dates[0];
      window.calls.push({symbol, expiration:q.get("expiration"), pathname, method:opts.method});
      const mode = window.mode;
      // Intentionally ignore AbortSignal: late replies must be harmless.
      if (mode === "hold") await new Promise(resolve => window.release = resolve);
      if (mode === "fail") return Response.json({}, {status:503});
      const contracts = type => Array.from({length:31}, (_,i) => {
        const strike = 85+i;
        const missing = strike === 99 || (mode === "missing" && type === "put");
        return {type,strike,expiration,contractSymbol:symbol+expiration+type+strike,
          currency:"USD", multiplier:100, bid:missing?null:1, ask:missing?null:mode==="fresh"?4:2,
          mark:missing?null:1.5,openInterest:10,volume:2,impliedVolatility:null,
          inTheMoney:null,last:null,delta:null,gamma:null,theta:null,vega:null,rho:null};
      });
      const chain = {expiration, calls:contracts("call"), puts:contracts("put"),
        source:"Test",asOf:null,delayed:true,feed:"Test"};
      if (mode === "mixed") chain.calls[0].expiration = "2028-05-01";
      if (mode === "wrong") chain.expiration = dates[0];
      if (mode === "invalid") chain.puts[0].multiplier = 0;
      if (mode === "adjusted") chain.calls.find(c=>c.strike===100).multiplier = 10;
      return Response.json({symbol,expirations:dates.map(date=>({date,daysToExpiry:5})),
        underlying:{symbol,price:100,previousClose:99,change:1,changePercent:1,
          currency:"USD",time:null,bid:null,ask:null,source:"Test",delayed:true,feed:"Test"},
        gaps:[],chain:mode==="empty"?null:chain});
    };
    const root = createRoot(document.querySelector("main"));
    window.renderOptions = (symbol, key=1) => root.render(<InsightsOptions key={key}
      p={{...defaults, locale:"de-DE",watchlist:["AAA","BBB"]}} symbol={symbol} />);
    window.renderOptions("AAA");
  `, ["style.css","insights/insights.css"], [{name:"chart-stub",setup(build) {
    build.onResolve({filter:/^\.\/charts$/}, () => ({path:"charts",namespace:"fixture"}));
    build.onLoad({filter:/.*/,namespace:"fixture"}, () => ({
      contents:"export const CHART_COLORS={}, EChart=()=>null"
    }));
  }}]);
  await page.locator(".insights-chain-card").waitFor();
  return page;
}

const button = (parent, name) => parent.getByRole("button",{name,exact:true});

test("D27: visible local Long/Short feedback, repeated leg, undo, focus and ATM templates", async t => {
  const page = await options(t);
  const chain = page.locator(".insights-chain-card");
  const strategy = page.locator(".insights-scenario-card");
  const feedback = chain.getByRole("status");
  const scroll = chain.locator(".insights-chain-scroll");
  const pos = () => scroll.evaluate(el => [el.scrollTop, el.scrollLeft, window.scrollY]);
  for (const side of ["Long","Short"])
    assert.ok(await button(chain, `${side} hinzufügen: Call 99`).isDisabled());
  const strike = chain.locator(".insights-chain-strike button").filter({hasText:"100,00"});
  await strike.click();
  const long = button(chain,"Long hinzufügen: Call 100");
  await long.scrollIntoViewIfNeeded();
  const before = await pos();
  await long.click();
  assert.match(await feedback.innerText(), /1 Leg .*1 × Long Call 100,00/);
  const box = await feedback.boundingBox();
  assert.ok(box.y >= 0 && box.y+box.height <= 800, JSON.stringify(box));
  assert.deepEqual(await pos(), before);
  await long.click();
  assert.match(await feedback.innerText(), /1 Leg .*2 × Long Call 100,00/);
  assert.equal(await strike.getAttribute("aria-expanded"), "true");
  await button(chain,"Rückgängig").click();
  assert.equal(await page.getByLabel("Menge call 100").inputValue(), "1");
  await chain.getByRole("button",{name:/^Puts/}).click();
  await button(chain,"Short hinzufügen: Put 100").click();
  assert.match(await feedback.innerText(), /2 Legs .*1 × Short Put 100,00/);
  await button(chain,"Zur Strategie").click();
  assert.ok(await strategy.evaluate(el => document.activeElement===el && el.getBoundingClientRect().top<800));
  for (const name of ["Long Call ATM","Long Put ATM","Straddle ATM"]) {
    await button(strategy,name).click();
    assert.equal(await strategy.locator(".insights-legs-table tbody tr").count(), name==="Straddle ATM"?2:1);
    assert.match(await strategy.innerText(), /Break-even/);
    await button(strategy,"Rückgängig").click();
    assert.match(await strategy.locator(".insights-legs-table tbody").innerText(), /Short/);
  }
  assert.equal(await page.evaluate(()=>calls.length),1);
});

test("D27: staged switches, failed/aborted and late replies, isolated drafts and current prices", async t => {
  const page = await options(t);
  const expiry = page.getByLabel("Verfallsdatum wählen");
  const target = page.getByLabel("Zielkurs für Szenario");
  const strategy = page.locator(".insights-scenario-card");
  const rows = strategy.locator(".insights-legs-table tbody tr");
  const load = async mode => {
    await page.evaluate(m=>window.mode=m,mode);
    await button(page,"Laden").click();
    if (mode !== "hold") await page.locator(".insights-loading").waitFor({state:"detached"});
  };
  await button(strategy,"Straddle ATM").click();
  await target.fill("125");
  await expiry.selectOption(second);
  assert.equal(await page.evaluate(()=>calls.length),1);
  await button(page,"Abbrechen").click();
  assert.equal(await expiry.inputValue(),first);
  await expiry.selectOption(second);
  for (const mode of ["fail","wrong","mixed","empty","invalid"]) {
    await load(mode);
    await page.locator(".insights-error").waitFor();
    assert.equal(await rows.count(),2);
    assert.equal(await target.inputValue(),"125");
    assert.match(await rows.first().innerText(),/15\.01\.2027/);
  }
  await load("hold");
  await page.waitForFunction(()=>!!window.release);
  await button(page,"Abbrechen").click();
  assert.equal(await expiry.inputValue(),first);
  await load("fresh");
  assert.equal(await page.evaluate(()=>calls.at(-1).expiration), first);
  assert.match(await rows.first().innerText(),/4,00/);
  await page.evaluate(()=>window.release());
  await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
  assert.equal(await expiry.inputValue(),first);
  assert.equal(await target.inputValue(),"125");
  await expiry.selectOption(second);
  await load("ok");
  assert.equal(await rows.count(),0);
  await button(strategy,"Long Put ATM").click();
  assert.equal(await target.inputValue(),"");
  await target.fill("80");
  await load("missing");
  assert.match(await strategy.innerText(),/Berechnung ausgesetzt/);
  assert.equal(await strategy.locator(".insights-scenario-summary").count(),0);
  await load("ok");
  assert.equal(await target.inputValue(),"80");
  assert.match(await rows.first().innerText(),/19\.02\.2027/);
  await page.getByLabel("Symbol aus Watchlist wählen").selectOption("BBB");
  assert.equal(await target.inputValue(),"80");
  await load("ok");
  assert.equal(await rows.count(),0);
  await button(strategy,"Long Call ATM").click();
  await target.fill("71");
  await page.getByLabel("Symbol für Optionsanalyse").fill("AAA");
  await load("ok");
  assert.equal(await rows.count(),2);
  assert.equal(await target.inputValue(),"125");
  await expiry.selectOption(second);
  await load("ok");
  assert.equal(await rows.count(),1);
  assert.equal(await target.inputValue(),"80");
  await page.evaluate(()=>window.renderOptions("BBB"));
  await strategy.getByText(/BBB/).waitFor();
  assert.equal(await target.inputValue(),"71");
  await page.evaluate(()=>window.renderOptions("AAA",2));
  await strategy.getByText(/AAA/).waitFor();
  assert.equal(await target.inputValue(),"125");
  assert.ok(await page.evaluate(()=>calls.every(c=>c.method==="GET" && c.pathname==="/api/insights/options")));
});

test("D27: a new symbol with an empty first chain still offers other dates", async t => {
  const page = await options(t);
  const expiry = page.getByLabel("Verfallsdatum wählen");
  const strategy = page.locator(".insights-scenario-card");
  await button(strategy,"Long Call ATM").click();
  await page.getByLabel("Symbol aus Watchlist wählen").selectOption("BBB");
  await page.evaluate(() => window.mode = "empty");
  await button(page,"Laden").click();
  await page.locator(".insights-error").waitFor();
  assert.match(await strategy.innerText(), /AAA/);
  assert.equal(await page.getByLabel("Menge call 100").inputValue(), "1");
  await expiry.selectOption(second);
  await page.evaluate(() => window.mode = "ok");
  await button(page,"Laden").click();
  await strategy.getByText(/BBB/).waitFor();
  assert.equal(await expiry.inputValue(), second);
  assert.equal(await strategy.locator(".insights-legs-table").count(), 0);
  await page.getByLabel("Symbol aus Watchlist wählen").selectOption("AAA");
  await button(page,"Laden").click();
  assert.equal(await page.getByLabel("Menge call 100").inputValue(), "1");
});

test("D27: edits during a pending switch stay with the visible chain even without tab storage", async t => {
  const page = await options(t);
  const expiry = page.getByLabel("Verfallsdatum wählen");
  const target = page.getByLabel("Zielkurs für Szenario");
  const strategy = page.locator(".insights-scenario-card");
  const qty = page.getByLabel("Menge call 100");
  await page.evaluate(() => {
    Storage.prototype.setItem = () => { throw new DOMException("Full", "QuotaExceededError"); };
    window.mode = "hold";
  });
  await button(strategy,"Long Call ATM").click();
  await page.getByRole("alert").filter({hasText:"Tabspeicher"}).waitFor();
  await expiry.selectOption(second);
  await button(page,"Laden").click();
  await page.waitForFunction(() => !!window.release);
  await target.fill("123");
  await qty.fill("3");
  await page.evaluate(() => {window.mode = "ok"; window.release();});
  await strategy.getByText(/Noch keine Strategie/).waitFor();
  assert.equal(await qty.count(),0);
  await expiry.selectOption(first);
  await button(page,"Laden").click();
  assert.equal(await qty.inputValue(),"3");
  assert.equal(await target.inputValue(),"123");
  await page.evaluate(() => window.mode = "adjusted");
  await button(page,"Laden").click();
  await strategy.getByText(/Berechnung ausgesetzt/).waitFor();
  assert.equal(await strategy.locator(".insights-scenario-summary").count(),0);
  await page.evaluate(() => window.mode = "ok");
  await button(page,"Laden").click();
  assert.equal(await qty.inputValue(),"3");
  assert.equal(await target.inputValue(),"123");
});
