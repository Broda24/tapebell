import { useState, type FormEvent } from "react";
import { Button, Field } from "@tapebell/ui";
import {
  fin,
  type AccountMode,
  type AccountSettings,
  type AccountSnapshot,
} from "./api";
import { parseLocalDecimal } from "./format";
import { FinNotice } from "./ui";

const currencies = ["EUR", "USD", "CHF", "GBP"];

export function toMs(value: string): number | null {
  if (!value) return null;
  const ms = new Date(value).getTime();
  return Number.isFinite(ms) ? ms : null;
}

export function AccountCreator({
  start,
  defaultCapital,
  defaultCurrency,
  onCreated,
}: {
  start?: number;
  defaultCapital: number;
  defaultCurrency: string;
  onCreated: (snapshot: AccountSnapshot) => void;
}) {
  const [mode, setMode] = useState<AccountMode>(start ? "replay" : "paper");
  const [name, setName] = useState("");
  const [capital, setCapital] = useState(String(defaultCapital));
  const [currency, setCurrency] = useState(
    currencies.includes(defaultCurrency) ? defaultCurrency : "EUR",
  );
  const [feeBps, setFeeBps] = useState("0");
  const [slippageBps, setSlippageBps] = useState("0");
  const [participationBps, setParticipationBps] = useState("1000");
  const [replayStart, setReplayStart] = useState(() =>
    start
      ? new Date(start - new Date(start).getTimezoneOffset() * 60000)
          .toISOString()
          .slice(0, 16)
      : "",
  );
  const [replayEnd, setReplayEnd] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function submit(event: FormEvent) {
    event.preventDefault();
    setError("");
    const capitalText = parseLocalDecimal(capital, "money");
    if (!capitalText) {
      setError("Startkapital ist keine gültige Dezimalzahl.");
      return;
    }
    const feeText = parseLocalDecimal(feeBps || "0", "price");
    const slipText = parseLocalDecimal(slippageBps || "0", "price");
    const participationText = parseLocalDecimal(
      participationBps || "1000",
      "price",
    );
    if (!feeText || !slipText || !participationText) {
      setError("Gebühren, Slippage und Liquiditätsanteil müssen Zahlen sein.");
      return;
    }
    const body: Record<string, unknown> = {
      mode,
      name: name.trim() || undefined,
      capital: capitalText,
      currency,
      feeBps: feeText,
      slippageBps: slipText,
      participationBps: participationText,
    };
    if (mode === "replay") {
      const start = toMs(replayStart);
      if (!start) {
        setError("Für ein Replay-Konto ist eine Startzeit erforderlich.");
        return;
      }
      body.replayStart = start;
      const end = toMs(replayEnd);
      if (end !== null) body.replayEnd = end;
    }
    setBusy(true);
    try {
      const result = await fin<{ snapshot: AccountSnapshot }>(
        "paper/accounts",
        body,
      );
      onCreated(result.snapshot);
      setName("");
      setError("");
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : "Konto konnte nicht angelegt werden.",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="fin-form fin-creator" onSubmit={submit}>
      <h2>Neues Paper- oder Replay-Konto</h2>
      <p>
        Interne Paper-Simulation ohne Broker. Paper-Konten nutzen aktuelle
        Kurse (unverzögert), Replay-Konten ausschließlich historische Kurse bis
        zur Replay-Uhrzeit. Gebühren und Slippage werden je Ausführung
        angewendet.
      </p>
      <div className="fin-grid">
        <Field label="Kontotyp">
          <select
            value={mode}
            onChange={(e) => setMode(e.target.value as AccountMode)}
          >
            <option value="paper">Paper-Konto (Live-Kurse)</option>
            <option value="replay">Replay (eigene Uhr)</option>
          </select>
        </Field>
        <Field label="Name (optional)">
          <input
            value={name}
            maxLength={80}
            placeholder={mode === "replay" ? "Replay-Konto" : "Paper-Konto"}
            onChange={(e) => setName(e.target.value)}
          />
        </Field>
        <Field label="Startkapital">
          <input
            inputMode="decimal"
            required
            value={capital}
            onChange={(e) => setCapital(e.target.value)}
          />
        </Field>
        <Field label="Kontowährung">
          <select
            value={currency}
            onChange={(e) => setCurrency(e.target.value)}
          >
            {currencies.map((item) => (
              <option key={item} value={item}>
                {item}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Gebühren (Basispunkte, 100 = 1 %)">
          <input
            inputMode="decimal"
            value={feeBps}
            onChange={(e) => setFeeBps(e.target.value)}
          />
        </Field>
        <Field label="Slippage (Basispunkte)">
          <input
            inputMode="decimal"
            value={slippageBps}
            onChange={(e) => setSlippageBps(e.target.value)}
          />
        </Field>
        <Field label="Liquiditätsanteil je Bar (Basispunkte, 10000 = 100 %)">
          <input
            inputMode="decimal"
            value={participationBps}
            onChange={(e) => setParticipationBps(e.target.value)}
          />
        </Field>
        {mode === "replay" && (
          <>
            <Field label="Replay-Start (lokale Zeit)">
              <input
                type="datetime-local"
                step={60}
                required
                value={replayStart}
                onChange={(e) => setReplayStart(e.target.value)}
              />
            </Field>
            <Field label="Replay-Ende (optional, lokale Zeit)">
              <input
                type="datetime-local"
                step={60}
                value={replayEnd}
                onChange={(e) => setReplayEnd(e.target.value)}
              />
            </Field>
          </>
        )}
      </div>
      <p className="fin-hint">
        Der Liquiditätsanteil begrenzt Ausführungen (inkl. Teilausführungen) im
        Replay auf Anteil × Bar-Volumen und erzeugt damit Teilausführungen über
        mehrere Bars. Im Paper-Konto werden Ausführungen durch verfügbares
        Guthaben bzw. Stückzahl begrenzt. FX wird nicht unterstützt: Konto- und
        Instrumentwährung müssen übereinstimmen.
      </p>
      {error && <FinNotice tone="danger">{error}</FinNotice>}
      <div className="fin-row">
        <Button type="submit" className="primary" disabled={busy}>
          {busy ? "Wird angelegt …" : "Konto anlegen"}
        </Button>
      </div>
    </form>
  );
}

export function AccountSelect({
  accounts,
  value,
  onChange,
  allowAll = false,
}: {
  accounts: AccountSettings[];
  value: string;
  onChange: (value: string) => void;
  allowAll?: boolean;
}) {
  return (
    <Field label="Konto">
      <select value={value} onChange={(e) => onChange(e.target.value)}>
        {allowAll && <option value="">Alle Konten</option>}
        {accounts.map((account) => (
          <option key={account.id} value={account.id}>
            {account.name} ·{" "}
            {account.mode === "replay" ? "Replay-Konto" : "Paper-Konto"} ·{" "}
            {account.currency}
          </option>
        ))}
      </select>
    </Field>
  );
}
