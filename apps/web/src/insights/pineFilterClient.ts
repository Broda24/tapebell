import type {
  PineFilterSymbolInput,
  PineFilterWorkerRequest,
  PineFilterWorkerResponse,
} from "./pineFilterProtocol";
import type { ScreenerOperator } from "./types";

type Pending = {
  id: string;
  resolve: (response: PineFilterWorkerResponse) => void;
  reject: (reason: unknown) => void;
  timer: ReturnType<typeof setTimeout>;
  cleanup: () => void;
};

function abortError(message: string): Error {
  const error = new Error(message);
  error.name = "AbortError";
  return error;
}

export type PineFilterRunInput = {
  source: string;
  plot: string | null;
  operator: ScreenerOperator;
  value: number;
  symbols: PineFilterSymbolInput[];
};

/**
 * Client for the dedicated PineTS screener worker. One worker is kept alive
 * between batches and is hard-terminated on cancel/timeout/dispose. The worker
 * has no network access; bars are transferred in the message payload.
 */
export class PineFilterClient {
  private worker: Worker | null = null;
  private pending: Pending | null = null;
  private sequence = 0;
  private disposed = false;

  private spawn(): Worker {
    if (this.worker) return this.worker;
    const worker = new Worker(
      new URL("./pineFilter.worker.ts", import.meta.url),
      {
        type: "module",
        name: "tapebell-insights-pine",
      },
    );
    worker.onmessage = (event: MessageEvent<PineFilterWorkerResponse>) => {
      const pending = this.pending;
      if (!pending || !event.data || event.data.id !== pending.id) return;
      this.pending = null;
      pending.cleanup();
      pending.resolve(event.data);
    };
    worker.onerror = () => {
      this.failPending(
        new Error(
          "Pine-Rechen-Worker ist abgestürzt oder wurde durch die CSP blockiert.",
        ),
      );
    };
    worker.onmessageerror = () => {
      this.failPending(
        new Error("Pine-Rechen-Worker lieferte eine unlesbare Antwort."),
      );
    };
    this.worker = worker;
    return worker;
  }

  private failPending(error: Error): void {
    const pending = this.pending;
    this.pending = null;
    if (pending) {
      pending.cleanup();
      pending.reject(error);
    }
    this.terminateWorker();
  }

  private terminateWorker(): void {
    const worker = this.worker;
    this.worker = null;
    try {
      worker?.terminate();
    } catch {
      // Termination is best effort.
    }
  }

  private cancelPending(reason: Error): void {
    const pending = this.pending;
    this.pending = null;
    if (pending) {
      pending.cleanup();
      pending.reject(reason);
    }
    this.terminateWorker();
  }

  run(
    input: PineFilterRunInput,
    options: { signal?: AbortSignal; timeoutMs?: number } = {},
  ): Promise<PineFilterWorkerResponse> {
    if (this.disposed) {
      return Promise.reject(new Error("Pine-Rechenclient wurde beendet."));
    }
    if (input.symbols.length === 0) {
      return Promise.resolve({ id: "empty", ok: true, results: [] });
    }
    if (options.signal?.aborted) {
      return Promise.reject(abortError("PineTS-Berechnung abgebrochen."));
    }
    if (this.pending) {
      this.cancelPending(
        abortError("Vorherige PineTS-Berechnung abgebrochen."),
      );
    }
    const worker = this.spawn();
    const id = `insights-pine-${Date.now()}-${++this.sequence}`;
    const timeoutMs = options.timeoutMs ?? 20_000;
    return new Promise<PineFilterWorkerResponse>((resolve, reject) => {
      const onAbort = () => {
        this.cancelPending(abortError("PineTS-Berechnung abgebrochen."));
      };
      const cleanup = () => {
        clearTimeout(timer);
        options.signal?.removeEventListener("abort", onAbort);
      };
      const timer = setTimeout(() => {
        const pending = this.pending;
        if (pending?.id !== id) return;
        this.pending = null;
        pending.cleanup();
        this.terminateWorker();
        pending.reject(
          new Error(
            `PineTS-Zeitlimit von ${Math.round(timeoutMs / 1000)} s überschritten; Worker wurde beendet.`,
          ),
        );
      }, timeoutMs);
      options.signal?.addEventListener("abort", onAbort, { once: true });
      this.pending = { id, resolve, reject, timer, cleanup };
      const request: PineFilterWorkerRequest = {
        id,
        source: input.source,
        plot: input.plot,
        operator: input.operator,
        value: input.value,
        symbols: input.symbols,
      };
      try {
        worker.postMessage(request);
      } catch {
        const pending = this.pending;
        this.pending = null;
        if (pending) {
          pending.cleanup();
          pending.reject(
            new Error(
              "PineTS-Anfrage konnte nicht an den Worker gesendet werden.",
            ),
          );
        }
        this.terminateWorker();
      }
    });
  }

  /** Hard abort: rejects the pending job and terminates the worker. */
  cancel(): void {
    const pending = this.pending;
    if (pending) {
      this.pending = null;
      pending.cleanup();
      pending.reject(abortError("PineTS-Berechnung abgebrochen."));
    }
    this.terminateWorker();
  }

  dispose(): void {
    this.disposed = true;
    this.cancel();
  }
}
