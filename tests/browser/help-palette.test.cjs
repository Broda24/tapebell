const test = require("node:test");
const assert = require("node:assert/strict");
const { offlinePage, mount } = require("./offline.cjs");

test("Help names the real watchlist toggle and palette shows the active shortcut", async (t) => {
  const page = await offlinePage(t);
  page.setDefaultTimeout(5000);
  page.on("pageerror", (error) => t.diagnostic(error.message));
  await page.route("https://help.invalid/", (route) =>
    route.fulfill({ contentType: "text/html", body: "<!doctype html>" }),
  );
  // The settings route needs only the shell, not lazy features and their workers.
  const shellOnly = {
    name: "settings-shell",
    setup(build) {
      build.onResolve({filter: /^\.\/(market|pine|finance|assistant|insights)$/}, args =>
        args.kind === "dynamic-import" ? {path:args.path, external:true} : undefined);
    },
  };
  for (const shortcut of ["k", "j", "p"]) {
    await page.goto("https://help.invalid/#/settings");
    // Load the real keyboard handler with a disposable local profile.
    await mount(page, `
      import { load, save } from "./apps/web/src/storage";
      document.body.innerHTML = '<div id="root"></div>';
      window.fetch = async path => String(path).includes("/api/market/search?")
        ? Response.json({results:["XLON", "XNYS"].map(exchangeCode => ({
            symbol:"ABC", name:"ABC", exchange:"Market", exchangeCode, source:"yfinance"
          }))})
        : new Response("{}", {status:503});
      load().then(async previous => {
        await save({...previous,profile:{...previous.profile,ready:true,watchlist:["ABC"],shortcut:"${shortcut}"}},previous);
        await import("./apps/web/src/main.tsx");
      });
    `, ["style.css"], [shellOnly]);
    const search = page.getByRole("button", { name: "Symbol oder Befehl suchen" });
    await search.waitFor();
    assert.equal(await search.getAttribute("aria-keyshortcuts"), `Alt+${shortcut.toUpperCase()}`);
    const dialog = page.locator("dialog[open]");
    for (const width of [1024, 1280, 1366]) {
      await page.setViewportSize({ width, height: 800 });
      await page.keyboard.press(`Alt+${shortcut}`);
      const hint = dialog.locator("#view-shortcut-hint");
      await hint.waitFor();
      assert.equal(await hint.locator("kbd").innerText(), `Alt + ${shortcut.toUpperCase()}`);
      assert.equal(
        await dialog.getByRole("combobox").getAttribute("aria-describedby"),
        "view-shortcut-hint",
      );
      assert.ok(await hint.locator("kbd").evaluate(el => {
        const box = el.getBoundingClientRect();
        return el.contains(document.elementFromPoint(box.x + box.width/2, box.y + box.height/2));
      }));
      if (shortcut === "k" && width === 1024) {
        await dialog.getByRole("combobox").fill("ABC");
        await dialog.getByRole("option", {name:/XLON/}).waitFor();
        await dialog.getByRole("option", {name:/XNYS/}).waitFor();
        assert.equal(await dialog.getByText("Aktiv", {exact:true}).count(), 0);
      }
      await page.keyboard.press("Escape");
      await dialog.waitFor({state:"detached"});
    }
    await page.getByRole("button", { name: "Shortcuts ?" }).press("Enter");
    await dialog.waitFor();
    const text = await dialog.innerText();
    assert.match(text, /Werkzeugleiste rechts/);
    assert.match(text, /„Watchlist ausblenden“/);
    assert.match(text, /„Watchlist einblenden“/);
    assert.doesNotMatch(text, /oben in der Chart-Werkzeugleiste/);
    assert.equal(await dialog.locator(".shortcut-keys").first().locator("kbd").innerText(), `Alt + ${shortcut.toUpperCase()}`);
  }
});
