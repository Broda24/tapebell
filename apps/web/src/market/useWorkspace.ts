import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import type {
  CellSeed,
  SyncOptions,
  VelaWorkspace,
} from "@luxalgo/vela/workspace";
import type { Profile } from "@tapebell/contracts";
import {
  consumeNavigationSymbol,
  describeMarketError,
  getWorkspace,
  MarketError,
  saveWorkspace,
} from "./client";
import {
  bareSymbol,
  TapebellProvider,
  VELA_VERSION,
  velaSymbol,
} from "./provider";
import { MarketStatusStore } from "./status";
import {
  loadLocalWorkspace,
  saveConflictCopy,
  saveLocalWorkspace,
} from "./storage";
import { createMarketWorkspace, localeOptions } from "./vela";

export interface UseWorkspaceOptions {
  /** Local and server workspace id: "desk" (single chart) or "grid" (D02). */
  id: string;
  layout: false | string;
  cells?: Record<string, CellSeed>;
  /** Initial chart symbol (first paint / fresh workspace). */
  seedSymbol?: string;
  /** Shell navigation symbol that overrides the active chart when it changes. */
  symbol?: string;
  /** Applied together with `symbol` when following navigation (e.g. D00 handoff). */
  followTimeframe?: string;
  timeframe?: string;
  p: Profile;
  drawingToolbar?: boolean;
  sync?: SyncOptions;
  followSymbol?: boolean;
}

export interface WorkspaceConflict {
  serverRevision: number;
}

export interface WorkspaceController {
  containerRef: RefObject<HTMLDivElement | null>;
  ws: VelaWorkspace | null;
  store: MarketStatusStore;
  ready: boolean;
  initError: string | null;
  savedAt: number | null;
  revision: number;
  dirty: boolean;
  syncing: boolean;
  notice: string | null;
  conflict: WorkspaceConflict | null;
  saveNow: () => Promise<void>;
  saveServer: () => Promise<void>;
  loadServer: () => Promise<void>;
  dismissNotice: () => void;
  clearConflict: () => void;
  showNotice: (message: string) => void;
}

/** One-shot per mount: explicit navigation symbol from go(page, symbol) or shell diff. */
export function useNavigationSymbol(symbol: string, p: Profile): string {
  const [value] = useState(() => consumeNavigationSymbol(symbol, p));
  return value;
}

export function useWorkspace(
  options: UseWorkspaceOptions,
): WorkspaceController {
  const { id } = options;
  const optionsRef = useRef(options);
  optionsRef.current = options;

  const containerRef = useRef<HTMLDivElement | null>(null);
  const wsRef = useRef<VelaWorkspace | null>(null);
  const syncRef = useRef<{
    flush: () => Promise<void>;
    baseline: () => void;
  } | null>(null);
  const providerRef = useRef<TapebellProvider | null>(null);
  const storeRef = useRef<MarketStatusStore | null>(null);
  if (!storeRef.current) storeRef.current = new MarketStatusStore();
  const store = storeRef.current;

  const revisionRef = useRef(0);
  const savedAtRef = useRef<number | null>(null);
  const dirtyRef = useRef(false);
  const syncingRef = useRef(false);
  const noticeTimer = useRef<number | undefined>(undefined);

  const [ws, setWs] = useState<VelaWorkspace | null>(null);
  const [ready, setReady] = useState(false);
  const [initError, setInitError] = useState<string | null>(null);
  const [savedAt, setSavedAt] = useState<number | null>(null);
  const [revision, setRevision] = useState(0);
  const [dirty, setDirty] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [conflict, setConflict] = useState<WorkspaceConflict | null>(null);

  const showNotice = useCallback((message: string) => {
    if (noticeTimer.current) window.clearTimeout(noticeTimer.current);
    setNotice(message);
    noticeTimer.current = window.setTimeout(() => setNotice(null), 8000);
  }, []);

  const dismissNotice = useCallback(() => {
    if (noticeTimer.current) window.clearTimeout(noticeTimer.current);
    setNotice(null);
  }, []);

  useEffect(() => {
    return () => {
      if (noticeTimer.current) window.clearTimeout(noticeTimer.current);
    };
  }, []);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    let cancelled = false;
    let timer: number | undefined;
    let lastSavedJson = "";
    let pendingState: unknown = null;
    const opts = optionsRef.current;

    const seed = opts.seedSymbol ?? opts.symbol;
    const provider = new TapebellProvider(store, [
      ...opts.p.watchlist,
      ...(seed ? [seed] : []),
      ...(opts.symbol ? [opts.symbol] : []),
    ]);
    providerRef.current = provider;

    let workspace: VelaWorkspace;
    try {
      workspace = createMarketWorkspace(el, {
        layout: opts.layout,
        cells: opts.cells,
        symbol: seed ? velaSymbol(seed) : undefined,
        timeframe: opts.timeframe,
        provider,
        p: opts.p,
        drawingToolbar: opts.drawingToolbar,
        sync: opts.sync,
      });
    } catch (error) {
      provider.dispose();
      setInitError(describeMarketError(error));
      return;
    }
    wsRef.current = workspace;
    setWs(workspace);
    revisionRef.current = 0;
    dirtyRef.current = false;

    const persistLocal = async (force = false): Promise<void> => {
      if (!wsRef.current) return;
      const state = pendingState ?? workspace.getState();
      pendingState = null;
      const json = JSON.stringify(state);
      if (!force && json === lastSavedJson) return;
      const at = Date.now();
      const rev = revisionRef.current;
      const isDirty = dirtyRef.current;
      try {
        await saveLocalWorkspace({
          id: opts.id,
          state,
          revision: rev,
          savedAt: at,
          dirty: isDirty,
        });
        lastSavedJson = json;
        if (cancelled) return;
        savedAtRef.current = at;
        setSavedAt(at);
      } catch {
        if (!cancelled) {
          showNotice(
            "Lokales Speichern fehlgeschlagen. Browser-Speicher prüfen.",
          );
        }
      }
    };

    const baseline = () => {
      if (timer) {
        window.clearTimeout(timer);
        timer = undefined;
      }
      pendingState = null;
      try {
        lastSavedJson = JSON.stringify(workspace.getState());
      } catch {
        lastSavedJson = "";
      }
    };

    const schedule = () => {
      let state: unknown;
      try {
        state = workspace.getState();
      } catch {
        return;
      }
      const json = JSON.stringify(state);
      if (json === lastSavedJson) return;
      pendingState = state;
      dirtyRef.current = true;
      setDirty(true);
      if (timer) window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        timer = undefined;
        void persistLocal();
      }, 450);
    };

    const offState = workspace.on("state:changed", schedule);

    const flush = () => {
      if (timer) {
        window.clearTimeout(timer);
        timer = undefined;
      }
      if (dirtyRef.current) void persistLocal();
    };
    const onVisibility = () => {
      if (document.visibilityState === "hidden") flush();
    };
    window.addEventListener("beforeunload", flush);
    document.addEventListener("visibilitychange", onVisibility);
    syncRef.current = {
      flush: () => persistLocal(true),
      baseline,
    };

    void (async () => {
      try {
        const local = await loadLocalWorkspace(opts.id);
        if (cancelled) return;
        if (local) {
          workspace.applyState(local.state);
          baseline();
          revisionRef.current = local.revision;
          setRevision(local.revision);
          savedAtRef.current = local.savedAt;
          setSavedAt(local.savedAt);
          dirtyRef.current = local.dirty;
          setDirty(local.dirty);
        }
      } catch {
        if (!cancelled) {
          showNotice(
            "Lokaler Workspace-Cache nicht lesbar. Es wird ein neuer Stand verwendet.",
          );
        }
      }
      if (!cancelled) setReady(true);
    })();

    return () => {
      cancelled = true;
      if (timer) window.clearTimeout(timer);
      offState();
      window.removeEventListener("beforeunload", flush);
      document.removeEventListener("visibilitychange", onVisibility);
      if (dirtyRef.current && wsRef.current) {
        try {
          const state = workspace.getState();
          void saveLocalWorkspace({
            id: opts.id,
            state,
            revision: revisionRef.current,
            savedAt: Date.now(),
            dirty: true,
          }).catch(() => undefined);
        } catch {
          // Chart already torn down; the last debounced save remains.
        }
      }
      syncRef.current = null;
      if (wsRef.current === workspace) wsRef.current = null;
      workspace.destroy();
      provider.dispose();
      providerRef.current = null;
    };
  }, [id, store, showNotice]);

  // Update provider symbol index when the watchlist changes.
  const watchlistKey = options.p.watchlist.join(",");
  useEffect(() => {
    const current = optionsRef.current;
    providerRef.current?.setSymbols([
      ...current.p.watchlist,
      ...(current.seedSymbol ? [current.seedSymbol] : []),
      ...(current.symbol ? [current.symbol] : []),
    ]);
  }, [watchlistKey]);

  // Follow profile display settings without rebuilding the workspace.
  useEffect(() => {
    const workspace = wsRef.current;
    if (!workspace) return;
    workspace.setTimezone(options.p.zone);
    workspace.setLocale(localeOptions(options.p));
  }, [options.p.zone, options.p.locale, options.p.clock24, ready]);

  // Switch the active chart when the shell passes a different symbol.
  const symbol = options.symbol;
  const followSymbol = options.followSymbol ?? false;
  const followTimeframe = options.followTimeframe;
  useEffect(() => {
    const workspace = wsRef.current;
    if (!workspace || !followSymbol || !symbol || !ready) return;
    const target = bareSymbol(symbol);
    const current = bareSymbol(workspace.chart.market.symbol ?? "");
    const currentTimeframe = workspace.active.timeframe;
    const timeframe =
      followTimeframe && followTimeframe !== currentTimeframe
        ? followTimeframe
        : undefined;
    if (current === target && !timeframe) return;
    void workspace.chart
      .setMarket({
        symbol: velaSymbol(target),
        ...(timeframe ? { timeframe } : {}),
      })
      .catch(() => undefined);
  }, [symbol, followSymbol, followTimeframe, ready]);

  const saveNow = useCallback(async () => {
    await syncRef.current?.flush();
  }, []);

  const saveServer = useCallback(async () => {
    const workspace = wsRef.current;
    if (!workspace || syncingRef.current) return;
    syncingRef.current = true;
    setSyncing(true);
    let state: unknown;
    try {
      await syncRef.current?.flush();
      state = workspace.getState();
      const record = await saveWorkspace({
        id,
        revision: revisionRef.current,
        schemaVersion: 1,
        velaVersion: VELA_VERSION,
        state,
      });
      revisionRef.current = record.revision;
      setRevision(record.revision);
      dirtyRef.current = false;
      setDirty(false);
      setConflict(null);
      syncRef.current?.baseline();
      const at = Date.now();
      savedAtRef.current = at;
      setSavedAt(at);
      await saveLocalWorkspace({
        id,
        state,
        revision: record.revision,
        savedAt: at,
        dirty: false,
      }).catch(() => undefined);
      showNotice(
        `Workspace auf dem Server gesichert (Rev. ${record.revision}).`,
      );
    } catch (error) {
      if (error instanceof MarketError && error.status === 409) {
        const current = error.body?.current as
          { revision?: unknown } | null | undefined;
        await saveConflictCopy(id, state, revisionRef.current).catch(
          () => undefined,
        );
        setConflict({
          serverRevision:
            typeof current?.revision === "number" ? current.revision : -1,
        });
        showNotice(
          "Serverstand ist neuer. Dein lokaler Stand bleibt erhalten und wurde als Konfliktkopie gesichert.",
        );
      } else {
        showNotice(
          `Server-Speichern fehlgeschlagen: ${describeMarketError(error)}`,
        );
      }
    } finally {
      syncingRef.current = false;
      setSyncing(false);
    }
  }, [id, showNotice]);

  const loadServer = useCallback(async () => {
    const workspace = wsRef.current;
    if (!workspace || syncingRef.current) return;
    syncingRef.current = true;
    setSyncing(true);
    try {
      const record = await getWorkspace(id);
      const localState = workspace.getState();
      if (dirtyRef.current || revisionRef.current > 0) {
        await saveConflictCopy(id, localState, revisionRef.current).catch(
          () => undefined,
        );
      }
      workspace.applyState(record.state);
      syncRef.current?.baseline();
      revisionRef.current = record.revision;
      setRevision(record.revision);
      dirtyRef.current = false;
      setDirty(false);
      setConflict(null);
      const at = Date.now();
      savedAtRef.current = at;
      setSavedAt(at);
      await saveLocalWorkspace({
        id,
        state: workspace.getState(),
        revision: record.revision,
        savedAt: at,
        dirty: false,
      }).catch(() => undefined);
      showNotice(`Serverstand geladen (Rev. ${record.revision}).`);
    } catch (error) {
      if (error instanceof MarketError && error.status === 404) {
        showNotice("Noch kein Workspace auf dem Server gespeichert.");
      } else {
        showNotice(
          `Serverstand laden fehlgeschlagen: ${describeMarketError(error)}`,
        );
      }
    } finally {
      syncingRef.current = false;
      setSyncing(false);
    }
  }, [id, showNotice]);

  const clearConflict = useCallback(() => setConflict(null), []);

  return {
    containerRef,
    ws,
    store,
    ready,
    initError,
    savedAt,
    revision,
    dirty,
    syncing,
    notice,
    conflict,
    saveNow,
    saveServer,
    loadServer,
    dismissNotice,
    clearConflict,
    showNotice,
  };
}
