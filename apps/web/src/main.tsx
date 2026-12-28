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
  Bell,
  Settings,
  Maximize,
  Minimize,
  Search,
  Eye,
  EyeOff,
  ChartNoAxesColumn,
  Monitor,
  Database,
} from "lucide-react";
import {
  defaults,
  screenIds,
  screens,
  type Profile,
  type Screen,
  type Snapshot,
} from "@tapebell/contracts";
import { Button, Tool, Modal } from "@tapebell/ui";
import type { FeatureProps } from "./feature";
import { ProfilePage } from "./Profile";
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
        <p>Beim Laden dieses Moduls ist ein Fehler aufgetreten.</p>
        <Button onClick={() => location.reload()}>Erneut laden</Button>
      </article>
    ) : (
      this.props.children
    );
  }
}

const primary: Screen[] = [
  "D00",
  "D01",
  "D08",
  "D09",
  "D13",
  "D10",
  "D18",
  "D15",
];
function go(route: Screen) {
  location.hash = route;
}
function route(fallback: Screen) {
  return screenIds.find((s) => s === location.hash.slice(1)) ?? fallback;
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
function Palette({ close }: { close: () => void }) {
  const [query, filter] = useState("");
  const matches = screenIds.filter((s) =>
    `${s} ${screens[s]}`.toLowerCase().includes(query.trim().toLowerCase()),
  );
  function pick(s: Screen) {
    close();
    go(s);
  }
  return (
    <Modal title="Ansicht öffnen" close={close}>
      <input
        placeholder="Name oder D-Nummer"
        aria-label="Ansicht suchen"
        value={query}
        onChange={(e) => filter(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && matches.length) pick(matches[0]);
        }}
      />
      <div className="results">
        {matches.map((s) => (
          <Button key={s} onClick={() => pick(s)}>
            {screens[s]}
            <small>{s}</small>
          </Button>
        ))}
        {!matches.length && <p>Keine passende Ansicht.</p>}
      </div>
    </Modal>
  );
}
function App({ initial }: { initial: Snapshot }) {
  const [data, setData] = useState(initial);
  const p = data.profile;
  const [page, setPage] = useState(
    p.ready ? route(p.start) : ("D23" as Screen),
  );
  const dataRef = useRef(initial);
  const pageRef = useRef(page);
  const savingRef = useRef(false);
  const [menu, showMenu] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, notify] = useState("");
  const [saveError, setSaveError] = useState("");
  const [full, setFull] = useState(false);
  const [generation, refresh] = useState(0);
  const [chosen, select] = useState("");
  const pending = useRef<{
    target: Screen;
    data: FeatureProps["simulation"];
  } | null>(null);
  const [simulation, setSimulation] = useState<FeatureProps["simulation"]>();
  function applyData(next: Snapshot) {
    dataRef.current = next;
    setData(next);
  }
  function showPage(next: Screen) {
    pageRef.current = next;
    setPage(next);
  }
  function applyRoute() {
    const current = dataRef.current.profile;
    const next: Screen = current.ready ? route(current.start) : "D23";
    setSimulation(
      pending.current?.target === next ? pending.current.data : undefined,
    );
    pending.current = null;
    if (next !== pageRef.current) setSaveError("");
    showPage(next);
    showMenu(false);
  }
  const navigate: FeatureProps["go"] = (target, symbol, data) => {
    pending.current = data ? { target, data } : null;
    if (symbol) select(symbol);
    if (location.hash === `#${target}`) applyRoute();
    else go(target);
  };
  const Feature = page === "D22" || page === "D23" ? null : modules[page];
  useEffect(() => {
    const hash = () => applyRoute();
    const key = (e: KeyboardEvent) => {
      const current = dataRef.current.profile;
      if (
        current.ready &&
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
    document.title = `${screens[page]} · TAPEBELL`;
    document.querySelector("main")?.focus();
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
        go("D00");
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
          ? "Gespeichertes Profil und Watchlist an die eigene Profil-API senden?"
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
        e instanceof Error ? e.message : "Abgleich fehlgeschlagen";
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
      select("");
      applyData({ revision: 0, profile: defaults });
      setSaveError("");
      showPage("D23");
      go("D23");
    } catch {
      notify("Löschen fehlgeschlagen. Browser-Speicher prüfen.");
    }
  }
  return (
    <div className={p.compact ? "shell compact" : "shell"}>
      <header className="top">
        <Button className="brand" disabled={!p.ready} onClick={() => go("D00")}>
          <ChartNoAxesColumn />
          TAPEBELL
        </Button>
        {p.ready && (
          <>
            <nav>
              {primary.map((s) => (
                <a
                  key={s}
                  href={`#${s}`}
                  aria-current={page === s ? "page" : undefined}
                >
                  {screens[s]}
                </a>
              ))}
            </nav>
            <Button className="search" onClick={() => showMenu(true)}>
              <Search />
              Alle Ansichten <kbd>Alt {p.shortcut.toUpperCase()}</kbd>
            </Button>
            <Tool label="Alarme" onClick={() => go("D06")}>
              <Bell />
            </Tool>
            <Tool
              label={p.privacy ? "Beträge zeigen" : "Beträge verbergen"}
              disabled={busy || page === "D22" || page === "D23"}
              onClick={() => void commit({ ...p, privacy: !p.privacy })}
            >
              {p.privacy ? <EyeOff /> : <Eye />}
            </Tool>
            <Tool label="Einstellungen" onClick={() => go("D22")}>
              <Settings />
            </Tool>
          </>
        )}
        <Tool
          label={full ? "Vollbild verlassen" : "Vollbild"}
          onClick={() =>
            void (
              full
                ? document.exitFullscreen()
                : document.documentElement.requestFullscreen()
            ).catch(() => notify("Vollbild nicht verfügbar"))
          }
        >
          {full ? <Minimize /> : <Maximize />}
        </Tool>
      </header>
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
                symbol={chosen || p.watchlist[0] || "AAPL"}
                go={navigate}
                simulation={simulation}
                commit={commit}
              />
            </Suspense>
          </ModuleBoundary>
        )}
      </main>
      <footer>
        <span>
          <Monitor />
          Lokaler Speicher
        </span>
        {p.ready && page !== "D23" && (
          <a
            className="sources-link"
            href="#D20"
            title="Datenquellen und Routing in D20 öffnen"
          >
            <Database />
            Datenquellen
            <small>D20</small>
          </a>
        )}
        <b>Nur Paper</b>
        <a href="/NOTICE.txt" target="_blank" rel="noopener noreferrer">
          0.9.4 · Lizenzen
        </a>
        <a
          href="https://github.com/Broda24/tapebell/tree/v0.9.4"
          target="_blank"
          rel="noopener noreferrer"
        >
          Quellcode
        </a>
        <Clock p={p} />
      </footer>
      {menu && <Palette close={() => showMenu(false)} />}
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
          Prüfe, ob der Browser IndexedDB erlaubt. Vorhandene Daten bleiben
          erhalten.
        </p>
        <Button onClick={() => location.reload()}>Erneut versuchen</Button>
      </article>,
    ),
  );
