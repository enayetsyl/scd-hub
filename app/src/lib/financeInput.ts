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
  /** The plan could not be read and the user chose to type the lines. */
  byHand: boolean;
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
  byHand: false,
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

export type FeeFormProblem = "WHO_PAYS" | "NO_HEAD" | "BAD_AMOUNT" | "DUPLICATE" | "NOT_COVERED" | "NOTHING";

/** What to send. A line left empty or 0 is dropped; an amount without a head is refused. */
export function readFeeForm(
  form: readonly FeeFormLine[],
  opts: { supported: boolean; payer: string | null; coverage: readonly { head: string }[] },
): { lines: { head: string; amount: number }[]; total: number; problem: FeeFormProblem | null } {
  const lines: { head: string; amount: number }[] = [];
  let problem: FeeFormProblem | null = opts.supported && !opts.payer ? "WHO_PAYS" : null;
  for (const row of form) {
    const amount = parseAmount(row.amount);
    if (Number.isNaN(amount)) problem ??= "BAD_AMOUNT";
    else if (!amount) continue;
    else if (!row.head) problem ??= "NO_HEAD";
    else lines.push({ head: row.head, amount });
  }
  if (new Set(lines.map((l) => l.head)).size !== lines.length) problem ??= "DUPLICATE";
  if (opts.supported && opts.payer === "FUND" && lines.some((l) => !opts.coverage.some((c) => c.head === l.head))) {
    problem ??= "NOT_COVERED";
  }
  if (lines.length === 0) problem ??= "NOTHING";
  return { lines, total: lines.reduce((sum, l) => sum + l.amount, 0), problem };
}

export interface PaidFee {
  head: string;
  amount: number;
  date: string;
  payer: string | null;
}

/**
 * Of this month's saved money, what is for a head on the form. The guardian's and the fund's parts of
 * a head are two different payments.
 */
export function feePaidFor(paid: readonly PaidFee[], entry: { heads: readonly string[]; payer: string | null }): PaidFee[] {
  return paid.filter((p) => entry.heads.includes(p.head) && (!p.payer || !entry.payer || p.payer === entry.payer));
}

/** The heads the fund pays in full: shown to the guardian's receipt, never counted or saved. */
export function fundPaidHeads(heads: readonly FeeHeadDue[], payer: string | null): { head: string; amount: number }[] {
  if (payer !== "GUARDIAN") return [];
  return heads.filter((h) => h.guardianPart === 0 && h.fundPart > 0).map((h) => ({ head: h.head, amount: h.fundPart }));
}

/** Does a query answer belong to what is on the form now? */
export function isAnswerFor(
  asked: { studentId: string; date: string },
  answered: { studentId?: string; date?: string | null } | undefined,
): boolean {
  return answered?.studentId === asked.studentId && answered?.date === asked.date;
}

export type FeeChange = { studentId: string } | { payer: string } | { date: string };

/**
 * Changing the student, date or payer fills the lines again. `ask` is called only when that would lose
 * typing; null = the old choice stays. A new student also forgets the payer.
 */
export async function changeFee(
  lines: readonly FeeFormLine[] | null,
  change: FeeChange,
  ask: () => Promise<boolean>,
): Promise<Partial<EntryFields> | null> {
  if (feeLinesTouched(lines) && !(await ask())) return null;
  if ("studentId" in change) return { studentId: change.studentId, payer: null, byHand: false, feeLines: null };
  if ("payer" in change) return { payer: change.payer, feeLines: null };
  return { byHand: false, feeLines: null };
}

/** Saving waits for the plan; after a failed read it needs a retry or the choice to type by hand. */
export const feeSaveBlocked = (s: { loading: boolean; failed: boolean; byHand: boolean }): boolean =>
  s.loading || (s.failed && !s.byHand);

// ---------------------------------------------------------------------------
// Set student fees: the date a version counts from
// ---------------------------------------------------------------------------

/** Today, or the day the version the form starts from begins, whichever is later. */
export const defaultPlanDate = (today: string, start: { effectiveDate: string } | null): string =>
  start && start.effectiveDate > today ? start.effectiveDate : today;

/** The first day after `date` on which an already saved version takes over, or null. */
export function laterPlanDate(versions: readonly { effectiveDate: string }[], date: string): string | null {
  return versions.reduce<string | null>(
    (first, v) => (v.effectiveDate > date && (!first || v.effectiveDate < first) ? v.effectiveDate : first),
    null,
  );
}
