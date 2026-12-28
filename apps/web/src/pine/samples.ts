import type { ScriptKind } from "./types";

export interface ScriptTemplate {
  id: string;
  label: string;
  kind: ScriptKind;
  description: string;
  source: string;
}

export const SCRIPT_TEMPLATES: ScriptTemplate[] = [
  {
    id: "ema-rsi",
    label: "EMA & RSI (Indikator)",
    kind: "indicator",
    description:
      "RSI mit EMA-Signallinie und festen Schwellen. Keine Handelslogik.",
    source: `//@version=6
indicator("EMA & RSI", overlay=false, precision=2)

length = input.int(14, "RSI-Laenge", minval=2, maxval=100)

rsiValue = ta.rsi(close, length)
signalLine = ta.ema(rsiValue, 9)

plot(rsiValue, "RSI", color=color.aqua, linewidth=2)
plot(signalLine, "Signal", color=color.orange)
hline(70, "Ueberkauft")
hline(30, "Ueberverkauft")
`,
  },
  {
    id: "sma-strategy",
    label: "SMA-Kreuz (Strategie)",
    kind: "strategy",
    description:
      "Einfache gleitende Durchschnitte mit prozentualer Positionsgröße und Gebühren.",
    source: `//@version=6
strategy("SMA Cross", overlay=true, initial_capital=100000, default_qty_type=strategy.percent_of_equity, default_qty_value=25, commission_type=strategy.commission.percent, commission_value=0.05, slippage=1)

fastLength = input.int(10, "Schnelle Laenge", minval=2, maxval=100)
slowLength = input.int(30, "Langsame Laenge", minval=3, maxval=300)

fast = ta.sma(close, fastLength)
slow = ta.sma(close, slowLength)

plot(fast, "Schnell", color=color.aqua)
plot(slow, "Langsam", color=color.orange)

if ta.crossover(fast, slow)
    strategy.entry("Long", strategy.long)
if ta.crossunder(fast, slow)
    strategy.close("Long")
`,
  },
  {
    id: "ema-alert",
    label: "EMA-Kreuz mit Alarm",
    kind: "indicator",
    description:
      "Erzeugt alertcondition-Ereignisse für dauerhafte Pine-Alarme im Companion.",
    source: `//@version=6
indicator("EMA Cross Alert", overlay=true)

fast = ta.ema(close, 9)
slow = ta.ema(close, 21)

crossUp = ta.crossover(fast, slow)
crossDown = ta.crossunder(fast, slow)

plot(fast, "EMA 9", color=color.aqua, linewidth=2)
plot(slow, "EMA 21", color=color.orange)

alertcondition(crossUp, "Golden Cross", "EMA 9 kreuzt EMA 21 von unten")
alertcondition(crossDown, "Death Cross", "EMA 9 kreuzt EMA 21 von oben")
`,
  },
];

export function templateById(id: string): ScriptTemplate {
  return (
    SCRIPT_TEMPLATES.find((entry) => entry.id === id) ?? SCRIPT_TEMPLATES[0]!
  );
}
