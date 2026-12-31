import { useEffect, useRef, useState } from "react";

const key = "tapebell.dashboard.layout.v1";
export const defaultLayout = {
  left: 24,
  right: 27,
  sort: "none" as "none" | "ascending" | "descending",
};
const clamp = (value: number) => Math.min(33, Math.max(23, Math.round(value)));

function loadLayout(): typeof defaultLayout {
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? "null");
    if (
      Number.isFinite(value?.left) &&
      Number.isFinite(value?.right) &&
      ["none", "ascending", "descending"].includes(value.sort)
    ) {
      return {
        left: clamp(value.left),
        right: clamp(value.right),
        sort: value.sort,
      };
    }
  } catch {
    /* Storage is optional. */
  }
  return defaultLayout;
}

export function useDashboardLayout() {
  const [layout, setLayout] = useState(loadLayout);
  const drag = useRef<AbortController | null>(null);
  useEffect(() => () => drag.current?.abort(), []);
  useEffect(() => {
    try {
      localStorage.setItem(key, JSON.stringify(layout));
    } catch {
      /* In memory only. */
    }
  }, [layout]);
  const separator = (side: "left" | "right") => {
    const left = side === "left";
    const resize = (width: number) =>
      setLayout((previous) => {
        const next = clamp(width);
        return previous[side] === next
          ? previous
          : { ...previous, [side]: next };
      });
    return (
      <div
        role="separator"
        className="dh-divider"
        tabIndex={0}
        aria-orientation="vertical"
        aria-label={left ? "Breite der Watchlist" : "Breite der Termine"}
        aria-valuenow={layout[side]}
        aria-valuemin={23}
        aria-valuemax={33}
        aria-valuetext={`${layout[side]} Prozent`}
        title="Ziehen oder Pfeiltasten · Doppelklick für Standardbreite"
        onDoubleClick={() => resize(defaultLayout[side])}
        onKeyDown={(event) => {
          if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
          event.preventDefault();
          resize(
            layout[side] + ((event.key === "ArrowLeft") === left ? -1 : 1),
          );
        }}
        onPointerDown={(event) => {
          if (!event.isPrimary || event.button !== 0 || drag.current) return;
          const handle = event.currentTarget;
          const { pointerId, clientX } = event;
          const width = handle.parentElement!.getBoundingClientRect().width - 24;
          const controller = new AbortController();
          drag.current = controller;
          const options = { signal: controller.signal };
          const stop = () => {
            controller.abort();
            drag.current = null;
          };
          const end = (e: PointerEvent) => {
            if (e.pointerId === pointerId) stop();
          };
          window.addEventListener("pointermove", e => {
            if (e.pointerId !== pointerId) return;
            if (!e.buttons) return stop();
            const delta = (e.clientX - clientX) * 100 / width;
            resize(layout[side] + (left ? delta : -delta));
          }, options);
          window.addEventListener("pointerup", end, options);
          window.addEventListener("pointercancel", end, options);
          window.addEventListener("blur", stop, options);
          handle.addEventListener("lostpointercapture", end, options);
          handle.setPointerCapture(pointerId);
        }}
      />
    );
  };
  return { layout, setLayout, separator };
}
