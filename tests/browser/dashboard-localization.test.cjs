const test = require("node:test");
const assert = require("node:assert/strict");
const { offlinePage, mount } = require("./offline.cjs");

test("D00: German counters and localized option tooltips", async (t) => {
  const page = await offlinePage(t);
  page.setDefaultTimeout(5000);
  page.on("pageerror", (error) => t.diagnostic(error.message));
  await mount(page, `
    import {createRoot} from "react-dom/client";
    import {defaults} from "@tapebell/contracts";
    import {DashboardHome} from "./apps/web/src/insights/DashboardHome";
    const time = 1700000000000;
    const base = {sources:[], gaps:[], generatedAt:time};
    const cells = ["NVDA","AAPL"].map((symbol,i) => ({
      symbol, time, price:123, currency:"USD", source:"Synthetic"+i,
      dailyChangePercent:i-1, changePercent:i-1, sparkline:null,
    }));
    const earnings = [{symbol:"AAPL",date:"2026-12-30",time:null,session:"unknown",
      status:"estimated",fiscalPeriod:"Q4",epsEstimate:1.5,epsActual:null,
      revenueEstimate:null,revenueActual:null,source:"Synthetic",updatedAt:time}];
    window.fetch = async path => {
      if (path.includes("insights/dashboard")) return Response.json({...base,
        market:"USA",zone:"Europe/Berlin",lastSuccessAt:time,sessions:[],session:null,
        benchmark:"SPY",
        today:{
          alerts:[{id:"a1",title:"Alarm eins",symbol:"NVDA",kind:"price",checker:"companion",
            enabled:true,status:"ok",error:null,lastCheck:time,lastEventAt:time,lastMessage:"Test",
            lastValue:123,rule:null}],
          orders:[{id:"o1",account:"paper",accountName:"Papier",accountMode:"paper",
            instrument:"AAPL",state:"open",parameters:{},createdAt:time,updatedAt:time,voidedQuantity:null}],
          risks:[{id:"r1",severity:"warning",title:"Risiko eins",detail:"Test"}],
          feedFailures:[],
        },
        portfolio:{positions:[],value:null,day:null,missing:[],notes:[]},
        watchlist:cells,indices:[],earnings,
        marketEarnings:{date:"2026-12-30",events:earnings,source:"Synthetic",configured:true,asOf:time,gaps:[]},
        news:[],sources:[]});
      if (path.includes("insights/market?")) return Response.json({...base, period:"1D",
        indices:[],sectors:[{name:"Test",cells}],
        gaps:[{area:"universe",code:"partial",message:"Testlücke"}],
        universe:{covered:2,total:2,complete:true}});
      if (path.includes("opportunities?")) return Response.json({...base,rules:0,hits:[]});
      if (path.includes("options-activity")) return Response.json({...base,
        basis:"option-chain-snapshot",
        gaps:[{area:"options",code:"partial",message:"Testlücke Optionen"}],
        items:[
          {id:"opt1",symbol:"NVDA",type:"call",contract:"123 Call",strike:123,
            expiration:"2030-01-01",premium:37500,currency:"USD",volume:1234,
            openInterest:10,price:60.724999999999994,priceBasis:"mark",asOf:time,
            delayed:false,source:"Synthetic",feed:"synthetic"},
          {id:"opt2",symbol:"NVDA",type:"put",contract:"120 Put",strike:120,
            expiration:"2030-01-01",premium:12.5,currency:"USD",volume:2500,
            openInterest:10,price:0.005,priceBasis:"last",asOf:time,
            delayed:false,source:"Synthetic",feed:"synthetic"},
        ]});
      if (path.includes("insights/news?")) return Response.json({...base,items:[],gaps:[],
        source:{name:"Synthetic",configured:true,ok:true,asOf:time}});
      if (path.includes("insights/calendar?")) return Response.json({...base,events:[],
        gaps:[{area:"calendar",code:"partial",message:"Testlücke Kalender"}],
        sources:[{name:"Synthetic",role:"Makrokalender",configured:true,ok:true,asOf:time}]});
      if (path.includes("finance/summary")) return Response.json({value:null,day:null,
        currency:"USD",positions:[],source:null});
      if (path.includes("insights/performance")) return Response.json({...base,points:[]});
      return Response.json({}, {status:503});
    };
    createRoot(document.querySelector("main")).render(<DashboardHome
      p={{...defaults,watchlist:cells.map(c=>c.symbol)}} go={()=>{}}/>);
  `, ["style.css", "insights/insights.css", "insights/dashboardHome.css"]);

  await page.locator(".dh-options-table tbody tr").first().waitFor();
  const card = (title) =>
    page.locator(".dh-card").filter({
      has: page.getByRole("heading", { name: title, exact: true }),
    });
  const today = card("Heute wichtig").locator(".dh-card-source");
  assert.match(await today.innerText(), /1 Alarm · 1 Order · 1 Risiko/);
  assert.match(await today.innerText(), /1 Earnings-Termin heute/);
  const heat = card("Sektor-Heatmap").locator(".dh-card-source");
  assert.match(await heat.innerText(), /1 Hinweis(?!e)/);
  const opps = card("Chancen").locator(".dh-card-source");
  assert.match(await opps.innerText(), /Keine gespeicherten Regeln/);
  assert.doesNotMatch(await opps.innerText(), /Regel\(n\)/);
  const earningsSource = card("Earnings").locator(".dh-card-source");
  assert.match(await earningsSource.innerText(), /1 Termin heute/);
  assert.doesNotMatch(await earningsSource.innerText(), /1 Termine/);
  await card("Earnings").getByRole("tab", { name: "Meine Earnings" }).click();
  assert.match(await earningsSource.innerText(), /1 kommender Termin/);
  const optionsSource = card("Optionsaktivität (geschätzt)").locator(".dh-card-source");
  assert.match(await optionsSource.innerText(), /1 Hinweis(?!e)/);

  const markRow = page.locator(".dh-options-table tbody tr").first();
  const markTitle = await markRow.getAttribute("title");
  assert.match(markTitle, /Geschätzt aus Kettensnapshot/);
  assert.match(markTitle, /kein Tick-Handel/);
  assert.match(markTitle, /Volumen 1\.234/);
  assert.match(markTitle, /Markpreis 60,725 USD/);
  assert.match(markTitle, /Multiplikator/);
  assert.doesNotMatch(markTitle, /724999/);
  const button = markRow.getByRole("button", { name: /Basiswert NVDA/ });
  assert.equal(await button.getAttribute("aria-description"), markTitle);
  assert.ok((await button.getAttribute("title")).includes(markTitle));

  const lastRow = page.locator(".dh-options-table tbody tr").nth(1);
  const lastTitle = await lastRow.getAttribute("title");
  assert.match(lastTitle, /Letzter Kurs 0,005 USD/);
  assert.match(lastTitle, /Volumen 2\.500/);
  assert.doesNotMatch(lastTitle, /Markpreis/);
});
