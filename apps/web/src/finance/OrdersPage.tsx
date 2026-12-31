import { useEffect, useMemo, useState } from "react";
import { Decimal } from "decimal.js";
import { Plus, RefreshCw } from "lucide-react";
import { Button, Panel } from "@tapebell/ui";
import type { FeatureProps } from "../feature";
import { AccountCreator, AccountSelect } from "./accounts";
import {
  fin,
  type AccountSettings,
  type AccountSnapshot,
  type OrderView,
} from "./api";
import {
  fmtClock,
  fmtDecimal,
  fmtMoney,
  fmtSignedMoney,
  fmtWeight,
} from "./format";
import { useLoad } from "./hooks";
import {
  FillsTable,
  OpenOrdersTable,
  OrderHistoryTable,
  PositionsTable,
} from "./paperUi";
import {
  FinBadge,
  FinEmpty,
  FinError as FinErrorBox,
  FinLoading,
  FinNotice,
  FinPageHead,
  FinTabs,
} from "./ui";

function AccountDetails({
  accountId,
  p,
}: {
  accountId: string;
  p: FeatureProps["p"];
}) {
  const state = useLoad(
    (signal) =>
      fin<AccountSnapshot>(
        `paper/accounts/${encodeURIComponent(accountId)}`,
        undefined,
        signal,
      ),
    [accountId],
  );
  const [busyId, setBusyId] = useState("");
  const [notice, setNotice] = useState("");
  const [actionError, setActionError] = useState("");
  const [historyTab, setHistoryTab] = useState<"history" | "journal">(
    "history",
  );

  async function cancel(order: OrderView) {
    if (
      !confirm(
        `Order ${order.id} (${order.symbol}) im Paper-Konto stornieren? Offene Bracket-Kinder werden ebenfalls storniert.`,
      )
    )
      return;
    setBusyId(order.id);
    setActionError("");
    setNotice("");
    try {
      const result = await fin<{
        snapshot: AccountSnapshot;
        cancelledChildren: number;
      }>(`paper/orders/${encodeURIComponent(order.id)}/cancel`, { accountId });
      state.update(result.snapshot);
      setNotice(
        result.cancelledChildren > 0
          ? `Order storniert; ${result.cancelledChildren} verknüpfte Bracket-Order(s) ebenfalls storniert.`
          : "Order storniert. Positionen, Status und Journal wurden neu geladen.",
      );
    } catch (cause) {
      setActionError(
        cause instanceof Error ? cause.message : "Stornierung fehlgeschlagen.",
      );
    } finally {
      setBusyId("");
    }
  }

  if (state.loading && !state.data)
    return <FinLoading label="Konto und Orders werden geladen …" />;
  if (state.error && !state.data)
    return <FinErrorBox message={state.error} retry={state.reload} />;
  if (!state.data) return null;
  const snapshot = state.data;
  const account = snapshot.account;
  const openCount = snapshot.orders.filter(
    (order) => order.state === "open" || order.state === "partial",
  ).length;
  return (
    <AccountDetailsContent
      snapshot={snapshot}
      account={account}
      openCount={openCount}
      busyId={busyId}
      historyTab={historyTab}
      setHistoryTab={setHistoryTab}
      stateLoading={state.loading}
      reload={state.reload}
      error={state.error}
      actionError={actionError}
      notice={notice}
      p={p}
      cancel={cancel}
    />
  );
}

function AccountDetailsContent({
  snapshot,
  account,
  openCount,
  busyId,
  historyTab,
  setHistoryTab,
  stateLoading,
  reload,
  error,
  actionError,
  notice,
  p,
  cancel,
}: {
  snapshot: AccountSnapshot;
  account: AccountSnapshot["account"];
  openCount: number;
  busyId: string;
  historyTab: "history" | "journal";
  setHistoryTab: (tab: "history" | "journal") => void;
  stateLoading: boolean;
  reload: () => void;
  error: string;
  actionError: string;
  notice: string;
  p: FeatureProps["p"];
  cancel: (order: OrderView) => void;
}) {
  const summary = useMemo(() => {
    const positionsCost = snapshot.positions.reduce(
      (sum, position) => sum.plus(position.costBasis),
      new Decimal(0),
    );
    const capital = new Decimal(account.capital);
    const largest = snapshot.positions.reduce<{
      symbol: string;
      costBasis: Decimal;
    } | null>((best, position) => {
      const cost = new Decimal(position.costBasis);
      return !best || cost.gt(best.costBasis)
        ? { symbol: position.symbol, costBasis: cost }
        : best;
    }, null);
    return {
      positionsCost,
      investRatio:
        capital.gt(0) && positionsCost.gt(0)
          ? fmtWeight(positionsCost.div(capital).toString(), p.locale)
          : "—",
      largestLabel: largest
        ? `${largest.symbol} · ${positionsCost.gt(0) ? fmtWeight(largest.costBasis.div(positionsCost).toString(), p.locale) : "—"}`
        : "—",
    };
  }, [account.capital, p.locale, snapshot.positions]);

  return (
    <div className="fin-stack">
      {error && <FinErrorBox message={error} retry={reload} />}
      {actionError && <FinNotice tone="danger">{actionError}</FinNotice>}
      {notice && <FinNotice tone="ok">{notice}</FinNotice>}

      <div className="fin-orders-layout">
        <div className="fin-stack fin-orders-main">
          <div className="fin-two-col fin-orders-top">
            <Panel
              title={`Offene Orders (${openCount})`}
              action={<small>Status und Journal aus derselben Antwort</small>}
            >
              <OpenOrdersTable
                snapshot={snapshot}
                locale={p.locale}
                zone={p.zone}
                busyId={busyId}
                onCancel={cancel}
              />
            </Panel>
            <Panel title={`Positionen (${snapshot.positions.length})`}>
              <PositionsTable
                snapshot={snapshot}
                locale={p.locale}
                privacy={p.privacy}
              />
            </Panel>
          </div>

          <Panel
            title="Orders & Journal"
            action={
              <FinTabs
                label="Orderdetails"
                active={historyTab}
                onChange={setHistoryTab}
                items={[
                  {
                    id: "history",
                    label: `Orderhistorie (${snapshot.orders.length - openCount})`,
                  },
                  {
                    id: "journal",
                    label: `Journal (${snapshot.fills.length})`,
                  },
                ]}
              />
            }
          >
            {historyTab === "history" ? (
              <OrderHistoryTable
                snapshot={snapshot}
                locale={p.locale}
                zone={p.zone}
              />
            ) : (
              <FillsTable
                snapshot={snapshot}
                locale={p.locale}
                zone={p.zone}
                privacy={p.privacy}
              />
            )}
          </Panel>
        </div>

        <aside className="fin-stack fin-orders-side">
          <Panel
            title="Konto"
            action={
              <Button onClick={reload} disabled={stateLoading}>
                <RefreshCw />
                {stateLoading ? "Lädt …" : "Neu laden"}
              </Button>
            }
          >
            <div className="fin-side-section">
              <div className="fin-account-meta">
                <FinBadge tone={account.mode === "replay" ? "info" : "ok"}>
                  {account.mode === "replay" ? "Replay-Konto" : "Paper-Konto"}
                </FinBadge>
                <strong>
                  {account.name} · {account.currency}
                </strong>
              </div>
              <div className="fin-summary-grid fin-summary-compact">
                <span>Verfügbares Guthaben</span>
                <strong>
                  {fmtMoney(
                    snapshot.cash,
                    account.currency,
                    p.locale,
                    p.privacy,
                  )}
                </strong>
                <span>Startkapital</span>
                <strong>
                  {fmtMoney(
                    account.capital,
                    account.currency,
                    p.locale,
                    p.privacy,
                  )}
                </strong>
                <span>Realisiert (Average Cost)</span>
                <strong>
                  {fmtSignedMoney(
                    snapshot.realizedPnl,
                    account.currency,
                    p.locale,
                    p.privacy,
                  )}
                </strong>
                <span>Gebühren / Slippage</span>
                <strong>
                  {fmtDecimal(account.feeBps, p.locale, 0, 2)} bp /{" "}
                  {fmtDecimal(account.slippageBps, p.locale, 0, 2)} bp
                </strong>
                <span>Liquiditätsanteil</span>
                <strong>
                  {fmtDecimal(account.participationBps, p.locale, 0, 2)} bp
                </strong>
                {account.mode === "replay" && account.clock !== null && (
                  <>
                    <span>Replay-Uhr</span>
                    <strong>
                      {fmtClock(account.clock, p.locale, p.zone)}
                      {account.replayEnd !== null
                        ? ` · Ende ${fmtClock(account.replayEnd, p.locale, p.zone)}`
                        : ""}
                    </strong>
                  </>
                )}
              </div>
            </div>
          </Panel>

          <Panel title="Risiko (Einstand)">
            <div className="fin-side-section">
              <div className="fin-kpi-grid fin-kpi-grid-2">
                <div className="fin-kpi">
                  <span>Einstand Positionen</span>
                  <strong>
                    {fmtMoney(
                      summary.positionsCost.toFixed(2),
                      account.currency,
                      p.locale,
                      p.privacy,
                    )}
                  </strong>
                  <small>ohne Marktbewertung</small>
                </div>
                <div className="fin-kpi">
                  <span>Investitionsquote</span>
                  <strong>{summary.investRatio}</strong>
                  <small>Einstand / Startkapital</small>
                </div>
                <div className="fin-kpi">
                  <span>Größter Posten</span>
                  <strong>{summary.largestLabel}</strong>
                  <small>Anteil am Einstand</small>
                </div>
                <div className="fin-kpi">
                  <span>Offen / Ausführungen</span>
                  <strong>
                    {openCount} / {snapshot.fills.length}
                  </strong>
                  <small>{snapshot.orders.length} Orders gesamt</small>
                </div>
              </div>
              <p className="fin-hint">
                Interne Paper-Simulation ohne Broker. Risikowerte beziehen sich
                auf den Einstand; Kursrisiko und Marktbewertung sind hier nicht
                enthalten.
              </p>
            </div>
          </Panel>
        </aside>
      </div>
    </div>
  );
}

export function OrdersPage({ p, go, symbol }: FeatureProps) {
  const accountsState = useLoad(
    (signal) =>
      fin<{ accounts: AccountSettings[] }>("paper/accounts", undefined, signal),
    [],
  );
  const accounts = accountsState.data?.accounts ?? [];
  const [selected, setSelected] = useState("");
  const [pending, setPending] = useState("");
  const [creating, setCreating] = useState(false);
  const [notice, setNotice] = useState("");

  useEffect(() => {
    if (!accounts.length) {
      setSelected("");
      return;
    }
    if (pending && accounts.some((account) => account.id === pending)) {
      setSelected(pending);
      setPending("");
      return;
    }
    if (!accounts.some((account) => account.id === selected))
      setSelected(accounts[0].id);
  }, [accounts, selected, pending]);

  const selectedName = accounts.find((a) => a.id === selected)?.name;
  const hasAccounts = accounts.length > 0;

  return (
    <div className="fin">
      <FinPageHead
        title="Orders"
        subtitle="Orderverwaltung, Positionen, Status und Journal für Paper- und Replay-Konten. Interne Simulation ohne Broker-Anbindung."
      >
        <Button onClick={accountsState.reload} disabled={accountsState.loading}>
          <RefreshCw />
          Konten neu laden
        </Button>
        {(hasAccounts || creating) && (
          <Button onClick={() => setCreating((value) => !value)}>
            {!creating && <Plus />}
            {creating ? "Formular schließen" : "Konto anlegen"}
          </Button>
        )}
        <Button
          className={hasAccounts ? "primary" : undefined}
          onClick={() => go("D11")}
          disabled={accountsState.loading || !hasAccounts}
          title={
            accountsState.loading
              ? "Konten werden geladen …"
              : !hasAccounts
                ? "Zuerst ein Paper- oder Replay-Konto anlegen"
                : undefined
          }
        >
          Orderprüfung
        </Button>
        <Button onClick={() => go("D14")}>Handel &amp; Replay</Button>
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
          onCreated={(snapshot: AccountSnapshot) => {
            setCreating(false);
            setNotice(`Konto „${snapshot.account.name}“ wurde angelegt.`);
            accountsState.reload();
            setPending(snapshot.account.id);
            setSelected(snapshot.account.id);
          }}
        />
      )}

      {notice && <FinNotice tone="ok">{notice}</FinNotice>}

      {accountsState.loading && !accountsState.data && (
        <FinLoading label="Konten werden geladen …" />
      )}

      {accountsState.data && accounts.length === 0 && !creating && (
        <FinEmpty title="Noch kein Paper- oder Replay-Konto">
          <p>
            Ein Paper-Konto simuliert Orders mit aktuellen Kursen, ein
            Replay-Konto mit eigener Uhr und historischen Bars – intern ohne
            Broker. Ein Konto ist die Voraussetzung für Orders, Ausführungen
            und Replay.
          </p>
          <Button className="primary" onClick={() => setCreating(true)}>
            <Plus />
            Konto anlegen
          </Button>
        </FinEmpty>
      )}

      {accounts.length > 0 && (
        <div className="fin-toolbar">
          <AccountSelect
            accounts={accounts}
            value={selected}
            onChange={setSelected}
          />
          <small>
            {selectedName
              ? "Kontowechsel lädt Status, Positionen und Journal neu vom Server."
              : ""}
          </small>
        </div>
      )}

      {selected && <AccountDetails key={selected} accountId={selected} p={p} />}
    </div>
  );
}
