import { useCallback, useEffect, useRef, useState } from "react";
import {
  CircleStop,
  Download,
  FlaskConical,
  Play,
  RefreshCw,
  Save,
} from "lucide-react";
import { Button } from "@tapebell/ui";
import type { FeatureProps } from "../feature";
import {
  downloadJson,
  errorMessage,
  formatDateTime,
  formatNumber,
  formatPrice,
  intervalLabel,
  INTERVAL_OPTIONS,
  loadSeries,
  parseInputsJson,
  pineBacktestsApi,
  pineScriptsApi,
  SYMBOL_PATTERN,
  type BacktestParameters,
  type BacktestReport,
  type BacktestTrade,
  type Bar,
  type CommissionType,
  type ExecutionModel,
  type PineError,
  type SavedBacktest,
  type ScriptDetail,
  type ScriptSummary,
  type StrategySummaryResult,
} from "./types";
import { PineEngineClient, PineJobError, isAbortError } from "./workerClient";

interface ParamForm {
  initialCapital: string;
  commissionType: CommissionType;
  commissionValue: string;
  slippageTicks: string;
  executionModel: ExecutionModel;
  inputsJson: string;
}

const DEFAULT_PARAMS: ParamForm = {
  initialCapital: "100000",
  commissionType: "percent",
  commissionValue: "0.05",
  slippageTicks: "1",
  executionModel: "next_open",
  inputsJson: "",
};

function cleanBars(raw: Bar[]): Bar[] {
  const byTime = new Map<number, Bar>();
  for (const bar of raw) {
    if (!bar || typeof bar !== "object") continue;
    const time = Number(bar.time);
    const open = Number(bar.open);
    const high = Number(bar.high);
    const low = Number(bar.low);
    const close = Number(bar.close);
    const volume = Number(bar.volume ?? 0);
    if (![time, open, high, low, close, volume].every(Number.isFinite))
      continue;
    if (time <= 0 || open <= 0 || high <= 0 || low <= 0 || close <= 0) continue;
    byTime.set(time, { time, open, high, low, close, volume });
  }
  return [...byTime.values()].sort((a, b) => a.time - b.time);
}

function parseDayStart(value: string): number | null {
  if (!value) return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return null;
  return Date.UTC(
    Number(match[1]),
    Number(match[2]) - 1,
    Number(match[3]),
    0,
    0,
    0,
    0,
  );
}

function parseDayEnd(value: string): number | null {
  if (!value) return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return null;
  return Date.UTC(
    Number(match[1]),
    Number(match[2]) - 1,
    Number(match[3]),
    23,
    59,
    59,
    999,
  );
}

function parseParams(
  form: ParamForm,
): { ok: true; value: BacktestParameters } | { ok: false; error: string } {
  const initialCapital = Number(form.initialCapital);
  if (!Number.isFinite(initialCapital) || initialCapital <= 0)
    return { ok: false, error: "Startkapital muss größer als 0 sein." };
  if (
    !["percent", "cash_per_order", "cash_per_contract"].includes(
      form.commissionType,
    )
  ) {
    return { ok: false, error: "Gebührentyp ungültig." };
  }
  const commissionValue = Number(form.commissionValue);
  if (!Number.isFinite(commissionValue) || commissionValue < 0)
    return { ok: false, error: "Gebührenwert muss mindestens 0 sein." };
  const slippageTicks = Number(form.slippageTicks);
  if (
    !Number.isInteger(slippageTicks) ||
    slippageTicks < 0 ||
    slippageTicks > 100_000
  ) {
    return {
      ok: false,
      error: "Slippage muss eine ganze Zahl zwischen 0 und 100000 Ticks sein.",
    };
  }
  const inputs = parseInputsJson(form.inputsJson);
  if (!inputs.ok) return { ok: false, error: inputs.error };
  return {
    ok: true,
    value: {
      initialCapital,
      commissionType: form.commissionType,
      commissionValue,
      slippageTicks,
      executionModel: form.executionModel,
      inputs: inputs.value,
    },
  };
}

function commissionLabel(type: CommissionType): string {
  if (type === "percent") return "Prozent vom Ordervolumen";
  if (type === "cash_per_order") return "Bargeld je Order";
  return "Bargeld je Kontrakt";
}

function formatInputValue(
  value: string | number | boolean,
  locale: string,
): string {
  if (typeof value === "number")
    return value.toLocaleString(locale || "de-DE", {
      maximumFractionDigits: 6,
    });
  if (typeof value === "boolean") return value ? "true" : "false";
  return value;
}

function executionLabel(model: ExecutionModel): string {
  return model === "signal_close"
    ? "Signal-Schlusskurs (process_orders_on_close)"
    : "Eröffnung der nächsten Bar";
}

function MetricGrid({
  summary,
  locale,
}: {
  summary: StrategySummaryResult;
  locale: string;
}) {
  const cells: Array<[string, string, boolean?]> = [
    ["Equity", formatNumber(summary.equity, 2, locale)],
    [
      "Netto-P&L",
      formatNumber(summary.netProfit, 2, locale),
      summary.netProfit !== null && summary.netProfit < 0,
    ],
    ["Offen", formatNumber(summary.openProfit, 2, locale)],
    ["Brutto Gewinn", formatNumber(summary.grossProfit, 2, locale)],
    ["Brutto Verlust", formatNumber(summary.grossLoss, 2, locale)],
    ["Max. Drawdown", formatNumber(summary.maxDrawdown, 2, locale)],
    ["Max. Drawdown %", formatNumber(summary.maxDrawdownPercent, 2, locale)],
    ["Max. Runup", formatNumber(summary.maxRunup, 2, locale)],
    [
      "Trades geschlossen / offen",
      `${summary.closedTrades} / ${summary.openTrades}`,
    ],
    [
      "Gewinn / Verlust / neutral",
      `${summary.wins} / ${summary.losses} / ${summary.even}`,
    ],
    ["CAGR %", formatNumber(summary.cagr, 2, locale)],
    ["Sharpe", formatNumber(summary.sharpe, 2, locale)],
    ["Sortino", formatNumber(summary.sortino, 2, locale)],
    ["Buy & Hold P&L", formatNumber(summary.buyHoldPnl, 2, locale)],
    ["Buy & Hold %", formatNumber(summary.buyHoldPct, 2, locale)],
    ["Outperformance", formatNumber(summary.outperformance, 2, locale)],
    ["Startkapital", formatNumber(summary.initialCapital, 2, locale)],
    ["Kontowährung", summary.accountCurrency || "—"],
  ];
  return (
    <div className="pine-metric-grid pine-metric-grid-bt">
      {cells.map(([label, value, negative]) => (
        <div key={label}>
          <span>{label}</span>
          <strong className={negative ? "pine-neg" : ""}>{value}</strong>
        </div>
      ))}
    </div>
  );
}

function TradeTable({
  trades,
  locale,
  zone,
}: {
  trades: BacktestTrade[];
  locale: string;
  zone: string;
}) {
  return (
    <div className="pine-table-wrap pine-table-tall">
      <table className="pine-table">
        <thead>
          <tr>
            <th>#</th>
            <th>Seite</th>
            <th>Menge</th>
            <th>Einstieg</th>
            <th>Ausstieg</th>
            <th>P&amp;L</th>
            <th>Gebühr</th>
          </tr>
        </thead>
        <tbody>
          {trades.map((trade, index) => (
            <tr key={`${trade.id}-${index}`}>
              <td>{index + 1}</td>
              <td>{trade.side === "long" ? "Long" : "Short"}</td>
              <td>{formatNumber(trade.qty, 4, locale)}</td>
              <td>
                {formatPrice(trade.entryPrice, locale)}
                <small>{formatDateTime(trade.entryTime, locale, zone)}</small>
              </td>
              <td>
                {trade.open ? "offen" : formatPrice(trade.exitPrice, locale)}
                {!trade.open && (
                  <small>{formatDateTime(trade.exitTime, locale, zone)}</small>
                )}
              </td>
              <td
                className={
                  typeof trade.pnl === "number" && trade.pnl < 0
                    ? "pine-neg"
                    : ""
                }
              >
                {formatNumber(trade.pnl, 2, locale)}
              </td>
              <td>{formatNumber(trade.commission, 2, locale)}</td>
            </tr>
          ))}
          {!trades.length && (
            <tr>
              <td colSpan={7}>Keine Trades im gewählten Zeitraum.</td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}

function ReportMeta({
  report,
  locale,
  zone,
}: {
  report: BacktestReport;
  locale: string;
  zone: string;
}) {
  return (
    <dl className="pine-meta-list">
      <div>
        <dt>Berichtsprüfsumme</dt>
        <dd>
          <code>{report.reportHash}</code>
        </dd>
      </div>
      <div>
        <dt>Skript</dt>
        <dd>
          Version {report.script.version} · Prüfsumme{" "}
          <code>{report.script.hash.slice(0, 16)}…</code>
          {report.script.title ? ` · ${report.script.title}` : ""}
        </dd>
      </div>
      <div>
        <dt>Datenstand</dt>
        <dd>
          {report.data.symbol} · {intervalLabel(report.data.interval)} ·{" "}
          {report.data.feed} · {report.data.currency} ·{" "}
          {report.data.delayed ? "verzögert" : "nicht als verzögert markiert"}
        </dd>
      </div>
      <div>
        <dt>Bars</dt>
        <dd>
          {report.data.barCount} Bars ·{" "}
          {formatDateTime(report.data.firstBarTime, locale, zone)} bis{" "}
          {formatDateTime(report.data.lastBarTime, locale, zone)} · geladen{" "}
          {formatDateTime(report.data.fetchedAt, locale, zone)}
        </dd>
      </div>
      <div>
        <dt>Daten-Prüfsumme</dt>
        <dd>
          <code>{report.data.barsHash}</code>
        </dd>
      </div>
      <div>
        <dt>Parameter</dt>
        <dd>
          Startkapital{" "}
          {formatNumber(report.parameters.initialCapital, 2, locale)} · Gebühr{" "}
          {commissionLabel(report.parameters.commissionType)} (
          {formatNumber(report.parameters.commissionValue, 4, locale)}) ·
          Slippage {report.parameters.slippageTicks} Ticks · Ausführung{" "}
          {executionLabel(report.parameters.executionModel)}
        </dd>
      </div>
      <div>
        <dt>Eingaben</dt>
        <dd>
          {Object.keys(report.parameters.inputs).length
            ? Object.entries(report.parameters.inputs)
                .map(
                  ([key, value]) =>
                    `${key} = ${formatInputValue(value, locale)}`,
                )
                .join(" · ")
            : "Keine Overrides (Standardwerte des Skripts)"}{" "}
          · Prüfsumme <code>{report.parameters.inputsHash.slice(0, 16)}…</code>
        </dd>
      </div>
      <div>
        <dt>Engine</dt>
        <dd>
          Pine {report.engine.pinets} · Vela {report.engine.vela} · Vela-Pine{" "}
          {report.engine.velaPinets} · {report.engine.runtime} · Lookahead aus ·
          request.security auf eDate/Primärschluss beschnitten
        </dd>
      </div>
      {report.result.securityRequests.length > 0 && (
        <div>
          <dt>request.security-Abrufe</dt>
          <dd>
            {report.result.securityRequests
              .map(
                (entry) =>
                  `${entry.symbol} ${entry.interval} (${entry.bars} Bars)`,
              )
              .join(", ")}
          </dd>
        </div>
      )}
    </dl>
  );
}

function CompareTable({
  base,
  variant,
  locale,
}: {
  base: BacktestReport;
  variant: BacktestReport;
  locale: string;
}) {
  const rows: Array<[string, number | null, number | null]> = [
    ["Equity", base.result.summary.equity, variant.result.summary.equity],
    [
      "Netto-P&L",
      base.result.summary.netProfit,
      variant.result.summary.netProfit,
    ],
    [
      "Max. Drawdown",
      base.result.summary.maxDrawdown,
      variant.result.summary.maxDrawdown,
    ],
    [
      "Geschlossene Trades",
      base.result.summary.closedTrades,
      variant.result.summary.closedTrades,
    ],
    ["Gewinn / Verlust", base.result.summary.wins, variant.result.summary.wins],
  ];
  return (
    <div className="pine-table-wrap">
      <table className="pine-table pine-compare-table">
        <thead>
          <tr>
            <th>Kennzahl</th>
            <th>Basis</th>
            <th>Variante</th>
            <th>Differenz</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(([label, a, b]) => (
            <tr key={label}>
              <td>{label}</td>
              <td>{formatNumber(a, 2, locale)}</td>
              <td>{formatNumber(b, 2, locale)}</td>
              <td>
                {a !== null && b !== null
                  ? formatNumber(b - a, 2, locale)
                  : "—"}
              </td>
            </tr>
          ))}
          <tr>
            <td>Berichtsprüfsumme</td>
            <td>
              <code>{base.reportHash.slice(0, 12)}…</code>
            </td>
            <td>
              <code>{variant.reportHash.slice(0, 12)}…</code>
            </td>
            <td>
              {base.reportHash === variant.reportHash
                ? "identisch"
                : "verschieden"}
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  );
}

interface EquityPoint {
  time: number;
  equity: number;
  drawdown: number;
  drawdownPct: number;
}

function buildEquityPoints(
  summary: StrategySummaryResult,
  trades: BacktestTrade[],
): { start: number; points: EquityPoint[] } | null {
  const start = summary.initialCapital;
  if (start === null || !Number.isFinite(start)) return null;
  const closed = trades
    .filter(
      (trade) =>
        !trade.open &&
        trade.exitTime !== undefined &&
        typeof trade.pnl === "number" &&
        Number.isFinite(trade.pnl),
    )
    .slice()
    .sort((a, b) => (a.exitTime ?? 0) - (b.exitTime ?? 0));
  if (!closed.length) return null;
  let equity = start;
  let peak = start;
  const points = closed.map((trade) => {
    equity += typeof trade.pnl === "number" ? trade.pnl : 0;
    if (equity > peak) peak = equity;
    const drawdown = equity - peak;
    return {
      time: trade.exitTime ?? 0,
      equity,
      drawdown,
      drawdownPct: peak > 0 ? (drawdown / peak) * 100 : 0,
    };
  });
  return { start, points };
}

function pathFor(values: number[], min: number, max: number): string {
  const width = 300;
  const height = 62;
  const span = max - min || 1;
  return values
    .map((value, index) => {
      const x =
        values.length <= 1 ? width / 2 : (index / (values.length - 1)) * width;
      const y = height - ((value - min) / span) * (height - 4) - 2;
      return `${index === 0 ? "M" : "L"}${x.toFixed(2)} ${y.toFixed(2)}`;
    })
    .join(" ");
}

function EquityDrawdown({
  summary,
  trades,
  locale,
  zone,
}: {
  summary: StrategySummaryResult;
  trades: BacktestTrade[];
  locale: string;
  zone: string;
}) {
  const built = buildEquityPoints(summary, trades);
  if (!built) {
    return (
      <div className="pine-empty pine-empty-compact">
        <p>
          Keine geschlossenen Trades oder kein Startkapital im Bericht. Deshalb
          liegt keine realisierte Equity-Reihe vor; es werden keine Kurven
          erfunden.
        </p>
      </div>
    );
  }
  const { start, points } = built;
  const equities = [start, ...points.map((p) => p.equity)];
  const eqMin = Math.min(...equities);
  const eqMax = Math.max(...equities);
  const ddMin = Math.min(0, ...points.map((p) => p.drawdown));
  const ddMax = 0;
  const last = points[points.length - 1]!;
  const firstTime = points[0]!.time;
  return (
    <div className="pine-equity">
      <div className="pine-equity-row">
        <div className="pine-equity-label">
          <span>Equity</span>
          <strong>
            {formatNumber(start, 2, locale)} →{" "}
            {formatNumber(last.equity, 2, locale)}
          </strong>
        </div>
        <div className="pine-equity-label pine-equity-right">
          <span>Max. Drawdown</span>
          <strong className={ddMin < 0 ? "pine-neg" : ""}>
            {formatNumber(summary.maxDrawdown, 2, locale)}
            {summary.maxDrawdownPercent !== null
              ? ` · ${formatNumber(summary.maxDrawdownPercent, 2, locale)} %`
              : ""}
          </strong>
        </div>
      </div>
      <div className="pine-equity-chart">
        <svg
          viewBox="0 0 300 62"
          preserveAspectRatio="none"
          role="img"
          aria-label="Equity-Kurve aus realisierten Trades"
        >
          <title>
            Realisierte Equity je Trade-Ausstieg; letzter Wert{" "}
            {formatNumber(last.equity, 2, locale)}
          </title>
          <path
            d={pathFor(equities, eqMin, eqMax)}
            fill="none"
            stroke="#86acff"
            strokeWidth="1.6"
            vectorEffect="non-scaling-stroke"
          />
        </svg>
      </div>
      <div className="pine-equity-axis">
        <span>{formatDateTime(firstTime, locale, zone)}</span>
        <span>{formatDateTime(last.time, locale, zone)}</span>
      </div>
      <div className="pine-equity-label">
        <span>Drawdown (realisiert)</span>
        <strong>
          {formatNumber(ddMin, 2, locale)} ·{" "}
          {Math.min(0, ...points.map((p) => p.drawdownPct)) !== 0
            ? `${formatNumber(Math.min(0, ...points.map((p) => p.drawdownPct)), 2, locale)} %`
            : "0 %"}
        </strong>
      </div>
      <div className="pine-equity-chart pine-equity-drawdown">
        <svg
          viewBox="0 0 300 62"
          preserveAspectRatio="none"
          role="img"
          aria-label="Drawdown-Kurve aus realisierten Trades"
        >
          <title>Drawdown vom bisherigen Höchststand (realisiert)</title>
          <path
            d={`${pathFor(
              points.map((p) => p.drawdown),
              ddMin,
              ddMax,
            )} L300 62 L0 62 Z`}
            fill="#ff909c33"
            stroke="#ff909c"
            strokeWidth="1.4"
            vectorEffect="non-scaling-stroke"
          />
        </svg>
      </div>
      <small className="pine-muted">
        Realisiert je Trade-Ausstieg ab Startkapital; schwebende
        Gewinne/Verluste offener Positionen sind nicht enthalten.{" "}
        {points.length} Ausstiege.
      </small>
    </div>
  );
}

export function PineBacktest({ p, go, symbol: activeSymbol }: FeatureProps) {
  const [listAttempt, retryList] = useState(0);
  const [listState, setListState] = useState<"loading" | "empty" | "indicators" | "ready">("loading");
  const [scripts, setScripts] = useState<ScriptSummary[]>([]);
  const [scriptDetail, setScriptDetail] = useState<ScriptDetail | null>(null);
  const scriptRequest = useRef<AbortController | null>(null);
  const [selectedId, setSelectedId] = useState("");
  const [selectedVersion, setSelectedVersion] = useState(0);
  const [scriptError, setScriptError] = useState("");
  const [symbol, setSymbol] = useState(() =>
    (activeSymbol || p.watchlist[0] || "").toUpperCase(),
  );
  const [interval, setInterval] = useState("D");
  const [fromDate, setFromDate] = useState("");
  const [toDate, setToDate] = useState("");
  const [barsData, setBarsData] = useState<{
    bars: Bar[];
    fetchedAt: number;
    feed: string;
    currency: string;
    delayed: boolean;
  } | null>(null);
  const [barsLoading, setBarsLoading] = useState(false);
  const [barsError, setBarsError] = useState("");
  const [baseForm, setBaseForm] = useState<ParamForm>(DEFAULT_PARAMS);
  const [variantForm, setVariantForm] = useState<ParamForm>({
    ...DEFAULT_PARAMS,
    commissionValue: "0.1",
    slippageTicks: "2",
  });
  const [compare, setCompare] = useState(false);
  const [report, setReport] = useState<BacktestReport | null>(null);
  const [variantReport, setVariantReport] = useState<BacktestReport | null>(
    null,
  );
  const [error, setError] = useState<PineError | null>(null);
  const [running, setRunning] = useState<"idle" | "base" | "variant">("idle");
  const [notice, setNotice] = useState("");
  const [saving, setSaving] = useState(false);
  const [saveMessage, setSaveMessage] = useState("");
  const [saved, setSaved] = useState<
    Array<{
      id: string;
      createdAt: number;
      symbol: string;
      interval: string;
      scriptVersion: number;
      netProfit: number | null;
      reportHash: string;
    }>
  >([]);
  const [savedError, setSavedError] = useState("");
  const [openReport, setOpenReport] = useState<SavedBacktest | null>(null);

  const clientRef = useRef<PineEngineClient | null>(null);
  const jobTokenRef = useRef(0);
  const mountedRef = useRef(true);
  const barsAbortRef = useRef<AbortController | null>(null);
  const getClient = useCallback(() => {
    if (!clientRef.current) clientRef.current = new PineEngineClient();
    return clientRef.current;
  }, []);

  const validSymbol = SYMBOL_PATTERN.test(symbol);
  const activeVersion =
    scriptDetail?.versions.find((entry) => entry.version === selectedVersion) ??
    null;
  const busy = running !== "idle";

  const refreshSaved = useCallback(async (signal?: AbortSignal) => {
    try {
      const response = await pineBacktestsApi.list(signal);
      if (signal?.aborted || !mountedRef.current) return;
      setSaved(response.reports);
      setSavedError("");
    } catch (err) {
      if (!signal?.aborted && mountedRef.current)
        setSavedError(
          errorMessage(err, "Gespeicherte Berichte nicht verfügbar."),
        );
    }
  }, []);

  const loadScript = useCallback(async (id: string) => {
    scriptRequest.current?.abort();
    const controller = new AbortController();
    scriptRequest.current = controller;
    setSelectedId(id);
    setScriptDetail(null);
    setSelectedVersion(0);
    setScriptError("");
    try {
      const detail = await pineScriptsApi.get(id, controller.signal);
      if (controller.signal.aborted || !mountedRef.current) return;
      setScriptDetail(detail);
      const active =
        detail.versions.find((entry) => entry.active) ?? detail.versions[0];
      setSelectedVersion(active?.version ?? 0);
    } catch (err) {
      if (!controller.signal.aborted && mountedRef.current)
        setScriptError(
          errorMessage(err, "Skript konnte nicht geladen werden."),
        );
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    const savedController = new AbortController();
    void refreshSaved(savedController.signal);
    return () => {
      mountedRef.current = false;
      scriptRequest.current?.abort();
      savedController.abort();
      barsAbortRef.current?.abort();
      jobTokenRef.current++;
      clientRef.current?.dispose();
      clientRef.current = null;
    };
  }, [refreshSaved]);

  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        const response = await pineScriptsApi.list(controller.signal);
        if (controller.signal.aborted || !mountedRef.current) return;
        const strategies = response.scripts.filter(entry => entry.kind === "strategy");
        setScripts(strategies);
        setListState(strategies.length ? "ready" : response.scripts.length ? "indicators" : "empty");
        const preferred = strategies.find(entry => !entry.archived) ?? strategies[0];
        if (preferred) void loadScript(preferred.id);
        else {
          setSelectedId("");
          setScriptDetail(null);
        }
      } catch (err) {
        if (!controller.signal.aborted && mountedRef.current)
          setScriptError(
            errorMessage(err, "Skripte konnten nicht geladen werden."),
          );
      }
    })();
    return () => controller.abort();
  }, [loadScript, listAttempt]);

  useEffect(() => {
    if (!validSymbol) {
      barsAbortRef.current?.abort();
      setBarsData(null);
      setBarsError("");
      return;
    }
    barsAbortRef.current?.abort();
    const controller = new AbortController();
    barsAbortRef.current = controller;
    setBarsLoading(true);
    setBarsError("");
    void (async () => {
      try {
        const series = await loadSeries(
          symbol,
          interval,
          5000,
          controller.signal,
        );
        if (controller.signal.aborted || !mountedRef.current) return;
        const cleaned = cleanBars(
          Array.isArray(series.bars) ? series.bars : [],
        );
        setBarsData({
          bars: cleaned,
          fetchedAt: Date.now(),
          feed: series.feed || "unbekannt",
          currency: series.currency || "—",
          delayed: Boolean(series.delayed),
        });
        if (!cleaned.length) setBarsError("Die Markt-API lieferte keine Bars.");
      } catch (err) {
        if (!controller.signal.aborted && mountedRef.current) {
          setBarsData(null);
          setBarsError(errorMessage(err, "Marktdaten nicht verfügbar."));
        }
      } finally {
        if (!controller.signal.aborted && mountedRef.current)
          setBarsLoading(false);
      }
    })();
    return () => controller.abort();
  }, [symbol, interval, validSymbol]);

  const fromMs = parseDayStart(fromDate);
  const toMs = parseDayEnd(toDate);
  const rangeInvalid = fromMs !== null && toMs !== null && fromMs > toMs;
  const selectedBars = barsData
    ? barsData.bars.filter(
        (bar) =>
          (fromMs === null || bar.time >= fromMs) &&
          (toMs === null || bar.time <= toMs),
      ).length
    : 0;

  async function run() {
    setError(null);
    setNotice("");
    if (!scriptDetail || !activeVersion) {
      setError({
        message: "Zuerst ein gespeichertes Strategie-Skript wählen.",
      });
      return;
    }
    if (!validSymbol || !barsData || !seriesMetaReady(barsData)) {
      setError({
        message:
          "Keine gültigen Marktdaten geladen. Es werden keine Daten erfunden.",
      });
      return;
    }
    if (rangeInvalid) {
      setError({ message: "Startdatum darf nicht nach dem Enddatum liegen." });
      return;
    }
    const baseParams = parseParams(baseForm);
    if (!baseParams.ok) {
      setError({ message: baseParams.error });
      return;
    }
    let variantParams: BacktestParameters | null = null;
    if (compare) {
      const parsedVariant = parseParams(variantForm);
      if (!parsedVariant.ok) {
        setError({ message: `Variante: ${parsedVariant.error}` });
        return;
      }
      variantParams = parsedVariant.value;
    }
    const token = ++jobTokenRef.current;
    const snapshot = barsData;
    const range = { from: fromMs, to: toMs };
    const seriesMeta = {
      feed: snapshot.feed,
      currency: snapshot.currency,
      delayed: snapshot.delayed,
    };
    setRunning("base");
    setVariantReport(null);
    setSaveMessage("");
    try {
      const base = await getClient().runBacktest({
        kind: "backtest",
        source: activeVersion.source,
        symbol,
        interval,
        bars: snapshot.bars,
        seriesMeta,
        scriptMeta: {
          id: scriptDetail.script.id,
          version: activeVersion.version,
        },
        parameters: baseParams.value,
        range,
        fetchedAt: snapshot.fetchedAt,
      });
      if (token !== jobTokenRef.current || !mountedRef.current) return;
      setReport(base);
      if (variantParams) {
        setRunning("variant");
        const variant = await getClient().runBacktest({
          kind: "backtest",
          source: activeVersion.source,
          symbol,
          interval,
          bars: snapshot.bars,
          seriesMeta,
          scriptMeta: {
            id: scriptDetail.script.id,
            version: activeVersion.version,
          },
          parameters: variantParams,
          range,
          fetchedAt: snapshot.fetchedAt,
        });
        if (token !== jobTokenRef.current || !mountedRef.current) return;
        setVariantReport(variant);
      }
      setOpenReport(null);
    } catch (err) {
      if (token !== jobTokenRef.current || !mountedRef.current) return;
      if (isAbortError(err))
        setNotice(
          "Berechnung abgebrochen. Letzter gültiger Bericht bleibt sichtbar.",
        );
      else if (err instanceof PineJobError) setError(err.pine);
      else setError({ message: errorMessage(err, "Backtest fehlgeschlagen.") });
    } finally {
      if (token === jobTokenRef.current && mountedRef.current)
        setRunning("idle");
    }
  }

  function cancel() {
    jobTokenRef.current++;
    clientRef.current?.cancel();
    setRunning("idle");
    setNotice(
      "Berechnung abgebrochen. Letzter gültiger Bericht bleibt sichtbar.",
    );
  }

  async function saveReport() {
    if (!report || saving) return;
    setSaving(true);
    setSaveMessage("");
    try {
      const response = (await pineBacktestsApi.save(report)) as {
        report: SavedBacktest;
        duplicate?: boolean;
      };
      if (!mountedRef.current) return;
      setSaveMessage(
        response.duplicate
          ? "Bericht mit identischer Prüfsumme bereits gespeichert."
          : `Bericht gespeichert (${response.report.id.slice(0, 8)}…).`,
      );
      await refreshSaved();
    } catch (err) {
      if (mountedRef.current)
        setSaveMessage(`Speichern fehlgeschlagen: ${errorMessage(err)}`);
    } finally {
      if (mountedRef.current) setSaving(false);
    }
  }

  async function openSaved(id: string) {
    setSavedError("");
    try {
      const response = await pineBacktestsApi.get(id);
      if (!mountedRef.current) return;
      setOpenReport(response.report);
      setVariantReport(null);
      setError(null);
      setNotice("");
    } catch (err) {
      if (mountedRef.current)
        setSavedError(
          errorMessage(err, "Bericht konnte nicht geöffnet werden."),
        );
    }
  }

  const shownReport: BacktestReport | SavedBacktest | null =
    openReport ?? report;
  const uniqueSaved = [
    ...new Map(saved.map((entry) => [entry.reportHash, entry])).values(),
  ];

  return (
    <div className="pine-module pine-backtest">
      <header className="pine-head pine-head-compact">
        <div>
          <h1>Backtests</h1>
          <p>
            Reproduzierbare Strategie-Läufe mit Datenstand, Prüfsumme, Gebühren
            und Slippage.
          </p>
        </div>
        <div className="pine-head-tags">
          <span className="pine-tag">Pine</span>
          <span className="pine-tag">Berechnung</span>
          <span className="pine-tag">Kein Lookahead</span>
        </div>
      </header>

      <div className="pine-bt-body">
        <section className="pine-panel pine-bt-result">
          <header className="pine-panel-head">
            <h2>
              {openReport ? "Gespeicherter Bericht" : "Ergebnisdashboard"}
            </h2>
            {shownReport && (
              <div className="pine-actions">
                <Button
                  onClick={() =>
                    downloadJson(
                      `tapebell-backtest-${shownReport.reportHash.slice(0, 12)}.json`,
                      shownReport,
                    )
                  }
                >
                  <Download />
                  Exportieren
                </Button>
                {!openReport && report && (
                  <Button onClick={() => void saveReport()} disabled={saving}>
                    <Save />
                    {saving ? "Speichert …" : "Bericht speichern"}
                  </Button>
                )}
              </div>
            )}
          </header>
          <div
            className={`pine-bt-scroll ${!shownReport && !error ? "pine-bt-scroll-empty" : ""}`}
          >
            {notice && (
              <div className="pine-banner" role="status">
                {notice}
              </div>
            )}
            {error && (
              <div className="pine-error-box" role="alert">
                <strong>Berechnung nicht möglich</strong>
                <span>{error.message}</span>
                {error.line !== undefined && (
                  <small>
                    Zeile {error.line}
                    {error.column !== undefined
                      ? `, Spalte ${error.column}`
                      : ""}
                  </small>
                )}
                {report && (
                  <small>Der letzte gültige Bericht bleibt erhalten.</small>
                )}
              </div>
            )}
            {saveMessage && <p className="pine-status">{saveMessage}</p>}
            {openReport && (
              <p className="pine-muted pine-small">
                Gespeichert{" "}
                {formatDateTime(openReport.createdAt * 1000, p.locale, p.zone)}{" "}
                · ID {openReport.id}
              </p>
            )}
            {!shownReport && !error && (
              <div className="pine-bt-empty">
                <div className="pine-empty">
                  <FlaskConical />
                  <p>{scriptError ? "Skripte konnten nicht geladen werden." : listState === "loading"
                    ? "Skripte werden geladen …" : listState === "ready"
                    ? "Noch kein Bericht. Wähle rechts eine Strategie, prüfe Zeitraum und Parameter und starte den Backtest."
                    : listState === "indicators" ? "Nur Indikatoren vorhanden. Für einen Backtest brauchst du ein strategy()-Skript."
                    : "Noch keine Strategie gespeichert."}</p>
                </div>
                <div className="pine-bt-empty-grid" aria-hidden="true">
                  <div>
                    <span>KPIs</span>
                    <strong>—</strong>
                  </div>
                  <div>
                    <span>Equity / Drawdown</span>
                    <strong>—</strong>
                  </div>
                  <div>
                    <span>Parameter</span>
                    <strong>—</strong>
                  </div>
                  <div>
                    <span>Trades</span>
                    <strong>—</strong>
                  </div>
                </div>
              </div>
            )}
            {shownReport && (
              <>
                <div className="pine-preview-head">
                  <strong>
                    {shownReport.script.title ||
                      scriptDetail?.script.name ||
                      "Strategie"}
                  </strong>
                  <span className="pine-tag">deterministisch</span>
                  <span className="pine-tag">
                    {shownReport.result.trades.length} Trades
                  </span>
                  {shownReport.result.warnings.length > 0 && (
                    <span className="pine-tag pine-tag-warn">
                      {shownReport.result.warnings.length} Warnungen
                    </span>
                  )}
                </div>
                <div className="pine-bt-kpis">
                  <MetricGrid
                    summary={shownReport.result.summary}
                    locale={p.locale}
                  />
                </div>
                <div className="pine-bt-mid">
                  <section className="pine-bt-chart-block">
                    <h3 className="pine-subhead">Equity &amp; Drawdown</h3>
                    <EquityDrawdown
                      summary={shownReport.result.summary}
                      trades={shownReport.result.trades}
                      locale={p.locale}
                      zone={p.zone}
                    />
                  </section>
                  <section className="pine-bt-param-block">
                    <h3 className="pine-subhead">Parameter &amp; Datenstand</h3>
                    <ReportMeta
                      report={shownReport}
                      locale={p.locale}
                      zone={p.zone}
                    />
                  </section>
                </div>
                {variantReport && (
                  <section className="pine-bt-compare">
                    <h3 className="pine-subhead">
                      Parametervergleich (Variante minus Basis)
                    </h3>
                    <CompareTable
                      base={shownReport}
                      variant={variantReport}
                      locale={p.locale}
                    />
                    <p className="pine-muted pine-small">
                      Variante: Gebühr{" "}
                      {commissionLabel(variantReport.parameters.commissionType)}{" "}
                      {formatNumber(
                        variantReport.parameters.commissionValue,
                        4,
                        p.locale,
                      )}{" "}
                      · Slippage {variantReport.parameters.slippageTicks} Ticks
                      · Ausführung{" "}
                      {executionLabel(variantReport.parameters.executionModel)}{" "}
                      · Prüfsumme{" "}
                      <code>{variantReport.reportHash.slice(0, 16)}…</code> ·{" "}
                      <button
                        type="button"
                        className="pine-link-button"
                        onClick={() =>
                          downloadJson(
                            `tapebell-backtest-variante-${variantReport.reportHash.slice(0, 12)}.json`,
                            variantReport,
                          )
                        }
                      >
                        Variante exportieren
                      </button>
                    </p>
                  </section>
                )}
                <section className="pine-bt-trades">
                  <h3 className="pine-subhead">Trades</h3>
                  <TradeTable
                    trades={shownReport.result.trades}
                    locale={p.locale}
                    zone={p.zone}
                  />
                </section>
                {shownReport.result.warnings.length > 0 && (
                  <div className="pine-warning-box">
                    <strong>Warnungen der Engine</strong>
                    <ul>
                      {shownReport.result.warnings
                        .slice(0, 10)
                        .map((warning, index) => (
                          <li key={`${warning.bar}-${index}`}>
                            Bar {warning.bar}: {warning.message}
                          </li>
                        ))}
                    </ul>
                  </div>
                )}
                <details className="pine-notes-box pine-bt-notes">
                  <summary>Reproduzierbarkeit &amp; Grenzen</summary>
                  <ul className="pine-notes">
                    <li>
                      Die Berichtsprüfsumme umfasst Engine-Versionen,
                      Skript-Prüfsumme, Daten-Prüfsumme, Parameter und Ergebnis
                      – nicht den Abrufzeitpunkt.
                    </li>
                    <li>
                      request.security erhält nur Bars, deren
                      Näherungsschlusszeit vor dem Simulationszeitpunkt liegt.
                    </li>
                    <li>
                      Börsenkalender, Feiertage und verkürzte Handelstage sind
                      nicht Teil der Marktantwort; Schlusszeiten sind
                      Näherungen.
                    </li>
                    <li>
                      Gebühren und Slippage werden über
                      Pine-Strategieeigenschaften gesetzt.
                    </li>
                    <li>
                      Gespeicherte Berichte werden nicht automatisch neu
                      gerechnet.
                    </li>
                  </ul>
                </details>
              </>
            )}
          </div>
        </section>

        <aside className="pine-panel pine-bt-side">
          <div className="pine-bt-config">
            <header className="pine-panel-head">
              <h2>Lauf konfigurieren</h2>
            </header>
            {scriptError && (
              <div className="pine-error-box" role="alert">
                {scriptError}
                <Button onClick={() => {
                  setScriptError("");
                  setListState("loading");
                  retryList(n => n + 1);
                }}>Erneut versuchen</Button>
              </div>
            )}
            {!scriptError && (listState === "empty" || listState === "indicators") && (
              <Button onClick={() => go("D18")}>Strategie im Pine Studio erstellen</Button>
            )}
            <label className="pine-field">
              <span>Strategieskript</span>
              <select
                value={selectedId}
                onChange={(event) => void loadScript(event.target.value)}
                disabled={busy || !scripts.length}
                aria-label="Strategieskript"
              >
                {!scripts.length && <option value="">Keine Strategie</option>}
                {scripts.map((entry) => (
                  <option key={entry.id} value={entry.id}>
                    {entry.name} (
                    {entry.kind === "strategy" ? "Strategie" : "Indikator"})
                    {entry.archived ? " · archiviert" : ""}
                  </option>
                ))}
              </select>
            </label>
            {selectedId && !scriptDetail && !scriptError && <p role="status">Strategie wird geladen …</p>}
            {scriptDetail && (
              <label className="pine-field">
                <span>Version</span>
                <select
                  value={selectedVersion}
                  onChange={(event) =>
                    setSelectedVersion(Number(event.target.value))
                  }
                  disabled={busy}
                  aria-label="Skriptversion"
                >
                  {scriptDetail.versions.map((version) => (
                    <option key={version.version} value={version.version}>
                      V{version.version}
                      {version.active ? " (aktiv)" : ""} ·{" "}
                      {version.hash.slice(0, 10)}…
                    </option>
                  ))}
                </select>
              </label>
            )}
            <div className="pine-field-row">
              <label className="pine-field pine-grow">
                <span>Symbol</span>
                <input
                  list="pine-bt-symbols"
                  value={symbol}
                  onChange={(event) =>
                    setSymbol(event.target.value.trim().toUpperCase())
                  }
                  disabled={busy}
                  aria-label="Symbol"
                />
                <datalist id="pine-bt-symbols">
                  {[
                    ...new Set([activeSymbol, ...p.watchlist].filter(Boolean)),
                  ].map((entry) => (
                    <option key={entry} value={entry} />
                  ))}
                </datalist>
              </label>
              <label className="pine-field">
                <span>Intervall</span>
                <select
                  value={interval}
                  onChange={(event) => setInterval(event.target.value)}
                  disabled={busy}
                  aria-label="Intervall"
                >
                  {INTERVAL_OPTIONS.map((option) => (
                    <option key={option} value={option}>
                      {intervalLabel(option)}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <div className="pine-field-row">
              <label className="pine-field pine-grow">
                <span>Von (UTC, optional)</span>
                <input
                  type="date"
                  value={fromDate}
                  onChange={(event) => setFromDate(event.target.value)}
                  disabled={busy}
                />
              </label>
              <label className="pine-field pine-grow">
                <span>Bis (UTC, optional)</span>
                <input
                  type="date"
                  value={toDate}
                  onChange={(event) => setToDate(event.target.value)}
                  disabled={busy}
                />
              </label>
            </div>
            <p className="pine-muted pine-small">
              {barsLoading
                ? "Marktdaten werden geladen …"
                : barsError
                  ? barsError
                  : barsData
                    ? `${selectedBars} von ${barsData.bars.length} geladenen Bars im Zeitraum · ${barsData.feed} · ${barsData.currency} · geladen ${formatDateTime(barsData.fetchedAt, p.locale, p.zone)}`
                    : "Keine Marktdaten geladen."}
              {rangeInvalid ? " · Zeitraum ungültig: Von liegt nach Bis." : ""}
            </p>

            <h3 className="pine-subhead">Parameter Basis</h3>
            <ParamFields
              form={baseForm}
              onChange={setBaseForm}
              disabled={busy}
              prefix="basis"
            />
            <label className="pine-check">
              <input
                type="checkbox"
                checked={compare}
                onChange={(event) => setCompare(event.target.checked)}
                disabled={busy}
              />
              <span>Parametervergleich mit Variante rechnen</span>
            </label>
            {compare && (
              <div className="pine-variant-box">
                <h3 className="pine-subhead">Parameter Variante</h3>
                <ParamFields
                  form={variantForm}
                  onChange={setVariantForm}
                  disabled={busy}
                  prefix="variante"
                />
              </div>
            )}
            <div className="pine-actions pine-actions-wrap pine-run-actions">
              <Button
                onClick={() => void run()}
                disabled={busy || !scriptDetail || !barsData || !activeVersion}
                className="primary"
              >
                <Play />
                {running === "base"
                  ? "Basis rechnet …"
                  : running === "variant"
                    ? "Variante rechnet …"
                    : compare
                      ? "Vergleich rechnen"
                      : "Backtest starten"}
              </Button>
              <Button onClick={cancel} disabled={!busy} className="danger">
                <CircleStop />
                Abbrechen
              </Button>
            </div>
            <p className="pine-muted pine-small">
              Gleiche Bars, Skript und Parameter ergeben dieselbe
              Berichtsprüfsumme; Details unter „Reproduzierbarkeit &amp;
              Grenzen“.
            </p>
          </div>
          <section className="pine-bt-saved">
            <header className="pine-panel-head">
              <h2>Gespeicherte Berichte</h2>
              <Button
                onClick={() => void refreshSaved()}
                title="Liste neu laden"
              >
                <RefreshCw />
                Neu laden
              </Button>
            </header>
            {savedError && (
              <div className="pine-error-box" role="alert">
                {savedError}
              </div>
            )}
            <div className="pine-saved-list">
              {!uniqueSaved.length && !savedError && (
                <p className="pine-muted">
                  Noch keine gespeicherten Berichte. „Bericht speichern“ sichert
                  ihn im Profil.
                </p>
              )}
              {uniqueSaved.map((entry) => (
                <button
                  key={entry.id}
                  type="button"
                  className={`pine-saved-item ${openReport?.id === entry.id ? "pine-selected" : ""}`}
                  onClick={() => void openSaved(entry.id)}
                >
                  <strong>
                    {entry.symbol} · {intervalLabel(entry.interval)} · V
                    {entry.scriptVersion}
                  </strong>
                  <span>
                    {formatDateTime(entry.createdAt * 1000, p.locale, p.zone)}
                  </span>
                  <span>
                    Netto {formatNumber(entry.netProfit, 2, p.locale)} ·
                    Prüfsumme {entry.reportHash.slice(0, 10)}…
                  </span>
                </button>
              ))}
            </div>
            <p className="pine-muted pine-small">
              Gespeicherte Berichte werden im Profil abgelegt und nicht
              automatisch neu gerechnet.
            </p>
          </section>
        </aside>
      </div>
    </div>
  );
}

function seriesMetaReady(data: { feed: string; currency: string }): boolean {
  return Boolean(data.feed && data.currency);
}

function ParamFields({
  form,
  onChange,
  disabled,
  prefix,
}: {
  form: ParamForm;
  onChange: (form: ParamForm) => void;
  disabled: boolean;
  prefix: string;
}) {
  const patch = (change: Partial<ParamForm>) =>
    onChange({ ...form, ...change });
  const parsedInputs = parseInputsJson(form.inputsJson);
  const inputCount = parsedInputs.ok
    ? Object.keys(parsedInputs.value).length
    : 0;
  return (
    <div className="pine-param-grid">
      <label className="pine-field">
        <span>Startkapital</span>
        <input
          type="number"
          min="0"
          step="any"
          value={form.initialCapital}
          onChange={(event) => patch({ initialCapital: event.target.value })}
          disabled={disabled}
          aria-label={`${prefix} Startkapital`}
        />
      </label>
      <label className="pine-field">
        <span>Gebührentyp</span>
        <select
          value={form.commissionType}
          onChange={(event) =>
            patch({ commissionType: event.target.value as CommissionType })
          }
          disabled={disabled}
          aria-label={`${prefix} Gebührentyp`}
          title="Prozent vom Ordervolumen, Bargeld je Order oder Bargeld je Kontrakt"
        >
          <option value="percent" title="Prozent vom Ordervolumen (percent)">
            Prozent
          </option>
          <option value="cash_per_order">Bargeld je Order</option>
          <option value="cash_per_contract">Bargeld je Kontrakt</option>
        </select>
      </label>
      <label className="pine-field">
        <span>Gebührenwert</span>
        <input
          type="number"
          min="0"
          step="any"
          value={form.commissionValue}
          onChange={(event) => patch({ commissionValue: event.target.value })}
          disabled={disabled}
          aria-label={`${prefix} Gebührenwert`}
        />
      </label>
      <label className="pine-field">
        <span>Slippage (Ticks)</span>
        <input
          type="number"
          min="0"
          step="1"
          value={form.slippageTicks}
          onChange={(event) => patch({ slippageTicks: event.target.value })}
          disabled={disabled}
          aria-label={`${prefix} Slippage Ticks`}
        />
      </label>
      <label className="pine-field pine-span-2">
        <span>Ausführungsmodell</span>
        <select
          value={form.executionModel}
          onChange={(event) =>
            patch({ executionModel: event.target.value as ExecutionModel })
          }
          disabled={disabled}
          aria-label={`${prefix} Ausführungsmodell`}
        >
          <option value="next_open">Eröffnung der nächsten Bar</option>
          <option value="signal_close">
            Schlusskurs des Signals (process_orders_on_close)
          </option>
        </select>
      </label>
      <label className="pine-field pine-span-2">
        <span>Eingabewerte (optional, JSON)</span>
        <textarea
          value={form.inputsJson}
          onChange={(event) => patch({ inputsJson: event.target.value })}
          disabled={disabled}
          rows={3}
          spellCheck={false}
          placeholder='{"Schnelle Laenge": 10}'
          aria-label={`${prefix} Eingabewerte`}
          aria-invalid={!parsedInputs.ok}
        />
        <small
          className={`pine-field-hint ${!parsedInputs.ok ? "pine-error-inline" : ""}`}
        >
          {!parsedInputs.ok
            ? parsedInputs.error
            : inputCount > 0
              ? `${inputCount} Override(s) gültig – Beispiel: {"Schnelle Laenge": 10}`
              : 'Leer oder {} = Standardwerte. Beispiel: {"Schnelle Laenge": 10}'}
        </small>
      </label>
    </div>
  );
}
