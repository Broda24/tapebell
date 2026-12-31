import {
  Fragment,
  useMemo,
  useRef,
  useState,
} from "react";
import { Calculator, Search, Trash2 } from "lucide-react";
import { Button, Tool } from "@tapebell/ui";
import type { FeatureProps } from "../feature";
import { EChart, CHART_COLORS } from "./charts";
import {
  fmtAge,
  detailMessage,
  fmtDate,
  fmtDateOnly,
  fmtNumber,
  fmtPercent,
  fmtSignedPercent,
  toneClass,
  type LocaleProfile,
} from "./format";
import {
  AsOf,
  Badge,
  Dash,
  DelayedBadge,
  EmptyState,
  ErrorNote,
  GapList,
  InsightsTabs,
  Loading,
  PanelHeader,
} from "./shared";
import type { OptionContract, Quote } from "./types";
import { optionLegPrice, optionSpreadState } from "./optionsMath";
import { newLeg, priceLegs, type Leg, type PricedLeg } from "./optionDraft";
import { useOptionsChain } from "./useOptionsChain";

function priceLeg(
  contract: OptionContract,
  action: Leg["action"],
): { price: number; source: "Ask" | "Bid" | "Mark" } | null {
  return optionLegPrice(contract, action);
}

function contractMarkUsable(
  contract: OptionContract | undefined,
): contract is OptionContract & { mark: number } {
  return Boolean(
    contract &&
      contract.mark !== null &&
      Number.isFinite(contract.mark) &&
      contract.mark > 0 &&
      optionSpreadState(contract.bid, contract.ask) !== "crossed",
  );
}

function SpreadCell({
  contract,
  locale,
}: {
  contract: OptionContract;
  locale: string;
}) {
  const state = optionSpreadState(contract.bid, contract.ask);
  if (state === "valid") {
    return (
      <span className="insights-bidask">
        {fmtNumber(contract.bid, locale, 2)}
        <small>/</small>
        {fmtNumber(contract.ask, locale, 2)}
      </span>
    );
  }
  if (state === "crossed") {
    return (
      <span
        className="insights-quote-warning"
        title="Briefkurs liegt unter Geldkurs – Quote ist unplausibel und wird nicht angezeigt"
      >
        nicht verfügbar · Brief &lt; Geld
      </span>
    );
  }
  return (
    <span
      className="insights-quote-missing"
      title="Geld- oder Briefkurs fehlt"
    >
      nicht verfügbar
    </span>
  );
}

function intrinsic(
  contract: OptionContract,
  underlyingAtExpiry: number,
): number {
  return contract.type === "call"
    ? Math.max(0, underlyingAtExpiry - contract.strike)
    : Math.max(0, contract.strike - underlyingAtExpiry);
}

function legPayoff(leg: PricedLeg, underlyingAtExpiry: number): number {
  const sign = leg.action === "buy" ? 1 : -1;
  return (
    sign *
    leg.quantity *
    leg.contract.multiplier *
    (intrinsic(leg.contract, underlyingAtExpiry) - leg.price)
  );
}

function totalPayoff(legs: PricedLeg[], underlyingAtExpiry: number): number {
  return legs.reduce((sum, leg) => sum + legPayoff(leg, underlyingAtExpiry), 0);
}

type ScenarioSummary = {
  breakEvens: number[];
  maxProfit: number | null; // null = unbegrenzt
  maxLoss: number | null; // null = unbegrenzt
  netPremium: number;
  points: { price: number; payoff: number }[];
  lower: number;
  upper: number;
  strikes: number[];
};

function computeScenario(
  legs: PricedLeg[],
  underlyingPrice: number | null,
): ScenarioSummary | null {
  if (!legs.length) return null;
  const strikes = [...new Set(legs.map((leg) => leg.contract.strike))].sort(
    (a, b) => a - b,
  );
  if (!strikes.length) return null;
  const minStrike = strikes[0];
  const maxStrike = strikes[strikes.length - 1];
  const base =
    underlyingPrice !== null && underlyingPrice > 0 ? underlyingPrice : null;
  const lower = Math.max(
    0.01,
    Math.min(base !== null ? base * 0.6 : minStrike * 0.6, minStrike * 0.9),
  );
  const upper = Math.max(
    base !== null ? base * 1.4 : maxStrike * 1.4,
    maxStrike * 1.1,
  );
  const grid = new Set<number>([lower, upper, ...strikes]);
  for (let i = 0; i <= 48; i += 1) grid.add(lower + ((upper - lower) * i) / 48);
  if (base !== null) grid.add(base);
  const sortedGrid = [...grid]
    .filter((value) => value >= lower && value <= upper)
    .sort((a, b) => a - b);
  const points = sortedGrid.map((price) => ({
    price,
    payoff: totalPayoff(legs, price),
  }));

  const breakEvens: number[] = [];
  const addBreakEven = (value: number) => {
    if (value < lower - 1e-6 || value > upper + 1e-6) return;
    if (!breakEvens.some((existing) => Math.abs(existing - value) < 1e-4))
      breakEvens.push(value);
  };
  const critical = [
    lower,
    ...strikes.filter((s) => s > lower && s < upper),
    upper,
  ].sort((a, b) => a - b);
  for (let i = 0; i < critical.length; i += 1) {
    const x0 = critical[i];
    const f0 = totalPayoff(legs, x0);
    if (Math.abs(f0) < 1e-7) addBreakEven(x0);
    if (i + 1 < critical.length) {
      const x1 = critical[i + 1];
      const f1 = totalPayoff(legs, x1);
      if (Math.abs(f1) < 1e-7) addBreakEven(x1);
      if ((f0 < -1e-7 && f1 > 1e-7) || (f0 > 1e-7 && f1 < -1e-7)) {
        const root = x0 + ((x1 - x0) * (0 - f0)) / (f1 - f0);
        addBreakEven(root);
      }
    }
  }
  breakEvens.sort((a, b) => a - b);

  // As S -> infinity, only calls keep slope; puts are capped at strike.
  const upsideSlope = legs.reduce(
    (sum, leg) =>
      sum +
      (leg.contract.type === "call"
        ? (leg.action === "buy" ? 1 : -1) *
          leg.quantity *
          leg.contract.multiplier
        : 0),
    0,
  );
  const candidates = [0, lower, upper, ...strikes].map((price) =>
    totalPayoff(legs, price),
  );
  const maxProfit = upsideSlope > 0 ? null : Math.max(...candidates);
  const maxLoss = upsideSlope < 0 ? null : Math.min(...candidates);
  const netPremium = legs.reduce(
    (sum, leg) =>
      sum +
      (leg.action === "buy" ? -1 : 1) *
        leg.contract.multiplier *
        leg.quantity *
        leg.price,
    0,
  );
  return {
    breakEvens,
    maxProfit,
    maxLoss,
    netPremium,
    points,
    lower,
    upper,
    strikes,
  };
}

function fmtOptionAmount(
  value: number | null,
  currency: string | null,
  locale: string,
  signed = true,
): string {
  if (value === null) return "unbegrenzt";
  const prefix = signed && value > 0 ? "+" : "";
  return `${prefix}${fmtNumber(value, locale, 2)}${currency ? ` ${currency}` : " (Währung unbekannt)"}`;
}

function closestStrike(
  contracts: OptionContract[],
  target: number | null,
): number | null {
  if (target === null) return null;
  let best: number | null = null;
  for (const contract of contracts) {
    if (
      best === null ||
      Math.abs(contract.strike - target) < Math.abs(best - target)
    )
      best = contract.strike;
  }
  return best;
}

function UnderlyingCard({
  quote,
  profile,
  chainAsOf,
}: {
  quote: Quote | null;
  profile: LocaleProfile;
  chainAsOf: number | null;
}) {
  if (!quote) {
    return (
      <section
        className="insights-card insights-underlying-card"
        aria-label="Basiswert"
      >
        <PanelHeader title="Basiswert" />
        <div className="insights-card-body">
          <p className="insights-inline-gap">
            Kein Basiswertkurs in der Optionsantwort enthalten. Szenarien nutzen
            nur Strikes und Prämien; Prozent-Szenarien bleiben ohne Basiswert
            gesperrt.
          </p>
        </div>
      </section>
    );
  }
  const spreadState = optionSpreadState(quote.bid, quote.ask);
  const asOfDiff =
    quote.time !== null && chainAsOf !== null ? chainAsOf - quote.time : null;
  const differentAsOf =
    asOfDiff !== null && Math.abs(asOfDiff) > 15 * 60_000;
  return (
    <section
      className="insights-card insights-underlying-card"
      aria-label="Basiswert"
    >
      <PanelHeader
        title={`Basiswert ${quote.symbol}`}
        subtitle={`${quote.source}${quote.feed ? ` · Feed ${quote.feed}` : ""} · Kursstand ${quote.time ? `${fmtDate(quote.time, profile)} (${fmtAge(quote.time)})` : "unbekannt"}`}
        actions={<DelayedBadge delayed={quote.delayed} feed={quote.feed} />}
      />
      <div className="insights-card-body insights-underlying-body">
        <strong className="insights-underlying-price">
          {quote.price === null ? (
            <Dash />
          ) : (
            fmtNumber(quote.price, profile.locale, 2)
          )}
          <small>{quote.currency ?? "Währung unbekannt"}</small>
        </strong>
        <span
          className={`insights-underlying-change ${toneClass(quote.changePercent)}`}
        >
          {spreadState === "valid" &&
          quote.bid !== null &&
          quote.ask !== null ? (
            <>
              Geld {fmtNumber(quote.bid, profile.locale, 2)} / Brief{" "}
              {fmtNumber(quote.ask, profile.locale, 2)}
            </>
          ) : spreadState === "crossed" ? (
            <span className="insights-quote-warning" role="note">
              Geld/Brief nicht verfügbar – Briefkurs liegt unter Geldkurs
              (unplausible Quote)
            </span>
          ) : (
            <span className="insights-quote-missing">
              Geld/Brief nicht verfügbar
            </span>
          )}
        </span>
        <span className={toneClass(quote.changePercent)}>
          {fmtSignedPercent(quote.changePercent, profile.locale)} Tag
        </span>
        {quote.delayed === true && (
          <p className="insights-inline-gap" role="note">
            Verzögerter Basiswertkurs: Die Optionsanalyse ist keine ausführbare
            Order und nutzt keine Echtzeitgarantie.
          </p>
        )}
        {quote.delayed === null && (
          <p className="insights-inline-gap" role="note">
            Verzögerung des Basiswertkurses unbekannt: Quelle liefert keine
            Angabe; Preise sind entsprechend vorsichtig zu bewerten.
          </p>
        )}
        {differentAsOf && quote.time !== null && chainAsOf !== null && (
          <p className="insights-inline-gap" role="note">
            Kursstand des Basiswerts ({fmtDate(quote.time, profile)}) und
            Kettenstand ({fmtDate(chainAsOf, profile)}) unterscheiden sich.
            Beide Stände werden getrennt ausgewiesen; der Basiswertkurs ist{" "}
            {quote.time < chainAsOf ? "älter" : "neuer"} als die Optionskette.
          </p>
        )}
      </div>
    </section>
  );
}

function ChainMatrix({
  calls,
  puts,
  profile,
  onAdd,
}: {
  calls: OptionContract[];
  puts: OptionContract[];
  profile: LocaleProfile;
  onAdd: (contract: OptionContract, action: Leg["action"]) => void;
}) {
  const [side, setSide] = useState<"call" | "put">(() =>
    calls.length ? "call" : "put",
  );
  const [expanded, setExpanded] = useState<string | null>(null);
  if (!calls.length && !puts.length) {
    return (
      <EmptyState title="Keine Kontrakte in dieser Reihe.">
        Die Optionskette enthält für diesen Verfall keine gültigen Kontrakte
        mit Strike.
      </EmptyState>
    );
  }
  const contracts = side === "call" ? calls : puts;
  const strikes = [...new Set(contracts.map((contract) => contract.strike))].sort(
    (a, b) => a - b,
  );
  const sideLabel = side === "call" ? "Call" : "Put";
  const actionCell = (contract: OptionContract | undefined) =>
    contract ? (
      <td className="insights-chain-action">
        <div className="insights-leg-buttons">
          <Button
            type="button"
            className="insights-small-btn insights-trade-btn"
            disabled={priceLeg(contract, "buy") === null}
            onClick={() => onAdd(contract, "buy")}
            title="Modellrechnung zum Briefkurs, ersatzweise Mark"
            aria-label={`Long hinzufügen: ${sideLabel} ${contract.strike}`}
          >
            Long hinzufügen
          </Button>
          <Button
            type="button"
            className="insights-small-btn insights-trade-btn"
            disabled={priceLeg(contract, "sell") === null}
            onClick={() => onAdd(contract, "sell")}
            title="Modellrechnung nur mit positivem Geldkurs"
            aria-label={`Short hinzufügen: ${sideLabel} ${contract.strike}`}
          >
            Short hinzufügen
          </Button>
        </div>
      </td>
    ) : (
      <td />
    );
  return (
    <div className="insights-chain-view">
      <div
        className="insights-segmented insights-chain-toggle"
        role="group"
        aria-label="Calls oder Puts anzeigen"
      >
        <Button
          type="button"
          aria-pressed={side === "call"}
          className={side === "call" ? "insights-seg-active" : ""}
          onClick={() => {
            setSide("call");
            setExpanded(null);
          }}
        >
          Calls ({calls.length})
        </Button>
        <Button
          type="button"
          aria-pressed={side === "put"}
          className={side === "put" ? "insights-seg-active" : ""}
          onClick={() => {
            setSide("put");
            setExpanded(null);
          }}
        >
          Puts ({puts.length})
        </Button>
      </div>
      {contracts.length === 0 ? (
        <EmptyState
          title={
            side === "call" ? "Keine Calls in dieser Reihe." : "Keine Puts in dieser Reihe."
          }
        >
          Für diesen Verfall enthält die Kette keine{" "}
          {side === "call" ? "Calls" : "Puts"} mit gültigem Strike.
        </EmptyState>
      ) : (
        <div className="insights-table-scroll insights-chain-scroll">
          <table className="insights-table insights-chain-table">
            <thead>
              <tr>
                <th scope="col" className="insights-chain-strike-head">
                  Strike
                </th>
                <th scope="col">Δ</th>
                <th scope="col">Vol</th>
                <th scope="col">OI</th>
                <th scope="col">Mark</th>
                <th scope="col">Geld / Brief</th>
                <th scope="col">IV</th>
                <th scope="col">Modellstrategie</th>
              </tr>
            </thead>
            <tbody>
              {strikes.map((strike) => {
                const contract = contracts.find(
                  (item) => item.strike === strike,
                );
                const key = `${side}-${strike}`;
                const open = expanded === key;
                const crossed =
                  contract !== undefined &&
                  optionSpreadState(contract.bid, contract.ask) === "crossed";
                return (
                  <Fragment key={key}>
                    <tr className={open ? "insights-chain-row-open" : undefined}>
                      <td className="insights-chain-strike">
                        <button
                          type="button"
                          onClick={() => setExpanded(open ? null : key)}
                          aria-expanded={open}
                          title="Details und Griechen anzeigen"
                        >
                          <strong>
                            {fmtNumber(strike, profile.locale, 2)}
                          </strong>
                          <small>{open ? "▴" : "▾"}</small>
                        </button>
                      </td>
                      <td>
                        {contract && contract.delta !== null ? (
                          fmtNumber(contract.delta, profile.locale, 3)
                        ) : (
                          <Dash />
                        )}
                      </td>
                      <td>
                        {contract && contract.volume !== null ? (
                          fmtNumber(contract.volume, profile.locale, 0)
                        ) : (
                          <Dash />
                        )}
                      </td>
                      <td>
                        {contract && contract.openInterest !== null ? (
                          fmtNumber(contract.openInterest, profile.locale, 0)
                        ) : (
                          <Dash />
                        )}
                      </td>
                      <td>
                        {contract && contract.mark !== null && !crossed ? (
                          fmtNumber(contract.mark, profile.locale, 2)
                        ) : (
                          <Dash
                            label={
                              crossed
                                ? "Mark wegen unplausibler Quote ausgeblendet"
                                : "Mark fehlt"
                            }
                          />
                        )}
                      </td>
                      <td>
                        {contract ? (
                          <SpreadCell contract={contract} locale={profile.locale} />
                        ) : (
                          <Dash label="Kontrakt fehlt" />
                        )}
                      </td>
                      <td>
                        {contract && contract.impliedVolatility !== null ? (
                          fmtPercent(
                            contract.impliedVolatility * 100,
                            profile.locale,
                            1,
                          )
                        ) : (
                          <Dash />
                        )}
                      </td>
                      {actionCell(contract)}
                    </tr>
                    {open && (
                      <tr className="insights-chain-detail-row">
                        <td colSpan={8}>
                          <div className="insights-chain-detail">
                            <strong>
                              {sideLabel} {fmtNumber(strike, profile.locale, 2)}
                            </strong>
                            {contract ? (
                              <span>
                                {contract.inTheMoney === true
                                  ? "ITM"
                                  : contract.inTheMoney === false
                                    ? "OTM"
                                    : "ITM unbekannt"}{" "}
                                · Letzter Kurs{" "}
                                {contract.last === null
                                  ? "—"
                                  : fmtNumber(contract.last, profile.locale, 2)}{" "}
                                · Gamma{" "}
                                {contract.gamma === null
                                  ? "—"
                                  : fmtNumber(contract.gamma, profile.locale, 4)}{" "}
                                · Theta{" "}
                                {contract.theta === null
                                  ? "—"
                                  : fmtNumber(contract.theta, profile.locale, 3)}{" "}
                                · Vega{" "}
                                {contract.vega === null
                                  ? "—"
                                  : fmtNumber(contract.vega, profile.locale, 3)}
                                {contract.contractSymbol
                                  ? ` · ${contract.contractSymbol}`
                                  : ""}
                              </span>
                            ) : (
                              <span>
                                Kein Kontrakt für diesen Strike geladen.
                              </span>
                            )}
                          </div>
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

export function InsightsOptions({ p, symbol, go }: FeatureProps) {
  const profile: LocaleProfile = {
    locale: p.locale,
    zone: p.zone,
    clock24: p.clock24,
    currency: p.currency,
    privacy: p.privacy,
  };
  const picker = useOptionsChain(symbol, p.watchlist[0] ?? "");
  const { active, input, data, draft, edit } = picker;
  const chain = data?.chain ?? null;
  const chainExpiration = chain?.expiration ?? null;
  const { legs, target: targetInput } = draft;
  const strategy = useRef<HTMLElement>(null);
  const [lastAction, setLastAction] = useState<{
    chain: typeof chain;
    text: string;
    undo?: Leg[];
    error?: boolean;
  } | null>(null);
  const feedback = lastAction?.chain === chain ? lastAction : null;
  const setTargetInput = (target: string) => edit({ legs, target });
  const underlyingPrice = data?.underlying?.price ?? null;
  const chainCurrency =
    chain?.calls[0]?.currency ??
    chain?.puts[0]?.currency ??
    data?.underlying?.currency ??
    null;

  const expirations = useMemo(() => {
    const map = new Map<string, number | null>();
    for (const item of picker.expirations)
      map.set(item.date, item.daysToExpiry);
    if (picker.sameSymbol && chainExpiration && !map.has(chainExpiration))
      map.set(chainExpiration, null);
    return [...map.entries()]
      .map(([date, daysToExpiry]) => ({ date, daysToExpiry }))
      .sort((a, b) => a.date.localeCompare(b.date));
  }, [picker.expirations, picker.sameSymbol, chainExpiration]);

  const calls = chain?.calls ?? [];
  const puts = chain?.puts ?? [];

  function setScenarioError(text: string) {
    setLastAction({ chain, text, error: true, undo: feedback?.undo });
  }

  function changeLegs(next: Leg[], text: string) {
    setLastAction({ chain, text, undo: legs });
    edit({ ...draft, legs: next });
  }

  function undo() {
    if (!feedback?.undo) return;
    edit({ ...draft, legs: feedback.undo });
    setLastAction({ chain, text: "Letzte Änderung zurückgenommen." });
  }

  function legLabel(leg: Leg) {
    return `${leg.quantity} × ${leg.action === "buy" ? "Long" : "Short"} ${
      leg.contract.type === "call" ? "Call" : "Put"
    } ${fmtNumber(leg.contract.strike, profile.locale, 2)}`;
  }

  function addLeg(contract: OptionContract, action: Leg["action"]) {
    const price = priceLeg(contract, action);
    if (!price) {
      setScenarioError(
        "Für diesen Kontrakt fehlt ein verwendbarer Preis (Kauf: Briefkurs oder Mark, Verkauf: positiver Geldkurs).",
      );
      return;
    }
    const added = newLeg(contract, action);
    const existing = legs.find((leg) => leg.id === added.id);
    if (existing?.quantity === 10000) {
      setScenarioError("Maximal 10.000 Kontrakte pro Leg.");
      return;
    }
    if (existing) added.quantity += existing.quantity;
    changeLegs(existing ? legs.map((leg) => leg.id === added.id ? added : leg)
      : [...legs, added], `Jetzt ${legLabel(added)}.`);
  }

  function addQuick(kind: "long-call" | "long-put" | "straddle") {
    const atm = closestStrike([...calls, ...puts], underlyingPrice);
    if (atm === null) {
      setScenarioError(
        "Ohne Basiswertkurs oder gültige Strikes ist kein ATM-Szenario möglich.",
      );
      return;
    }
    const call = calls.find(
      (contract) =>
        contract.strike === atm && priceLeg(contract, "buy") !== null,
    );
    const put = puts.find(
      (contract) =>
        contract.strike === atm && priceLeg(contract, "buy") !== null,
    );
    if (kind === "long-call" && !call) {
      setScenarioError(
        `Kein kaufbarer Call mit Strike ${fmtNumber(atm, profile.locale, 2)} und Preis vorhanden.`,
      );
      return;
    }
    if (kind === "long-put" && !put) {
      setScenarioError(
        `Kein kaufbarer Put mit Strike ${fmtNumber(atm, profile.locale, 2)} und Preis vorhanden.`,
      );
      return;
    }
    if (kind === "straddle" && (!call || !put)) {
      setScenarioError(
        `Für einen Straddle bei Strike ${fmtNumber(atm, profile.locale, 2)} fehlt Call oder Put mit Preis.`,
      );
      return;
    }
    const next: Leg[] = [];
    if (kind !== "long-put" && call) next.push(newLeg(call, "buy"));
    if (kind !== "long-call" && put) next.push(newLeg(put, "buy"));
    changeLegs(next, `ATM: ${next.map(legLabel).join(" + ")}.`);
  }

  function removeLeg(id: string) {
    changeLegs(legs.filter((leg) => leg.id !== id), "Leg entfernt.");
  }

  function updateQuantity(id: string, quantity: number) {
    changeLegs(
      legs.map((leg) =>
        leg.id === id
          ? {
              ...leg,
              quantity: Number.isFinite(quantity)
                ? Math.min(10000, Math.max(1, Math.trunc(quantity)))
                : 1,
            }
          : leg,
      ), "Menge geändert.",
    );
  }

  const pricedLegs = useMemo(() => priceLegs(legs, chain), [legs, chain]);
  const scenario = useMemo(
    () => (pricedLegs ? computeScenario(pricedLegs, underlyingPrice) : null),
    [pricedLegs, underlyingPrice],
  );

  const targetPrice = targetInput.trim() === "" ? null : Number(targetInput);
  const validTarget =
    targetPrice !== null && Number.isFinite(targetPrice) && targetPrice > 0
      ? targetPrice
      : null;
  const targetPayoff = useMemo(() => {
    if (!pricedLegs || validTarget === null) return null;
    return totalPayoff(pricedLegs, validTarget);
  }, [pricedLegs, validTarget]);

  const payoffOption = useMemo(() => {
    if (!scenario) return null;
    return {
      backgroundColor: "transparent",
      tooltip: { trigger: "axis" as const },
      grid: { left: 66, right: 20, top: 20, bottom: 34 },
      xAxis: {
        type: "value" as const,
        min: Number(scenario.lower.toFixed(2)),
        max: Number(scenario.upper.toFixed(2)),
        axisLabel: {
          color: CHART_COLORS.muted,
          fontSize: 10,
          formatter: (value: number) => fmtNumber(value, profile.locale, 1),
        },
        splitLine: { show: false },
        axisLine: { lineStyle: { color: CHART_COLORS.line } },
      },
      yAxis: {
        type: "value" as const,
        axisLabel: {
          color: CHART_COLORS.muted,
          fontSize: 10,
          formatter: (value: number) => fmtNumber(value, profile.locale, 0),
        },
        splitLine: { lineStyle: { color: CHART_COLORS.line } },
      },
      series: [
        {
          name: "Gewinn/Verlust bei Verfall",
          type: "line" as const,
          showSymbol: false,
          data: scenario.points.map((point) => [
            Number(point.price.toFixed(4)),
            Number(point.payoff.toFixed(4)),
          ]),
          lineStyle: { color: CHART_COLORS.accent, width: 2 },
          areaStyle: { color: "rgba(134, 172, 255, 0.08)" },
          markLine: {
            silent: true,
            symbol: "none",
            label: { show: false },
            lineStyle: { color: CHART_COLORS.muted, type: "dashed" as const },
            data: [{ yAxis: 0 }],
          },
        },
      ],
    };
  }, [scenario, profile.locale]);

  const ivOption = useMemo(() => {
    const callPoints = calls
      .filter(
        (c): c is OptionContract & { impliedVolatility: number } =>
          c.impliedVolatility !== null,
      )
      .map((c) => [c.strike, Number((c.impliedVolatility * 100).toFixed(2))]);
    const putPoints = puts
      .filter(
        (c): c is OptionContract & { impliedVolatility: number } =>
          c.impliedVolatility !== null,
      )
      .map((c) => [c.strike, Number((c.impliedVolatility * 100).toFixed(2))]);
    if (!callPoints.length && !putPoints.length) return null;
    return {
      backgroundColor: "transparent",
      color: [CHART_COLORS.accent, CHART_COLORS.warn],
      tooltip: { trigger: "item" as const },
      legend: {
        top: 0,
        textStyle: { color: CHART_COLORS.muted },
        data: ["Calls", "Puts"],
      },
      grid: { left: 54, right: 18, top: 32, bottom: 32 },
      xAxis: {
        type: "value" as const,
        scale: true,
        axisLabel: {
          color: CHART_COLORS.muted,
          fontSize: 10,
          formatter: (value: number) => fmtNumber(value, profile.locale, 1),
        },
        splitLine: { show: false },
        axisLine: { lineStyle: { color: CHART_COLORS.line } },
      },
      yAxis: {
        type: "value" as const,
        axisLabel: {
          color: CHART_COLORS.muted,
          fontSize: 10,
          formatter: "{value} %",
        },
        splitLine: { lineStyle: { color: CHART_COLORS.line } },
      },
      series: [
        {
          name: "Calls",
          type: "scatter" as const,
          symbolSize: 8,
          data: callPoints,
        },
        {
          name: "Puts",
          type: "scatter" as const,
          symbolSize: 8,
          data: putPoints,
        },
      ],
    };
  }, [calls, puts, profile.locale]);

  // Chain analytics from real quotes and open interest.
  const analytics = useMemo(() => {
    const all = [...calls, ...puts];
    const atmStrike = closestStrike(all, underlyingPrice);
    const atmCall =
      atmStrike !== null
        ? calls.find((c) => c.strike === atmStrike)
        : undefined;
    const atmPut =
      atmStrike !== null ? puts.find((c) => c.strike === atmStrike) : undefined;
    const atmCallMarkOk = contractMarkUsable(atmCall);
    const atmPutMarkOk = contractMarkUsable(atmPut);
    const atmMarksOk = atmCallMarkOk && atmPutMarkOk;
    const atmCallIv = atmCall?.impliedVolatility ?? null;
    const atmPutIv = atmPut?.impliedVolatility ?? null;
    const atmIvAvailable =
      atmMarksOk && atmCallIv !== null && atmPutIv !== null;
    const callOi = calls.reduce<number | null>(
      (sum, c) => (c.openInterest === null ? sum : (sum ?? 0) + c.openInterest),
      null,
    );
    const putOi = puts.reduce<number | null>(
      (sum, c) => (c.openInterest === null ? sum : (sum ?? 0) + c.openInterest),
      null,
    );
    const putCallRatio =
      callOi !== null && callOi > 0 && putOi !== null ? putOi / callOi : null;

    let straddle: { strike: number; mark: number; pct: number } | null = null;
    if (underlyingPrice !== null && underlyingPrice > 0) {
      const strikes = [
        ...new Set(
          calls
            .map((c) => c.strike)
            .filter((strike) => puts.some((p) => p.strike === strike)),
        ),
      ];
      const candidates = strikes
        .map((strike) => {
          const call = calls.find((c) => c.strike === strike);
          const put = puts.find((c) => c.strike === strike);
          if (
            !call ||
            !put ||
            !contractMarkUsable(call) ||
            !contractMarkUsable(put)
          )
            return null;
          const mark = call.mark + put.mark;
          return {
            strike,
            mark,
            pct: (mark / (underlyingPrice as number)) * 100,
          };
        })
        .filter(
          (item): item is { strike: number; mark: number; pct: number } =>
            item !== null,
        )
        .sort(
          (a, b) =>
            Math.abs(a.strike - (underlyingPrice as number)) -
            Math.abs(b.strike - (underlyingPrice as number)),
        );
      straddle = candidates[0] ?? null;
    }

    let maxPain: { strike: number; holderLoss: number } | null = null;
    const strikes = [...new Set(all.map((c) => c.strike))].sort(
      (a, b) => a - b,
    );
    const anyOi = all.some(
      (c) => c.openInterest !== null && c.openInterest > 0,
    );
    if (anyOi) {
      const losses = strikes.map((strike) => {
        let loss = 0;
        for (const call of calls) {
          if (call.openInterest)
            loss +=
              call.openInterest *
              Math.max(0, strike - call.strike) *
              call.multiplier;
        }
        for (const put of puts) {
          if (put.openInterest)
            loss +=
              put.openInterest *
              Math.max(0, put.strike - strike) *
              put.multiplier;
        }
        return { strike, holderLoss: loss };
      });
      losses.sort((a, b) => a.holderLoss - b.holderLoss || a.strike - b.strike);
      maxPain = losses[0] ?? null;
    }
    let straddleUnavailableReason = "Kein gemeinsamer Strike mit Markpreisen";
    if (underlyingPrice === null || underlyingPrice <= 0) {
      straddleUnavailableReason = "Ohne Basiswertkurs nicht berechenbar";
    } else if (atmStrike === null) {
      straddleUnavailableReason = "Kein ATM-Strike vorhanden";
    } else if (!atmCall || !atmPut) {
      straddleUnavailableReason = "Kein Call oder Put für den ATM-Strike";
    } else if (!atmMarksOk) {
      straddleUnavailableReason = "Call- und Put-Mark fehlen";
    }
    return {
      atmStrike,
      atmCallIv,
      atmPutIv,
      atmMarksOk,
      atmIvAvailable,
      straddleUnavailableReason,
      putCallRatio,
      callOi,
      putOi,
      straddle,
      maxPain,
    };
  }, [calls, puts, underlyingPrice]);

  function applyPercentTarget(percent: number) {
    if (underlyingPrice === null || underlyingPrice <= 0) {
      setScenarioError(
        "Ohne Basiswertkurs sind Prozent-Szenarien nicht möglich.",
      );
      return;
    }
    const next = underlyingPrice * (1 + percent / 100);
    setTargetInput(next.toFixed(2));
    if (feedback?.error) setLastAction(null);
  }

  const selectedExpirationDays =
    data?.expirations.find((item) => item.date === chainExpiration)
      ?.daysToExpiry ?? null;
  const chainIssue = data && !data.chain ? data.gaps[0] : undefined;
  const displayGaps = useMemo(() => {
    if (!data) return [];
    return data.gaps
      .filter((gap) => gap !== chainIssue)
      .map((gap) => ({
        ...gap,
        message: gap.message.replace(/\b\d{4}-\d{2}-\d{2}\b/g, (date) =>
          fmtDateOnly(date, profile.locale),
        ),
      }));
  }, [data, chainIssue, profile.locale]);

  return (
    <div className="insights-root insights-page insights-options">
      <InsightsTabs page="D27" go={go} />
      <header className="insights-page-head insights-compact-head">
        <div className="insights-headline">
          <h1>Optionsanalyse</h1>
          <span className="insights-head-meta">
            Kette, Strategie und Szenario bei Verfall
          </span>
        </div>
        <div className="insights-page-actions">
          <Button type="button" onClick={() => go("D01")}>
            Chart öffnen
          </Button>
        </div>
      </header>

      <section
        className="insights-card insights-fundamentals-picker"
        aria-label="Symbol und Verfall wählen"
      >
        <form className="insights-symbol-form" onSubmit={(event) => {
          event.preventDefault();
          picker.submit();
        }}>
          {p.watchlist.length > 0 && (
            <label className="insights-inline-field">
              <span>Watchlist</span>
              <select
                value={p.watchlist.includes(input) ? input : ""}
                onChange={(event) => {
                  const next = event.target.value;
                  if (!next) return;
                  picker.chooseSymbol(next);
                }}
                aria-label="Symbol aus Watchlist wählen"
              >
                <option value="">— Symbol wählen —</option>
                {p.watchlist.map((entry) => (
                  <option key={entry} value={entry}>
                    {entry}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label className="insights-inline-field">
            <span>Symbol</span>
            <input
              type="text"
              value={input}
              onChange={(event) => picker.chooseSymbol(event.target.value.toUpperCase())}
              placeholder="z. B. AAPL"
              maxLength={31}
              aria-label="Symbol für Optionsanalyse"
            />
          </label>
          <label className="insights-inline-field">
            <span>Verfall</span>
            <select
              value={picker.expiration ?? ""}
              disabled={expirations.length === 0}
              onChange={(event) => picker.chooseExpiration(event.target.value)}
              aria-label="Verfallsdatum wählen"
            >
              {expirations.length === 0 && (
                <option value="">— zuerst Symbol laden —</option>
              )}
              {expirations.map((item) => (
                <option key={item.date} value={item.date}>
                  {fmtDateOnly(item.date, profile.locale)}
                  {item.daysToExpiry !== null
                    ? ` · ${item.daysToExpiry} ${item.daysToExpiry === 1 ? "Tag" : "Tage"}`
                    : ""}
                </option>
              ))}
            </select>
          </label>
          <Button type="submit" className="primary" disabled={picker.loading}>
            <Search aria-hidden="true" /> Laden
          </Button>
          {(picker.loading || picker.changed || picker.error) && (
            <Button type="button" onClick={picker.cancel}>Abbrechen</Button>
          )}
        </form>
        <p className="insights-fineprint">
          „Laden“ übernimmt die Auswahl. Strategie und Zielkurs bleiben je Symbol
          und Verfall in diesem Tab erhalten. Kurse werden beim Laden aktualisiert.
          {chain && <strong> Angezeigt: {active} · {fmtDateOnly(chain.expiration, profile.locale)}</strong>}
        </p>
        {picker.storageFailed && (
          <p role="alert">Tabspeicher nicht verfügbar. Änderungen bleiben nur bis zum Verlassen der Seite erhalten.</p>
        )}
        {picker.loading && <Loading label={`Optionsdaten für ${input} werden geladen …`} />}
        {picker.error && (
          <ErrorNote message={picker.error} onRetry={picker.submit} stale={Boolean(data)} />
        )}
        {!active && !picker.loading && !picker.error && (
          <p className="insights-fineprint">
            Wähle ein Symbol aus der Watchlist oder gib eines ein.
          </p>
        )}
      </section>

      {active && (
        <>
          {data && (
            <>
              <div className="insights-options-top">
                <UnderlyingCard
                  quote={data.underlying}
                  profile={profile}
                  chainAsOf={chain?.asOf ?? null}
                />
                <section
                  className="insights-card insights-options-meta"
                  aria-label="Optionskette Metadaten"
                >
                  <PanelHeader
                    title={`Kette ${active}`}
                    subtitle={
                      chain
                        ? `Verfall ${fmtDateOnly(chain.expiration, profile.locale)}${selectedExpirationDays !== null ? ` (${selectedExpirationDays} ${selectedExpirationDays === 1 ? "Tag" : "Tage"})` : ""} · Quelle ${chain.source} · Kettenstand ${chain.asOf ? `${fmtDate(chain.asOf, profile)} (${fmtAge(chain.asOf)})` : "unbekannt"}`
                        : "Keine Kette geladen"
                    }
                    actions={
                      chain ? (
                        <DelayedBadge
                          delayed={chain.delayed}
                          feed={chain.feed}
                        />
                      ) : undefined
                    }
                  />
                  <div className="insights-card-body">
                    {!chain ? (
                      <div
                        className="insights-inline-gap insights-chain-empty-note"
                        role="note"
                      >
                        <p>
                          <strong>Keine Optionskette verfügbar.</strong>{" "}
                          {chainIssue?.code === "unconfigured"
                            ? "Die Optionsdatenquelle ist nicht eingerichtet. Richte sie in den Datenquellen (D20) ein."
                            : detailMessage(
                                chainIssue?.message ??
                                  "Für den gewählten Verfall wurde keine Kette geliefert.",
                              )}{" "}
                          Verfügbare Verfälle:{" "}
                          {data.expirations.length
                            ? data.expirations
                                .map((e) =>
                                  fmtDateOnly(e.date, profile.locale),
                                )
                                .join(", ")
                            : "keine"}
                          .
                        </p>
                        {chainIssue?.code === "unconfigured" && (
                          <Button
                            type="button"
                            className="insights-small-btn"
                            onClick={() => go("D20")}
                          >
                            Datenquellen öffnen
                          </Button>
                        )}
                      </div>
                    ) : (
                      <div className="insights-option-stats">
                        <div className="insights-option-stat">
                          <span>Put/Call OI</span>
                          <strong>
                            {analytics.putCallRatio === null ? (
                              <Dash label="Open Interest fehlt" />
                            ) : (
                              fmtNumber(
                                analytics.putCallRatio,
                                profile.locale,
                                2,
                              )
                            )}
                          </strong>
                          <small>
                            {analytics.callOi === null ||
                            analytics.putOi === null
                              ? "Open Interest unvollständig"
                              : `Puts ${fmtNumber(analytics.putOi, profile.locale, 0)} / Calls ${fmtNumber(analytics.callOi, profile.locale, 0)}`}
                          </small>
                        </div>
                        <div className="insights-option-stat">
                          <span>Max Pain (OI-Modell)</span>
                          <strong>
                            {analytics.maxPain === null ? (
                              <Dash label="Kein Open Interest" />
                            ) : (
                              fmtNumber(
                                analytics.maxPain.strike,
                                profile.locale,
                                2,
                              )
                            )}
                          </strong>
                          <small>
                            {analytics.maxPain
                              ? `Verlust Halter ${fmtNumber(analytics.maxPain.holderLoss, profile.locale, 0)} ${chainCurrency ?? ""}`
                              : "Ohne Open Interest nicht berechenbar"}
                          </small>
                        </div>
                        <div className="insights-option-stat">
                          <span>ATM-Straddle (Mark)</span>
                          <strong>
                            {analytics.straddle ? (
                              fmtNumber(
                                analytics.straddle.mark,
                                profile.locale,
                                2,
                              )
                            ) : (
                              <span className="insights-na">
                                nicht verfügbar
                              </span>
                            )}
                          </strong>
                          <small>
                            {analytics.straddle
                              ? `Strike ${fmtNumber(analytics.straddle.strike, profile.locale, 2)} · ±${fmtNumber(analytics.straddle.pct, profile.locale, 2)} %`
                              : analytics.straddleUnavailableReason}
                          </small>
                        </div>
                        <div className="insights-option-stat">
                          <span>ATM IV (Call / Put)</span>
                          <strong>
                            {analytics.atmIvAvailable &&
                            analytics.atmCallIv !== null &&
                            analytics.atmPutIv !== null ? (
                              <>
                                {fmtPercent(
                                  analytics.atmCallIv * 100,
                                  profile.locale,
                                  1,
                                )}
                                {" / "}
                                {fmtPercent(
                                  analytics.atmPutIv * 100,
                                  profile.locale,
                                  1,
                                )}
                              </>
                            ) : (
                              <span className="insights-na">
                                nicht verfügbar
                              </span>
                            )}
                          </strong>
                          <small>
                            {analytics.atmStrike === null
                              ? "Ohne Basiswertkurs kein ATM-Strike"
                              : !analytics.atmMarksOk
                                ? `Strike ${fmtNumber(analytics.atmStrike, profile.locale, 2)} · Call- und Put-Mark fehlen`
                                : analytics.atmIvAvailable
                                  ? `Nächster Strike ${fmtNumber(analytics.atmStrike, profile.locale, 2)} · annualisiert`
                                  : `Strike ${fmtNumber(analytics.atmStrike, profile.locale, 2)} · IV nicht gemeldet`}
                          </small>
                        </div>
                      </div>
                    )}
                  </div>
                </section>
              </div>

              {chain && (
                <div className="insights-options-layout">
                  <div className="insights-options-left">
                    <section
                      className="insights-card insights-chain-card"
                      aria-label="Optionskette"
                    >
                      <PanelHeader
                        title={`Optionskette ${active}`}
                        subtitle={`${calls.length} Calls · ${puts.length} Puts · Verfall ${fmtDateOnly(chain.expiration, profile.locale)} · Strike anklicken für Griechen`}
                      />
                      <div className="insights-card-body">
                        <div className="insights-model-status">
                          <span role="status" aria-atomic="true">
                            Lokale Modellrechnung · {legs.length} {legs.length === 1 ? "Leg" : "Legs"} ·{" "}
                            {feedback?.text ?? "Keine Orderausführung."}
                          </span>
                          <Button type="button" className="insights-small-btn" onClick={() => {
                            strategy.current?.focus({ preventScroll: true });
                            strategy.current?.scrollIntoView({ block: "start" });
                          }}>Zur Strategie</Button>
                          <Button type="button" className="insights-small-btn" disabled={!feedback?.undo}
                            onClick={undo}>Rückgängig</Button>
                        </div>
                        <ChainMatrix
                          key={`${active}:${chain.expiration}`}
                          calls={calls}
                          puts={puts}
                          profile={profile}
                          onAdd={addLeg}
                        />
                        <p className="insights-fineprint">
                          IV annualisiert in %; „—“ bedeutet fehlender Wert.
                          Long zum Briefkurs (ersatzweise Mark), Short nur zu
                          positivem Geldkurs (kein Mark-Ersatz). Unplausible
                          oder unvollständige Geld-/Briefkurse werden nicht
                          angezeigt.
                        </p>
                      </div>
                    </section>

                    <section
                      className="insights-card insights-iv-card"
                      aria-label="Volatilitätsstruktur"
                    >
                      <PanelHeader
                        title="IV nach Strike"
                        subtitle="Implied Volatility der Kette je Strike; keine Glättung."
                      />
                      <div className="insights-card-body">
                        {ivOption ? (
                          <EChart
                            option={ivOption}
                            height={176}
                            ariaLabel={`Implied Volatility nach Strike für Calls und Puts am ${fmtDateOnly(chain.expiration, profile.locale)}`}
                          />
                        ) : (
                          <EmptyState title="Keine IV-Daten in der Kette.">
                            Die Quelle liefert für diesen Verfall keine Implied
                            Volatility; es wird keine Kurve geschätzt.
                          </EmptyState>
                        )}
                      </div>
                    </section>
                  </div>

                  <aside className="insights-options-right">
                    <section
                      className="insights-card insights-scenario-card"
                      aria-label="Strategie und Payoff"
                      tabIndex={-1}
                      ref={strategy}
                    >
                      <PanelHeader
                        title="Strategie & P&L"
                        subtitle={`${active} · ${fmtDateOnly(chain.expiration, profile.locale)} · Modellrechnung`}
                      />
                      <div className="insights-card-body">
                        <p className="insights-fineprint">ATM-Vorlagen ersetzen die Legs dieser Strategie.</p>
                        <div className="insights-btn-row">
                          <Button
                            type="button"
                            className="insights-small-btn"
                            onClick={() => addQuick("long-call")}
                          >
                            Long Call ATM
                          </Button>
                          <Button
                            type="button"
                            className="insights-small-btn"
                            onClick={() => addQuick("long-put")}
                          >
                            Long Put ATM
                          </Button>
                          <Button
                            type="button"
                            className="insights-small-btn"
                            onClick={() => addQuick("straddle")}
                          >
                            Straddle ATM
                          </Button>
                          <Button
                            type="button"
                            className="insights-small-btn"
                            disabled={!legs.length}
                            onClick={() => changeLegs([], "Strategie geleert.")}
                          >
                            <Trash2 aria-hidden="true" /> Leeren
                          </Button>
                        </div>
                        {feedback && (
                          <div className="insights-btn-row">
                            <span className={feedback.error ? "insights-inline-gap" : "insights-fineprint"}>
                              {feedback.text}
                            </span>
                            {feedback.undo && <Button type="button" className="insights-small-btn"
                              onClick={undo}>Rückgängig</Button>}
                          </div>
                        )}
                        {legs.length === 0 ? (
                          <>
                            <EmptyState
                              icon={<Calculator aria-hidden="true" />}
                              title="Noch keine Strategie gewählt."
                            >
                              In der Kette ein Leg hinzufügen oder eine ATM-Vorlage wählen.
                            </EmptyState>
                            <ol className="insights-strategy-guide">
                              <li>
                                Richtung für die Modellrechnung wählen: Long oder Short.
                              </li>
                              <li>
                                Menge und optional einen Zielkurs bei Verfall
                                festlegen.
                              </li>
                              <li>
                                Payoff, Break-even und maximalen Gewinn oder
                                Verlust ablesen.
                              </li>
                            </ol>
                          </>
                        ) : (
                          <>
                            <table className="insights-table insights-legs-table">
                              <thead>
                                <tr>
                                  <th scope="col">Leg</th>
                                  <th scope="col">Menge</th>
                                  <th scope="col">Einstieg</th>
                                  <th scope="col">Prämie</th>
                                  <th scope="col">
                                    <span className="insights-sr">
                                      Entfernen
                                    </span>
                                  </th>
                                </tr>
                              </thead>
                              <tbody>
                                {(pricedLegs ?? []).map((leg) => {
                                  const sign = leg.action === "buy" ? -1 : 1;
                                  const cashflow =
                                    sign *
                                    leg.quantity *
                                    leg.contract.multiplier *
                                    leg.price;
                                  return (
                                    <tr key={leg.id}>
                                      <td>
                                        <strong>
                                          {leg.contract.type === "call"
                                            ? "Call"
                                            : "Put"}{" "}
                                          {fmtNumber(
                                            leg.contract.strike,
                                            profile.locale,
                                            2,
                                          )}
                                        </strong>{" "}
                                        <Badge
                                          tone={
                                            leg.action === "buy"
                                              ? "info"
                                              : "warn"
                                          }
                                        >
                                          {leg.action === "buy"
                                            ? "Long"
                                            : "Short"}
                                        </Badge>
                                        <small className="insights-cell-sub">
                                          {fmtDateOnly(
                                            leg.contract.expiration,
                                            profile.locale,
                                          )}{" "}
                                          · ×{leg.contract.multiplier}
                                        </small>
                                      </td>
                                      <td>
                                        <input
                                          type="number"
                                          min={1}
                                          max={10000}
                                          step={1}
                                          value={leg.quantity}
                                          onChange={(event) =>
                                            updateQuantity(
                                              leg.id,
                                              Number(event.target.value),
                                            )
                                          }
                                          aria-label={`Menge ${leg.contract.type} ${leg.contract.strike}`}
                                          className="insights-qty-input"
                                        />
                                      </td>
                                      <td>
                                        {fmtNumber(
                                          leg.price,
                                          profile.locale,
                                          2,
                                        )}
                                        <small className="insights-cell-sub">
                                          {leg.priceSource === "Ask"
                                            ? "Briefkurs"
                                            : leg.priceSource === "Bid"
                                              ? "Geldkurs"
                                              : "Mark"}
                                        </small>
                                      </td>
                                      <td>
                                        {fmtOptionAmount(
                                          cashflow,
                                          chainCurrency,
                                          profile.locale,
                                          true,
                                        )}
                                      </td>
                                      <td>
                                        <Tool
                                          label={`Leg ${leg.contract.type} ${leg.contract.strike} entfernen`}
                                          onClick={() => removeLeg(leg.id)}
                                        >
                                          <Trash2 aria-hidden="true" />
                                        </Tool>
                                      </td>
                                    </tr>
                                  );
                                })}
                              </tbody>
                            </table>
                            {!pricedLegs && (
                              <>
                                <p className="insights-inline-gap" role="alert">
                                  Mindestens ein Kontrakt oder Kurs fehlt. Entwurf erhalten,
                                  Berechnung ausgesetzt. Erneut laden oder Leg entfernen.
                                  {targetInput && ` Zielkurs: ${targetInput}.`}
                                </p>
                                {legs.map((leg) => (
                                  <Button key={leg.id} onClick={() => removeLeg(leg.id)}>
                                    {legLabel(leg)} entfernen
                                  </Button>
                                ))}
                              </>
                            )}
                            {scenario && pricedLegs && (
                              <>
                                <div className="insights-scenario-summary">
                                  <div>
                                    <span>Netto-Prämie</span>
                                    <strong>
                                      {fmtOptionAmount(
                                        scenario.netPremium,
                                        chainCurrency,
                                        profile.locale,
                                        true,
                                      )}
                                    </strong>
                                    <small>
                                      {scenario.netPremium >= 0
                                        ? "Credit erhalten"
                                        : "Debit gezahlt"}
                                    </small>
                                  </div>
                                  <div>
                                    <span>Break-even</span>
                                    <strong>
                                      {scenario.breakEvens.length ? (
                                        scenario.breakEvens
                                          .map((value) =>
                                            fmtNumber(value, profile.locale, 2),
                                          )
                                          .join(" / ")
                                      ) : (
                                        <Dash label="Kein Break-even im Bereich" />
                                      )}
                                    </strong>
                                    <small>Im dargestellten Bereich</small>
                                  </div>
                                  <div>
                                    <span>Max. Gewinn</span>
                                    <strong>
                                      {fmtOptionAmount(
                                        scenario.maxProfit,
                                        chainCurrency,
                                        profile.locale,
                                        false,
                                      )}
                                    </strong>
                                    <small>
                                      {scenario.maxProfit === null
                                        ? "Unbegrenzt nach oben"
                                        : "Modell bei Verfall"}
                                    </small>
                                  </div>
                                  <div>
                                    <span>Max. Verlust</span>
                                    <strong>
                                      {fmtOptionAmount(
                                        scenario.maxLoss,
                                        chainCurrency,
                                        profile.locale,
                                        false,
                                      )}
                                    </strong>
                                    <small>
                                      {scenario.maxLoss === null
                                        ? "Unbegrenzt durch Short Calls"
                                        : "Modell bei Verfall"}
                                    </small>
                                  </div>
                                </div>

                                <div className="insights-target-box">
                                  <label className="insights-field">
                                    <span>
                                      Zielkurs bei Verfall (
                                      {chainCurrency ?? "Währung unbekannt"})
                                    </span>
                                    <input
                                      type="number"
                                      step="any"
                                      min="0"
                                      value={targetInput}
                                      placeholder={
                                        underlyingPrice !== null
                                          ? underlyingPrice.toFixed(2)
                                          : "z. B. 250"
                                      }
                                      onChange={(event) =>
                                        setTargetInput(event.target.value)
                                      }
                                      aria-label="Zielkurs für Szenario"
                                    />
                                  </label>
                                  <div className="insights-btn-row">
                                    {[-20, -10, -5, 0, 5, 10, 20].map((pct) => (
                                      <Button
                                        key={pct}
                                        type="button"
                                        className="insights-small-btn"
                                        disabled={underlyingPrice === null}
                                        onClick={() => applyPercentTarget(pct)}
                                      >
                                        {pct > 0 ? `+${pct}` : pct} %
                                      </Button>
                                    ))}
                                  </div>
                                  <p
                                    className={`insights-target-result ${targetPayoff !== null ? toneClass(targetPayoff) : ""}`}
                                  >
                                    {targetInput.trim() === "" ? (
                                      <span className="insights-muted">
                                        Zielkurs eingeben oder Prozent-Szenario
                                        wählen.
                                      </span>
                                    ) : validTarget === null ? (
                                      <span
                                        className="insights-inline-gap"
                                        role="alert"
                                      >
                                        Zielkurs muss eine positive Zahl sein.
                                      </span>
                                    ) : targetPayoff !== null ? (
                                      <>
                                        Ergebnis bei{" "}
                                        {fmtNumber(
                                          validTarget,
                                          profile.locale,
                                          2,
                                        )}
                                        :{" "}
                                        <strong>
                                          {fmtOptionAmount(
                                            targetPayoff,
                                            chainCurrency,
                                            profile.locale,
                                            true,
                                          )}
                                        </strong>
                                        <small>
                                          {pctOf(
                                            targetPayoff,
                                            scenario.netPremium,
                                          ) === null
                                            ? " (Prozent nicht definiert, Basis 0)"
                                            : ` (${(pctOf(targetPayoff, scenario.netPremium) as number).toFixed(1)} % der absoluten Netto-Prämie)`}
                                        </small>
                                      </>
                                    ) : (
                                      <span className="insights-muted">
                                        Ergebnis nicht berechenbar.
                                      </span>
                                    )}
                                  </p>
                                </div>

                                <div className="insights-scenario-chart">
                                  {payoffOption ? (
                                    <EChart
                                      option={payoffOption}
                                      height={214}
                                      ariaLabel={`Payoff-Diagramm bei Verfall von ${fmtNumber(scenario.lower, profile.locale, 2)} bis ${fmtNumber(scenario.upper, profile.locale, 2)}; Break-even ${scenario.breakEvens.map((v) => fmtNumber(v, profile.locale, 2)).join(", ") || "keiner"}`}
                                    />
                                  ) : (
                                    <EmptyState title="Payoff nicht darstellbar">
                                      Mindestens ein Leg hat keinen
                                      verwendeten Preis oder keine gültigen
                                      Strikes.
                                    </EmptyState>
                                  )}
                                  <div className="insights-target-table">
                                    <table className="insights-table insights-table-compact">
                                      <thead>
                                        <tr>
                                          <th scope="col">Szenario</th>
                                          <th scope="col">Kurs</th>
                                          <th scope="col">Ergebnis</th>
                                        </tr>
                                      </thead>
                                      <tbody>
                                        {[-20, -10, -5, 0, 5, 10, 20].map(
                                          (pct) => {
                                            const reference =
                                              underlyingPrice ??
                                              scenario.strikes[
                                                Math.floor(
                                                  scenario.strikes.length / 2,
                                                )
                                              ] ??
                                              null;
                                            if (reference === null) return null;
                                            const price =
                                              reference * (1 + pct / 100);
                                            const payoff = pricedLegs
                                              ? totalPayoff(pricedLegs, price)
                                              : null;
                                            return (
                                              <tr key={pct}>
                                                <td>
                                                  {pct > 0 ? `+${pct}` : pct} %
                                                </td>
                                                <td>
                                                  {fmtNumber(
                                                    price,
                                                    profile.locale,
                                                    2,
                                                  )}
                                                </td>
                                                <td className={toneClass(payoff)}>
                                                  {payoff === null ? (
                                                    <Dash />
                                                  ) : (
                                                    fmtOptionAmount(
                                                      payoff,
                                                      chainCurrency,
                                                      profile.locale,
                                                      true,
                                                    )
                                                  )}
                                                </td>
                                              </tr>
                                            );
                                          },
                                        )}
                                      </tbody>
                                    </table>
                                    {underlyingPrice === null && (
                                      <p className="insights-fineprint">
                                        Ohne Basiswertkurs beziehen sich
                                        Prozent-Szenarien auf den mittleren
                                        Strike der Legs.
                                      </p>
                                    )}
                                  </div>
                                </div>
                              </>
                            )}
                            <p className="insights-fineprint">
                              Innerer Wert bei Verfall minus Einstiegsprämie ×
                              Multiplikator × Menge; ohne Gebühren, Steuern,
                              Zins-, Volatilitäts- und Frühausübungseffekte.
                              Short-Legs können über die Prämie hinaus
                              verlieren. Keine Anlageberatung, keine Order.
                            </p>
                          </>
                        )}
                      </div>
                    </section>
                  </aside>
                </div>
              )}

              <GapList
                gaps={displayGaps}
                title="Datenlücken & Hinweise (Optionen)"
              />
              <div className="insights-page-footer">
                <AsOf
                  ms={chain?.asOf ?? data.generatedAt}
                  profile={profile}
                  label="Datenstand der Optionskette"
                />
                <span>
                  Quelle: {data.source ?? "Datenquelle"} · Abgerufen{" "}
                  {fmtDate(data.generatedAt, profile)}
                </span>
              </div>
            </>
          )}
        </>
      )}
    </div>
  );
}

function pctOf(payoff: number, netPremium: number): number | null {
  const base = Math.abs(netPremium);
  if (base <= 0) return null;
  return (payoff / base) * 100;
}
