import assert from "node:assert/strict";
import test from "node:test";
import {
  fmtCount,
  fmtOptionPrice,
  optionActivityTooltip,
} from "../apps/web/src/insights/format";
import { VELA_DE_SUPPLEMENT } from "../apps/web/src/velaLocale";

test("German counters cover zero, singular and plural without parentheses", () => {
  assert.equal(fmtCount(0, "Hinweis", "Hinweise"), "0 Hinweise");
  assert.equal(fmtCount(1, "Hinweis", "Hinweise"), "1 Hinweis");
  assert.equal(fmtCount(2, "Hinweis", "Hinweise"), "2 Hinweise");
  assert.equal(fmtCount(0, "Regel", "Regeln", "Keine Regeln"), "Keine Regeln");
  assert.equal(fmtCount(1, "Alarm", "Alarme"), "1 Alarm");
  assert.equal(fmtCount(2, "Alarm", "Alarme"), "2 Alarme");
  assert.equal(fmtCount(1, "Risiko", "Risiken"), "1 Risiko");
  assert.equal(fmtCount(1, "Order", "Orders"), "1 Order");
  assert.equal(fmtCount(1, "Termin", "Termine"), "1 Termin");
});

test("option prices and volumes are localized with midpoint precision", () => {
  const artifact = 60.724999999999994;
  assert.equal(fmtOptionPrice(artifact, "USD", "de-DE"), "60,725 USD");
  assert.equal(fmtOptionPrice(0.005, "USD", "de-DE"), "0,005 USD");
  assert.equal(fmtOptionPrice(0.005, "USD", "de-CH"), "0.005 USD");
  assert.equal(fmtOptionPrice(artifact, "USD", "en-US"), "60.725 USD");
  const item = { volume: 1234567, price: artifact, priceBasis: "mark", currency: "USD" } as const;
  assert.match(optionActivityTooltip(item, "de-DE"), /Volumen 1\.234\.567 × Markpreis 60,725 USD/);
  assert.match(optionActivityTooltip(item, "de-CH"), /Volumen 1['’]234['’]567 × Markpreis 60\.725 USD/);
  assert.match(optionActivityTooltip(item, "en-US"), /Volumen 1,234,567 × Markpreis 60\.725 USD/);
  assert.equal(fmtOptionPrice(12, null, "de-DE"), "12,00 (Währung unbekannt)");
  assert.equal(fmtOptionPrice(null, "USD", "de-DE"), "—");
});

test("option activity tooltip discloses estimate, basis, currency and values", () => {
  const mark = optionActivityTooltip(
    {
      volume: 1234,
      price: 60.724999999999994,
      priceBasis: "mark",
      currency: "USD",
    },
    "de-DE",
  );
  assert.match(mark, /Geschätzt aus Kettensnapshot/);
  assert.match(mark, /kein Tick-Handel/);
  assert.match(mark, /Volumen 1\.234/);
  assert.match(mark, /Markpreis 60,725 USD/);
  assert.doesNotMatch(mark, /724999/);
  assert.match(mark, /Multiplikator/);

  const last = optionActivityTooltip(
    { volume: 2500, price: 0.005, priceBasis: "last", currency: "USD" },
    "de-DE",
  );
  assert.match(last, /Volumen 2\.500/);
  assert.match(last, /Letzter Kurs 0,005 USD/);
  assert.doesNotMatch(last, /Markpreis/);
  assert.match(last, /Geschätzt aus Kettensnapshot/);
});

test("Vela German supplement localizes trading session labels", () => {
  assert.equal(
    VELA_DE_SUPPLEMENT["widget.bottombar.session.regular"],
    "Reguläre Handelszeiten (RTH)",
  );
  assert.equal(
    VELA_DE_SUPPLEMENT["widget.bottombar.session.extended"],
    "Erweiterte Handelszeiten (ETH)",
  );
  assert.match(VELA_DE_SUPPLEMENT["widget.bottombar.sessionAll"], /\(RTH\)/);
  assert.match(VELA_DE_SUPPLEMENT["widget.bottombar.sessionAll"], /\(ETH\)/);
});
