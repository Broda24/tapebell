import type { FeatureProps } from "../feature";
import "./finance.css";
import { OrdersPage } from "./OrdersPage";
import { ReviewPage } from "./ReviewPage";
import { DepthPage } from "./DepthPage";
import { PortfolioPage } from "./PortfolioPage";
import { SimPage } from "./SimPage";
import { RiskPage } from "./RiskPage";

/**
 * Modul finance (Phase 4): D10 Paper-Orders, D11 Orderprüfung, D12 Orderbuch,
 * D13 Portfolio (manuell/CSV), D14 Paper Trading & Replay, D24 Risiko.
 * Ausschließlich Paper-Simulation und manuelle Depots; kein Live-Handel.
 */
export default function FinanceFeature(props: FeatureProps) {
  switch (props.page) {
    case "D10":
      return <OrdersPage {...props} />;
    case "D11":
      return <ReviewPage {...props} />;
    case "D12":
      return <DepthPage {...props} />;
    case "D13":
      return <PortfolioPage {...props} />;
    case "D14":
      return <SimPage {...props} />;
    case "D24":
      return <RiskPage {...props} />;
    default:
      return null;
  }
}
