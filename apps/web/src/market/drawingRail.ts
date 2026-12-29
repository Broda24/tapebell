/**
 * Tapebell chrome for Vela's shared drawing toolbar.
 *
 * Vela scrolls its vertical tool rail natively. We keep that scroll container
 * (wheel, trackpad, keyboard and focus behaviour stay native) but replace the
 * visible scrollbar with two translucent chevron buttons at the rail's ends.
 * Only the direction that can actually scroll is shown, and at either edge the
 * first/last tool remains uncovered and directly clickable.
 */

const RAIL_HOST_CLASS = "tb-vela-rail-host";
const RAIL_OVERFLOW_CLASS = "tb-vela-rail-overflow";
const RAIL_ARROW_CLASS = "tb-vela-rail-arrow";
const RAIL_TOOL_STEP = 34;
const RAIL_ARROW_FALLBACK_HEIGHT = 32;
const EDGE_EPSILON = 1;

const CHEVRON_UP =
  '<svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3.5 10 8 5.5l4.5 4.5"/></svg>';
const CHEVRON_DOWN =
  '<svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3.5 6 8 10.5 12.5 6"/></svg>';

type Edge = "up" | "down";

interface RailArrow {
  button: HTMLButtonElement;
  edge: Edge;
}

function makeArrow(edge: Edge): RailArrow {
  const button = document.createElement("button");
  button.type = "button";
  button.className = `${RAIL_ARROW_CLASS} ${RAIL_ARROW_CLASS}--${edge}`;
  button.dataset.edge = edge;
  button.setAttribute(
    "aria-label",
    edge === "up"
      ? "Werkzeugleiste nach oben scrollen"
      : "Werkzeugleiste nach unten scrollen",
  );
  button.hidden = true;
  button.innerHTML = edge === "up" ? CHEVRON_UP : CHEVRON_DOWN;
  return { button, edge };
}

function focusableTools(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLButtonElement>("button")).filter(
    (button) =>
      !button.disabled &&
      button.tabIndex >= 0 &&
      button.getClientRects().length > 0,
  );
}

function enhanceDrawingRail(root: HTMLElement, host: HTMLElement): () => void {
  host.classList.add(RAIL_HOST_CLASS);

  const arrows: Record<Edge, RailArrow> = {
    up: makeArrow("up"),
    down: makeArrow("down"),
  };
  host.append(arrows.up.button, arrows.down.button);

  let disposed = false;
  let frame = 0;

  const focusToolAtEdge = (edge: "start" | "end") => {
    const tools = focusableTools(root);
    const target = edge === "start" ? tools[0] : tools[tools.length - 1];
    target?.focus({ preventScroll: true });
  };

  const setArrowVisible = (edge: Edge, visible: boolean) => {
    const { button } = arrows[edge];
    if (button.hidden === !visible) return;
    const hadFocus = !button.hidden && document.activeElement === button;
    button.hidden = !visible;
    if (hadFocus) {
      // Keep keyboard focus inside the rail instead of dropping it to <body>.
      focusToolAtEdge(edge === "up" ? "start" : "end");
    }
  };

  const update = () => {
    if (disposed) return;
    const maxScroll = root.scrollHeight - root.clientHeight;
    const scrollable =
      root.getClientRects().length > 0 &&
      root.clientHeight > 0 &&
      maxScroll > EDGE_EPSILON;
    const top = root.scrollTop;
    const canUp = scrollable && top > EDGE_EPSILON;
    const canDown = scrollable && top < maxScroll - EDGE_EPSILON;
    setArrowVisible("up", canUp);
    setArrowVisible("down", canDown);
    root.classList.toggle(RAIL_OVERFLOW_CLASS, canUp || canDown);
  };

  const queueUpdate = () => {
    if (disposed || frame) return;
    frame = window.requestAnimationFrame(() => {
      frame = 0;
      update();
    });
  };

  const onScroll = () => update();

  const arrowHeight = (arrow: RailArrow) =>
    arrow.button.hidden
      ? 0
      : arrow.button.offsetHeight || RAIL_ARROW_FALLBACK_HEIGHT;

  const ensureFocusVisible = (target: HTMLElement) => {
    if (!root.contains(target) || target.getClientRects().length === 0) return;
    const rootRect = root.getBoundingClientRect();
    const targetRect = target.getBoundingClientRect();
    const visibleTop = rootRect.top + arrowHeight(arrows.up);
    const visibleBottom = rootRect.bottom - arrowHeight(arrows.down);
    if (targetRect.top < visibleTop) {
      root.scrollTop -= visibleTop - targetRect.top;
      update();
    } else if (targetRect.bottom > visibleBottom) {
      root.scrollTop += targetRect.bottom - visibleBottom;
      update();
    }
  };

  const onFocusIn = (event: FocusEvent) => {
    const target = event.target;
    if (target instanceof HTMLElement && root.contains(target)) {
      ensureFocusVisible(target);
    }
  };

  const onWheel = (event: WheelEvent) => {
    const target = event.target;
    const onArrow =
      target instanceof Node &&
      (arrows.up.button.contains(target) ||
        arrows.down.button.contains(target));
    // The rail and Vela's flyouts keep their native scrolling untouched.
    if (!onArrow || event.ctrlKey) return;
    const maxScroll = root.scrollHeight - root.clientHeight;
    if (maxScroll <= 0) return;
    let delta = event.deltaY;
    if (event.deltaMode === 1) delta *= RAIL_TOOL_STEP;
    else if (event.deltaMode === 2) delta *= root.clientHeight;
    if (delta === 0) return;
    // The chevrons sit above the scroll container, so forward wheel input there.
    event.preventDefault();
    event.stopPropagation();
    root.scrollTop = Math.min(maxScroll, Math.max(0, root.scrollTop + delta));
    update();
  };

  const scrollRail = (edge: Edge) => {
    const maxScroll = root.scrollHeight - root.clientHeight;
    if (maxScroll <= 0) return;
    const reduceMotion =
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const step = Math.max(
      RAIL_TOOL_STEP * 2,
      Math.round(root.clientHeight * 0.72),
    );
    const nextTop = Math.min(
      maxScroll,
      Math.max(0, root.scrollTop + (edge === "up" ? -step : step)),
    );
    root.scrollTo({
      top: nextTop,
      behavior: reduceMotion ? "auto" : "smooth",
    });
    update();
  };

  const onUpClick = () => scrollRail("up");
  const onDownClick = () => scrollRail("down");

  arrows.up.button.addEventListener("click", onUpClick);
  arrows.down.button.addEventListener("click", onDownClick);
  root.addEventListener("scroll", onScroll, { passive: true });
  root.addEventListener("focusin", onFocusIn);
  host.addEventListener("wheel", onWheel, { passive: false });
  window.addEventListener("resize", queueUpdate, { passive: true });

  let resizeObserver: ResizeObserver | null = null;
  if (typeof ResizeObserver !== "undefined") {
    resizeObserver = new ResizeObserver(queueUpdate);
    resizeObserver.observe(root);
    resizeObserver.observe(host);
  }

  const mutationObserver = new MutationObserver(queueUpdate);
  mutationObserver.observe(root, {
    childList: true,
    attributes: true,
    attributeFilter: ["style", "data-collapsed"],
  });

  update();

  return () => {
    disposed = true;
    if (frame) window.cancelAnimationFrame(frame);
    resizeObserver?.disconnect();
    mutationObserver.disconnect();
    window.removeEventListener("resize", queueUpdate);
    root.removeEventListener("scroll", onScroll);
    root.removeEventListener("focusin", onFocusIn);
    host.removeEventListener("wheel", onWheel);
    arrows.up.button.removeEventListener("click", onUpClick);
    arrows.down.button.removeEventListener("click", onDownClick);
    arrows.up.button.remove();
    arrows.down.button.remove();
    host.classList.remove(RAIL_HOST_CLASS);
    root.classList.remove(RAIL_OVERFLOW_CLASS);
  };
}

/**
 * Enhance every Vela drawing rail in a workspace container. Only the dedicated
 * `.vela-ws-toolbar` host is used, so the chevrons can never overlay the chart.
 */
export function attachVelaDrawingRails(container: HTMLElement): () => void {
  const disposers: Array<() => void> = [];
  const rails = container.querySelectorAll<HTMLElement>(
    ".vela-ws-toolbar > .vela-dtb",
  );
  for (const root of rails) {
    const host = root.parentElement;
    if (host) disposers.push(enhanceDrawingRail(root, host));
  }
  return () => {
    for (const dispose of disposers) dispose();
  };
}
