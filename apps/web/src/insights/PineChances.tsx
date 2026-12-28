import { useEffect, useRef, useState } from "react";
import { ArrowUpRight, Check, Play } from "lucide-react";
import { Button } from "@tapebell/ui";
import { api, type FeatureProps } from "../feature";
import {
  EARNINGS_SESSION_LABELS,
  EARNINGS_STATUS_LABELS,
  fmtAge,
  fmtDate,
  fmtDateOnly,
  fmtNumber,
  messageOf,
  openChart,
  openScreenerRule,
  operatorLabel,
  type LocaleProfile,
} from "./format";
import { PineFilterClient } from "./pineFilterClient";
import { runBatchedScreen, SCREENER_BATCH_SIZE } from "./screenRun";
import { Badge, GapList, Loading } from "./shared";
import type {
  EarningsEvent,
  Gap,
  SavedScreen,
  ScreenerOperator,
  ScreenerRule,
  ScreenerRow,
} from "./types";

const PINE_CHANCES_TIME_BUDGET_MS = 3 * 60_000;
const PINE_CHANCES_MAX_RULES = 50;

type PineStatus =
  "idle" | "running" | "complete" | "cancelled" | "failed" | "time_limited";

type PineChanceHit = {
  id: string;
  ruleId: string;
  ruleName: string;
  ruleRevision: number;
  symbol: string;
  value: number;
  plotKey: string | null;
  operator: ScreenerOperator;
  threshold: number;
  plot: string | null;
  time: number | null;
  source: string;
  row: ScreenerRow;
};

type PineProgress = {
  ruleName: string;
  ruleIndex: number;
  ruleCount: number;
  processed: number;
  total: number | null;
  batches: number;
  batchSize: number;
  matched: number;
  phase: "fetch" | "pine";
};

function safeId(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9:_.^/-]/g, "_").slice(0, 160);
}

function abortError(): Error {
  const error = new Error("Berechnung abgebrochen.");
  error.name = "AbortError";
  return error;
}

function mergeGaps(target: Gap[], incoming: Gap[]): void {
  for (const gap of incoming) {
    const existing = target.find(
      (item) =>
        item.area === gap.area &&
        item.code === gap.code &&
        item.message === gap.message,
    );
    if (existing) {
      if (gap.symbols?.length) {
        existing.symbols = [
          ...new Set([...(existing.symbols ?? []), ...gap.symbols]),
        ].slice(0, 80);
      }
    } else if (target.length < 100) {
      target.push(
        gap.symbols
          ? { ...gap, symbols: [...new Set(gap.symbols)].slice(0, 80) }
          : { ...gap },
      );
    }
  }
}

/**
 * D00 opportunities from user-owned D09 Pine rules. Nothing runs on mount:
 * the user explicitly starts the calculation, which is restricted to the
 * watchlist and reuses the D09 batch/PineTS browser-worker path (no server-side
 * Pine execution). Cancellation aborts requests and terminates the worker.
 */
export function PineChances({
  watchlist,
  profile,
  earnings,
  seenIds,
  onMarkSeen,
  go,
}: {
  watchlist: string[];
  profile: LocaleProfile;
  earnings: EarningsEvent[];
  seenIds: Set<string>;
  onMarkSeen: (
    events: { id: string; time: number }[],
    advance?: boolean,
  ) => Promise<boolean>;
  go: FeatureProps["go"];
}) {
  const [status, setStatus] = useState<PineStatus>("idle");
  const [hits, setHits] = useState<PineChanceHit[]>([]);
  const [gaps, setGaps] = useState<Gap[]>([]);
  const [message, setMessage] = useState<string | null>(null);
  const [progress, setProgress] = useState<PineProgress | null>(null);
  const [ruleCount, setRuleCount] = useState<number | null>(null);
  const [rulesChecked, setRulesChecked] = useState(0);
  const abortRef = useRef<AbortController | null>(null);
  const pineClientRef = useRef<PineFilterClient | null>(null);
  const runSeq = useRef(0);

  function getPineClient(): PineFilterClient {
    if (!pineClientRef.current) pineClientRef.current = new PineFilterClient();
    return pineClientRef.current;
  }

  function cancel(): void {
    // Do not bump runSeq here: the active start() call must observe the abort
    // and publish the cancelled state with its partial hits. A new start()
    // bumps runSeq itself and supersedes the old call.
    abortRef.current?.abort();
    abortRef.current = null;
    try {
      pineClientRef.current?.cancel();
    } catch {
      // Worker may already be terminated.
    }
  }

  useEffect(
    () => () => {
      runSeq.current += 1;
      abortRef.current?.abort();
      pineClientRef.current?.dispose();
      pineClientRef.current = null;
    },
    [],
  );

  async function start(): Promise<void> {
    if (status === "running") return;
    cancel();
    const seq = runSeq.current + 1;
    runSeq.current = seq;
    const controller = new AbortController();
    abortRef.current = controller;
    const deadline = Date.now() + PINE_CHANCES_TIME_BUDGET_MS;
    setStatus("running");
    setHits([]);
    setGaps([]);
    setMessage(null);
    setProgress(null);
    setRulesChecked(0);
    setRuleCount(null);

    const collectedHits: PineChanceHit[] = [];
    const collectedGaps: Gap[] = [];
    let checked = 0;
    let totalRules: number | null = null;
    const finish = (nextStatus: PineStatus, nextMessage: string | null) => {
      if (runSeq.current !== seq) return;
      // Watchlist order first, then rule name/symbol; deterministic, no AI ranking.
      const order = new Map(watchlist.map((symbol, index) => [symbol, index]));
      const unique = new Map<string, PineChanceHit>();
      for (const hit of collectedHits) unique.set(hit.id, hit);
      const sorted = [...unique.values()].sort((a, b) => {
        const ai = order.get(a.symbol) ?? 9999;
        const bi = order.get(b.symbol) ?? 9999;
        if (ai !== bi) return ai - bi;
        return (
          a.ruleName.localeCompare(b.ruleName) ||
          a.symbol.localeCompare(b.symbol)
        );
      });
      setHits(sorted);
      setGaps(collectedGaps);
      setRulesChecked(checked);
      setRuleCount(totalRules);
      setProgress(null);
      setStatus(nextStatus);
      setMessage(nextMessage);
      abortRef.current = null;
    };

    try {
      const response = await api<{ screens: SavedScreen[] }>(
        "insights/screens",
        undefined,
        controller.signal,
      );
      if (runSeq.current !== seq) return;
      const pineScreens = response.screens
        .filter((screen) => screen.rule.pine !== null)
        .slice(0, PINE_CHANCES_MAX_RULES);
      totalRules = pineScreens.length;
      if (!pineScreens.length) {
        finish(
          "complete",
          "Keine gespeicherten Pine-Regeln in D09 vorhanden. Lege in D09 einen eigenen geprüften Pine-Filter an.",
        );
        return;
      }
      if (!watchlist.length) {
        finish(
          "complete",
          "Die Watchlist ist leer. Pine-Chancen sind auf die Watchlist begrenzt; füge zuerst in D00 Symbole hinzu.",
        );
        return;
      }

      for (let index = 0; index < pineScreens.length; index += 1) {
        if (controller.signal.aborted) throw abortError();
        if (runSeq.current !== seq) return;
        const remaining = deadline - Date.now();
        if (remaining <= 1_500) {
          finish(
            "time_limited",
            `Zeitlimit für Pine-Chancen erreicht nach ${checked} von ${pineScreens.length} Regeln. Treffer und Lücken bleiben sichtbar; ein neuer Klick startet einen neuen Lauf (keine automatische Fortsetzung).`,
          );
          return;
        }
        const screen = pineScreens[index];
        const pine = screen.rule.pine;
        if (!pine) continue;
        // Strictly bound to the watchlist, regardless of the rule's saved universe.
        const boundedRule: ScreenerRule = {
          ...screen.rule,
          universe: "watchlist",
          pine: { ...pine },
          conditions: screen.rule.conditions.map((condition) => ({
            ...condition,
          })),
          sort: { ...screen.rule.sort },
        };
        setProgress({
          ruleName: screen.name,
          ruleIndex: index + 1,
          ruleCount: pineScreens.length,
          processed: 0,
          total: watchlist.length,
          batches: 0,
          batchSize: SCREENER_BATCH_SIZE,
          matched: collectedHits.length,
          phase: "fetch",
        });
        const result = await runBatchedScreen({
          rule: boundedRule,
          watchlist,
          pineClient: getPineClient(),
          signal: controller.signal,
          batchSize: SCREENER_BATCH_SIZE,
          timeBudgetMs: remaining,
          onProgress: (next) => {
            if (runSeq.current !== seq) return;
            setProgress({
              ruleName: screen.name,
              ruleIndex: index + 1,
              ruleCount: pineScreens.length,
              processed: next.processed,
              total: next.total,
              batches: next.batches,
              batchSize: next.batchSize,
              matched: collectedHits.length + next.matched,
              phase: next.phase,
            });
          },
        });
        if (runSeq.current !== seq) return;
        mergeGaps(collectedGaps, result.gaps);
        for (const row of result.rows) {
          if (row.pine?.value === null || row.pine?.value === undefined) {
            continue;
          }
          collectedHits.push({
            id: safeId(`pine-opp-${screen.id}-${row.symbol}`),
            ruleId: screen.id,
            ruleName: screen.name,
            ruleRevision: screen.revision,
            symbol: row.symbol,
            value: row.pine.value,
            plotKey: row.pine.plotKey,
            operator: pine.operator,
            threshold: pine.value,
            plot: pine.plot,
            time: row.time,
            source: row.source,
            row,
          });
        }
        if (result.status === "cancelled") {
          finish(
            "cancelled",
            `Pine-Chancen abgebrochen nach ${checked} vollständigen von ${pineScreens.length} Regeln und ${collectedHits.length} Treffern. Teilergebnisse bleiben sichtbar; der Worker wurde beendet.`,
          );
          return;
        }
        if (result.status === "time_limited") {
          finish(
            "time_limited",
            `Zeitlimit erreicht in Regel ${index + 1} von ${pineScreens.length} (${result.coverage.processed}${result.coverage.total !== null ? ` von ${result.coverage.total}` : ""} Watchlist-Titeln). Treffer bleiben sichtbar; keine automatische Fortsetzung.`,
          );
          return;
        }
        if (result.status === "failed") {
          finish(
            "failed",
            `Pine-Chancen in Regel „${screen.name}“ fehlgeschlagen: ${result.error ?? "unbekannter Fehler"}. Treffer aus vorherigen Regeln bleiben sichtbar; keine Server-Pine-Ausführung.`,
          );
          return;
        }
        checked += 1;
      }
      finish(
        "complete",
        `${checked} Pine-Regel(n) für ${watchlist.length} Watchlist-Symbole im Browser-Worker geprüft; ${collectedHits.length} Treffer. Keine serverseitige Pine-Ausführung, keine automatische Wiederholung.`,
      );
    } catch (caught) {
      if (runSeq.current !== seq) return;
      if (
        controller.signal.aborted ||
        (caught instanceof Error && caught.name === "AbortError")
      ) {
        finish(
          "cancelled",
          `Pine-Chancen abgebrochen nach ${checked} vollständigen Regeln und ${collectedHits.length} Treffern. Der Worker wurde beendet.`,
        );
        return;
      }
      const text = messageOf(caught);
      if (/\(429\)/.test(text)) {
        finish(
          "failed",
          `Rate-Limit (HTTP 429) beim Laden der Regeln oder Batches: ${text}. Keine automatische Endlosschleife; bitte später erneut auslösen.`,
        );
      } else {
        finish(
          "failed",
          `Pine-Chancen konnten nicht geladen werden: ${text}. Es werden keine Treffer erfunden.`,
        );
      }
      try {
        pineClientRef.current?.cancel();
      } catch {
        // Worker may already be terminated.
      }
    }
  }

  const progressPercent =
    progress && progress.total !== null && progress.total > 0
      ? Math.min(100, Math.round((progress.processed / progress.total) * 100))
      : null;

  return (
    <section
      className="insights-pine-chances"
      aria-label="Pine-Chancen aus D09-Regeln für die Watchlist"
    >
      <div className="insights-pine-chances-head">
        <div>
          <h3>Pine-Chancen (Watchlist)</h3>
          <p className="insights-fineprint">
            Gespeicherte eigene D09-Pine-Regeln, ausschließlich auf die
            Watchlist angewendet. Die Berechnung startet nur durch diesen Klick
            im Browser-Worker (wiederverwendete D09-PineTS-Logik, keine
            serverseitige Pine-Ausführung, keine automatische Wiederholung).
          </p>
          <div className="insights-pine-chances-badges">
            <Badge tone="neutral">Nur Watchlist</Badge>
            <Badge tone="info">PineTS · Browser-Worker</Badge>
            <Badge tone="muted">Manuell ausgelöst</Badge>
            <Badge tone="muted">Keine Server-Pine-Ausführung</Badge>
            {status === "running" && progress && (
              <Badge tone="warn">
                Regel {progress.ruleIndex}/{progress.ruleCount}:{" "}
                {progress.ruleName}
              </Badge>
            )}
            {rulesChecked > 0 && (
              <Badge tone="neutral">
                {rulesChecked}
                {ruleCount !== null ? `/${ruleCount}` : ""} Regeln geprüft
              </Badge>
            )}
          </div>
        </div>
        <div className="insights-item-actions">
          {status === "running" ? (
            <Button
              type="button"
              className="insights-danger-quiet"
              onClick={cancel}
            >
              Pine-Chancen abbrechen
            </Button>
          ) : (
            <Button
              type="button"
              className="insights-small-btn"
              onClick={() => void start()}
            >
              <Play aria-hidden="true" />{" "}
              {status === "idle"
                ? "Pine-Chancen für Watchlist berechnen"
                : "Pine-Chancen erneut berechnen"}
            </Button>
          )}
        </div>
      </div>

      {status === "running" && progress && (
        <div className="insights-run-progress" role="status" aria-live="polite">
          <div className="insights-run-progress-head">
            <strong>
              {progress.phase === "pine"
                ? "PineTS im Browser-Worker"
                : "Datenabruf für Pine-Kandidaten"}{" "}
              · {progress.ruleName}
            </strong>
            <span>
              Regel {progress.ruleIndex}/{progress.ruleCount} ·{" "}
              {progress.processed}
              {progress.total !== null ? ` / ${progress.total}` : ""}{" "}
              Watchlist-Titel · Batch {progress.batches} (Größe{" "}
              {progress.batchSize}) · {progress.matched} Treffer
            </span>
          </div>
          <div
            className={
              progressPercent === null
                ? "insights-run-bar insights-run-bar-indeterminate"
                : "insights-run-bar"
            }
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={progressPercent ?? undefined}
            aria-label="Fortschritt Pine-Chancen"
          >
            {progressPercent !== null && (
              <span style={{ width: `${progressPercent}%` }} />
            )}
          </div>
        </div>
      )}

      {status === "running" && !progress && (
        <Loading label="Gespeicherte Pine-Regeln werden geladen …" />
      )}
      {message && (
        <p
          className={
            status === "failed" ||
            status === "cancelled" ||
            status === "time_limited"
              ? "insights-inline-gap"
              : "insights-inline-ok"
          }
          role={status === "failed" ? "alert" : "status"}
        >
          {message}
        </p>
      )}

      {hits.length > 0 && (
        <ul className="insights-hit-list insights-pine-hit-list">
          {hits.slice(0, 30).map((hit) => {
            const next = earnings.find((event) => event.symbol === hit.symbol);
            const seen = seenIds.has(hit.id);
            const trigger = `PineTS-Plot ${
              hit.plotKey
                ? `„${hit.plotKey}“`
                : hit.plot
                  ? `„${hit.plot}“`
                  : "erster Plot"
            } ${operatorLabel(hit.operator)} ${fmtNumber(hit.threshold, profile.locale, 2)} · beobachtet ${fmtNumber(hit.value, profile.locale, 4)}`;
            return (
              <li key={hit.id} className="insights-hit">
                <div className="insights-hit-head">
                  <div className="insights-hit-title">
                    <button
                      type="button"
                      className="insights-symbol-btn"
                      onClick={() =>
                        openChart(go, hit.symbol, {
                          interval: "D",
                          markTime: hit.time,
                          markLabel: `${hit.ruleName}: ${trigger}`,
                        })
                      }
                      title="Chart in D01 mit markiertem Zeitpunkt öffnen"
                    >
                      {hit.symbol}
                    </button>
                    <Badge tone="neutral">Watchlist</Badge>
                    <Badge tone="info">PineTS</Badge>
                    <span className="insights-hit-rule">{hit.ruleName}</span>
                  </div>
                  <span className="insights-hit-time">
                    {hit.time !== null
                      ? `${fmtDate(hit.time, profile)} · ${fmtAge(hit.time)}`
                      : "Zeit unbekannt"}
                  </span>
                </div>
                <p className="insights-hit-trigger">
                  <strong>Auslöser:</strong> {trigger}
                  {hit.row.pine?.matched ? " · Treffer" : ""}
                </p>
                <p className="insights-item-meta">
                  Datenalter:{" "}
                  {hit.time !== null ? fmtAge(hit.time) : "unbekannt"} · Quelle:{" "}
                  {hit.source} · Nächste Earnings:{" "}
                  {next
                    ? `${next.time !== null ? fmtDate(next.time, profile) : next.date ? fmtDateOnly(next.date, profile.locale) : "Datum unbekannt"} (${EARNINGS_STATUS_LABELS[next.status] ?? next.status}, ${EARNINGS_SESSION_LABELS[next.session] ?? next.session})`
                    : "Termin nicht geladen"}
                </p>
                <div className="insights-item-actions">
                  <Button
                    type="button"
                    className="insights-small-btn"
                    onClick={() =>
                      openChart(go, hit.symbol, {
                        interval: "D",
                        markTime: hit.time,
                        markLabel: `${hit.ruleName}: ${trigger}`,
                      })
                    }
                  >
                    Chart öffnen
                  </Button>
                  <Button
                    type="button"
                    className="insights-small-btn"
                    onClick={() => openScreenerRule(go, hit.ruleId)}
                  >
                    Regel-Details in D09 <ArrowUpRight aria-hidden="true" />
                  </Button>
                  {hit.time !== null &&
                    (seen ? (
                      <Badge tone="muted">
                        <Check aria-hidden="true" /> Gelesen
                      </Badge>
                    ) : (
                      <Button
                        type="button"
                        className="insights-small-btn"
                        onClick={() =>
                          void onMarkSeen(
                            [{ id: hit.id, time: hit.time as number }],
                            false,
                          )
                        }
                      >
                        Gelesen
                      </Button>
                    ))}
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {hits.length > 30 && (
        <p className="insights-fineprint">
          Angezeigt werden die ersten 30 Treffer in Watchlist-Reihenfolge;
          weitere {hits.length - 30} Treffer sind in D09 je Regel sichtbar.
        </p>
      )}
      {gaps.length > 0 && (
        <GapList gaps={gaps} title="Hinweise zu Pine-Chancen" />
      )}
    </section>
  );
}
