const test = require("node:test");
const assert = require("node:assert/strict");
const { offlinePage, mount } = require("./offline.cjs");

async function fixture(t, name, file) {
  const page = await offlinePage(t);
  page.setDefaultTimeout(4500);
  page.on("pageerror", (e) => t.diagnostic(e.message));
  await page.route("https://pine.invalid/", (r) =>
    r.fulfill({ body: "<!doctype html>", contentType: "text/html" }),
  );
  await page.goto("https://pine.invalid/");
  await mount(
    page,
    `
    import {createRoot} from "react-dom/client";
    import {defaults} from "@tapebell/contracts";
    import {${name} as Page} from "./apps/web/src/pine/${file}";
    const root = createRoot(document.querySelector("main"));
    let revision = 0;
    window.requests = 0;
    window.fetch = async path => {
      if (path.includes("bars")) return Response.json({symbol:"AAPL",currency:"USD",feed:"test",
        bars:Array.from({length:500},(_,i)=>({time:Date.UTC(2024,0,i+1),open:100,high:105,low:98,close:102,volume:300}))});
      if (path.includes("scripts") && window.mode === "failure") return Response.json({},{status:503});
      if (path.includes("scripts") && window.mode === "race") {
        const scripts = ["A","B","C"].map((id,i)=>({id,name:"Script "+id,kind:"strategy",activeVersion:i+1}));
        const script = scripts.find(s=>path.endsWith("/"+s.id));
        if (!script) return Response.json({scripts});
        if (script.id === "B") await new Promise(resolve=>window.finishB=resolve);
        return Response.json({script,versions:[{version:script.activeVersion,active:true,
          id:"v"+script.id,source:"strategy('"+script.id+"')",hash:"0123456789"}]});
      }
      const script = {id:"test",name:"Test",kind:window.mode};
      return Response.json({scripts:["indicator","strategy"].includes(window.mode)?[script]:[],
        script, versions:[{source:"strategy('Test')",active:true,id:"v1",hash:"0123456789",version:1}],
        backtests:[],rules:[],alerts:[],events:[],reports:[]});
    };
    window.show = (mode, secure=true) => {
      window.mode=mode;
      Object.defineProperty(window,"isSecureContext",{value:secure,configurable:true});
      window.Notification=mode==="unsupported"?undefined:{permission:mode,requestPermission:()=>window.requests++};
      root.render(<Page key={++revision} symbol="AAPL" p={{...defaults,watchlist:["AAPL"]}} go={s=>window.target=s}/>);
    };
    window.show("empty");
  `,
    [],
    [
      {
        name: "pine-env",
        setup(build) {
          build.initialOptions.define["import.meta.env"] = "{}";
          build.initialOptions.define["import.meta.url"] =
            '"https://pine.invalid/"';
        },
      },
    ],
  );
  return page;
}

test("D28: empty, indicator only, failed list, retry and strategy", async (t) => {
  const page = await fixture(t, "PineBacktest", "backtest");
  const start = page.getByText("Strategie im Pine Studio erstellen");
  await start.click();
  assert.equal(await page.evaluate(() => window.target), "D18");
  await page.evaluate(() => window.show("indicator"));
  await page.getByText(/Nur Indikatoren/).waitFor();
  await page.evaluate(() => window.show("failure"));
  await page.getByText("Erneut versuchen").waitFor();
  await page.evaluate(() => (window.mode = "strategy"));
  await page.getByText("Erneut versuchen").click();
  await page.getByText(/Wähle rechts eine Strategie/).waitFor();
  assert.ok(await page.getByLabel("Strategieskript").isEnabled());
});

test("D19: debugger compares only loaded sources and gates breakpoints", async (t) => {
  const page = await fixture(t, "PineDebugger", "debugger");
  await page.getByText("Zum Pine Studio").waitFor();
  await page.getByText(/leerer Editor/).waitFor();
  assert.ok(await page.getByLabel("Bar-Index für Haltepunkt").isDisabled());
  await page.locator(".cm-content").first().fill("plot(close)");
  await page.getByText(/lokaler Entwurf/).waitFor();
  await page.evaluate(() => window.show("strategy"));
  await page.getByText(/entspricht der geladenen/).waitFor();
  await page.evaluate(() => window.show("failure"));
  await page.getByText(/leerer Editor/).waitFor();
});

for (const [component, file, label] of [
  ["PineDebugger","debugger","Gespeichertes Skript"],
  ["PineBacktest","backtest","Strategieskript"],
]) {
  test(`${file}: a delayed response for B cannot replace C`, async (t) => {
    const page = await fixture(t, component, file);
    await page.evaluate(() => window.show("race"));
    const select = page.getByRole("combobox", {name:label});
    const state = file === "debugger"
      ? page.locator(".cm-content").first() : page.getByLabel("Skriptversion");
    if (file === "debugger") await page.getByText(/entspricht der geladenen/).waitFor();
    else await state.waitFor();
    await select.selectOption("B");
    await page.waitForFunction(() => !!window.finishB);
    if (file === "debugger") assert.ok(await page.getByLabel("Bar-Index für Haltepunkt").isDisabled());
    else assert.equal(await state.count(),0);
    await select.selectOption("C");
    if (file === "debugger") await page.locator(".pine-editor-head strong").filter({hasText:"Script C"}).waitFor();
    else await state.waitFor();
    await page.evaluate(() => {
      window.finishB();
      return new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    });
    assert.equal(await select.inputValue(),"C");
    if (file === "debugger") assert.match(await state.innerText(), /strategy\('C'\)/);
    else assert.equal(await state.inputValue(),"3");
  });
}

test("D06: HTTPS comes before permission, no automatic requests", async (t) => {
  const page = await fixture(t, "PineAlerts", "alerts");
  for (const [mode, secure, text] of [
    ["denied", false, /über HTTPS öffnen/],
    ["denied", true, /Browser-Einstellungen/],
    ["default", true, /Browser-Hinweise nicht erteilt/],
    ["granted", true, /Browser-Hinweise erlaubt/],
    ["unsupported", true, /Browser unterstützt keine/],
  ]) {
    await page.evaluate(
      ([mode, secure]) => window.show(mode, secure),
      [mode, secure],
    );
    await page.getByText(text).first().waitFor();
  }
  assert.equal(await page.evaluate(() => window.requests), 0);
});

test("D07: empty, zero, last valid start, progress and stop", async (t) => {
  const page = await fixture(t, "PineReplay", "replay");
  const input = page.getByLabel("Start-Bar Index");
  const start = page.getByText("Replay starten", { exact: true });
  await page.getByText(/Startvorschau/).waitFor();
  for (const [value, invalid] of [
    ["", true],
    ["0", false],
    ["498", false],
    ["499", true],
    ["350", false],
  ]) {
    await input.fill(value);
    assert.equal(await input.getAttribute("aria-invalid"), String(invalid));
    assert.equal(await start.isDisabled(), invalid);
  }
  await start.click();
  await page.getByText(/149 Bars verborgen/).waitFor();
  await page.getByText("Schritt", { exact: true }).click();
  await page.getByText("5 Bars", { exact: true }).click();
  await page.getByText(/143 Bars verborgen/).waitFor();
  await page.getByText("Abspielen", { exact: true }).click();
  await page.getByText("Pause", { exact: true }).click();
  await page.getByText("Beenden", { exact: true }).click();
  await page.getByText(/Startvorschau/).waitFor();
});
