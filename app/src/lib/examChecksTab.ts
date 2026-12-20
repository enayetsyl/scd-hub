/**
 * Pure helpers of the Checks tab ("চেক ও অমিল") of খাতা দেখা ও নম্বর: the 2nd-check queue and the
 * exam-wide mismatch list. No React, no urql — the server tests load this file directly (examChecksTab.test.ts).
 */
import type { ScriptBoardRowT } from "../graphql/examScriptBatches";

// ---------------------------------------------------------------------------
// 2nd-check queue
// ---------------------------------------------------------------------------

/** Where a paper stands for its 2nd check. */
export type SecondKind = "wait1" | "ng" | "part" | "with" | "done";

export type SecondFilter = "open" | "ng" | "with" | "wait1" | "done" | "all";

const round = (row: ScriptBoardRowT, n: number) => row.rounds.find((r) => r.round === n);

/**
 * wait1 = no 1st-check script is back yet · ng = back, none given for the 2nd check · part = some given ·
 * with = all given, a teacher still holds some · done = every given script is handed in (or the paper is locked).
 */
export function secondKind(row: ScriptBoardRowT): SecondKind {
  if (row.tabulated) return "done";
  const n1 = round(row, 1)?.handedIn ?? 0;
  const r2 = round(row, 2);
  const a2 = r2?.assigned ?? 0;
  const h2 = r2?.handedIn ?? 0;
  if (n1 <= 0 && a2 <= 0) return "wait1";
  if (a2 <= 0) return "ng";
  if (a2 < n1) return "part";
  if (h2 < a2) return "with";
  return "done";
}

/** Scripts whose 1st check is back and that no 2nd checker holds yet. */
export function notGivenScripts(row: ScriptBoardRowT): number {
  if (row.tabulated) return 0;
  const n1 = round(row, 1)?.handedIn ?? 0;
  const a2 = round(row, 2)?.assigned ?? 0;
  return Math.max(0, n1 - a2);
}

/** Longest a 2nd-check bundle that is still out has been held. */
export function longestHeld(row: ScriptBoardRowT): number {
  return Math.max(0, ...row.batches.filter((b) => b.round === 2 && b.left !== null).map((b) => b.daysHeld));
}

const ORDER: Record<SecondKind, number> = { ng: 0, part: 1, with: 2, wait1: 3, done: 4 };

const inFilter = (k: SecondKind, f: SecondFilter): boolean =>
  f === "all" ||
  (f === "open" && (k === "ng" || k === "part" || k === "with")) ||
  (f === "ng" && (k === "ng" || k === "part")) ||
  (f === "with" && k === "with") ||
  (f === "wait1" && k === "wait1") ||
  (f === "done" && k === "done");

export interface SecondRow {
  row: ScriptBoardRowT;
  kind: SecondKind;
  /** Scripts still to give for the 2nd check. */
  left: number;
  held: number;
}

/** The queue: Not given first, then part given, then with a teacher (longest held first); then class and subject. */
export function secondQueue(rows: ScriptBoardRowT[], filter: SecondFilter): SecondRow[] {
  return rows
    .map((row) => ({ row, kind: secondKind(row), left: notGivenScripts(row), held: longestHeld(row) }))
    .filter((x) => inFilter(x.kind, filter))
    .sort(
      (a, b) =>
        ORDER[a.kind] - ORDER[b.kind] ||
        (a.kind === "with" ? b.held - a.held : 0) ||
        (a.row.classLevel ?? 999) - (b.row.classLevel ?? 999) ||
        a.row.subject.localeCompare(b.row.subject),
    );
}

export interface SecondCounts {
  /** Papers "not given" (none or part given). */
  ngPapers: number;
  /** Papers whose 2nd check is with a teacher. */
  running: number;
  scripts: number;
  done: number;
  withTeachers: number;
  notGiven: number;
  waitingOffice: number;
  still1st: number;
}

export function secondCounts(rows: ScriptBoardRowT[]): SecondCounts {
  const c: SecondCounts = { ngPapers: 0, running: 0, scripts: 0, done: 0, withTeachers: 0, notGiven: 0, waitingOffice: 0, still1st: 0 };
  for (const row of rows) {
    const k = secondKind(row);
    const r1 = round(row, 1);
    const r2 = round(row, 2);
    c.scripts += row.students;
    if (k === "ng" || k === "part") c.ngPapers += 1;
    if (k === "with") c.running += 1;
    c.done += row.tabulated ? row.students : Math.min(row.students, r2?.handedIn ?? 0);
    if (!row.tabulated) {
      c.withTeachers += Math.max(0, (r2?.assigned ?? 0) - (r2?.handedIn ?? 0));
      c.notGiven += notGivenScripts(row);
      c.waitingOffice += Math.max(0, (r1?.handedIn ?? 0) - (r1?.scriptsBack ?? 0));
      c.still1st += Math.max(0, row.students - (r1?.handedIn ?? 0));
    }
  }
  return c;
}

export interface DutyLike {
  paperId: string | null;
  userId: string;
  userName: string | null;
  role: string;
}

/** The planned names of one role on a paper ("Rahim, Karim"), "" when nobody is planned. */
export function plannedNames(duties: DutyLike[], paperId: string, role: "CHECKER" | "RECHECKER"): string[] {
  const seen = new Map<string, string>();
  for (const d of duties) if (d.paperId === paperId && d.role === role) seen.set(d.userId, d.userName ?? "—");
  return [...seen.values()];
}

/** Who did the 1st check of this paper (names of the round-1 bundle teachers), without repeats. */
export function firstCheckers(row: ScriptBoardRowT): string[] {
  return [...new Set(row.batches.filter((b) => b.round === 1).map((b) => b.teacherName).filter((n): n is string => !!n))];
}

/** The rule "the 2nd checker must differ from the 1st": the names a plan breaks it with. */
export function sameCheckerClash(duties: DutyLike[], paperId: string): string[] {
  const first = new Set(duties.filter((d) => d.paperId === paperId && d.role === "CHECKER").map((d) => d.userId));
  return [
    ...new Set(
      duties
        .filter((d) => d.paperId === paperId && d.role === "RECHECKER" && first.has(d.userId))
        .map((d) => d.userName ?? "—"),
    ),
  ];
}

// ---------------------------------------------------------------------------
// Mismatches of the whole exam
// ---------------------------------------------------------------------------

export interface MismatchCheck {
  round: number;
  mark: number | null;
  byName: string | null;
}

export interface MismatchRow {
  paperId: string;
  classId: string;
  className: string | null;
  classLevel: number | null;
  subject: string;
  difference: {
    studentId: string;
    schoolId: string;
    name: string;
    key: string;
    label: string;
    maxMarks: number | null;
    firstMark: number | null;
    standingMark: number | null;
    agreeRounds: number[];
    dismissed: boolean;
    checks: MismatchCheck[];
    firstByName: string | null;
    decidedMark: number | null;
    decidedAt: string | null;
    decidedByName: string | null;
    keptAbsent: boolean;
    open: boolean;
  };
}

export type MismatchState = "open" | "decided";

export const ABSENT_KEY = "__absent";

export function mismatchCounts(rows: MismatchRow[]): { open: number; decided: number } {
  const open = rows.filter((r) => r.difference.open).length;
  return { open, decided: rows.length - open };
}

/** Rows in a state (and a class, when picked). */
export function filterMismatches(rows: MismatchRow[], state: MismatchState, classId: string | null): MismatchRow[] {
  return rows.filter((r) => r.difference.open === (state === "open") && (!classId || r.classId === classId));
}

/** Classes that have a mismatch in this state, class order, with the count. */
export function mismatchClassChips(rows: MismatchRow[], state: MismatchState): Array<{ classId: string; label: string; count: number }> {
  const by = new Map<string, { label: string; level: number; count: number }>();
  for (const r of rows) {
    if (r.difference.open !== (state === "open")) continue;
    const cur = by.get(r.classId) ?? { label: r.className ?? "—", level: r.classLevel ?? 999, count: 0 };
    cur.count += 1;
    by.set(r.classId, cur);
  }
  return [...by.entries()]
    .sort((a, b) => a[1].level - b[1].level || a[1].label.localeCompare(b[1].label))
    .map(([classId, v]) => ({ classId, label: v.label, count: v.count }));
}

export interface MismatchGroup {
  paperId: string;
  className: string | null;
  subject: string;
  rows: MismatchRow[];
}

/** Grouped by paper, in the order the papers first appear (the server sorts class, subject). */
export function groupByPaper(rows: MismatchRow[]): MismatchGroup[] {
  const out: MismatchGroup[] = [];
  const idx = new Map<string, MismatchGroup>();
  for (const r of rows) {
    let g = idx.get(r.paperId);
    if (!g) {
      g = { paperId: r.paperId, className: r.className, subject: r.subject, rows: [] };
      idx.set(r.paperId, g);
      out.push(g);
    }
    g.rows.push(r);
  }
  return out;
}

/** The newest check's number minus the first-check number; null for an absent question or when a number is missing. */
export function markGap(d: MismatchRow["difference"]): number | null {
  if (d.key === ABSENT_KEY || d.firstMark === null) return null;
  const last = [...d.checks].sort((a, b) => b.round - a.round).find((c) => c.mark !== null);
  return last && last.mark !== null ? last.mark - d.firstMark : null;
}
