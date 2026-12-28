import type { FeatureProps } from "../feature";
import { PineAlerts } from "./alerts";
import { PineBacktest } from "./backtest";
import { PineDebugger } from "./debugger";
import { PineReplay } from "./replay";
import { PineStudio } from "./studio";
import "./pine.css";

export default function PineModule(props: FeatureProps) {
  switch (props.page) {
    case "D06":
      return <PineAlerts {...props} />;
    case "D07":
      return <PineReplay {...props} />;
    case "D18":
      return <PineStudio {...props} />;
    case "D19":
      return <PineDebugger {...props} />;
    case "D28":
      return <PineBacktest {...props} />;
    default:
      return null;
  }
}
