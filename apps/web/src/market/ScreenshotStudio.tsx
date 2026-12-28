import { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, Download, RefreshCw, X } from "lucide-react";
import type { VelaWorkspace } from "@luxalgo/vela/workspace";
import type { Profile } from "@tapebell/contracts";
import { Button, Tool } from "@tapebell/ui";
import { describeMarketError, formatTime } from "./client";

export type ScreenshotSizeId = "hd" | "wxga" | "fhd" | "original";

interface SizePreset {
  id: ScreenshotSizeId;
  label: string;
  width: number | null;
  height: number | null;
}

export const SCREENSHOT_SIZES: SizePreset[] = [
  { id: "hd", label: "1280 × 720", width: 1280, height: 720 },
  { id: "wxga", label: "1440 × 900", width: 1440, height: 900 },
  { id: "fhd", label: "1920 × 1080", width: 1920, height: 1080 },
  {
    id: "original",
    label: "Originalgröße (Snapshot + Rahmen)",
    width: null,
    height: null,
  },
];

export const SCREENSHOT_ATTRIBUTION =
  "Charts: Original Vela 0.11.7 (Apache-2.0) · TAPEBELL";
const BACKGROUND = "#151619";
const PANEL = "#1c1d20";
const LINE = "#2a2b30";
const TEXT = "#f0f1f4";
const MUTED = "#a1a3ad";
const FONT = '"Inter Variable", Inter, "Helvetica Neue", Arial, sans-serif';

export interface SnapshotComposeOptions {
  title: string;
  source: string;
  attribution?: string;
  footerNote?: string;
  size: ScreenshotSizeId;
}

export interface ComposedSnapshot {
  dataUrl: string;
  width: number;
  height: number;
  canvas: HTMLCanvasElement;
}

function truncate(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
): string {
  if (ctx.measureText(text).width <= maxWidth) return text;
  let low = 0;
  let high = text.length;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    const candidate = `${text.slice(0, mid)}…`;
    if (ctx.measureText(candidate).width <= maxWidth) low = mid;
    else high = mid - 1;
  }
  return `${text.slice(0, low)}…`;
}

function wrapText(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  maxLines: number,
): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let current = "";
  for (let index = 0; index < words.length; index += 1) {
    const word = words[index]!;
    const candidate = current ? `${current} ${word}` : word;
    if (!current || ctx.measureText(candidate).width <= maxWidth) {
      current = candidate;
      continue;
    }
    lines.push(current);
    if (lines.length >= maxLines) {
      const rest = words.slice(index).join(" ");
      lines[maxLines - 1] = truncate(
        ctx,
        `${lines[maxLines - 1]} ${rest}`,
        maxWidth,
      );
      return lines;
    }
    current = word;
  }
  if (current) {
    if (lines.length < maxLines) lines.push(current);
    else
      lines[maxLines - 1] = truncate(
        ctx,
        `${lines[maxLines - 1]} ${current}`,
        maxWidth,
      );
  }
  return lines.length ? lines : [truncate(ctx, text, maxWidth)];
}

/**
 * Compose the real Vela snapshot with title, source, attribution and footer
 * on a dark canvas. Pure canvas drawing — no network, no external assets.
 */
export function composeSnapshot(
  image: HTMLImageElement,
  options: SnapshotComposeOptions,
): ComposedSnapshot {
  const preset =
    SCREENSHOT_SIZES.find((item) => item.id === options.size) ??
    SCREENSHOT_SIZES[0]!;
  const imageWidth = Math.max(1, image.naturalWidth || image.width);
  const imageHeight = Math.max(1, image.naturalHeight || image.height);
  const baseWidth = preset.width ?? Math.max(1280, imageWidth);
  const pad = Math.round(baseWidth * 0.028);
  const titleSize = Math.max(20, Math.round(baseWidth * 0.028));
  const sourceSize = Math.max(12, Math.round(baseWidth * 0.0128));
  const footerSize = Math.max(10, Math.round(baseWidth * 0.0105));
  const gap = Math.round(baseWidth * 0.012);

  const measure = document.createElement("canvas").getContext("2d");
  if (!measure) throw new Error("Canvas 2D nicht verfügbar");
  const contentWidth = baseWidth - pad * 2;

  measure.font = `650 ${titleSize}px ${FONT}`;
  const titleText = truncate(
    measure,
    options.title.trim() || "Chart",
    contentWidth,
  );
  measure.font = `400 ${sourceSize}px ${FONT}`;
  const sourceLines = wrapText(
    measure,
    options.source.trim() || "Quelle nicht angegeben",
    contentWidth,
    2,
  );
  const attribution = options.attribution ?? SCREENSHOT_ATTRIBUTION;
  const footerNote = options.footerNote ?? "";
  const titleHeight = Math.round(titleSize * 1.2);
  const sourceLineHeight = Math.round(sourceSize * 1.35);
  const headerHeight = titleHeight + 4 + sourceLines.length * sourceLineHeight;
  const footerHeight = Math.round(footerSize * 1.4);

  let width: number;
  let height: number;
  let areaX: number;
  let areaY: number;
  let areaWidth: number;
  let areaHeight: number;
  if (preset.width !== null && preset.height !== null) {
    width = preset.width;
    height = preset.height;
    areaX = pad;
    areaY = pad + headerHeight + gap;
    areaWidth = width - pad * 2;
    areaHeight = height - areaY - gap - footerHeight - pad;
  } else {
    width = baseWidth;
    areaX = pad;
    areaY = pad + headerHeight + gap;
    areaWidth = width - pad * 2;
    areaHeight = Math.max(
      1,
      Math.round((areaWidth * imageHeight) / imageWidth),
    );
    height = areaY + areaHeight + gap + footerHeight + pad;
  }
  if (areaWidth < 40 || areaHeight < 40) {
    throw new Error("Gewählte Ausgabegröße ist zu klein für den Snapshot");
  }

  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas 2D nicht verfügbar");
  ctx.fillStyle = BACKGROUND;
  ctx.fillRect(0, 0, width, height);

  ctx.textBaseline = "top";
  ctx.textAlign = "left";
  ctx.fillStyle = TEXT;
  ctx.font = `650 ${titleSize}px ${FONT}`;
  ctx.fillText(titleText, pad, pad);
  ctx.fillStyle = MUTED;
  ctx.font = `400 ${sourceSize}px ${FONT}`;
  sourceLines.forEach((line, index) => {
    ctx.fillText(line, pad, pad + titleHeight + 4 + index * sourceLineHeight);
  });

  // Fit the real snapshot into the content area, preserving its aspect ratio.
  ctx.fillStyle = PANEL;
  ctx.fillRect(areaX, areaY, areaWidth, areaHeight);
  const scale = Math.min(areaWidth / imageWidth, areaHeight / imageHeight);
  const drawWidth = Math.max(1, Math.round(imageWidth * scale));
  const drawHeight = Math.max(1, Math.round(imageHeight * scale));
  const drawX = areaX + Math.round((areaWidth - drawWidth) / 2);
  const drawY = areaY + Math.round((areaHeight - drawHeight) / 2);
  ctx.drawImage(image, drawX, drawY, drawWidth, drawHeight);
  ctx.strokeStyle = LINE;
  ctx.lineWidth = 1;
  ctx.strokeRect(areaX + 0.5, areaY + 0.5, areaWidth - 1, areaHeight - 1);

  ctx.fillStyle = MUTED;
  ctx.font = `500 ${footerSize}px ${FONT}`;
  ctx.textBaseline = "bottom";
  ctx.fillText(
    truncate(ctx, attribution, contentWidth * 0.68),
    pad,
    height - pad,
  );
  if (footerNote) {
    ctx.textAlign = "right";
    ctx.fillText(
      truncate(ctx, footerNote, contentWidth * 0.3),
      width - pad,
      height - pad,
    );
  }
  return {
    dataUrl: canvas.toDataURL("image/png"),
    width,
    height,
    canvas,
  };
}

export function ScreenshotStudio({
  ws,
  p,
  symbol,
  timeframe,
  feed,
  delayed,
  currency,
  onClose,
}: {
  ws: VelaWorkspace | null;
  p: Profile;
  symbol: string;
  timeframe: string;
  feed: string | null;
  delayed: boolean | null;
  currency: string | null;
  onClose: () => void;
}) {
  const [snapshot, setSnapshot] = useState<string | null>(null);
  const [snapshotError, setSnapshotError] = useState<string | null>(null);
  const [title, setTitle] = useState(
    `${symbol || "Chart"} · ${timeframe || "—"}`,
  );
  const [source, setSource] = useState(() => {
    const parts = [
      `Symbol ${symbol || "—"} · Intervall ${timeframe || "—"}`,
      feed ? `Feed ${feed}` : "Feed nicht ermittelt",
    ];
    if (delayed !== null) {
      parts.push(delayed ? "verzögert" : "nicht verzögert laut Konfiguration");
    }
    if (currency) parts.push(currency);
    parts.push(`Stand ${formatTime(Date.now(), p.zone, p.locale)}`);
    return parts.join(" · ");
  });
  const [size, setSize] = useState<ScreenshotSizeId>("hd");
  const [preview, setPreview] = useState<string | null>(null);
  const [dimensions, setDimensions] = useState<string>("");
  const [composeError, setComposeError] = useState<string | null>(null);
  const [exportMessage, setExportMessage] = useState<string | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const capture = useCallback(() => {
    setExportMessage(null);
    if (!ws) {
      setSnapshot(null);
      setSnapshotError("Kein Chart-Workspace verfügbar.");
      return;
    }
    try {
      const data = ws.screenshot();
      if (!data) {
        setSnapshot(null);
        setSnapshotError(
          "Vela liefert keinen Snapshot (Renderer ohne Screenshot-Unterstützung oder leerer Chart).",
        );
        return;
      }
      setSnapshot(data);
      setSnapshotError(null);
    } catch (error) {
      setSnapshot(null);
      setSnapshotError(
        `Snapshot fehlgeschlagen: ${describeMarketError(error)}`,
      );
    }
  }, [ws]);

  useEffect(() => {
    capture();
  }, [capture]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  useEffect(() => {
    if (!snapshot) {
      setPreview(null);
      setDimensions("");
      canvasRef.current = null;
      return;
    }
    let cancelled = false;
    const image = new Image();
    image.onload = () => {
      if (cancelled) return;
      try {
        const composed = composeSnapshot(image, {
          title,
          source,
          size,
          footerNote: `${p.zone} · ${formatTime(Date.now(), p.zone, p.locale)}`,
        });
        if (cancelled) return;
        canvasRef.current = composed.canvas;
        setPreview(composed.dataUrl);
        setDimensions(`${composed.width} × ${composed.height}`);
        setComposeError(null);
      } catch (error) {
        setPreview(null);
        setComposeError(describeMarketError(error));
      }
    };
    image.onerror = () => {
      if (cancelled) return;
      setPreview(null);
      setComposeError("Snapshot konnte nicht als Bild geladen werden.");
    };
    image.src = snapshot;
    return () => {
      cancelled = true;
      image.onload = null;
      image.onerror = null;
    };
  }, [snapshot, title, source, size, p.zone, p.locale]);

  function exportLocal() {
    const canvas = canvasRef.current;
    if (!canvas) {
      setExportMessage("Noch keine exportierbare Vorschau vorhanden.");
      return;
    }
    const filename = `tapebell-${(symbol || "chart").replace(/[^A-Za-z0-9._-]+/g, "_")}-${(timeframe || "tf").replace(/[^A-Za-z0-9._-]+/g, "_")}-${size}.png`;
    try {
      // Synchronous data URL keeps the download inside the user gesture.
      const dataUrl = canvas.toDataURL("image/png");
      const link = document.createElement("a");
      link.href = dataUrl;
      link.download = filename;
      link.rel = "noopener";
      document.body.appendChild(link);
      link.click();
      link.remove();
      setExportMessage(`PNG lokal exportiert (${filename}).`);
    } catch (error) {
      setExportMessage(
        `PNG-Export fehlgeschlagen: ${describeMarketError(error)}`,
      );
    }
  }

  return (
    <div
      className="market-overlay-backdrop"
      role="presentation"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <section
        className="market-overlay market-studio"
        role="dialog"
        aria-modal="true"
        aria-label="Screenshot Studio"
      >
        <header className="market-overlay-head">
          <div>
            <h2>Screenshot Studio</h2>
            <p className="market-muted market-small">
              Echter Vela-Snapshot · Vorschau, Titel, Quelle, Attribution und
              lokaler PNG-Export (kein Upload)
            </p>
          </div>
          <Tool label="Screenshot Studio schließen" onClick={onClose}>
            <X />
          </Tool>
        </header>

        <div className="market-studio-grid">
          <div className="market-studio-preview">
            {preview && (
              <img
                src={preview}
                alt="Vorschau des zusammengesetzten Snapshots"
              />
            )}
            {!preview && !snapshotError && !composeError && (
              <p className="market-muted">
                Snapshot und Vorschau werden erstellt …
              </p>
            )}
            {snapshotError && (
              <p className="market-error" role="alert">
                <AlertTriangle /> {snapshotError}
              </p>
            )}
            {composeError && (
              <p className="market-error" role="alert">
                <AlertTriangle /> {composeError}
              </p>
            )}
            {preview && (
              <p className="market-muted market-small">
                Vorschau {dimensions} · Vela-Renderer-Snapshot (ohne
                DOM-Overlays, Fadenkreuz und Nutzerzeichnungen laut Vela-SDK
                0.11.7) · {p.zone}
              </p>
            )}
          </div>

          <div className="market-studio-controls">
            <label className="market-field">
              <span>Titel</span>
              <input
                value={title}
                maxLength={120}
                autoFocus
                onChange={(event) => setTitle(event.target.value)}
                placeholder="z. B. AAPL · Tageschart"
              />
            </label>
            <label className="market-field">
              <span>Quelle (Feld aus Feed/Route, editierbar)</span>
              <textarea
                value={source}
                maxLength={320}
                rows={3}
                onChange={(event) => setSource(event.target.value)}
              />
            </label>
            <div className="market-field">
              <span>Attribution (fest sichtbar)</span>
              <p className="market-muted market-small market-mono">
                {SCREENSHOT_ATTRIBUTION}
              </p>
            </div>
            <label className="market-field">
              <span>Größe</span>
              <select
                value={size}
                onChange={(event) =>
                  setSize(event.target.value as ScreenshotSizeId)
                }
              >
                {SCREENSHOT_SIZES.map((preset) => (
                  <option key={preset.id} value={preset.id}>
                    {preset.label}
                  </option>
                ))}
              </select>
            </label>
            <div className="market-row market-wrap">
              <Button
                onClick={capture}
                title="Aktuellen Chartzustand neu aufnehmen"
              >
                <RefreshCw />
                Neu aufnehmen
              </Button>
              <Button
                className="primary"
                disabled={!preview}
                onClick={exportLocal}
              >
                <Download />
                PNG lokal exportieren
              </Button>
            </div>
            {exportMessage && (
              <p className="market-small" role="status">
                {exportMessage}
              </p>
            )}
            <p className="market-muted market-small">
              Der Export bleibt ausschließlich lokal im Browser (Download). Der
              Snapshot entsteht ausschließlich aus echten Chartdaten des
              aktuellen Workspace; es werden keine Kurse, Beschriftungen oder
              Quellen erfunden. Leere Felder werden im Bild als „nicht
              angegeben“ gekennzeichnet.
            </p>
          </div>
        </div>
      </section>
    </div>
  );
}
