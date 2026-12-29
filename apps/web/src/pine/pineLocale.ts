import { ensureVelaLocale } from "../velaLocale";

export { ensureVelaLocale };

/**
 * Nutzt dieselbe idempotente Vela-Locale-Initialisierung wie der Chart
 * (inklusive deutschem Supplement), damit die Ladereihenfolge die
 * Chart-Texte nicht überschreiben kann.
 */
export function velaLocale(locale?: string): string {
  ensureVelaLocale();
  const tag = (locale ?? "").trim();
  return tag || "de-DE";
}
