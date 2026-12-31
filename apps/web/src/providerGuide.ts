import type { FeatureProps } from "./feature";

type Service =
  | "insights-universe"
  | "insights-news"
  | "insights-yields"
  | "insights-calendar"
  | "alpaca"
  | "finance-l2";

// Hash navigation creates a fresh history entry synchronously, before hashchange.
export function openGuide(
  go: FeatureProps["go"],
  service: Service,
  origin: string,
  filters: object,
) {
  const previous = location.hash;
  history.replaceState({ ...history.state, filters }, "");
  go("D20");
  if (previous !== location.hash) {
    history.replaceState({ ...history.state, guide: { service, origin } }, "");
  }
}
