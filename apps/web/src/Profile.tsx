import { useContext, useEffect, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { DraftContext } from "./drafts";
import {
  ArrowRight,
  Bell,
  Bot,
  Check,
  ChevronLeft,
  Database,
  ExternalLink,
  Globe2,
  HardDrive,
  Keyboard,
  Palette,
  RotateCcw,
  Save,
  Scale,
  Settings2,
  ShieldCheck,
  Star,
  Wallet,
  LineChart,
} from "lucide-react";
import {
  defaults,
  profile,
  screenIds,
  screens,
  type Profile,
} from "@tapebell/contracts";
import { Button, Field } from "@tapebell/ui";
import { routeFor } from "./routes";
import "./profile.css";

export type Commit = (p: Profile) => Promise<boolean>;
const steps = [
  "Willkommen",
  "Grundeinstellungen",
  "Watchlist",
  "Handel",
  "Überblick",
];
const stepIcons = [Settings2, Globe2, Star, Wallet, ShieldCheck];
const zones = {
  "Europe/Berlin": "Berlin",
  "Europe/Zurich": "Zürich",
  "America/New_York": "New York",
  UTC: "UTC",
};
const startLabels: Record<string, string> = {
  ...screens,
  D16: "Freigaben & Rechte",
  D19: "Pine Debugger",
  D20: "Datenquellen",
  D24: "Risiko & Konzentration",
  D27: "Optionsanalyse",
};
const categories = [
  { id: "allgemein", label: "Allgemein", Icon: Settings2 },
  { id: "darstellung", label: "Darstellung", Icon: Palette },
  { id: "chart", label: "Chart", Icon: LineChart },
  { id: "daten", label: "Daten", Icon: Database },
  { id: "ki", label: "KI & Agenten", Icon: Bot },
  { id: "benachrichtigungen", label: "Benachrichtigungen", Icon: Bell },
  { id: "tastatur", label: "Tastaturkürzel", Icon: Keyboard },
  { id: "datenschutz", label: "Datenschutz & Speicher", Icon: HardDrive },
  { id: "lizenzen", label: "Lizenzen", Icon: Scale },
] as const;
type CategoryId = (typeof categories)[number]["id"];

export function ProfilePage({
  initial,
  setup,
  commit,
  reset,
  synchronize,
  busy,
  saveError,
  clearSaveError,
}: {
  initial: Profile;
  setup: boolean;
  commit: Commit;
  reset: () => void;
  synchronize: (upload: boolean) => void;
  busy: boolean;
  saveError: string;
  clearSaveError: () => void;
}) {
  const [step, setStep] = useState(
    setup && !initial.ready ? (initial.setupStep ?? 0) : 0,
  );
  const [activeCategory, setActiveCategory] = useState<CategoryId>("allgemein");
  const drafts = useContext(DraftContext);
  const [resume] = useState(() => setup ? undefined : drafts?.current.settings);
  const [draft, setDraft] = useState(() => ({ ...initial, ...resume?.fields }));
  const [list, setList] = useState(resume?.list ?? initial.watchlist.join(", "));
  const [error, setError] = useState("");
  const [capital, setCapital] = useState(resume?.capital ?? String(initial.capital));
  const [syncState, setSyncState] = useState<
    "checking" | "empty" | "available" | "unavailable"
  >("checking");
  const [syncCheck, setSyncCheck] = useState(0);
  const overviewRef = useRef<HTMLElement>(null);
  const jumpPosition = useRef<number | null>(null);
  const submitting = useRef(false);
  useEffect(() => {
    if (setup) return;
    let cancelled = false;
    setSyncState("checking");
    fetch("/api/profile", { cache: "no-store", redirect: "error" })
      .then(async (response) => {
        if (
          !response.ok ||
          !response.headers.get("content-type")?.includes("application/json")
        ) {
          throw new Error("profile unavailable");
        }
        const body: unknown = await response.json();
        const revision =
          typeof body === "object" && body !== null && "revision" in body
            ? Number((body as { revision?: unknown }).revision)
            : 0;
        if (!cancelled) {
          setSyncState(
            Number.isFinite(revision) && revision > 0 ? "available" : "empty",
          );
        }
      })
      .catch(() => {
        if (!cancelled) setSyncState("unavailable");
      });
    return () => {
      cancelled = true;
    };
  }, [setup, syncCheck]);
  useEffect(() => {
    if (setup) return;
    const root = overviewRef.current?.closest("main");
    const toolbar = overviewRef.current?.querySelector(".profile-toolbar");
    if (!root || !toolbar) return;
    const update = () => {
      if (jumpPosition.current === root.scrollTop) return;
      jumpPosition.current = null;
      const edge = toolbar.getBoundingClientRect().bottom + 14;
      let current: CategoryId = categories[0].id;
      let bestTop = -Infinity;
      for (const category of categories) {
        const section = document.getElementById(`profile-${category.id}`);
        if (!section) continue;
        const top = section.getBoundingClientRect().top;
        if (top <= edge && top > bestTop) {
          bestTop = top;
          current = category.id;
        }
      }
      const atEnd = root.scrollTop > 0 && root.scrollTop + root.clientHeight >= root.scrollHeight - 1;
      setActiveCategory(atEnd ? categories[categories.length - 1].id : current);
    };
    const observer = new ResizeObserver(() => {
      root.style.scrollPaddingTop = `${toolbar.getBoundingClientRect().height + 12}px`;
      update();
    });
    observer.observe(toolbar);
    root.addEventListener("scroll", update, { passive: true });
    update();
    return () => {
      observer.disconnect();
      root.style.scrollPaddingTop = "";
      root.removeEventListener("scroll", update);
    };
  }, [setup]);
  useLayoutEffect(() => {
    const button = overviewRef.current?.querySelector<HTMLElement>(".profile-cats [aria-current]");
    const nav = button?.parentElement;
    if (nav && button) {
      const box = button.getBoundingClientRect();
      const bounds = nav.getBoundingClientRect();
      nav.scrollLeft += Math.min(0, box.left - bounds.left) + Math.max(0, box.right - bounds.right);
    }
  }, [activeCategory, setup]);
  const editable: (keyof Profile)[] = [
    "locale",
    "zone",
    "currency",
    "clock24",
    "start",
    "compact",
    "privacy",
    "shortcut",
    "market",
    "provider",
    "capital",
    "watchlist",
    "left",
    "right",
  ];
  const modified = editable.filter(
    (key) => key !== "capital" && key !== "watchlist" && draft[key] !== initial[key],
  );
  const changed =
    modified.length > 0 ||
    list !== initial.watchlist.join(", ") ||
    capital !== String(initial.capital);
  useLayoutEffect(() => {
    if (!drafts || setup) return;
    drafts.current.settings = changed ? {
      fields: Object.fromEntries(modified.map((key) => [key, draft[key]])),
      list: list !== initial.watchlist.join(", ") ? list : undefined,
      capital: capital !== String(initial.capital) ? capital : undefined,
    } : undefined;
  });
  function discard() {
    setDraft(initial);
    setList(initial.watchlist.join(", "));
    setCapital(String(initial.capital));
    setError("");
    clearSaveError();
  }
  const patch = (change: Partial<Profile>) => setDraft({ ...draft, ...change });
  function choice<K extends keyof Profile>(
    label: string,
    key: K,
    options: readonly string[],
    labels: Record<string, string> = {},
  ) {
    return (
      <Field label={label}>
        <select
          value={String(draft[key])}
          onChange={(e) => patch({ [key]: e.target.value })}
        >
          {options.map((v) => (
            <option key={v} value={v}>
              {labels[v] ?? v}
            </option>
          ))}
        </select>
      </Field>
    );
  }
  function toggle(label: string, key: "compact" | "clock24" | "privacy") {
    return (
      <label className="toggle profile-toggle">
        <input
          type="checkbox"
          checked={draft[key]}
          onChange={(e) => patch({ [key]: e.target.checked })}
        />
        <span>{label}</span>
      </label>
    );
  }
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (submitting.current) return;
    const parsed = profile.safeParse({
      ...draft,
      capital: Number(capital),
      ready: true,
      setupStep: undefined,
      watchlist: [
        ...new Set(
          list
            .toUpperCase()
            .split(/[,;\s]+/)
            .filter(Boolean),
        ),
      ],
    });
    if (!parsed.success) {
      setError(
        parsed.error.issues[0]?.path[0] === "capital"
          ? "Bitte 1 bis 1.000.000.000 als ganze Zahl in der Basiswährung eingeben."
          : "Bitte höchstens 100 gültige Symbole mit je bis zu 31 Zeichen eingeben.",
      );
      return;
    }
    setError("");
    clearSaveError();
    setDraft(parsed.data);
    submitting.current = true;
    try {
      if (setup && step < 4) {
        if (
          !initial.ready &&
          !(await commit({ ...parsed.data, ready: false, setupStep: step + 1 }))
        )
          return;
        setStep(step + 1);
      } else {
        if (await commit(parsed.data)) {
          setList(parsed.data.watchlist.join(", "));
          setCapital(String(parsed.data.capital));
        }
      }
    } finally {
      submitting.current = false;
    }
  }
  function jumpTo(id: CategoryId) {
    const root = overviewRef.current?.closest("main");
    const section = document.getElementById(`profile-${id}`);
    const heading = document.getElementById(`profile-${id}-title`);
    if (!root || !section || !heading) return;
    setActiveCategory(id);
    heading.tabIndex = -1;
    heading.focus({ preventScroll: true });
    section.scrollIntoView({ behavior: "instant", block: "start" });
    jumpPosition.current = root.scrollTop;
  }

  const general = (
    <>
      <div
        className="profile-readonly"
        aria-describedby="profile-language-note"
      >
        <span>Sprache</span>
        <strong>Deutsch</strong>
      </div>
      {choice("Zeitzone", "zone", profile.shape.zone.options, zones)}
      {choice("Basiswährung", "currency", profile.shape.currency.options)}
      {choice("Zahlen und Datum", "locale", profile.shape.locale.options, {
        "de-DE": "1.234,56 · 31.12.2026",
        "de-CH": "1’234.56 · 31.12.2026",
        "en-US": "1,234.56 · 12/31/2026",
      })}
      {toggle("24-Stunden-Uhr", "clock24")}
    </>
  );
  const activeWatchlistName =
    initial.activeWatchlist?.trim() ||
    initial.watchlists?.[0]?.name ||
    "Standard";
  const otherWatchlists = (initial.watchlists ?? []).filter(
    (item) => item.name !== activeWatchlistName,
  );
  const market = (
    <>
      {choice("Marktfokus", "market", profile.shape.market.options)}
      {choice(
        "Bevorzugte Datenquelle",
        "provider",
        profile.shape.provider.options,
      )}
      {!setup && (
        <p className="profile-hint">
          Unter „Datenquellen“ siehst du, welcher Anbieter die Kurse liefert.
        </p>
      )}
      <Field label={`Symbole der aktiven Watchlist „${activeWatchlistName}“`}>
        <textarea
          value={list}
          placeholder="z. B. AAPL, MSFT, NVDA"
          onChange={(e) => setList(e.target.value)}
        />
      </Field>
      <p className="profile-hint profile-active-watchlist">
        <strong>Aktive Liste: {activeWatchlistName}</strong>
        {otherWatchlists.length > 0
          ? ` · ${otherWatchlists.length} weitere benannte ${otherWatchlists.length === 1 ? "Watchlist" : "Watchlists"}: ${otherWatchlists.map((item) => item.name).join(", ")}`
          : " · keine weiteren benannten Watchlists"}
      </p>
      <p className="profile-hint">
        Diese Symbole sind dieselbe Liste wie die benannte Watchlist „
        {activeWatchlistName}“ – keine getrennte Kopie. Änderungen hier wirken
        direkt auf die aktive Liste. Trenne bis zu 100 Symbole mit Kommas;
        weitere Listen (höchstens 4, zusammen 300 Symbole) verwaltest du in der
        Symbolsuche.
      </p>
    </>
  );
  const paper = (
    <>
      <Field
        label={`Startkapital (${draft.currency}, Standard für neue Konten)`}
      >
        <input
          type={draft.privacy ? "password" : "number"}
          inputMode="numeric"
          autoComplete="off"
          min="1"
          max="1000000000"
          required
          value={capital}
          onChange={(e) => setCapital(e.target.value)}
        />
      </Field>
      <p className="profile-hint">
        Paper- und Replay-Konten starten mit diesem Betrag in der Basiswährung{" "}
        {draft.currency}; die Kontowährung (z. B. USD) wählst du beim Anlegen.
        Der Wert wird nicht automatisch in andere Währungen umgerechnet.
        Persönliche Depots bleiben getrennt. Es werden keine Orders an einen
        Broker gesendet.
      </p>
    </>
  );

  const watchlistSymbols = [
    ...new Set(
      list
        .toUpperCase()
        .split(/[,;\s]+/)
        .filter(Boolean),
    ),
  ];
  const numericCapital = Number(capital);
  const formattedCapital = Number.isFinite(numericCapital)
    ? numericCapital.toLocaleString(draft.locale)
    : capital;

  if (setup) {
    const overview = (
      <div className="summary">
        <span>Zeitzone</span>
        <strong>{zones[draft.zone]}</strong>
        <span>Basiswährung</span>
        <strong>{draft.currency}</strong>
        <span>Markt</span>
        <strong>
          {draft.market} · {draft.provider}
        </strong>
        <span>Watchlist</span>
        <strong>{watchlistSymbols.length} Symbole</strong>
        <span>Startkapital</span>
        <strong>
          {draft.privacy ? "••••" : formattedCapital} {draft.currency}
        </strong>
      </div>
    );
    const intro = (
      <>
        <p className="setup-lead">
          Lege deine Marktansicht fest und stelle deine erste Watchlist
          zusammen. Deine Einstellungen bleiben in diesem Browser.
        </p>
        <div className="summary setup-summary">
          <span>Arbeitsbereich</span>
          <strong>Privat</strong>
          <span>Speicher</span>
          <strong>Dieses Gerät</strong>
        </div>
      </>
    );
    const views = [intro, general, market, paper, overview];
    const StepIcon = stepIcons[step];
    return (
      <article className="profile profile-setup">
        <header className="setup-top">
          <div className="setup-title">
            <span className="setup-mark">
              <StepIcon />
            </span>
            <div>
              <p className="profile-eyebrow">Einrichtung · TAPEBELL</p>
              <h1>{step === 0 ? "Willkommen bei TAPEBELL" : steps[step]}</h1>
            </div>
          </div>
          <span className="setup-count">
            Schritt {step + 1} von {steps.length}
          </span>
        </header>

        <ol className="setup-progress" aria-label="Einrichtungsfortschritt">
          {steps.map((name, i) => (
            <li
              key={name}
              aria-current={step === i ? "step" : undefined}
              className={
                i < step ? "is-done" : i === step ? "is-current" : undefined
              }
            >
              <span className="setup-dot" aria-hidden="true">
                {i < step ? <Check /> : i + 1}
              </span>
              <span className="setup-step-label">{name}</span>
            </li>
          ))}
        </ol>

        <div className="setup-layout">
          <aside
            className="setup-aside setup-aside-left"
            aria-label="Quelle und Einrichtung"
          >
            <section className="setup-summary-card">
              <h2>
                <Database />
                Quelle &amp; Einrichtung
              </h2>
              <dl>
                <div>
                  <dt>Markt</dt>
                  <dd>{draft.market}</dd>
                </div>
                <div>
                  <dt>Datenquelle</dt>
                  <dd>{draft.provider}</dd>
                </div>
                <div>
                  <dt>Zeitzone</dt>
                  <dd>{zones[draft.zone]}</dd>
                </div>
                <div>
                  <dt>Watchlist</dt>
                  <dd>{watchlistSymbols.length} Symbole</dd>
                </div>
              </dl>
            </section>
          </aside>

          <form onSubmit={submit} className="setup-form">
            {views[step]}
            {(error || saveError) && (
              <p role="alert" className="profile-alert">
                {error || saveError}
              </p>
            )}
            <div className="row actions setup-actions">
              {step > 0 && (
                <Button
                  disabled={busy}
                  onClick={() => {
                    setStep(step - 1);
                    setError("");
                    clearSaveError();
                  }}
                >
                  <ChevronLeft />
                  Zurück
                </Button>
              )}
              <Button type="submit" className="primary" disabled={busy}>
                {step === 4 ? "Dashboard öffnen" : "Weiter"}
                <ArrowRight />
              </Button>
            </div>
          </form>

          <aside
            className="setup-aside setup-aside-right"
            aria-label="Start und Kapital"
          >
            <section className="setup-summary-card">
              <h2>
                <Wallet />
                Start &amp; Kapital
              </h2>
              <dl>
                <div>
                  <dt>Startansicht</dt>
                  <dd>{startLabels[draft.start] ?? screens[draft.start]}</dd>
                </div>
                <div>
                  <dt>Startkapital</dt>
                  <dd>
                    {draft.privacy ? "••••" : formattedCapital} {draft.currency}
                  </dd>
                </div>
              </dl>
            </section>
            <p className="setup-note">
              Deine Einstellungen bleiben zunächst in diesem Browser. Ein
              Profilserver ist optional und wird später manuell abgeglichen.
            </p>
          </aside>
        </div>
      </article>
    );
  }

  const previewAmount = new Intl.NumberFormat(draft.locale, {
    style: "currency",
    currency: draft.currency,
    maximumFractionDigits: 2,
  }).format(1234.56);
  const shortcutKey = `Alt + ${draft.shortcut.toUpperCase()}`;
  const schemeLinks = [
    {
      href: routeFor("D15"),
      label: "KI-Copilot",
      detail: "Chart erklären, Pine-Hilfe, Opt-in",
    },
    {
      href: routeFor("D16"),
      label: "Freigaben & Rechte",
      detail: "Vorschläge, Einzelfreigaben, Audit",
    },
    {
      href: routeFor("D17"),
      label: "MCP",
      detail: "Clients, Tool-Rechte, externe Server",
    },
  ];
  const chartLinks = [
    { href: routeFor("D01"), label: "Charts" },
    { href: routeFor("D02"), label: "Multi-Chart" },
    { href: routeFor("D04"), label: "Indikatoren" },
    { href: routeFor("D05"), label: "Zeichnungen" },
  ];

  return (
    <article className="profile profile-overview" ref={overviewRef}>
      <div className="profile-toolbar">
      <header className="profile-top">
        <div>
          <p className="profile-eyebrow">Profil · dieses Gerät</p>
          <h1>Einstellungen</h1>
          <p className="profile-subtitle">
            Kompakte Übersicht aller Einstellungen. Änderungen werden erst mit
            „Speichern“ übernommen.
          </p>
        </div>
        <div className="profile-top-actions">
          <Button
            disabled={busy || !changed}
            onClick={discard}
            title={changed ? "Änderungen verwerfen" : "Keine Änderungen"}
          >
            <RotateCcw />
            Verwerfen
          </Button>
          <Button
            type="submit"
            form="profile-form"
            className="primary"
            disabled={busy}
          >
            <Save />
            {busy ? "Speichere …" : "Speichern"}
          </Button>
        </div>
      </header>

      <nav
        className="profile-cats"
        aria-label="Zu Einstellungsbereichen springen"
      >
        {categories.map(({ id, label, Icon }) => (
          <button
            key={id}
            type="button"
            aria-current={activeCategory === id ? "location" : undefined}
            title={`Zum Abschnitt „${label}“ springen`}
            onClick={() => jumpTo(id)}
          >
            <Icon />
            {label}
          </button>
        ))}
      </nav>
      </div>

      {(error || saveError) && (
        <p role="alert" className="profile-alert">
          {error || saveError}
        </p>
      )}

      <form
        id="profile-form"
        onSubmit={submit}
        className="profile-overview-grid"
      >
        <section
          id="profile-allgemein"
          className="profile-card"
          aria-labelledby="profile-allgemein-title"
        >
          <header className="profile-card-head">
            <span className="profile-card-icon">
              <Settings2 />
            </span>
            <div>
              <h2 id="profile-allgemein-title">Allgemein</h2>
              <p>Sprache, Zeitzone, Währung und Uhrzeit</p>
            </div>
          </header>
          <div className="profile-card-body">
            {general}
            <p className="profile-hint" id="profile-language-note">
              Oberfläche derzeit nur auf Deutsch verfügbar.
            </p>
          </div>
        </section>

        <section
          id="profile-darstellung"
          className="profile-card"
          aria-labelledby="profile-darstellung-title"
        >
          <header className="profile-card-head">
            <span className="profile-card-icon">
              <Palette />
            </span>
            <div>
              <h2 id="profile-darstellung-title">Darstellung</h2>
              <p>Abstände und Sichtbarkeit von Beträgen</p>
            </div>
          </header>
          <div className="profile-card-body">
            {toggle("Kompakte Abstände", "compact")}
            {toggle("Geldbeträge verbergen", "privacy")}
            <div className="profile-previews">
              <div className="profile-preview">
                <span className="profile-preview-label">
                  Listen-Vorschau · {draft.compact ? "kompakt" : "Normal"}
                </span>
                <div
                  className={`profile-preview-rows${draft.compact ? " is-compact" : ""}`}
                  aria-hidden="true"
                >
                  <div>
                    <strong>Beispiel A</strong>
                    <span>Watchlist</span>
                  </div>
                  <div>
                    <strong>Beispiel B</strong>
                    <span>Watchlist</span>
                  </div>
                </div>
              </div>
              <div className="profile-preview">
                <span className="profile-preview-label">
                  Beträge · {draft.privacy ? "verborgen" : "sichtbar"}
                </span>
                <div className="profile-preview-amount" aria-hidden="true">
                  {draft.privacy ? "••••••" : previewAmount}
                </div>
                <small>Vorschau mit Beispieldaten, keine Kursdaten.</small>
              </div>
            </div>
          </div>
        </section>

        <section
          id="profile-chart"
          className="profile-card"
          aria-labelledby="profile-chart-title"
        >
          <header className="profile-card-head">
            <span className="profile-card-icon">
              <LineChart />
            </span>
            <div>
              <h2 id="profile-chart-title">Chart</h2>
              <p>Startansicht, Spalten und direkte Wege</p>
            </div>
          </header>
          <div className="profile-card-body">
            {choice(
              "Startansicht",
              "start",
              screenIds.filter((id) => id !== "D23" && id !== "D08"),
              {
                ...startLabels,
                D00: "Dashboard",
                D08: "Dashboard",
              },
            )}
            <p className="profile-hint">
              Aktueller Spaltenstand: links {draft.left} px, rechts{" "}
              {draft.right} px.
            </p>
            <Button
              onClick={() =>
                patch({ left: defaults.left, right: defaults.right })
              }
            >
              Spaltenbreiten zurücksetzen
            </Button>
            <div className="profile-links">
              {chartLinks.map((link) => (
                <a key={link.href} href={link.href}>
                  {link.label}
                  <ArrowRight />
                </a>
              ))}
            </div>
          </div>
        </section>

        <section
          id="profile-daten"
          className="profile-card"
          aria-labelledby="profile-daten-title"
        >
          <header className="profile-card-head">
            <span className="profile-card-icon">
              <Database />
            </span>
            <div>
              <h2 id="profile-daten-title">Daten</h2>
              <p>Marktfokus, Quelle, Watchlist und Simulation</p>
            </div>
          </header>
          <div className="profile-card-body">
            {market}
            {paper}
            <div className="profile-links">
              <a href={routeFor("D20")}>
                Datenquellen
                <ArrowRight />
              </a>
              <a href={routeFor("D21")}>
                Datenrouting
                <ArrowRight />
              </a>
              <a href={routeFor("D03")}>
                Symbolsuche
                <ArrowRight />
              </a>
            </div>
          </div>
        </section>

        <section
          id="profile-ki"
          className="profile-card"
          aria-labelledby="profile-ki-title"
        >
          <header className="profile-card-head">
            <span className="profile-card-icon">
              <Bot />
            </span>
            <div>
              <h2 id="profile-ki-title">KI &amp; Agenten</h2>
              <p>Opt-in, Freigaben und MCP-Zugänge</p>
            </div>
          </header>
          <div className="profile-card-body">
            <p className="profile-hint">
              KI und MCP sind standardmäßig deaktiviert und werden nur nach
              ausdrücklicher Aktivierung genutzt. Es gibt keine Orderausführung.
            </p>
            <div className="profile-link-list">
              {schemeLinks.map((link) => (
                <a key={link.href} href={link.href}>
                  <span>
                    <strong>{link.label}</strong>
                    <small>{link.detail}</small>
                  </span>
                  <ArrowRight />
                </a>
              ))}
            </div>
          </div>
        </section>

        <section
          id="profile-benachrichtigungen"
          className="profile-card"
          aria-labelledby="profile-benachrichtigungen-title"
        >
          <header className="profile-card-head">
            <span className="profile-card-icon">
              <Bell />
            </span>
            <div>
              <h2 id="profile-benachrichtigungen-title">Benachrichtigungen</h2>
              <p>Preisalarme und Hinweise</p>
            </div>
          </header>
          <div className="profile-card-body">
            <p className="profile-hint">
              Preisalarme verwaltest du in der Alarmansicht. Dort siehst du
              aktive Regeln, Auslöser und den Prüfstand. Weitere
              Benachrichtigungskanäle sind nicht eingerichtet.
            </p>
            <div className="profile-links">
              <a href={routeFor("D06")}>
                Alarme öffnen
                <ArrowRight />
              </a>
            </div>
          </div>
        </section>

        <section
          id="profile-tastatur"
          className="profile-card"
          aria-labelledby="profile-tastatur-title"
        >
          <header className="profile-card-head">
            <span className="profile-card-icon">
              <Keyboard />
            </span>
            <div>
              <h2 id="profile-tastatur-title">Tastaturkürzel</h2>
              <p>Schnellzugriff auf alle Ansichten</p>
            </div>
          </header>
          <div className="profile-card-body">
            {choice(
              "Schnellzugriff mit Alt",
              "shortcut",
              profile.shape.shortcut.options,
              { k: "Alt + K", j: "Alt + J", p: "Alt + P" },
            )}
            <div className="profile-shortcut-preview">
              <span>Alle Ansichten öffnen</span>
              <kbd>{shortcutKey}</kbd>
            </div>
            <p className="profile-hint">
              Das Kürzel öffnet die Befehlspalette mit allen Ansichten. Weitere
              Kürzel werden je Ansicht angezeigt.
            </p>
          </div>
        </section>

        <section
          id="profile-datenschutz"
          className="profile-card"
          aria-labelledby="profile-datenschutz-title"
        >
          <header className="profile-card-head">
            <span className="profile-card-icon">
              <HardDrive />
            </span>
            <div>
              <h2 id="profile-datenschutz-title">Datenschutz &amp; Speicher</h2>
              <p>Lokales Profil und manueller Profilabgleich</p>
            </div>
          </header>
          <div className="profile-card-body">
            <p className="profile-hint">
              Dein Browser speichert Profil und Watchlist lokal. Für den
              manuellen Abgleich brauchst du einen eingerichteten, geschützten
              Profilserver. Der Abgleich ist nur ohne ungespeicherte Änderungen
              möglich.
            </p>
            <div className="profile-button-row">
              <Button
                disabled={
                  busy ||
                  changed ||
                  syncState === "checking" ||
                  syncState === "unavailable"
                }
                title={
                  syncState === "unavailable"
                    ? "Profilserver nicht erreichbar"
                    : syncState === "checking"
                      ? "Profilserver wird geprüft …"
                      : undefined
                }
                onClick={() => synchronize(true)}
              >
                Profil hochladen
              </Button>
              <Button
                disabled={busy || changed || syncState !== "available"}
                title={
                  syncState === "empty"
                    ? "Noch kein Profil auf dem Server"
                    : syncState === "unavailable"
                      ? "Profilserver nicht erreichbar"
                      : syncState === "checking"
                        ? "Profilserver wird geprüft …"
                        : undefined
                }
                onClick={() => synchronize(false)}
              >
                Serverstand laden
              </Button>
              <Button
                disabled={busy || syncState === "checking"}
                onClick={() => setSyncCheck((value) => value + 1)}
              >
                Serververbindung prüfen
              </Button>
            </div>
            <p className="profile-hint" role="status">
              {syncState === "checking"
                ? "Profilserver wird geprüft … Aktionen sind bis zur Antwort deaktiviert."
                : syncState === "unavailable"
                  ? "Profilserver nicht erreichbar. Hochladen und Laden sind deaktiviert; lokale Änderungen bleiben gespeichert."
                  : syncState === "empty"
                    ? "Profilserver erreichbar, aber noch kein Profil auf dem Server. Nur „Profil hochladen“ ist verfügbar."
                    : changed
                      ? "Ungespeicherte Änderungen: erst speichern oder verwerfen, dann abgleichen."
                      : "Profilserver erreichbar. Hochladen ersetzt den Serverstand; Laden ersetzt lokale Daten nach Bestätigung."}
            </p>
            <Button className="danger" disabled={busy} onClick={reset}>
              Lokale Einstellungen und Watchlist löschen
            </Button>
          </div>
        </section>

        <section
          id="profile-lizenzen"
          className="profile-card"
          aria-labelledby="profile-lizenzen-title"
        >
          <header className="profile-card-head">
            <span className="profile-card-icon">
              <Scale />
            </span>
            <div>
              <h2 id="profile-lizenzen-title">Lizenzen</h2>
              <p>Hinweise, Quellcode und Version</p>
            </div>
          </header>
          <div className="profile-card-body">
            <p className="profile-hint">
              TAPEBELL wird unter AGPL-3.0-only veröffentlicht. Hinweise zu
              Drittanbieter-Komponenten stehen in der NOTICE-Datei.
            </p>
            <div className="profile-link-list">
              <a href="/NOTICE.txt" target="_blank" rel="noopener noreferrer">
                <span>
                  <strong>Drittanbieter-Hinweise</strong>
                  <small>NOTICE.txt</small>
                </span>
                <ExternalLink />
              </a>
              <a
                href="https://github.com/Broda24/tapebell/blob/v0.9.13/LICENSE"
                target="_blank"
                rel="noopener noreferrer"
              >
                <span>
                  <strong>Lizenztext</strong>
                  <small>AGPL-3.0-only</small>
                </span>
                <ExternalLink />
              </a>
              <a
                href="https://github.com/Broda24/tapebell/tree/v0.9.13"
                target="_blank"
                rel="noopener noreferrer"
              >
                <span>
                  <strong>Quellcode</strong>
                  <small>Version 0.9.13</small>
                </span>
                <ExternalLink />
              </a>
            </div>
          </div>
        </section>
      </form>
    </article>
  );
}
