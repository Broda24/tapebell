import type { VelaWorkspace } from "@luxalgo/vela/workspace";

export function openCellPicker(
  ws: Pick<VelaWorkspace, "cells" | "setActiveCell">,
  id: string,
  search: (select: (symbol: string) => void) => void,
) {
  const target = ws.cells().find((cell) => cell.id === id);
  if (!target) return;
  ws.setActiveCell(id);
  search((symbol) => {
    // Let Vela propagate an explicit symbol link. Never retarget a replaced cell.
    if (ws.cells().includes(target)) target.setSymbol(symbol);
  });
}
