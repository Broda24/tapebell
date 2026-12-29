import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
} from "react";
import { Decimal } from "decimal.js";
import {
  Download,
  FileSpreadsheet,
  Plus,
  RefreshCw,
  Trash2,
  Undo2,
  Upload,
} from "lucide-react";
import { Button, Field, Panel } from "@tapebell/ui";
import type { FeatureProps } from "../feature";
import {
  FinError,
  fin,
  finDelete,
  newClientId,
  type Booking,
  type BookingKind,
  type ImportGroup,
  type ImportPlan,
  type NormalizedBooking,
  type PortfolioDetail,
  type PortfolioSummary,
} from "./api";
import {
  MAX_CSV_ROWS,
  buildExportCsv,
  downloadText,
  importFields,
  normalizeRows,
  parseCsvText,
  suggestMapping,
  type ImportField,
  type Mapping,
  type NormalizedRowEntry,
  type ParsedCsv,
} from "./csv";
import {
  actionLabels,
  fmtBookedDay,
  fmtDateTime,
  fmtDecimal,
  fmtMoney,
  fmtPrice,
  fmtQty,
  fmtSignedMoney,
  kindLabels,
  parseLocalDate,
  parseLocalDecimal,
  todayInputValue,
  type DecimalFormat,
} from "./format";
import { useLoad } from "./hooks";
import {
  FinBadge,
  FinEmpty,
  FinError as FinErrorBox,
  FinLoading,
  FinNotice,
  FinPageHead,
  type Tone,
} from "./ui";

const currencies = ["EUR", "USD", "CHF", "GBP"];
const bookingKindOptions: BookingKind[] = [
  "buy",
  "sell",
  "deposit",
  "withdrawal",
  "dividend",
  "fee",
];

interface LocalPosition {
  symbol: string;
  currency: string;
  quantity: string;
  avgCost: string;
  costBasis: string;
  realized: string;
}

interface LocalSummary {
  cash: { currency: string; amount: string }[];
  positions: LocalPosition[];
  realized: { currency: string; amount: string }[];
}

function localSummary(bookings: Booking[]): LocalSummary {
  const cash = new Map<string, Decimal>();
  const realized = new Map<string, Decimal>();
  interface Accum {
    symbol: string;
    currency: string;
    qty: Decimal;
    cost: Decimal;
    realized: Decimal;
  }
  const positions = new Map<string, Accum>();
  const add = (map: Map<string, Decimal>, key: string, value: Decimal) => {
    map.set(key, (map.get(key) ?? new Decimal(0)).plus(value));
  };
  for (const booking of bookings) {
    const amount = new Decimal(booking.amount);
    const fee = new Decimal(booking.fee);
    if (booking.kind === "buy" || booking.kind === "sell") {
      const symbol = booking.instrument ?? "";
      const key = `${symbol}|${booking.currency}`;
      const pos = positions.get(key) ?? {
        symbol,
        currency: booking.currency,
        qty: new Decimal(0),
        cost: new Decimal(0),
        realized: new Decimal(0),
      };
      const qty = new Decimal(booking.quantity ?? "0");
      if (booking.kind === "buy") {
        add(cash, booking.currency, amount.plus(fee).negated());
        pos.qty = pos.qty.plus(qty);
        pos.cost = pos.cost.plus(amount).plus(fee);
      } else {
        const held = pos.qty;
        const sold = qty.gt(held) ? held : qty;
        const costSold = sold.eq(held)
          ? pos.cost
          : held.gt(0)
            ? pos.cost.div(held).mul(sold)
            : new Decimal(0);
        const proceeds = amount.minus(fee);
        pos.realized = pos.realized.plus(proceeds).minus(costSold);
        add(realized, booking.currency, proceeds.minus(costSold));
        pos.qty = held.minus(sold);
        pos.cost = pos.cost.minus(costSold);
        if (pos.qty.lte(0)) {
          pos.qty = new Decimal(0);
          pos.cost = new Decimal(0);
        }
        add(cash, booking.currency, proceeds);
      }
      positions.set(key, pos);
    } else if (booking.kind === "deposit" || booking.kind === "dividend") {
      add(cash, booking.currency, amount.minus(fee));
    } else {
      add(cash, booking.currency, amount.plus(fee).negated());
    }
  }
  return {
    cash: [...cash.entries()]
      .filter(([, value]) => !value.isZero())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([currency, value]) => ({ currency, amount: value.toFixed(2) })),
    positions: [...positions.values()]
      .filter((pos) => pos.qty.gt(0))
      .sort((a, b) => a.symbol.localeCompare(b.symbol))
      .map((pos) => ({
        symbol: pos.symbol,
        currency: pos.currency,
        quantity: pos.qty.toFixed(),
        avgCost: pos.cost.div(pos.qty).toFixed(6),
        costBasis: pos.cost.toFixed(2),
        realized: pos.realized.toFixed(2),
      })),
    realized: [...realized.entries()]
      .filter(([, value]) => !value.isZero())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([currency, value]) => ({ currency, amount: value.toFixed(2) })),
  };
}

type PortfolioRef = Pick<PortfolioSummary, "id" | "name" | "currency">;

function ManualBookingForm({
  portfolio,
  p,
  onSaved,
}: {
  portfolio: PortfolioRef;
  p: FeatureProps["p"];
  onSaved: () => void;
}) {
  const [kind, setKind] = useState<BookingKind>("buy");
  const [instrument, setInstrument] = useState("");
  const [quantity, setQuantity] = useState("");
  const [amount, setAmount] = useState("");
  const [currency, setCurrency] = useState(portfolio.currency);
  const [fee, setFee] = useState("0");
  const [bookedAt, setBookedAt] = useState(todayInputValue(p.zone));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    setCurrency(portfolio.currency);
  }, [portfolio.currency]);

  const trading = kind === "buy" || kind === "sell";
  const instrumentAllowed = trading || kind === "dividend";

  async function submit(event: FormEvent) {
    event.preventDefault();
    setError("");
    const amountText = parseLocalDecimal(amount, "money");
    if (!amountText || amountText.startsWith("-") || amountText === "0") {
      setError(
        "Betrag muss eine positive Dezimalzahl sein (Dezimalkomma erlaubt).",
      );
      return;
    }
    const feeText = parseLocalDecimal(fee || "0", "money");
    if (!feeText || feeText.startsWith("-")) {
      setError("Gebühr muss eine nicht-negative Dezimalzahl sein.");
      return;
    }
    let quantityText: string | undefined;
    if (trading) {
      const parsed = parseLocalDecimal(quantity, "quantity");
      if (!parsed || parsed.startsWith("-") || parsed === "0") {
        setError(
          "Stückzahl muss für Kauf/Verkauf eine positive Dezimalzahl sein.",
        );
        return;
      }
      quantityText = parsed;
    }
    const date = parseLocalDate(bookedAt, p.locale);
    if (!date) {
      setError("Buchungstag ist ungültig (z. B. 2026-12-28 oder 28.12.2026).");
      return;
    }
    const symbol = instrument.trim().toUpperCase();
    if (trading && !symbol) {
      setError("Instrument ist für Kauf/Verkauf erforderlich.");
      return;
    }
    const ccy = currency.trim().toUpperCase();
    if (!/^[A-Z]{3}$/.test(ccy)) {
      setError("Währung muss ein Drei-Buchstaben-Code sein (z. B. EUR).");
      return;
    }
    const body: Record<string, unknown> = {
      kind,
      amount: amountText,
      currency: ccy,
      fee: feeText,
      bookedAt: date,
    };
    if (instrumentAllowed && symbol) body.instrument = symbol;
    if (quantityText) body.quantity = quantityText;
    setBusy(true);
    try {
      await fin(
        `portfolios/${encodeURIComponent(portfolio.id)}/bookings`,
        body,
      );
      setAmount("");
      setQuantity("");
      setInstrument("");
      setFee("0");
      onSaved();
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : "Buchung konnte nicht gespeichert werden.",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="fin-form" onSubmit={submit}>
      <div className="fin-grid">
        <Field label="Art">
          <select
            value={kind}
            onChange={(e) => setKind(e.target.value as BookingKind)}
          >
            {bookingKindOptions.map((item) => (
              <option key={item} value={item}>
                {kindLabels[item]}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Buchungstag">
          <input
            required
            value={bookedAt}
            placeholder="JJJJ-MM-TT"
            onChange={(e) => setBookedAt(e.target.value)}
          />
        </Field>
        {instrumentAllowed && (
          <Field
            label={kind === "dividend" ? "Instrument (optional)" : "Instrument"}
          >
            <input
              value={instrument}
              maxLength={31}
              placeholder="z. B. AAPL"
              onChange={(e) => setInstrument(e.target.value.toUpperCase())}
            />
          </Field>
        )}
        {trading && (
          <Field label="Stückzahl">
            <input
              required
              inputMode="decimal"
              value={quantity}
              onChange={(e) => setQuantity(e.target.value)}
            />
          </Field>
        )}
        <Field label="Betrag (brutto, ohne Gebühr)">
          <input
            required
            inputMode="decimal"
            value={amount}
            placeholder="z. B. 1.234,56"
            onChange={(e) => setAmount(e.target.value)}
          />
        </Field>
        <Field label="Gebühr">
          <input
            inputMode="decimal"
            value={fee}
            onChange={(e) => setFee(e.target.value)}
          />
        </Field>
        <Field label="Währung">
          <select
            value={currency}
            onChange={(e) => setCurrency(e.target.value)}
          >
            {[...new Set([...currencies, portfolio.currency, currency])].map(
              (item) => (
                <option key={item} value={item}>
                  {item}
                </option>
              ),
            )}
          </select>
        </Field>
      </div>
      <p className="fin-hint">
        {kind === "buy" &&
          "Kauf: Betrag = Kurswert ohne Gebühr; die Gebühr wird der Kostenbasis zugerechnet."}
        {kind === "sell" &&
          "Verkauf: Betrag = Erlös ohne Gebühr; die Gebühr wird vom Erlös abgezogen."}
        {kind === "deposit" &&
          "Einzahlung: Betrag abzüglich Gebühr erhöht das Guthaben."}
        {kind === "withdrawal" &&
          "Auszahlung: Betrag zuzüglich Gebühr belastet das Guthaben."}
        {kind === "dividend" &&
          "Dividende: Betrag abzüglich einbehaltener Gebühr/Steuer; getrennt von Kursgewinnen."}
        {kind === "fee" &&
          "Gebühr: Betrag belastet das Guthaben als eigene Buchung."}
      </p>
      {error && <FinNotice tone="danger">{error}</FinNotice>}
      <div className="fin-row">
        <Button type="submit" className="primary" disabled={busy}>
          <Plus />
          {busy ? "Wird gespeichert …" : "Buchung speichern"}
        </Button>
      </div>
    </form>
  );
}

interface DisplayRow {
  csvRow: number;
  booking: NormalizedBooking | null;
  status: string;
  tone: Tone;
  errors: string[];
}

function CsvImport({
  portfolio,
  p,
  onImported,
}: {
  portfolio: PortfolioRef;
  p: FeatureProps["p"];
  onImported: (message: string) => void;
}) {
  const [fileName, setFileName] = useState("");
  const [parsed, setParsed] = useState<ParsedCsv | null>(null);
  const [localError, setLocalError] = useState("");
  const [mapping, setMapping] = useState<Mapping>({});
  const [fixedKind, setFixedKind] = useState<BookingKind | "">("");
  const [decimalFormat, setDecimalFormat] = useState<DecimalFormat>("auto");
  const [skipInvalid, setSkipInvalid] = useState(false);
  const [plan, setPlan] = useState<ImportPlan | null>(null);
  const [previewEntries, setPreviewEntries] = useState<NormalizedRowEntry[]>(
    [],
  );
  const [importId, setImportId] = useState("");
  const [previewing, setPreviewing] = useState(false);
  const [importing, setImporting] = useState(false);
  const [serverError, setServerError] = useState("");
  const fileInput = useRef<HTMLInputElement>(null);

  const entries = useMemo(
    () =>
      parsed
        ? normalizeRows({
            rows: parsed.rows,
            mapping,
            fixedKind,
            defaultCurrency: portfolio.currency,
            decimalFormat,
            locale: p.locale,
          })
        : [],
    [parsed, mapping, fixedKind, portfolio.currency, decimalFormat, p.locale],
  );
  const validEntries = useMemo(
    () => entries.filter((entry) => entry.booking !== null),
    [entries],
  );
  const localInvalid = entries.length - validEntries.length;

  function resetPreview() {
    setPlan(null);
    setPreviewEntries([]);
    setImportId("");
    setServerError("");
  }

  function resetAll() {
    setFileName("");
    setParsed(null);
    setLocalError("");
    setMapping({});
    setFixedKind("");
    setDecimalFormat("auto");
    setSkipInvalid(false);
    resetPreview();
    if (fileInput.current) fileInput.current.value = "";
  }

  async function onFile(event: ChangeEvent<HTMLInputElement>) {
    resetAll();
    const file = event.target.files?.[0];
    if (!file) return;
    if (file.size > 2_000_000) {
      setLocalError("Die Datei ist zu groß (maximal 2 MB).");
      return;
    }
    try {
      const text = await file.text();
      const csv = parseCsvText(text);
      if (!csv.headers.length) {
        setLocalError("Die CSV-Datei enthält keine Kopfzeile.");
        return;
      }
      if (csv.rows.length === 0) {
        setLocalError("Die CSV-Datei enthält keine Datenzeilen.");
        return;
      }
      if (csv.rows.length > MAX_CSV_ROWS) {
        setLocalError(
          `Die CSV-Datei enthält ${csv.rows.length} Zeilen; maximal ${MAX_CSV_ROWS} Zeilen je Import sind zulässig.`,
        );
        return;
      }
      setFileName(file.name);
      setParsed(csv);
      setMapping(suggestMapping(csv.headers));
    } catch {
      setLocalError("Die Datei konnte nicht lokal gelesen werden.");
    }
  }

  async function runPreview() {
    resetPreview();
    if (!parsed) return;
    if (!validEntries.length) {
      setServerError("Es gibt keine lokal gültigen Zeilen für die Prüfung.");
      return;
    }
    setPreviewing(true);
    try {
      const response = await fin<ImportPlan>(
        `portfolios/${encodeURIComponent(portfolio.id)}/imports/preview`,
        { rows: validEntries.map((entry) => entry.booking) },
      );
      setPlan(response);
      setPreviewEntries(validEntries);
      setImportId(newClientId());
    } catch (cause) {
      setServerError(
        cause instanceof Error
          ? cause.message
          : "Importprüfung fehlgeschlagen.",
      );
    } finally {
      setPreviewing(false);
    }
  }

  async function runImport() {
    if (!plan || !importId || !previewEntries.length) return;
    if (localInvalid > 0 && !skipInvalid) return;
    setImporting(true);
    setServerError("");
    try {
      const response = await fin<{
        duplicate: boolean;
        import: ImportGroup | null;
        bookings: Booking[];
      }>(`portfolios/${encodeURIComponent(portfolio.id)}/imports`, {
        importId,
        fileName: fileName || "import.csv",
        rows: previewEntries.map((entry) => entry.booking),
      });
      const importedCount =
        response.import?.importedCount ?? response.bookings.length;
      const skippedCount = response.import?.skippedCount ?? 0;
      resetAll();
      onImported(
        response.duplicate
          ? `Import war bereits vorhanden (idempotent): ${importedCount} Buchung(en), ${skippedCount} Dublette(n).`
          : `CSV-Import übernommen: ${importedCount} Buchung(en), ${skippedCount} Dublette(n) übersprungen.${localInvalid > 0 && skipInvalid ? ` ${localInvalid} lokalfehlerhafte Zeile(n) wurden nicht gesendet.` : ""}`,
      );
    } catch (cause) {
      if (cause instanceof FinError) setServerError(cause.message);
      else
        setServerError(
          cause instanceof Error ? cause.message : "Import fehlgeschlagen.",
        );
    } finally {
      setImporting(false);
    }
  }

  const displayRows: DisplayRow[] = useMemo(() => {
    if (plan) {
      const fromServer: DisplayRow[] = plan.rows.map((row) => {
        const entry = previewEntries[row.index];
        const tone: Tone =
          row.action === "import"
            ? "ok"
            : row.action === "reject"
              ? "danger"
              : "warn";
        return {
          csvRow: entry?.csvRow ?? row.index + 2,
          booking: row.booking,
          status: actionLabels[row.action],
          tone,
          errors: row.errors,
        };
      });
      const fromLocal: DisplayRow[] = entries
        .filter((entry) => entry.booking === null)
        .map((entry) => ({
          csvRow: entry.csvRow,
          booking: null,
          status: "Lokaler Fehler",
          tone: "danger" as Tone,
          errors: entry.errors,
        }));
      return [...fromLocal, ...fromServer].sort((a, b) => a.csvRow - b.csvRow);
    }
    return entries.map((entry) => ({
      csvRow: entry.csvRow,
      booking: entry.booking,
      status: entry.booking ? "Bereit zur Prüfung" : "Lokaler Fehler",
      tone: entry.booking ? ("muted" as Tone) : ("danger" as Tone),
      errors: entry.errors,
    }));
  }, [plan, previewEntries, entries]);

  const canImport =
    !!plan &&
    plan.summary.invalid === 0 &&
    plan.summary.toImport > 0 &&
    (localInvalid === 0 || skipInvalid) &&
    !importing;

  return (
    <div className="fin-import">
      <p className="fin-hint">
        Die Originaldatei wird ausschließlich lokal im Browser gelesen und
        geparst (Papaparse). An die API gehen nur die normalisierten Zeilen zur
        Prüfung und Speicherung. Spalten werden nach der Kopfzeile automatisch
        vorgeschlagen und können angepasst werden.
      </p>
      <div className="fin-upload-row">
        <label className="fin-file-label">
          <Upload />
          <span>{fileName ? fileName : "CSV-Datei wählen"}</span>
          <input
            ref={fileInput}
            className="fin-file-input"
            type="file"
            accept=".csv,text/csv,text/plain"
            onChange={(event) => void onFile(event)}
          />
        </label>
        {parsed && (
          <Button onClick={resetAll} disabled={previewing || importing}>
            Datei entfernen
          </Button>
        )}
        <small>
          {parsed
            ? `${parsed.rows.length} Datenzeile(n), Trennzeichen „${parsed.delimiter === "\t" ? "TAB" : parsed.delimiter}“, Spalten: ${parsed.headers.length}`
            : `Maximal ${MAX_CSV_ROWS} Zeilen, 2 MB, UTF-8.`}
        </small>
      </div>
      {localError && <FinNotice tone="danger">{localError}</FinNotice>}
      {parsed && parsed.errors.length > 0 && (
        <FinNotice tone="warn">
          CSV-Hinweise: {parsed.errors.slice(0, 5).join(" · ")}
          {parsed.errors.length > 5
            ? ` (+${parsed.errors.length - 5} weitere)`
            : ""}
        </FinNotice>
      )}

      {parsed && (
        <>
          <div className="fin-map-grid">
            {importFields.map((field) => (
              <Field key={field.key} label={`${field.label} (${field.hint})`}>
                <select
                  value={mapping[field.key] ?? ""}
                  onChange={(event) => {
                    const value = event.target.value;
                    setMapping((current) => {
                      const next = { ...current };
                      if (value) next[field.key as ImportField] = value;
                      else delete next[field.key as ImportField];
                      return next;
                    });
                    resetPreview();
                  }}
                >
                  <option value="">— nicht zugeordnet —</option>
                  {parsed.headers.map((header) => (
                    <option key={header} value={header}>
                      {header}
                    </option>
                  ))}
                </select>
              </Field>
            ))}
            <Field label="Feste Art (falls Spalte leer/unzugeordnet)">
              <select
                value={fixedKind}
                onChange={(event) => {
                  setFixedKind(event.target.value as BookingKind | "");
                  resetPreview();
                }}
              >
                <option value="">— keine —</option>
                {bookingKindOptions.map((item) => (
                  <option key={item} value={item}>
                    {kindLabels[item]}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Dezimalformat">
              <select
                value={decimalFormat}
                onChange={(event) => {
                  setDecimalFormat(event.target.value as DecimalFormat);
                  resetPreview();
                }}
              >
                <option value="auto">Automatisch (Komma/Punkt erkennen)</option>
                <option value="comma">Dezimalkomma (1.234,56)</option>
                <option value="dot">Dezimalpunkt (1,234.56)</option>
              </select>
            </Field>
          </div>

          <div className="fin-row fin-wrap">
            <Button
              onClick={() => void runPreview()}
              disabled={previewing || importing}
            >
              <FileSpreadsheet />
              {previewing ? "Prüfung läuft …" : "Import prüfen (Vorschau)"}
            </Button>
            <Button
              className="primary"
              onClick={() => void runImport()}
              disabled={!canImport}
            >
              {importing
                ? "Import läuft …"
                : plan
                  ? `Import übernehmen (${plan.summary.toImport})`
                  : "Import übernehmen"}
            </Button>
            {localInvalid > 0 && (
              <label className="fin-check-label">
                <input
                  type="checkbox"
                  checked={skipInvalid}
                  onChange={(event) => setSkipInvalid(event.target.checked)}
                  disabled={previewing || importing}
                />
                {localInvalid} lokalfehlerhafte Zeile(n) nicht senden
              </label>
            )}
          </div>

          {plan && (
            <div className="fin-summary-strip">
              <FinBadge tone="ok">
                {plan.summary.toImport} importierbar
              </FinBadge>
              <FinBadge tone="warn">
                {plan.summary.existingDuplicates} Dublette(n) im Depot
              </FinBadge>
              <FinBadge tone="warn">
                {plan.summary.fileDuplicates} Dublette(n) in Datei
              </FinBadge>
              <FinBadge
                tone={
                  plan.summary.invalid > 0 || localInvalid > 0
                    ? "danger"
                    : "muted"
                }
              >
                {plan.summary.invalid + localInvalid} Fehler
              </FinBadge>
              <small>
                Buchungen mit „im Depot vorhanden“ oder „in Datei“ werden
                übersprungen. Fehlerhafte Zeilen blockieren den Import.
              </small>
            </div>
          )}
          {serverError && <FinNotice tone="danger">{serverError}</FinNotice>}

          {displayRows.length > 0 && (
            <div className="fin-table-wrap fin-import-table">
              <table className="fin-table">
                <thead>
                  <tr>
                    <th>Zeile</th>
                    <th>Art</th>
                    <th>Instrument</th>
                    <th>Stückzahl</th>
                    <th>Betrag</th>
                    <th>Währung</th>
                    <th>Gebühr</th>
                    <th>Datum</th>
                    <th>Status</th>
                    <th>Meldung</th>
                  </tr>
                </thead>
                <tbody>
                  {displayRows.map((row) => (
                    <tr key={row.csvRow}>
                      <td>{row.csvRow}</td>
                      <td>
                        {row.booking ? kindLabels[row.booking.kind] : "—"}
                      </td>
                      <td>{row.booking?.instrument ?? "—"}</td>
                      <td>
                        {row.booking?.quantity
                          ? fmtQty(row.booking.quantity, p.locale)
                          : "—"}
                      </td>
                      <td>
                        {row.booking
                          ? fmtDecimal(row.booking.amount, p.locale, 2, 6)
                          : "—"}
                      </td>
                      <td>{row.booking?.currency ?? "—"}</td>
                      <td>
                        {row.booking
                          ? fmtDecimal(row.booking.fee, p.locale, 2, 6)
                          : "—"}
                      </td>
                      <td>
                        {row.booking
                          ? fmtBookedDay(row.booking.bookedAt, p.locale)
                          : "—"}
                      </td>
                      <td>
                        <FinBadge tone={row.tone}>{row.status}</FinBadge>
                      </td>
                      <td className="fin-errors">
                        {row.errors.length ? row.errors.join(" ") : "—"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
      <p className="fin-hint">
        Exportierte CSVs enthalten neben Art, Instrument, Stückzahl, Betrag,
        Währung, Gebühr und Datum auch source/import_id. Beim Import werden
        unbekannte Spalten ignoriert; die Art wird über deutsche oder englische
        Bezeichnungen erkannt.
      </p>
    </div>
  );
}

function PortfolioDetailView({
  summary,
  p,
  onListChanged,
  onDeleted,
}: {
  summary: PortfolioSummary;
  p: FeatureProps["p"];
  onListChanged: () => void;
  onDeleted: () => void;
}) {
  const state = useLoad(
    (signal) =>
      fin<PortfolioDetail>(
        `portfolios/${encodeURIComponent(summary.id)}`,
        undefined,
        signal,
      ),
    [summary.id],
  );
  const [busyId, setBusyId] = useState("");
  const [actionError, setActionError] = useState("");
  const [notice, setNotice] = useState("");

  const detail = state.data;
  const local = useMemo(
    () => (detail ? localSummary(detail.bookings) : null),
    [detail],
  );

  function refreshAll() {
    state.reload();
    onListChanged();
  }

  async function removeBooking(booking: Booking) {
    if (
      !confirm(
        `Manuelle Buchung (${kindLabels[booking.kind]}, ${booking.bookedAt}) löschen?`,
      )
    )
      return;
    setBusyId(booking.id);
    setActionError("");
    setNotice("");
    try {
      await finDelete(
        `portfolios/${encodeURIComponent(summary.id)}/bookings/${encodeURIComponent(booking.id)}`,
      );
      setNotice("Manuelle Buchung gelöscht.");
      refreshAll();
    } catch (cause) {
      setActionError(
        cause instanceof Error ? cause.message : "Löschen fehlgeschlagen.",
      );
    } finally {
      setBusyId("");
    }
  }

  async function revertImport(group: ImportGroup) {
    if (
      !confirm(
        `CSV-Import „${group.fileName}“ zurücknehmen? Alle ${group.importedCount} Buchungen dieses Imports werden gelöscht; manuelle Buchungen bleiben erhalten.`,
      )
    )
      return;
    setBusyId(group.id);
    setActionError("");
    setNotice("");
    try {
      const result = await fin<{ deleted: number }>(
        `portfolios/${encodeURIComponent(summary.id)}/imports/${encodeURIComponent(group.id)}/revert`,
        {},
      );
      setNotice(
        `Import zurückgenommen: ${result.deleted} Buchung(en) gelöscht. Manuelle Buchungen bleiben unverändert.`,
      );
      refreshAll();
    } catch (cause) {
      setActionError(
        cause instanceof Error ? cause.message : "Rücknahme fehlgeschlagen.",
      );
    } finally {
      setBusyId("");
    }
  }

  function exportCsv() {
    if (!detail) return;
    const csv = buildExportCsv(detail.bookings);
    const safeName =
      summary.name.replace(/[^A-Za-z0-9_-]+/g, "_").slice(0, 40) || "depot";
    downloadText(
      `${safeName}-buchungen-${todayInputValue(p.zone)}.csv`,
      csv,
      "text/csv;charset=utf-8",
    );
    setNotice(
      `CSV mit ${detail.bookings.length} Buchung(en) lokal erstellt und zum Download angeboten.`,
    );
  }

  async function removePortfolio() {
    if (summary.bookingCount > 0) return;
    if (
      !confirm(
        `Depot „${summary.name}“ löschen? Dies ist nur möglich, weil keine Buchungen vorhanden sind.`,
      )
    )
      return;
    setBusyId("portfolio");
    setActionError("");
    try {
      await finDelete(`portfolios/${encodeURIComponent(summary.id)}`);
      onDeleted();
    } catch (cause) {
      setActionError(
        cause instanceof Error
          ? cause.message
          : "Depot konnte nicht gelöscht werden.",
      );
      setBusyId("");
    }
  }

  if (state.loading && !detail)
    return <FinLoading label="Depot und Buchungen werden geladen …" />;
  if (state.error && !detail)
    return <FinErrorBox message={state.error} retry={state.reload} />;
  if (!detail || !local) return null;

  return (
    <div className="fin-stack">
      <div className="fin-account-bar">
        <div className="fin-account-meta">
          <FinBadge tone="info">Manuelles Depot</FinBadge>
          <span>
            {summary.name} · Basiswährung {summary.currency}
          </span>
          <small>
            {detail.bookings.length} Buchung(en) · {detail.imports.length}{" "}
            Importgruppe(n) · getrennt vom Paper-Konto
          </small>
        </div>
        <div className="fin-row">
          <Button onClick={state.reload} disabled={state.loading}>
            <RefreshCw />
            {state.loading ? "Lädt …" : "Neu laden"}
          </Button>
          <Button onClick={exportCsv} disabled={!detail.bookings.length}>
            <Download />
            CSV exportieren
          </Button>
          {summary.bookingCount === 0 && (
            <Button
              className="danger"
              onClick={() => void removePortfolio()}
              disabled={busyId === "portfolio"}
            >
              <Trash2 />
              Depot löschen
            </Button>
          )}
        </div>
      </div>

      {state.error && (
        <FinErrorBox message={state.error} retry={state.reload} />
      )}
      {actionError && <FinNotice tone="danger">{actionError}</FinNotice>}
      {notice && <FinNotice tone="ok">{notice}</FinNotice>}

      <div className="fin-two-col">
        <Panel title="Guthaben je Währung">
          {local.cash.length === 0 ? (
            <FinEmpty>Keine Guthabenbuchungen vorhanden.</FinEmpty>
          ) : (
            <div className="fin-cash-list">
              {local.cash.map((row) => (
                <div key={row.currency} className="fin-cash-row">
                  <span>{row.currency}</span>
                  <strong>
                    {fmtMoney(row.amount, row.currency, p.locale, p.privacy)}
                  </strong>
                </div>
              ))}
              <small>
                Berechnet aus Buchungen (Ein-/Auszahlungen, Käufe, Verkäufe,
                Dividenden, Gebühren). Keine Marktbewertung – diese folgt in der Risikoübersicht.
              </small>
            </div>
          )}
        </Panel>
        <Panel title="Positionen (Einstand, ohne Marktbewertung)">
          {local.positions.length === 0 ? (
            <FinEmpty>Keine offenen Positionen.</FinEmpty>
          ) : (
            <div className="fin-table-wrap">
              <table className="fin-table">
                <thead>
                  <tr>
                    <th>Symbol</th>
                    <th>Stückzahl</th>
                    <th>Ø Einstand</th>
                    <th>Kostenbasis</th>
                    <th>Realisiert</th>
                  </tr>
                </thead>
                <tbody>
                  {local.positions.map((pos) => (
                    <tr key={`${pos.symbol}|${pos.currency}`}>
                      <td>
                        <strong>{pos.symbol}</strong>{" "}
                        <small>{pos.currency}</small>
                      </td>
                      <td>{fmtQty(pos.quantity, p.locale, p.privacy)}</td>
                      <td>{fmtPrice(pos.avgCost, p.locale)}</td>
                      <td>
                        {fmtMoney(
                          pos.costBasis,
                          pos.currency,
                          p.locale,
                          p.privacy,
                        )}
                      </td>
                      <td>
                        {fmtSignedMoney(
                          pos.realized,
                          pos.currency,
                          p.locale,
                          p.privacy,
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {local.realized.length > 0 && (
            <div className="fin-realized">
              {local.realized.map((row) => (
                <small key={row.currency}>
                  Realisiert ({row.currency}):{" "}
                  {fmtSignedMoney(
                    row.amount,
                    row.currency,
                    p.locale,
                    p.privacy,
                  )}
                </small>
              ))}
            </div>
          )}
        </Panel>
      </div>

      <div className="fin-two-col fin-wide-left">
        <Panel title="Manuelle Buchung">
          <ManualBookingForm
            portfolio={detail.portfolio}
            p={p}
            onSaved={() => {
              setNotice("Manuelle Buchung gespeichert.");
              refreshAll();
            }}
          />
        </Panel>
        <Panel title="CSV-Import (lokal geparst)">
          <CsvImport
            portfolio={detail.portfolio}
            p={p}
            onImported={(message) => {
              setNotice(message);
              refreshAll();
            }}
          />
        </Panel>
      </div>

      <Panel
        title={`Buchungen (${detail.bookings.length})`}
        action={
          <small>
            Sortiert nach Buchungstag; CSV-Buchungen nur per Import-Rücknahme
            löschbar.
          </small>
        }
      >
        {detail.bookings.length === 0 ? (
          <FinEmpty>
            Noch keine Buchungen. Lege eine manuelle Buchung an oder importiere
            eine CSV-Datei.
          </FinEmpty>
        ) : (
          <div className="fin-table-wrap">
            <table className="fin-table">
              <thead>
                <tr>
                  <th>Tag</th>
                  <th>Art</th>
                  <th>Instrument</th>
                  <th>Stückzahl</th>
                  <th>Betrag</th>
                  <th>Gebühr</th>
                  <th>Währung</th>
                  <th>Quelle</th>
                  <th>Import-ID</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {detail.bookings.map((booking) => (
                  <tr key={booking.id}>
                    <td>{fmtBookedDay(booking.bookedAt, p.locale)}</td>
                    <td>{kindLabels[booking.kind]}</td>
                    <td>{booking.instrument ?? "—"}</td>
                    <td>
                      {booking.quantity
                        ? fmtQty(booking.quantity, p.locale, p.privacy)
                        : "—"}
                    </td>
                    <td>
                      {fmtMoney(
                        booking.amount,
                        booking.currency,
                        p.locale,
                        p.privacy,
                      )}
                    </td>
                    <td>
                      {fmtMoney(
                        booking.fee,
                        booking.currency,
                        p.locale,
                        p.privacy,
                      )}
                    </td>
                    <td>{booking.currency}</td>
                    <td>
                      <FinBadge
                        tone={booking.source === "manual" ? "info" : "warn"}
                      >
                        {booking.source === "manual" ? "Manuell" : "CSV"}
                      </FinBadge>
                    </td>
                    <td>
                      <small className="fin-mono">
                        {booking.importId ?? "—"}
                      </small>
                    </td>
                    <td>
                      {booking.source === "manual" ? (
                        <Button
                          className="fin-small-btn"
                          disabled={busyId === booking.id}
                          onClick={() => void removeBooking(booking)}
                          aria-label="Manuelle Buchung löschen"
                        >
                          <Trash2 />
                        </Button>
                      ) : (
                        "—"
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>

      <Panel title="CSV-Importe und Rücknahme">
        {detail.imports.length === 0 ? (
          <FinEmpty>Noch keine CSV-Importe vorhanden.</FinEmpty>
        ) : (
          <div className="fin-table-wrap">
            <table className="fin-table">
              <thead>
                <tr>
                  <th>Datei</th>
                  <th>Import-ID</th>
                  <th>Zeilen</th>
                  <th>Importiert</th>
                  <th>Übersprungen</th>
                  <th>Zeit</th>
                  <th>Status</th>
                  <th>Aktion</th>
                </tr>
              </thead>
              <tbody>
                {detail.imports.map((group) => (
                  <tr key={group.id}>
                    <td>{group.fileName}</td>
                    <td>
                      <small className="fin-mono">{group.id}</small>
                    </td>
                    <td>{group.rowCount}</td>
                    <td>{group.importedCount}</td>
                    <td>{group.skippedCount}</td>
                    <td>
                      {fmtDateTime(group.createdAt * 1000, p.locale, p.zone)}
                    </td>
                    <td>
                      {group.revertedAt !== null ? (
                        <FinBadge tone="muted">
                          Zurückgenommen (
                          {fmtDateTime(
                            group.revertedAt * 1000,
                            p.locale,
                            p.zone,
                          )}
                          )
                        </FinBadge>
                      ) : (
                        <FinBadge tone="ok">Aktiv</FinBadge>
                      )}
                    </td>
                    <td>
                      {group.revertedAt === null && (
                        <Button
                          className="fin-small-btn"
                          disabled={busyId === group.id}
                          onClick={() => void revertImport(group)}
                        >
                          <Undo2 />
                          Rücknehmen
                        </Button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>
    </div>
  );
}

export function PortfolioPage({ p, go }: FeatureProps) {
  const listState = useLoad(
    (signal) =>
      fin<{ portfolios: PortfolioSummary[] }>("portfolios", undefined, signal),
    [],
  );
  const portfolios = listState.data?.portfolios ?? [];
  const [selected, setSelected] = useState("");
  const [pending, setPending] = useState("");
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const [currency, setCurrency] = useState<string>(
    currencies.includes(p.currency) ? p.currency : "EUR",
  );
  const [busy, setBusy] = useState(false);
  const [createError, setCreateError] = useState("");
  const [notice, setNotice] = useState("");

  useEffect(() => {
    if (!portfolios.length) {
      setSelected("");
      return;
    }
    if (pending && portfolios.some((item) => item.id === pending)) {
      setSelected(pending);
      setPending("");
      return;
    }
    if (!portfolios.some((item) => item.id === selected))
      setSelected(portfolios[0].id);
  }, [portfolios, selected, pending]);

  async function createPortfolio(event: FormEvent) {
    event.preventDefault();
    setCreateError("");
    const trimmed = name.trim();
    if (!trimmed) {
      setCreateError("Name des Depots ist erforderlich.");
      return;
    }
    setBusy(true);
    try {
      const response = await fin<{ portfolio: PortfolioSummary }>(
        "portfolios",
        {
          name: trimmed,
          currency,
        },
      );
      setName("");
      setCreating(false);
      setPending(response.portfolio.id);
      setSelected(response.portfolio.id);
      setNotice(`Depot „${response.portfolio.name}“ wurde angelegt.`);
      listState.reload();
    } catch (cause) {
      setCreateError(
        cause instanceof Error
          ? cause.message
          : "Depot konnte nicht angelegt werden.",
      );
    } finally {
      setBusy(false);
    }
  }

  const current = portfolios.find((item) => item.id === selected) ?? null;

  return (
    <div className="fin">
      <FinPageHead
        title="Portfolio"
        subtitle="Persönliche Depots ausschließlich manuell und per CSV. Getrennt vom Paper-Konto, ohne Broker-Synchronisierung. Originaldateien bleiben lokal."
      >
        <Button onClick={listState.reload} disabled={listState.loading}>
          <RefreshCw />
          Depots neu laden
        </Button>
        <Button onClick={() => setCreating((value) => !value)}>
          <Plus />
          {creating ? "Formular schließen" : "Depot anlegen"}
        </Button>
        <Button className="primary" onClick={() => go("D24")}>
          Risiko & Bewertung
        </Button>
      </FinPageHead>

      {listState.error && (
        <FinErrorBox message={listState.error} retry={listState.reload} />
      )}
      {listState.loading && !listState.data && (
        <FinLoading label="Depots werden geladen …" />
      )}

      {creating && (
        <form className="fin-form fin-creator" onSubmit={createPortfolio}>
          <h2>Neues manuelles Depot</h2>
          <div className="fin-grid">
            <Field label="Name">
              <input
                required
                maxLength={80}
                value={name}
                placeholder="z. B. Langfristdepot"
                onChange={(event) => setName(event.target.value)}
              />
            </Field>
            <Field label="Basiswährung des Depots">
              <select
                value={currency}
                onChange={(event) => setCurrency(event.target.value)}
              >
                {currencies.map((item) => (
                  <option key={item} value={item}>
                    {item}
                  </option>
                ))}
              </select>
            </Field>
          </div>
          <p className="fin-hint">
            Depots und Paper-Konten werden getrennt gespeichert. Buchungen
            können in Fremdwährung erfasst werden; Umrechnung und FX-Effekt
            zeigt die Risikoübersicht mit manuell gepflegten FX-Kursen.
          </p>
          {createError && <FinNotice tone="danger">{createError}</FinNotice>}
          <div className="fin-row">
            <Button type="submit" className="primary" disabled={busy}>
              {busy ? "Wird angelegt …" : "Depot anlegen"}
            </Button>
          </div>
        </form>
      )}

      {notice && <FinNotice tone="ok">{notice}</FinNotice>}

      {listState.data && portfolios.length === 0 && !creating && (
        <FinEmpty>
          <p>
            Noch kein manuelles Depot vorhanden. Lege ein Depot an, um Buchungen
            manuell zu erfassen oder eine CSV-Datei zu importieren. Das
            Paper-Konto bleibt davon getrennt.
          </p>
          <Button className="primary" onClick={() => setCreating(true)}>
            <Plus />
            Depot anlegen
          </Button>
        </FinEmpty>
      )}

      {portfolios.length > 0 && (
        <div className="fin-toolbar">
          <Field label="Depot">
            <select
              value={selected}
              onChange={(event) => setSelected(event.target.value)}
            >
              {portfolios.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name} · {item.currency} · {item.bookingCount}{" "}
                  Buchung(en)
                </option>
              ))}
            </select>
          </Field>
          <small>
            Zwei Depots werden getrennt geführt („getrennte Schlüsselräume“);
            Buchungen und Importe gelten je Depot.
          </small>
        </div>
      )}

      {current && (
        <PortfolioDetailView
          key={current.id}
          summary={current}
          p={p}
          onListChanged={listState.reload}
          onDeleted={() => {
            setNotice("Depot gelöscht.");
            setSelected("");
            listState.reload();
          }}
        />
      )}
    </div>
  );
}
