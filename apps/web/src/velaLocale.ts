import { registerLocale } from "@luxalgo/vela/plugin";
import de from "@luxalgo/vela/locales/de";

let localeRegistered = false;

// Vela's German pack is missing a few newer message ids; the existing 1D range
// chip collides with the topbar's 1D daily timeframe. Register this after the
// base pack so it wins for the same "de" tag.
export const VELA_DE_SUPPLEMENT = {
  "widget.topbar.compare": "Vergleich oder Symbol hinzufügen",
  "widget.topbar.fullscreen": "Vollbild",
  "widget.topbar.timeframeUnavailable": "Für dieses Symbol nicht verfügbar",
  "widget.bottombar.range.1d": "1 Tag",
  "widget.bottombar.all": "ALLE",
  "widget.bottombar.session.regular": "Reguläre Handelszeiten (RTH)",
  "widget.bottombar.session.extended": "Erweiterte Handelszeiten (ETH)",
  "widget.bottombar.session.all": "Alle Handelszeiten (ALL)",
  "widget.bottombar.sessionAll":
    "Handelssitzung – reguläre (RTH), erweiterte (ETH) oder alle (ALL) Handelszeiten",
};

/** Idempotent Vela locale setup shared by chart and Pine views. */
export function ensureVelaLocale(): void {
  if (localeRegistered) return;
  registerLocale(de);
  registerLocale({ locale: "de", messages: VELA_DE_SUPPLEMENT });
  localeRegistered = true;
}
