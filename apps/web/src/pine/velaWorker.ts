import { PineWorkerEngine } from "@luxalgo/vela-pinets";

/**
 * Vela-PineTS transpiliert im Worker per `new Function`. Ohne eigene CSP-Header
 * für den Worker erbt ein Blob-Worker die Dokument-CSP und bräuchte globales
 * `unsafe-eval`. Deshalb kann der Worker als gleichursprüngliche Datei gehostet
 * und über VITE_VELA_PINE_WORKER_URL (nur Pfad, z. B. /vela-pine-worker.js)
 * gesetzt werden. Dann gilt für ihn eine eigene, eng begrenzte Worker-CSP.
 */
export function velaPineWorkerUrl(): string | undefined {
  const raw: unknown = import.meta.env.VITE_VELA_PINE_WORKER_URL;
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  if (!trimmed || !trimmed.startsWith("/") || trimmed.startsWith("//"))
    return undefined;
  return trimmed;
}

export function createVelaPineEngine(): PineWorkerEngine {
  const workerUrl = velaPineWorkerUrl();
  return new PineWorkerEngine(workerUrl ? { workerUrl } : undefined);
}
