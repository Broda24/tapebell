const test = require("node:test");
const assert = require("node:assert/strict");
const { offlinePage, mount } = require("./offline.cjs");

test("D00: all chart rows support one activation; delayed prices preserve targets", async (t) => {
  const page = await offlinePage(t);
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
          watchlist:cells, indices:[], earnings:[], news:[]});
      }
      if (path.includes("insights/market?")) return Response.json({...base, indices:[
          {...cells[0],symbol:"FUND.DE",label:"FUND.DE",assetClass:"ETF",currency:"EUR"},
          {...cells[1],symbol:"CUSTOM",label:"CUSTOM",assetClass:"INDEX",price:null}
        ],
        sectors:[{name:"Test",cells}], universe:{covered:3,total:3,complete:true}});
      if (path.includes("opportunities?")) return Response.json({...base,rules:1,hits:[
        {id:"1",symbol:"AAPL",time,ruleName:"Test",trigger:{label:"Kurs",operator:">",threshold:2,field:"price",observed:3}}
      ]});
      if (path.includes("options-activity")) return Response.json({...base,items:[
        {id:"2",symbol:"NVDA",contract:"Call 123",expiration:"2030-01-01",premium:50,currency:"USD",asOf:time}
      ]});
      return Response.json({}, {status:503});
    };
    createRoot(document.querySelector("main")).render(<DashboardHome
      p={{...defaults,watchlist:cells.map(c=>c.symbol)}} go={(page,symbol)=>window.actions.push([page,symbol])}/>);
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
});
