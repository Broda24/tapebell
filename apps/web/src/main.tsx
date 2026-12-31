import {
  useState,
  useRef,
  useEffect,
  lazy,
  Suspense,
  Component,
  type ReactNode,
} from "react";
import { createRoot } from "react-dom/client";
import {
  ArrowRight,
  Bell,
  ChevronDown,
  Clock3,
  Database,
  Eye,
  EyeOff,
  Maximize,
  Menu,
  Minimize,
  PanelsTopLeft,
  Search,
  Settings,
  Sparkles,
  UserRound,
} from "lucide-react";
import {
  defaults,
  screenIds,
  screens,
  type Profile,
  type Screen,
  type Snapshot,
} from "@tapebell/contracts";
import { Button, Tool, Modal, Signet } from "@tapebell/ui";
import type { FeatureProps } from "./feature";
import { ProfilePage } from "./Profile";
import { DraftContext, type SessionDrafts } from "./drafts";
import { canonicalLocationHash, resolveLocation, routeFor } from "./routes";
import { exchangeLabel, uniqueSymbolHit, useSymbolSearch } from "./symbolSearch";
import * as store from "./storage";
import "@fontsource-variable/inter/wght.css";
import "@fontsource-variable/jetbrains-mono/wght.css";
import "./style.css";
const Market = lazy(() => import("./market"));
const Pine = lazy(() => import("./pine"));
const Finance = lazy(() => import("./finance"));
const Assistant = lazy(() => import("./assistant"));
const Insights = lazy(() => import("./insights"));
const modules: Record<
  Exclude<Screen, "D22" | "D23">,
  React.ComponentType<FeatureProps>
> = {
  D00: Insights,
  D01: Market,
  D02: Market,
  D03: Market,
  D04: Market,
  D05: Market,
  D06: Pine,
  D07: Pine,
  D08: Insights,
  D09: Insights,
  D10: Finance,
  D11: Finance,
  D12: Finance,
  D13: Finance,
  D14: Finance,
  D15: Assistant,
  D16: Assistant,
  D17: Assistant,
  D18: Pine,
  D19: Pine,
  D20: Market,
  D21: Market,
  D24: Finance,
  D25: Insights,
  D26: Insights,
  D27: Insights,
  D28: Pine,
};
class ModuleBoundary extends Component<{ children: ReactNode }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? (
      <article className="empty future" role="alert">
        <h1>Ansicht nicht verfügbar</h1>
        <p>Die Ansicht konnte nicht geladen werden.</p>
        <Button onClick={() => location.reload()}>Erneut laden</Button>
      </article>
    ) : (
      this.props.children
    );
  }
}

const primary: {
  id: string;
  label: string;
  to: Screen;
  match: Screen[];
}[] = [
  {
    id: "dashboard",
    label: "Dashboard",
    to: "D00",
    match: ["D00", "D08"],
  },
  {
    id: "charts",
    label: "Charts",
    to: "D01",
    match: ["D01", "D02", "D03", "D04", "D05", "D06", "D07"],
  },
  {
    id: "screener",
    label: "Screener",
    to: "D09",
    match: ["D09", "D25", "D26", "D27"],
  },
  { id: "portfolio", label: "Portfolio", to: "D13", match: ["D13", "D24"] },
  {
    id: "orders",
    label: "Orders",
    to: "D10",
    match: ["D10", "D11", "D12", "D14"],
  },
  {
    id: "studio",
    label: "Studio",
    to: "D18",
    match: ["D18", "D19", "D28"],
  },
  {
    id: "system",
    label: "System",
    to: "D20",
    match: ["D20", "D21", "D22", "D23"],
  },
];
const copilotPages: Screen[] = ["D15", "D16", "D17"];
const areas = [...primary, { id: "copilot", label: "Copilot", match: copilotPages }];
function areaFor(page: Screen) {
  if (copilotPages.includes(page)) return "copilot";
  return primary.find((item) => item.match.includes(page))?.id;
}
function go(target: Screen) {
  location.hash = routeFor(target);
}
function assetKindLabel(value: string | null): string {
  const key = (value ?? "").toUpperCase();
  if (key === "EQUITY") return "Aktie";
  if (key === "ETF") return "ETF";
  if (key === "MUTUALFUND") return "Fonds";
  if (key === "INDEX") return "Index";
  if (key === "CRYPTOCURRENCY") return "Krypto";
  if (key === "CURRENCY") return "Devisen";
  return value ?? "Instrument";
}
function usePopover() {
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const pointer = (e: PointerEvent) => {
      if (wrap.current && !wrap.current.contains(e.target as Node))
        setOpen(false);
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
        trigger.current?.focus();
      }
    };
    document.addEventListener("pointerdown", pointer);
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("pointerdown", pointer);
      document.removeEventListener("keydown", key);
    };
  }, [open]);
  return { open, setOpen, wrap, trigger };
}
function PageMenu({ page }: { page: Screen }) {
  const { open, setOpen, wrap, trigger } = usePopover();
  const current = areas.find((area) => area.match.includes(page));
  useEffect(() => setOpen(false), [page]);
  return (
    <div className="top-menu" ref={wrap}
      onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false); }}>
      <button type="button" className="asset-switch page-switch" ref={trigger}
        aria-label={`Seiten: ${current?.label} · ${screens[page]}`}
        aria-expanded={open} aria-controls="page-menu" onClick={() => setOpen(!open)}>
        <Menu aria-hidden="true" /><span>Seiten</span>
        <ChevronDown className="chevron" aria-hidden="true" />
      </button>
      {open && (
        <div className="menu-pop" id="page-menu" role="navigation" aria-label="Alle Seiten">
          {[current, ...areas.filter(area => area !== current)].map(area => area && (
            <div key={area.id} role="group" aria-label={area.label}>
              <p className="menu-label">{area.label}</p>
              {area.match.filter(s => s !== "D08" && s !== "D23").map(s => (
                <a key={s} href={routeFor(s)} className="menu-item"
                  aria-current={page === s ? "page" : undefined}
                  onClick={() => { setOpen(false); trigger.current?.focus(); }}>
                  {screens[s]}
                </a>
              ))}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
function Clock({ p }: { p: Profile }) {
  const [now, set] = useState(new Date());
  useEffect(() => {
    const timer = setInterval(() => set(new Date()), 1000);
    return () => clearInterval(timer);
  }, []);
  return (
    <time>
      {p.zone} ·{" "}
      {now.toLocaleTimeString(p.locale, {
        timeZone: p.zone,
        hour12: !p.clock24,
      })}
    </time>
  );
}
function Palette({
  close,
  page,
  navigate,
  currentSymbol,
  profileReady,
  shortcut,
}: {
  close: () => void;
  page: Screen;
  navigate: FeatureProps["go"];
  currentSymbol: string;
  profileReady: boolean;
  shortcut: Profile["shortcut"];
}) {
  const [query, filter] = useState("");
  const [active, setActive] = useState(0);
  const results = useRef<HTMLDivElement>(null);
  const needle = query.trim().replace(/^\$/, "");
  const folded = needle.toLowerCase().replace(/[\s-]+/g, "");
  const alias = needle.toUpperCase() === "D08" ? "D00" : needle.toUpperCase();
  const search = useSymbolSearch(needle, 12);
  const matches = screenIds.filter((s) => {
    if (s === "D08") return false;
    if (s === "D23" && profileReady) return false;
    if (s === alias) return true;
    const label =
      s === "D20"
        ? "Datenquellen Datenanbieter"
        : s === "D22"
          ? "Einstellungen Profil"
          : s === "D23"
            ? "Einrichtung"
            : screens[s];
    const words = label.toLowerCase().split(/[\s-]+/);
    return words.some((_, i) => words.slice(i).join("").startsWith(folded));
  });
  const screenActions = matches.map((s) => ({
    key: s,
    run: () => {
      close();
      go(s);
    },
    content: (
      <span className="result-screen">
        {s === "D20"
          ? "Datenquellen"
          : s === "D22"
            ? "Einstellungen"
            : s === "D23"
              ? "Einrichtung"
              : screens[s]}
      </span>
    ),
    hint:
      page === s ? <small>Aktuell</small> : <ArrowRight aria-hidden="true" />,
  }));
  const chartHit = uniqueSymbolHit(search.results, currentSymbol);
  const symbolActions = needle
    ? search.results.map((result) => ({
        key: `sym-${result.exchangeCode ?? result.exchange ?? ""}:${result.symbol}`,
        run: () => {
          close();
          navigate("D01", result.symbol);
        },
        content: (
          <span className="result-symbol">
            <strong>{result.symbol}</strong>
            <span className="result-name">
              {result.name ?? "Name unbekannt"}
            </span>
            <small>
              {exchangeLabel(result)}{" "}
              · {result.currency ?? "Währung unbekannt"} ·{" "}
              {assetKindLabel(result.quoteType ?? result.assetClass)}
              {result.source === "local" ? " · lokal" : ""}
            </small>
          </span>
        ),
        hint:
          result === chartHit ? (
            <small>Aktiv</small>
          ) : (
            <ArrowRight aria-hidden="true" />
          ),
      }))
    : [];
  const actions = [...screenActions, ...symbolActions];
  const activeIndex = actions.length ? Math.min(active, actions.length - 1) : 0;
  useEffect(() => {
    setActive(0);
  }, [query]);
  useEffect(() => {
    results.current?.children[activeIndex]?.scrollIntoView({
      block: "nearest",
    });
  }, [activeIndex, query, actions.length]);
  return (
    <Modal title="Befehl oder Symbol" close={close}>
      <div className="view-search">
        <Search aria-hidden="true" />
        <input
          placeholder="Symbol, Firma oder Ansicht suchen …"
          aria-label="Symbol, Firma oder Ansicht suchen"
          role="combobox"
          aria-expanded="true"
          aria-controls="view-results"
          aria-describedby="view-shortcut-hint"
          aria-autocomplete="list"
          aria-activedescendant={
            actions.length ? `view-${activeIndex}` : undefined
          }
          value={query}
          autoFocus
          maxLength={64}
          onChange={(e) => {
            filter(e.target.value);
            setActive(0);
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (!actions.length) return;
            if (e.key === "Enter") {
              e.preventDefault();
              actions[activeIndex]?.run();
            }
            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              e.preventDefault();
              setActive(
                (i) =>
                  (Math.min(i, actions.length - 1) +
                    (e.key === "ArrowDown" ? 1 : -1) +
                    actions.length) %
                  actions.length,
              );
            }
            if (e.key === "Home") {
              e.preventDefault();
              setActive(0);
            }
            if (e.key === "End") {
              e.preventDefault();
              setActive(actions.length - 1);
            }
          }}
        />
      </div>
      <p id="view-shortcut-hint" className="palette-shortcut-hint">
        Aktives Suchkürzel: <kbd>Alt + {shortcut.toUpperCase()}</kbd> · Esc
        schließt die Palette.
      </p>
      {needle && (
        <div className="results-status" aria-live="polite">
          {search.loading && <span role="status">Symbolsuche läuft …</span>}
          {!search.loading && symbolActions.length > 0 && (
            <span>Der Chart nutzt das Datenrouting. Die Auswahl speichert keine Instrumentzuordnung.</span>
          )}
          {!search.loading && search.error && (
            <span role="alert" className="market-search-error">
              {search.error}{" "}
              <Button type="button" onClick={search.retry}>
                Erneut versuchen
              </Button>
            </span>
          )}
          {!search.loading && !search.error && search.degraded && (
            <span>
              {search.message ??
                "Externe Suche nicht verfügbar – lokale Instrumente als Fallback."}
            </span>
          )}
        </div>
      )}
      <div
        ref={results}
        id="view-results"
        className="results"
        role="listbox"
        aria-label="Ansichten und Symbole"
      >
        {actions.map((action, i) => (
          <Button
            key={action.key}
            id={`view-${i}`}
            role="option"
            tabIndex={-1}
            aria-selected={activeIndex === i}
            onMouseEnter={() => setActive(i)}
            onClick={action.run}
          >
            {action.content}
            {action.hint}
          </Button>
        ))}
      </div>
      {needle &&
        !search.loading &&
        !search.error &&
        search.searchedQuery &&
        search.results.length === 0 &&
        matches.length === 0 && (
          <p role="status">
            Keine passende Ansicht und kein Symbol für „{needle}“ gefunden.
          </p>
        )}
      {!needle && !actions.length && (
        <p role="status">Keine Ansicht gefunden.</p>
      )}
    </Modal>
  );
}
function ShortcutsHelp({
  close,
  profile,
}: {
  close: () => void;
  profile: Profile;
}) {
  const active = `Alt + ${profile.shortcut.toUpperCase()}`;
  const rows: { group: string; items: [string, ReactNode][] }[] = [
    {
      group: "Navigation und Suche",
      items: [
        [
          "Befehlspalette und Symbolsuche öffnen",
          <span className="shortcut-keys">
            <kbd>{active}</kbd>
            <small>aktiv</small>
          </span>,
        ],
        [
          "Alternativ wählbar in den Einstellungen",
          <span className="shortcut-keys">
            <kbd>Alt + K</kbd>
            <kbd>Alt + J</kbd>
            <kbd>Alt + P</kbd>
          </span>,
        ],
        ["Dialoge, Menüs und Panels schließen", <kbd>Esc</kbd>],
        [
          "In der Befehlspalette",
          <span className="shortcut-text">
            Pfeiltasten wählen, Enter öffnet, Esc schließt
          </span>,
        ],
        [
          "Diese Shortcut-Hilfe",
          <span className="shortcut-text">Shortcuts ? in der Fußleiste</span>,
        ],
      ],
    },
    {
      group: "Chart und Arbeitsbereich",
      items: [
        [
          "Watchlist",
          <span className="shortcut-text">
            Werkzeugleiste rechts: „Watchlist ausblenden“ oder „Watchlist
            einblenden“
          </span>,
        ],
        [
          "Alarme, Objekte, Layout",
          <span className="shortcut-text">
            Werkzeugleiste rechts; Panels mit Esc schließen
          </span>,
        ],
        ["Zeichenwerkzeug oder Messung beenden", <kbd>Esc</kbd>],
        [
          "Notizen, Chat, Kalender",
          <span className="shortcut-text">
            Eigene Panels ohne Seitenwechsel
          </span>,
        ],
        [
          "Handelspanel",
          <span className="shortcut-text">Pfeil rechts im Panel-Kopf</span>,
        ],
      ],
    },
  ];
  return (
    <Modal title="Shortcuts & Tastaturkürzel" close={close}>
      <div className="shortcuts-help">
        <p className="shortcuts-lead">
          Alle Kürzel gelten in der gesamten Ansicht. Eingabefelder haben
          Vorrang; Alt-Kürzel öffnen keine Palette, solange ein Dialog offen
          ist.
        </p>
        {rows.map((section) => (
          <section key={section.group} aria-label={section.group}>
            <h3>{section.group}</h3>
            <dl className="shortcut-list">
              {section.items.map(([label, keys]) => (
                <div key={label}>
                  <dt>{label}</dt>
                  <dd>{keys}</dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
        <p className="shortcuts-note">
          Keine Orderausführung. Die Befehlspalette öffnet nur interne Ansichten
          und Symbole.
        </p>
      </div>
    </Modal>
  );
}
function App({ initial }: { initial: Snapshot }) {
  const drafts = useRef<SessionDrafts>({});
  const [data, setData] = useState(initial);
  const p = data.profile;
  const [page, setPage] = useState<Screen>(() => {
    if (!initial.profile.ready) {
      canonicalLocationHash("D23");
      return "D23";
    }
    const resolved = resolveLocation(initial.profile.start);
    if (resolved.screen === "D23") {
      canonicalLocationHash("D00");
      return "D00";
    }
    return resolved.screen;
  });
  const dataRef = useRef(initial);
  const pageRef = useRef(page);
  const savingRef = useRef(false);
  const [menu, showMenu] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, notify] = useState("");
  const [saveError, setSaveError] = useState("");
  const [full, setFull] = useState(false);
  const [generation, refresh] = useState(0);
  const [activeSymbol, setActiveSymbol] = useState("");
  const [chartRequest, requestChart] = useState<{ symbol: string }>();
  const pending = useRef<{
    target: Screen;
    data: FeatureProps["simulation"];
  } | null>(null);
  const [simulation, setSimulation] = useState<FeatureProps["simulation"]>();
  const assetMenu = usePopover();
  const profileMenu = usePopover();
  function applyData(next: Snapshot) {
    dataRef.current = next;
    setData(next);
  }
  function showPage(next: Screen) {
    if (next !== "D01") requestChart(undefined);
    pageRef.current = next;
    setPage(next);
  }
  function applyRoute() {
    const current = dataRef.current.profile;
    let next: Screen;
    if (!current.ready) {
      next = "D23";
      canonicalLocationHash("D23");
    } else {
      next = resolveLocation(current.start).screen;
      if (next === "D23") {
        next = "D00";
        canonicalLocationHash("D00");
      }
    }
    setSimulation(
      pending.current?.target === next ? pending.current.data : undefined,
    );
    pending.current = null;
    if (next !== pageRef.current) setSaveError("");
    showPage(next);
    showMenu(false);
  }
  const navigate: FeatureProps["go"] = (rawTarget, symbol, data) => {
    const target: Screen =
      rawTarget === "D08" || (rawTarget as string) === "D00"
        ? "D00"
        : rawTarget;
    if (target === "D01" && symbol) requestChart({ symbol });
    pending.current = data ? { target, data } : null;
    if (symbol && target !== "D01") {
      setActiveSymbol(symbol.toUpperCase());
    }
    const href = routeFor(target);
    if (location.hash === href) applyRoute();
    else go(target);
  };
  const Feature = page === "D22" || page === "D23" ? null : modules[page];
  const activeArea = areaFor(page);
  useEffect(() => {
    applyRoute();
    const hash = () => applyRoute();
    const key = (e: KeyboardEvent) => {
      const current = dataRef.current.profile;
      if (
        current.ready &&
        !document.querySelector("dialog[open]") &&
        e.altKey &&
        e.key.toLowerCase() === current.shortcut
      ) {
        e.preventDefault();
        showMenu(true);
      }
    };
    const fs = () => setFull(Boolean(document.fullscreenElement));
    window.addEventListener("hashchange", hash);
    window.addEventListener("keydown", key);
    document.addEventListener("fullscreenchange", fs);
    return () => {
      window.removeEventListener("hashchange", hash);
      window.removeEventListener("keydown", key);
      document.removeEventListener("fullscreenchange", fs);
    };
  }, []);
  useEffect(() => {
    document.title = `${page === "D00" ? "Dashboard" : screens[page]} · TAPEBELL`;
    document.querySelector("main")?.focus();
  }, [page]);
  // Menüs schließen, sobald die Ansicht wechselt.
  useEffect(() => {
    assetMenu.setOpen(false);
    profileMenu.setOpen(false);
  }, [page]);
  useEffect(() => {
    if (notice) {
      const timer = setTimeout(() => notify(""), 4500);
      return () => clearTimeout(timer);
    }
  }, [notice]);
  async function commit(profile: Profile) {
    if (savingRef.current) {
      const message = "Speichern läuft bereits. Bitte kurz warten.";
      setSaveError(message);
      notify(message);
      return false;
    }
    savingRef.current = true;
    setBusy(true);
    setSaveError("");
    try {
      const previous = dataRef.current;
      if (profile.watchlists && profile.activeWatchlist) {
        profile = {
          ...profile,
          watchlists: profile.watchlists.map((list) =>
            list.name === profile.activeWatchlist
              ? { ...list, symbols: profile.watchlist }
              : list,
          ),
        };
        if (
          profile.watchlists!.reduce(
            (sum, list) => sum + list.symbols.length,
            0,
          ) > 300
        ) {
          const message = "Maximal 300 Symbole über alle Watchlists.";
          setSaveError(message);
          notify(message);
          return false;
        }
      }
      const next = { ...previous, profile };
      await store.save(next, previous);
      applyData(next);
      if (pageRef.current === "D23" && profile.ready) {
        showPage("D00");
        const href = routeFor("D00");
        if (location.hash === href) applyRoute();
        else go("D00");
      }
      if (profile.ready) notify("Lokal gespeichert");
      return true;
    } catch (error) {
      const message =
        error instanceof store.ChangedElsewhere
          ? error.message
          : "Speichern fehlgeschlagen. Prüfe den lokalen Speicher.";
      setSaveError(message);
      notify(message);
      return false;
    } finally {
      savingRef.current = false;
      setBusy(false);
    }
  }
  async function synchronize(upload: boolean) {
    if (
      !confirm(
        upload
          ? "Gespeichertes Profil und Watchlist an den Profilserver senden?"
          : "Lokales Profil und Watchlist durch den Serverstand ersetzen?",
      )
    )
      return;
    setBusy(true);
    setSaveError("");
    try {
      const previous = dataRef.current;
      const next = await store.sync(previous, upload);
      await store.save(next, previous);
      applyData(next);
      refresh((g) => g + 1);
      notify("Profil abgeglichen");
    } catch (e) {
      const message =
        e instanceof store.ChangedElsewhere ||
        (e instanceof Error &&
          (e.message.startsWith("Neuere Serverversion") ||
            e.message === "Noch kein Profil auf dem Server."))
          ? e.message
          : "Abgleich fehlgeschlagen. Prüfe die Verbindung zum Profilserver.";
      setSaveError(message);
      notify(message);
    } finally {
      setBusy(false);
    }
  }
  async function reset() {
    if (!confirm("Lokales Profil und Watchlist endgültig löschen?")) return;
    try {
      await store.clear();
      drafts.current = {};
      setActiveSymbol("");
      applyData({ revision: 0, profile: defaults });
      setSaveError("");
      showPage("D23");
      go("D23");
    } catch {
      notify("Löschen fehlgeschlagen. Browser-Speicher prüfen.");
    }
  }
  function toggleFullscreen() {
    void (
      full
        ? document.exitFullscreen()
        : document.documentElement.requestFullscreen()
    ).catch(() => notify("Vollbild nicht verfügbar"));
  }
  const privacyDisabled = busy || page === "D22" || page === "D23";
  return (
    <div className={p.compact ? "shell compact" : "shell"}>
      <header className="top">
        <Button className="brand" aria-label="TAPEBELL" disabled={!p.ready} onClick={() => go("D00")}>
          <Signet size={28} />
          <span>TAPEBELL</span>
        </Button>
        {p.ready && (
          <>
            <span className="top-divider" aria-hidden="true" />
            <div className="top-menu" ref={assetMenu.wrap}>
              <button
                type="button"
                className="asset-switch"
                ref={assetMenu.trigger}
                aria-haspopup="true"
                aria-expanded={assetMenu.open}
                aria-controls="asset-menu"
                aria-label="Arbeitsbereich und Instrument wählen"
                title="Arbeitsbereich und Instrument wählen"
                onClick={() => assetMenu.setOpen((v) => !v)}
              >
                <PanelsTopLeft aria-hidden="true" />
                <span>Multi-Asset</span>
                <ChevronDown className="chevron" aria-hidden="true" />
              </button>
              {assetMenu.open && (
                <div
                  className="menu-pop"
                  id="asset-menu"
                  aria-label="Arbeitsbereich und Instrument wählen"
                >
                  <p className="menu-label">Instrument</p>
                  {p.watchlist.length ? (
                    <div className="menu-scroll">
                      {p.watchlist.map((sym) => (
                        <Button
                          key={sym}
                          className="menu-item"
                          onClick={() => {
                            assetMenu.setOpen(false);
                            navigate("D01", sym);
                          }}
                          aria-label={`${sym} in Charts öffnen`}
                        >
                          <span className="menu-symbol">{sym}</span>
                          <ArrowRight
                            className="menu-arrow"
                            aria-hidden="true"
                          />
                        </Button>
                      ))}
                    </div>
                  ) : (
                    <>
                      <p className="menu-empty">
                        Keine Symbole in der Watchlist.
                      </p>
                      <Button
                        className="menu-item"
                        onClick={() => {
                          assetMenu.setOpen(false);
                          go("D22");
                        }}
                      >
                        <Settings aria-hidden="true" />
                        <span>Watchlist pflegen</span>
                      </Button>
                    </>
                  )}
                  <span className="menu-sep" aria-hidden="true" />
                  <p className="menu-label">Arbeitsbereich</p>
                  <Button
                    className="menu-item"
                    onClick={() => {
                      assetMenu.setOpen(false);
                      go("D01");
                    }}
                  >
                    <span>Charts</span>
                  </Button>
                  <Button
                    className="menu-item"
                    onClick={() => {
                      assetMenu.setOpen(false);
                      go("D02");
                    }}
                  >
                    <span>Multi-Chart</span>
                  </Button>
                  <Button
                    className="menu-item"
                    onClick={() => {
                      assetMenu.setOpen(false);
                      go("D03");
                    }}
                  >
                    <span>Symbolsuche</span>
                  </Button>
                </div>
              )}
            </div>
            <span className="top-divider" aria-hidden="true" />
            <PageMenu page={page} />
            <nav aria-label="Hauptnavigation">
              {primary.map((item) => (
                <a
                  key={item.id}
                  href={routeFor(item.to)}
                  aria-current={activeArea === item.id ? "page" : undefined}
                >
                  {item.label}
                </a>
              ))}
            </nav>
          </>
        )}
        <div className="top-end">
          {p.ready && (
            <>
              <Button
                className="search"
                aria-label="Symbol oder Befehl suchen"
                aria-keyshortcuts={`Alt+${p.shortcut.toUpperCase()}`}
                aria-haspopup="dialog"
                title={`Symbol oder Befehl (Alt + ${p.shortcut.toUpperCase()})`}
                onClick={() => showMenu(true)}
              >
                <Search aria-hidden="true" />
                <span>Symbol oder Befehl</span>
                <kbd>Alt {p.shortcut.toUpperCase()}</kbd>
              </Button>
              <Button
                className="copilot-btn"
                aria-label="Copilot"
                aria-current={activeArea === "copilot" ? "page" : undefined}
                title="KI-Copilot"
                onClick={() => go("D15")}
              >
                <Sparkles aria-hidden="true" />
                <span>Copilot</span>
              </Button>
              <span className="top-divider" aria-hidden="true" />
              <Tool
                label="Alarme"
                aria-current={page === "D06" ? "page" : undefined}
                onClick={() => go("D06")}
              >
                <Bell />
              </Tool>
              <div className="top-menu" ref={profileMenu.wrap}>
                <button
                  type="button"
                  className="profile-btn"
                  ref={profileMenu.trigger}
                  aria-label="Profil und Einstellungen"
                  title="Profil und Einstellungen"
                  aria-haspopup="true"
                  aria-expanded={profileMenu.open}
                  aria-controls="profile-menu"
                  aria-current={page === "D22" ? "page" : undefined}
                  onClick={() => profileMenu.setOpen((v) => !v)}
                >
                  <UserRound aria-hidden="true" />
                </button>
                {profileMenu.open && (
                  <div
                    className="menu-pop align-end"
                    id="profile-menu"
                    aria-label="Profil und Einstellungen"
                  >
                    <p className="menu-label">Profil</p>
                    <Button
                      className="menu-item"
                      aria-current={page === "D22" ? "page" : undefined}
                      onClick={() => {
                        profileMenu.setOpen(false);
                        go("D22");
                      }}
                    >
                      <Settings aria-hidden="true" />
                      <span>Einstellungen</span>
                    </Button>
                    <Button
                      className="menu-item"
                      disabled={privacyDisabled}
                      onClick={() => {
                        profileMenu.setOpen(false);
                        void commit({ ...p, privacy: !p.privacy });
                      }}
                    >
                      {p.privacy ? (
                        <EyeOff aria-hidden="true" />
                      ) : (
                        <Eye aria-hidden="true" />
                      )}
                      <span>
                        {p.privacy ? "Beträge zeigen" : "Beträge verbergen"}
                      </span>
                    </Button>
                    <span className="menu-sep" aria-hidden="true" />
                    <Button
                      className="menu-item"
                      onClick={() => {
                        profileMenu.setOpen(false);
                        toggleFullscreen();
                      }}
                    >
                      {full ? (
                        <Minimize aria-hidden="true" />
                      ) : (
                        <Maximize aria-hidden="true" />
                      )}
                      <span>{full ? "Vollbild verlassen" : "Vollbild"}</span>
                    </Button>
                  </div>
                )}
              </div>
            </>
          )}
          {!p.ready && (
            <Tool
              label={full ? "Vollbild verlassen" : "Vollbild"}
              onClick={toggleFullscreen}
            >
              {full ? <Minimize /> : <Maximize />}
            </Tool>
          )}
        </div>
      </header>
      <DraftContext.Provider value={drafts}>
      <main tabIndex={-1} key={page}>
        {!Feature ? (
          <ProfilePage
            key={generation}
            initial={p}
            setup={page === "D23"}
            commit={commit}
            reset={reset}
            synchronize={synchronize}
            busy={busy}
            saveError={saveError}
            clearSaveError={() => setSaveError("")}
          />
        ) : (
          <ModuleBoundary>
            <Suspense fallback={<p role="status">Ansicht wird geladen …</p>}>
              <Feature
                p={p}
                page={page}
                symbol={activeSymbol || (page === "D01" ? "" : p.watchlist[0] || "AAPL")}
                chartRequest={page === "D01" ? chartRequest : undefined}
                go={navigate}
                simulation={simulation}
                commit={commit}
                onActiveSymbol={setActiveSymbol}
              />
            </Suspense>
          </ModuleBoundary>
        )}
      </main>
      </DraftContext.Provider>
      <footer className="statusbar">
        <div className="status-group">
          <span className="status-item status-online">
            <i className="status-dot" aria-hidden="true" />
            Multi-Asset
          </span>
          <span className="status-item">Desk 01</span>
          {p.ready && page !== "D23" && (
            <>
              <span className="status-sep" aria-hidden="true" />
              <a
                className="sources-link"
                href={routeFor("D20")}
                title="Datenquellen anzeigen"
              >
                <Database aria-hidden="true" />
                Datenquellen
              </a>
            </>
          )}
        </div>
        <div className="status-group status-end">
          <a href="/NOTICE.txt" target="_blank" rel="noopener noreferrer">
            Vela™
          </a>
          <span className="status-sep" aria-hidden="true" />
          <button
            type="button"
            className="status-link"
            aria-haspopup="dialog"
            onClick={() => setHelpOpen(true)}
            title="Tastaturkürzel und Shortcuts anzeigen"
          >
            Shortcuts ?
          </button>
          <span className="status-sep" aria-hidden="true" />
          <span className="status-time">
            <Clock3 aria-hidden="true" />
            <Clock p={p} />
          </span>
        </div>
      </footer>
      {menu && (
        <Palette
          page={page}
          close={() => showMenu(false)}
          navigate={navigate}
          currentSymbol={activeSymbol || p.watchlist[0] || ""}
          profileReady={p.ready}
          shortcut={p.shortcut}
        />
      )}
      {helpOpen && (
        <ShortcutsHelp close={() => setHelpOpen(false)} profile={p} />
      )}
      {notice && (
        <div className="toast" role="status">
          {notice}
        </div>
      )}
    </div>
  );
}
const root = createRoot(document.getElementById("root")!);
root.render(<p role="status">Profil wird geladen …</p>);
store
  .load()
  .then((initial) => root.render(<App initial={initial} />))
  .catch(() =>
    root.render(
      <article className="empty future">
        <h1>Profil nicht verfügbar</h1>
        <p>
          Prüfe, ob der Browser lokale Daten speichern darf. Vorhandene Daten
          bleiben erhalten.
        </p>
        <Button onClick={() => location.reload()}>Erneut versuchen</Button>
      </article>,
    ),
  );
