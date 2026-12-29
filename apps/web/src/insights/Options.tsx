import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { ArrowUpRight, Calculator, Search, Trash2 } from "lucide-react";
import { Button, Tool } from "@tapebell/ui";
import { api, type FeatureProps } from "../feature";
import { EChart, CHART_COLORS } from "./charts";
import {
  fmtAge,
  fmtDate,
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
  Loading,
  PanelHeader,
  useResource,
} from "./shared";
import type { OptionContract, OptionsResponse, Quote } from "./types";

const SYMBOL_RE =
  /^(?:[A-Z0-9][A-Z0-9.:^/-]{0,30}|\^[A-Z0-9][A-Z0-9.:^/-]{0,29})$/;

type Leg = {
  id: string;
  contract: OptionContract;
  action: "buy" | "sell";
  quantity: number;
};

type PricedLeg = Leg & { price: number; priceSource: "Ask" | "Bid" | "Mark" };

function priceLeg(
  contract: OptionContract,
  action: Leg["action"],
): { price: number; source: "Ask" | "Bid" | "Mark" } | null {
  if (action === "buy") {
    if (contract.ask !== null && contract.ask > 0)
      return { price: contract.ask, source: "Ask" };
    if (contract.mark !== null && contract.mark > 0)
      return { price: contract.mark, source: "Mark" };
    return null;
  }
  if (contract.bid !== null && contract.bid > 0)
    return { price: contract.bid, source: "Bid" };
  if (contract.mark !== null && contract.mark > 0)
    return { price: contract.mark, source: "Mark" };
  return null;
}

function priceLegs(legs: Leg[]): PricedLeg[] | null {
  const priced: PricedLeg[] = [];
  for (const leg of legs) {
    const price = priceLeg(leg.contract, leg.action);
    if (!price) return null;
    priced.push({ ...leg, price: price.price, priceSource: price.source });
  }
  return priced;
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
}: {
  quote: Quote | null;
  profile: LocaleProfile;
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
  return (
    <section
      className="insights-card insights-underlying-card"
      aria-label="Basiswert"
    >
      <PanelHeader
        title={`Basiswert ${quote.symbol}`}
        subtitle={`${quote.source}${quote.feed ? ` · Feed ${quote.feed}` : ""} · Stand ${quote.time ? `${fmtDate(quote.time, profile)} (${fmtAge(quote.time)})` : "unbekannt"}`}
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
          {quote.bid !== null || quote.ask !== null ? (
            <>
              Geld{" "}
              {quote.bid !== null
                ? fmtNumber(quote.bid, profile.locale, 2)
                : "—"}{" "}
              / Brief{" "}
              {quote.ask !== null
                ? fmtNumber(quote.ask, profile.locale, 2)
                : "—"}
            </>
          ) : (
            "Kein Geld-/Briefkurs gemeldet"
          )}
        </span>
        <span className={toneClass(quote.changePercent)}>
          {fmtSignedPercent(quote.changePercent, profile.locale)} Tag
        </span>
        {quote.delayed === true && (
          <p className="insights-inline-gap" role="note">
            Verzögerte Quotes: Die Optionsanalyse ist keine ausführbare Order
            und nutzt keine Echtzeitgarantie.
          </p>
        )}
        {quote.delayed === null && (
          <p className="insights-inline-gap" role="note">
            Verzögerung unbekannt: Quelle liefert keine Angabe; Preise sind
            entsprechend vorsichtig zu bewerten.
          </p>
        )}
      </div>
    </section>
  );
}

function ChainTable({
  contracts,
  profile,
  onAdd,
}: {
  contracts: OptionContract[];
  profile: LocaleProfile;
  onAdd: (contract: OptionContract, action: Leg["action"]) => void;
}) {
  if (!contracts.length) {
    return (
      <EmptyState title="Keine Kontrakte in dieser Reihe.">
        Die Optionskette enthält für diesen Verfall keine gültigen Kontrakte mit
        Strike.
      </EmptyState>
    );
  }
  return (
    <div className="insights-table-scroll insights-chain-scroll">
      <table className="insights-table insights-chain-table">
        <thead>
          <tr>
            <th scope="col">Strike</th>
            <th scope="col">ITM</th>
            <th scope="col">Bid</th>
            <th scope="col">Ask</th>
            <th scope="col">Mark</th>
            <th scope="col">Last</th>
            <th scope="col">IV</th>
            <th scope="col">Delta</th>
            <th scope="col">Gamma</th>
            <th scope="col">Theta</th>
            <th scope="col">Vega</th>
            <th scope="col">Open Interest</th>
            <th scope="col">Volumen</th>
            <th scope="col">Als Leg</th>
          </tr>
        </thead>
        <tbody>
          {contracts.map((contract) => (
            <tr
              key={`${contract.type}-${contract.strike}-${contract.contractSymbol ?? ""}`}
            >
              <td>
                <strong>{fmtNumber(contract.strike, profile.locale, 2)}</strong>
              </td>
              <td>
                {contract.inTheMoney === null ? (
                  <Dash label="ITM unbekannt" />
                ) : contract.inTheMoney ? (
                  <Badge tone="info">ITM</Badge>
                ) : (
                  <Badge tone="muted">OTM</Badge>
                )}
              </td>
              <td>
                {contract.bid === null ? (
                  <Dash />
                ) : (
                  fmtNumber(contract.bid, profile.locale, 2)
                )}
              </td>
              <td>
                {contract.ask === null ? (
                  <Dash />
                ) : (
                  fmtNumber(contract.ask, profile.locale, 2)
                )}
              </td>
              <td>
                {contract.mark === null ? (
                  <Dash />
                ) : (
                  fmtNumber(contract.mark, profile.locale, 2)
                )}
              </td>
              <td>
                {contract.last === null ? (
                  <Dash />
                ) : (
                  fmtNumber(contract.last, profile.locale, 2)
                )}
              </td>
              <td>
                {contract.impliedVolatility === null ? (
                  <Dash />
                ) : (
                  fmtPercent(
                    contract.impliedVolatility * 100,
                    profile.locale,
                    1,
                  )
                )}
              </td>
              <td>
                {contract.delta === null ? (
                  <Dash />
                ) : (
                  fmtNumber(contract.delta, profile.locale, 3)
                )}
              </td>
              <td>
                {contract.gamma === null ? (
                  <Dash />
                ) : (
                  fmtNumber(contract.gamma, profile.locale, 4)
                )}
              </td>
              <td>
                {contract.theta === null ? (
                  <Dash />
                ) : (
                  fmtNumber(contract.theta, profile.locale, 3)
                )}
              </td>
              <td>
                {contract.vega === null ? (
                  <Dash />
                ) : (
                  fmtNumber(contract.vega, profile.locale, 3)
                )}
              </td>
              <td>
                {contract.openInterest === null ? (
                  <Dash />
                ) : (
                  fmtNumber(contract.openInterest, profile.locale, 0)
                )}
              </td>
              <td>
                {contract.volume === null ? (
                  <Dash />
                ) : (
                  fmtNumber(contract.volume, profile.locale, 0)
                )}
              </td>
              <td>
                <div className="insights-leg-buttons">
                  <Button
                    type="button"
                    className="insights-small-btn"
                    disabled={priceLeg(contract, "buy") === null}
                    onClick={() => onAdd(contract, "buy")}
                    title="Leg kaufen; Einstiegspreis Ask, falls fehlend Mark"
                    aria-label={`${contract.type === "call" ? "Call" : "Put"} ${contract.strike} kaufen`}
                  >
                    Kauf
                  </Button>
                  <Button
                    type="button"
                    className="insights-small-btn"
                    disabled={priceLeg(contract, "sell") === null}
                    onClick={() => onAdd(contract, "sell")}
                    title="Leg verkaufen; Einstiegspreis Bid, falls fehlend Mark"
                    aria-label={`${contract.type === "call" ? "Call" : "Put"} ${contract.strike} verkaufen`}
                  >
                    Verkauf
                  </Button>
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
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
  const initialSymbol =
    symbol && SYMBOL_RE.test(symbol.toUpperCase())
      ? symbol.toUpperCase()
      : (p.watchlist[0] ?? "");
  const [input, setInput] = useState(initialSymbol);
  const [active, setActive] = useState(initialSymbol);
  const [expiration, setExpiration] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const lastProp = useRef(symbol);
  useEffect(() => {
    if (symbol && symbol !== lastProp.current) {
      lastProp.current = symbol;
      const next = symbol.toUpperCase();
      if (SYMBOL_RE.test(next)) {
        setInput(next);
        setActive(next);
        setExpiration(null);
      }
    }
  }, [symbol]);

  const resource = useResource<OptionsResponse | null>(
    `insights:options:${active || "none"}:${expiration ?? "default"}`,
    (signal) => {
      if (!active) return Promise.resolve(null);
      const query = new URLSearchParams({ symbol: active });
      if (expiration) query.set("expiration", expiration);
      return api<OptionsResponse>(
        `insights/options?${query.toString()}`,
        undefined,
        signal,
      );
    },
    30_000,
  );
  const data = resource.data;
  const chain = data?.chain ?? null;
  const chainExpiration = chain?.expiration ?? null;

  const [side, setSide] = useState<"call" | "put">("call");
  const [legs, setLegs] = useState<Leg[]>([]);
  const [scenarioError, setScenarioError] = useState<string | null>(null);
  const [targetInput, setTargetInput] = useState("");
  const underlyingPrice = data?.underlying?.price ?? null;
  const chainCurrency =
    chain?.calls[0]?.currency ??
    chain?.puts[0]?.currency ??
    data?.underlying?.currency ??
    null;

  // Legs belong to one expiration; switching the chain clears stale legs.
  useEffect(() => {
    setLegs([]);
    setScenarioError(null);
    setTargetInput("");
  }, [chainExpiration, active]);

  const expirations = useMemo(() => {
    const map = new Map<string, number | null>();
    for (const item of data?.expirations ?? [])
      map.set(item.date, item.daysToExpiry);
    if (chainExpiration && !map.has(chainExpiration))
      map.set(chainExpiration, null);
    return [...map.entries()]
      .map(([date, daysToExpiry]) => ({ date, daysToExpiry }))
      .sort((a, b) => a.date.localeCompare(b.date));
  }, [data, chainExpiration]);
  const selectedExpiration =
    expiration ?? chainExpiration ?? expirations[0]?.date ?? "";

  const calls = chain?.calls ?? [];
  const puts = chain?.puts ?? [];
  const visibleContracts = side === "call" ? calls : puts;

  function submit(event: FormEvent) {
    event.preventDefault();
    const next = input.trim().toUpperCase();
    if (!SYMBOL_RE.test(next)) {
      setFormError("Bitte ein gültiges Symbol eingeben (z. B. AAPL).");
      return;
    }
    setFormError(null);
    setExpiration(null);
    if (next === active) resource.reload();
    else setActive(next);
  }

  function addLeg(contract: OptionContract, action: Leg["action"]) {
    const price = priceLeg(contract, action);
    if (!price) {
      setScenarioError(
        "Für diesen Kontrakt fehlt ein verwendbarer Preis (Ask/Bid/Mark).",
      );
      return;
    }
    setScenarioError(null);
    setLegs((previous) => {
      const existing = previous.find(
        (leg) =>
          leg.action === action &&
          leg.contract.type === contract.type &&
          leg.contract.strike === contract.strike &&
          leg.contract.expiration === contract.expiration,
      );
      if (existing) {
        return previous.map((leg) =>
          leg.id === existing.id
            ? { ...leg, quantity: Math.min(10000, leg.quantity + 1) }
            : leg,
        );
      }
      return [
        ...previous,
        {
          id: `${contract.type}-${contract.strike}-${action}-${contract.expiration}`,
          contract,
          action,
          quantity: 1,
        },
      ];
    });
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
    setScenarioError(null);
    setLegs([]);
    if (kind === "long-call" && call) addLeg(call, "buy");
    if (kind === "long-put" && put) addLeg(put, "buy");
    if (kind === "straddle" && call && put) {
      addLeg(call, "buy");
      addLeg(put, "buy");
    }
  }

  function removeLeg(id: string) {
    setLegs((previous) => previous.filter((leg) => leg.id !== id));
  }

  function updateQuantity(id: string, quantity: number) {
    setLegs((previous) =>
      previous.map((leg) =>
        leg.id === id
          ? {
              ...leg,
              quantity: Number.isFinite(quantity)
                ? Math.min(10000, Math.max(1, Math.trunc(quantity)))
                : 1,
            }
          : leg,
      ),
    );
  }

  const pricedLegs = useMemo(() => priceLegs(legs), [legs]);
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
            call?.mark == null ||
            put?.mark == null ||
            call.mark <= 0 ||
            put.mark <= 0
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
    return {
      atmStrike,
      atmCallIv: atmCall?.impliedVolatility ?? null,
      atmPutIv: atmPut?.impliedVolatility ?? null,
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
    setScenarioError(null);
  }

  const selectedExpirationDays =
    expirations.find((item) => item.date === selectedExpiration)
      ?.daysToExpiry ?? null;

  return (
    <div className="insights-root insights-page insights-options">
      <header className="insights-page-head">
        <div>
          <h1>Optionsanalyse</h1>
          <p>
            Verfall wählen, Kette prüfen, Kontrakte als Legs kombinieren und
            Szenarien bei Verfall rechnen. Verzögerte Kurse und fehlende Werte
            bleiben sichtbar; Ergebnisse sind Modellrechnungen, keine
            Anlageberatung oder Order.
          </p>
        </div>
        <div className="insights-page-actions">
          <Button type="button" onClick={() => go("D26")}>
            Fundamentaldaten <ArrowUpRight aria-hidden="true" />
          </Button>
          <Button type="button" onClick={() => go("D01")}>
            Chart <ArrowUpRight aria-hidden="true" />
          </Button>
          <Button type="button" onClick={() => go("D00")}>
            Dashboard <ArrowUpRight aria-hidden="true" />
          </Button>
        </div>
      </header>

      <section
        className="insights-card insights-fundamentals-picker"
        aria-label="Symbol und Verfall wählen"
      >
        <form className="insights-symbol-form" onSubmit={submit}>
          {p.watchlist.length > 0 && (
            <label className="insights-inline-field">
              <span>Watchlist</span>
              <select
                value={p.watchlist.includes(active) ? active : ""}
                onChange={(event) => {
                  const next = event.target.value;
                  if (!next) return;
                  setInput(next);
                  setActive(next);
                  setExpiration(null);
                  setFormError(null);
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
              onChange={(event) => setInput(event.target.value.toUpperCase())}
              placeholder="z. B. AAPL"
              maxLength={31}
              aria-label="Symbol für Optionsanalyse"
            />
          </label>
          <label className="insights-inline-field">
            <span>Verfall</span>
            <select
              value={selectedExpiration}
              disabled={!active || expirations.length === 0}
              onChange={(event) => {
                setExpiration(event.target.value || null);
                setScenarioError(null);
              }}
              aria-label="Verfallsdatum wählen"
            >
              {expirations.length === 0 && (
                <option value="">— kein Verfall geladen —</option>
              )}
              {expirations.map((item) => (
                <option key={item.date} value={item.date}>
                  {item.date}
                  {item.daysToExpiry !== null
                    ? ` · ${item.daysToExpiry} Tage`
                    : ""}
                </option>
              ))}
            </select>
          </label>
          <Button type="submit" className="primary">
            <Search aria-hidden="true" /> Laden
          </Button>
        </form>
        {formError && (
          <p className="insights-inline-gap" role="alert">
            {formError}
          </p>
        )}
        {!active && (
          <p className="insights-fineprint">
            Wähle ein Symbol aus der Watchlist oder gib eines ein. Ohne Symbol
            werden keine Optionsdaten geladen.
          </p>
        )}
      </section>

      {active && (
        <>
          {resource.loading && !data && (
            <Loading label={`Optionsdaten für ${active} werden geladen …`} />
          )}
          {resource.error && (
            <ErrorNote
              message={resource.error}
              onRetry={resource.reload}
              stale={Boolean(data)}
            />
          )}

          {data && (
            <>
              <div className="insights-options-top">
                <UnderlyingCard quote={data.underlying} profile={profile} />
                <section
                  className="insights-card insights-options-meta"
                  aria-label="Optionskette Metadaten"
                >
                  <PanelHeader
                    title={`Kette ${active}`}
                    subtitle={
                      chain
                        ? `Verfall ${chain.expiration}${selectedExpirationDays !== null ? ` (${selectedExpirationDays} Tage)` : ""} · Quelle ${chain.source} · Stand ${chain.asOf ? `${fmtDate(chain.asOf, profile)} (${fmtAge(chain.asOf)})` : "unbekannt"}`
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
                      <p className="insights-inline-gap" role="note">
                        Keine Optionskette verfügbar.{" "}
                        {data.gaps[0]?.message ??
                          "Quelle lieferte keine Kette für den gewählten Verfall."}{" "}
                        Verfügbare Verfälle:{" "}
                        {expirations.length
                          ? expirations.map((e) => e.date).join(", ")
                          : "keine"}
                        .
                      </p>
                    ) : (
                      <>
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
                                ? `Gesamtverlust Halter ${fmtNumber(analytics.maxPain.holderLoss, profile.locale, 0)} ${chainCurrency ?? ""}`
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
                                <Dash label="Kein ATM-Straddle mit Mark" />
                              )}
                            </strong>
                            <small>
                              {analytics.straddle
                                ? `Strike ${fmtNumber(analytics.straddle.strike, profile.locale, 2)} · erwartete Bewegung ±${fmtNumber(analytics.straddle.pct, profile.locale, 2)} %`
                                : "Call- und Put-Mark am nächsten Strike fehlen"}
                            </small>
                          </div>
                          <div className="insights-option-stat">
                            <span>ATM IV (Call / Put)</span>
                            <strong>
                              {analytics.atmCallIv === null ? (
                                <Dash />
                              ) : (
                                fmtPercent(
                                  analytics.atmCallIv * 100,
                                  profile.locale,
                                  1,
                                )
                              )}
                              {" / "}
                              {analytics.atmPutIv === null ? (
                                <Dash />
                              ) : (
                                fmtPercent(
                                  analytics.atmPutIv * 100,
                                  profile.locale,
                                  1,
                                )
                              )}
                            </strong>
                            <small>
                              {analytics.atmStrike !== null
                                ? `Nächster Strike ${fmtNumber(analytics.atmStrike, profile.locale, 2)}; IV annualisiert laut Quelle`
                                : "Ohne Basiswertkurs kein ATM-Strike"}
                            </small>
                          </div>
                        </div>
                        <p className="insights-fineprint">
                          Berechnet aus der geladenen Kette: Max Pain minimiert
                          die Summe der Halterverluste bei Verfall (Open
                          Interest × innerer Wert); ATM-Straddle addiert Call-
                          und Put-Mark am nächsten Strike; erwartete Bewegung =
                          Straddle-Mark / Basiswertkurs. Keine Garantie, keine
                          Empfehlung. Prämien und Ergebnis in{" "}
                          {chainCurrency ?? "unbekannter Währung"}.
                        </p>
                      </>
                    )}
                  </div>
                </section>
              </div>

              {chain && (
                <>
                  <section
                    className="insights-card insights-chain-card"
                    aria-label="Optionskette"
                  >
                    <PanelHeader
                      title="Optionskette"
                      subtitle={`${calls.length} Calls · ${puts.length} Puts · Verfall ${chain.expiration} · Multiplikator je Kontrakt laut Quelle (Standard 100)`}
                      actions={
                        <div
                          className="insights-segmented"
                          role="group"
                          aria-label="Optionsreihe"
                        >
                          <Button
                            type="button"
                            aria-pressed={side === "call"}
                            className={
                              side === "call" ? "insights-seg-active" : ""
                            }
                            onClick={() => setSide("call")}
                          >
                            Calls ({calls.length})
                          </Button>
                          <Button
                            type="button"
                            aria-pressed={side === "put"}
                            className={
                              side === "put" ? "insights-seg-active" : ""
                            }
                            onClick={() => setSide("put")}
                          >
                            Puts ({puts.length})
                          </Button>
                        </div>
                      }
                    />
                    <div className="insights-card-body">
                      {chain.delayed === true && (
                        <p className="insights-inline-gap" role="note">
                          Verzögerte Quotes: Kette von {chain.source} ist als
                          verzögert gekennzeichnet
                          {chain.feed ? ` (Quelle ${chain.feed})` : ""}. Szenarien
                          sind keine ausführbaren Preise.
                        </p>
                      )}
                      <ChainTable
                        contracts={visibleContracts}
                        profile={profile}
                        onAdd={addLeg}
                      />
                      <p className="insights-fineprint">
                        IV als Dezimalwert der Quelle in Prozent umgerechnet
                        (0,25 = 25 %). Griechen und IV können je nach Quelle
                        fehlen; „—“ bedeutet nicht null. „Kauf“ nutzt Ask
                        (ersatzweise Mark), „Verkauf“ nutzt Bid (ersatzweise
                        Mark).
                      </p>
                    </div>
                  </section>

                  <section
                    className="insights-card insights-scenario-card"
                    aria-label="Szenario und Payoff"
                  >
                    <PanelHeader
                      title="Szenario bei Verfall"
                      subtitle="Long/Short-Legs, Intrinsic-Value bei Verfall, ohne Gebühren und ohne Frühausübung"
                      actions={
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
                            onClick={() => setLegs([])}
                          >
                            <Trash2 aria-hidden="true" /> Leeren
                          </Button>
                        </div>
                      }
                    />
                    <div className="insights-card-body">
                      {scenarioError && (
                        <p className="insights-inline-gap" role="alert">
                          {scenarioError}
                        </p>
                      )}
                      {legs.length === 0 ? (
                        <EmptyState
                          icon={<Calculator aria-hidden="true" />}
                          title="Noch keine Legs gewählt."
                        >
                          Wähle in der Kette Kontrakte über „Kauf“ oder
                          „Verkauf“ oder nutze eine ATM-Schnellauswahl. Ohne
                          Legs bleibt das Payoff-Diagramm leer; es werden keine
                          Beispielpositionen erzeugt.
                        </EmptyState>
                      ) : (
                        <div className="insights-scenario-layout">
                          <div className="insights-scenario-controls">
                            <div className="insights-table-scroll">
                              <table className="insights-table insights-legs-table">
                                <thead>
                                  <tr>
                                    <th scope="col">Leg</th>
                                    <th scope="col">Aktion</th>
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
                                          </strong>
                                          <small className="insights-cell-sub">
                                            {leg.contract.expiration} · ×
                                            {leg.contract.multiplier}
                                          </small>
                                        </td>
                                        <td>
                                          <Badge
                                            tone={
                                              leg.action === "buy"
                                                ? "info"
                                                : "warn"
                                            }
                                          >
                                            {leg.action === "buy"
                                              ? "Kauf"
                                              : "Verkauf"}
                                          </Badge>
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
                                            {leg.priceSource}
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
                            </div>
                            {!pricedLegs && (
                              <p className="insights-inline-gap" role="alert">
                                Mindestens ein Leg hat keinen verwendbaren Preis
                                mehr; Szenario nicht berechenbar.
                              </p>
                            )}
                            {scenario && pricedLegs && (
                              <>
                                <div className="insights-scenario-summary">
                                  <div>
                                    <span>Netto-Prämie bei Einstieg</span>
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
                                    <span>Break-even bei Verfall</span>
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
                                    <small>Im dargestellten Kursbereich</small>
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
                                        ? "Unbegrenztes Aufwärtspotenzial"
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
                                        ? "Unbegrenztes Verlustrisiko durch Short Calls"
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
                                        Ergebnis bei Kurs{" "}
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
                                            ? " (Prozent bezogen auf die Netto-Prämie nicht definiert, Basis 0)"
                                            : ` (${(pctOf(targetPayoff, scenario.netPremium) as number).toFixed(1)} % bezogen auf die absolute Netto-Prämie)`}
                                        </small>
                                      </>
                                    ) : (
                                      <span className="insights-muted">
                                        Ergebnis nicht berechenbar.
                                      </span>
                                    )}
                                  </p>
                                </div>
                              </>
                            )}
                            <p className="insights-fineprint">
                              Modell: Innerer Wert bei Verfall abzüglich
                              Einstiegsprämie, Multiplikator × Menge; Gebühren,
                              Steuern, Zins- und Volatilitätseffekte sowie
                              frühzeitige Ausübung (amerikanische Optionen) sind
                              nicht enthalten. Short-Legs können über die Prämie
                              hinaus verlieren. Keine Anlageberatung, keine
                              Order.
                            </p>
                          </div>
                          <div className="insights-scenario-chart">
                            {payoffOption ? (
                              <EChart
                                option={payoffOption}
                                height={330}
                                ariaLabel={`Payoff-Diagramm bei Verfall von ${fmtNumber(scenario?.lower ?? 0, profile.locale, 2)} bis ${fmtNumber(scenario?.upper ?? 0, profile.locale, 2)}; Break-even ${scenario?.breakEvens.map((v) => fmtNumber(v, profile.locale, 2)).join(", ") || "keiner"}`}
                              />
                            ) : (
                              <EmptyState title="Payoff nicht darstellbar">
                                Mindestens ein Leg hat keinen verwendeten Preis
                                oder keine gültigen Strikes.
                              </EmptyState>
                            )}
                            {scenario && (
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
                                    {[-20, -10, -5, 0, 5, 10, 20].map((pct) => {
                                      const reference =
                                        underlyingPrice ??
                                        scenario.strikes[
                                          Math.floor(
                                            scenario.strikes.length / 2,
                                          )
                                        ] ??
                                        null;
                                      if (reference === null) return null;
                                      const price = reference * (1 + pct / 100);
                                      const payoff = pricedLegs
                                        ? totalPayoff(pricedLegs, price)
                                        : null;
                                      return (
                                        <tr key={pct}>
                                          <td>{pct > 0 ? `+${pct}` : pct} %</td>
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
                                    })}
                                  </tbody>
                                </table>
                                {underlyingPrice === null && (
                                  <p className="insights-fineprint">
                                    Ohne Basiswertkurs beziehen sich
                                    Prozent-Szenarien auf den mittleren Strike
                                    der Legs.
                                  </p>
                                )}
                              </div>
                            )}
                          </div>
                        </div>
                      )}
                    </div>
                  </section>

                  <section
                    className="insights-card insights-iv-card"
                    aria-label="Volatilitätsstruktur"
                  >
                    <PanelHeader
                      title="IV nach Strike"
                      subtitle="Implied Volatility der Kette (annualisiert, in Prozent) je Strike; keine Glättung."
                    />
                    <div className="insights-card-body">
                      {ivOption ? (
                        <EChart
                          option={ivOption}
                          height={240}
                          ariaLabel={`Implied Volatility nach Strike für Calls und Puts am ${chain.expiration}`}
                        />
                      ) : (
                        <EmptyState title="Keine IV-Daten in der Kette.">
                          Die Quelle liefert für diesen Verfall keine Implied
                          Volatility; es wird keine Kurve geschätzt.
                        </EmptyState>
                      )}
                    </div>
                  </section>
                </>
              )}

              <GapList
                gaps={data.gaps}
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
