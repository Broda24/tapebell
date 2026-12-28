import * as Papa from "papaparse";
import type { Booking, BookingKind, NormalizedBooking } from "./api";
import {
  kindFromCsv,
  parseLocalDate,
  parseLocalDecimal,
  type DecimalFormat,
} from "./format";

export type ImportField =
  "kind" | "instrument" | "quantity" | "amount" | "currency" | "fee" | "date";

export const importFields: {
  key: ImportField;
  label: string;
  hint: string;
}[] = [
  {
    key: "kind",
    label: "Art",
    hint: "buy, sell, deposit, withdrawal, dividend, fee",
  },
  { key: "instrument", label: "Instrument", hint: "z. B. AAPL" },
  { key: "quantity", label: "Stückzahl", hint: "nur bei Kauf/Verkauf" },
  { key: "amount", label: "Betrag", hint: "Bruttobetrag ohne Gebühr" },
  { key: "currency", label: "Währung", hint: "leer = Depotwährung" },
  { key: "fee", label: "Gebühr", hint: "leer = 0" },
  { key: "date", label: "Buchungstag", hint: "JJJJ-MM-TT, TT.MM.JJJJ, …" },
];

export type Mapping = Partial<Record<ImportField, string>>;

export interface ParsedCsv {
  headers: string[];
  rows: Record<string, string>[];
  delimiter: string;
  errors: string[];
}

export const MAX_CSV_ROWS = 500;

/** Liest die CSV-Datei ausschließlich lokal im Browser (Papaparse, Trennzeichen automatisch). */
export function parseCsvText(text: string): ParsedCsv {
  const result = Papa.parse<Record<string, unknown>>(text, {
    header: true,
    skipEmptyLines: "greedy",
    transformHeader: (header) => header.trim(),
  });
  const fields = (result.meta.fields ?? [])
    .map((field) => String(field).trim())
    .filter(Boolean);
  const headers = [...new Set(fields)];
  const rows: Record<string, string>[] = [];
  for (const raw of result.data ?? []) {
    const clean: Record<string, string> = {};
    for (const field of fields) clean[field] = String(raw[field] ?? "").trim();
    if (Object.values(clean).some((value) => value !== "")) rows.push(clean);
  }
  const errors = (result.errors ?? [])
    .filter((error) => error.code !== "TooFewFields")
    .map(
      (error) =>
        `CSV-Zeile ${error.row !== undefined ? error.row + 2 : "?"}: ${error.message}`,
    );
  return {
    headers,
    rows,
    delimiter: result.meta.delimiter ?? ",",
    errors,
  };
}

const SYNONYMS: Record<ImportField, string[]> = {
  kind: ["kind", "art", "typ", "type", "buchungsart", "transaktion", "action"],
  instrument: [
    "instrument",
    "symbol",
    "ticker",
    "wertpapier",
    "security",
    "isin",
  ],
  quantity: [
    "quantity",
    "qty",
    "stueckzahl",
    "stückzahl",
    "stueck",
    "stück",
    "anzahl",
    "menge",
    "shares",
    "units",
  ],
  amount: ["amount", "betrag", "wert", "value", "summe", "total", "gross"],
  currency: ["currency", "waehrung", "währung", "ccy"],
  fee: [
    "fee",
    "fees",
    "gebuehr",
    "gebühr",
    "gebuehren",
    "gebühren",
    "kosten",
    "provision",
  ],
  date: [
    "date",
    "datum",
    "buchungstag",
    "booked_at",
    "bookedat",
    "handelstag",
    "tag",
  ],
};

function normalizeHeader(header: string): string {
  return header
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, "")
    .replace(/[^a-z0-9äöüß]/g, "");
}

/** Ordnet CSV-Spalten heuristisch zu; jede Spalte wird höchstens einmal verwendet. */
export function suggestMapping(headers: string[]): Mapping {
  const mapping: Mapping = {};
  const used = new Set<string>();
  for (const field of importFields) {
    const candidates = SYNONYMS[field.key].map(normalizeHeader);
    for (const header of headers) {
      if (used.has(header)) continue;
      const normalized = normalizeHeader(header);
      if (candidates.includes(normalized)) {
        mapping[field.key] = header;
        used.add(header);
        break;
      }
    }
  }
  return mapping;
}

export interface NormalizedRowEntry {
  csvRow: number;
  booking: NormalizedBooking | null;
  errors: string[];
}

export interface NormalizeOptions {
  rows: Record<string, string>[];
  mapping: Mapping;
  fixedKind: BookingKind | "";
  defaultCurrency: string;
  decimalFormat: DecimalFormat;
  locale: string;
}

/** Normalisiert CSV-Zeilen lokal: Dezimalkomma, Datumsformate, Pflichtfelder, verständliche Fehler. */
export function normalizeRows(options: NormalizeOptions): NormalizedRowEntry[] {
  return options.rows.map((row, index) => {
    const csvRow = index + 2;
    const errors: string[] = [];
    const cell = (field: ImportField): string => {
      const column = options.mapping[field];
      return column ? (row[column] ?? "").trim() : "";
    };
    const kindRaw = cell("kind");
    let kind: BookingKind | null = null;
    if (kindRaw) {
      kind = kindFromCsv(kindRaw);
      if (!kind) errors.push(`Art „${kindRaw}“ unbekannt.`);
    } else if (options.fixedKind) {
      kind = options.fixedKind;
    } else {
      errors.push("Art fehlt (Spalte zuordnen oder feste Art wählen).");
    }

    let instrument = cell("instrument").toUpperCase();
    if (instrument && !/^[A-Z0-9][A-Z0-9.:^/-]{0,30}$/.test(instrument)) {
      errors.push(`Instrument „${instrument}“ ungültig.`);
      instrument = "";
    }

    let quantity = "";
    const quantityRaw = cell("quantity");
    if (quantityRaw) {
      const parsed = parseLocalDecimal(
        quantityRaw,
        "quantity",
        options.decimalFormat,
      );
      if (parsed === null || parsed.startsWith("-") || parsed === "0") {
        errors.push(`Stückzahl „${quantityRaw}“ ungültig.`);
      } else {
        quantity = parsed;
      }
    }

    let amount = "";
    const amountRaw = cell("amount");
    if (!amountRaw) {
      errors.push("Betrag fehlt.");
    } else {
      const parsed = parseLocalDecimal(
        amountRaw,
        "money",
        options.decimalFormat,
      );
      if (parsed === null || parsed.startsWith("-") || parsed === "0") {
        errors.push(`Betrag „${amountRaw}“ ungültig.`);
      } else {
        amount = parsed;
      }
    }

    let currency = (cell("currency") || options.defaultCurrency).toUpperCase();
    if (!/^[A-Z]{3}$/.test(currency)) {
      errors.push(`Währung „${currency}“ ungültig.`);
      currency = "";
    }

    let fee = "0";
    const feeRaw = cell("fee");
    if (feeRaw) {
      const parsed = parseLocalDecimal(feeRaw, "money", options.decimalFormat);
      if (parsed === null || parsed.startsWith("-")) {
        errors.push(`Gebühr „${feeRaw}“ ungültig.`);
      } else {
        fee = parsed;
      }
    }

    let bookedAt = "";
    const dateRaw = cell("date");
    if (!dateRaw) {
      errors.push("Datum fehlt.");
    } else {
      const parsed = parseLocalDate(dateRaw, options.locale);
      if (!parsed) errors.push(`Datum „${dateRaw}“ ungültig.`);
      else bookedAt = parsed;
    }

    if (kind) {
      const trading = kind === "buy" || kind === "sell";
      if (trading && !instrument)
        errors.push("Instrument fehlt für Kauf/Verkauf.");
      if (trading && !quantity)
        errors.push("Stückzahl fehlt für Kauf/Verkauf.");
      if (!trading && quantity)
        errors.push("Stückzahl ist nur für Kauf/Verkauf zulässig.");
      if (
        (kind === "deposit" || kind === "withdrawal" || kind === "fee") &&
        instrument
      )
        errors.push(`Instrument ist für ${kind} nicht zulässig.`);
    }

    if (errors.length || !kind || !amount || !currency || !bookedAt) {
      return { csvRow, booking: null, errors };
    }
    const booking: NormalizedBooking = {
      kind,
      amount,
      currency,
      fee,
      bookedAt,
      ...(instrument ? { instrument } : {}),
      ...((kind === "buy" || kind === "sell") && quantity ? { quantity } : {}),
    };
    return { csvRow, booking, errors: [] };
  });
}

/** Exportiert Buchungen als CSV mit Semikolon und Punkt-Dezimalen (lokal, ohne Serverdatei). */
export function buildExportCsv(bookings: Booking[]): string {
  const data = bookings.map((booking) => ({
    kind: booking.kind,
    instrument: booking.instrument ?? "",
    quantity: booking.quantity ?? "",
    amount: booking.amount,
    currency: booking.currency,
    fee: booking.fee,
    booked_at: booking.bookedAt,
    source: booking.source,
    import_id: booking.importId ?? "",
  }));
  return (
    "\uFEFF" +
    Papa.unparse(data, {
      delimiter: ";",
      newline: "\n",
      columns: [
        "kind",
        "instrument",
        "quantity",
        "amount",
        "currency",
        "fee",
        "booked_at",
        "source",
        "import_id",
      ],
    })
  );
}

export function downloadText(
  filename: string,
  text: string,
  mime: string,
): void {
  const blob = new Blob([text], { type: mime });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.style.display = "none";
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
