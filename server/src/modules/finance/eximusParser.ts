/**
 * eximusParser — PURE parser for an Eximus per-ledger CSV export (finance adoption S1).
 * No DB, no clock, no I/O: text in, structure out, so it is unit-tested directly.
 *
 * Columns (by header name when a header row exists, else by position):
 *   date (dd-mm-yyyy) · particulars (head + free text) · voucher · branch ·
 *   deposit · withdrawal · running balance.
 * The FIRST data row is the opening balance. Amounts may carry thousands commas.
 * The running balance is checked row by row over the WHOLE file (all branches — a mixed-branch
 * ledger such as Online keeps ONE running balance); the branch filter applies afterwards.
 */
import { EXIMUS_DEFAULT_BRANCH } from "@scd/shared";

export interface EximusRow {
  /** 1-based line number in the file (for the report). */
  rowNo: number;
  date: Date;
  /** YYYY-MM-DD (Dhaka day). */
  dateKey: string;
  particulars: string;
  voucherNo: string;
  /** 1-based occurrence of this voucher within (branch, dateKey, voucherNo) — the dedupe key's lineNo. */
  lineNo: number;
  branch: string;
  deposit: number;
  withdrawal: number;
  balance: number;
}

export interface ChainBreak {
  rowNo: number;
  expected: number;
  actual: number;
}

export interface ParseError {
  rowNo: number;
  message: string;
}

export interface ParsedEximus {
  opening: { rowNo: number; date: Date; dateKey: string; balance: number } | null;
  /** Every data row after the opening, all branches, in file order. */
  rows: EximusRow[];
  /** `rows` filtered to the wanted branch. */
  selected: EximusRow[];
  branchesInFile: string[];
  branchFilter: string;
  chainBreaks: ChainBreak[];
  /** Running balance on the last row of the file (all branches) — null for an empty file. */
  closingBalance: number | null;
  /** The "Total / Closing Balance" row Eximus appends (dropped from `rows`), when present. */
  declaredTotals: { deposit: number; withdrawal: number; closing: number } | null;
  /** Rows of the chosen branch outside the from/to window (not selected). */
  outOfRange: number;
  errors: ParseError[];
  /** A problem that stops the import (no "Opening Balance" row, chosen branch not in the file); nothing is planned. */
  fatal: string | null;
}

const round2 = (n: number): number => Math.round(n * 100) / 100;

/** RFC-4180-ish splitter: quoted fields, doubled quotes, commas/newlines inside quotes. */
export function splitCsv(text: string): string[][] {
  const out: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQ = false;
  const src = text.replace(/^﻿/, "");
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (inQ) {
      if (c === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i++;
        } else inQ = false;
      } else field += c;
    } else if (c === '"') inQ = true;
    else if (c === ",") {
      row.push(field);
      field = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && src[i + 1] === "\n") i++;
      row.push(field);
      field = "";
      out.push(row);
      row = [];
    } else field += c;
  }
  if (field !== "" || row.length) {
    row.push(field);
    out.push(row);
  }
  return out.filter((r) => r.some((f) => f.trim() !== ""));
}

/** "1,234.50" → 1234.5; "" → 0; "(50)" / "-50" → −50; null when not a number. */
export function parseAmount(raw: string): number | null {
  let s = String(raw ?? "").trim();
  if (s === "") return 0;
  let neg = false;
  if (/^\(.*\)$/.test(s)) {
    neg = true;
    s = s.slice(1, -1);
  }
  s = s.replace(/,/g, "").replace(/\s+/g, "");
  if (!/^-?\d+(\.\d+)?$/.test(s)) return null;
  const n = Number(s);
  return round2(neg ? -n : n);
}

/** "dd-mm-yyyy" (or / .) → Dhaka-midnight Date + day key; null when not a real date. */
export function parseEximusDate(raw: string): { date: Date; dateKey: string } | null {
  const m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/.exec(String(raw ?? "").trim());
  if (!m) return null;
  const dd = Number(m[1]);
  const mm = Number(m[2]);
  const yyyy = Number(m[3]);
  const dateKey = `${yyyy}-${String(mm).padStart(2, "0")}-${String(dd).padStart(2, "0")}`;
  const date = new Date(`${dateKey}T00:00:00+06:00`);
  if (Number.isNaN(date.getTime())) return null;
  // reject 31-02 style rollovers
  const back = new Date(date.getTime() + 6 * 3600 * 1000).toISOString().slice(0, 10);
  if (back !== dateKey) return null;
  return { date, dateKey };
}

const HEADER_ALIASES: Record<string, string[]> = {
  date: ["date"],
  particulars: ["particulars", "particular", "narration"],
  voucher: ["voucher", "voucher no", "voucher no.", "vch no", "vchno"],
  branch: ["branch"],
  deposit: ["deposit", "debit", "receipt", "receipts"],
  withdrawal: ["withdrawal", "withdraw", "credit", "payment", "payments"],
  balance: ["running balance", "balance", "running bal"],
};
const DEFAULT_ORDER = ["date", "particulars", "voucher", "branch", "deposit", "withdrawal", "balance"] as const;

function columnMap(first: string[]): { map: Record<string, number>; hasHeader: boolean } {
  const names = first.map((c) => c.trim().toLowerCase());
  const looksHeader = names.some((n) => n === "date") && names.some((n) => n === "particulars" || n === "particular" || n === "narration");
  if (!looksHeader) {
    return { map: Object.fromEntries(DEFAULT_ORDER.map((k, i) => [k, i])), hasHeader: false };
  }
  const map: Record<string, number> = {};
  for (const key of DEFAULT_ORDER) {
    const idx = names.findIndex((n) => HEADER_ALIASES[key].includes(n));
    map[key] = idx >= 0 ? idx : DEFAULT_ORDER.indexOf(key);
  }
  return { map, hasHeader: true };
}

export interface ParseOptions {
  /** Keep only this branch (case-insensitive, trimmed). Default "Sylhet Branch". */
  branch?: string;
  /** Inclusive YYYY-MM-DD window on the row date (the owner's history cut, e.g. to 2026-11-30). */
  from?: string | null;
  to?: string | null;
}

export function parseEximusCsv(text: string, opts: ParseOptions = {}): ParsedEximus {
  const branchFilter = (opts.branch ?? EXIMUS_DEFAULT_BRANCH).trim();
  const grid = splitCsv(text);
  const res: ParsedEximus = {
    opening: null,
    rows: [],
    selected: [],
    branchesInFile: [],
    branchFilter,
    chainBreaks: [],
    closingBalance: null,
    declaredTotals: null,
    outOfRange: 0,
    errors: [],
    fatal: null,
  };
  if (grid.length === 0) return res;

  const { map, hasHeader } = columnMap(grid[0]);
  const cell = (r: string[], k: string): string => (r[map[k]] ?? "").trim();
  const voucherCount = new Map<string, number>();
  const branches = new Set<string>();
  let prevBalance: number | null = null;
  let firstData = true;

  for (let i = hasHeader ? 1 : 0; i < grid.length; i++) {
    const r = grid[i];
    const rowNo = i + 1;
    const d = parseEximusDate(cell(r, "date"));
    // The footer "Total / Closing Balance" row is not a movement.
    if (!firstData && /^total\b/i.test(cell(r, "particulars")) && cell(r, "voucher") === "") {
      const dep = parseAmount(cell(r, "deposit"));
      const wd = parseAmount(cell(r, "withdrawal"));
      const cl = parseAmount(cell(r, "balance"));
      if (dep !== null && wd !== null && cl !== null) res.declaredTotals = { deposit: dep, withdrawal: wd, closing: cl };
      continue;
    }
    // The opening row is identified by its particulars ("Opening Balance") and carries the literal
    // words "Deposit"/"Withdrawal" (or nothing) in the money cells — never "the first row that parses".
    if (firstData) {
      const isOpeningRow =
        /^opening balance\b/i.test(cell(r, "particulars").replace(/\s+/g, " ")) &&
        [cell(r, "deposit"), cell(r, "withdrawal")].every((c, idx) => c === "" || c.toLowerCase() === (idx === 0 ? "deposit" : "withdrawal") || parseAmount(c) === 0);
      if (!isOpeningRow) {
        res.fatal = `no "Opening Balance" row at the top of the file (first row ${rowNo}: "${cell(r, "particulars").slice(0, 40)}") — nothing planned`;
        res.errors.push({ rowNo, message: res.fatal });
        return res;
      }
    }
    const isOpening = firstData;
    const deposit = isOpening ? (parseAmount(cell(r, "deposit")) ?? 0) : parseAmount(cell(r, "deposit"));
    const withdrawal = isOpening ? (parseAmount(cell(r, "withdrawal")) ?? 0) : parseAmount(cell(r, "withdrawal"));
    const balance = parseAmount(cell(r, "balance"));
    if (!d) {
      res.errors.push({ rowNo, message: `date not dd-mm-yyyy: "${cell(r, "date")}"` });
      continue;
    }
    if (deposit === null || withdrawal === null || balance === null) {
      res.errors.push({ rowNo, message: "deposit / withdrawal / balance is not a number" });
      continue;
    }
    if (firstData) {
      firstData = false;
      res.opening = { rowNo, date: d.date, dateKey: d.dateKey, balance };
      prevBalance = balance;
      continue;
    }
    const branch = cell(r, "branch");
    const voucherNo = cell(r, "voucher");
    branches.add(branch);
    // lineNo counts within (branch, day, voucher): the same Sylhet line gets the same key in any export.
    const vKey = `${branch.toLowerCase()}|${d.dateKey}|${voucherNo}`;
    const lineNo = voucherNo ? (voucherCount.get(vKey) ?? 0) + 1 : 0;
    if (voucherNo) voucherCount.set(vKey, lineNo);

    const expected = round2((prevBalance ?? 0) + deposit - withdrawal);
    if (Math.abs(expected - balance) > 0.005) res.chainBreaks.push({ rowNo, expected, actual: balance });
    prevBalance = balance;

    res.rows.push({
      rowNo,
      date: d.date,
      dateKey: d.dateKey,
      particulars: cell(r, "particulars"),
      voucherNo,
      lineNo,
      branch,
      deposit,
      withdrawal,
      balance,
    });
  }

  res.branchesInFile = [...branches].sort();
  if (!res.opening) {
    res.fatal = res.fatal ?? "no \"Opening Balance\" row in the file — nothing planned";
    return res;
  }
  if (!res.branchesInFile.some((b) => b.toLowerCase() === branchFilter.toLowerCase())) {
    res.fatal = `branch "${branchFilter}" is not in the file (branches found: ${res.branchesInFile.join(", ") || "none"})`;
    res.errors.push({ rowNo: 0, message: res.fatal });
    return res;
  }
  const want = branchFilter.toLowerCase();
  const from = opts.from ?? null;
  const to = opts.to ?? null;
  const inRange = (r: EximusRow): boolean => (!from || r.dateKey >= from) && (!to || r.dateKey <= to);
  const ofBranch = res.rows.filter((r) => r.branch.toLowerCase() === want);
  res.selected = ofBranch.filter(inRange);
  res.outOfRange = ofBranch.length - res.selected.length;
  // closing = the balance after the last row inside the window (all branches share one running balance)
  const windowed = res.rows.filter(inRange);
  res.closingBalance = windowed.length ? windowed[windowed.length - 1].balance : (res.opening?.balance ?? null);
  return res;
}
