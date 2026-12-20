/**
 * Exam script checking MK-4 — the 2nd / 3rd check, as PURE functions (no DB) so the rules can be
 * tested without a database. `ExamCheckService` does the reads and writes around them.
 *
 * A check is one teacher's look at one student's script AFTER the first check: per question a tick
 * (the entry is correct) or a cross with the number the checker says is right. A cross NEVER changes
 * the mark by itself — it makes a DIFFERENCE that Office / the Principal decide (owner ruling 1).
 *
 * Papers with no question list (Arabic, Quran, no final paper) are checked as ONE total: the single
 * item key `__total`, whose maximum is the paper scale. An ABSENT first-check student is checked with
 * `absentOk`: true = "yes, absent", false = "no, this student sat the exam" (and then every
 * question carries the checker's marks so Office can accept them).
 */
import type { PaperQuestion } from "./examPaperQuestions";
import { toBnDigits, isHalfStep, HALF_RULE_BN } from "./examPaperQuestions";

export const TOTAL_KEY = "__total";
export const ABSENT_KEY = "__absent";

export interface CheckItemInput {
  key: string;
  ok: boolean;
  mark?: number | null;
}
export interface CheckInput {
  absentOk?: boolean | null;
  items: CheckItemInput[];
}
export interface StoredCheckItem {
  key: string;
  ok: boolean;
  mark?: number;
}
export interface StoredCheck {
  round: number;
  byUserId: unknown;
  at: Date;
  absentOk?: boolean;
  items: StoredCheckItem[];
}
export interface StoredDecision {
  key: string;
  /** Absent for an `__absent` decision that keeps the student absent. */
  mark?: number;
  /** The figure that stood before this decision (kept so the Office list can still show it). */
  prevMark?: number;
  byUserId: unknown;
  at: Date;
  note?: string;
}

/** What a check ticks / crosses: the question list, or one total box. */
export function checkTargets(questions: readonly PaperQuestion[], paperFullMarks: number): PaperQuestion[] {
  if (questions.length) return [...questions];
  return [{ key: TOTAL_KEY, label: "মোট", maxMarks: paperFullMarks }];
}

type MarkForChecks = {
  status?: string;
  rawMark?: number | null;
  parts?: Array<{ key: string; mark: number }> | null;
};

/** The figures that currently stand for one student, by check key. */
export function currentFigures(mark: MarkForChecks | null | undefined): Map<string, number> {
  const out = new Map<string, number>();
  if (!mark || mark.status !== "PRESENT") return out;
  if (mark.parts?.length) {
    for (const p of mark.parts) out.set(p.key, p.mark);
  } else if (mark.rawMark !== undefined && mark.rawMark !== null) {
    out.set(TOTAL_KEY, mark.rawMark);
  }
  return out;
}

function validMark(v: unknown, max: number, label: string): number {
  if (typeof v !== "number" || !isHalfStep(v)) throw new Error(`প্রশ্ন ${label}: ${HALF_RULE_BN}`);
  if (v < 0) throw new Error(`প্রশ্ন ${label}: নম্বর ঋণাত্মক হতে পারে না`);
  if (v > max) throw new Error(`প্রশ্ন ${label}: নম্বর ${toBnDigits(max)}-এর বেশি হতে পারে না`);
  return v;
}

/**
 * Validate one student's check against the first-check mark and the targets. Returns the clean
 * check body (without round / user / time). Throws `Error(messageBn)`; the caller wraps it.
 */
export function validateCheck(
  input: CheckInput,
  first: MarkForChecks,
  targets: readonly PaperQuestion[],
): { absentOk?: boolean; items: StoredCheckItem[] } {
  const byKey = new Map(targets.map((t) => [t.key, t]));
  const seen = new Set<string>();
  const covered = (items: readonly CheckItemInput[]) => {
    for (const it of items) {
      if (!byKey.has(it.key)) throw new Error(`অজানা প্রশ্ন: ${it.key}`);
      if (seen.has(it.key)) throw new Error(`প্রশ্ন ${byKey.get(it.key)!.label} দুইবার দেওয়া হয়েছে`);
      seen.add(it.key);
    }
    if (seen.size !== targets.length) throw new Error("সব প্রশ্নে ✓ বা ✗ দিন — কিছু প্রশ্ন বাদ পড়েছে");
  };

  if (first.status === "ABSENT") {
    if (typeof input.absentOk !== "boolean") throw new Error("শিক্ষার্থী অনুপস্থিত — অনুপস্থিতি ঠিক কি না জানান");
    if (input.absentOk) {
      if (input.items.length) throw new Error("অনুপস্থিতি ঠিক হলে প্রশ্নের নম্বর দেওয়া যাবে না");
      return { absentOk: true, items: [] };
    }
    // ✗ — the student sat: every question carries the checker's marks.
    covered(input.items);
    const items = input.items.map((it) => {
      const t = byKey.get(it.key)!;
      return { key: it.key, ok: false, mark: validMark(it.mark, t.maxMarks, t.label) };
    });
    return { absentOk: false, items };
  }

  if (first.status !== "PRESENT") throw new Error("প্রথম চেকে এই শিক্ষার্থীর নম্বর এখনো দেওয়া হয়নি");
  if (input.absentOk !== undefined && input.absentOk !== null) throw new Error("শিক্ষার্থী উপস্থিত — অনুপস্থিতির উত্তর দেওয়া যাবে না");
  covered(input.items);
  const current = currentFigures(first);
  const items = input.items.map((it): StoredCheckItem => {
    const t = byKey.get(it.key)!;
    if (it.ok) return { key: it.key, ok: true };
    const mark = validMark(it.mark, t.maxMarks, t.label);
    if (current.get(it.key) === mark) throw new Error(`প্রশ্ন ${t.label}: এই নম্বরই দেওয়া আছে — ✓ দিন`);
    return { key: it.key, ok: false, mark };
  });
  return { items };
}

/** A check counts toward a difference only once its batch is handed in (SUBMITTED / RETURNED).
 *  Key `${round}:${studentId}` → when the batch was handed in. A check is "as new as" the later of its
 *  own save time and that hand-in, so a decision made between the two never covers it. */
export type CountableRounds = ReadonlyMap<string, Date>;

export interface DifferenceCheck {
  round: number;
  /** The checker's figure (whole or half); null for the absent question ("ছিল না / ছিল"). */
  mark: number | null;
  at: Date;
  /** Who made this check (so Office sees whose number is whose). */
  byUserId: string;
}
export interface Difference {
  studentId: string;
  /** A question key, `__total`, or `__absent`. */
  key: string;
  /** The figure that stood before any decision (null for `__absent`). */
  firstMark: number | null;
  /** The figure that stands NOW (the latest decision, else the first check); null for `__absent`. */
  standingMark: number | null;
  /** Rounds whose check AGREED on this question (a ✓) — so Office sees who sided with whom. */
  agreeRounds: number[];
  /** Office closed it without a mark (the question no longer exists, the student is now absent…). */
  dismissed: boolean;
  checks: DifferenceCheck[];
  /** Latest decision on this key (or the absent decision), if any. */
  decidedMark: number | null;
  decidedAt: Date | null;
  /** Who made the latest decision on this key, if any. */
  decidedByUserId: string | null;
  decidedKeptAbsent: boolean;
  /** True while a ✗ is newer than every decision covering it. */
  open: boolean;
}

/** All differences of one student's mark — the ✗ items of countable checks, grouped by question. */
export function differencesOf(
  studentId: string,
  mark: MarkForChecks & { checks?: readonly StoredCheck[] | null; decisions?: readonly StoredDecision[] | null },
  countable: CountableRounds,
): Difference[] {
  const checks = (mark.checks ?? []).filter((c) => countable.has(`${c.round}:${studentId}`));
  if (!checks.length) return [];
  const newestOf = (c: StoredCheck): number =>
    Math.max(c.at.getTime(), countable.get(`${c.round}:${studentId}`)?.getTime() ?? 0);
  const decisions = mark.decisions ?? [];
  const latest = (key: string): StoredDecision | null => {
    const ds = decisions.filter((d) => d.key === key).sort((a, b) => a.at.getTime() - b.at.getTime());
    return ds.length ? ds[ds.length - 1] : null;
  };
  const absentDecision = latest(ABSENT_KEY);
  const out: Difference[] = [];

  // The absent question — only ever raised by a ✗ on an absent student.
  const absentCrosses = checks.filter((c) => c.absentOk === false);
  if (absentCrosses.length) {
    const newest = Math.max(...absentCrosses.map(newestOf));
    out.push({
      studentId,
      key: ABSENT_KEY,
      firstMark: null,
      standingMark: null,
      agreeRounds: checks.filter((c) => c.absentOk === true).map((c) => c.round),
      dismissed: false,
      checks: absentCrosses.map((c) => ({ round: c.round, mark: null, at: c.at, byUserId: String(c.byUserId) })),
      decidedMark: null,
      decidedAt: absentDecision?.at ?? null,
      decidedByUserId: absentDecision ? String(absentDecision.byUserId) : null,
      decidedKeptAbsent: !!absentDecision && absentDecision.mark === undefined,
      open: !absentDecision || absentDecision.at.getTime() < newest,
    });
  }

  const keys = new Set<string>();
  for (const c of checks) for (const it of c.items) if (!it.ok && c.absentOk !== false) keys.add(it.key);
  const current = currentFigures(mark);
  for (const key of keys) {
    const crosses = checks.filter((c) => c.items.some((i) => i.key === key && !i.ok));
    const newest = Math.max(...crosses.map(newestOf));
    const d = latest(key);
    const cover = Math.max(d?.at.getTime() ?? 0, absentDecision?.at.getTime() ?? 0);
    const firstDecision = decisions.filter((x) => x.key === key).sort((a, b) => a.at.getTime() - b.at.getTime())[0];
    out.push({
      studentId,
      key,
      firstMark: firstDecision?.prevMark ?? current.get(key) ?? null,
      standingMark: current.get(key) ?? null,
      agreeRounds: checks
        .filter((c) => c.absentOk !== false && c.items.some((i) => i.key === key && i.ok))
        .map((c) => c.round),
      dismissed: !!d && d.mark === undefined,
      checks: crosses.map((c) => ({
        round: c.round,
        mark: c.items.find((i) => i.key === key && !i.ok)?.mark ?? null,
        at: c.at,
        byUserId: String(c.byUserId),
      })),
      decidedMark: d?.mark ?? null,
      decidedAt: d?.at ?? null,
      decidedByUserId: d ? String(d.byUserId) : null,
      decidedKeptAbsent: false,
      open: cover < newest,
    });
  }
  return out;
}

/** The per-question figures after a decision: replaces one key, returns the new parts + sum.
 *  For a total-box mark (`__total`) there are no parts — the sum IS the figure. */
export function applyFigure(
  parts: ReadonlyArray<{ key: string; mark: number }>,
  key: string,
  mark: number,
): { parts: Array<{ key: string; mark: number }>; rawMark: number } {
  if (key === TOTAL_KEY) return { parts: [], rawMark: mark };
  const next = parts.map((p) => (p.key === key ? { key, mark } : { key: p.key, mark: p.mark }));
  return { parts: next, rawMark: next.reduce((s, p) => s + p.mark, 0) };
}
