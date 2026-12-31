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
import { attachVelaDrawingRails } from "./drawingRail";
import {
  loadLocalWorkspace,
  saveConflictCopy,
  saveLocalWorkspace,
} from "./storage";
import {
  CHART_HISTORY_BARS,
  CHART_MULTI_HISTORY_BARS,
  createMarketWorkspace,
  localeOptions,
} from "./vela";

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
  onFollowError?: () => void;
  timeframe?: string;
  p: Profile;
  drawingToolbar?: boolean;
  sync?: SyncOptions;
  followSymbol?: boolean;
  chartRequest?: { symbol: string };
}

export interface WorkspaceConflict {
  serverRevision: number;
}

export type HostSearchMode = "symbol" | "compare" | "input";

export interface HostSearchRequest {
  id: number;
  mode: HostSearchMode;
  query: string;
  onSelect?: (symbol: string) => void;
}

export type ComparePlacement = "same" | "new-scale" | "new-pane";

export interface WorkspaceController {
  containerRef: RefObject<HTMLDivElement | null>;
  ws: VelaWorkspace | null;
  store: MarketStatusStore;
  ready: boolean;
  initError: string | null;
  savedAt: number | null;
  localStatus: "idle" | "changed" | "saving" | "saved" | "error";
  revision: number;
  dirty: boolean;
  syncing: boolean;
  notice: string | null;
  conflict: WorkspaceConflict | null;
  saveNow: () => Promise<boolean>;
  saveServer: () => Promise<void>;
  loadServer: () => Promise<void>;
  dismissNotice: () => void;
  clearConflict: () => void;
  showNotice: (message: string) => void;
  searchRequest: HostSearchRequest | null;
  closeSearch: () => void;
  openSymbolSearch: (onSelect: (symbol: string) => void) => void;
  pickSearch: (symbol: string) => void;
  addCompare: (symbol: string, placement: ComparePlacement) => void;
  removeCompare: (id: string) => void;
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
    flush: () => Promise<boolean>;
    baseline: () => void;
  } | null>(null);
  const providerRef = useRef<TapebellProvider | null>(null);
  const storeRef = useRef<MarketStatusStore | null>(null);
  if (!storeRef.current) storeRef.current = new MarketStatusStore();
  const store = storeRef.current;

  const revisionRef = useRef(0);
  const dirtyRef = useRef(false);
  const syncingRef = useRef(false);
  const noticeTimer = useRef<number | undefined>(undefined);

  const [ws, setWs] = useState<VelaWorkspace | null>(null);
  const [ready, setReady] = useState(false);
  const [initError, setInitError] = useState<string | null>(null);
  const [savedAt, setSavedAt] = useState<number | null>(null);
  const [localStatus, setLocalStatus] = useState<WorkspaceController["localStatus"]>("idle");
  const [revision, setRevision] = useState(0);
  const [dirty, setDirty] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [conflict, setConflict] = useState<WorkspaceConflict | null>(null);
  const [searchRequest, setSearchRequest] = useState<HostSearchRequest | null>(
    null,
  );
  const searchRef = useRef<HostSearchRequest | null>(null);
  const searchSeq = useRef(0);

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
    let writeId = 0;
    let pending = false;
    let restored = false;
    let closingState: unknown;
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
    const disposeDrawingRails = attachVelaDrawingRails(el);
    // Replace Vela's local symbol and compare pickers with the shared, real
    // symbol search (topbar, keyboard typing, compare button, indicator inputs,
    // context menu and multi-chart cells).
    const applySearch = (next: HostSearchRequest | null) => {
      searchRef.current = next;
      setSearchRequest(next);
    };
    const openSearch = (
      mode: HostSearchMode,
      query = "",
      onSelect?: (symbol: string) => void,
    ) => {
      const next: HostSearchRequest = {
        id: ++searchSeq.current,
        mode,
        query: (query ?? "").toUpperCase(),
        onSelect,
      };
      applySearch(next);
    };
    const internals = workspace as unknown as {
      symbolPicker?: {
        open: (
          query?: string,
          opts?: { onSelect?: (symbol: string) => void },
        ) => void;
        type?: (text: string) => void;
        close?: () => void;
      };
      comparePicker?: {
        open: () => void;
        close?: () => void;
      };
    };
    if (internals.symbolPicker) {
      const picker = internals.symbolPicker;
      picker.open = (initialQuery = "", opts) => {
        openSearch(
          opts?.onSelect ? "input" : "symbol",
          initialQuery,
          opts?.onSelect,
        );
      };
      picker.type = (text: string) => {
        const current = searchRef.current;
        if (current && current.mode !== "compare") {
          const next = {
            ...current,
            id: ++searchSeq.current,
            query: `${current.query}${text}`.toUpperCase(),
          };
          applySearch(next);
        } else {
          openSearch("symbol", text);
        }
      };
      picker.close = () => {
        if (searchRef.current && searchRef.current.mode !== "compare") {
          applySearch(null);
        }
      };
      try {
        Object.defineProperty(picker, "isOpen", {
          configurable: true,
          get: () =>
            Boolean(searchRef.current && searchRef.current.mode !== "compare"),
        });
      } catch {
        // Runtime override remains functional even without the accessor.
      }
    }
    if (internals.comparePicker) {
      const picker = internals.comparePicker;
      picker.open = () => openSearch("compare", "");
      picker.close = () => {
        if (searchRef.current?.mode === "compare") applySearch(null);
      };
      try {
        Object.defineProperty(picker, "isOpen", {
          configurable: true,
          get: () => searchRef.current?.mode === "compare",
        });
      } catch {
        // Runtime override remains functional even without the accessor.
      }
    }

    wsRef.current = workspace;
    setWs(workspace);
    setLocalStatus("idle");
    setSavedAt(null);
    revisionRef.current = 0;
    dirtyRef.current = false;

    const persistLocal = async (): Promise<boolean> => {
      if (cancelled || wsRef.current !== workspace) return false;
      if (timer !== undefined) window.clearTimeout(timer);
      timer = undefined;
      const currentWrite = ++writeId;
      pending = true;
      setLocalStatus("saving");
      try {
        const state = workspace.getState();
        const json = JSON.stringify(state);
        const at = Date.now();
        await saveLocalWorkspace({
          id: opts.id,
          state,
          revision: revisionRef.current,
          savedAt: at,
          dirty: dirtyRef.current,
        });
        if (cancelled) return false;
        lastSavedJson = json;
        setSavedAt(at);
        if (currentWrite !== writeId || timer !== undefined) return false;
        pending = false;
        setLocalStatus("saved");
        return true;
      } catch {
        if (!cancelled && currentWrite === writeId) {
          setLocalStatus("error");
          showNotice(
            "Lokales Speichern fehlgeschlagen. Browser-Speicher prüfen.",
          );
        }
        return false;
      }
    };

    const baseline = () => {
      if (timer) {
        window.clearTimeout(timer);
        timer = undefined;
      }
      pending = false;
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
      if (!pending && json === lastSavedJson) return;
      // Vela flushes its last debounced change synchronously inside destroy().
      // Retain that snapshot without scheduling a React update during teardown.
      if (cancelled) {
        if (restored) {
          closingState = state;
          dirtyRef.current = true;
        }
        return;
      }
      pending = true;
      setLocalStatus((previous) => previous === "error" ? previous : "changed");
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
      if (pending) void persistLocal();
    };
    const onVisibility = () => {
      if (document.visibilityState === "hidden") flush();
    };
    window.addEventListener("beforeunload", flush);
    document.addEventListener("visibilitychange", onVisibility);
    syncRef.current = {
      flush: persistLocal,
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
          setSavedAt(local.savedAt);
          setLocalStatus("saved");
          dirtyRef.current = local.dirty;
          setDirty(local.dirty);
        }
      } catch {
        if (!cancelled) {
          showNotice(
            "Lokaler Arbeitsbereich nicht lesbar. Es wird ein neuer Stand verwendet.",
          );
        }
      }
      if (!cancelled) {
        restored = true;
        setReady(true);
      }
    })();

    return () => {
      cancelled = true;
      if (timer) window.clearTimeout(timer);
      window.removeEventListener("beforeunload", flush);
      document.removeEventListener("visibilitychange", onVisibility);
      if (pending && restored && wsRef.current === workspace) {
        try {
          closingState = workspace.getState();
        } catch {
          // Chart already torn down; the last debounced save remains.
        }
      }
      syncRef.current = null;
      if (wsRef.current === workspace) wsRef.current = null;
      searchRef.current = null;
      disposeDrawingRails();
      workspace.destroy();
      offState();
      if (closingState !== undefined) {
        void saveLocalWorkspace({
          id: opts.id,
          state: closingState,
          revision: revisionRef.current,
          savedAt: Date.now(),
          dirty: dirtyRef.current,
        }).catch(() => undefined);
      }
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
  // A restored local workspace may still be finishing its own setMarket (or
  // expose the pre-restore cell timeframe while rehydrating), so compare
  // against the live requested market identity, not the cached cell state.
  const symbol = options.symbol;
  const followSymbol = options.followSymbol ?? false;
  const followTimeframe = options.followTimeframe;
  const targetBars =
    options.layout === false ? CHART_HISTORY_BARS : CHART_MULTI_HISTORY_BARS;
  useEffect(() => {
    const workspace = wsRef.current;
    if (!workspace || !followSymbol || !symbol || !ready) return;
    const target = bareSymbol(symbol);
    const cell = workspace.active;
    const chart = cell.chart;
    const liveMarket = chart.market;
    const current = bareSymbol(liveMarket.symbol ?? "");
    const currentTimeframe = liveMarket.timeframe ?? cell.requestedTimeframe;
    const timeframe =
      followTimeframe && followTimeframe !== currentTimeframe
        ? followTimeframe
        : undefined;
    const needsDepth =
      typeof liveMarket.bars === "number" &&
      (options.layout === false
        ? liveMarket.bars < targetBars
        : liveMarket.bars !== targetBars);
    if (current === target && !timeframe && !needsDepth) return;
    let cancelled = false;
    // One combined setMarket avoids follow + depth fighting on restore/handoff.
    void chart
      .setMarket({
        ...(current !== target ? { symbol: velaSymbol(target) } : {}),
        ...(timeframe ? { timeframe } : {}),
        ...(needsDepth ? { bars: targetBars } : {}),
      })
      .catch(() => {
        if (!cancelled) optionsRef.current.onFollowError?.();
      });
    return () => { cancelled = true; };
  }, [
    symbol,
    followSymbol,
    followTimeframe,
    ready,
    options.chartRequest,
    options.layout,
    targetBars,
  ]);

  // Older persisted workspaces stored `bars: 500`. Keep the intended depth
  // after local restore without discarding the restored symbol/timeframe/view.
  useEffect(() => {
    const workspace = wsRef.current;
    if (!workspace || !ready) return;
    let cancelled = false;
    let timer: number | undefined;
    const ensureDepth = () => {
      if (cancelled) return;
      for (const cell of workspace.cells()) {
        try {
          const chart = cell.chart;
          const bars = chart.market.bars;
          const needsAdjust =
            typeof bars === "number" &&
            (options.layout === false
              ? bars < targetBars
              : bars !== targetBars);
          if (needsAdjust) {
            void chart
              .setMarket({ bars: targetBars })
              .catch(() => undefined);
          }
        } catch {
          // A cell replaced during applyState will be handled by the next bind.
        }
      }
    };
    // Debounce so a handoff follow-symbol update (which already includes the
    // depth in one setMarket call) settles before this depth guard runs.
    const scheduleDepth = () => {
      if (cancelled) return;
      if (timer !== undefined) window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        timer = undefined;
        ensureDepth();
      }, 50);
    };
    scheduleDepth();
    const offs = [
      workspace.on("cell:created", scheduleDepth),
      workspace.on("layout:changed", scheduleDepth),
    ];
    return () => {
      cancelled = true;
      if (timer !== undefined) window.clearTimeout(timer);
      for (const off of offs) off();
    };
  }, [ws, ready, targetBars, options.layout]);

  const saveNow = useCallback(async () => {
    return (await syncRef.current?.flush()) ?? false;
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
      const changed = JSON.stringify(workspace.getState()) !== JSON.stringify(state);
      dirtyRef.current = changed;
      setDirty(changed);
      setConflict(null);
      if (await syncRef.current?.flush()) showNotice("Arbeitsbereich auf dem Server gesichert.");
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
      if (await syncRef.current?.flush()) showNotice("Serverstand geladen.");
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

  const openSymbolSearch = useCallback((onSelect: (symbol: string) => void) => {
    const request: HostSearchRequest = {
      id: ++searchSeq.current, mode: "symbol", query: "", onSelect,
    };
    searchRef.current = request;
    setSearchRequest(request);
  }, []);

  const closeSearch = useCallback(() => {
    searchRef.current = null;
    setSearchRequest(null);
  }, []);

  const pickSearch = useCallback((symbol: string) => {
    const request = searchRef.current;
    searchRef.current = null;
    setSearchRequest(null);
    const workspace = wsRef.current;
    const canonical = velaSymbol(symbol);
    if (request?.onSelect) {
      request.onSelect(canonical);
      return;
    }
    if (!workspace) return;
    try {
      workspace.active.setSymbol(canonical);
    } catch {
      void workspace.chart
        .setMarket({ symbol: canonical })
        .catch(() => undefined);
    }
  }, []);

  const addCompare = useCallback(
    (symbol: string, placement: ComparePlacement) => {
      const workspace = wsRef.current;
      if (!workspace) return;
      try {
        workspace.active.addCompare(velaSymbol(symbol), placement);
      } catch {
        // Comparison remains available through the next chart reload.
      }
    },
    [],
  );

  const removeCompare = useCallback((id: string) => {
    const workspace = wsRef.current;
    if (!workspace) return;
    try {
      workspace.active.removeCompare(id);
    } catch {
      // Ignore a stale comparison id.
    }
  }, []);

  return {
    containerRef,
    ws,
    store,
    ready,
    initError,
    savedAt,
    localStatus,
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
    searchRequest,
    openSymbolSearch,
    closeSearch,
    pickSearch,
    addCompare,
    removeCompare,
  };
}
