import type { Context } from "../context";
import { FinError, fail, nowSec, obj } from "./shared";
import {
  Decimal,
  QTY_DP,
  MONEY_DP,
  arr,
  dayStartSec,
  dayStr,
  moneyStr,
  optionalText,
  parseCurrency,
  parseDec,
  parseId,
  parseSymbol,
  qtyStr,
  requireProfile,
  text,
  utcDayStartSec,
  newId,
  type DecRule,
} from "./shared";
import type { BookingRow, PortfolioRow } from "./analytics";

export const BOOKING_KINDS = [
  "buy",
  "sell",
  "deposit",
  "withdrawal",
  "dividend",
  "fee",
] as const;
export type BookingKind = (typeof BOOKING_KINDS)[number];

export interface ParsedBooking {
  kind: BookingKind;
  instrument: string | null;
  quantity: string | null;
  amount: string;
  currency: string;
  fee: string;
  bookedAt: number;
  bookedDay: string;
}

export interface BookingView {
  id: string;
  kind: BookingKind;
  instrument: string | null;
  quantity: string | null;
  amount: string;
  currency: string;
  fee: string;
  bookedAt: string;
  source: "manual" | "csv";
  importId: string | null;
}

interface ImportRow {
  id: string;
  file_name: string;
  row_count: number;
  imported_count: number;
  skipped_count: number;
  created_at: number;
  reverted_at: number | null;
}

function importView(row: ImportRow) {
  return {
    id: row.id,
    fileName: row.file_name,
    rowCount: row.row_count,
    importedCount: row.imported_count,
    skippedCount: row.skipped_count,
    createdAt: row.created_at,
    revertedAt: row.reverted_at,
  };
}

function bookingView(row: BookingRow): BookingView {
  return {
    id: row.id,
    kind: row.kind as BookingKind,
    instrument: row.instrument,
    quantity: row.quantity,
    amount: row.amount,
    currency: row.currency,
    fee: row.fee,
    bookedAt: dayStr(row.booked_at),
    source: row.source,
    importId: row.import_id,
  };
}

function attempt<T>(
  errors: string[],
  label: string,
  fallback: T,
  fn: () => T,
): T {
  try {
    return fn();
  } catch (error) {
    if (error instanceof FinError) {
      errors.push(
        error.message.startsWith(`${label}: `)
          ? error.message
          : `${label}: ${error.message}`,
      );
      return fallback;
    }
    throw error;
  }
}

function decIn(
  errors: string[],
  label: string,
  value: unknown,
  rule: DecRule,
): Decimal | null {
  return attempt<Decimal | null>(errors, label, null, () =>
    parseDec(value, rule),
  );
}

/** Validiert eine einzelne Buchung (API-Eingabe, bereits normalisierte Strings). */
export function validateBookingInput(
  raw: unknown,
  label: string,
): { value: ParsedBooking | null; errors: string[] } {
  const errors: string[] = [];
  let o: Record<string, unknown>;
  try {
    o = obj(raw, label);
  } catch (error) {
    if (error instanceof FinError)
      return { value: null, errors: [error.message] };
    throw error;
  }
  const kindRaw = typeof o.kind === "string" ? o.kind.trim().toLowerCase() : "";
  const kind = (BOOKING_KINDS as readonly string[]).includes(kindRaw)
    ? (kindRaw as BookingKind)
    : null;
  if (!kind)
    errors.push(
      `${label}: Art muss buy, sell, deposit, withdrawal, dividend oder fee sein.`,
    );
  const instrument = attempt<string | null>(errors, label, null, () =>
    o.instrument === undefined || o.instrument === null || o.instrument === ""
      ? null
      : parseSymbol(o.instrument, "Instrument"),
  );
  const quantity =
    o.quantity === undefined || o.quantity === null || o.quantity === ""
      ? null
      : decIn(errors, label, o.quantity, {
          label: "Stückzahl",
          min: "0",
          dp: QTY_DP,
        });
  const amount = decIn(errors, label, o.amount, {
    label: "Betrag",
    min: "0",
    dp: MONEY_DP,
  });
  const currency = attempt<string | null>(errors, label, null, () =>
    parseCurrency(o.currency, "Währung"),
  );
  const fee = decIn(
    errors,
    label,
    o.fee === undefined || o.fee === null || o.fee === "" ? "0" : o.fee,
    { label: "Gebühr", min: "0", dp: MONEY_DP },
  );
  const bookedAt = attempt<number>(errors, label, 0, () =>
    dayStartSec(o.bookedAt, "Buchungstag"),
  );

  if (kind && amount && fee && currency && errors.length === 0) {
    if (amount.lte(0)) errors.push(`${label}: Betrag muss größer als 0 sein.`);
    const trading = kind === "buy" || kind === "sell";
    if (trading) {
      if (!instrument)
        errors.push(`${label}: Instrument ist für ${kind} erforderlich.`);
      if (quantity === null || quantity.lte(0))
        errors.push(`${label}: Stückzahl muss für ${kind} größer als 0 sein.`);
    } else if (quantity !== null) {
      errors.push(`${label}: Stückzahl ist nur für buy und sell zulässig.`);
    }
    if (
      (kind === "deposit" || kind === "withdrawal" || kind === "fee") &&
      instrument
    )
      errors.push(`${label}: Instrument ist für ${kind} nicht zulässig.`);
  }
  if (errors.length || !kind || !amount || !fee || !currency || bookedAt === 0)
    return { value: null, errors };
  return {
    value: {
      kind,
      instrument,
      quantity: quantity ? qtyStr(quantity) : null,
      amount: moneyStr(amount),
      currency,
      fee: moneyStr(fee),
      bookedAt,
      bookedDay: dayStr(bookedAt),
    },
    errors: [],
  };
}

export function bookingFingerprint(b: {
  kind: string;
  instrument: string | null;
  quantity: string | null;
  amount: string;
  currency: string;
  fee: string;
  booked_at: number;
}): string {
  return [
    b.kind,
    b.instrument ?? "",
    b.quantity ?? "",
    b.amount,
    b.currency,
    b.fee,
    String(b.booked_at),
  ].join("|");
}

function existingFingerprint(row: BookingRow): string {
  return (
    row.fingerprint ??
    bookingFingerprint({
      kind: row.kind,
      instrument: row.instrument,
      quantity: row.quantity,
      amount: row.amount,
      currency: row.currency,
      fee: row.fee,
      booked_at: row.booked_at,
    })
  );
}

/**
 * Prüft chronologisch, dass Verkäufe den Bestand nicht übersteigen und ein
 * Instrument je Depot in nur einer Währung geführt wird. Fehler werden je
 * neuer Zeile (Index) zurückgegeben.
 */
export function validateBatch(
  existing: BookingRow[],
  rows: ParsedBooking[],
): Map<number, string> {
  interface Sim {
    isNew: boolean;
    index: number;
    bookedAt: number;
    id: string;
    kind: string;
    instrument: string | null;
    quantity: string | null;
    currency: string;
  }
  const items: Sim[] = [];
  for (const row of existing) {
    items.push({
      isNew: false,
      index: -1,
      bookedAt: row.booked_at,
      id: row.id,
      kind: row.kind,
      instrument: row.instrument,
      quantity: row.quantity,
      currency: row.currency,
    });
  }
  rows.forEach((row, index) => {
    items.push({
      isNew: true,
      index,
      bookedAt: row.bookedAt,
      id: `~${String(index).padStart(6, "0")}`,
      kind: row.kind,
      instrument: row.instrument,
      quantity: row.quantity,
      currency: row.currency,
    });
  });
  items.sort(
    (a, b) =>
      a.bookedAt - b.bookedAt ||
      Number(a.isNew) - Number(b.isNew) ||
      (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
  const holdings = new Map<string, Decimal>();
  const instrumentCurrency = new Map<string, string>();
  const errors = new Map<number, string>();
  for (const item of items) {
    if (item.kind !== "buy" && item.kind !== "sell") continue;
    const symbol = item.instrument ?? "";
    const qty = new Decimal(item.quantity ?? "0");
    const known = instrumentCurrency.get(symbol);
    if (item.isNew && known !== undefined && known !== item.currency) {
      errors.set(
        item.index,
        `Instrument ${symbol} wird bereits in ${known} geführt, nicht in ${item.currency}.`,
      );
      continue;
    }
    if (!known) instrumentCurrency.set(symbol, item.currency);
    const held = holdings.get(symbol) ?? new Decimal(0);
    if (item.kind === "buy") {
      holdings.set(symbol, held.plus(qty));
    } else {
      if (qty.gt(held)) {
        if (item.isNew)
          errors.set(
            item.index,
            `Verkauf von ${qtyStr(qty)} ${symbol} übersteigt den Bestand am Buchungstag (verfügbar ${qtyStr(held)}).`,
          );
        continue;
      }
      holdings.set(symbol, held.minus(qty));
    }
  }
  return errors;
}

async function loadPortfolio(
  ctx: Context,
  portfolioId: string,
): Promise<PortfolioRow> {
  const row = await ctx.db
    .prepare(
      "SELECT id, name, currency, created_at FROM portfolios WHERE owner=? AND id=?",
    )
    .bind(ctx.owner, portfolioId)
    .first<PortfolioRow>();
  if (!row) fail(404, "not_found", "Depot nicht gefunden.");
  return row;
}

async function loadBookings(
  ctx: Context,
  portfolioId: string,
): Promise<BookingRow[]> {
  const result = await ctx.db
    .prepare(
      `SELECT id, kind, instrument, quantity, amount, currency, fee, booked_at, source, import_id, fingerprint
         FROM bookings WHERE owner=? AND portfolio=? ORDER BY booked_at ASC, id ASC`,
    )
    .bind(ctx.owner, portfolioId)
    .all<BookingRow>();
  return result.results ?? [];
}

async function loadImports(
  ctx: Context,
  portfolioId: string,
): Promise<ImportRow[]> {
  const result = await ctx.db
    .prepare(
      `SELECT id, file_name, row_count, imported_count, skipped_count, created_at, reverted_at
         FROM finance_imports WHERE owner=? AND portfolio=? ORDER BY created_at DESC, id DESC`,
    )
    .bind(ctx.owner, portfolioId)
    .all<ImportRow>();
  return result.results ?? [];
}

export async function listPortfolios(ctx: Context): Promise<unknown> {
  const result = await ctx.db
    .prepare(
      `SELECT p.id, p.name, p.currency, p.created_at,
              (SELECT CAST(COUNT(*) AS INTEGER) FROM bookings b WHERE b.owner=p.owner AND b.portfolio=p.id) AS booking_count,
              (SELECT CAST(COUNT(*) AS INTEGER) FROM finance_imports i WHERE i.owner=p.owner AND i.portfolio=p.id AND i.reverted_at IS NULL) AS import_count
         FROM portfolios p WHERE p.owner=? ORDER BY p.created_at ASC, p.id ASC`,
    )
    .bind(ctx.owner)
    .all<{
      id: string;
      name: string;
      currency: string;
      created_at: number;
      booking_count: number;
      import_count: number;
    }>();
  return {
    portfolios: (result.results ?? []).map((row) => ({
      id: row.id,
      name: row.name,
      currency: row.currency,
      createdAt: row.created_at,
      bookingCount: row.booking_count,
      importCount: row.import_count,
    })),
  };
}

export async function createPortfolio(
  ctx: Context,
  body: Record<string, unknown>,
): Promise<unknown> {
  await requireProfile(ctx);
  const id =
    body.id === undefined || body.id === null || body.id === ""
      ? newId()
      : parseId(body.id, "Depot-ID");
  const name = text(body.name, "Name", { min: 1, max: 80 });
  const currency = parseCurrency(body.currency, "Depotwährung");
  const result = await ctx.db
    .prepare(
      `INSERT INTO portfolios(owner, id, name, currency, created_at) VALUES(?,?,?,?,?)
       ON CONFLICT (owner, id) DO NOTHING`,
    )
    .bind(ctx.owner, id, name, currency, nowSec())
    .run();
  if (result.meta.changes !== 1)
    fail(409, "conflict", "Depot-Kennung ist bereits vergeben.");
  return {
    portfolio: {
      id,
      name,
      currency,
      createdAt: nowSec(),
      bookingCount: 0,
      importCount: 0,
    },
  };
}

export async function deletePortfolio(
  ctx: Context,
  portfolioId: string,
): Promise<unknown> {
  await loadPortfolio(ctx, portfolioId);
  const count = await ctx.db
    .prepare(
      "SELECT CAST(COUNT(*) AS INTEGER) AS count FROM bookings WHERE owner=? AND portfolio=?",
    )
    .bind(ctx.owner, portfolioId)
    .first<{ count: number }>();
  if ((count?.count ?? 0) > 0)
    fail(
      409,
      "conflict",
      "Depot enthält Buchungen und kann nicht gelöscht werden.",
    );
  await ctx.db.batch([
    ctx.db
      .prepare("DELETE FROM finance_imports WHERE owner=? AND portfolio=?")
      .bind(ctx.owner, portfolioId),
    ctx.db
      .prepare("DELETE FROM portfolios WHERE owner=? AND id=?")
      .bind(ctx.owner, portfolioId),
  ]);
  return { deleted: true, id: portfolioId };
}

export async function getPortfolio(
  ctx: Context,
  portfolioId: string,
): Promise<unknown> {
  const portfolio = await loadPortfolio(ctx, portfolioId);
  const bookings = await loadBookings(ctx, portfolioId);
  const imports = await loadImports(ctx, portfolioId);
  return {
    portfolio: {
      id: portfolio.id,
      name: portfolio.name,
      currency: portfolio.currency,
      createdAt: portfolio.created_at,
    },
    bookings: bookings.map(bookingView),
    imports: imports.map(importView),
  };
}

export async function addBooking(
  ctx: Context,
  portfolioId: string,
  body: Record<string, unknown>,
): Promise<unknown> {
  await loadPortfolio(ctx, portfolioId);
  const id =
    body.id === undefined || body.id === null || body.id === ""
      ? newId()
      : parseId(body.id, "Buchungs-ID");
  const { value, errors } = validateBookingInput(
    { ...body, id: undefined },
    "Buchung",
  );
  if (!value || errors.length)
    fail(422, "invalid_booking", errors[0] ?? "Buchung ist ungültig.", {
      errors,
    });
  const existing = await loadBookings(ctx, portfolioId);
  if (existing.some((row) => row.id === id))
    fail(409, "conflict", "Buchungs-Kennung ist bereits vergeben.");
  const batchErrors = validateBatch(existing, [value]);
  if (batchErrors.has(0))
    fail(422, "invalid_booking", batchErrors.get(0) ?? "Buchung ist ungültig.");
  const fingerprint = bookingFingerprint({
    kind: value.kind,
    instrument: value.instrument,
    quantity: value.quantity,
    amount: value.amount,
    currency: value.currency,
    fee: value.fee,
    booked_at: value.bookedAt,
  });
  const now = nowSec();
  const result = await ctx.db
    .prepare(
      `INSERT INTO bookings(owner, portfolio, id, source, import_id, kind, instrument, quantity, amount, currency, fee, booked_at, fingerprint, created_at)
       VALUES(?,?,?,'manual',NULL,?,?,?,?,?,?,?,?,?)
       ON CONFLICT (owner, portfolio, id) DO NOTHING`,
    )
    .bind(
      ctx.owner,
      portfolioId,
      id,
      value.kind,
      value.instrument,
      value.quantity,
      value.amount,
      value.currency,
      value.fee,
      value.bookedAt,
      fingerprint,
      now,
    )
    .run();
  if (result.meta.changes !== 1)
    fail(409, "conflict", "Buchung konnte nicht gespeichert werden.");
  return {
    booking: {
      id,
      kind: value.kind,
      instrument: value.instrument,
      quantity: value.quantity,
      amount: value.amount,
      currency: value.currency,
      fee: value.fee,
      bookedAt: value.bookedDay,
      source: "manual" as const,
      importId: null,
    },
  };
}

export async function deleteBooking(
  ctx: Context,
  portfolioId: string,
  bookingId: string,
): Promise<unknown> {
  await loadPortfolio(ctx, portfolioId);
  const row = await ctx.db
    .prepare(
      "SELECT source FROM bookings WHERE owner=? AND portfolio=? AND id=?",
    )
    .bind(ctx.owner, portfolioId, bookingId)
    .first<{ source: string }>();
  if (!row) fail(404, "not_found", "Buchung nicht gefunden.");
  if (row.source !== "manual")
    fail(
      409,
      "imported_booking",
      "CSV-Buchungen können nur über die Rücknahme des Imports entfernt werden.",
    );
  const result = await ctx.db
    .prepare(
      "DELETE FROM bookings WHERE owner=? AND portfolio=? AND id=? AND source='manual'",
    )
    .bind(ctx.owner, portfolioId, bookingId)
    .run();
  if (result.meta.changes !== 1)
    fail(404, "not_found", "Buchung nicht gefunden.");
  return { deleted: true, id: bookingId };
}

const MAX_IMPORT_ROWS = 500;

interface RowResult {
  index: number;
  booking: ParsedBooking | null;
  fingerprint: string | null;
  action: "import" | "skip_existing" | "skip_file" | "reject";
  errors: string[];
}

interface ImportPlan {
  rows: RowResult[];
  toImport: { index: number; booking: ParsedBooking; fingerprint: string }[];
  summary: {
    total: number;
    toImport: number;
    existingDuplicates: number;
    fileDuplicates: number;
    invalid: number;
  };
}

function planImport(existing: BookingRow[], rawRows: unknown[]): ImportPlan {
  const existingFps = new Set(existing.map(existingFingerprint));
  const seen = new Set<string>();
  const rowByIndex = new Map<number, RowResult>();
  const candidates: {
    index: number;
    booking: ParsedBooking;
    fingerprint: string;
  }[] = [];

  rawRows.forEach((raw, index) => {
    const label = `Zeile ${index + 1}`;
    const { value, errors } = validateBookingInput(raw, label);
    if (!value || errors.length) {
      rowByIndex.set(index, {
        index,
        booking: value,
        fingerprint: null,
        action: "reject",
        errors,
      });
      return;
    }
    const fingerprint = bookingFingerprint({
      kind: value.kind,
      instrument: value.instrument,
      quantity: value.quantity,
      amount: value.amount,
      currency: value.currency,
      fee: value.fee,
      booked_at: value.bookedAt,
    });
    if (existingFps.has(fingerprint)) {
      rowByIndex.set(index, {
        index,
        booking: value,
        fingerprint,
        action: "skip_existing",
        errors: [],
      });
      return;
    }
    if (seen.has(fingerprint)) {
      rowByIndex.set(index, {
        index,
        booking: value,
        fingerprint,
        action: "skip_file",
        errors: [],
      });
      return;
    }
    seen.add(fingerprint);
    rowByIndex.set(index, {
      index,
      booking: value,
      fingerprint,
      action: "import",
      errors: [],
    });
    candidates.push({ index, booking: value, fingerprint });
  });

  const batchErrors = validateBatch(
    existing,
    candidates.map((c) => c.booking),
  );
  const toImport: ImportPlan["toImport"] = [];
  candidates.forEach((candidate, candidateIndex) => {
    const entry = rowByIndex.get(candidate.index);
    if (!entry) return;
    const error = batchErrors.get(candidateIndex);
    if (error) {
      entry.action = "reject";
      entry.errors = [`Zeile ${candidate.index + 1}: ${error}`];
    } else {
      toImport.push(candidate);
    }
  });

  const ordered = [...rowByIndex.values()].sort((a, b) => a.index - b.index);
  return {
    rows: ordered,
    toImport,
    summary: {
      total: rawRows.length,
      toImport: toImport.length,
      existingDuplicates: ordered.filter((r) => r.action === "skip_existing")
        .length,
      fileDuplicates: ordered.filter((r) => r.action === "skip_file").length,
      invalid: ordered.filter((r) => r.action === "reject").length,
    },
  };
}

function parseImportRows(body: Record<string, unknown>): unknown[] {
  return arr(body.rows, "Zeilen", 1, MAX_IMPORT_ROWS);
}

export async function previewImport(
  ctx: Context,
  portfolioId: string,
  body: Record<string, unknown>,
): Promise<unknown> {
  await loadPortfolio(ctx, portfolioId);
  const existing = await loadBookings(ctx, portfolioId);
  const plan = planImport(existing, parseImportRows(body));
  return {
    ok: plan.summary.invalid === 0 && plan.summary.toImport > 0,
    rows: plan.rows,
    summary: plan.summary,
  };
}

export async function commitImport(
  ctx: Context,
  portfolioId: string,
  body: Record<string, unknown>,
): Promise<unknown> {
  await loadPortfolio(ctx, portfolioId);
  const importId = parseId(body.importId, "Import-ID");
  const fileName =
    optionalText(body.fileName, "Dateiname", { min: 1, max: 160 }) ??
    "import.csv";
  const existingImport = await ctx.db
    .prepare(
      "SELECT id, file_name, row_count, imported_count, skipped_count, created_at, reverted_at FROM finance_imports WHERE owner=? AND portfolio=? AND id=?",
    )
    .bind(ctx.owner, portfolioId, importId)
    .first<ImportRow>();
  if (existingImport) {
    if (existingImport.reverted_at !== null)
      fail(
        409,
        "import_reverted",
        "Diese Import-ID wurde bereits zurückgenommen und kann nicht erneut verwendet werden.",
      );
    const imported = await ctx.db
      .prepare(
        "SELECT id, kind, instrument, quantity, amount, currency, fee, booked_at, source, import_id, fingerprint FROM bookings WHERE owner=? AND portfolio=? AND import_id=? ORDER BY id ASC",
      )
      .bind(ctx.owner, portfolioId, importId)
      .all<BookingRow>();
    return {
      duplicate: true,
      import: importView(existingImport),
      bookings: (imported.results ?? []).map(bookingView),
    };
  }
  const existing = await loadBookings(ctx, portfolioId);
  const plan = planImport(existing, parseImportRows(body));
  if (plan.summary.invalid > 0)
    fail(
      422,
      "invalid_import",
      `${plan.summary.invalid} Zeile(n) enthalten Fehler. Import wurde nicht ausgeführt.`,
      { rows: plan.rows, summary: plan.summary },
    );
  if (plan.toImport.length === 0)
    fail(
      422,
      "nothing_to_import",
      "Keine neuen Buchungen zu importieren (alle Zeilen sind Dubletten).",
      { rows: plan.rows, summary: plan.summary },
    );
  const now = nowSec();
  const statements = [
    ctx.db
      .prepare(
        `INSERT INTO finance_imports(owner, portfolio, id, file_name, row_count, imported_count, skipped_count, created_at, reverted_at)
         VALUES(?,?,?,?,?,?,?,?,NULL)`,
      )
      .bind(
        ctx.owner,
        portfolioId,
        importId,
        fileName,
        plan.summary.total,
        plan.toImport.length,
        plan.summary.existingDuplicates + plan.summary.fileDuplicates,
        now,
      ),
  ];
  for (const item of plan.toImport) {
    const bookingId = `${importId}-r${item.index + 1}`;
    const b = item.booking;
    statements.push(
      ctx.db
        .prepare(
          `INSERT INTO bookings(owner, portfolio, id, source, import_id, kind, instrument, quantity, amount, currency, fee, booked_at, fingerprint, created_at)
           VALUES(?,?,?,'csv',?,?,?,?,?,?,?,?,?,?)`,
        )
        .bind(
          ctx.owner,
          portfolioId,
          bookingId,
          importId,
          b.kind,
          b.instrument,
          b.quantity,
          b.amount,
          b.currency,
          b.fee,
          b.bookedAt,
          item.fingerprint,
          now,
        ),
    );
  }
  await ctx.db.batch(statements);
  const imported = await ctx.db
    .prepare(
      "SELECT id, kind, instrument, quantity, amount, currency, fee, booked_at, source, import_id, fingerprint FROM bookings WHERE owner=? AND portfolio=? AND import_id=? ORDER BY id ASC",
    )
    .bind(ctx.owner, portfolioId, importId)
    .all<BookingRow>();
  const importRow = await ctx.db
    .prepare(
      "SELECT id, file_name, row_count, imported_count, skipped_count, created_at, reverted_at FROM finance_imports WHERE owner=? AND portfolio=? AND id=?",
    )
    .bind(ctx.owner, portfolioId, importId)
    .first<ImportRow>();
  return {
    duplicate: false,
    import: importRow ? importView(importRow) : null,
    bookings: (imported.results ?? []).map(bookingView),
  };
}

export async function revertImport(
  ctx: Context,
  portfolioId: string,
  importId: string,
): Promise<unknown> {
  await loadPortfolio(ctx, portfolioId);
  const row = await ctx.db
    .prepare(
      "SELECT id, file_name, row_count, imported_count, skipped_count, created_at, reverted_at FROM finance_imports WHERE owner=? AND portfolio=? AND id=?",
    )
    .bind(ctx.owner, portfolioId, importId)
    .first<ImportRow>();
  if (!row) fail(404, "not_found", "Import nicht gefunden.");
  if (row.reverted_at !== null)
    fail(409, "conflict", "Import wurde bereits zurückgenommen.");
  const count = await ctx.db
    .prepare(
      "SELECT CAST(COUNT(*) AS INTEGER) AS count FROM bookings WHERE owner=? AND portfolio=? AND import_id=?",
    )
    .bind(ctx.owner, portfolioId, importId)
    .first<{ count: number }>();
  const now = nowSec();
  const results = await ctx.db.batch([
    ctx.db
      .prepare(
        "DELETE FROM bookings WHERE owner=? AND portfolio=? AND import_id=?",
      )
      .bind(ctx.owner, portfolioId, importId),
    ctx.db
      .prepare(
        "UPDATE finance_imports SET reverted_at=? WHERE owner=? AND portfolio=? AND id=? AND reverted_at IS NULL",
      )
      .bind(now, ctx.owner, portfolioId, importId),
  ]);
  if (results[1]?.meta.changes !== 1)
    fail(409, "conflict", "Import konnte nicht zurückgenommen werden.");
  return {
    reverted: true,
    importId,
    deleted: count?.count ?? 0,
    import: importView({ ...row, reverted_at: now }),
  };
}

export async function exportPortfolio(
  ctx: Context,
  portfolioId: string,
): Promise<unknown> {
  const portfolio = await loadPortfolio(ctx, portfolioId);
  const bookings = await loadBookings(ctx, portfolioId);
  return {
    portfolio: {
      id: portfolio.id,
      name: portfolio.name,
      currency: portfolio.currency,
    },
    exportedAt: new Date().toISOString(),
    bookings: bookings.map(bookingView),
  };
}

interface FxView {
  base: string;
  quote: string;
  rate: string;
  asOf: string;
  source: string;
  createdAt: number;
}

function fxView(row: {
  base: string;
  quote: string;
  rate: string;
  as_of: number;
  source: string;
  created_at: number;
}): FxView {
  return {
    base: row.base,
    quote: row.quote,
    rate: row.rate,
    asOf: dayStr(row.as_of),
    source: row.source,
    createdAt: row.created_at,
  };
}

export async function listFx(ctx: Context): Promise<unknown> {
  const result = await ctx.db
    .prepare(
      "SELECT base, quote, as_of, rate, source, created_at FROM finance_fx_rates WHERE owner=? ORDER BY base ASC, quote ASC, as_of DESC",
    )
    .bind(ctx.owner)
    .all<{
      base: string;
      quote: string;
      as_of: number;
      rate: string;
      source: string;
      created_at: number;
    }>();
  return { rates: (result.results ?? []).map(fxView) };
}

export async function upsertFx(
  ctx: Context,
  body: Record<string, unknown>,
): Promise<unknown> {
  const base = parseCurrency(body.base, "Basiswährung");
  const quote = parseCurrency(body.quote, "Zielwährung");
  if (base === quote)
    fail(
      400,
      "invalid_input",
      "Basis- und Zielwährung müssen verschieden sein.",
    );
  const rate = parseDec(body.rate, {
    label: "FX-Kurs",
    positive: true,
    dp: 10,
    max: "1000000000",
  });
  const asOf = dayStartSec(body.asOf, "FX-Datum");
  if (asOf > utcDayStartSec(nowSec()))
    fail(400, "invalid_input", "FX-Datum darf nicht in der Zukunft liegen.");
  const rateText = rate.toFixed();
  const now = nowSec();
  await ctx.db
    .prepare(
      `INSERT INTO finance_fx_rates(owner, base, quote, as_of, rate, source, created_at)
       VALUES(?,?,?,?,?,'manual',?)
       ON CONFLICT (owner, base, quote, as_of) DO UPDATE SET
         rate=excluded.rate, source='manual', created_at=excluded.created_at`,
    )
    .bind(ctx.owner, base, quote, asOf, rateText, now)
    .run();
  return {
    rate: {
      base,
      quote,
      rate: rateText,
      asOf: dayStr(asOf),
      source: "manual",
      createdAt: now,
    } satisfies FxView,
  };
}

export async function removeFx(
  ctx: Context,
  body: Record<string, unknown>,
): Promise<unknown> {
  const base = parseCurrency(body.base, "Basiswährung");
  const quote = parseCurrency(body.quote, "Zielwährung");
  const asOf = dayStartSec(body.asOf, "FX-Datum");
  const result = await ctx.db
    .prepare(
      "DELETE FROM finance_fx_rates WHERE owner=? AND base=? AND quote=? AND as_of=?",
    )
    .bind(ctx.owner, base, quote, asOf)
    .run();
  if (result.meta.changes !== 1)
    fail(404, "not_found", "FX-Kurs nicht gefunden.");
  return { removed: true, base, quote, asOf: dayStr(asOf) };
}
