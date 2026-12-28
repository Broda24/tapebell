import { useEffect, useRef, useState } from "react";
import * as echarts from "echarts";
import type { EChartsOption } from "echarts";
import { Vela } from "@luxalgo/vela";
import type { Bar } from "../feature";
import { messageOf } from "./format";

export const CHART_COLORS = {
  background: "#151619",
  field: "#1c1d20",
  line: "#2a2b30",
  text: "#f0f1f4",
  muted: "#a1a3ad",
  accent: "#86acff",
  up: "#65dabc",
  down: "#ff7b87",
  warn: "#f2c14e",
};

export function EChart({
  option,
  height = 260,
  ariaLabel,
}: {
  option: EChartsOption;
  height?: number;
  ariaLabel: string;
}) {
  const host = useRef<HTMLDivElement>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const el = host.current;
    if (!el) return;
    let chart: echarts.ECharts | null = null;
    try {
      chart = echarts.init(el, undefined, { renderer: "canvas" });
      chart.setOption(option, { notMerge: true });
      setFailed(false);
    } catch {
      setFailed(true);
      return;
    }
    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      observer = new ResizeObserver(() => chart?.resize());
      observer.observe(el);
    }
    return () => {
      observer?.disconnect();
      chart?.dispose();
    };
  }, [option]);

  if (failed) {
    return (
      <div className="insights-chart-fallback" role="alert" style={{ height }}>
        Diagramm konnte nicht gezeichnet werden. Die Tabellenwerte bleiben
        verfügbar.
      </div>
    );
  }
  return (
    <div
      ref={host}
      className="insights-echart"
      style={{ height }}
      role="img"
      aria-label={ariaLabel}
    />
  );
}

export function Sparkline({
  values,
  width = 84,
  height = 24,
  label = "Kursverlauf",
}: {
  values: number[] | null | undefined;
  width?: number;
  height?: number;
  label?: string;
}) {
  if (!values || values.length < 2) {
    return (
      <span className="insights-spark-empty" aria-label="Keine Verlaufsdaten">
        —
      </span>
    );
  }
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min || 1;
  const pad = 2;
  const points = values
    .map((value, index) => {
      const x = pad + (index / (values.length - 1)) * (width - pad * 2);
      const y = height - pad - ((value - min) / span) * (height - pad * 2);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(" ");
  const up = values[values.length - 1] >= values[0];
  return (
    <svg
      className={`insights-spark ${up ? "insights-spark-up" : "insights-spark-down"}`}
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      role="img"
      aria-label={`${label}: ${values.length} Schlusskurse, ${up ? "steigend" : "fallend"}`}
    >
      <polyline
        points={points}
        fill="none"
        strokeWidth="1.6"
        strokeLinejoin="round"
        strokeLinecap="round"
      />
    </svg>
  );
}

const VELA_THEME = {
  background: CHART_COLORS.background,
  textColor: CHART_COLORS.muted,
  gridColor: CHART_COLORS.line,
  borderColor: "#34353b",
  upColor: CHART_COLORS.up,
  downColor: CHART_COLORS.down,
  fontFamily: '"Inter Variable", sans-serif',
};

function applyEventMark(
  chart: Vela,
  mark: { time: number | null; label: string | null } | null,
) {
  try {
    chart.marks.clear();
    if (!mark || mark.time === null || !Number.isFinite(mark.time)) return;
    const label = mark.label?.trim() || "Ereignis";
    chart.marks.defineGroup({ id: "insights-event", label: "Ereignis" });
    chart.marks.add({
      id: `insights-event-${mark.time}`,
      time: mark.time,
      title: label,
      tooltip: label,
      group: "insights-event",
      glyph: { shape: "pin", color: CHART_COLORS.accent, letter: "!" },
      content: { text: label },
    });
  } catch {
    // Marks are an enhancement; the candles stay usable if the renderer lacks marks.
  }
}

/**
 * Original Vela chart fed with bars from the shared market route. The chart is
 * recreated for a new symbol/timeframe/locale and uses setMarket for data
 * refreshes, keeping drawings-free dashboard state simple and deterministic.
 */
export function VelaChart({
  symbol,
  bars,
  interval,
  locale,
  clock24,
  markTime = null,
  markLabel = null,
}: {
  symbol: string;
  bars: Bar[];
  interval: string;
  locale: string;
  clock24: boolean;
  markTime?: number | null;
  markLabel?: string | null;
}) {
  const host = useRef<HTMLDivElement>(null);
  const chartRef = useRef<Vela | null>(null);
  const barsRef = useRef(bars);
  const markRef = useRef<{ time: number | null; label: string | null } | null>(
    null,
  );
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  barsRef.current = bars;
  markRef.current = { time: markTime, label: markLabel };

  useEffect(() => {
    const el = host.current;
    if (!el) return;
    let cancelled = false;
    let chart: Vela | null = null;
    let observer: ResizeObserver | null = null;
    setReady(false);
    setError(null);
    try {
      chart = new Vela(el, {
        data: barsRef.current,
        symbol,
        timeframe: interval,
        theme: VELA_THEME,
        locale,
        hourCycle: clock24 ? "h23" : "h12",
        live: false,
        drawings: false,
        height: "100%",
        nativeBackend: "auto",
        animations: { intro: false },
      });
      chartRef.current = chart;
      const created = chart;
      created
        .ready()
        .then(() => {
          if (cancelled) return;
          setReady(true);
          applyEventMark(created, markRef.current);
        })
        .catch((caught: unknown) => {
          if (cancelled) return;
          setError(messageOf(caught));
        });
      if (typeof ResizeObserver !== "undefined") {
        observer = new ResizeObserver(() => {
          try {
            created.resize();
          } catch {
            // Resize before first paint is harmless.
          }
        });
        observer.observe(el);
      }
    } catch (caught) {
      setError(messageOf(caught));
    }
    return () => {
      cancelled = true;
      observer?.disconnect();
      try {
        chart?.destroy();
      } catch {
        // Disposal is best effort during unmount.
      }
      if (chartRef.current === chart) chartRef.current = null;
    };
  }, [symbol, interval, locale, clock24]);

  useEffect(() => {
    const chart = chartRef.current;
    if (!chart || !ready) return;
    let cancelled = false;
    try {
      chart
        .setMarket({ data: bars, timeframe: interval, force: true })
        .then(() => {
          if (cancelled) return;
          applyEventMark(chart, markRef.current);
          setError(null);
        })
        .catch((caught: unknown) => {
          if (!cancelled) setError(messageOf(caught));
        });
    } catch (caught) {
      setError(messageOf(caught));
    }
    return () => {
      cancelled = true;
    };
  }, [bars, interval, ready]);

  useEffect(() => {
    const chart = chartRef.current;
    if (!chart || !ready) return;
    applyEventMark(chart, { time: markTime, label: markLabel });
  }, [markTime, markLabel, ready]);

  return (
    <div className="insights-vela-wrap">
      <div ref={host} className="insights-vela-host" />
      {!ready && !error && (
        <div className="insights-vela-overlay" role="status">
          Vela-Chart wird vorbereitet …
        </div>
      )}
      {error && (
        <div className="insights-vela-overlay insights-vela-error" role="alert">
          Vela-Chart nicht verfügbar: {error}. Der Kurs bleibt in der Watchlist
          sichtbar; D01 bleibt erreichbar.
        </div>
      )}
    </div>
  );
}
