import type { FeatureProps } from "../feature";
import { registerMarketChartTypes } from "./chartTypes";
import { ChartsPage } from "./ChartsPage";
import { DrawingsPage } from "./DrawingsPage";
import { registerMarketDrawingTools } from "./drawingTools";
import { IndicatorsPage } from "./IndicatorsPage";
import { MultiChartPage } from "./MultiChartPage";
import { ProvidersPage } from "./ProvidersPage";
import { RoutingPage } from "./RoutingPage";
import { SearchPage } from "./SearchPage";
import "./market.css";

registerMarketChartTypes();
registerMarketDrawingTools();

export function MarketFeature(props: FeatureProps) {
  switch (props.page) {
    case "D02":
      return <MultiChartPage {...props} />;
    case "D03":
      return <SearchPage {...props} />;
    case "D04":
      return <IndicatorsPage {...props} />;
    case "D05":
      return <DrawingsPage {...props} />;
    case "D20":
      return <ProvidersPage {...props} />;
    case "D21":
      return <RoutingPage {...props} />;
    case "D01":
    default:
      return <ChartsPage {...props} />;
  }
}

export default MarketFeature;
