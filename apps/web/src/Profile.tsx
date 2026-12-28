import { useRef, useState, type FormEvent } from "react";
import {
  ArrowRight,
  Check,
  ChevronLeft,
  Settings2,
  Globe2,
  Star,
  Wallet,
  ShieldCheck,
  Database,
} from "lucide-react";
import {
  defaults,
  profile,
  screenIds,
  screens,
  type Profile,
} from "@tapebell/contracts";
import { Button, Field, Tabs } from "@tapebell/ui";

export type Commit = (p: Profile) => Promise<boolean>;
const steps = [
  "Willkommen",
  "Grundeinstellungen",
  "Watchlist",
  "Paper Trading",
  "Überblick",
];
const icons = [Settings2, Globe2, Star, Wallet, ShieldCheck];
const tabs = ["Allgemein", "Darstellung", "Märkte", "Speicher & Sync"];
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
  const [draft, setDraft] = useState(initial);
  const [list, setList] = useState(initial.watchlist.join(", "));
  const [error, setError] = useState("");
  const [capital, setCapital] = useState(String(initial.capital));
  const submitting = useRef(false);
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
      <label className="toggle">
        <input
          type="checkbox"
          checked={draft[key]}
          onChange={(e) => patch({ [key]: e.target.checked })}
        />
        {label}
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
          ? "Bitte 1 bis 1.000.000.000 ganze USD eingeben."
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
        await commit(parsed.data);
      }
    } finally {
      submitting.current = false;
    }
  }
  const general = (
    <>
      <Field label="Sprache">
        <select disabled>
          <option>Deutsch</option>
        </select>
      </Field>
      {choice("Zeitzone", "zone", profile.shape.zone.options)}
      {choice("Basiswährung", "currency", profile.shape.currency.options)}
      {choice("Zahlen und Datum", "locale", profile.shape.locale.options, {
        "de-DE": "1.234,56 · 31.12.2026",
        "de-CH": "1’234.56 · 31.12.2026",
        "en-US": "1,234.56 · 12/31/2026",
      })}
      {toggle("24-Stunden-Uhr", "clock24")}
    </>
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
        <div className="sources-hint">
          <p>
            Die bevorzugte Quelle ist nur eine Präferenz. Welche Quelle
            tatsächlich antwortet, welche Schlüssel fehlen und wie das Routing
            steht, zeigt D20.
          </p>
          <a
            className="sources-link"
            href="#D20"
            title="Datenquellen und Routing in D20 öffnen"
          >
            <Database />
            Datenquellen
            <small>D20</small>
          </a>
        </div>
      )}
      <Field label="Symbole deiner Watchlist">
        <textarea
          value={list}
          placeholder="z. B. AAPL, MSFT, NVDA"
          onChange={(e) => setList(e.target.value)}
        />
      </Field>
      <p>
        Trenne Symbole mit Kommas. Weitere Listen verwaltest du in der
        Symbolsuche. Die tatsächliche Kursquelle siehst du unter Datenrouting.
      </p>
    </>
  );
  const paper = (
    <>
      <Field label="Startkapital für die Simulation (USD)">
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
      <p>
        Das Startkapital gilt für neue Paper-Konten. Persönliche Depots bleiben
        getrennt. TAPEBELL sendet keine Orders an Broker.
      </p>
    </>
  );
  const intro = (
    <>
      <h1>Willkommen bei TAPEBELL</h1>
      <p>
        Lege deine Marktansicht fest und stelle deine erste Watchlist zusammen.
        Deine Einstellungen bleiben in diesem Browser.
      </p>
      <div className="summary">
        <span>Arbeitsbereich</span>
        <strong>Privat</strong>
        <span>Handel</span>
        <strong>Nur Simulation</strong>
        <span>Speicher</span>
        <strong>Dieses Gerät</strong>
      </div>
    </>
  );
  const review = (
    <div className="summary">
      <span>Zeitzone</span>
      <strong>{draft.zone}</strong>
      <span>Basiswährung</span>
      <strong>{draft.currency}</strong>
      <span>Markt</span>
      <strong>
        {draft.market} · {draft.provider}
      </strong>
      <span>Watchlist</span>
      <strong>{draft.watchlist.length} Symbole</strong>
      <span>Startkapital</span>
      <strong>
        {draft.privacy ? "••••" : draft.capital.toLocaleString(draft.locale)}{" "}
        USD
      </strong>
    </div>
  );
  const views = [intro, general, market, paper, review];
  const settings = [
    general,
    <>
      {choice(
        "Startansicht",
        "start",
        screenIds.filter((id) => id !== "D23"),
        screens,
      )}
      {choice(
        "Schnellzugriff mit Alt",
        "shortcut",
        profile.shape.shortcut.options,
        { k: "Alt + K", j: "Alt + J", p: "Alt + P" },
      )}
      {toggle("Kompakte Abstände", "compact")}
      {toggle("Geldbeträge verbergen", "privacy")}
      <Button
        onClick={() => patch({ left: defaults.left, right: defaults.right })}
      >
        Spaltenbreiten zurücksetzen
      </Button>
    </>,
    <>
      {market}
      {paper}
    </>,
    <>
      <p>
        Profil und Watchlist liegen in IndexedDB. Der manuelle Abgleich benötigt
        eine konfigurierte, geschützte Profil-API. Speichere Änderungen vor dem
        Abgleich.
      </p>
      <div className="row">
        <Button disabled={busy} onClick={() => synchronize(true)}>
          Profil hochladen
        </Button>
        <Button disabled={busy} onClick={() => synchronize(false)}>
          Serverstand laden
        </Button>
      </div>
      <Button className="danger" disabled={busy} onClick={reset}>
        Lokale Einstellungen und Watchlist löschen
      </Button>
    </>,
  ];
  return (
    <article className="profile">
      {!setup && (
        <>
          <div className="profile-head">
            <h1>Einstellungen</h1>
            <a
              className="sources-link"
              href="#D20"
              title="Datenquellen und Routing in D20 öffnen"
            >
              <Database />
              Datenquellen
              <small>D20</small>
            </a>
          </div>
          <Tabs
            items={tabs}
            active={step}
            select={(index) => {
              setStep(index);
              setError("");
              clearSaveError();
            }}
          />
        </>
      )}
      <div className={setup ? "wizard" : ""}>
        {setup && (
          <ol>
            {steps.map((name, i) => {
              const Icon = i < step ? Check : icons[i];
              return (
                <li key={name} aria-current={step === i ? "step" : undefined}>
                  <Icon />
                  {name}
                </li>
              );
            })}
          </ol>
        )}
        <form onSubmit={submit}>
          {setup && step > 0 && <h1>{steps[step]}</h1>}
          {setup ? views[step] : settings[step]}
          {(error || saveError) && <p role="alert">{error || saveError}</p>}
          {(setup || step !== 3) && (
            <div className="row actions">
              {setup && step > 0 && (
                <Button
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
                {setup
                  ? step === 4
                    ? "Dashboard öffnen"
                    : "Weiter"
                  : "Speichern"}
                <ArrowRight />
              </Button>
            </div>
          )}
        </form>
      </div>
    </article>
  );
}
