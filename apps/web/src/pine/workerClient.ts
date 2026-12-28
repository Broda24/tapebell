import type { BacktestReport, PineError } from "./types";
import type {
  DebugResult,
  EngineRequest,
  EngineResponse,
  ProfileResult,
} from "./workerProtocol";

export class PineJobError extends Error {
  readonly pine: PineError;

  constructor(pine: PineError) {
    super(pine.message);
    this.name = "PineJobError";
    this.pine = pine;
  }
}

export function isAbortError(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error.name === "AbortError" || error.message === "Berechnung abgebrochen.")
  );
}

interface Pending {
  resolve: (value: unknown) => void;
  reject: (reason: unknown) => void;
  kind: EngineRequest["kind"];
}

type RequestInput =
  | Omit<Extract<EngineRequest, { kind: "backtest" }>, "id">
  | Omit<Extract<EngineRequest, { kind: "debug" }>, "id">
  | Omit<Extract<EngineRequest, { kind: "profile" }>, "id">;

/**
 * Steuert den PineTS-Rechen-Worker für Backtests, Debugger und Profiler.
 * cancel() beendet den Worker hart; eine laufende Berechnung kann so nicht
 * weiterrechnen und die Oberfläche bleibt bedienbar.
 */
export class PineEngineClient {
  private worker: Worker | null = null;
  private sequence = 0;
  private readonly pending = new Map<string, Pending>();
  private disposed = false;

  private spawn(): Worker {
    if (!this.worker) {
      const worker = new Worker(
        new URL("./engine.worker.ts", import.meta.url),
        {
          type: "module",
          name: "tapebell-pine-engine",
        },
      );
      worker.onmessage = (event: MessageEvent<EngineResponse>) =>
        this.onMessage(event.data);
      worker.onerror = () =>
        this.failAll(new Error("Rechen-Worker ist abgestürzt."));
      this.worker = worker;
    }
    return this.worker;
  }

  private onMessage(response: EngineResponse): void {
    const entry = this.pending.get(response.id);
    if (!entry) return;
    this.pending.delete(response.id);
    if (response.ok) {
      entry.resolve(response.result);
    } else {
      entry.reject(new PineJobError(response.error));
    }
  }

  private failAll(reason: unknown): void {
    const entries = [...this.pending.values()];
    this.pending.clear();
    this.worker?.terminate();
    this.worker = null;
    for (const entry of entries) entry.reject(reason);
  }

  private request<T>(input: RequestInput): Promise<T> {
    if (this.disposed)
      return Promise.reject(new Error("Pine-Rechenclient wurde beendet."));
    const worker = this.spawn();
    const id = `pine-${Date.now()}-${++this.sequence}`;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, {
        resolve: resolve as (value: unknown) => void,
        reject,
        kind: input.kind,
      });
      try {
        worker.postMessage({ ...input, id } as EngineRequest);
      } catch {
        this.pending.delete(id);
        reject(
          new Error(
            "Anfrage konnte nicht an den Rechen-Worker gesendet werden.",
          ),
        );
      }
    });
  }

  runBacktest(
    input: Omit<Extract<EngineRequest, { kind: "backtest" }>, "id">,
  ): Promise<BacktestReport> {
    return this.request<BacktestReport>(input);
  }

  runDebug(
    input: Omit<Extract<EngineRequest, { kind: "debug" }>, "id">,
  ): Promise<DebugResult> {
    return this.request<DebugResult>(input);
  }

  runProfile(
    input: Omit<Extract<EngineRequest, { kind: "profile" }>, "id">,
  ): Promise<ProfileResult> {
    return this.request<ProfileResult>(input);
  }

  cancel(): void {
    const error = new Error("Berechnung abgebrochen.");
    error.name = "AbortError";
    this.failAll(error);
  }

  dispose(): void {
    this.disposed = true;
    const error = new Error("Berechnung abgebrochen.");
    error.name = "AbortError";
    this.failAll(error);
  }
}
