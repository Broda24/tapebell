const test = require("node:test");
const assert = require("node:assert/strict");
const { offlinePage, mount } = require("./offline.cjs");

async function finance(t, screen, account = false) {
  const page = await offlinePage(t);
  page.setDefaultTimeout(4000);
  page.on("pageerror", (e) => t.diagnostic(e.message));
  await mount(
    page,
    `
    import {createRoot} from "react-dom/client";
    import {defaults} from "@tapebell/contracts";
    import Finance from "./apps/web/src/finance";
    document.body.id="root";
    document.body.style.margin="0";
    window.posts=[];
    window.fetch=async (path,options={})=>{
      if (options.body) window.posts.push([path,JSON.parse(options.body)]);
      if (path.endsWith("paper/accounts") && !options.body) return Response.json({accounts:${account}
        ? [{id:"paper1",name:"Test",mode:"paper",currency:"USD",capital:"1000"}] : []});
      if (path.includes("market/quote?")) return Response.json({symbol:"AAPL",currency:"USD",delayed:true});
      if (path.endsWith("paper/review")) return new Promise(resolve=>window.finishReview=resolve);
      if (path.includes("market/depth?")) return new Promise(resolve=>window.finishDepth=resolve);
      if (path.endsWith("portfolios")) return Response.json({portfolios:[]});
      return Response.json({error:{message:"Testfehler"}},{status:503});
    };
    const root=createRoot(document.querySelector("main"));
    window.renderPage=page=>root.render(<Finance p={{...defaults,currency:"EUR",watchlist:["AAPL","NVDA","SAP.DE"]}}
      page={page} symbol="AAPL" go={()=>{}}/>);
    window.renderPage("${screen}");
  `,
    ["style.css", "finance/finance.css"],
  );
  return page;
}

test("Order review: idle, pending and edited draft ignore obsolete response", async (t) => {
  const page = await finance(t, "D11", true);
  const status = page.locator(".fin-buying-power-head");
  await status.getByText("Noch nicht geprüft").waitFor();
  const quantity = page.getByLabel("Stückzahl", { exact: true });
  await quantity.fill("3");
  await page
    .getByRole("button", { name: "Entwurf prüfen (unverbindlich)" })
    .click();
  await status.getByText("Wird geprüft").waitFor();
  await quantity.fill("4");
  await status.getByText("Noch nicht geprüft").waitFor();
  await page.evaluate(() =>
    window.finishReview(
      Response.json({
        review: {
          checks: [{ id: "buying_power", status: "ok", detail: "obsolete" }],
        },
      }),
    ),
  );
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(r)));
  assert.doesNotMatch(await status.innerText(), /ausreichend|Wird geprüft/);
  assert.deepEqual(
    await page.evaluate(() => window.posts.map(([path]) => path)),
    ["/api/finance/paper/review"],
  );
});

test("Order book: no empty states while loading, independent quote, depth and service failure", async (t) => {
  const page = await finance(t, "D12");
  await page.getByText(/Time & Sales werden geladen/).waitFor();
  assert.equal(await page.locator(".fin-missing").count(), 0);
  await page.evaluate(() =>
    window.finishDepth(
      Response.json({
        symbol: "AAPL",
        generatedAt: Date.now(),
        quote: null,
        depth: null,
        trades: null,
      }),
    ),
  );
  await page.getByText("Kein Top-of-Book-Kurs verfügbar").waitFor();
  await page.getByText("Markttiefe nicht verfügbar").waitFor();
  const refresh = page.getByRole("button", { name: "Aktualisieren" });
  await refresh.click();
  await page.getByText(/Time & Sales werden geladen/).waitFor();
  assert.equal(await page.locator(".fin-missing").count(), 0);
  await page.evaluate(() =>
    window.finishDepth(
      Response.json({
        symbol: "AAPL",
        generatedAt: Date.now(),
        quote: {
          bid: "120",
          ask: "121",
          price: "120",
          currency: "USD",
          time: Date.now(),
        },
        depth: null,
        trades: null,
      }),
    ),
  );
  await page.locator(".fin-topbook-grid").waitFor();
  await page.getByText("Markttiefe nicht verfügbar").waitFor();
  await refresh.click();
  await page.getByText(/Time & Sales werden geladen/).waitFor();
  await page.evaluate(() =>
    window.finishDepth(
      Response.json({ error: { message: "Testausfall" } }, { status: 503 }),
    ),
  );
  await page.getByText("Testausfall").waitFor();
  assert.equal(await page.locator(".fin-missing,.fin-topbook-grid").count(), 0);
});

test("Account creation at all three entries: currency, delay, validation and hidden Replay inputs", async (t) => {
  const page = await finance(t, "D11");
  await page.getByText("Konto erforderlich").waitFor();
  for (const screen of ["D11", "D10", "D14"]) {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.evaluate((screen) => window.renderPage(screen), screen);
    await page
      .getByRole("button", { name: "Konto anlegen", exact: true })
      .first()
      .click();
    const form = page.locator(".fin-creator");
    await form.getByText(/AAPL handelt in USD/).waitFor();
    await form.getByText(/AAPL ist verzögert/).waitFor();
    const type = form.getByLabel("Kontotyp");
    assert.ok(await type.evaluate((el) => el.offsetWidth > 150));
    await type.selectOption("replay");
    await form.getByLabel(/Liquiditätsanteil/).fill("abc");
    await form.getByRole("button").click();
    assert.equal(await form.locator("[aria-invalid=true]").count(), 2);
    for (const width of [1024, 800, 390]) {
      await page.setViewportSize({ width, height: 800 });
      const size = await page
        .locator("main")
        .evaluate((el) => [el.scrollWidth, el.clientWidth]);
      assert.ok(size[0] <= size[1] + 1, `${screen} ${width}: ${size}`);
    }
    await type.selectOption("paper");
    assert.equal(
      await form.getByLabel(/Liquiditätsanteil|Replay-Start/).count(),
      0,
    );
    await form.getByRole("button").click();
    await form.getByText("Testfehler").waitFor();
  }
  const posts = await page.evaluate(() => window.posts);
  assert.equal(posts.length, 3);
  for (const [path, body] of posts) {
    assert.equal(path, "/api/finance/paper/accounts");
    assert.equal(body.mode, "paper");
    assert.equal("participationBps" in body || "replayStart" in body, false);
  }
});

test("Portfolio: first visit opens a dismissible form and never writes", async (t) => {
  const page = await finance(t, "D13");
  await page.getByPlaceholder("z. B. Langfristdepot").waitFor();
  await page.getByText("Formular schließen").click();
  await page.getByText("Noch kein manuelles Depot").waitFor();
  assert.deepEqual(await page.evaluate(() => window.posts), []);
});
