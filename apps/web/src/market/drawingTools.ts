import {
  BORDER_FIELDS,
  FILL_FIELDS,
  defineDrawing,
  registerDrawingGroup,
  type DrawingPoint,
  type DrawingShape,
  type ShapeContext,
} from "@luxalgo/vela/plugin";

/**
 * Two practical TAPEBELL drawing tools registered through the public Vela
 * plugin SDK (defineDrawing → registerDrawingType, plus a toolbar group).
 * Both store plain anchors, style and props, so Vela persists, copies, undoes
 * and restores them like built-in drawings; saved styles/tool defaults live in
 * the workspace state and in named workspace templates.
 */

export const CUSTOM_DRAWING_GROUP = "tapebell";
export const RISK_ZONE_TOOL = "tapebell.risk-zone";
export const PRICE_TARGET_TOOL = "tapebell.price-target";

export const CUSTOM_DRAWING_TOOLS = [
  {
    id: RISK_ZONE_TOOL,
    label: "Risikozone (%)",
    description:
      "Zone zwischen Einstieg und Stopp mit Risiko in Preis und Prozent (Long/Short).",
  },
  {
    id: PRICE_TARGET_TOOL,
    label: "Kursziel (Distanz / %)",
    description:
      "Zielzone zwischen Einstieg und Kursziel mit Distanz, Prozent und Richtung.",
  },
] as const;

const RISK_ICON =
  '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><rect x="2.5" y="5" width="11" height="6" rx="1"/><path d="M3 13.2h10M8 2.2v1.8"/></svg>';
const TARGET_ICON =
  '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M2.5 3.5h11M2.5 12.5h11M8 1.8v2M8 12.2v2"/><circle cx="8" cy="8" r="2.4"/></svg>';

export interface RiskZoneProps {
  showLabel: boolean;
}

export interface RiskZoneState {
  entry: number;
  stop: number;
  distance: number;
  percent: number;
  side: "long" | "short";
}

export interface PriceTargetProps {
  showLabel: boolean;
}

export interface PriceTargetState {
  entry: number;
  target: number;
  distance: number;
  percent: number;
  direction: "up" | "down";
}

function anchorPrices(
  anchors: readonly DrawingPoint[],
): { entry: number; second: number } | null {
  const a = anchors[0];
  const b = anchors[1];
  if (
    !a ||
    !b ||
    !Number.isFinite(a.price) ||
    !Number.isFinite(b.price) ||
    a.price <= 0 ||
    b.price <= 0
  ) {
    return null;
  }
  return { entry: a.price, second: b.price };
}

function riskState(anchors: readonly DrawingPoint[]): RiskZoneState | null {
  const prices = anchorPrices(anchors);
  if (!prices) return null;
  const distance = Math.abs(prices.entry - prices.second);
  return {
    entry: prices.entry,
    stop: prices.second,
    distance,
    percent: (distance / prices.entry) * 100,
    side: prices.second <= prices.entry ? "long" : "short",
  };
}

function targetState(
  anchors: readonly DrawingPoint[],
): PriceTargetState | null {
  const prices = anchorPrices(anchors);
  if (!prices) return null;
  const distance = Math.abs(prices.second - prices.entry);
  return {
    entry: prices.entry,
    target: prices.second,
    distance,
    percent: (distance / prices.entry) * 100,
    direction: prices.second >= prices.entry ? "up" : "down",
  };
}

function plain(value: number, digits = 2): string {
  if (!Number.isFinite(value)) return "—";
  return value.toLocaleString("de-DE", {
    minimumFractionDigits: digits,
    maximumFractionDigits: Math.max(digits, 4),
  });
}

function riskShapes(
  c: ShapeContext<RiskZoneProps, RiskZoneState | null>,
): DrawingShape[] {
  const state = c.state ?? riskState(c.anchors);
  const first = c.points[0];
  if (!first) return [];
  if (!state || c.points.length < 2) {
    return [
      {
        kind: "marker",
        at: first,
        shape: "circle",
        size: 9,
        part: "entry",
        tip: "Einstieg setzen",
      },
    ];
  }
  const second = c.points[1];
  if (!second) return [];
  const left = Math.min(first[0], second[0]);
  const right = Math.max(first[0], second[0], left + 2);
  const yEntry = c.y(state.entry);
  const yStop = c.y(state.stop);
  const top = Math.min(yEntry, yStop);
  const bottom = Math.max(yEntry, yStop);
  const lineColor = c.style.lineColor;
  const shapes: DrawingShape[] = [
    {
      kind: "rect",
      from: [left, top],
      to: [right, bottom],
      fill: true,
      part: "zone",
      tip: `Risikozone · Einstieg ${c.price(state.entry)} · Stopp ${c.price(state.stop)}`,
    },
    {
      kind: "line",
      from: [left, yEntry],
      to: [right, yEntry],
      stroke: { dash: "dashed", width: 1 },
      hit: false,
      front: true,
    },
    {
      kind: "line",
      from: [left, yStop],
      to: [right, yStop],
      stroke: { dash: "dashed", width: 1 },
      hit: false,
      front: true,
    },
    {
      kind: "tag",
      axis: "price",
      value: state.entry,
      text: `Einstieg ${c.price(state.entry)}`,
      color: lineColor,
    },
    {
      kind: "tag",
      axis: "price",
      value: state.stop,
      text: `Stopp ${c.price(state.stop)}`,
      color: lineColor,
    },
  ];
  if (c.props.showLabel !== false) {
    shapes.push({
      kind: "text",
      at: [left + 8, top + 8],
      text: `Risiko ${c.price(state.distance)} · ${plain(state.percent)} % (${state.side === "long" ? "Long" : "Short"})`,
      size: "small",
      color: "auto",
      align: "left",
      baseline: "top",
      plate: true,
      part: "label",
      front: true,
      avoid: true,
    });
  }
  return shapes;
}

function targetShapes(
  c: ShapeContext<PriceTargetProps, PriceTargetState | null>,
): DrawingShape[] {
  const state = c.state ?? targetState(c.anchors);
  const first = c.points[0];
  if (!first) return [];
  if (!state || c.points.length < 2) {
    return [
      {
        kind: "marker",
        at: first,
        shape: "circle",
        size: 9,
        part: "entry",
        tip: "Einstieg setzen",
      },
    ];
  }
  const second = c.points[1];
  if (!second) return [];
  const left = Math.min(first[0], second[0]);
  const right = Math.max(first[0], second[0], left + 2);
  const yEntry = c.y(state.entry);
  const yTarget = c.y(state.target);
  const top = Math.min(yEntry, yTarget);
  const bottom = Math.max(yEntry, yTarget);
  const lineColor = c.style.lineColor;
  const sign = state.direction === "up" ? "+" : "−";
  const shapes: DrawingShape[] = [
    {
      kind: "rect",
      from: [left, top],
      to: [right, bottom],
      fill: true,
      part: "zone",
      tip: `Kursziel · Einstieg ${c.price(state.entry)} · Ziel ${c.price(state.target)}`,
    },
    {
      kind: "line",
      from: [left, yEntry],
      to: [right, yEntry],
      stroke: { dash: "dashed", width: 1 },
      hit: false,
      front: true,
    },
    {
      kind: "line",
      from: [left, yTarget],
      to: [right, yTarget],
      stroke: { width: 2, dash: "solid" },
      hit: false,
      front: true,
    },
    {
      kind: "tag",
      axis: "price",
      value: state.entry,
      text: `Einstieg ${c.price(state.entry)}`,
      color: lineColor,
    },
    {
      kind: "tag",
      axis: "price",
      value: state.target,
      text: `Ziel ${c.price(state.target)}`,
      color: lineColor,
    },
  ];
  if (c.props.showLabel !== false) {
    shapes.push({
      kind: "text",
      at: [left + 8, top + 8],
      text: `Kursziel ${sign}${c.price(state.distance)} (${sign}${plain(state.percent)} %)`,
      size: "small",
      color: "auto",
      align: "left",
      baseline: "top",
      plate: true,
      part: "label",
      front: true,
      avoid: true,
    });
  }
  return shapes;
}

let registered = false;

export function registerMarketDrawingTools(): void {
  if (registered) return;
  registered = true;
  registerDrawingGroup({
    id: CUSTOM_DRAWING_GROUP,
    label: "TAPEBELL-Werkzeuge",
    icon: RISK_ICON,
  });

  defineDrawing<RiskZoneProps, RiskZoneState | null>({
    type: RISK_ZONE_TOOL,
    label: "Risikozone (%)",
    icon: RISK_ICON,
    group: CUSTOM_DRAWING_GROUP,
    toolbar: true,
    placementHint:
      "Einstieg und Stopp anklicken; die Zone zeigt Risiko in Preis und Prozent.",
    anchors: [
      {
        role: "entry",
        free: "both",
        hint: "Einstiegspreis setzen (Bezug für das Risiko in Prozent)",
      },
      {
        role: "stop",
        free: "both",
        hint: "Stopp-Preis setzen; die Zone spannt sich zwischen Einstieg und Stopp",
      },
    ],
    placement: "click",
    style: {
      lineColor: "#f23645",
      lineWidth: 1,
      lineStyle: "dashed",
      fillColor: "#f2364526",
    },
    props: { showLabel: true },
    settings: [
      ...BORDER_FIELDS,
      ...FILL_FIELDS,
      {
        path: "props.showLabel",
        label: "Beschriftung anzeigen",
        kind: "boolean",
        quick: true,
      },
      {
        path: "results.distance",
        label: "Risiko (Preis)",
        kind: "readout",
        section: "Berechnet",
      },
      {
        path: "results.percent",
        label: "Risiko (%)",
        kind: "readout",
        section: "Berechnet",
      },
      {
        path: "results.side",
        label: "Richtung",
        kind: "readout",
        section: "Berechnet",
      },
    ],
    compute: (ctx) => riskState(ctx.anchors),
    shapes: riskShapes,
    autoscale: true,
    priceRange: (data) => {
      const state = data.state ?? riskState(data.anchors);
      return state
        ? {
            min: Math.min(state.stop, state.entry),
            max: Math.max(state.stop, state.entry),
          }
        : null;
    },
    valueAt: (_time, data) => {
      const state = data.state ?? riskState(data.anchors);
      return state ? state.stop : null;
    },
    snapTargets: (data) => {
      const state = data.state ?? riskState(data.anchors);
      return state ? [{ price: state.stop }, { price: state.entry }] : [];
    },
    readout: (data) => {
      const state = data.state ?? riskState(data.anchors);
      if (!state) return [];
      return [
        {
          key: "distance",
          label: "Risiko (Preis)",
          value: plain(state.distance),
        },
        {
          key: "percent",
          label: "Risiko (%)",
          value: `${plain(state.percent)} %`,
        },
        {
          key: "side",
          label: "Richtung",
          value:
            state.side === "long"
              ? "Long (Stopp unter Einstieg)"
              : "Short (Stopp über Einstieg)",
        },
      ];
    },
  });

  defineDrawing<PriceTargetProps, PriceTargetState | null>({
    type: PRICE_TARGET_TOOL,
    label: "Kursziel (Distanz / %)",
    icon: TARGET_ICON,
    group: CUSTOM_DRAWING_GROUP,
    toolbar: true,
    placementHint:
      "Einstieg und Kursziel anklicken; die Zone zeigt Distanz und Prozent.",
    anchors: [
      {
        role: "entry",
        free: "both",
        hint: "Einstiegspreis als Bezug für Distanz und Prozent setzen",
      },
      {
        role: "target",
        free: "both",
        hint: "Kursziel setzen; die Zone zeigt Chance und Richtung",
      },
    ],
    placement: "click",
    style: {
      lineColor: "#089981",
      lineWidth: 1,
      lineStyle: "dashed",
      fillColor: "#08998122",
    },
    props: { showLabel: true },
    settings: [
      ...BORDER_FIELDS,
      ...FILL_FIELDS,
      {
        path: "props.showLabel",
        label: "Beschriftung anzeigen",
        kind: "boolean",
        quick: true,
      },
      {
        path: "results.distance",
        label: "Distanz (Preis)",
        kind: "readout",
        section: "Berechnet",
      },
      {
        path: "results.percent",
        label: "Distanz (%)",
        kind: "readout",
        section: "Berechnet",
      },
      {
        path: "results.direction",
        label: "Richtung",
        kind: "readout",
        section: "Berechnet",
      },
    ],
    compute: (ctx) => targetState(ctx.anchors),
    shapes: targetShapes,
    autoscale: true,
    priceRange: (data) => {
      const state = data.state ?? targetState(data.anchors);
      return state
        ? {
            min: Math.min(state.entry, state.target),
            max: Math.max(state.entry, state.target),
          }
        : null;
    },
    valueAt: (_time, data) => {
      const state = data.state ?? targetState(data.anchors);
      return state ? state.target : null;
    },
    snapTargets: (data) => {
      const state = data.state ?? targetState(data.anchors);
      return state ? [{ price: state.target }, { price: state.entry }] : [];
    },
    readout: (data) => {
      const state = data.state ?? targetState(data.anchors);
      if (!state) return [];
      const sign = state.direction === "up" ? "+" : "−";
      return [
        {
          key: "distance",
          label: "Distanz (Preis)",
          value: plain(state.distance),
        },
        {
          key: "percent",
          label: "Distanz (%)",
          value: `${sign}${plain(state.percent)} %`,
        },
        {
          key: "direction",
          label: "Richtung",
          value:
            state.direction === "up"
              ? "Aufwärts (Ziel über Einstieg)"
              : "Abwärts (Ziel unter Einstieg)",
        },
      ];
    },
  });
}

registerMarketDrawingTools();
