import assert from "node:assert/strict";
import test from "node:test";
import { changeDock } from "../apps/web/src/market/chartDock";

for (const watchlist of [true, false]) {
  test(`D01: switch tools and restore watchlist=${watchlist}`, () => {
    const start = { watchlist, panel: null };
    const layout = changeDock(start, "layout");
    assert.equal(layout.panel, "layout");
    assert.deepEqual(changeDock(layout, "layout"), start);
    const notes = changeDock(changeDock(layout, "calendar"), "notes");
    assert.equal(notes.panel, "notes");
    assert.deepEqual(changeDock(notes, "close"), start);
    const visible = changeDock(notes, "watchlist");
    assert.deepEqual(visible, { watchlist: true, panel: null });
    assert.deepEqual(changeDock(visible, "watchlist"), { watchlist: false, panel: null });
  });
}
