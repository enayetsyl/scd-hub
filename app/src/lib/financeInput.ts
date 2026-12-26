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

/**
 * The typed fee lines as they will be sent. A wholly empty row is skipped; a row with only one of
 * head and amount is refused, so typed money is never dropped without a word.
 */
export function readFeeLines(rows: EntryFields["feeLines"]): {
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
