const test = require("node:test");
const assert = require("node:assert/strict");
const { offlinePage, mount } = require("./offline.cjs");

const storage = "tapebell:dashboard:visibility:v1";
const card = (page, name) => page.locator(".dh-card").filter({
  has: page.getByRole("heading", { name, exact: true }),
});

async function dashboard(t, mode, hidden = {}) {
  const page = await offlinePage(t);
  page.setDefaultTimeout(6000);
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  t.after(() => assert.deepEqual(errors, []));
  await page.route("https://dashboard.invalid/", route =>
    route.fulfill({ contentType: "text/html", body: "<!doctype html>" }));
  await page.goto("https://dashboard.invalid/");
  await mount(page, `
    import {createRoot} from "react-dom/client";
    import {defaults} from "@tapebell/contracts";
    import {DashboardHome} from "./apps/web/src/insights/DashboardHome";
    localStorage.setItem("${storage}", JSON.stringify({options:false,opportunities:false,...${JSON.stringify(hidden)}}));
    const root = createRoot(document.querySelector("main"));
    const time = Date.now();
    const portfolio = {positions:[],value:null,day:null,missing:[],notes:[],currency:"EUR"};
    const base = {sources:[], gaps:[], generatedAt:time};
    window.periods = [];
    window.hold = {};
    window.fetch = async path => {
      const {pathname,searchParams} = new URL(path, location.href);
      const name = pathname.split("/").pop();
      const period = searchParams.get("period");
      const mode = window.mode;
      if (name === "market") window.periods.push(period);
      if (mode === "hold") await new Promise(resolve => window.hold[period || name] = resolve);
      if (mode === "http") return Response.json({}, {status:503});
      const absent = mode === "missing";
      const failed = mode === "failed";
      const partial = mode === "partial";
      const covered = !absent && !failed;
      if (name === "options-activity") return Response.json({...base,items:[],
        successfulSymbols:mode==="failedOptions"?[]:["ABC"],
        gaps:mode==="failedOptions" || mode==="partialOptions" ?
          [{area:"options",code:"unavailable",message:"Put-Tabelle fehlt.",symbols:["ABC"]}]:[]});
      const source = {name:"Testquelle",configured:!absent,ok:covered,asOf:covered ? time : null};
      const gaps = area => absent || failed || partial ? [{
        area,code:absent ? "unconfigured" : failed ? "timeout" : "omitted", message:"INSIGHTS_FIXTURE"
      }] : [];
      if (name === "summary") return Response.json(portfolio);
      if (name === "dashboard") return Response.json({...base,portfolio,watchlist:[],indices:[],
        today:{orders:[],risks:[],alerts:[],feedFailures:[]},
        sources:[{...source,configured:true,ok:true,asOf:time,role:"Earnings-Termine"}],
        earnings:[], marketEarnings:mode === "unknown" ? undefined : {
          ...source, source:absent ? "Earnings heute" : source.name, events:[],
          gaps:mode === "mixedEarnings"
            ? [{area:"earnings",code:"unavailable",message:"HTTP 503"}] : gaps("earnings"),
        }});
      if (name === "news") {
        const personal = !searchParams.has("scope");
        const items = (personal && absent) || partial ? [{id:"1",title:"Testmeldung",symbols:["ABC"],
          publishedAt:time,source:"Test",relevance:{watchlist:true}}] : [];
        return Response.json({...base,source:items.length ? {...source,configured:true,ok:true} : source,
          items,gaps:personal && absent ? [] : gaps("news")});
      }
      if (name === "calendar") return Response.json({...base, events:[],
        sources:[{role:"Zinskurve",configured:false,ok:false},{...source,role:"Makrokalender"}],
        gaps:[{area:"yield",code:"unconfigured",message:"Zinskurve"},...gaps("calendar")]});
      if (name === "market") {
        const changes = {"1D":1,"1W":5,"1M":21};
        const cells = ["ABC","XYZ","FLAT"].map((symbol,i) => ({
          symbol,time,price:100,
          volume:mode === "noVolume" || (mode === "mixedVolume" && i === 2) ? null : i ? 200000 : 10000000,
          currency:"EUR",source:"Test",
          changePercent:mode === "unpriced" ? null : changes[period]*(1-i),dailyChangePercent:1-i,
        }));
        const populated = covered && mode !== "empty";
        const watch = mode === "watch";
        return Response.json({...base,indices:[],period:mode === "wrong" ? "1M" : period,
          universe:{configured:!absent,total:3,totalKnown:mode!=="unknownSize",covered:populated ? 3 : 0,complete:populated && mode!=="unknownSize"},
          sectors:populated ? [{sector:"Test",averageChangePercent:0,cells}] : [],
          gaps:gaps("universe"),
          sentiment:{basis:watch ? "watchlist" : "market",score:0,
            label:(watch ? "Stimmung meiner Liste" : "Marktstimmung")+": neutral",
            components:{indices:{available:!watch},volatility:{available:!watch},
              breadth:{available:populated && !watch,advancers:1,decliners:1,unchanged:1,total:3,coverage:1}}}});
      }
      return Response.json({}, {status:503});
    };
    let revision = 0;
    window.show = mode => {
      window.mode = mode;
      root.render(<DashboardHome key={++revision} p={{...defaults,watchlist:["ABC"]}} go={s=>window.target=s}/>);
    };
    window.show(${JSON.stringify(mode)});
  `, ["style.css","insights/insights.css","insights/dashboardHome.css"]);
  return page;
}

test("D00: unknown totals and failed option requests are not reported as full coverage or zero hits", async t => {
  const page = await dashboard(t, "unknownSize", {options:true});
  const heat = card(page,"Sektor-Heatmap");
  await heat.getByText(/3 Titel mit Daten, Gesamtzahl unbekannt/).waitFor();
  assert.doesNotMatch(await heat.innerText(), /3\/3/);
  const options = card(page,"Optionsaktivität (geschätzt)");
  await options.getByText(/Keine Treffer für die geprüften Basiswerte: ABC/).waitFor();
  assert.doesNotMatch(await options.innerText(), /Abdeckung unvollständig/);
  await page.evaluate(()=>window.show("partialOptions"));
  await options.getByText(/Keine Treffer für die geprüften Basiswerte: ABC\. Abdeckung unvollständig/).waitFor();
  await page.evaluate(()=>window.show("failedOptions"));
  await options.getByText(/Keine Optionskette konnte geprüft werden/).waitFor();
  assert.doesNotMatch(await options.innerText(), /keine Treffer/i);
});

test("D00: period, scale, accessible description and weighting follow only matching data", async t => {
  const page = await dashboard(t, "full");
  const heat = card(page, "Sektor-Heatmap");
  const period = heat.getByTitle(/Zeitraum wechseln/);
  const tile = heat.locator(".dh-heat-tile").first();
  await tile.waitFor();
  for (const [label, change, value] of [
    ["1 Tag","Tagesveränderung",1], ["1 Woche","Wochenveränderung",5], ["1 Monat","Monatsveränderung",21],
  ]) {
    if (value !== 1) await period.click();
    await heat.getByRole("group", {name:`Sektor-Heatmap · ${label}`}).waitFor();
    assert.match(await tile.innerText(), new RegExp("\\+" + value + ",00 %"));
    assert.match(await tile.getAttribute("aria-description"), new RegExp(change));
    assert.match(await heat.locator(".dh-heat-legend").innerText(), new RegExp(`${change} · ${label}`));
    await heat.getByRole("button", {name:"Heatmap vergrößern"}).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByText(`Sektor-Heatmap · ${label} · Volumen`, {exact:true}).waitFor();
    assert.match(await dialog.locator(".dh-heat-legend").innerText(), new RegExp(change));
    await page.keyboard.press("Escape");
  }
  assert.ok(await tile.evaluate(el => Number(el.style.flexGrow) > 1));
  await heat.getByRole("button", {name:"Gewichtung: Volumen"}).click();
  await heat.getByRole("button", {name:"Gewichtung: Gleich gewichtet"}).waitFor();
  assert.equal(await tile.evaluate(el => el.style.flexGrow), "1");
  for (const width of [1440, 1100, 390, 320]) {
    await page.setViewportSize({width,height:900});
    assert.ok(await heat.evaluate(el => el.scrollWidth <= el.clientWidth + 1), `heat overflow at ${width}`);
  }
  await page.evaluate(() => window.mode = "hold");
  await period.click();
  await page.waitForFunction(() => window.hold["1D"] !== undefined);
  assert.equal(await heat.locator(".dh-heat-legend,.dh-heat-tile").count(), 0);
  await page.evaluate(() => window.mode = "full");
  await period.click();
  await heat.getByText(/Wochenveränderung/).waitFor();
  await page.evaluate(() => window.hold["1D"]());
  assert.match(await heat.innerText(), /Wochenveränderung/);
  await page.evaluate(() => window.show("wrong"));
  await heat.getByRole("alert").waitFor();
  assert.equal(await heat.locator(".dh-heat-legend,.dh-heat-tile").count(), 0);
  await page.evaluate(() => window.show("noVolume"));
  const fallback = heat.getByRole("button", {name:"Gewichtung: Gleich gewichtet"});
  await fallback.waitFor();
  assert.ok(await fallback.isDisabled());
  assert.equal(await tile.evaluate(el => el.style.flexGrow), "1");
});

test("D00: empty periods have no scale or enlargement; daily movers remain independent", async t => {
  const page = await dashboard(t, "empty");
  const heat = card(page, "Sektor-Heatmap");
  for (const label of ["1 Tag", "1 Woche", "1 Monat"]) {
    await heat.getByText(`Keine auswertbaren Sektordaten für ${label}.`).waitFor();
    assert.equal(await heat.locator(".dh-heat-legend,.dh-heat").count(), 0);
    assert.equal(await heat.getByRole("button").count(), 1);
    assert.ok((await heat.boundingBox()).height < 180);
    if (label !== "1 Monat") await heat.getByRole("button").click();
  }
  assert.deepEqual(await page.evaluate(() => window.periods), ["1D","1W","1M"]);
  await page.evaluate(() => window.show("unpriced"));
  await card(page, "Gewinner").getByRole("button", {name:"Chart für ABC öffnen"}).waitFor();
  assert.equal(await heat.locator(".dh-heat-legend").count(), 0);
  assert.equal(await card(page,"Verlierer").locator("tbody tr").count(), 1);
});

test("D00: high volumes widen tiles visibly, with a readable fallback for missing volume", async t => {
  const page = await dashboard(t, "full");
  await page.setViewportSize({ width: 1440, height: 900 });
  const heat = card(page, "Sektor-Heatmap");
  const widths = async group => {
    const tiles = group.locator(".dh-heat-tile");
    await tiles.nth(2).waitFor();
    return tiles.evaluateAll(els => els.map(el => el.getBoundingClientRect().width));
  };
  const [big, small, same] = await widths(heat);
  assert.ok(big > small * 1.2, `Volumengewichtung: ${big} vs. ${small}`);
  assert.ok(Math.abs(small - same) < 1);
  await heat.getByRole("button", {name:"Heatmap vergrößern"}).click();
  const [expandedBig, expandedSmall] = await widths(page.getByRole("dialog"));
  assert.ok(expandedBig > expandedSmall * 1.2);
  await page.keyboard.press("Escape");
  await heat.getByRole("button", {name:"Gewichtung: Volumen"}).click();
  const equal = await widths(heat);
  assert.ok(Math.max(...equal) - Math.min(...equal) < 1);

  await page.evaluate(() => window.show("mixedVolume"));
  await heat.getByRole("group", {name:"Sektor-Heatmap · 1 Tag"}).waitFor();
  const [, known, missing] = await widths(heat);
  assert.ok(missing >= 52 && Math.abs(known - missing) < 1);
  assert.match(await heat.getByRole("group").getAttribute("aria-description"), /Ohne Volumendaten.*Grundbreite/);
  assert.match(await heat.locator(".dh-heat-tile").last().getAttribute("title"), /Volumen unbekannt/);
});

test("D00: absent shared prerequisites collapse once, preserve personal tabs and visibility", async t => {
  const page = await dashboard(t, "missing");
  const hint = page.getByRole("complementary", {name:"Fehlende Datenquellen"});
  const mood = page.locator(".dh-metric-sentiment");
  await hint.getByText(/Fehlende Datenquellen: Marktuniversum/).waitFor();
  assert.match(await hint.innerText(), /Sektor-Heatmap.*Gewinner und Verlierer.*Konjunktur/);
  assert.equal(await page.locator(".dh-heatmap,.dh-breadth-bar,.dh-movers-table").count(), 0);
  assert.equal((await mood.innerText()).match(/Marktstimmung/g).length, 1);
  assert.match(await mood.innerText(), /Basis: Indizes, Volatilität/);
  assert.match(await mood.innerText(), /Marktbreite: nicht verfügbar/);
  assert.doesNotMatch(await card(page,"Earnings").innerText(), /0 Termine|Quelle Earnings heute/);
  await card(page,"Nachrichten").getByText("Testmeldung").waitFor();
  await page.getByRole("tab",{name:"Gesamtmarkt"}).click();
  assert.match(await hint.innerText(), /Nachrichtenquelle/);
  await page.getByRole("tab",{name:"Meine Earnings"}).click();
  await card(page,"Earnings").getByText(/0 kommende Termine/).waitFor();
  await hint.getByRole("button", {name:"Anleitung: Marktuniversum"}).click();
  assert.equal(await page.evaluate(() => window.target), "D20");
  await page.getByRole("button",{name:"Dashboard anpassen"}).click();
  const toggle = page.getByRole("checkbox",{name:/Sektor-Heatmap/});
  assert.ok(await toggle.isChecked());
  await toggle.uncheck();
  await page.getByRole("button",{name:"Fertig"}).click();
  assert.doesNotMatch(await hint.innerText(), /Sektor-Heatmap/);
  await page.evaluate(() => window.show("watch"));
  await mood.getByText("Watchlist-Stimmung").waitFor();
  assert.match(await mood.innerText(), /Nur Watchlist-Kurse/);
  assert.equal(await page.locator(".dh-heatmap").count(), 0);
  assert.equal(await page.evaluate(key => JSON.parse(localStorage.getItem(key)).heatmap, storage), false);
});

test("D00: distinguish pending, unknown, partial, source failure, HTTP error and true zero", async t => {
  const page = await dashboard(t, "hold");
  const earnings = card(page,"Earnings");
  const calendar = card(page,"Konjunktur");
  const news = card(page,"Nachrichten");
  await earnings.getByText(/werden geladen/).waitFor();
  for (const [mode, label] of [
    ["unknown", /Abdeckung unbekannt/], ["partial", /Abdeckung unvollständig/],
    ["failed", /Quelle konnte nicht/], ["http", /Quelle konnte nicht/],
  ]) {
    await page.evaluate(mode => window.show(mode), mode);
    await earnings.getByText(label).waitFor();
    assert.doesNotMatch(await earnings.innerText(), /0 Termine/);
    if (mode !== "unknown") {
      await calendar.getByText(label).waitFor();
      await news.getByText(label).waitFor();
    }
    if (mode === "partial") await news.getByText("Testmeldung").waitFor();
    if (mode === "failed") {
      const error = page.getByRole("alert").filter({hasText:/Marktuniversum/});
      await error.waitFor();
      assert.equal(await page.locator(".dh-heatmap,.dh-movers-table").count(), 0);
      await page.evaluate(() => window.mode = "full");
      await error.getByRole("button", {name:"Erneut versuchen"}).click();
      await page.locator(".dh-heat-legend").waitFor();
      assert.equal(await error.count(), 0);
    }
  }
  await page.evaluate(() => window.show("mixedEarnings"));
  await earnings.getByText(/Abdeckung unvollständig/).waitFor();
  assert.doesNotMatch(await earnings.innerText(), /0 Termine|Quelle konnte nicht/);
  await page.evaluate(() => window.show("full"));
  await earnings.getByText(/0 Termine heute · Quelle Testquelle/).waitFor();
  await calendar.getByText(/Keine Termine im abgefragten Zeitraum/).waitFor();
  await news.getByText(/Keine Meldungen mit Bezug/).waitFor();
  await page.locator(".dh-breadth-bar").waitFor();
  assert.doesNotMatch(await page.locator(".dh-metric-sentiment").innerText(), /3 von 3/);
});
