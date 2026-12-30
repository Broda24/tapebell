const test = require("node:test");
const assert = require("node:assert/strict");
const { offlinePage, mount } = require("./offline.cjs");

test("D15: one central quota notice across provider and quota states", async (t) => {
  const page = await offlinePage(t);
  page.setDefaultTimeout(5000);
  page.on("pageerror", (error) => t.diagnostic(error.message));
  await mount(page, `
    import {createRoot} from "react-dom/client";
    import {defaults} from "@tapebell/contracts";
    import Assistant from "./apps/web/src/assistant/index";
    const now = 1700000000;
    let root = null;
    window.renderCase = (status, provider) => {
      const defaultsStatus = {settings:{aiEnabled:false,mcpEnabled:false},
        ai:{available:true,model:"synthetic-model",dailyLimit:0,used:0,remaining:0,
          maxPromptChars:4000,maxBars:60,maxTokens:500},
        mcp:{enabled:false,endpoint:"",protocolVersion:"1",dailyLimit:0,used:0,remaining:0,
          outbound:{configured:false,allowedHosts:[],targets:[]}},
        tools:[],permissions:[],now};
      window.caseStatus = {...defaultsStatus,...status,
        settings:{...defaultsStatus.settings,...status.settings},
        ai:{...defaultsStatus.ai,...status.ai}};
      window.caseProvider = provider;
      window.fetch = async path => {
        if (path.includes("assistant/status")) return Response.json(window.caseStatus);
        if (path.includes("assistant/provider")) return Response.json(window.caseProvider);
        return Response.json({}, {status:503});
      };
      if (root) root.unmount();
      root = createRoot(document.querySelector("main"));
      root.render(<div className="assistant"><Assistant page="D15" p={defaults} symbol="AAPL" go={()=>{}}/></div>);
    };
  `, ["style.css", "assistant/assistant.css", "assistant/provider.css"]);

  const render = (status, provider) =>
    page.evaluate(({ status, provider }) => window.renderCase(status, provider), {
      status,
      provider,
    });
  const providerReady = {
    configured: true,
    source: "saved",
    url: "https://api.example.test/v1/chat/completions",
    model: "synthetic-model",
  };
  const providerMissing = {
    configured: false,
    source: "none",
    url: "",
    model: "",
  };

  // Disabled, provider present, quota zero: central warning once; activation stays possible.
  await render({ settings: { aiEnabled: false, mcpEnabled: false }, ai: { available: true, dailyLimit: 0, used: 0, remaining: 0 } }, providerReady);
  await page.getByRole("button", { name: "KI ausdrücklich aktivieren" }).waitFor();
  assert.equal(await page.locator(".copilot-quota-note").count(), 1);
  assert.equal(await page.getByText("ASSISTANT_DAILY_REQUESTS=0", { exact: true }).count(), 1);
  const quotaText = await page.locator(".copilot-quota-note").innerText();
  assert.match(quotaText, /Tageskontingent ist 0/);
  assert.match(quotaText, /Anbieter trotzdem speichern/);
  assert.match(quotaText, /KI aktivieren.*zusätzlich freies Kontingent/);
  assert.equal(
    await page.getByRole("button", { name: "KI ausdrücklich aktivieren" }).isDisabled(),
    false,
  );
  await page.getByRole("button", { name: "Bearbeiten" }).click();
  assert.equal(await page.locator(".copilot-quota-note").count(), 1);
  assert.equal(await page.locator(".ai-provider .ai-warning").count(), 0);
  assert.equal(await page.getByRole("button", { name: "KI-Zugang speichern" }).isEnabled(), true);

  // Disabled, provider missing, quota zero: separate prerequisites stay visible; provider form open.
  await render({ settings: { aiEnabled: false, mcpEnabled: false }, ai: { available: false, dailyLimit: 0, used: 0, remaining: 0, model: null } }, providerMissing);
  await page.getByText(/Kein KI-Anbieter eingerichtet/).waitFor();
  assert.equal(await page.locator(".copilot-quota-note").count(), 1);
  assert.match(await page.locator(".copilot-quota-note").innerText(), /eingerichteten Anbieter.*Aktivierung und freies Kontingent/);
  assert.match(await page.locator(".copilot-quota-note").innerText(), /Anbieter trotzdem speichern/);
  assert.equal(await page.locator(".ai-provider .ai-warning").count(), 0);
  assert.equal(await page.getByText("ASSISTANT_DAILY_REQUESTS=0", { exact: true }).count(), 1);
  assert.equal(
    await page.getByRole("button", { name: "KI ausdrücklich aktivieren" }).isDisabled(),
    true,
  );
  assert.equal(await page.getByRole("button", { name: "KI-Zugang speichern" }).isEnabled(), true);
  assert.match(await page.locator("main").innerText(), /Opt-in erforderlich/);
  assert.match(await page.locator("main").innerText(), /Keine Depots, Watchlisten, Skripte/);

  // Disabled, provider missing, quota available.
  await render({ settings: { aiEnabled: false, mcpEnabled: false }, ai: { available: false, dailyLimit: 10, used: 0, remaining: 10, model: null } }, providerMissing);
  await page.getByText(/Kein KI-Anbieter eingerichtet/).waitFor();
  assert.equal(await page.locator(".copilot-quota-note").count(), 0);
  assert.equal(await page.getByText("ASSISTANT_DAILY_REQUESTS=0", { exact: true }).count(), 0);
  assert.equal(
    await page.getByRole("button", { name: "KI ausdrücklich aktivieren" }).isDisabled(),
    true,
  );

  // Disabled, provider present, quota available.
  await render({ settings: { aiEnabled: false, mcpEnabled: false }, ai: { available: true, dailyLimit: 10, used: 0, remaining: 10 } }, providerReady);
  await page.getByRole("button", { name: "KI ausdrücklich aktivieren" }).waitFor();
  assert.equal(await page.locator(".copilot-quota-note").count(), 0);
  assert.equal(
    await page.getByRole("button", { name: "KI ausdrücklich aktivieren" }).isDisabled(),
    false,
  );

  // Enabled, provider present, quota zero: central notice once and sender stays blocked.
  await render({ settings: { aiEnabled: true }, ai: { available: true, dailyLimit: 0, used: 2, remaining: 0 } }, providerReady);
  await page.locator(".copilot-quota-note").waitFor();
  assert.equal(await page.locator(".copilot-quota-note").count(), 1);
  assert.match(await page.locator(".copilot-quota-note").innerText(), /Die KI ist aktiviert/);
  assert.equal(await page.getByText(/Nutzung liegt über|Tageskontingent erschöpft/).count(), 0);
  const send = page.getByRole("button", { name: "Antwort erzeugen" });
  await page.locator(".copilot-composer textarea").fill("Test");
  assert.ok(await send.isDisabled());
  assert.equal(await page.getByText("ASSISTANT_DAILY_REQUESTS=0", { exact: true }).count(), 1);
  await page.getByRole("button", { name: "Bearbeiten" }).click();
  assert.equal(await page.locator(".copilot-quota-note").count(), 1);
  assert.equal(await page.locator(".ai-provider .ai-warning").count(), 0);
  assert.equal(await page.getByRole("button", { name: "KI-Zugang speichern" }).isEnabled(), true);

  for (const [available, dailyLimit] of [[false, 0], [false, 10], [true, 10]]) {
    await render({
      settings: { aiEnabled: true },
      ai: { available, dailyLimit, remaining: dailyLimit },
    }, available ? providerReady : providerMissing);
    await page.locator(".copilot-composer textarea").fill("Test");
    assert.equal(await send.isEnabled(), available && dailyLimit > 0);
    assert.equal(await page.locator(".copilot-quota-note").count(), dailyLimit ? 0 : 1);
    assert.equal(await page.getByText(/kein gültiger KI-Anbieter/).count(), available ? 0 : 1);
  }
});

test("D15: standalone provider form keeps quota detail and transport warning", async (t) => {
  const page = await offlinePage(t);
  page.setDefaultTimeout(5000);
  page.on("pageerror", (error) => t.diagnostic(error.message));
  await page.route("http://tapebell.invalid/", (route) =>
    route.fulfill({ contentType: "text/html", body: "<!doctype html>" }),
  );
  await page.goto("http://tapebell.invalid/");
  await mount(page, `
    import {createRoot} from "react-dom/client";
    import {ProviderSettings} from "./apps/web/src/assistant/ProviderSettings";
    const now = 1700000000;
    window.fetch = async path => {
      if (path.includes("assistant/status")) return Response.json({
        settings:{aiEnabled:false,mcpEnabled:false},
        ai:{available:false,model:null,dailyLimit:0,used:0,remaining:0,
          maxPromptChars:4000,maxBars:60,maxTokens:500},
        mcp:{enabled:false,endpoint:"",protocolVersion:"1",dailyLimit:0,used:0,remaining:0,
          outbound:{configured:false,allowedHosts:[],targets:[]}},
        tools:[],permissions:[],now,
      });
      if (path.includes("assistant/provider")) return Response.json({
        configured:false,source:"none",url:"",model:"",
      });
      return Response.json({}, {status:503});
    };
    createRoot(document.querySelector("main")).render(<ProviderSettings/>);
  `, ["style.css", "assistant/assistant.css", "assistant/provider.css"]);
  const warning = page.locator(".ai-provider .ai-warning").filter({hasText:"Tageskontingent"});
  await warning.waitFor();
  let text = await page.locator(".ai-provider").innerText();
  assert.match(text, /KI-Anfragen sind gesperrt: Das Tageskontingent ist 0/);
  assert.match(text, /Anbieter trotzdem speichern/);
  assert.match(text, /aktivieren und freies Kontingent haben/);
  assert.match(text, /HTTP im LAN/);
  await page.locator(".ai-details summary").click();
  text = await page.locator(".ai-provider").innerText();
  assert.match(text, /ASSISTANT_DAILY_REQUESTS=0/);
});
