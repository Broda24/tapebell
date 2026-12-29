import type { FeatureProps } from "../feature";
import { InsightsCalendar } from "./Calendar";
import { InsightsDashboard } from "./Dashboard";
import { InsightsFundamentals } from "./Fundamentals";
import { InsightsMarkets } from "./Markets";
import { InsightsOptions } from "./Options";
import { InsightsScreener } from "./Screener";
import "./insights.css";

/**
 * Insights module entry: D00, D08, D09, D25, D26 and D27.
 * The shell imports only this default component and passes FeatureProps.
 */
export default function Insights(props: FeatureProps) {
  switch (props.page) {
    case "D00":
      return <InsightsDashboard {...props} />;
    case "D08":
      return <InsightsMarkets {...props} />;
    case "D09":
      return <InsightsScreener {...props} />;
    case "D25":
      return <InsightsCalendar {...props} />;
    case "D26":
      return <InsightsFundamentals {...props} />;
    case "D27":
      return <InsightsOptions {...props} />;
    default:
      return (
        <div className="insights-root insights-page">
          <section className="insights-card insights-unsupported">
            <h1>Ansicht nicht verfügbar</h1>
            <p>Diese Ansicht gehört nicht zum Analysebereich.</p>
            <button
              type="button"
              className="primary"
              onClick={() => props.go("D00")}
            >
              Zurück zum Dashboard
            </button>
          </section>
        </div>
      );
  }
}
