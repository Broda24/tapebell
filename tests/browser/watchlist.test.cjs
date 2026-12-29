// Optional local Chromium fixture. No HTTP server, data access or application account.
const test = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { offlinePage } = require("./offline.cjs");

test("D00: price, percent and removal fit before the sparkline", async (t) => {
    const page = await offlinePage(t);
    const css = readFileSync("apps/web/src/insights/dashboardHome.css", "utf8");
    const rows = [["AAPL", "180,50", "+0,35 %"], ["SAP.DE", "250,01", "−10,55 %"]];
    await page.setContent(`<style>${css}</style>
      <div class="dh-root"><div class="dh-main-grid"><section class="dh-card dh-watchlist">
      <div class="dh-card-body"><div class="dh-watch-scroll"><table class="dh-table dh-watch-table">
      <thead><tr><th>Symbol</th><th>Verlauf</th><th>Kurs · USD</th><th>Heute</th><th></th></tr></thead>
      <tbody>${rows.map(([symbol, price, change]) => `<tr class="dh-watch-row">
        <td><button class="dh-symbol-link">${symbol}</button></td><td><svg width="44"></svg></td>
        <td class="dh-num">${price}</td><td class="dh-num">${change}</td>
        <td class="dh-row-action"><button class="tool">×</button></td></tr>`).join("")}</tbody>
      </table></div></div></section></div></div>`);
    for (const width of [1024, 1280, 1584]) {
      await page.setViewportSize({width, height: 900});
      for (const scale of [1, 1.5]) {
        await page.evaluate((scale) => {
          for (const cell of document.querySelectorAll("th, td, button"))
            cell.style.fontSize = `${12 * scale}px`;
        }, scale);
        assert.ok(await page.locator("th:nth-child(3),.dh-num").evaluateAll((cells) =>
          cells.every(cell => cell.clientWidth >= cell.scrollWidth)));
        const remove = page.locator(".dh-row-action button").first();
        await remove.focus();
        assert.ok((await remove.boundingBox()).width >= 24);
        assert.equal(await remove.evaluate(b => getComputedStyle(b.parentElement).opacity), "1");
      }
    }
});
