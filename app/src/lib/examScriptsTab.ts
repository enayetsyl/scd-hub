/**
 * Pure helpers for the Scripts tab ("খাতা কার কাছে") of "খাতা দেখা ও নম্বর": one flat list of bundles out of the
 * script board, the filters, the sort (most days held first), the three views (by teacher / by paper / not given
 * out), the top line counts and which row buttons apply. No React, no urql — see examScriptsTab.test.ts.
 */
import type { ScriptBoardRowT } from "../graphql/examScriptBatches";
import { LATE_DAYS } from "./examBoardView";
import { waitingScripts } from "./examChecking";

export type ScriptsView = "teacher" | "paper" | "notGiven";
/** with a teacher (not handed in) · marks handed in, teacher still holds the scripts · handed in, Office to count · late. */
export type ScriptState = "all" | "teacher" | "handedIn" | "office" | "late";
export type RoundFilter = "all" | 1 | 2;

export interface ScriptRow {
  batchId: string;
  paperId: string;
  classId: string;
  className: string | null;
  classLevel: number | null;
  subject: string;
  round: number;
  teacherUserId: string;
  teacherName: string | null;
  students: number;
  saved: number;
  status: string;
  stage: string;
  left: string | null;
  issuedAt: string;
  daysHeld: number;
  /** Held by the teacher (not at Office, not back) for more than LATE_DAYS. */
  late: boolean;
}

export interface ScriptFilters {
  classId: string | null;
  round: RoundFilter;
  state: ScriptState;
}

export const NO_FILTERS: ScriptFilters = { classId: null, round: "all", state: "all" };

/** Still with the teacher: not handed in and not waiting for Office. */
export const withTeacher = (r: { stage: string }): boolean =>
  r.stage === "GIVEN" || r.stage === "ACCEPTED" || r.stage === "SAVING";

export const isLate = (b: { left: string | null; daysHeld: number }): boolean =>
  b.left !== null && b.left !== "RECEIVE" && b.daysHeld > LATE_DAYS;

/** Every bundle of the exam as one flat list (finished ones included; `isOpen` tells them apart). */
export function flattenBundles(rows: ScriptBoardRowT[]): ScriptRow[] {
  const out: ScriptRow[] = [];
  for (const p of rows) {
    for (const b of p.batches) {
      out.push({
        batchId: b.batchId,
        paperId: p.paperId,
        classId: p.classId,
        className: p.className,
        classLevel: p.classLevel,
        subject: p.subject,
        round: b.round,
        teacherUserId: b.teacherUserId,
        teacherName: b.teacherName,
        students: b.students,
        saved: b.saved,
        status: b.status,
        stage: b.stage,
        left: b.left,
        issuedAt: b.issuedAt,
        daysHeld: b.daysHeld,
        late: isLate(b),
      });
    }
  }
  return out;
}

/** Back at Office and closed. */
export const isDone = (r: { left: string | null }): boolean => r.left === null;

/** Most days held first; ties: oldest given first, then class order, then teacher name. */
export function byDaysHeld(a: ScriptRow, b: ScriptRow): number {
  return (
    b.daysHeld - a.daysHeld ||
    a.issuedAt.localeCompare(b.issuedAt) ||
    (a.classLevel ?? 999) - (b.classLevel ?? 999) ||
    (a.teacherName ?? "").localeCompare(b.teacherName ?? "")
  );
}

export function matchesState(r: ScriptRow, state: ScriptState): boolean {
  if (state === "all") return true;
  if (state === "teacher") return withTeacher(r);
  if (state === "handedIn") return r.left === "RETURN_SCRIPTS";
  if (state === "office") return r.left === "RECEIVE";
  return r.late;
}

export function applyFilters(rows: ScriptRow[], f: ScriptFilters): ScriptRow[] {
  return rows.filter(
    (r) =>
      (!f.classId || r.classId === f.classId) &&
      (f.round === "all" || r.round === f.round) &&
      matchesState(r, f.state),
  );
}

export interface TeacherGroup {
  teacherUserId: string;
  teacherName: string | null;
  open: ScriptRow[];
  done: ScriptRow[];
  scripts: number;
  maxDays: number;
}

/** One block per teacher with open bundles, most days held first; finished bundles sit apart in `done`. */
export function groupByTeacher(rows: ScriptRow[]): TeacherGroup[] {
  const by = new Map<string, TeacherGroup>();
  for (const r of rows) {
    const g = by.get(r.teacherUserId) ?? { teacherUserId: r.teacherUserId, teacherName: r.teacherName, open: [], done: [], scripts: 0, maxDays: 0 };
    if (isDone(r)) g.done.push(r);
    else {
      g.open.push(r);
      g.scripts += r.students;
      g.maxDays = Math.max(g.maxDays, r.daysHeld);
    }
    by.set(r.teacherUserId, g);
  }
  return [...by.values()]
    .filter((g) => g.open.length > 0)
    .map((g) => ({ ...g, open: [...g.open].sort(byDaysHeld), done: [...g.done].sort(byDaysHeld) }))
    .sort((a, b) => b.maxDays - a.maxDays || (a.teacherName ?? "").localeCompare(b.teacherName ?? ""));
}

export interface PaperGroup {
  paperId: string;
  classId: string;
  className: string | null;
  classLevel: number | null;
  subject: string;
  open: ScriptRow[];
  maxDays: number;
}

/** One block per paper with open bundles, the paper with the longest-held bundle first. */
export function groupByPaper(rows: ScriptRow[]): PaperGroup[] {
  const by = new Map<string, PaperGroup>();
  for (const r of rows) {
    if (isDone(r)) continue;
    const g = by.get(r.paperId) ?? { paperId: r.paperId, classId: r.classId, className: r.className, classLevel: r.classLevel, subject: r.subject, open: [], maxDays: 0 };
    g.open.push(r);
    g.maxDays = Math.max(g.maxDays, r.daysHeld);
    by.set(r.paperId, g);
  }
  return [...by.values()]
    .map((g) => ({ ...g, open: [...g.open].sort(byDaysHeld) }))
    .sort((a, b) => b.maxDays - a.maxDays || (a.classLevel ?? 999) - (b.classLevel ?? 999) || a.subject.localeCompare(b.subject));
}

export interface NotGivenRow {
  paperId: string;
  classId: string;
  className: string | null;
  classLevel: number | null;
  subject: string;
  round: number;
  waiting: number;
}

/** Papers with scripts still at the Office for their next check (class order, then subject). */
export function notGivenRows(rows: ScriptBoardRowT[], f: ScriptFilters): NotGivenRow[] {
  const out: NotGivenRow[] = [];
  for (const r of rows) {
    const waiting = waitingScripts(r);
    if (waiting <= 0 || r.nextRound == null) continue;
    if (f.classId && r.classId !== f.classId) continue;
    if (f.round !== "all" && r.nextRound !== f.round) continue;
    out.push({ paperId: r.paperId, classId: r.classId, className: r.className, classLevel: r.classLevel, subject: r.subject, round: r.nextRound, waiting });
  }
  return out.sort((a, b) => (a.classLevel ?? 999) - (b.classLevel ?? 999) || a.subject.localeCompare(b.subject));
}

export interface ScriptsSummary {
  scripts: number;
  teachers: number;
  late: number;
  notAccepted: number;
  forOffice: number;
}

/** The top line: "135 scripts with 10 teachers · 3 bundles late · 2 not accepted · 1 for Office to receive". */
export function summarize(rows: ScriptRow[]): ScriptsSummary {
  const held = rows.filter(withTeacher);
  return {
    scripts: held.reduce((a, r) => a + r.students, 0),
    teachers: new Set(held.map((r) => r.teacherUserId)).size,
    late: rows.filter((r) => r.late).length,
    notAccepted: rows.filter((r) => r.stage === "GIVEN").length,
    forOffice: rows.filter((r) => r.left === "RECEIVE").length,
  };
}

/** Classes that have a bundle or waiting scripts, in class order (for the class chips). */
export function classOptions(rows: ScriptRow[], board: ScriptBoardRowT[]): Array<{ classId: string; label: string }> {
  const by = new Map<string, { label: string; level: number }>();
  for (const r of rows) by.set(r.classId, { label: r.className ?? "—", level: r.classLevel ?? 999 });
  for (const r of board) if (waitingScripts(r) > 0) by.set(r.classId, { label: r.className ?? "—", level: r.classLevel ?? 999 });
  return [...by.entries()]
    .sort((a, b) => a[1].level - b[1].level || a[1].label.localeCompare(b[1].label))
    .map(([classId, v]) => ({ classId, label: v.label }));
}

export interface RowActions {
  remind: boolean;
  takeBack: boolean;
  receive: boolean;
  handIn: boolean;
}

/**
 * Which buttons a row offers. `act` is `checkingAccess().act`: a read-only supervisor gets none.
 * Remind: the teacher still has work (not at Office, not back). Take back: nothing handed in yet.
 * Receive: handed in and the teacher has returned the scripts, Office counts them.
 * Hand in for the teacher: checking started (some marks saved) and not handed in.
 */
export function rowActions(r: Pick<ScriptRow, "left" | "stage">, act: boolean): RowActions {
  if (!act) return { remind: false, takeBack: false, receive: false, handIn: false };
  return {
    remind: r.left !== null && r.left !== "RECEIVE",
    takeBack: r.stage === "GIVEN" || r.stage === "ACCEPTED" || r.stage === "SAVING",
    receive: r.left === "RECEIVE",
    handIn: r.stage === "SAVING",
  };
}
