/**
 * bankStatementParse — PURE parser for the bank's statement export (finance adoption S2).
 *
 * The bank's Excel export has these columns (a few title rows may sit above the header):
 *   Trans Date | Post Date | Particulars | Instrument No | Debit Amount | Credit Amount | Balance
 * The header row is FOUND by its names (anywhere in the first rows), so a title block or a
 * different column order does not matter. Supported inputs: .csv and .xlsx. The bank's
 * old-style binary .xls is NOT readable without an extra package (open question) — it is
 * detected and rejected with a message asking for .xlsx/.csv.
 *
 * `parseStatementGrid` is pure (string/number/Date grid in → lines out); the thin
 * `parseStatementFile` reads csv / xlsx into that grid.
 */
import ExcelJS from "exceljs";

export interface ParsedStatementLine {
  txnDate: Date;
  postDate: Date | null;
  particulars: string;
  instrumentNo: string;
  debit: number;
  credit: number;
  balance: number;
  /** Chronological order inside the file (0 = oldest). */
  rowNo: number;
  /** How many identical lines (same key) came before this one in the file — 0 for the first. */
  occurrence: number;
}

export interface ParsedStatement {
  lines: ParsedStatementLine[];
  /** The "B/F" (brought forward) row's balance — the statement's opening balance, not a line. */
  openingBalance: number | null;
  /** Rows that had a date but could not be read — reported, never silently dropped. */
  skipped: Array<{ row: number; reason: string }>;
}

export class StatementParseError extends Error {}

type Cell = string | number | Date | null | undefined;

const HEADER_ALIASES: Record<string, string[]> = {
  txnDate: ["transdate", "transactiondate", "txndate", "date", "valuedate"],
  postDate: ["postdate", "postingdate"],
  particulars: ["particulars", "description", "narration", "details"],
  instrumentNo: ["instrumentno", "instrumentnumber", "instrument", "chequeno", "chequenumber", "refno"],
  debit: ["debitamount", "debit", "withdrawal", "withdraw", "dr"],
  credit: ["creditamount", "credit", "deposit", "cr"],
  balance: ["balance", "runningbalance", "closingbalance"],
};

const norm = (v: Cell): string => String(v ?? "").toLowerCase().replace(/[^a-z]/g, "");

/** Find the header row + the column index of every field. */
export function findHeader(grid: Cell[][]): { row: number; cols: Record<string, number> } | null {
  const limit = Math.min(grid.length, 40);
  for (let r = 0; r < limit; r++) {
    const cols: Record<string, number> = {};
    (grid[r] ?? []).forEach((cell, c) => {
      const n = norm(cell);
      if (!n) return;
      for (const [field, aliases] of Object.entries(HEADER_ALIASES)) {
        if (cols[field] == null && aliases.includes(n)) cols[field] = c;
      }
    });
    if (cols.txnDate != null && cols.particulars != null && cols.balance != null && (cols.debit != null || cols.credit != null)) {
      return { row: r, cols };
    }
  }
  return null;
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

function utcDate(y: number, m: number, d: number): Date | null {
  if (y < 1990 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCMonth() === m - 1 ? dt : null;
}

/** dd/mm/yyyy, dd-mm-yyyy, dd.mm.yyyy, dd-Mon-yyyy, yyyy-mm-dd, a Date cell → UTC midnight. */
export function parseStatementDate(v: Cell): Date | null {
  if (v instanceof Date) {
    if (Number.isNaN(v.getTime())) return null;
    return new Date(Date.UTC(v.getUTCFullYear(), v.getUTCMonth(), v.getUTCDate()));
  }
  const s = String(v ?? "").trim();
  if (!s) return null;
  let m = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/.exec(s);
  if (m) return utcDate(+m[1], +m[2], +m[3]);
  m = /^(\d{1,2})[-/. ](\d{1,2})[-/. ](\d{2,4})/.exec(s);
  if (m) return utcDate(+m[3] < 100 ? 2000 + +m[3] : +m[3], +m[2], +m[1]);
  m = /^(\d{1,2})[-/. ]([A-Za-z]{3})[A-Za-z]*[-/. ,]*(\d{2,4})/.exec(s);
  if (m) {
    const mi = MONTHS.indexOf(m[2].toLowerCase());
    if (mi >= 0) return utcDate(+m[3] < 100 ? 2000 + +m[3] : +m[3], mi + 1, +m[1]);
  }
  return null;
}

/** "1,234.50" → 1234.5; "" → 0; a trailing Dr/Cr marks the sign (Dr = negative). NaN → null. */
export function parseStatementAmount(v: Cell): number | null {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  let s = String(v ?? "").trim();
  if (!s || /^[-–—]+$/.test(s)) return 0; // blank or a lone dash = nothing printed
  let sign = 1;
  const tail = /\s*(dr|cr)\.?$/i.exec(s);
  if (tail) {
    if (tail[1].toLowerCase() === "dr") sign = -1;
    s = s.slice(0, tail.index);
  }
  if (/^\(.*\)$/.test(s)) {
    sign = -sign;
    s = s.slice(1, -1);
  }
  s = s.replace(/[,\s৳]|BDT|Tk\.?/gi, "");
  if (!/^-?\d+(\.\d+)?$/.test(s)) return null;
  return sign * Number(s);
}

const round2 = (n: number) => Math.round(n * 100) / 100;
const text = (v: Cell): string => (v instanceof Date ? "" : String(v ?? "").replace(/\s+/g, " ").trim());

/**
 * Instrument no as ONE stable string, so an .xlsx and a .csv of the same file agree:
 * trimmed; a numeric cell → plain digits (no float artefacts, no exponent); a purely numeric
 * instrument number loses its leading zeros ("0555" == 555 == "555", csv "123.0" → "123");
 * "-", "–", "—" and blank all mean "no instrument number" → "".
 */
export function normaliseInstrumentNo(v: Cell): string {
  if (typeof v === "number") {
    if (!Number.isFinite(v)) return "";
    if (Number.isInteger(v)) return v.toFixed(0);
    return String(Number(v.toPrecision(15)));
  }
  const s = text(v);
  if (/^[-–—]+$/.test(s)) return "";
  const m = /^(\d+)(?:\.0+)?$/.exec(s);
  if (!m) return s;
  return m[1].replace(/^0+(?=\d)/, "") === "0" ? "0" : m[1].replace(/^0+/, "");
}

const cents = (n: number) => Math.round(n * 100);

/** The dedup key of a line WITHOUT its occurrence index. */
export function statementLineBaseKey(l: Pick<ParsedStatementLine, "txnDate" | "instrumentNo" | "debit" | "credit" | "balance">): string {
  return `${l.txnDate.toISOString().slice(0, 10)}|${l.instrumentNo}|${cents(l.debit)}|${cents(l.credit)}|${cents(l.balance)}`;
}

/** The full dedup key: base key + the occurrence index of that key inside its statement. */
export const statementLineKey = (l: Pick<ParsedStatementLine, "txnDate" | "instrumentNo" | "debit" | "credit" | "balance" | "occurrence">): string =>
  `${statementLineBaseKey(l)}|${l.occurrence}`;

/**
 * Is the file newest-first? Decided from the running-balance chain, not from the dates:
 * oldest-first rows satisfy balance[i] = balance[i-1] + credit[i] − debit[i]; newest-first
 * rows satisfy balance[i] = balance[i+1] + credit[i] − debit[i]. The B/F opening balance
 * also votes (it sits before the oldest row). Falls back to the dates when the chain says
 * nothing; a single-day file with no chain stays as read.
 */
function isNewestFirst(lines: ParsedStatementLine[], opening: number | null): boolean {
  const net = (l: ParsedStatementLine) => cents(l.credit) - cents(l.debit);
  let fwd = 0;
  let back = 0;
  for (let i = 1; i < lines.length; i++) {
    if (cents(lines[i - 1].balance) + net(lines[i]) === cents(lines[i].balance)) fwd++;
    if (cents(lines[i].balance) + net(lines[i - 1]) === cents(lines[i - 1].balance)) back++;
  }
  if (opening != null && lines.length > 0) {
    const first = lines[0];
    const last = lines[lines.length - 1];
    if (cents(opening) + net(first) === cents(first.balance)) fwd++;
    if (cents(opening) + net(last) === cents(last.balance)) back++;
  }
  if (back !== fwd) return back > fwd;
  return lines.length > 1 && lines[0].txnDate.getTime() > lines[lines.length - 1].txnDate.getTime();
}

export function parseStatementGrid(grid: Cell[][]): ParsedStatement {
  const header = findHeader(grid);
  if (!header) {
    throw new StatementParseError(
      "ব্যাংক স্টেটমেন্টের কলাম পাওয়া যায়নি (Trans Date, Particulars, Debit, Credit, Balance) — Bank statement columns not found",
    );
  }
  const { cols } = header;
  const lines: ParsedStatementLine[] = [];
  const skipped: Array<{ row: number; reason: string }> = [];
  let openingBalance: number | null = null;
  const marker = (row: Cell[]) => {
    const tags = row.map((c) => (c instanceof Date ? "" : String(c ?? "").trim().toUpperCase()));
    if (tags.includes("B/F") || tags.includes("B/F.")) return "BF";
    if (tags.includes("TOTAL") || tags.includes("TOTAL:")) return "TOTAL";
    return null;
  };

  for (let r = header.row + 1; r < grid.length; r++) {
    const row = grid[r] ?? [];
    const mk = marker(row);
    if (mk === "BF") {
      const ob = parseStatementAmount(row[cols.balance]);
      if (ob != null && openingBalance == null) openingBalance = round2(ob);
      continue;
    }
    if (mk === "TOTAL") continue;
    const txnDate = parseStatementDate(row[cols.txnDate]);
    if (!txnDate) continue; // title / total / blank rows carry no transaction date
    const debit = cols.debit != null ? parseStatementAmount(row[cols.debit]) : 0;
    const credit = cols.credit != null ? parseStatementAmount(row[cols.credit]) : 0;
    const balance = parseStatementAmount(row[cols.balance]);
    if (debit == null || credit == null || balance == null) {
      skipped.push({ row: r + 1, reason: "amount not readable" });
      continue;
    }
    if (debit === 0 && credit === 0) {
      skipped.push({ row: r + 1, reason: "no debit or credit" });
      continue;
    }
    lines.push({
      txnDate,
      postDate: cols.postDate != null ? parseStatementDate(row[cols.postDate]) : null,
      particulars: text(row[cols.particulars]),
      instrumentNo: cols.instrumentNo != null ? normaliseInstrumentNo(row[cols.instrumentNo]) : "",
      debit: round2(Math.abs(debit)),
      credit: round2(Math.abs(credit)),
      balance: round2(balance),
      rowNo: lines.length,
      occurrence: 0,
    });
  }

  // Exports are often newest-first: normalise to chronological so "the last line of a day"
  // (→ the day's closing balance) is the highest rowNo.
  if (isNewestFirst(lines, openingBalance)) lines.reverse();
  const seen = new Map<string, number>();
  lines.forEach((l, i) => {
    l.rowNo = i;
    const k = statementLineBaseKey(l);
    l.occurrence = seen.get(k) ?? 0;
    seen.set(k, l.occurrence + 1);
  });
  return { lines, openingBalance, skipped };
}

/** Minimal RFC-4180 CSV reader (quotes, doubled quotes, CRLF). */
export function parseCsvText(src: string): string[][] {
  const out: string[][] = [];
  let row: string[] = [];
  let cur = "";
  let q = false;
  const s = src.replace(/^﻿/, "");
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (q) {
      if (ch === '"') {
        if (s[i + 1] === '"') { cur += '"'; i++; } else q = false;
      } else cur += ch;
    } else if (ch === '"') q = true;
    else if (ch === ",") { row.push(cur); cur = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && s[i + 1] === "\n") i++;
      row.push(cur); cur = "";
      out.push(row); row = [];
    } else cur += ch;
  }
  if (cur !== "" || row.length) { row.push(cur); out.push(row); }
  return out;
}

export type StatementFormat = "xlsx" | "xls" | "csv";

export function sniffStatementFormat(buf: Buffer): StatementFormat {
  if (buf.length >= 4 && buf[0] === 0x50 && buf[1] === 0x4b) return "xlsx"; // PK zip
  if (buf.length >= 4 && buf[0] === 0xd0 && buf[1] === 0xcf && buf[2] === 0x11 && buf[3] === 0xe0) return "xls";
  return "csv";
}

function cellValue(v: ExcelJS.CellValue): Cell {
  if (v == null) return null;
  if (v instanceof Date || typeof v === "string" || typeof v === "number") return v;
  if (typeof v === "object") {
    const o = v as unknown as Record<string, unknown>;
    if ("result" in o) return cellValue(o.result as ExcelJS.CellValue);
    if ("richText" in o && Array.isArray(o.richText)) return (o.richText as Array<{ text: string }>).map((t) => t.text).join("");
    if ("text" in o) return String(o.text);
  }
  return String(v);
}

export async function parseStatementFile(buf: Buffer): Promise<ParsedStatement> {
  const fmt = sniffStatementFormat(buf);
  if (fmt === "xls") {
    throw new StatementParseError(
      "এটি পুরনো .xls ফাইল — Excel-এ খুলে “Save As” দিয়ে .xlsx করে আবার আপলোড করুন (This is an old .xls file: open it in Excel, choose Save As .xlsx, then upload that)",
    );
  }
  if (fmt === "csv") return parseStatementGrid(parseCsvText(buf.toString("utf8")));
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buf as unknown as ArrayBuffer);
  const ws = wb.worksheets[0];
  if (!ws) throw new StatementParseError("ফাইলে কোনো শিট নেই — the workbook has no sheet");
  const grid: Cell[][] = [];
  ws.eachRow({ includeEmpty: true }, (row, rowNumber) => {
    const cells: Cell[] = [];
    for (let c = 1; c <= row.cellCount; c++) cells.push(cellValue(row.getCell(c).value));
    grid[rowNumber - 1] = cells;
  });
  return parseStatementGrid(grid);
}
