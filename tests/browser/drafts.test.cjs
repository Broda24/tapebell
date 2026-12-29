const test = require("node:test");
const assert = require("node:assert/strict");
const { offlinePage, mount } = require("./offline.cjs");

test("D18/D22: route changes keep unsaved text, name and profile fields only in memory", async (t) => {
  const page = await offlinePage(t);
  page.setDefaultTimeout(5000);
  page.on("pageerror", e => t.diagnostic(e.message));
  await mount(page, `
    import {createRoot} from "react-dom/client";
    import {useEffect, useRef, useState} from "react";
    import {DraftContext} from "./apps/web/src/drafts";
    import {PineStudio} from "./apps/web/src/pine/studio";
    import {ProfilePage} from "./apps/web/src/Profile";
    import {defaults} from "@tapebell/contracts";
    window.writes = [];
    window.fetch = async (path, opts) => {
      if (opts?.method && opts.method !== "GET") window.writes.push(path);
      return Response.json({scripts:[]});
    };
    const profile = {...defaults, ready:true};
    function App() {
      const drafts = useRef({});
      const [route, setRoute] = useState(location.hash);
      useEffect(() => {
        const change = () => setRoute(location.hash);
        window.addEventListener("hashchange", change);
        return () => window.removeEventListener("hashchange", change);
      }, []);
      return <DraftContext.Provider value={drafts}>
        <nav>{["studio","settings","dashboard"].map(name =>
          <a key={name} href={"#"+name}>{name}</a>)}</nav>
        <section key={route}>
          {route==="#studio" && <PineStudio p={profile} symbol="AAPL"/>}
          {route==="#settings" && <ProfilePage initial={profile} clearSaveError={()=>{}}/>}
        </section>
      </DraftContext.Provider>
    }
    createRoot(document.querySelector("main")).render(<App/>);
  `, [], [{name:"chart-stub",setup(build) {
    build.onResolve({filter:/^\.\/chart$/}, () => ({path:"chart",namespace:"fixture"}));
    build.onLoad({filter:/.*/,namespace:"fixture"}, () => ({contents:"export const PineChart=()=>null"}));
  }}]);
  const go = name => page.getByRole("link",{name,exact:true}).click();
  await go("studio");
  const name = page.getByLabel("Skriptname");
  await name.fill("Testentwurf");
  const editor = page.locator(".cm-content");
  await editor.press("Control+a");
  await page.keyboard.insertText('indicator("Testentwurf")');
  await go("dashboard");
  await go("studio");
  assert.equal(await name.inputValue(), "Testentwurf");
  assert.match(await editor.innerText(), /Testentwurf/);
  await go("settings");
  const clock = page.getByLabel("24-Stunden-Uhr");
  const original = await clock.isChecked();
  await clock.click();
  await go("dashboard");
  await page.goBack();
  assert.equal(await clock.isChecked(), !original);
  await page.goForward();
  await clock.waitFor({state:"detached"});
  await go("settings");
  assert.equal(await clock.isChecked(), !original);
  await page.getByRole("button", {name:"Verwerfen"}).click();
  await go("dashboard");
  await go("settings");
  assert.equal(await clock.isChecked(), original);
  assert.deepEqual(await page.evaluate(() => window.writes), []);
});
