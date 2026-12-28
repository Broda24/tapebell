import { Button } from "@tapebell/ui";
import type { AccountSnapshot, OrderView } from "./api";
import {
  fmtDateTime,
  fmtMoney,
  fmtPrice,
  fmtQty,
  fmtSignedMoney,
  legLabels,
  orderStateLabels,
  orderTypeLabels,
  sideLabels,
  stateTone,
  tifLabels,
} from "./format";
import { FinBadge, FinEmpty } from "./ui";

function priceLabel(order: OrderView, locale: string): string {
  const parts: string[] = [];
  if (order.limitPrice)
    parts.push(`Limit ${fmtPrice(order.limitPrice, locale)}`);
  if (order.stopPrice) parts.push(`Stop ${fmtPrice(order.stopPrice, locale)}`);
  if (order.bracket)
    parts.push(
      `TP ${fmtPrice(order.bracket.takeProfit, locale)} / SL ${fmtPrice(order.bracket.stopLoss, locale)}`,
    );
  return parts.length ? parts.join(" · ") : "—";
}

function reasonLabel(reason: string | null): string {
  switch (reason) {
    case "cancelled":
      return "Manuell storniert";
    case "parent_cancelled":
      return "Einstieg storniert";
    case "oco":
      return "OCO-Geschwister ausgeführt";
    case "day_expired":
      return "Tagesorder abgelaufen";
    default:
      return reason ?? "—";
  }
}

export function OpenOrdersTable({
  snapshot,
  locale,
  zone,
  busyId,
  onCancel,
}: {
  snapshot: AccountSnapshot;
  locale: string;
  zone: string;
  busyId?: string;
  onCancel?: (order: OrderView) => void;
}) {
  const orders = snapshot.orders.filter(
    (order) => order.state === "open" || order.state === "partial",
  );
  if (!orders.length)
    return <FinEmpty>Keine offenen Orders in diesem Konto.</FinEmpty>;
  return (
    <div className="fin-table-wrap">
      <table className="fin-table">
        <thead>
          <tr>
            <th>Symbol</th>
            <th>Seite</th>
            <th>Typ</th>
            <th>Status</th>
            <th>Menge</th>
            <th>Gefüllt</th>
            <th>Rest</th>
            <th>Preis / Bracket</th>
            <th>Gültigkeit</th>
            <th>Erstellt</th>
            {onCancel && <th>Aktion</th>}
          </tr>
        </thead>
        <tbody>
          {orders.map((order) => (
            <tr key={order.id}>
              <td>
                <strong>{order.symbol}</strong>
                {order.leg !== "entry" && (
                  <small className="fin-sub">
                    {legLabels[order.leg]} · Parent {order.parentId}
                  </small>
                )}
              </td>
              <td>{sideLabels[order.side]}</td>
              <td>{orderTypeLabels[order.type]}</td>
              <td>
                <FinBadge tone={stateTone(order.state)}>
                  {orderStateLabels[order.state]}
                </FinBadge>
              </td>
              <td>{fmtQty(order.quantity, locale)}</td>
              <td>{fmtQty(order.filledQty, locale)}</td>
              <td>{fmtQty(order.remainingQty, locale)}</td>
              <td>{priceLabel(order, locale)}</td>
              <td>{tifLabels[order.timeInForce]}</td>
              <td>{fmtDateTime(order.createdAt * 1000, locale, zone)}</td>
              {onCancel && (
                <td>
                  <Button
                    className="fin-small-btn"
                    disabled={busyId === order.id}
                    onClick={() => onCancel(order)}
                  >
                    {busyId === order.id ? "…" : "Stornieren"}
                  </Button>
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function OrderHistoryTable({
  snapshot,
  locale,
  zone,
}: {
  snapshot: AccountSnapshot;
  locale: string;
  zone: string;
}) {
  const orders = snapshot.orders
    .filter((order) => order.state !== "open" && order.state !== "partial")
    .slice()
    .reverse();
  if (!orders.length)
    return <FinEmpty>Noch keine abgeschlossenen Orders.</FinEmpty>;
  return (
    <div className="fin-table-wrap">
      <table className="fin-table">
        <thead>
          <tr>
            <th>Symbol</th>
            <th>Seite</th>
            <th>Typ</th>
            <th>Status</th>
            <th>Menge</th>
            <th>Gefüllt</th>
            <th>Storniert</th>
            <th>Preis / Bracket</th>
            <th>Grund</th>
            <th>Erstellt</th>
            <th>Aktualisiert</th>
          </tr>
        </thead>
        <tbody>
          {orders.map((order) => (
            <tr key={order.id}>
              <td>
                <strong>{order.symbol}</strong>
                {order.leg !== "entry" && (
                  <small className="fin-sub">
                    {legLabels[order.leg]} · Parent {order.parentId}
                  </small>
                )}
              </td>
              <td>{sideLabels[order.side]}</td>
              <td>{orderTypeLabels[order.type]}</td>
              <td>
                <FinBadge tone={stateTone(order.state)}>
                  {orderStateLabels[order.state]}
                </FinBadge>
              </td>
              <td>{fmtQty(order.quantity, locale)}</td>
              <td>{fmtQty(order.filledQty, locale)}</td>
              <td>{fmtQty(order.voidedQty, locale)}</td>
              <td>{priceLabel(order, locale)}</td>
              <td>{reasonLabel(order.reason)}</td>
              <td>{fmtDateTime(order.createdAt * 1000, locale, zone)}</td>
              <td>{fmtDateTime(order.updatedAt * 1000, locale, zone)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function FillsTable({
  snapshot,
  locale,
  zone,
  privacy,
  limit = 100,
}: {
  snapshot: AccountSnapshot;
  locale: string;
  zone: string;
  privacy: boolean;
  limit?: number;
}) {
  const fills = snapshot.fills.slice(0, limit);
  if (!fills.length)
    return <FinEmpty>Noch keine Ausführungen (Fills) gebucht.</FinEmpty>;
  return (
    <div className="fin-table-wrap">
      <table className="fin-table">
        <thead>
          <tr>
            <th>Zeit</th>
            <th>Symbol</th>
            <th>Seite</th>
            <th>Typ</th>
            <th>Menge</th>
            <th>Preis</th>
            <th>Gebühr</th>
            <th>Bruttowert</th>
            <th>Order</th>
          </tr>
        </thead>
        <tbody>
          {fills.map((fill) => (
            <tr key={`${fill.orderId}:${fill.id}`}>
              <td>{fmtDateTime(fill.filledAt * 1000, locale, zone)}</td>
              <td>
                <strong>{fill.symbol}</strong>
              </td>
              <td>{sideLabels[fill.side]}</td>
              <td>
                {orderTypeLabels[fill.type]}
                {fill.leg !== "entry" ? ` · ${legLabels[fill.leg]}` : ""}
              </td>
              <td>{fmtQty(fill.quantity, locale)}</td>
              <td>{fmtPrice(fill.price, locale)}</td>
              <td>
                {fmtMoney(fill.fee, snapshot.account.currency, locale, privacy)}
              </td>
              <td>
                {fmtMoney(
                  fill.amount,
                  snapshot.account.currency,
                  locale,
                  privacy,
                )}
              </td>
              <td>
                <small className="fin-mono">{fill.orderId}</small>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function PositionsTable({
  snapshot,
  locale,
  privacy,
}: {
  snapshot: AccountSnapshot;
  locale: string;
  privacy: boolean;
}) {
  const currency = snapshot.account.currency;
  if (!snapshot.positions.length)
    return <FinEmpty>Keine offenen Positionen.</FinEmpty>;
  return (
    <div className="fin-table-wrap">
      <table className="fin-table">
        <thead>
          <tr>
            <th>Symbol</th>
            <th>Stückzahl</th>
            <th>Ø Einstand (inkl. Kaufgebühren)</th>
            <th>Kostenbasis</th>
            <th>Realisiert</th>
          </tr>
        </thead>
        <tbody>
          {snapshot.positions.map((position) => (
            <tr key={position.symbol}>
              <td>
                <strong>{position.symbol}</strong>
              </td>
              <td>{fmtQty(position.quantity, locale)}</td>
              <td>{fmtPrice(position.avgCost, locale)}</td>
              <td>{fmtMoney(position.costBasis, currency, locale, privacy)}</td>
              <td>
                {fmtSignedMoney(
                  position.realizedPnl,
                  currency,
                  locale,
                  privacy,
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
