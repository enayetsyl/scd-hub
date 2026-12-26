/**
 * What the finance forms do with typed input — pure, so it is tested from the server workspace
 * (the app has no test runner).
 */
const BN_DIGITS = "০১২৩৪৫৬৭৮৯";

/**
 * A typed amount: Bangla or Latin digits, with or without thousands commas (1,650 / 1,00,000),
 * up to two decimals. `null` = nothing typed; `NaN` = refuse it (the screen says why).
 * `signed` allows a leading minus (an overdrawn bank balance, a write-off adjustment).
 */
export function parseAmount(text: string, opts: { signed?: boolean } = {}): number | null {
  const t = text.replace(/[০-৯]/g, (d) => String(BN_DIGITS.indexOf(d))).trim();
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
  feeLines: { head: string | null; amount: string }[];
  incomeHead: string | null;
  expenseHead: string | null;
  toLedger: string | null;
  salaryBase: string;
  amount: string;
  note: string;
}
export const emptyEntry = (): EntryFields => ({
  studentId: "",
  feeLines: [{ head: null, amount: "" }],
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
