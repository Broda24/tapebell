import { screenIds, type Screen } from "@tapebell/contracts";

/**
 * Readable, stable hash routes for every view. The legacy Dxx identifiers stay
 * accepted as input only and are canonicalised in place via replaceState.
 */
export const screenRoutes: Record<Screen, string> = {
  D00: "/dashboard",
  D01: "/charts",
  D02: "/charts/multi",
  D03: "/symbols",
  D04: "/charts/indicators",
  D05: "/charts/drawings",
  D06: "/alerts",
  D07: "/replay",
  D08: "/dashboard",
  D09: "/screener",
  D10: "/orders",
  D11: "/orders/review",
  D12: "/orders/depth",
  D13: "/portfolio",
  D14: "/orders/simulation",
  D15: "/copilot",
  D16: "/copilot/approvals",
  D17: "/copilot/mcp",
  D18: "/studio",
  D19: "/studio/debugger",
  D20: "/system/providers",
  D21: "/system/routing",
  D22: "/settings",
  D23: "/setup",
  D24: "/portfolio/risk",
  D25: "/calendar",
  D26: "/fundamentals",
  D27: "/options",
  D28: "/studio/backtests",
};

const pathToScreen = new Map<string, Screen>();
for (const screen of screenIds) {
  const path = screenRoutes[screen];
  // D08 is merged into the dashboard; only the dashboard owns that path.
  if (pathToScreen.has(path)) continue;
  pathToScreen.set(path, screen);
}
pathToScreen.set("/dashboard", "D00");

const aliases: Record<string, Screen> = {
  "/heute": "D00",
  "/maerkte": "D00",
  "/markets": "D00",
  "/multi-chart": "D02",
  "/search": "D03",
  "/paper": "D14",
  "/data-providers": "D20",
  "/data-routing": "D21",
};

/** Canonical hash (including leading #) for a screen. D08 resolves to dashboard. */
export function routeFor(screen: Screen): string {
  const target: Screen = screen === "D08" ? "D00" : screen;
  return `#${screenRoutes[target]}`;
}

export function routePath(screen: Screen): string {
  const target: Screen = screen === "D08" ? "D00" : screen;
  return screenRoutes[target];
}

export interface ParsedHash {
  screen: Screen | null;
  canonical: string | null;
  legacy: boolean;
  known: boolean;
}

/** Parse a location.hash or bare hash string. Never navigates. */
export function parseHash(hash: string): ParsedHash {
  const raw = hash.startsWith("#") ? hash.slice(1) : hash;
  if (!raw) return { screen: null, canonical: null, legacy: false, known: false };
  const legacyMatch = /^D(\d{2})$/i.exec(raw);
  if (legacyMatch) {
    const legacyId = `D${legacyMatch[1]}` as Screen;
    if ((screenIds as string[]).includes(legacyId)) {
      const target: Screen = legacyId === "D08" ? "D00" : legacyId;
      return {
        screen: target,
        canonical: routeFor(target),
        legacy: true,
        known: true,
      };
    }
    return { screen: null, canonical: null, legacy: true, known: false };
  }
  const path = `/${raw.replace(/^\/+/, "").replace(/\/+$/, "").toLowerCase()}`;
  const screen = pathToScreen.get(path) ?? aliases[path];
  if (screen) {
    return {
      screen,
      canonical: routeFor(screen),
      legacy: false,
      known: true,
    };
  }
  return { screen: null, canonical: null, legacy: false, known: false };
}

/** Resolve the current location for render, canonicalising legacy hashes in place. */
export function canonicalLocationHash(screen: Screen): void {
  const target = routeFor(screen);
  const desired = `${window.location.pathname}${window.location.search}${target}`;
  if (window.location.hash !== target) {
    window.history.replaceState(window.history.state, "", desired);
  }
}

export function resolveLocation(fallback: Screen): {
  screen: Screen;
  href: string;
} {
  const parsed = parseHash(window.location.hash);
  const fallbackScreen: Screen = fallback === "D08" ? "D00" : fallback;
  const screen = parsed.screen ?? fallbackScreen;
  const canonical = parsed.canonical ?? routeFor(fallbackScreen);
  if (window.location.hash !== canonical) {
    window.history.replaceState(
      window.history.state,
      "",
      `${window.location.pathname}${window.location.search}${canonical}`,
    );
  }
  return { screen, href: canonical };
}
