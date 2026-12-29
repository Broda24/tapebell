import assert from "node:assert/strict";
import test from "node:test";
import { openCellPicker } from "../apps/web/src/market/cellPicker";

test("D02: one activation opens a picker bound to the exact empty cell", () => {
  const values = ["AAPL", "NVDA", "", ""];
  const cells = values.map((_, i) => ({
    id: `c${i + 1}`, setSymbol: (value: string) => { values[i] = value; },
  }));
  let active = "c2";
  const ws = { cells: () => cells, setActiveCell: (id: string) => { active = id; } };
  const selections: ((symbol: string) => void)[] = [];
  for (const id of ["c3", "c3", "c4"]) {
    openCellPicker(ws as never, id, (select) => selections.push(select));
    assert.equal(active, id);
  }
  assert.equal(selections.length, 3);
  assert.deepEqual(values, ["AAPL", "NVDA", "", ""]); // cancel without selecting
  selections[1]("MSFT");
  assert.deepEqual(values, ["AAPL", "NVDA", "MSFT", ""]);
  cells.pop();
  selections[2]("SPY");
  assert.equal(values[3], "");
});
