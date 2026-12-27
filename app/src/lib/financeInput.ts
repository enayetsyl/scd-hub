/**
 * What the finance forms do with typed input — pure, so it is tested from the server workspace
 * (the app has no test runner).
 */
const BN_DIGITS = "০১২৩৪৫৬৭৮৯";

/** Bangla digits as 0-9. */
export const latinDigits = (text: string): string => text.replace(/[০-৯]/g, (d) => String(BN_DIGITS.indexOf(d)));

/**
 * A typed amount: Bangla or Latin digits, with or without thousands commas (1,650 / 1,00,000),
 * up to two decimals. `null` = nothing typed; `NaN` = refuse it (the screen says why).
 * `signed` allows a leading minus (an overdrawn bank balance, a write-off adjustment).
 */
export function parseAmount(text: string, opts: { signed?: boolean } = {}): number | null {
  const t = latinDigits(text).trim();
  if (!t) return null;
  const sign = opts.signed && t.startsWith("-") ? -1 : 1;
  const body = sign < 0 ? t.slice(1) : t;
  if (!/^(\d+|\d{1,3}(,\d{2,3})*,\d{3})(\.\d{1,2})?$/.test(body)) return NaN;
  return sign * Number(body.replace(/,/g, ""));
}

/** Is the "YYYY-MM-DD" day after today (both Dhaka days)? */
export const isAfterToday = (day: string, today: string): boolean => day > today;

/** The fields that belong to ONE entry — everything a save must clear. Date, kind and ledger stay. */
export interface EntryFields {
  studentId: string;
  /** Who is paying, for a student with fee support. */
  payer: string | null;
  /** null = not touched yet: the form shows what the fee plan gives. */
  feeLines: FeeFormLine[] | null;
  incomeHead: string | null;
  expenseHead: string | null;
  toLedger: string | null;
  salaryBase: string;
  amount: string;
  note: string;
}
export const emptyEntry = (): EntryFields => ({
  studentId: "",
  payer: null,
  feeLines: null,
  incomeHead: null,
  expenseHead: null,
  toLedger: null,
  salaryBase: "",
  amount: "",
  note: "",
});

/** A second tap while a save is running does nothing (state updates are too late to stop it). */
export function makeSubmitLock(): (save: () => Promise<void>) => Promise<void> {
  let running = false;
  return async (save) => {
    if (running) return;
    running = true;
    try {
      await save();
    } finally {
      running = false;
    }
  };
}

/**
 * The typed fee lines as they will be sent. A wholly empty row is skipped; a row with only one of
 * head and amount is refused, so typed money is never dropped without a word.
 */
export function readFeeLines(rows: readonly { head: string | null; amount: string }[]): {
  lines: { head: string; amount: number }[];
  total: number;
  problem: "NO_HEAD" | "NO_AMOUNT" | "BAD_AMOUNT" | null;
} {
  const lines: { head: string; amount: number }[] = [];
  let problem: "NO_HEAD" | "NO_AMOUNT" | "BAD_AMOUNT" | null = null;
  for (const r of rows) {
    const amount = parseAmount(r.amount);
    if (Number.isNaN(amount)) problem ??= "BAD_AMOUNT";
    else if (amount === null) {
      if (r.head) problem ??= "NO_AMOUNT";
    } else if (!r.head) problem ??= "NO_HEAD";
    else lines.push({ head: r.head, amount });
  }
  return { lines, total: lines.reduce((s, l) => s + l.amount, 0), problem };
}

/**
 * One key per filled form, sent with a create. The same form sent again (a lost connection) keeps
 * its key, so the server saves it once; a changed form or a confirmed save gets a new one.
 */
export function makeKeyKeeper(): { keyFor: (form: unknown) => string; saved: () => void } {
  let form = "";
  let key = "";
  return {
    keyFor(next) {
      const text = JSON.stringify(next);
      if (!key || text !== form) {
        form = text;
        key = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
      }
      return key;
    },
    saved() {
      key = "";
    },
  };
}

// ---------------------------------------------------------------------------
// Student fee plan form
// ---------------------------------------------------------------------------

export interface FeePlanHeadValue {
  head: string;
  active: boolean;
  amount: number;
}

export interface FeePlanVersion {
  heads: FeePlanHeadValue[];
  /** YYYY-MM-DD */
  effectiveDate: string;
}

export interface FeePlanRow {
  head: string;
  on: boolean;
  amount: string;
}

export type FeePlanProblem = "NEED_ONE" | "NEED_AMOUNT" | "WHOLE" | "BAD_AMOUNT";

/** The version with the latest effective date; on the same date the first (last written) one. */
export function latestFeePlan<V extends FeePlanVersion>(versions: readonly V[]): V | null {
  return versions.reduce<V | null>((best, v) => (!best || v.effectiveDate > best.effectiveDate ? v : best), null);
}

/** One form row per head, filled from the version the form starts from. */
export function feePlanRows(heads: readonly string[], from: FeePlanVersion | null): FeePlanRow[] {
  return heads.map((head) => {
    const was = from?.heads.find((h) => h.head === head);
    return { head, on: was?.active ?? false, amount: was && was.amount > 0 ? String(was.amount) : "" };
  });
}

/** What to send: every head that is on, and the ones now off that the starting version listed. */
export function readFeePlan(
  rows: readonly FeePlanRow[],
  from: FeePlanVersion | null,
): { heads: FeePlanHeadValue[]; problem: FeePlanProblem | null } {
  const heads: FeePlanHeadValue[] = [];
  let problem: FeePlanProblem | null = rows.some((r) => r.on) ? null : "NEED_ONE";
  for (const r of rows) {
    if (!r.on) {
      const was = from?.heads.find((h) => h.head === r.head);
      if (was) heads.push({ head: r.head, active: false, amount: was.amount });
      continue;
    }
    const amount = parseAmount(r.amount);
    if (amount === null || amount === 0) problem ??= "NEED_AMOUNT";
    else if (Number.isNaN(amount)) problem ??= "BAD_AMOUNT";
    else if (!Number.isInteger(amount)) problem ??= "WHOLE";
    else heads.push({ head: r.head, active: true, amount });
  }
  return { heads, problem };
}

// ---------------------------------------------------------------------------
// Daily Entry — the fee lines of one receipt
// ---------------------------------------------------------------------------

export interface FeeHeadDue {
  head: string;
  amount: number;
  fundPart: number;
  guardianPart: number;
}

export interface FeeFormLine {
  head: string | null;
  amount: string;
  /** What the plan sets for this payer; null = a line added by hand. */
  set: number | null;
  /** The other payer's part of the same head; 0 without fee support. */
  other: number;
}

export const handFeeLine = (): FeeFormLine => ({ head: null, amount: "", set: null, other: 0 });

/** The plan's lines as filled in. A supported student has none until the payer is chosen. */
export function fillFeeLines(heads: readonly FeeHeadDue[], payer: string | null, supported: boolean): FeeFormLine[] {
  if (supported && !payer) return [];
  return heads.flatMap((h) => {
    const part = !supported ? h.amount : payer === "FUND" ? h.fundPart : h.guardianPart;
    const other = !supported ? 0 : payer === "FUND" ? h.guardianPart : h.fundPart;
    return part > 0 ? [{ head: h.head, amount: String(part), set: part, other }] : [];
  });
}

/** A filled amount that differs from the plan's. An empty box is "not paid", not a change. */
export function feeAmountChanged(line: FeeFormLine): boolean {
  if (line.set === null) return false;
  const amount = parseAmount(line.amount);
  return amount !== null && !Number.isNaN(amount) && amount !== line.set;
}

/** Would filling the lines again lose something the user did? */
export function feeLinesTouched(lines: readonly FeeFormLine[] | null): boolean {
  return (lines ?? []).some((l) => l.set === null || parseAmount(l.amount) !== l.set);
}

export type FeeFormProblem = "WHO_PAYS" | "NO_HEAD" | "NO_AMOUNT" | "BAD_AMOUNT" | "DUPLICATE" | "NOT_COVERED" | "NOTHING";

/** What to send. A plan line left empty or 0 is dropped; a hand line follows readFeeLines. */
export function readFeeForm(
  form: readonly FeeFormLine[],
  opts: { supported: boolean; payer: string | null; coverage: readonly { head: string }[] },
): { lines: { head: string; amount: number }[]; total: number; problem: FeeFormProblem | null } {
  const lines: { head: string; amount: number }[] = [];
  let problem: FeeFormProblem | null = opts.supported && !opts.payer ? "WHO_PAYS" : null;
  for (const row of form) {
    if (row.set === null) {
      const read = readFeeLines([row]);
      problem ??= read.problem;
      lines.push(...read.lines);
      continue;
    }
    const amount = parseAmount(row.amount);
    if (Number.isNaN(amount)) problem ??= "BAD_AMOUNT";
    else if (amount && row.head) lines.push({ head: row.head, amount });
  }
  if (new Set(lines.map((l) => l.head)).size !== lines.length) problem ??= "DUPLICATE";
  if (opts.supported && opts.payer === "FUND" && lines.some((l) => !opts.coverage.some((c) => c.head === l.head))) {
    problem ??= "NOT_COVERED";
  }
  if (lines.length === 0) problem ??= "NOTHING";
  return { lines, total: lines.reduce((sum, l) => sum + l.amount, 0), problem };
}

export interface PastFeePosting {
  id: string;
  date: string;
  payer?: string | null;
  reversesPostingId: string | null;
  feeLines: readonly { head: string; amount: number }[] | null;
}

/**
 * Money already saved for one of these heads in the month of `date`. Undone entries do not count,
 * and the guardian's and the fund's parts of a head are two different payments.
 */
export function feePaidBefore(
  history: readonly PastFeePosting[],
  entry: { date: string; heads: readonly string[]; payer: string | null },
): { head: string; amount: number; date: string }[] {
  const undone = new Set(history.map((p) => p.reversesPostingId));
  const month = entry.date.slice(0, 7);
  return history
    .filter((p) => !p.reversesPostingId && !undone.has(p.id) && p.date.slice(0, 7) === month)
    .filter((p) => !p.payer || !entry.payer || p.payer === entry.payer)
    .flatMap((p) =>
      (p.feeLines ?? []).filter((l) => entry.heads.includes(l.head)).map((l) => ({ head: l.head, amount: l.amount, date: p.date.slice(0, 10) })),
    );
}
