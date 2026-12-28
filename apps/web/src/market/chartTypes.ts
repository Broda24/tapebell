import type { OHLCV } from "@luxalgo/vela";
import {
  registerChartType,
  registerRendererLayer,
  type RendererLayerArgs,
  type RendererLayerInstance,
} from "@luxalgo/vela/plugin";

/**
 * Additional chart types built only from real OHLCV bars through the public
 * Vela plugin SDK (registerChartType / registerRendererLayer). No tick,
 * order-flow or volume-at-price data is reconstructed.
 */

export interface ChartStyleInfo {
  id: string;
  label: string;
  description: string;
  kind: "native" | "plugin";
}

/** 9 native Vela price styles. */
export const NATIVE_CHART_STYLES: ChartStyleInfo[] = [
  {
    id: "candles",
    label: "Kerzen",
    description: "OHLC-Kerzen (Vela nativ)",
    kind: "native",
  },
  {
    id: "bars",
    label: "Balken",
    description: "OHLC-Balken (Vela nativ)",
    kind: "native",
  },
  {
    id: "line",
    label: "Linie",
    description: "Schlusskurslinie (Vela nativ)",
    kind: "native",
  },
  {
    id: "linemarkers",
    label: "Linie mit Punkten",
    description: "Linie mit Schlusskursmarkern (Vela nativ)",
    kind: "native",
  },
  {
    id: "stepline",
    label: "Stufenlinie",
    description: "Stufenlinie (Vela nativ)",
    kind: "native",
  },
  {
    id: "area",
    label: "Fläche",
    description: "Fläche unter Schlusskurs (Vela nativ)",
    kind: "native",
  },
  {
    id: "baseline",
    label: "Basislinie",
    description: "Fläche um Basisinie (Vela nativ)",
    kind: "native",
  },
  {
    id: "columns",
    label: "Säulen",
    description: "Säulen je Bar (Vela nativ)",
    kind: "native",
  },
  {
    id: "heikinashi",
    label: "Heikin Ashi",
    description: "Geglättete Kerzen (Vela nativ)",
    kind: "native",
  },
];

/** 9 SDK chart types registered by this module. */
export const PLUGIN_CHART_STYLES: ChartStyleInfo[] = [
  {
    id: "hollowcandles",
    label: "Hohlkerzen",
    description: "Steigende Kerzen hohl, fallende gefüllt; echte OHLC-Bars",
    kind: "plugin",
  },
  {
    id: "renko-atr",
    label: "Renko (ATR)",
    description: "Ziegel aus Schlusskursen, Größe = ATR(14)",
    kind: "plugin",
  },
  {
    id: "renko-percent",
    label: "Renko (Prozent)",
    description:
      "Ziegel aus Schlusskursen, Größe = 1 % des ersten Schlusskurses",
    kind: "plugin",
  },
  {
    id: "kagi-atr",
    label: "Kagi (ATR)",
    description:
      "Kagi-Linie aus Schlusskursen, Umkehr = ATR(14), dick bei neuem Swing-Hoch",
    kind: "plugin",
  },
  {
    id: "kagi-percent",
    label: "Kagi (Prozent)",
    description:
      "Kagi-Linie aus Schlusskursen, Umkehr = 2 % des ersten Schlusskurses",
    kind: "plugin",
  },
  {
    id: "linebreak3",
    label: "Linienbruch (3)",
    description:
      "3-Linien-Bruch aus Schlusskursen gegen Hoch/Tief der letzten 3 Linien",
    kind: "plugin",
  },
  {
    id: "pointfigure-atr",
    label: "Point & Figure (ATR)",
    description:
      "X/O-Spalten aus Schlusskursen, Box = ATR(14), Umkehr = 3 Boxen",
    kind: "plugin",
  },
  {
    id: "pointfigure-percent",
    label: "Point & Figure (Prozent)",
    description: "X/O-Spalten aus Schlusskursen, Box = 1 %, Umkehr = 3 Boxen",
    kind: "plugin",
  },
  {
    id: "ema-candles-5",
    label: "Geglättete Kerzen (EMA 5)",
    description:
      "1:1-Bartransformation: EMA(5) über Schlusskurse, Open = vorheriger EMA-Wert",
    kind: "plugin",
  },
];

export const ALL_CHART_STYLES: ChartStyleInfo[] = [
  ...NATIVE_CHART_STYLES,
  ...PLUGIN_CHART_STYLES,
];

export const PLANNED_CHART_TYPE_COUNT = 18;

/** Types that need tick/intrabar data and are therefore not offered. */
export const DATA_BOUND_CHART_TYPES = [
  "Footprint / Orderflow",
  "Market Profile / TPO",
  "Volume Profile / Delta",
  "echte Range-, Tick-, Volumen- oder Dollar-Bars",
];

const UP_FALLBACK = "#089981";
const DOWN_FALLBACK = "#f23645";
const MAX_RENKO_BRICKS = 5000;

function upColor(args: RendererLayerArgs): string {
  return args.theme.upColor || UP_FALLBACK;
}

function downColor(args: RendererLayerArgs): string {
  return args.theme.downColor || DOWN_FALLBACK;
}

function atr(bars: readonly OHLCV[], period = 14): number {
  if (bars.length < 2) return 0;
  const count = Math.min(period, bars.length - 1);
  let sum = 0;
  let prevClose = bars[bars.length - count - 1]!.close;
  for (let index = bars.length - count; index < bars.length; index += 1) {
    const bar = bars[index]!;
    sum += Math.max(
      bar.high - bar.low,
      Math.abs(bar.high - prevClose),
      Math.abs(bar.low - prevClose),
    );
    prevClose = bar.close;
  }
  const value = sum / count;
  if (Number.isFinite(value) && value > 0) return value;
  const last = bars[bars.length - 1]!.close;
  return Math.max(last * 0.01, 1e-6);
}

function percentOfFirstClose(bars: readonly OHLCV[], fraction: number): number {
  const first = bars[0]?.close ?? 0;
  return Math.max(first * fraction, 1e-6);
}

function prepareCanvas(
  id: string,
  state: LayerState,
  args: RendererLayerArgs,
): CanvasRenderingContext2D | null {
  const canvas = state.canvas;
  if (!canvas) return null;
  const ctx = state.ctx ?? canvas.getContext("2d");
  if (!ctx) return null;
  state.ctx = ctx;
  const dpr = args.coords.dpr > 0 ? args.coords.dpr : 1;
  const width = Math.max(1, Math.round(args.coords.width * dpr));
  const height = Math.max(1, Math.round(args.coords.height * dpr));
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, args.coords.width, args.coords.height);
  if (args.priceStyle !== id) return null;
  return ctx;
}

function clipPlot(
  ctx: CanvasRenderingContext2D,
  args: RendererLayerArgs,
): void {
  ctx.beginPath();
  ctx.rect(0, args.bounds.top, args.coords.width, args.bounds.height);
  ctx.clip();
}

function yAt(args: RendererLayerArgs, price: number): number {
  return args.coords.priceToY(price, args.scale, args.bounds);
}

function xAt(args: RendererLayerArgs, index: number): number {
  return args.coords.logicalToX(index);
}

function offscreen(args: RendererLayerArgs, x: number): boolean {
  return x < -48 || x > args.coords.width + 48;
}

/* ------------------------------------------------------------------ */
/* Hollow candles                                                      */
/* ------------------------------------------------------------------ */

function paintHollowCandles(
  ctx: CanvasRenderingContext2D,
  args: RendererLayerArgs,
): void {
  const { bars, coords } = args;
  if (!bars.length) return;
  const up = upColor(args);
  const down = downColor(args);
  const pitch = Math.max(1, coords.pxPerBar());
  const bodyWidth = Math.max(
    1,
    Math.min(coords.bodySpacing() || pitch * 0.7, pitch * 0.9),
  );
  ctx.lineWidth = 1;
  for (let index = 0; index < bars.length; index += 1) {
    const bar = bars[index]!;
    const x = xAt(args, index);
    if (offscreen(args, x)) continue;
    const open = yAt(args, bar.open);
    const close = yAt(args, bar.close);
    const high = yAt(args, bar.high);
    const low = yAt(args, bar.low);
    const rising = bar.close >= bar.open;
    const color = rising ? up : down;
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    // Wick stops at the body edge.
    ctx.beginPath();
    ctx.moveTo(x, high);
    ctx.lineTo(x, Math.min(open, close));
    ctx.moveTo(x, Math.max(open, close));
    ctx.lineTo(x, low);
    ctx.stroke();
    const top = Math.min(open, close);
    const bodyHeight = Math.max(1, Math.abs(close - open));
    const left = x - bodyWidth / 2;
    if (rising) {
      // Rising candles keep a transparent body (hollow); only the border is drawn.
      ctx.strokeRect(left, top, bodyWidth, bodyHeight);
    } else {
      ctx.fillRect(left, top, bodyWidth, bodyHeight);
    }
  }
}

/* ------------------------------------------------------------------ */
/* Renko                                                               */
/* ------------------------------------------------------------------ */

interface RenkoBrick {
  index: number;
  open: number;
  close: number;
  direction: 1 | -1;
}

function renkoBricks(bars: readonly OHLCV[], step: number): RenkoBrick[] {
  const bricks: RenkoBrick[] = [];
  const size = step;
  if (!bars.length || !(size > 0) || !Number.isFinite(size)) return bricks;
  const eps = size * 1e-9;
  const first = bars[0]!.close;
  if (!Number.isFinite(first) || first <= 0) return bricks;
  let direction: 0 | 1 | -1 = 0;
  let last = first;
  for (
    let index = 0;
    index < bars.length && bricks.length < MAX_RENKO_BRICKS;
    index += 1
  ) {
    const close = bars[index]!.close;
    if (!Number.isFinite(close) || close <= 0) continue;
    if (direction === 0) {
      if (close >= first + size - eps) {
        let level = first + size;
        while (level <= close + eps && bricks.length < MAX_RENKO_BRICKS) {
          bricks.push({
            index,
            open: level - size,
            close: level,
            direction: 1,
          });
          last = level;
          level += size;
        }
        direction = 1;
      } else if (close <= first - size + eps) {
        let level = first - size;
        while (level >= close - eps && bricks.length < MAX_RENKO_BRICKS) {
          bricks.push({
            index,
            open: level + size,
            close: level,
            direction: -1,
          });
          last = level;
          level -= size;
        }
        direction = -1;
      }
    } else if (direction === 1) {
      while (close >= last + size - eps && bricks.length < MAX_RENKO_BRICKS) {
        bricks.push({ index, open: last, close: last + size, direction: 1 });
        last += size;
      }
      if (close <= last - size + eps) {
        direction = -1;
        while (close <= last - size + eps && bricks.length < MAX_RENKO_BRICKS) {
          bricks.push({ index, open: last, close: last - size, direction: -1 });
          last -= size;
        }
      }
    } else {
      while (close <= last - size + eps && bricks.length < MAX_RENKO_BRICKS) {
        bricks.push({ index, open: last, close: last - size, direction: -1 });
        last -= size;
      }
      if (close >= last + size - eps) {
        direction = 1;
        while (close >= last + size - eps && bricks.length < MAX_RENKO_BRICKS) {
          bricks.push({ index, open: last, close: last + size, direction: 1 });
          last += size;
        }
      }
    }
  }
  return bricks;
}

function paintRenko(
  ctx: CanvasRenderingContext2D,
  args: RendererLayerArgs,
  percent: boolean,
): void {
  const { bars, coords } = args;
  if (!bars.length) return;
  const step = percent ? percentOfFirstClose(bars, 0.01) : atr(bars);
  const bricks = renkoBricks(bars, step);
  const width = Math.max(2, Math.min(coords.pxPerBar() * 0.72, 40));
  ctx.lineWidth = 1;
  for (const brick of bricks) {
    const x = xAt(args, brick.index);
    if (offscreen(args, x)) continue;
    const yOpen = yAt(args, brick.open);
    const yClose = yAt(args, brick.close);
    const top = Math.min(yOpen, yClose);
    const height = Math.abs(yClose - yOpen);
    const gap = height > 4 ? 1 : 0;
    const color = brick.direction === 1 ? upColor(args) : downColor(args);
    ctx.fillStyle = color;
    ctx.strokeStyle = color;
    ctx.globalAlpha = 0.82;
    ctx.fillRect(
      x - width / 2,
      top + gap,
      width,
      Math.max(1, height - gap * 2),
    );
    ctx.globalAlpha = 1;
    if (height > 2) {
      ctx.strokeRect(x - width / 2, top + gap, width, height - gap * 2);
    }
  }
}

/* ------------------------------------------------------------------ */
/* Kagi                                                                */
/* ------------------------------------------------------------------ */

interface KagiPoint {
  index: number;
  price: number;
  direction: 0 | 1 | -1;
  thick: boolean;
}

function kagiPoints(bars: readonly OHLCV[], reversal: number): KagiPoint[] {
  const points: KagiPoint[] = [];
  if (!bars.length || !(reversal > 0)) return points;
  const eps = reversal * 1e-9;
  const first = bars[0]!.close;
  if (!Number.isFinite(first) || first <= 0) return points;
  let direction: 0 | 1 | -1 = 0;
  let extreme = first;
  let swingHigh = first;
  let swingLow = first;
  points.push({ index: 0, price: first, direction: 0, thick: false });
  for (let index = 1; index < bars.length; index += 1) {
    const close = bars[index]!.close;
    if (!Number.isFinite(close) || close <= 0) continue;
    if (direction === 0) {
      if (close >= first + reversal - eps) {
        direction = 1;
        extreme = close;
        points.push({ index, price: close, direction: 1, thick: false });
      } else if (close <= first - reversal + eps) {
        direction = -1;
        extreme = close;
        points.push({ index, price: close, direction: -1, thick: false });
      }
    } else if (direction === 1) {
      if (close > extreme + eps) {
        const thick = close > swingHigh + eps;
        extreme = close;
        if (thick) swingHigh = close;
        points.push({ index, price: close, direction: 1, thick });
      } else if (close <= extreme - reversal + eps) {
        swingHigh = Math.max(swingHigh, extreme);
        direction = -1;
        extreme = close;
        points.push({ index, price: close, direction: -1, thick: false });
      }
    } else {
      if (close < extreme - eps) {
        extreme = close;
        points.push({ index, price: close, direction: -1, thick: false });
      } else if (close >= extreme + reversal - eps) {
        swingLow = Math.min(swingLow, extreme);
        direction = 1;
        extreme = close;
        points.push({ index, price: close, direction: 1, thick: false });
      }
    }
  }
  return points;
}

function paintKagi(
  ctx: CanvasRenderingContext2D,
  args: RendererLayerArgs,
  percent: boolean,
): void {
  const { bars } = args;
  if (bars.length < 2) return;
  const reversal = percent ? percentOfFirstClose(bars, 0.02) : atr(bars);
  const points = kagiPoints(bars, reversal);
  if (points.length < 2) return;
  const up = upColor(args);
  const down = downColor(args);
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  for (let index = 1; index < points.length; index += 1) {
    const previous = points[index - 1]!;
    const point = points[index]!;
    const x0 = xAt(args, previous.index);
    const y0 = yAt(args, previous.price);
    const x1 = xAt(args, point.index);
    const y1 = yAt(args, point.price);
    ctx.strokeStyle = point.direction === 1 ? up : down;
    ctx.lineWidth = point.thick ? 2.8 : 1.2;
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.lineTo(x1, y1);
    ctx.stroke();
  }
}

/* ------------------------------------------------------------------ */
/* Line break (3)                                                      */
/* ------------------------------------------------------------------ */

interface LineBreakLine {
  index: number;
  open: number;
  close: number;
  direction: 1 | -1;
}

function lineBreakLines(bars: readonly OHLCV[], count = 3): LineBreakLine[] {
  const lines: LineBreakLine[] = [];
  if (!bars.length) return lines;
  const first = bars[0]!.close;
  if (!Number.isFinite(first) || first <= 0) return lines;
  let last = first;
  const recent: number[] = [first];
  for (let index = 1; index < bars.length; index += 1) {
    const close = bars[index]!.close;
    if (!Number.isFinite(close) || close <= 0) continue;
    const window = recent.slice(-count);
    const high = Math.max(...window);
    const low = Math.min(...window);
    if (close > high || close < low) {
      lines.push({
        index,
        open: last,
        close,
        direction: close > last ? 1 : -1,
      });
      last = close;
      recent.push(close);
      if (recent.length > count) recent.shift();
    }
  }
  return lines;
}

function paintLineBreak(
  ctx: CanvasRenderingContext2D,
  args: RendererLayerArgs,
): void {
  const { bars, coords } = args;
  if (bars.length < 2) return;
  const lines = lineBreakLines(bars);
  const width = Math.max(2, Math.min(coords.pxPerBar() * 0.35, 10));
  ctx.lineWidth = 1;
  for (const line of lines) {
    const x = xAt(args, line.index);
    if (offscreen(args, x)) continue;
    const yOpen = yAt(args, line.open);
    const yClose = yAt(args, line.close);
    const top = Math.min(yOpen, yClose);
    const height = Math.max(1, Math.abs(yClose - yOpen));
    const color = line.direction === 1 ? upColor(args) : downColor(args);
    ctx.fillStyle = color;
    ctx.fillRect(x - width / 2, top, width, height);
  }
}

/* ------------------------------------------------------------------ */
/* Point & Figure                                                      */
/* ------------------------------------------------------------------ */

interface PnFColumn {
  index: number;
  direction: 1 | -1;
  lowBox: number;
  highBox: number;
}

function pnfColumns(
  bars: readonly OHLCV[],
  boxSize: number,
  reversal = 3,
): PnFColumn[] {
  const columns: PnFColumn[] = [];
  if (!bars.length || !(boxSize > 0) || !Number.isFinite(boxSize)) {
    return columns;
  }
  const first = bars[0]!.close;
  if (!Number.isFinite(first) || first <= 0) return columns;
  const boxAt = (price: number) => Math.floor(price / boxSize + 1e-9);
  let box = boxAt(first);
  let direction: 1 | -1 = 1;
  let column: PnFColumn = {
    index: 0,
    direction,
    lowBox: box,
    highBox: box,
  };
  columns.push(column);
  for (let index = 1; index < bars.length; index += 1) {
    const close = bars[index]!.close;
    if (!Number.isFinite(close) || close <= 0) continue;
    box = boxAt(close);
    if (direction === 1) {
      if (box > column.highBox) {
        column.highBox = box;
      } else if (box <= column.highBox - reversal) {
        direction = -1;
        column = {
          index,
          direction,
          lowBox: box,
          highBox: column.highBox - 1,
        };
        columns.push(column);
      }
    } else if (box < column.lowBox) {
      column.lowBox = box;
    } else if (box >= column.lowBox + reversal) {
      direction = 1;
      column = {
        index,
        direction,
        lowBox: column.lowBox + 1,
        highBox: box,
      };
      columns.push(column);
    }
  }
  return columns;
}

function paintPointFigure(
  ctx: CanvasRenderingContext2D,
  args: RendererLayerArgs,
  percent: boolean,
): void {
  const { bars, coords } = args;
  if (bars.length < 2) return;
  const boxSize = percent ? percentOfFirstClose(bars, 0.01) : atr(bars);
  const columns = pnfColumns(bars, boxSize);
  const up = upColor(args);
  const down = downColor(args);
  ctx.lineWidth = 1.4;
  for (const column of columns) {
    const x = xAt(args, column.index);
    if (offscreen(args, x)) continue;
    const columnWidth = Math.max(6, Math.min(coords.pxPerBar() * 0.8, 28));
    const topLimit = Math.min(column.highBox, column.lowBox + 400);
    for (let box = column.lowBox; box <= topLimit; box += 1) {
      const topY = yAt(args, (box + 1) * boxSize);
      const bottomY = yAt(args, box * boxSize);
      const cellTop = Math.min(topY, bottomY);
      const cellHeight = Math.abs(bottomY - topY);
      if (cellHeight < 0.8) continue;
      if (
        cellTop > args.bounds.top + args.bounds.height + 8 ||
        cellTop + cellHeight < args.bounds.top - 8
      ) {
        continue;
      }
      const size = Math.max(1, Math.min(columnWidth, cellHeight) * 0.62);
      const cx = x;
      const cy = cellTop + cellHeight / 2;
      if (column.direction === 1) {
        ctx.strokeStyle = up;
        ctx.beginPath();
        ctx.moveTo(cx - size / 2, cy - size / 2);
        ctx.lineTo(cx + size / 2, cy + size / 2);
        ctx.moveTo(cx + size / 2, cy - size / 2);
        ctx.lineTo(cx - size / 2, cy + size / 2);
        ctx.stroke();
      } else {
        ctx.strokeStyle = down;
        ctx.beginPath();
        ctx.ellipse(cx, cy, size / 2, size / 2, 0, 0, Math.PI * 2);
        ctx.stroke();
      }
    }
  }
}

/* ------------------------------------------------------------------ */
/* EMA-smoothed candles (1:1 bar transform)                            */
/* ------------------------------------------------------------------ */

const EMA_ALPHA = 2 / (5 + 1);

function emaCandleNext(raw: OHLCV, previous: OHLCV | undefined): OHLCV {
  const close = previous
    ? previous.close + EMA_ALPHA * (raw.close - previous.close)
    : raw.close;
  const open = previous ? previous.close : raw.open;
  return {
    time: raw.time,
    open,
    high: Math.max(raw.high, open, close),
    low: Math.min(raw.low, open, close),
    close,
    volume: raw.volume,
  };
}

const EMA_CANDLES_TRANSFORM = {
  full(raw: readonly OHLCV[]): OHLCV[] {
    const output: OHLCV[] = [];
    let previous: OHLCV | undefined;
    for (const bar of raw) {
      previous = emaCandleNext(bar, previous);
      output.push(previous);
    }
    return output;
  },
  next(raw: OHLCV, previousView: OHLCV | undefined): OHLCV {
    return emaCandleNext(raw, previousView);
  },
};

/* ------------------------------------------------------------------ */
/* Layer + registration                                                */
/* ------------------------------------------------------------------ */

interface LayerState {
  canvas: HTMLCanvasElement | null;
  ctx: CanvasRenderingContext2D | null;
}

type Painter = (ctx: CanvasRenderingContext2D, args: RendererLayerArgs) => void;

const PAINTERS: Record<string, Painter> = {
  hollowcandles: paintHollowCandles,
  "renko-atr": (ctx, args) => paintRenko(ctx, args, false),
  "renko-percent": (ctx, args) => paintRenko(ctx, args, true),
  "kagi-atr": (ctx, args) => paintKagi(ctx, args, false),
  "kagi-percent": (ctx, args) => paintKagi(ctx, args, true),
  linebreak3: paintLineBreak,
  "pointfigure-atr": (ctx, args) => paintPointFigure(ctx, args, false),
  "pointfigure-percent": (ctx, args) => paintPointFigure(ctx, args, true),
};

function createLayer(id: string): RendererLayerInstance {
  const state: LayerState = { canvas: null, ctx: null };
  return {
    mount(canvas: HTMLCanvasElement) {
      state.canvas = canvas;
      state.ctx = canvas.getContext("2d");
    },
    render(args: RendererLayerArgs) {
      const ctx = prepareCanvas(id, state, args);
      if (!ctx || !args.bars.length || args.bounds.height <= 0) return;
      const painter = PAINTERS[id];
      if (!painter) return;
      ctx.save();
      clipPlot(ctx, args);
      try {
        painter(ctx, args);
      } finally {
        ctx.restore();
      }
    },
    destroy() {
      state.canvas = null;
      state.ctx = null;
    },
  };
}

let registered = false;

export function registerMarketChartTypes(): void {
  if (registered) return;
  registered = true;
  for (const style of PLUGIN_CHART_STYLES) {
    if (style.id === "ema-candles-5") {
      registerChartType({
        id: style.id,
        label: style.label,
        barTransform: EMA_CANDLES_TRANSFORM,
        supports: (facts) => facts.ohlc !== false,
      });
      continue;
    }
    registerChartType({
      id: style.id,
      label: style.label,
      basePainting: "none",
      supports: (facts) => facts.ohlc !== false,
    });
    registerRendererLayer({
      id: style.id,
      placement: "above-data",
      create: () => createLayer(style.id),
    });
  }
}

registerMarketChartTypes();
