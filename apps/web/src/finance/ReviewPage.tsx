import { useEffect, useRef, useState, type FormEvent } from "react";
import {
  CircleAlert,
  CircleCheck,
  Info,
  RefreshCw,
  TriangleAlert,
} from "lucide-react";
import { Button, Field, Panel } from "@tapebell/ui";
import type { FeatureProps } from "../feature";
import { AccountCreator, AccountSelect } from "./accounts";
import {
  FinError,
  fin,
  type AccountSettings,
  type DraftInput,
  type PlaceOrderResult,
  type Review,
  type ReviewCheck,
  type ReviewHandoffRef,
  type TicketDraft,
  type TimeInForce,
  type VerifiedHandoff,
  TICKET_DRAFT_KEY,
} from "./api";
import {
  fmtDateTime,
  fmtMoney,
  fmtPrice,
  fmtQty,
  fmtQuoteTime,
  parseLocalDecimal,
} from "./format";
import { useLoad } from "./hooks";
import {
  FinBadge,
  FinEmpty,
  FinError as FinErrorBox,
  FinLoading,
  FinNotice,
  FinPageHead,
} from "./ui";

const SYMBOL_RE = /^[A-Z0-9][A-Z0-9.:^/-]{0,30}$/;
const HANDOFF_KEY = "tapebell.assistant.paperOrderDraft.v1";

// Einmaliger Lese-Cache der Einzelfreigabe-Übergabe (Schutz vor doppeltem Auslesen bei
// erneutem Effekt-Lauf; der sessionStorage-Schlüssel wird beim Lesen entfernt).
let cachedHandoffRaw: string | null | undefined;

function takeHandoffRaw(): { raw: string | null; storageError: boolean } {
  if (cachedHandoffRaw !== undefined)
    return { raw: cachedHandoffRaw, storageError: false };
  try {
    const raw = sessionStorage.getItem(HANDOFF_KEY);
    if (raw !== null) sessionStorage.removeItem(HANDOFF_KEY);
    cachedHandoffRaw = raw;
    return { raw, storageError: false };
  } catch {
    cachedHandoffRaw = null;
    return { raw: null, storageError: true };
  }
}

const DEFINITIVE_HANDOFF_ERRORS = new Set([
  "handoff_invalid",
  "handoff_not_consumed",
  "handoff_mismatch",
  "handoff_expired",
  "handoff_used",
  "handoff_not_found",
]);

function CheckIcon({ status }: { status: ReviewCheck["status"] }) {
  if (status === "ok") return <CircleCheck className="fin-check-ok" />;
  if (status === "warn") return <TriangleAlert className="fin-check-warn" />;
  return <CircleAlert className="fin-check-error" />;
}

function handoffRef(handoff: VerifiedHandoff): ReviewHandoffRef {
  return {
    approvalId: handoff.approvalId,
    revision: handoff.revision,
    parametersHash: handoff.parametersHash,
    expiresAt: handoff.expiresAt,
  };
}

export function ReviewPage({
  p,
  go,
  symbol: incomingSymbol,
  simulation,
}: FeatureProps) {
  const accountsState = useLoad(
    (signal) =>
      fin<{ accounts: AccountSettings[] }>("paper/accounts", undefined, signal),
    [],
  );
  const accounts = accountsState.data?.accounts ?? [];
  const [selected, setSelected] = useState("");
  const [pending, setPending] = useState(simulation?.accountId ?? "");
  const [creating, setCreating] = useState(false);
  const account = accounts.find((item) => item.id === selected) ?? null;

  useEffect(() => {
    if (!accounts.length) {
      setSelected("");
      return;
    }
    if (pending && accounts.some((item) => item.id === pending)) {
      setSelected(pending);
      setPending("");
      return;
    }
    if (!accounts.some((item) => item.id === selected))
      setSelected(accounts[0].id);
  }, [accounts, selected, pending]);

  const [symbol, setSymbol] = useState(
    (incomingSymbol || p.watchlist[0] || "").toUpperCase(),
  );
  const [side, setSide] = useState<"buy" | "sell">("buy");
  const [type, setType] = useState<"market" | "limit" | "stop">("market");
  const [quantity, setQuantity] = useState("");
  const [limitPrice, setLimitPrice] = useState("");
  const [stopPrice, setStopPrice] = useState("");
  const [useBracket, setUseBracket] = useState(false);
  const [takeProfit, setTakeProfit] = useState("");
  const [stopLoss, setStopLoss] = useState("");
  const [timeInForce, setTimeInForce] = useState<TimeInForce>("gtc");

  const [handoff, setHandoff] = useState<VerifiedHandoff | null>(null);
  const [handoffLoading, setHandoffLoading] = useState(true);
  const [handoffError, setHandoffError] = useState("");

  const draftRevision = useRef(0);
  const [reviewed, setReview] = useState<
    (Review & { accountId: string }) | null
  >(null);
  const review = reviewed?.accountId === selected ? reviewed : null;
  const [reviewing, setReviewing] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState("");
  const [result, setResult] = useState<PlaceOrderResult | null>(null);

  const cleanSymbol = symbol.trim().toUpperCase();
  const symbolValid = SYMBOL_RE.test(cleanSymbol);
  const mode = account?.mode ?? null;

  // Unverbindliches Ticket aus D14 übernehmen (nur wenn keine Einzelfreigabe
  // vorliegt). Die Prüfung und Bestätigung bleiben zweistufig in D11.
  useEffect(() => {
    try {
      const raw = sessionStorage.getItem(TICKET_DRAFT_KEY);
      if (raw !== null) sessionStorage.removeItem(TICKET_DRAFT_KEY);
      if (!raw || sessionStorage.getItem(HANDOFF_KEY)) return;
      const parsed = JSON.parse(raw) as Partial<TicketDraft>;
      if (
        typeof parsed.symbol !== "string" ||
        !SYMBOL_RE.test(parsed.symbol.toUpperCase())
      )
        return;
      setSymbol(parsed.symbol.toUpperCase());
      if (parsed.side === "buy" || parsed.side === "sell") setSide(parsed.side);
      if (
        parsed.type === "market" ||
        parsed.type === "limit" ||
        parsed.type === "stop"
      )
        setType(parsed.type);
      if (typeof parsed.quantity === "string") setQuantity(parsed.quantity);
      if (typeof parsed.limitPrice === "string")
        setLimitPrice(parsed.limitPrice);
      if (typeof parsed.stopPrice === "string") setStopPrice(parsed.stopPrice);
      if (parsed.timeInForce === "gtc" || parsed.timeInForce === "day")
        setTimeInForce(parsed.timeInForce);
      setReview(null);
      setFormError("");
      setResult(null);
    } catch {
      // Ungültiges Ticket wird ignoriert; D11 startet mit leerem Formular.
    }
  }, []);

  // Einzelfreigabe-Übergabe lesen, aus sessionStorage entfernen und ausschließlich
  // serverseitig gegen assistant_approvals verifizieren. Die Parameter für
  // das Formular kommen aus der Serverantwort, nie aus dem Payload.
  useEffect(() => {
    let active = true;
    const { raw, storageError } = takeHandoffRaw();
    if (storageError) {
      setHandoffError("Die Einzelfreigabe kann nicht gelesen werden.");
      setHandoffLoading(false);
      return;
    }
    if (!raw) {
      setHandoffLoading(false);
      return;
    }
    let payload: unknown;
    try {
      payload = JSON.parse(raw);
    } catch {
      cachedHandoffRaw = null;
      setHandoffError("Die übernommene Einzelfreigabe ist ungültig.");
      setHandoffLoading(false);
      return;
    }
    const o =
      payload && typeof payload === "object" && !Array.isArray(payload)
        ? (payload as Record<string, unknown>)
        : {};
    const approvalId =
      typeof o.approvalId === "string" ? o.approvalId.trim() : "";
    const revision =
      typeof o.revision === "number" && Number.isInteger(o.revision)
        ? o.revision
        : null;
    const parametersHash =
      typeof o.parametersHash === "string" ? o.parametersHash.trim() : "";
    if (
      !approvalId ||
      revision === null ||
      !/^[a-f0-9]{64}$/i.test(parametersHash)
    ) {
      cachedHandoffRaw = null;
      setHandoffError(
        "Die übernommene Einzelfreigabe enthält keine gültigen Prüfdaten.",
      );
      setHandoffLoading(false);
      return;
    }
    fin<{ handoff: VerifiedHandoff }>("paper/handoffs/verify", {
      approvalId,
      revision,
      parametersHash,
    })
      .then((response) => {
        cachedHandoffRaw = null;
        if (!active) return;
        const verified = response.handoff;
        setHandoff(verified);
        // Ausschließlich serverseitig verifizierte Parameter in das Formular übernehmen.
        setSymbol(verified.parameters.symbol.toUpperCase());
        setSide(verified.parameters.side);
        setType(verified.parameters.type);
        setQuantity(verified.parameters.quantity);
        setLimitPrice(verified.parameters.limitPrice ?? "");
        setStopPrice(verified.parameters.stopPrice ?? "");
        setUseBracket(false);
        setTakeProfit("");
        setStopLoss("");
        setTimeInForce(verified.parameters.timeInForce);
        setReview(null);
        setFormError("");
        setResult(null);
        setHandoffLoading(false);
      })
      .catch((cause: unknown) => {
        cachedHandoffRaw = null;
        if (!active) return;
        setHandoff(null);
        setHandoffError(
          cause instanceof Error
            ? cause.message
            : "Die Einzelfreigabe konnte nicht verifiziert werden.",
        );
        setHandoffLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  function invalidate() {
    draftRevision.current++;
    setReviewing(false);
    setReview(null);
    setFormError("");
    setResult(null);
  }

  function buildDraft(): { draft: DraftInput } | { error: string } {
    if (!account)
      return { error: "Bitte zuerst ein Konto wählen oder anlegen." };
    if (!symbolValid) return { error: "Symbol ist ungültig." };
    const qty = parseLocalDecimal(quantity, "quantity");
    if (!qty || qty.startsWith("-") || qty === "0")
      return { error: "Stückzahl muss eine positive Dezimalzahl sein." };
    const draft: DraftInput = {
      symbol: cleanSymbol,
      side,
      type,
      quantity: qty,
      timeInForce,
      draftId: null,
    };
    if (type === "limit") {
      const limit = parseLocalDecimal(limitPrice, "price");
      if (!limit || limit.startsWith("-") || limit === "0")
        return { error: "Limitpreis muss eine positive Dezimalzahl sein." };
      draft.limitPrice = limit;
    }
    if (type === "stop") {
      const stop = parseLocalDecimal(stopPrice, "price");
      if (!stop || stop.startsWith("-") || stop === "0")
        return { error: "Stopppreis muss eine positive Dezimalzahl sein." };
      draft.stopPrice = stop;
    }
    if (side === "buy" && useBracket) {
      const tp = parseLocalDecimal(takeProfit, "price");
      const sl = parseLocalDecimal(stopLoss, "price");
      if (!tp || tp.startsWith("-") || tp === "0")
        return { error: "Take-Profit muss eine positive Dezimalzahl sein." };
      if (!sl || sl.startsWith("-") || sl === "0")
        return { error: "Stop-Loss muss eine positive Dezimalzahl sein." };
      draft.bracket = { takeProfit: tp, stopLoss: sl };
    }
    return { draft };
  }

  async function runReview(event: FormEvent) {
    event.preventDefault();
    if (!account || reviewing || submitting || handoffLoading) return;
    const revision = ++draftRevision.current;
    setFormError("");
    setResult(null);
    setReview(null);
    try {
      const payload: Record<string, unknown> = { accountId: account.id };
      if (handoff) {
        // Serverseitige Freigabeparameter; body.draft wird nicht verwendet.
        payload.handoff = handoffRef(handoff);
      } else {
        const built = buildDraft();
        if ("error" in built) {
          setFormError(built.error);
          return;
        }
        payload.draft = built.draft;
      }
      // Kein body.quote: die API bezieht den verbindlichen Kurs serverseitig
      // und speichert ein kurzlebiges Review (Konto, Parameter, Preisschutz).
      setReviewing(true);
      const response = await fin<{ review: Review }>("paper/review", payload);
      if (revision === draftRevision.current)
        setReview({ ...response.review, accountId: account.id });
    } catch (cause) {
      if (revision !== draftRevision.current) return;
      setReview(null);
      setFormError(
        cause instanceof Error
          ? cause.message
          : "Entwurf konnte nicht geprüft werden.",
      );
      if (
        handoff &&
        cause instanceof FinError &&
        DEFINITIVE_HANDOFF_ERRORS.has(cause.code)
      ) {
        setHandoff(null);
      }
    } finally {
      if (revision === draftRevision.current) setReviewing(false);
    }
  }

  async function submitOrder() {
    if (!account || !review || !review.valid || !review.reviewId || submitting)
      return;
    setSubmitting(true);
    setFormError("");
    setResult(null);
    // Bestätigung ausschließlich über die serverseitige Review-ID. Kontonummer,
    // Parameter, Kurs und Preisschutz liegen serverseitig gebunden vor.
    const payload = { reviewId: review.reviewId };
    try {
      const response = await fin<PlaceOrderResult>("paper/orders", payload);
      setResult(response);
      setReview(null);
      if (handoff) setHandoff(null);
    } catch (cause) {
      setFormError(
        cause instanceof Error
          ? cause.message
          : "Order konnte nicht angelegt werden.",
      );
      const code = cause instanceof FinError ? cause.code : "";
      const definitive = DEFINITIVE_HANDOFF_ERRORS.has(code);
      if (
        code === "review_expired" ||
        code === "price_moved" ||
        code === "review_not_found" ||
        code === "review_invalid" ||
        code === "quote_unavailable" ||
        code === "delayed_quote" ||
        code === "replacement_quote" ||
        code === "stale_quote" ||
        code === "insufficient_funds" ||
        code === "insufficient_position" ||
        code === "currency_mismatch" ||
        code === "replay_ended" ||
        definitive
      ) {
        // Ablauf, nachteilige Preisbewegung oder ungültige Freigabe: neue Prüfung nötig.
        setReview(null);
      }
      // Bei Netz-/Verfügbarkeits-/Guard-Konflikten bleibt das Review bestehen:
      // erneutes Senden derselben Review-ID ist idempotent.
      if (handoff && definitive) setHandoff(null);
    } finally {
      setSubmitting(false);
    }
  }

  const executionLabel = (value: Review["execution"]) => {
    if (value === "marketable")
      return "Bei diesem Kurs sofort ausführbar (interne Ausführung)";
    if (value === "resting")
      return "Wird als offene Order geführt, bis ein passender Kurs erreicht ist";
    return "Wartet auf geschlossene Replay-Bars; Ausführung erst beim Fortschalten der Replay-Uhr";
  };

  const locked = handoff !== null;
  const hasAccounts = accounts.length > 0;
  const serverQuote = review?.quote ?? null;
  const buyingPowerCheck =
    review?.checks.find(
      (check) => check.id === "buying_power" || check.label === "Kaufkraft",
    ) ?? null;
  const problemChecks =
    review?.checks.filter((check) => check.status !== "ok") ?? [];

  return (
    <div className="fin" aria-busy={reviewing || submitting}>
      <FinPageHead
        title="Orderprüfung"
        subtitle="Unverbindliche Prüfung von Market-, Limit-, Stop- und Bracket-Orders. Erst die ausdrückliche Bestätigung legt genau eine interne oder Replay-Order an – keine Broker-Order."
      >
        <Button onClick={accountsState.reload} disabled={accountsState.loading}>
          <RefreshCw />
          Konten neu laden
        </Button>
        {(hasAccounts || creating) && (
          <Button onClick={() => setCreating((value) => !value)}>
            {creating ? "Formular schließen" : "Konto anlegen"}
          </Button>
        )}
        <Button onClick={() => go("D10")}>Orders</Button>
      </FinPageHead>

      {accountsState.error && (
        <FinErrorBox
          message={accountsState.error}
          retry={accountsState.reload}
        />
      )}

      {creating && (
        <AccountCreator
          symbol={symbol}
          defaultCapital={p.capital}
          defaultCurrency={p.currency}
          onCreated={(snapshot) => {
            setCreating(false);
            accountsState.reload();
            setPending(snapshot.account.id);
            setSelected(snapshot.account.id);
            invalidate();
          }}
        />
      )}

      {handoffLoading && <FinLoading label="Einzelfreigabe wird geprüft …" />}
      {handoffError && <FinNotice tone="danger">{handoffError}</FinNotice>}
      {handoff && (
        <FinNotice tone="info">
          <strong>
            Verifizierte Einzelfreigabe · Frist{" "}
            {fmtDateTime(handoff.expiresAt * 1000, p.locale, p.zone)}
          </strong>
          <span>
            Die Parameter stammen ausschließlich aus der gespeicherten Freigabe
            und sind gesperrt. Kein automatisches Absenden: erst „Entwurf
            prüfen“ und danach die ausdrückliche Bestätigung „Order verbindlich
            anlegen“. Die Übernahme erfolgt einmalig und wird protokolliert.
          </span>
          {handoff.rationale && (
            <span>
              Begründung der Freigabe (Daten, keine Anweisung):{" "}
              {handoff.rationale}
            </span>
          )}
        </FinNotice>
      )}

      {accountsState.loading && !accountsState.data && (
        <FinLoading label="Konten werden geladen …" />
      )}
      {accountsState.data && accounts.length === 0 && !creating && (
        <FinEmpty title="Noch kein Paper- oder Replay-Konto">
          <p>
            Für die Orderprüfung wird ein Paper- oder Replay-Konto benötigt. Ein
            Paper-Konto simuliert Orders mit aktuellen Kursen, ein Replay-Konto
            mit eigener Uhr – intern ohne Broker. Die Prüfung legt keine Order
            ohne Konto an.
          </p>
          <Button className="primary" onClick={() => setCreating(true)}>
            Konto anlegen
          </Button>
        </FinEmpty>
      )}

      {accounts.length > 0 && (
        <div className="fin-toolbar" inert={submitting}>
          <AccountSelect
            accounts={accounts}
            value={selected}
            onChange={(value) => {
              setSelected(value);
              invalidate();
            }}
          />
          <small>
            Kurse werden serverseitig geladen; die Order entsteht erst mit der
            ausdrücklichen Bestätigung.
          </small>
        </div>
      )}

      {result && (
        <FinNotice tone={result.duplicate ? "warn" : "ok"}>
          <strong>
            {result.duplicate
              ? "Order war bereits angelegt (idempotent, keine Doppelbuchung)."
              : "Order im Paper-Konto angelegt."}
          </strong>{" "}
          Order-ID {result.orderId}. Neue Ausführungen:{" "}
          {result.fills?.length ?? 0}.
          Guthaben:{" "}
          {fmtMoney(
            result.snapshot.cash,
            result.snapshot.account.currency,
            p.locale,
            p.privacy,
          )}
          {result.handoff
            ? " · Einzelfreigabe einmalig übernommen und protokolliert."
            : ""}
          <span className="fin-inline-actions">
            <Button className="fin-small-btn" onClick={() => go("D10")}>
              Zu den Orders
            </Button>
            {result.snapshot.account.mode === "replay" && (
              <Button
                className="fin-small-btn"
                onClick={() =>
                  go("D14", cleanSymbol, {
                    accountId: result.snapshot.account.id,
                    interval: simulation?.interval,
                  })
                }
              >
                Replay starten
              </Button>
            )}
          </span>
        </FinNotice>
      )}

      <div className="fin-review-grid">
        <Panel
          title={
            locked
              ? "Order-Entwurf (aus verifizierter Freigabe)"
              : "Order-Entwurf"
          }
        >
          <form
            className="fin-form fin-ticket fin-ticket-compact"
            onSubmit={runReview}
            inert={submitting}
          >
            <div className="fin-grid">
              <Field label="Symbol">
                <input
                  required
                  disabled={locked}
                  value={symbol}
                  maxLength={31}
                  placeholder="z. B. AAPL"
                  onChange={(e) => {
                    setSymbol(e.target.value.toUpperCase());
                    invalidate();
                  }}
                />
              </Field>
              <Field label="Richtung">
                <select
                  disabled={locked}
                  value={side}
                  onChange={(e) => {
                    const next = e.target.value as "buy" | "sell";
                    setSide(next);
                    if (next === "sell") setUseBracket(false);
                    invalidate();
                  }}
                >
                  <option value="buy">Kauf</option>
                  <option value="sell">Verkauf</option>
                </select>
              </Field>
              <Field label="Ordertyp">
                <select
                  disabled={locked}
                  value={type}
                  onChange={(e) => {
                    setType(e.target.value as "market" | "limit" | "stop");
                    invalidate();
                  }}
                >
                  <option value="market">Market</option>
                  <option value="limit">Limit</option>
                  <option value="stop">Stop</option>
                </select>
              </Field>
              <Field label="Stückzahl">
                <input
                  required
                  disabled={locked}
                  inputMode="decimal"
                  value={quantity}
                  placeholder="z. B. 10"
                  onChange={(e) => {
                    setQuantity(e.target.value);
                    invalidate();
                  }}
                />
              </Field>
              {type === "limit" && (
                <Field label="Limitpreis">
                  <input
                    required
                    disabled={locked}
                    inputMode="decimal"
                    value={limitPrice}
                    onChange={(e) => {
                      setLimitPrice(e.target.value);
                      invalidate();
                    }}
                  />
                </Field>
              )}
              {type === "stop" && (
                <Field label="Stopppreis">
                  <input
                    required
                    disabled={locked}
                    inputMode="decimal"
                    value={stopPrice}
                    onChange={(e) => {
                      setStopPrice(e.target.value);
                      invalidate();
                    }}
                  />
                </Field>
              )}
              <Field label="Gültigkeit">
                <select
                  disabled={locked}
                  value={timeInForce}
                  onChange={(e) => {
                    setTimeInForce(e.target.value as TimeInForce);
                    invalidate();
                  }}
                >
                  <option value="gtc">GTC (bis Storno)</option>
                  <option value="day">Tag (bis 00:00 UTC)</option>
                </select>
              </Field>
            </div>
            {timeInForce === "day" && (
              <p className="fin-hint fin-hint-tight">
                Tag-Order: gültig bis zum Tageswechsel um 00:00 UTC, nicht bis
                Börsenschluss.
              </p>
            )}

            {!locked && side === "buy" && (
              <div className="fin-bracket">
                <label
                  className="fin-check-label"
                  title="OCO (One Cancels Other): Gekoppelte Ausstiegsorders; wird eine Order ausgeführt, storniert die Simulation die andere."
                >
                  <input
                    type="checkbox"
                    checked={useBracket}
                    onChange={(e) => {
                      setUseBracket(e.target.checked);
                      invalidate();
                    }}
                  />
                  Bracket: Take-Profit und Stop-Loss als OCO-Ausstiegsorders
                </label>
                <p className="fin-hint fin-hint-tight">
                  OCO (One Cancels Other): Take-Profit und Stop-Loss sind
                  gekoppelt. Wird eine Ausstiegsorder ausgeführt, wird die andere
                  automatisch storniert.
                </p>
                {useBracket && (
                  <>
                    <div className="fin-grid">
                      <Field label="Take-Profit (Verkauf Limit)">
                        <input
                          required
                          inputMode="decimal"
                          value={takeProfit}
                          onChange={(e) => {
                            setTakeProfit(e.target.value);
                            invalidate();
                          }}
                        />
                      </Field>
                      <Field label="Stop-Loss (Verkauf Stop)">
                        <input
                          required
                          inputMode="decimal"
                          value={stopLoss}
                          onChange={(e) => {
                            setStopLoss(e.target.value);
                            invalidate();
                          }}
                        />
                      </Field>
                    </div>
                    <p className="fin-hint">
                      OCO-Paar je Einstiegs-Ausführung (TP-Limit, SL-Stop, GTC).
                      Bei gleichzeitiger Berührung wird konservativ zuerst der
                      Stop-Loss ausgeführt.
                    </p>
                  </>
                )}
              </div>
            )}

            {account?.mode === "replay" && (
              <p className="fin-hint">
                Replay: kein Live-Kurs; Ausführung nur mit geschlossenen Bars
                bis zur Replay-Uhrzeit.
              </p>
            )}

            {formError && <FinNotice tone="danger">{formError}</FinNotice>}
            <div className="fin-row fin-wrap">
              <Button
                type="submit"
                disabled={reviewing || submitting || !account || handoffLoading}
              >
                {reviewing
                  ? "Prüfung läuft …"
                  : locked
                    ? "Freigabe-Entwurf prüfen (unverbindlich)"
                    : "Entwurf prüfen (unverbindlich)"}
              </Button>
              {review && (
                <Button
                  className="primary"
                  type="button"
                  disabled={!review.valid || !review.reviewId || submitting}
                  onClick={() => void submitOrder()}
                >
                  {submitting
                    ? "Order wird angelegt …"
                    : locked
                      ? "Freigabe verbindlich bestätigen (interne Order)"
                      : "Order verbindlich anlegen"}
                </Button>
              )}
            </div>
            {review && (
              <p className="fin-hint">
                Die Prüfung speichert kurzzeitig Konto, Parameter, Kurs und
                Preisschutz und legt noch keine Order an. Erst die Bestätigung
                schreibt genau eine Order; nach Ablauf oder Kursabweichung ist
                eine erneute Prüfung nötig.
                {locked &&
                  " Einzelfreigabe: gespeicherte Parameter, einmalige protokollierte Bestätigung."}
              </p>
            )}
          </form>
        </Panel>

        <div className="fin-stack fin-review-side">
          <Panel
            title={
              mode === "replay"
                ? "Preis & Kaufkraft · Replay"
                : "Preis & Kaufkraft"
            }
          >
            {!account && <p className="fin-note">Kein Konto gewählt.</p>}
            {account?.mode === "paper" && (
              <>
                {serverQuote && !reviewing ? (
                  <div className="fin-price-card">
                    <div className="fin-quote-strip fin-quote-strip-4">
                      <div>
                        <span>Geld / Brief</span>
                        <strong>
                          {fmtPrice(serverQuote.bid, p.locale)} /{" "}
                          {fmtPrice(serverQuote.ask, p.locale)}{" "}
                          {serverQuote.currency}
                        </strong>
                      </div>
                      <div>
                        <span>Letzter Kurs</span>
                        <strong>
                          {fmtPrice(serverQuote.price, p.locale)}{" "}
                          {serverQuote.currency}
                        </strong>
                      </div>
                      <div>
                        <span>Zeit · Feed</span>
                        <strong>
                          {fmtQuoteTime(serverQuote.time, p.locale, p.zone)} ·{" "}
                          {serverQuote.feed}
                        </strong>
                      </div>
                      <div>
                        <span>Status</span>
                        <strong>
                          {serverQuote.delayed ? (
                            <FinBadge tone="warn">Verzögert</FinBadge>
                          ) : (
                            <FinBadge tone="ok">Unverzögert</FinBadge>
                          )}
                        </strong>
                      </div>
                    </div>
                    <small className="fin-hint">
                      Serverseitiger Kurs-Snapshot (Stand{" "}
                      {fmtDateTime(serverQuote.time, p.locale, p.zone)}).
                      Verzögerte, ersetzte und veraltete Kurse werden für die Ausführung
                      abgelehnt; bei Bestätigung gilt der Preisschutz.
                    </small>
                  </div>
                ) : (
                  <p className="fin-hint">
                    Der verbindliche Kurs wird bei „Entwurf prüfen“ serverseitig
                    frisch geladen (unverzögert, Originalquelle). Browser-Kurse
                    werden nicht verwendet.
                  </p>
                )}
              </>
            )}
            {account?.mode === "replay" && (
              <p className="fin-hint">
                Kein Live-Kurs: Orders werden nur mit geschlossenen Bars bis zur
                Replay-Uhrzeit ausgeführt (Öffnung + Bardauer ≤ Uhr). Offene
                oder zukünftige Bars werden abgelehnt. Kontowährung:{" "}
                {account.currency}.
              </p>
            )}
            <div className="fin-buying-power">
              <div className="fin-buying-power-head">
                <span>Kaufkraft</span>
                {buyingPowerCheck ? (
                  <FinBadge
                    tone={
                      buyingPowerCheck.status === "ok"
                        ? "ok"
                        : buyingPowerCheck.status === "warn"
                          ? "warn"
                          : "danger"
                    }
                  >
                    {buyingPowerCheck.status === "ok"
                      ? "ausreichend"
                      : buyingPowerCheck.status === "warn"
                        ? "Hinweis"
                        : "nicht ausreichend"}
                  </FinBadge>
                ) : (
                  <FinBadge tone="muted">
                    {!account ? "Konto erforderlich" : reviewing ? "Wird geprüft"
                      : review ? "Keine Angabe" : "Noch nicht geprüft"}
                  </FinBadge>
                )}
              </div>
              <p>
                {buyingPowerCheck
                  ? buyingPowerCheck.detail
                  : "Kaufkraft inkl. Reservierungen offener Orders wird bei der Entwurfsprüfung serverseitig berechnet."}
              </p>
            </div>
          </Panel>

          <Panel title="Prüfung (unverbindlich)">
            {!review && !reviewing && (
              <p className="fin-note">
                Noch kein Entwurf geprüft. Änderungen am Entwurf verwerfen die
                Prüfung; die Prüfung selbst speichert nichts.
              </p>
            )}
            {reviewing && <FinLoading label="Entwurf wird geprüft …" />}
            {review && (
              <div className="fin-review fin-review-compact">
                <div className="fin-review-head">
                  <FinBadge tone={review.valid ? "ok" : "danger"}>
                    {review.valid
                      ? "Prüfung ohne Fehler"
                      : "Prüfung mit Fehlern"}
                  </FinBadge>
                  <FinBadge tone="info">
                    {executionLabel(review.execution)}
                  </FinBadge>
                </div>
                <div className="fin-review-kpis">
                  <div className="fin-review-kpi fin-review-kpi-price">
                    <span>
                      {review.estimate ? "Geschätzter Preis" : "Referenzpreis"}
                    </span>
                    <strong>
                      {fmtPrice(
                        review.estimate?.estimatedPrice ??
                          review.estimate?.referencePrice ??
                          review.priceProtection?.referencePrice ??
                          review.quote?.price ??
                          null,
                        p.locale,
                      )}{" "}
                      {review.draft.currency}
                    </strong>
                    {review.estimate && (
                      <small>
                        Referenz{" "}
                        {fmtPrice(review.estimate.referencePrice, p.locale)} ·{" "}
                        {review.estimate.referenceBasis}
                      </small>
                    )}
                  </div>
                  <div className="fin-review-kpi">
                    <span>
                      {review.draft.side === "buy"
                        ? "Gesamtbelastung"
                        : "Nettoerlös"}
                    </span>
                    <strong>
                      {review.estimate
                        ? fmtMoney(
                            review.estimate.total,
                            review.draft.currency,
                            p.locale,
                            p.privacy,
                          )
                        : "—"}
                    </strong>
                    {review.estimate && (
                      <small>
                        Brutto{" "}
                        {fmtMoney(
                          review.estimate.notional,
                          review.draft.currency,
                          p.locale,
                          p.privacy,
                        )}{" "}
                        · Gebühr{" "}
                        {fmtMoney(
                          review.estimate.fee,
                          review.draft.currency,
                          p.locale,
                          p.privacy,
                        )}
                      </small>
                    )}
                  </div>
                  <div className="fin-review-kpi">
                    <span>Entwurf</span>
                    <strong>
                      {review.draft.side === "buy" ? "Kauf" : "Verkauf"}{" "}
                      {fmtQty(review.draft.quantity, p.locale)}{" "}
                      {review.draft.symbol}
                    </strong>
                    <small>
                      {review.draft.type.toUpperCase()} ·{" "}
                      {review.draft.timeInForce.toUpperCase()}
                      {review.draft.limitPrice
                        ? ` · Limit ${fmtPrice(review.draft.limitPrice, p.locale)}`
                        : ""}
                      {review.draft.stopPrice
                        ? ` · Stop ${fmtPrice(review.draft.stopPrice, p.locale)}`
                        : ""}
                    </small>
                  </div>
                  <div className="fin-review-kpi">
                    <span>Bestätigung gültig bis</span>
                    <strong>
                      {review.expiresAt !== null
                        ? fmtQuoteTime(
                            review.expiresAt * 1000,
                            p.locale,
                            p.zone,
                          )
                        : "—"}
                    </strong>
                    <small>
                      {review.expiresAt !== null
                        ? fmtDateTime(review.expiresAt * 1000, p.locale, p.zone)
                        : "Keine Review-ID"}
                      {review.reviewId
                        ? ` · ${review.reviewId.slice(0, 12)}…`
                        : ""}
                    </small>
                  </div>
                </div>
                {problemChecks.length > 0 && (
                  <ul className="fin-checks fin-checks-compact">
                    {problemChecks.map((check) => (
                      <li
                        key={check.id}
                        className={`fin-check fin-check-${check.status}`}
                      >
                        <CheckIcon status={check.status} />
                        <div>
                          <strong>{check.label}</strong>
                          <p>{check.detail}</p>
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
                <details className="fin-review-details">
                  <summary>
                    Alle Prüfdetails ({review.checks.length}) · Preisschutz ·
                    Bracket
                  </summary>
                  <div className="fin-summary-grid fin-summary-compact">
                    {review.draft.bracket && (
                      <>
                        <span>Bracket</span>
                        <strong>
                          TP{" "}
                          {fmtPrice(review.draft.bracket.takeProfit, p.locale)}{" "}
                          · SL{" "}
                          {fmtPrice(review.draft.bracket.stopLoss, p.locale)}
                        </strong>
                      </>
                    )}
                    {review.priceProtection && (
                      <>
                        <span>
                          Preisschutz ({review.priceProtection.referenceBasis})
                        </span>
                        <strong>
                          Referenz{" "}
                          {fmtPrice(
                            review.priceProtection.referencePrice,
                            p.locale,
                          )}{" "}
                          · Toleranz {review.priceProtection.toleranceBps} bp
                          {review.priceProtection.maxPrice
                            ? ` · max. ${fmtPrice(review.priceProtection.maxPrice, p.locale)}`
                            : ""}
                          {review.priceProtection.minPrice
                            ? ` · min. ${fmtPrice(review.priceProtection.minPrice, p.locale)}`
                            : ""}
                        </strong>
                      </>
                    )}
                    {review.handoff && (
                      <>
                        <span>Einzelfreigabe</span>
                        <strong>Einmalig bestätigt</strong>
                      </>
                    )}
                    {review.quoteTime !== null && (
                      <>
                        <span>Kurs-Snapshot</span>
                        <strong>
                          {fmtDateTime(review.quoteTime, p.locale, p.zone)}
                        </strong>
                      </>
                    )}
                    {review.estimate && (
                      <>
                        <span>Referenz ({review.estimate.referenceBasis})</span>
                        <strong>
                          {fmtPrice(review.estimate.referencePrice, p.locale)}{" "}
                          {review.draft.currency}
                        </strong>
                      </>
                    )}
                  </div>
                  <ul className="fin-checks fin-checks-compact">
                    {review.checks.map((check) => (
                      <li
                        key={check.id}
                        className={`fin-check fin-check-${check.status}`}
                      >
                        <CheckIcon status={check.status} />
                        <div>
                          <strong>
                            {check.label}{" "}
                            <small>
                              {check.status === "ok"
                                ? "OK"
                                : check.status === "warn"
                                  ? "Hinweis"
                                  : "Fehler"}
                            </small>
                          </strong>
                          <p>{check.detail}</p>
                        </div>
                      </li>
                    ))}
                  </ul>
                </details>
                {!review.valid && (
                  <FinNotice tone="danger">
                    <Info /> Mindestens eine Prüfung ist fehlgeschlagen. Entwurf
                    anpassen und erneut prüfen.
                  </FinNotice>
                )}
              </div>
            )}
          </Panel>
        </div>
      </div>
    </div>
  );
}
