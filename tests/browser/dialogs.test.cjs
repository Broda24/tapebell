const test = require("node:test");
const assert = require("node:assert/strict");
const { offlinePage, mount } = require("./offline.cjs");

test("D01 and shared dialogs retain Tab, Shift+Tab and restore the trigger", async (t) => {
  const page = await offlinePage(t);
  await mount(page, `
    import {createRoot} from "react-dom/client";
    import {useState} from "react";
    import {Modal} from "@tapebell/ui";
    import {defaults} from "@tapebell/contracts";
    import {SessionStats} from "./apps/web/src/market/SessionStats";
    import {ScreenshotStudio} from "./apps/web/src/market/ScreenshotStudio";
    window.fetch = async () => new Response("{}", {status:503});
    function Fixture() {
      const [active, open] = useState("");
      const close = () => open("");
      return <>
        {["Statistik","Kamera","Dashboard anpassen","Befehl oder Symbol","Shortcuts","Hilfe"]
          .map(label => <button key={label} onClick={() => open(label)}>{label}</button>)}
        {active === "Statistik" ? <SessionStats p={defaults} symbol="AAA" onClose={close}/> :
         active === "Kamera" ? <ScreenshotStudio p={defaults} ws={null} symbol="AAA" onClose={close}/> :
         active && <Modal title={active} close={close}><input/><button onClick={close}>Abbrechen</button></Modal>}
      </>;
    }
    createRoot(document.querySelector("main")).render(<Fixture/>);
  `, ["style.css", "market/market.css"]);
  const inside = () => page.evaluate(() => document.activeElement?.closest("dialog")?.matches(":modal"));
  for (const name of ["Statistik","Kamera","Dashboard anpassen","Befehl oder Symbol","Shortcuts"]) {
    const trigger = page.getByRole("button", {name, exact:true});
    await trigger.press("Enter");
    await page.locator("dialog[open]").waitFor();
    assert.ok(await inside(), name);
    if (name === "Kamera") assert.equal(await page.evaluate(() => document.activeElement.tagName), "INPUT");
    for (const key of ["Shift+Tab","Shift+Tab","Tab","Tab","Tab"]) {
      await page.keyboard.press(key);
      assert.ok(await inside(), `${name}: ${key}`);
    }
    await page.keyboard.press("Escape");
    await page.locator("dialog").waitFor({state:"detached"});
    assert.ok(await trigger.evaluate(b => b === document.activeElement));
    await page.keyboard.press("Tab");
    assert.equal(await page.evaluate(() => document.activeElement.tagName), "BUTTON");
  }
  for (const name of ["Abbrechen","Schließen"]) {
    const trigger = page.getByRole("button", {name:"Shortcuts"});
    await trigger.press("Enter");
    await page.getByRole("button", {name, exact:true}).click();
    assert.ok(await trigger.evaluate(b => b === document.activeElement));
  }
});
