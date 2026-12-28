import { useCallback, useEffect, useState } from "react";

export interface AsyncState<T> {
  data: T | null;
  error: string;
  loading: boolean;
  reload: () => void;
  update: (value: T) => void;
}

/**
 * Lädt Daten der Finance-API mit Abbruch bei Wechsel/Unmount. Lade- und
 * Fehlerzustände werden getrennt geführt; alte Daten bleiben bei Reload sichtbar.
 */
export function useLoad<T>(
  loader: (signal: AbortSignal) => Promise<T>,
  deps: unknown[],
): AsyncState<T> {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [nonce, setNonce] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    setLoading(true);
    setError("");
    loader(controller.signal)
      .then((value) => {
        if (!active) return;
        setData(value);
        setLoading(false);
      })
      .catch((cause: unknown) => {
        if (!active || controller.signal.aborted) return;
        setError(
          cause instanceof Error ? cause.message : "Dienst nicht verfügbar.",
        );
        setLoading(false);
      });
    return () => {
      active = false;
      controller.abort();
    };
  }, [...deps, nonce]);
  const reload = useCallback(() => setNonce((value) => value + 1), []);
  const update = useCallback((value: T) => setData(value), []);
  return { data, error, loading, reload, update };
}
