// @ts-check
export const INTERVAL_MINUTES = new Map([
  ["1", 1],
  ["3", 3],
  ["5", 5],
  ["10", 10],
  ["15", 15],
  ["30", 30],
  ["45", 45],
  ["60", 60],
  ["120", 120],
  ["180", 180],
  ["240", 240],
]);

/**
 * Normalisiert Zeitrahmen aus PineTS/Pine auf die Vertragswerte des Marktmoduls.
 * @param {string} timeframe
 * @returns {string}
 */
export function normalizeInterval(timeframe) {
  const raw = String(timeframe ?? "").trim();
  const upper = raw.toUpperCase();
  if (upper === "D" || upper === "1D") return "D";
  if (upper === "W" || upper === "1W") return "W";
  if (upper === "M" || upper === "1M") return "M";
  if (/^\d+$/.test(raw)) {
    const value = String(Number(raw));
    if (INTERVAL_MINUTES.has(value)) return value;
  }
  const hourMatch = upper.match(/^(\d+)H$/);
  if (hourMatch) {
    const value = String(Number(hourMatch[1]) * 60);
    if (INTERVAL_MINUTES.has(value)) return value;
  }
  throw new Error(`Zeitrahmen ${timeframe} wird nicht unterstützt.`);
}
