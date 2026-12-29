import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from "react";
import {
  Vela,
  type InputSchema,
  type ReplayBounds,
  type ReplayState,
  type ScriptRun,
  type ScriptRunResult,
} from "@luxalgo/vela";
import type { PineWorkerEngine } from "@luxalgo/vela-pinets";
import { createVelaPineEngine } from "./velaWorker";
import {
  PINETS_VERSION,
  VELA_PINETS_VERSION,
  VELA_VERSION,
  errorMessage,
  formatDateTime,
  intervalLabel,
  parsePineError,
  type InputValues,
  type PineError,
} from "./types";
import { velaLocale } from "./pineLocale";
import {
  TAPE_PROVIDER,
  TapebellProvider,
  toApiInterval,
  type FeedStatus,
} from "./provider";

export interface AppliedMeta {
  id: string;
  source: string;
  inputs: InputValues;
  props: InputValues;
  inputSchema: readonly InputSchema[];
}

export interface ApplyResult {
  ok: boolean;
  error?: PineError;
  run?: ScriptRun | null;
}

export interface PineChartHandle {
  apply(
    source: string,
    inputs?: InputValues,
    props?: InputValues,
  ): Promise<ApplyResult>;
  removeScript(): void;
  getChart(): Vela | null;
  getProvider(): TapebellProvider | null;
  replayState(): ReplayState | null;
  replayBounds(): ReplayBounds | null;
}

interface PineChartProps {
  symbol: string;
  interval: string;
  locale: string;
  zone: string;
  /** Optional: tatsächlich geladene Bars der umgebenden Ansicht (z. B. Debugger). */
  availableBars?: number;
  onRun?: (run: ScriptRun, meta: AppliedMeta) => void;
  onFeedStatus?: (status: FeedStatus) => void;
  className?: string;
}

export const PineChart = forwardRef<PineChartHandle, PineChartProps>(
  function PineChart(
    {
      symbol,
      interval,
      locale,
      zone,
      availableBars,
      onRun,
      onFeedStatus,
      className,
    },
    ref,
  ) {
    const canvasRef = useRef<HTMLDivElement>(null);
    const chartRef = useRef<Vela | null>(null);
    const engineRef = useRef<PineWorkerEngine | null>(null);
    const providerRef = useRef<TapebellProvider | null>(null);
    const onRunRef = useRef(onRun);
    const onFeedStatusRef = useRef(onFeedStatus);
    const symbolRef = useRef(symbol);
    const intervalRef = useRef(interval);
    const marketRef = useRef("");
    const counterRef = useRef(0);
    const activeMetaRef = useRef<AppliedMeta | null>(null);
    const activeResultRef = useRef<ScriptRunResult | null>(null);
    const metaMapRef = useRef(new Map<string, AppliedMeta>());
    const resultsRef = useRef(new Map<string, ScriptRunResult>());
    const mountedRef = useRef(true);

    const [feedStatus, setFeedStatus] = useState<FeedStatus | null>(null);
    const [chartError, setChartError] = useState("");
    const [ready, setReady] = useState(false);

    onRunRef.current = onRun;
    onFeedStatusRef.current = onFeedStatus;
    symbolRef.current = symbol;
    intervalRef.current = interval;

    useEffect(() => {
      mountedRef.current = true;
      const canvas = canvasRef.current;
      if (!canvas) return;
      const provider = new TapebellProvider();
      const engine = createVelaPineEngine();
      const initialSymbol = `${TAPE_PROVIDER}:${symbolRef.current}`;
      const initialInterval = intervalRef.current;
      let chart: Vela;
      try {
        chart = new Vela(canvas, {
          symbol: initialSymbol,
          timeframe: initialInterval,
          bars: 1500,
          live: false,
          drawings: false,
          theme: "dark",
          defaultLanguage: "pine",
          locale: velaLocale(locale),
        });
      } catch (error) {
        setChartError(
          errorMessage(error, "Chart konnte nicht gestartet werden."),
        );
        engine.terminate();
        return;
      }
      chartRef.current = chart;
      engineRef.current = engine;
      providerRef.current = provider;
      marketRef.current = `${initialSymbol}|${initialInterval}`;
      chart.registerEngine("pine", engine);
      const unsubscribeRun = chart.on("script:run", (run) => {
        const meta = metaMapRef.current.get(run.id);
        if (meta) onRunRef.current?.(run, meta);
      });
      const unsubscribeFeed = provider.onStatus((status) => {
        if (
          status.ticker !== symbolRef.current ||
          status.interval !== toApiInterval(intervalRef.current)
        )
          return;
        setFeedStatus(status);
        onFeedStatusRef.current?.(status);
      });
      chart.data.registerProvider(TAPE_PROVIDER, provider);
      void chart
        .ready()
        .then(() => {
          if (mountedRef.current) setReady(true);
        })
        .catch((error: unknown) => {
          if (mountedRef.current)
            setChartError(
              errorMessage(error, "Chart konnte nicht geladen werden."),
            );
        });

      return () => {
        mountedRef.current = false;
        unsubscribeRun();
        unsubscribeFeed();
        for (const result of resultsRef.current.values()) {
          try {
            result.remove();
          } catch {
            // Chart wird ohnehin verworfen.
          }
        }
        resultsRef.current.clear();
        metaMapRef.current.clear();
        activeMetaRef.current = null;
        activeResultRef.current = null;
        chartRef.current = null;
        providerRef.current = null;
        engineRef.current = null;
        try {
          chart.destroy();
        } catch {
          // Bereits zerstört.
        }
        engine.terminate();
      };
    }, []);

    useEffect(() => {
      chartRef.current?.setLocale(velaLocale(locale));
    }, [locale]);

    useEffect(() => {
      const chart = chartRef.current;
      const targetSymbol = `${TAPE_PROVIDER}:${symbol}`;
      const key = `${targetSymbol}|${interval}`;
      if (!chart || marketRef.current === key) return;
      marketRef.current = key;
      setFeedStatus(null);
      setChartError("");
      void chart
        .setMarket({ symbol: targetSymbol, timeframe: interval })
        .catch((error: unknown) => {
          if (mountedRef.current)
            setChartError(errorMessage(error, "Marktwechsel fehlgeschlagen."));
        });
    }, [symbol, interval]);

    useImperativeHandle(
      ref,
      () => ({
        async apply(source, inputs = {}, props = {}): Promise<ApplyResult> {
          const chart = chartRef.current;
          if (!chart)
            return {
              ok: false,
              error: { message: "Chart ist noch nicht bereit." },
            };
          const id = `pine-preview-${Date.now()}-${++counterRef.current}`;
          const meta: AppliedMeta = {
            id,
            source,
            inputs,
            props,
            inputSchema: [],
          };
          metaMapRef.current.set(id, meta);
          let result: ScriptRunResult;
          let timer: ReturnType<typeof setTimeout> | null = null;
          const runPromise = chart.runScript(source, { id, inputs, props });
          try {
            const timeout = new Promise<never>((_, reject) => {
              timer = setTimeout(
                () =>
                  reject(
                    new Error(
                      "Zeitüberschreitung: Marktdaten oder PineTS antworten nicht.",
                    ),
                  ),
                20_000,
              );
            });
            result = await Promise.race([runPromise, timeout]);
          } catch (error) {
            metaMapRef.current.delete(id);
            void runPromise
              .then((late) => {
                if (late.ok) {
                  metaMapRef.current.delete(id);
                  try {
                    late.remove();
                  } catch {
                    // Chart wurde inzwischen verworfen.
                  }
                }
              })
              .catch(() => undefined);
            return { ok: false, error: parsePineError(error, source) };
          } finally {
            if (timer) clearTimeout(timer);
          }
          if (!result.ok || !result.run) {
            metaMapRef.current.delete(id);
            return {
              ok: false,
              error: parsePineError(
                result.error ?? "Pine-Skript fehlgeschlagen.",
                source,
              ),
            };
          }
          const previousResult = activeResultRef.current;
          const previousMeta = activeMetaRef.current;
          if (previousMeta && previousMeta.id !== id) {
            metaMapRef.current.delete(previousMeta.id);
            resultsRef.current.delete(previousMeta.id);
            try {
              previousResult?.remove();
            } catch {
              // Bereits entfernt.
            }
          }
          const handle = chart.indicators().find((entry) => entry.id === id);
          if (handle) meta.inputSchema = [...handle.inputs];
          activeMetaRef.current = meta;
          activeResultRef.current = result;
          resultsRef.current.set(id, result);
          onRunRef.current?.(result.run, meta);
          return { ok: true, run: result.run };
        },
        removeScript(): void {
          const active = activeMetaRef.current;
          if (active) {
            metaMapRef.current.delete(active.id);
            resultsRef.current.delete(active.id);
          }
          try {
            activeResultRef.current?.remove();
          } catch {
            // Bereits entfernt.
          }
          activeMetaRef.current = null;
          activeResultRef.current = null;
        },
        getChart(): Vela | null {
          return chartRef.current;
        },
        getProvider(): TapebellProvider | null {
          return providerRef.current;
        },
        replayState(): ReplayState | null {
          return chartRef.current ? chartRef.current.replay.state : null;
        },
        replayBounds(): ReplayBounds | null {
          return chartRef.current ? chartRef.current.replay.bounds : null;
        },
      }),
      [],
    );

    const series = feedStatus?.series;
    const overlayMessage =
      chartError ||
      (feedStatus?.state === "error"
        ? (feedStatus.message ?? "Marktdaten nicht verfügbar.")
        : "") ||
      (feedStatus?.state === "ready" && series && series.bars.length === 0
        ? "Die Markt-API lieferte keine Bars."
        : "");
    const showOverlay =
      Boolean(overlayMessage) ||
      !ready ||
      feedStatus?.state === "loading" ||
      (!series && !feedStatus);

    return (
      <div className={`pine-chart ${className ?? ""}`}>
        <div className="pine-chart-stage">
          <div ref={canvasRef} className="pine-chart-canvas" />
          {showOverlay && (
            <div
              className="pine-chart-note"
              role={overlayMessage ? "alert" : "status"}
            >
              {overlayMessage ? (
                <>
                  <strong>Keine Marktdaten</strong>
                  <span>{overlayMessage} Es werden keine Kurse erfunden.</span>
                </>
              ) : (
                <span>Marktdaten werden geladen …</span>
              )}
            </div>
          )}
        </div>
        <div className="pine-chart-foot">
          <span>
            Chart: Vela {VELA_VERSION} · Vela-PineTS {VELA_PINETS_VERSION} ·
            PineTS {PINETS_VERSION}
          </span>
          {series ? (
            <>
              <span>
                {series.symbol} · {series.feed} · {series.currency}
              </span>
              <span>
                {series.delayed
                  ? "Feed als verzögert markiert"
                  : "Feed nicht als verzögert markiert"}
              </span>
              <span>
                {availableBars && availableBars > series.bars.length
                  ? `Vorschau: ${series.bars.length} Bars (von ${availableBars} geladen)`
                  : `${series.bars.length} Bars`}{" "}
                · letzte{" "}
                {formatDateTime(
                  series.bars[series.bars.length - 1]?.time,
                  locale,
                  zone,
                )}
              </span>
            </>
          ) : (
            <span>Keine Marktmetadaten geladen</span>
          )}
          <span>{intervalLabel(interval)}</span>
        </div>
      </div>
    );
  },
);
