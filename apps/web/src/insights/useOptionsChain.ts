import { useEffect, useRef, useState } from "react";
import { api } from "../feature";
import { messageOf, timedSignal } from "./format";
import { matchesRequest, readDraft, type Draft } from "./optionDraft";
import type { OptionsResponse } from "./types";

const SYMBOL_RE =
  /^(?:[A-Z0-9][A-Z0-9.:^/-]{0,30}|\^[A-Z0-9][A-Z0-9.:^/-]{0,29})$/;

function draftKey(symbol: string, expiration: string) {
  return `tapebell:insights:options:${symbol}:${expiration}`;
}

// The picker is a pending selection. Only a complete, matching response can
// replace the displayed chain and its draft. Edits during a request still
// belong to the displayed chain.
export function useOptionsChain(symbol: string, fallback: string) {
  const [input, setInput] = useState("");
  const [expiration, setExpiration] = useState<string | null>(null);
  const [data, setData] = useState<OptionsResponse | null>(null);
  const [alternatives, setAlternatives] = useState<OptionsResponse["expirations"]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [storageFailed, setStorageFailed] = useState(false);
  const pending = useRef<AbortController | null>(null);
  const drafts = useRef(new Map<string, Draft>());
  const [draft, setDraft] = useState<Draft>({ legs: [], target: "" });
  const active = data?.symbol ?? "";
  const currentDate = data?.chain?.expiration ?? null;
  const defaultDate = currentDate ?? data?.expirations[0]?.date ?? null;
  const next = input.trim().toUpperCase();
  const changed = next !== active || expiration !== defaultDate;

  function edit(value: Draft) {
    if (!currentDate) return;
    const key = draftKey(active, currentDate);
    drafts.current.set(key, value);
    setDraft(value);
    try {
      sessionStorage.setItem(key, JSON.stringify(value));
    } catch {
      // Avoid restoring an outdated draft after a failed overwrite.
      try {
        sessionStorage.removeItem(key);
      } catch {
        // The entire storage API may be unavailable.
      }
      setStorageFailed(true);
    }
  }

  function select(value: string, date: string | null) {
    pending.current?.abort();
    if (value.trim().toUpperCase() !== next) setAlternatives([]);
    setLoading(false);
    setError(null);
    setInput(value);
    setExpiration(date);
  }

  async function load(ticker: string, date: string | null) {
    if (!SYMBOL_RE.test(ticker)) {
      setError("Bitte ein gültiges Symbol eingeben (z. B. AAPL).");
      return;
    }
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    const timed = timedSignal(controller.signal, 30_000);
    setLoading(true);
    setError(null);
    try {
      const query = new URLSearchParams({ symbol: ticker });
      if (date) query.set("expiration", date);
      const result = await api<OptionsResponse>(
        `insights/options?${query}`,
        undefined,
        timed.signal,
      );
      if (controller.signal.aborted) return;
      timed.signal.throwIfAborted();
      if (!matchesRequest(result, ticker, date)) {
        throw new Error("Die Optionsdaten passen nicht zu Symbol und Verfall.");
      }
      const chain = result.chain;
      if (
        data?.chain &&
        (!chain || (!chain.calls.length && !chain.puts.length))
      ) {
        // A new ticker may have no quotes at its nearest expiration. Offer
        // its other dates without replacing the displayed strategy.
        if (ticker !== active && result.expirations.length) {
          setAlternatives(result.expirations);
          setExpiration(result.expirations.some((item) => item.date === date)
            ? date : result.expirations[0]!.date);
        }
        throw new Error(
          result.gaps[0]?.message ||
            "Keine Kontrakte für die gewählte Kette verfügbar.",
        );
      }
      if (chain) {
        const key = draftKey(ticker, chain.expiration);
        setDraft(drafts.current.get(key) ?? readDraft(key, chain.expiration));
      }
      setData(result);
      setAlternatives([]);
      setInput(ticker);
      setExpiration(chain?.expiration ?? result.expirations[0]?.date ?? null);
    } catch (caught) {
      if (!controller.signal.aborted)
        setError(`${ticker}${date ? ` · ${date}` : ""}: ${messageOf(caught)}`);
    } finally {
      timed.done();
      if (!controller.signal.aborted) setLoading(false);
    }
  }

  useEffect(() => {
    const ticker = SYMBOL_RE.test(symbol.toUpperCase())
      ? symbol.toUpperCase()
      : fallback;
    select(ticker, null);
    if (ticker) void load(ticker, null);
    return () => pending.current?.abort();
  }, [symbol]);

  return {
    data,
    active,
    input,
    expiration,
    changed,
    loading,
    error,
    draft,
    edit,
    storageFailed,
    expirations: next === active ? data?.expirations ?? [] : alternatives,
    sameSymbol: next === active,
    chooseSymbol: (value: string) => {
      const ticker = value.trim().toUpperCase();
      select(value, ticker === next ? expiration : ticker === active ? defaultDate : null);
    },
    chooseExpiration: (date: string) => select(input, date || null),
    cancel: () => select(active, defaultDate),
    submit: () => void load(next, expiration),
  };
}
