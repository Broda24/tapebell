const test = require("node:test");
const assert = require("node:assert/strict");
const { offlinePage, mount } = require("./offline.cjs");

test("Dashboard: voluntary portfolio entry, missing valuations, failure, privacy and reflow", async t => {
  const page=await offlinePage(t);
  page.setDefaultTimeout(4000);
  page.on("pageerror", e=>t.diagnostic(e.message));
  await mount(page,`
    import {createRoot} from "react-dom/client";
    import {defaults} from "@tapebell/contracts";
    import {DashboardHome} from "./apps/web/src/insights/DashboardHome";
    document.body.id="root";
    document.body.style.margin="0";
    const root=createRoot(document.querySelector("main"));
    const symbols=["AAPL","NVDA","SAP.DE"];
    const empty={positions:[],currency:"EUR",value:null,day:null,notes:[],missing:[],source:"finance.bookings"};
    let revision=0;
    window.show=(summary,privacy=false,watchlist=symbols)=>{
      window.optionRequests=[];
      window.fetch=async path=>{
        if(path.includes("options-activity")) {
          const tickers=new URL(path,"https://dashboard.invalid").searchParams.get("symbols");
          window.optionRequests.push(tickers);
          return Response.json({items:[],gaps:[],sources:[],successfulSymbols:tickers.split(",").slice(0,1)});
        }
        if(path.includes("finance/summary") && summary) return Response.json({...empty,...summary});
        if(path.includes("insights/dashboard")) return Response.json({sources:[],gaps:[],generatedAt:Date.now(),
          today:{orders:[],risks:[],alerts:[],feedFailures:[]},portfolio:empty,indices:[],earnings:[],news:[],
          watchlist:symbols.map(symbol=>({symbol,price:123,currency:"USD",source:"Test",time:Date.now()}))});
        return Response.json({},{status:503});
      };
      root.render(<DashboardHome key={++revision} p={{...defaults,watchlist,privacy}} go={s=>window.target=s}/>);
    };
    window.show({portfolioCount:0,hasBookings:false});
  `,["style.css","insights/insights.css","insights/dashboardHome.css"]);
  const create=page.getByRole("button",{name:"Depot anlegen"});
  await create.waitFor();
  await page.locator(".dh-watch-table .dh-symbol-link").first().waitFor();
  for (const width of [1024,800,390,320]) {
    await page.setViewportSize({width,height:844});
    const size = await page.locator("main").evaluate(el=>[el.scrollWidth,el.clientWidth]);
    assert.ok(size[0]<=size[1]+1,`${width}: ${size}`);
    assert.ok(await create.evaluate(el=>el.getBoundingClientRect().right<=innerWidth));
    if (width <= 800) assert.ok(await page.locator(".dh-two-grid,.dh-main-grid").evaluateAll(grids=>
      grids.every(el=>getComputedStyle(el).gridTemplateColumns.split(" ").length===1)));
  }
  await create.click();
  assert.equal(await page.evaluate(()=>window.target),"D13");
  await page.evaluate(()=>window.show({portfolioCount:1,hasBookings:false}));
  await page.getByText("Depot ohne Buchungen").waitFor();
  await page.evaluate(()=>window.show({portfolioCount:1,hasBookings:true}));
  await page.getByText("Bewertung fehlt",{exact:true}).waitFor();
  await page.locator(".dh-depot-pill").click();
  assert.doesNotMatch(await page.locator("dialog").innerText(),/finance\.bookings/);
  await page.evaluate(()=>window.show({portfolioCount:1,hasBookings:true,value:98765},true));
  await page.locator(".dh-metric-wide").first().waitFor();
  assert.doesNotMatch(await page.locator(".dh-metrics").innerText(),/98.?765/);
  await page.evaluate(()=>window.show(null));
  await page.getByText("Depotdienst nicht erreichbar").waitFor();
  assert.equal(await create.count(),0);
  for (const [watch,positions,total,expected] of [
    [[],[],0,""],[["NVDA"],[],1,"NVDA"],[["NVDA"],["NVDA","SAP.DE"],2,"NVDA,SAP.DE"],
    [["NVDA","AAPL","NVDA"],["AAPL","SAP.DE"],3,"NVDA,AAPL"]
  ]) {
    await page.evaluate(([watch,positions])=>window.show({
      portfolioCount:1,positions:positions.map(symbol=>({symbol,price:null,value:null,quantity:1}))
    },false,watch),[watch,positions]);
    const module = page.locator('[data-return-module="options"]');
    await module.getByText(new RegExp(`${Math.min(total,2)} von ${total} Basiswerten angefragt`)).waitFor();
    if (expected) {
      await module.getByText(/Erfolgreiche Ketten: NVDA/).waitFor();
      assert.equal(await page.evaluate(()=>window.optionRequests.at(-1)),expected);
    } else assert.deepEqual(await page.evaluate(()=>window.optionRequests),[]);
  }
});

test("D00: all chart rows support one activation; delayed prices preserve targets", async (t) => {
  const page = await offlinePage(t);
  await page.route("https://dashboard.invalid/", r => r.fulfill({body:"<!doctype html>",contentType:"text/html"}));
  await page.goto("https://dashboard.invalid/#dashboard");
  page.setDefaultTimeout(4000);
  page.on("pageerror", error => t.diagnostic(error.message));
  await mount(page, `
    import {createRoot} from "react-dom/client";
    import {defaults} from "@tapebell/contracts";
    import {DashboardHome} from "./apps/web/src/insights/DashboardHome";
    const time = 1700000000000;
    const base = {sources:[], gaps:[], generatedAt:time};
    const cells = ["NVDA","AAPL","SAP.DE"].map((symbol,i) => ({
      symbol, time, price:123, currency:i===2?"EUR":"USD", source:"Synthetic"+i,
      dailyChangePercent:i-1, changePercent:i-1, sparkline:null,
    }));
    window.actions = [];
    window.fetch = async path => {
      if (path.includes("insights/dashboard")) {
        await new Promise(resolve => window.finish = resolve);
        return Response.json({...base, today:{orders:[],risks:[],alerts:[],feedFailures:[]},
          portfolio:{positions:[],value:null,day:null,missing:[],notes:[]},
          watchlist:cells, indices:[], earnings:["AAPL","NVDA","MSFT","XYZ","AAPL"].slice(0,window.eventCount ?? 5)
            .map((symbol,i)=>({symbol,date:"2030-01-0"+(i+2),session:"before"})), news:[]});
      }
      if (path.includes("insights/market?")) return Response.json({...base, period:"1D", indices:[
          {...cells[0],symbol:"FUND.DE",label:"FUND.DE",assetClass:"ETF",currency:"EUR"},
          {...cells[1],symbol:"CUSTOM",label:"CUSTOM",assetClass:"INDEX",price:null}
        ],
        sectors:[{name:"Test",cells}], universe:{covered:3,total:3,complete:true}});
      if (path.includes("opportunities?")) return Response.json({...base,rules:1,hits:[
        {id:"1",symbol:"AAPL",time,ruleName:"Test",trigger:{label:"Kurs",operator:">",threshold:2,field:"price",observed:3}}
      ]});
      if (path.includes("options-activity")) return Response.json({...base,successfulSymbols:["NVDA"],items:[
        {id:"2",symbol:"NVDA",contract:"Call 123",expiration:"2030-01-01",premium:50,currency:"USD",asOf:time}
      ]});
      return Response.json({}, {status:503});
    };
    const root = createRoot(document.querySelector("main"));
    let revision=0;
    window.visit = () => root.render(<DashboardHome key={++revision}
      p={{...defaults,watchlist:cells.map(c=>c.symbol)}} go={(page,symbol)=>{
        window.actions.push([page,symbol]);
        if (window.navigate) location.hash="charts";
      }}/>);
    window.onhashchange = () => location.hash==="#dashboard" ? window.visit() : root.render(<h1>Chart</h1>);
    window.visit();
  `, ["style.css","insights/insights.css","insights/dashboardHome.css"]);
  const second = page.locator(".dh-watch-table .dh-symbol-link").nth(1);
  await second.focus();
  const box = await second.boundingBox();
  await page.evaluate(() => window.finish());
  await page.locator(".dh-watch-table").getByText(/123.*EUR/).waitFor();
  assert.equal((await second.boundingBox()).y, box.y);
  assert.ok(await second.evaluate(b => b === document.activeElement));
  assert.match(await page.locator(".dh-watchlist .dh-card-source").innerText(), /AAPL.*Synthetic1/);
  assert.doesNotMatch(await page.locator(".dh-watchlist .dh-card-foot-row").innerText(), /Synthetic0/);
  await page.mouse.click(box.x + box.width/2, box.y + box.height/2);
  assert.deepEqual(await page.evaluate(() => window.actions.splice(0)), [["D01","AAPL"]]);
  const fund = page.getByRole("group",{name:"FUND.DE ETF",exact:true});
  assert.equal(await fund.locator(".dh-metric-label").innerText(), "FUND.DE ETF");
  assert.match(await fund.locator(".dh-metric-note").getAttribute("title"), /FUND.DE ETF.*EUR/);
  assert.match(await page.getByRole("group",{name:"CUSTOM",exact:true}).innerText(), /Kurs nicht verfügbar · Punkte/);
  for (const [table, symbol] of [["options","NVDA"],["opps","AAPL"],["movers","SAP.DE"]]) {
    const row = page.locator(".dh-"+table+"-table tbody tr").first();
    const button = row.getByRole("button", {name: table==="options" ? /Basiswert NVDA/ : /Chart für/});
    await button.press("Enter");
    await button.press("Space");
    await button.click();
    await row.locator("td").nth(1).click();
    assert.deepEqual(await page.evaluate(() => window.actions.splice(0)), Array(4).fill(["D01",symbol]));
  }
  assert.ok(await page.locator("table").evaluateAll(tables => tables.every(table => table.caption?.textContent)));
  const options = page.locator('[data-return-module="options"]');
  assert.match(await options.innerText(), /2 von 3 Basiswerten angefragt/);
  assert.match(await options.innerText(), /Erfolgreiche Ketten: NVDA/);
  const dividers = page.getByRole("separator");
  await dividers.first().press("ArrowRight");
  assert.equal(await dividers.first().getAttribute("aria-valuenow"), "25");
  await dividers.last().press("ArrowRight");
  assert.equal(await dividers.last().getAttribute("aria-valuenow"), "26");
  await dividers.first().hover();
  const handle = await dividers.first().boundingBox();
  await page.mouse.down();
  await page.mouse.move(handle.x+60,handle.y+handle.height/2,{steps:4});
  await page.mouse.up();
  await page.waitForFunction(()=>Number(document.querySelector(".dh-divider").getAttribute("aria-valuenow"))>25);
  await dividers.first().dblclick();
  await dividers.first().press("ArrowRight");
  const sort = page.getByRole("button",{name:/nach Tagesänderung sortieren/});
  await sort.click();
  const symbols = page.locator(".dh-watch-table .dh-symbol-link");
  assert.deepEqual(await symbols.allTextContents(), ["SAP.DE","AAPL","NVDA"]);
  await sort.click();
  await sort.click();
  assert.deepEqual(await symbols.allTextContents(), ["NVDA","AAPL","SAP.DE"]);
  await page.getByRole("tab",{name:"Earnings heute"}).press("ArrowRight");
  assert.ok(await page.getByRole("tab",{name:"Meine Earnings"}).evaluate(el=>el === document.activeElement));
  await page.evaluate(()=>window.navigate=true);
  await options.getByRole("button",{name:/Basiswert NVDA/}).press("Enter");
  await page.getByRole("heading",{name:"Chart"}).waitFor();
  await page.goBack();
  await page.waitForFunction(()=>document.activeElement?.dataset.returnKey==="2");
  assert.equal(await dividers.first().getAttribute("aria-valuenow"), "25");
  assert.equal(await page.getByRole("tab",{name:"Meine Earnings"}).getAttribute("aria-selected"),"true");
  await symbols.first().click();
  await page.getByRole("heading",{name:"Chart"}).waitFor();
  await page.goBack();
  await page.waitForFunction(()=>document.activeElement?.dataset.returnKey==="NVDA");
  await page.evaluate(()=>window.finish());
  await page.locator('[data-return-module="earnings"] .dh-event-title').first().press("Enter");
  await page.getByRole("heading",{name:"Chart"}).waitFor();
  await page.goBack();
  await page.locator('[data-return-module="earnings"] h2:focus').waitFor();
  await page.evaluate(()=>window.finish());
  await page.waitForFunction(()=>document.activeElement?.dataset.returnKey==="AAPL-2030-01-02-before");
  await page.getByText("+1 weitere", {exact:true}).click();
  const fifth = page.locator('dialog [data-return-key="AAPL-2030-01-06-before"]');
  await fifth.click();
  await page.getByRole("heading",{name:"Chart"}).waitFor();
  await page.goBack();
  await page.locator('[data-return-module="earnings"] h2:focus').waitFor();
  await page.evaluate(()=>window.finish());
  await page.waitForFunction(()=>document.activeElement?.dataset.returnKey==="AAPL-2030-01-06-before");
  assert.ok(await fifth.isVisible());
  await fifth.press("Enter");
  await page.getByRole("heading",{name:"Chart"}).waitFor();
  await page.goBack();
  await page.locator('[data-return-module="earnings"] h2:focus').waitFor();
  await page.evaluate(()=>{window.eventCount=4; window.finish();});
  await page.locator('[data-return-module="earnings"] .dh-event-title').first().waitFor();
  assert.ok(await page.locator('[data-return-module="earnings"] h2:focus').isVisible());
  assert.equal(await page.locator("dialog[open]").count(),0);
  await page.setViewportSize({width:800,height:800});
  assert.equal(await dividers.count(),0);
});
