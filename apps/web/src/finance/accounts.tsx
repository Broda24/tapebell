import { useEffect, useState, type FormEvent } from "react";
import { tickerSymbol } from "@tapebell/contracts";
import { Button, Field } from "@tapebell/ui";
import {
  fin,
  loadQuote,
  type Quote,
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
  symbol,
  defaultCapital,
  defaultCurrency,
  onCreated,
}: {
  start?: number;
  symbol: string;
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
  const [submitted, setSubmitted] = useState(false);
  const [quote, setQuote] = useState<Quote | null>(null);
  const instrument = symbol.trim().toUpperCase();
  useEffect(() => {
    setQuote(null);
    if (!tickerSymbol.safeParse(instrument).success) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      loadQuote(instrument, controller.signal)
        .then((value) => {
          if (!controller.signal.aborted && value.symbol === instrument)
            setQuote(value);
        })
        .catch(() => {
          /* An optional hint never blocks account creation. */
        });
    }, 250);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [instrument]);
  const currentQuote = quote?.symbol === instrument ? quote : null;
  const capitalText = parseLocalDecimal(capital, "money");
  const feeText = parseLocalDecimal(feeBps || "0", "price");
  const slipText = parseLocalDecimal(slippageBps || "0", "price");
  const participationText = parseLocalDecimal(
    participationBps || "1000",
    "price",
  );
  const startTime = toMs(replayStart);
  const endTime = toMs(replayEnd);
  const problems: Record<string, string> = {};
  function checkNumber(
    key: string,
    value: string | null,
    min: number,
    max: number,
  ) {
    if (
      !value ||
      Number(value) < min ||
      Number(value) > max ||
      (value.split(".")[1]?.length ?? 0) > 2
    )
      problems[key] =
        `Zahl von ${min.toLocaleString("de-DE")} bis ${max.toLocaleString("de-DE")} mit höchstens zwei Nachkommastellen eingeben.`;
  }
  checkNumber("capital", capitalText, 0.01, 1e12);
  checkNumber("fee", feeText, 0, 500);
  checkNumber("slip", slipText, 0, 500);
  if (mode === "replay") {
    checkNumber("participation", participationText, 1, 10000);
    if (
      !startTime ||
      startTime < Date.UTC(2000, 0, 1) ||
      startTime > Date.now() + 60000
    )
      problems.start =
        "Startzeit zwischen dem 01.01.2000 (UTC) und jetzt wählen.";
    if (
      replayEnd &&
      (!endTime ||
        endTime <= (startTime ?? 0) ||
        endTime > Date.now() + 86400000)
    )
      problems.end =
        "Endzeit nach dem Start und höchstens 24 Stunden ab jetzt wählen.";
  }
  function validation(key: string) {
    return submitted && problems[key]
      ? { "aria-invalid": true, "aria-describedby": `account-${key}` }
      : {};
  }
  function feedback(key: string) {
    return (
      submitted &&
      problems[key] && (
        <small role="alert" id={`account-${key}`}>
          {problems[key]}
        </small>
      )
    );
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    setError("");
    setSubmitted(true);
    if (busy || Object.keys(problems).length) return;
    const body: Record<string, unknown> = {
      mode,
      name: name.trim() || undefined,
      capital: capitalText,
      currency,
      feeBps: feeText,
      slippageBps: slipText,
    };
    if (mode === "replay") {
      body.participationBps = participationText;
      body.replayStart = startTime;
      if (endTime !== null) body.replayEnd = endTime;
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
    <form className="fin-form fin-creator" onSubmit={submit} noValidate>
      <h2>Neues Paper- oder Replay-Konto</h2>
      <p>
        Interne Simulation ohne Broker.{" "}
        {mode === "paper"
          ? "Die Paper-Prüfung benötigt aktuelle, unverzögerte Geld- und Briefkurse aus der Originalquelle. Eine Ausführung ist nicht garantiert."
          : "Replay nutzt historische Kurse bis zur Replay-Uhrzeit. Das verfügbare Bar-Volumen begrenzt die Ausführung."}
        {mode === "paper" &&
          currentQuote?.delayed &&
          ` Der Kurs für ${instrument} ist verzögert.`}
      </p>
      <div className="fin-grid">
        <Field label="Kontotyp">
          <select
            value={mode}
            onChange={(e) => {
              setMode(e.target.value as AccountMode);
              setError("");
              setSubmitted(false);
            }}
          >
            <option value="paper">Paper-Konto</option>
            <option value="replay">Replay-Konto</option>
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
            {...validation("capital")}
            onChange={(e) => setCapital(e.target.value)}
          />
          {feedback("capital")}
        </Field>
        <Field label="Kontowährung">
          <select
            value={currency}
            aria-describedby="account-currency"
            onChange={(e) => setCurrency(e.target.value)}
          >
            {currencies.map((item) => (
              <option key={item} value={item}>
                {item}
              </option>
            ))}
          </select>
          <small id="account-currency" role="status">
            {currentQuote?.currency && currentQuote.currency !== currency
              ? `${instrument} handelt in ${currentQuote.currency}. Für dieses Instrument brauchst du ein Konto in ${currentQuote.currency}.`
              : "Konto und Instrument müssen dieselbe Währung haben. Keine FX-Umrechnung."}
          </small>
        </Field>
      </div>
      <h3>Kosten je Ausführung</h3>
      <div className="fin-grid">
        <Field label="Gebühren (Basispunkte, 100 = 1 %)">
          <input
            inputMode="decimal"
            value={feeBps}
            {...validation("fee")}
            onChange={(e) => setFeeBps(e.target.value)}
          />
          {feedback("fee")}
        </Field>
        <Field label="Slippage (Basispunkte)">
          <input
            inputMode="decimal"
            value={slippageBps}
            {...validation("slip")}
            onChange={(e) => setSlippageBps(e.target.value)}
          />
          {feedback("slip")}
        </Field>
      </div>
      {mode === "replay" && (
        <>
          <h3>Replay-Zeitraum und Liquidität</h3>
          <div className="fin-grid">
            <Field label="Liquiditätsanteil je Bar (Basispunkte, 10000 = 100 %)">
              <input
                inputMode="decimal"
                value={participationBps}
                {...validation("participation")}
                onChange={(e) => setParticipationBps(e.target.value)}
              />
              {feedback("participation")}
            </Field>
            <Field label="Replay-Start (lokale Zeit)">
              <input
                type="datetime-local"
                step={60}
                required
                value={replayStart}
                {...validation("start")}
                onChange={(e) => setReplayStart(e.target.value)}
              />
              {feedback("start")}
            </Field>
            <Field label="Replay-Ende (optional, lokale Zeit)">
              <input
                type="datetime-local"
                step={60}
                value={replayEnd}
                {...validation("end")}
                onChange={(e) => setReplayEnd(e.target.value)}
              />
              {feedback("end")}
            </Field>
          </div>
          <p className="fin-hint">
            Pro Bar kann höchstens der eingestellte Anteil am Volumen ausgeführt
            werden. Beispiel: 1.000 Basispunkte entsprechen 10 %.
          </p>
        </>
      )}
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
