const test = require("node:test");
const assert = require("node:assert/strict");
const { offlinePage, mount } = require("./offline.cjs");

test("D21: only the latest symbol, interval and provider may publish status or events", async (t) => {
  const page = await offlinePage(t);
  page.setDefaultTimeout(4000);
  await mount(page, `
    import {createRoot} from "react-dom/client";
    import {defaults} from "@tapebell/contracts";
    import {RoutingPage} from "./apps/web/src/market/RoutingPage";
    window.checks = [];
    window.logs = [];
    window.logSignals = [];
    window.writes = [];
    // Deliberately ignore abort to exercise late resolutions and rejections.
    window.fetch = async (path, init) => {
      const {pathname,searchParams} = new URL(path,"https://offline.invalid");
      const {symbol,interval,provider} = Object.fromEntries(searchParams);
      if (init.method === "POST") {
        window.writes.push(JSON.parse(init.body));
        return Response.json({});
      }
      if (pathname.endsWith("feed-events")) {
        window.logSignals.push(init.signal);
        return new Promise(resolve =>
        window.logs.push(() => resolve(Response.json({events:[{
          id:symbol,symbol,kind:"probe",detail:"Log " + symbol,occurredAt:Date.now()
        }]}))));
      }
      return new Promise(resolve => window.checks.push((extra = {}, status = 200) =>
        resolve(Response.json({
          symbol, interval, provider:provider || "alpaca", status:"ok",
          routeReason:"auto_us_alpaca", gaps:[], firstBarTime:null,lastBarTime:null,
          lastFetchAt:Date.now(),ageMs:null,
          providers:{alpaca:{configured:true,enabled:true},yfinance:{configured:true,enabled:true}},
          ...extra
        }, {status}))));
    };
    const root = createRoot(document.querySelector("main"));
    window.route = symbol => root.render(<RoutingPage symbol={symbol} p={defaults}/>);
    window.route("NVDA");
  `, ["style.css", "market/market.css", "market/routing.css"]);
  const finish = async (index, extra, status) => {
    await page.waitForFunction(i => !!window.checks[i], index);
    await page.evaluate(([i, extra, status]) => window.checks[i](extra, status), [index, extra, status]);
  };
  const field = page.getByLabel("Symbol", { exact: true });
  const form = page.locator(".routing-connection");
  const summary = form.getByRole("status");
  const grid = page.locator(".routing-grid");
  await finish(0);
  await grid.getByText("Daten verfügbar").waitFor();
  await page.waitForFunction(() => window.logs.length === 1);
  assert.match(await summary.innerText(), /NVDA · 1 Tag · Automatisch → alpaca/);
  await field.fill("tsla");
  assert.ok(await page.evaluate(() => window.logSignals[0].aborted));
  for (const control of [field, ...await form.getByRole("combobox").all()])
    assert.equal(await control.getAttribute("aria-describedby"), await summary.getAttribute("id"));
  assert.match(await summary.innerText(), /Noch nicht geprüft: TSLA/);
  assert.equal(await grid.count(), 0);
  await form.getByText("Status prüfen", { exact:true }).click();
  await page.getByLabel("Intervall", { exact:true }).selectOption("15");
  await page.getByLabel("Datenquellen-Wahl").selectOption("yfinance");
  await field.fill("AMD");
  await field.press("Enter");
  await field.press("Enter");
  assert.equal(await page.evaluate(() => window.checks.length), 5);
  await finish(1);
  await finish(2, {reason:"upstream_timeout"}, 503);
  assert.match(await summary.innerText(), /Prüfung läuft: AMD · 15 Minuten · yfinance/);
  assert.equal(await grid.count(), 0);
  await finish(4, {routeReason:"new_reason"});
  await grid.getByText("Daten verfügbar").waitFor();
  await finish(3, {status:"error",reason:"companion_timeout"});
  await page.waitForFunction(() => window.logs.length === 2);
  await page.evaluate(() => { window.logs[1](); window.logs[0](); });
  await page.getByText("Log AMD").waitFor();
  assert.doesNotMatch(await page.locator("main").innerText(), /Log NVDA|TSLA/);
  assert.match(await summary.innerText(), /Geprüft: AMD · 15 Minuten · yfinance/);
  assert.match(await grid.locator(".routing-tech", {hasText:"new_reason"}).innerText(), /Routencode/);
  await field.press("Enter");
  assert.equal(await grid.count(), 0);
  await finish(5, {reason:"upstream_timeout"}, 503);
  await form.getByRole("alert").waitFor();
  assert.match(await form.getByRole("alert").innerText(), /Zeitüberschreitung/);
  assert.equal(await form.locator(".routing-tech").innerText(), "Diagnosecode: upstream_timeout");
  assert.equal(await grid.count(), 0);
  await page.evaluate(() => window.route("MSFT"));
  await finish(6, {status:"error",reason:"provider_unknown"});
  await grid.getByText("Fehler", {exact:true}).waitFor();
  assert.match(await summary.innerText(), /fehlgeschlagen: MSFT/);
  assert.equal(await grid.locator(".market-pill-ok, .routing-list-row.is-active").count(), 0);
  assert.equal(await grid.locator(".routing-feed-card .routing-tech").innerText(), "Diagnosecode: provider_unknown");
  assert.doesNotMatch(await grid.innerText(), /keine erkannt|Daten verfügbar/);
  assert.deepEqual(await page.evaluate(() => window.writes), []);
  await field.press("Enter");
  await finish(7, {provider:"alpaca"});
  await form.getByText(/Antwort passt nicht/).waitFor();
  assert.equal(await grid.count(), 0);
  for (const [index, response] of [
    [8, {symbol:"NVDA"}], [9, {interval:"D"}], [10, {providers:null}],
  ]) {
    await field.press("Enter");
    await finish(index, response);
    await form.getByText(/Antwort passt nicht/).waitFor();
    assert.equal(await grid.count(), 0);
  }
  assert.deepEqual(await page.evaluate(() => window.writes), []);
});
