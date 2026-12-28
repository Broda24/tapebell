import { useEffect, useState } from "react";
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
import { fmtClock, fmtMoney, fmtSignedMoney } from "./format";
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
    <div className="fin-stack">
      <div className="fin-account-bar">
        <div className="fin-account-meta">
          <FinBadge tone={account.mode === "replay" ? "info" : "ok"}>
            {account.mode === "replay" ? "Replay-Konto" : "Paper-Konto"}
          </FinBadge>
          <span>
            {account.name} · {account.currency}
          </span>
          <small>
            Gebühren {account.feeBps} bp · Slippage {account.slippageBps} bp ·
            Liquiditätsanteil {account.participationBps} bp
          </small>
          {account.mode === "replay" && account.clock !== null && (
            <small>
              Replay-Uhr: {fmtClock(account.clock, p.locale, p.zone)}
              {account.replayEnd !== null
                ? ` · Ende ${fmtClock(account.replayEnd, p.locale, p.zone)}`
                : ""}
            </small>
          )}
        </div>
        <Button onClick={state.reload} disabled={state.loading}>
          <RefreshCw />
          {state.loading ? "Lädt …" : "Neu laden"}
        </Button>
      </div>

      {state.error && (
        <FinErrorBox message={state.error} retry={state.reload} />
      )}
      {actionError && <FinNotice tone="danger">{actionError}</FinNotice>}
      {notice && <FinNotice tone="ok">{notice}</FinNotice>}

      <div className="fin-metrics">
        <div className="fin-metric">
          <span>Verfügbares Guthaben</span>
          <strong>
            {fmtMoney(snapshot.cash, account.currency, p.locale, p.privacy)}
          </strong>
          <small>
            Startkapital{" "}
            {fmtMoney(account.capital, account.currency, p.locale, p.privacy)}
          </small>
        </div>
        <div className="fin-metric">
          <span>Realisierter Gewinn/Verlust</span>
          <strong>
            {fmtSignedMoney(
              snapshot.realizedPnl,
              account.currency,
              p.locale,
              p.privacy,
            )}
          </strong>
          <small>Average-Cost-Methode, Verkaufsgebühren abgezogen</small>
        </div>
        <div className="fin-metric">
          <span>Offene Orders</span>
          <strong>{openCount}</strong>
          <small>{snapshot.orders.length} Orders insgesamt</small>
        </div>
        <div className="fin-metric">
          <span>Ausführungen</span>
          <strong>{snapshot.fills.length}</strong>
          <small>Buchungen im Journal (neueste zuerst)</small>
        </div>
      </div>

      <Panel
        title="Offene Orders"
        action={
          <small>Status und Journal stammen aus derselben Serverantwort.</small>
        }
      >
        <OpenOrdersTable
          snapshot={snapshot}
          locale={p.locale}
          zone={p.zone}
          busyId={busyId}
          onCancel={cancel}
        />
      </Panel>

      <Panel title="Positionen">
        <PositionsTable
          snapshot={snapshot}
          locale={p.locale}
          privacy={p.privacy}
        />
      </Panel>

      <Panel title="Orderhistorie">
        <OrderHistoryTable
          snapshot={snapshot}
          locale={p.locale}
          zone={p.zone}
        />
      </Panel>

      <Panel title="Journal (Fills)">
        <FillsTable
          snapshot={snapshot}
          locale={p.locale}
          zone={p.zone}
          privacy={p.privacy}
        />
      </Panel>
    </div>
  );
}

export function OrdersPage({ p, go }: FeatureProps) {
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

  return (
    <div className="fin">
      <FinPageHead
        title="Paper-Orders"
        subtitle="D10 · Orderverwaltung, Positionen, Status und Journal der internen Paper-Simulation. Keine Broker-Anbindung, kein Live-Handel."
      >
        <Button onClick={accountsState.reload} disabled={accountsState.loading}>
          <RefreshCw />
          Konten neu laden
        </Button>
        <Button onClick={() => setCreating((value) => !value)}>
          <Plus />
          {creating ? "Formular schließen" : "Konto anlegen"}
        </Button>
        <Button className="primary" onClick={() => go("D11")}>
          Neue Order prüfen
        </Button>
        <Button onClick={() => go("D14")}>Simulation / Replay</Button>
      </FinPageHead>

      {accountsState.error && (
        <FinErrorBox
          message={accountsState.error}
          retry={accountsState.reload}
        />
      )}

      {creating && (
        <AccountCreator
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
        <FinLoading label="Paper-Konten werden geladen …" />
      )}

      {accountsState.data && accounts.length === 0 && !creating && (
        <FinEmpty>
          <p>
            Noch kein Paper- oder Replay-Konto vorhanden. Ein Konto ist die
            Voraussetzung für Orders, Fills und Replay.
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
