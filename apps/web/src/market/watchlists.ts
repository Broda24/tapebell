import {
  profile as profileSchema,
  symbols as symbolsSchema,
  tickerSymbol,
  watchlistName,
  type Profile,
} from "@tapebell/contracts";

/** Muss zu den Grenzen in packages/contracts/index.ts passen. */
export const MAX_WATCHLISTS = 4;
export const MAX_TOTAL_SYMBOLS = 300;
export const MAX_PROFILE_BYTES = 16_384;
export const DEFAULT_WATCHLIST_NAME = "Standard";

export interface NamedWatchlist {
  name: string;
  symbols: string[];
}

export interface WatchlistState {
  /** Alle Listen in Anzeigereihenfolge; die aktive Liste trägt p.watchlist. */
  lists: NamedWatchlist[];
  active: string;
  /** true, wenn Legacy-Profil (ohne watchlists/activeWatchlist) oder Abgleich nötig. */
  migrated: boolean;
}

export type BuildResult =
  { ok: true; profile: Profile } | { ok: false; error: string };

function cloneLists(lists: NamedWatchlist[]): NamedWatchlist[] {
  return lists.map((list) => ({
    name: list.name,
    symbols: [...list.symbols],
  }));
}

export function nameError(raw: string): string | null {
  const parsed = watchlistName.safeParse(raw);
  if (parsed.success) return null;
  return "Name: 1–32 Zeichen, Beginn mit Buchstabe/Zahl, danach Buchstaben, Zahlen, Leerzeichen, . _ - (Umlaute erlaubt).";
}

export function cleanName(raw: string): string {
  return raw.trim();
}

/**
 * Liest den Watchlist-Zustand aus dem Profil und migriert Altprofile ohne
 * Zusatzfelder zu einer aktiven Liste „Standard“. p.watchlist ist für die
 * aktive Liste immer maßgeblich, auch wenn D22 sie außerhalb dieses Moduls
 * geändert hat.
 */
export function readWatchlists(p: Profile): WatchlistState {
  const storedActive = p.activeWatchlist?.trim() ?? "";
  const storedLists = p.watchlists ?? [];
  const activeName =
    storedActive || storedLists[0]?.name || DEFAULT_WATCHLIST_NAME;

  const lists: NamedWatchlist[] = storedLists.map((list) => ({
    name: list.name.trim(),
    symbols: [...list.symbols],
  }));

  let migrated = !p.watchlists || !p.activeWatchlist;
  const activeEntry = lists.find((list) => list.name === activeName);
  if (activeEntry) {
    const current = activeEntry.symbols;
    if (
      current.length !== p.watchlist.length ||
      current.some((symbol, index) => symbol !== p.watchlist[index])
    ) {
      activeEntry.symbols = [...p.watchlist];
      migrated = true;
    }
  } else {
    // Aktive Liste fehlt im Array (Legacy oder externe Änderung): als aktive Liste führen.
    lists.push({ name: activeName, symbols: [...p.watchlist] });
    migrated = true;
  }
  return { lists, active: activeName, migrated };
}

export function profileBytes(p: Profile): number {
  return new TextEncoder().encode(
    JSON.stringify({ revision: Number.MAX_SAFE_INTEGER - 1, profile: p }),
  ).length;
}

function totalSymbols(lists: NamedWatchlist[]): number {
  return lists.reduce((sum, list) => sum + list.symbols.length, 0);
}

/** Validiert Listen, setzt p.watchlist auf die aktive Liste und prüft die 16-KB-Grenze. */
export function buildWatchlistProfile(
  p: Profile,
  listsInput: NamedWatchlist[],
  activeNameInput: string,
): BuildResult {
  if (listsInput.length < 1) {
    return {
      ok: false,
      error: "Mindestens eine Watchlist muss vorhanden sein.",
    };
  }
  if (listsInput.length > MAX_WATCHLISTS) {
    return {
      ok: false,
      error: `Höchstens ${MAX_WATCHLISTS} Watchlists werden unterstützt.`,
    };
  }
  const activeName = cleanName(activeNameInput);
  const lists: NamedWatchlist[] = [];
  const seenNames = new Set<string>();
  for (const raw of listsInput) {
    const parsedName = watchlistName.safeParse(raw.name);
    if (!parsedName.success)
      return { ok: false, error: nameError(raw.name) ?? "Name ungültig." };
    const name = parsedName.data;
    const key = name.toLowerCase();
    if (seenNames.has(key)) {
      return { ok: false, error: `Der Name „${name}“ wird bereits verwendet.` };
    }
    seenNames.add(key);
    const symbols = raw.symbols.map((symbol) => symbol.trim().toUpperCase());
    const parsedSymbols = symbolsSchema.safeParse(symbols);
    if (!parsedSymbols.success) {
      return {
        ok: false,
        error: `Liste „${name}“: ungültiges, doppeltes oder zu langes Symbol (max. 100 je Liste).`,
      };
    }
    lists.push({ name, symbols: parsedSymbols.data });
  }
  if (totalSymbols(lists) > MAX_TOTAL_SYMBOLS) {
    return {
      ok: false,
      error: `Höchstens ${MAX_TOTAL_SYMBOLS} Symbole über alle Watchlists (aktuell ${totalSymbols(lists)}).`,
    };
  }
  const activeList = lists.find((list) => list.name === activeName);
  if (!activeList) {
    return { ok: false, error: "Die aktive Watchlist wurde nicht gefunden." };
  }
  const next: Profile = {
    ...p,
    watchlist: [...activeList.symbols],
    activeWatchlist: activeList.name,
    watchlists: cloneLists(lists),
  };
  const parsed = profileSchema.safeParse(next);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return {
      ok: false,
      error: `Profil ungültig${issue?.path.length ? ` (${issue.path.join(".")})` : ""}: ${issue?.message ?? "Prüfung fehlgeschlagen"}`,
    };
  }
  // profileSchema liefert dieselben Felder; Felder mit Trim-Transformation übernehmen.
  const checked = parsed.data as Profile;
  const bytes = profileBytes(checked);
  if (bytes > MAX_PROFILE_BYTES) {
    return {
      ok: false,
      error: `Profil überschreitet ${MAX_PROFILE_BYTES} Bytes (${bytes} Bytes). Bitte Symbole oder Listen entfernen.`,
    };
  }
  return { ok: true, profile: checked };
}

/** Ändert nur die Symbole der aktiven Liste und behält alle übrigen Listen. */
export function withActiveSymbols(p: Profile, symbols: string[]): BuildResult {
  const state = readWatchlists(p);
  const lists = state.lists.map((list) =>
    list.name === state.active ? { ...list, symbols } : list,
  );
  return buildWatchlistProfile(p, lists, state.active);
}

export function addSymbolToActive(p: Profile, symbol: string): BuildResult {
  const clean = symbol.trim().toUpperCase();
  if (!tickerSymbol.safeParse(clean).success)
    return { ok: false, error: "Ungültiges Tickerformat." };
  if (p.watchlist.includes(clean)) {
    return {
      ok: false,
      error: `${clean} ist bereits in der aktiven Watchlist.`,
    };
  }
  if (p.watchlist.length >= 100)
    return { ok: false, error: "Die aktive Watchlist ist voll (100 Symbole)." };
  return withActiveSymbols(p, [...p.watchlist, clean]);
}

export function suggestedListName(lists: NamedWatchlist[]): string {
  const used = new Set(lists.map((list) => list.name.toLowerCase()));
  for (let index = lists.length + 1; index < 100; index += 1) {
    const candidate = `Liste ${index}`;
    if (!used.has(candidate.toLowerCase())) return candidate;
  }
  return "Neue Liste";
}

export function moveItem<T>(
  items: readonly T[],
  from: number,
  to: number,
): T[] {
  if (to < 0 || to >= items.length || from < 0 || from >= items.length) {
    return [...items];
  }
  const next = [...items];
  const [item] = next.splice(from, 1);
  if (item !== undefined) next.splice(to, 0, item);
  return next;
}
