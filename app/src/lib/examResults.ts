/**
 * Pure helpers for the Results tab of "খাতা দেখা ও নম্বর" (exam UX job E): who is complete / passed / failed,
 * the filters, the class summary, positions, "still to be marked", verbal marks per class and the publish
 * checklist. No React, no urql, no labels — the server tests load this file directly (examResults.test.ts).
 *
 * Rules (owner rulings 20 Dec 2026): general subjects = every subject except Quran and Arabic (Islam counts);
 * pass mark 33 (the grade scale does the grading, the server sends the letter); one F makes the result F.
 */
import type { OverviewPaperT, OverviewRowT, OverviewStudentT, OverviewClassT } from "../graphql/examResultsOverview";
import type { ScriptBoardRowT } from "../graphql/examScriptBatches";
import { waitingScripts } from "./examChecking";

/** Not "general" subjects: Quran and Arabic (owner ruling 10.1). */
export const NON_GENERAL_SUBJECTS: readonly string[] = ["QURAN", "ARABIC"];

export type ResultFilter = "all" | "complete" | "passed" | "failed" | "general" | "missing" | "notfinal" | "subject";

export interface ResultView {
  s: OverviewStudentT;
  /** Every subject of the student has all its parts marked (absent counts as marked). */
  complete: boolean;
  /** Subjects with a part not marked yet. */
  missingRows: OverviewRowT[];
  /** Number of parts (written / verbal / …) not marked yet. */
  missingParts: number;
  failed: boolean;
  /** Failed in a general subject (any F after leaving out Quran and Arabic). */
  failedGeneral: boolean;
  passed: boolean;
  /** At least one marked subject whose paper is not locked yet ("may still change"). */
  notFinal: boolean;
  total: number;
  fullMarks: number;
  pct: number;
  gpa: number;
  letter: string;
  /** 1-based position in the class among complete students; ties share a position; null when incomplete. */
  position: number | null;
}

/** A row is missing when any of its parts has no mark row yet. */
export const isRowMissing = (r: OverviewRowT): boolean => r.cells.some((c) => c.value === null && !c.absent);
/** Every part of the row is absent. */
export const isRowAbsent = (r: OverviewRowT): boolean => r.cells.length > 0 && r.cells.every((c) => c.absent);
export const isGeneralSubject = (subject: string): boolean => !NON_GENERAL_SUBJECTS.includes(subject);

export function viewOf(s: OverviewStudentT, openPapers: ReadonlySet<string>): ResultView {
  const missingRows = s.rows.filter(isRowMissing);
  const missingParts = s.rows.reduce((n, r) => n + r.cells.filter((c) => c.value === null && !c.absent).length, 0);
  const complete = s.rows.length > 0 && missingRows.length === 0;
  const failed = complete && s.totals.failedBySubject;
  const failedGeneral = complete && s.rows.some((r) => r.letter === "F" && isGeneralSubject(r.subject));
  const fullMarks = s.totals.totalFullMarks;
  return {
    s,
    complete,
    missingRows,
    missingParts,
    failed,
    failedGeneral,
    passed: complete && !failed,
    notFinal: s.rows.some((r) => !isRowMissing(r) && openPapers.has(r.paperId)),
    total: s.totals.totalObtained,
    fullMarks,
    pct: fullMarks > 0 ? Math.round((s.totals.totalObtained / fullMarks) * 100) : 0,
    gpa: s.totals.gpa,
    letter: s.totals.letter,
    position: null,
  };
}

/** Views of every student, with class positions filled in. `openPapers` = papers not locked yet. */
export function viewsOf(students: readonly OverviewStudentT[], openPapers: ReadonlySet<string>): ResultView[] {
  const views = students.map((s) => viewOf(s, openPapers));
  const byClass = new Map<string, ResultView[]>();
  for (const v of views) byClass.set(v.s.classId, [...(byClass.get(v.s.classId) ?? []), v]);
  for (const list of byClass.values()) {
    const done = list.filter((v) => v.complete).sort((a, b) => b.total - a.total);
    let pos = 0;
    done.forEach((v, i) => {
      if (i === 0 || v.total !== done[i - 1].total) pos = i + 1;
      v.position = pos;
    });
  }
  return views;
}

/** Highest total first; students still waiting for marks go to the end (then by school ID). */
export function sortByTotal(views: readonly ResultView[]): ResultView[] {
  return [...views].sort((a, b) => {
    if (a.complete !== b.complete) return a.complete ? -1 : 1;
    if (a.complete && b.total !== a.total) return b.total - a.total;
    return a.s.schoolId.localeCompare(b.s.schoolId);
  });
}

/** Sort by one subject's mark, highest first; not-marked last. */
export function sortBySubject(views: readonly ResultView[], subject: string): ResultView[] {
  const markOf = (v: ResultView): number | null => {
    const r = v.s.rows.find((x) => x.subject === subject);
    return !r || isRowMissing(r) ? null : r.obtained;
  };
  return [...views].sort((a, b) => {
    const ma = markOf(a);
    const mb = markOf(b);
    if (ma === null && mb === null) return a.s.schoolId.localeCompare(b.s.schoolId);
    if (ma === null) return 1;
    if (mb === null) return -1;
    return mb - ma || a.s.schoolId.localeCompare(b.s.schoolId);
  });
}

/** Search by English name, Bangla name or school ID (case-insensitive; empty = everyone). */
export function matchesSearch(s: OverviewStudentT, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return s.name.toLowerCase().includes(q) || (s.nameBn ?? "").toLowerCase().includes(q) || s.schoolId.toLowerCase().includes(q);
}

export interface ResultQuery {
  classId: string | null;
  filter: ResultFilter;
  search: string;
  subject?: string | null;
}

export function applyQuery(views: readonly ResultView[], q: ResultQuery): ResultView[] {
  return views.filter((v) => {
    if (q.classId && v.s.classId !== q.classId) return false;
    if (!matchesSearch(v.s, q.search)) return false;
    switch (q.filter) {
      case "complete": return v.complete;
      case "passed": return v.passed;
      case "failed": return v.failed;
      case "general": return v.failedGeneral;
      case "missing": return !v.complete;
      case "notfinal": return v.notFinal;
      case "subject": return !q.subject || v.s.rows.some((r) => r.subject === q.subject);
      default: return true;
    }
  });
}

export interface ClassSummary {
  students: number;
  complete: number;
  passed: number;
  failed: number;
  /** Average of the complete students' percent, whole number. */
  avgPct: number;
  /** F grades per subject code (complete students only). */
  fBySubject: Record<string, number>;
}

export function classSummary(views: readonly ResultView[]): ClassSummary {
  const done = views.filter((v) => v.complete);
  const fBySubject: Record<string, number> = {};
  for (const v of done) {
    for (const r of v.s.rows) if (r.letter === "F") fBySubject[r.subject] = (fBySubject[r.subject] ?? 0) + 1;
  }
  return {
    students: views.length,
    complete: done.length,
    passed: done.filter((v) => v.passed).length,
    failed: done.filter((v) => v.failed).length,
    avgPct: done.length ? Math.round(done.reduce((n, v) => n + v.pct, 0) / done.length) : 0,
    fBySubject,
  };
}

export interface ResultTiles {
  students: number;
  complete: number;
  passed: number;
  failed: number;
  /** Parts not marked yet, across everyone. */
  marksMissing: number;
  /** GPA spread of the complete students: how many are A+/A/A-/B/C/D/F by overall letter. */
  letters: Record<string, number>;
}

export function tilesOf(views: readonly ResultView[]): ResultTiles {
  const done = views.filter((v) => v.complete);
  const letters: Record<string, number> = {};
  for (const v of done) letters[v.letter] = (letters[v.letter] ?? 0) + 1;
  return {
    students: views.length,
    complete: done.length,
    passed: done.filter((v) => v.passed).length,
    failed: done.filter((v) => v.failed).length,
    marksMissing: views.reduce((n, v) => n + v.missingParts, 0),
    letters,
  };
}

export interface StillToMark {
  paperId: string;
  classId: string;
  subject: string;
  /** Students whose mark for this paper is not all in yet. */
  students: number;
}

/** "Class 5 Science: 5 students" — papers with marks still missing, in class then subject order. */
export function stillToMark(
  views: readonly ResultView[],
  papers: readonly OverviewPaperT[],
  classes: readonly OverviewClassT[],
): StillToMark[] {
  const count = new Map<string, number>();
  for (const v of views) for (const r of v.missingRows) count.set(r.paperId, (count.get(r.paperId) ?? 0) + 1);
  const level = new Map(classes.map((c) => [c.classId, c.level]));
  return papers
    .filter((p) => (count.get(p.paperId) ?? 0) > 0)
    .map((p) => ({ paperId: p.paperId, classId: p.classId, subject: p.subject, students: count.get(p.paperId) ?? 0 }))
    .sort((a, b) => (level.get(a.classId) ?? 999) - (level.get(b.classId) ?? 999) || a.subject.localeCompare(b.subject));
}

export interface SubjectStats {
  students: number;
  marked: number;
  notMarked: number;
  avgPct: number;
  highest: number | null;
  fCount: number;
}

/** One subject across the shown students (the "Subject ▾" filter's header line). */
export function subjectStats(views: readonly ResultView[], subject: string): SubjectStats {
  const rows = views.flatMap((v) => v.s.rows.filter((r) => r.subject === subject));
  const marked = rows.filter((r) => !isRowMissing(r));
  return {
    students: rows.length,
    marked: marked.length,
    notMarked: rows.length - marked.length,
    avgPct: marked.length ? Math.round(marked.reduce((n, r) => n + r.percent, 0) / marked.length) : 0,
    highest: marked.length ? Math.max(...marked.map((r) => r.obtained)) : null,
    fCount: marked.filter((r) => r.letter === "F").length,
  };
}

/** Subject codes that appear in the shown classes, in the order the first student lists them. */
export function subjectsOf(views: readonly ResultView[]): string[] {
  const seen: string[] = [];
  for (const v of views) for (const r of v.s.rows) if (!seen.includes(r.subject)) seen.push(r.subject);
  return seen;
}

/** The verbal (ORAL) and written parts of a subject row, for the "written + verbal" display. */
export function partsOf(r: OverviewRowT): { written: number | null; verbal: number | null; hasVerbal: boolean } {
  const verbalCell = r.cells.find((c) => c.component === "ORAL");
  if (!verbalCell) return { written: r.cells.some((c) => c.value === null) ? null : r.obtained, verbal: null, hasVerbal: false };
  const rest = r.cells.filter((c) => c.component !== "ORAL");
  const written = rest.length === 0 ? null : rest.some((c) => c.value === null) ? null : rest.reduce((n, c) => n + (c.value ?? 0), 0);
  return { written, verbal: verbalCell.value, hasVerbal: true };
}

export interface VerbalLine {
  classId: string;
  /** Verbal marks that should be in (students × verbal papers) and how many are. */
  expected: number;
  in: number;
  waiting: number;
}

/** Verbal marks in / waiting per class (owner ruling 10.6); only classes that have a verbal part. */
export function verbalByClass(classes: readonly OverviewClassT[]): VerbalLine[] {
  return classes
    .filter((c) => c.verbalExpected > 0)
    .map((c) => ({ classId: c.classId, expected: c.verbalExpected, in: c.verbalIn, waiting: Math.max(0, c.verbalExpected - c.verbalIn) }));
}

// ── Publish checklist (research 5.6) ────────────────────────────────────────

export type ChecklistKey = "marks" | "second" | "mismatch" | "back" | "verbal" | "locked" | "sent" | "published";

export interface ChecklistItem {
  key: ChecklistKey;
  ok: boolean;
  /** The number that is not done yet (marks missing, scripts left, …); 0 when ok. */
  left: number;
}

export interface ChecklistInput {
  marksMissing: number;
  board: readonly ScriptBoardRowT[];
  papers: readonly OverviewPaperT[];
  classes: readonly OverviewClassT[];
  /** The exam is sent for approval (status TABULATED or later) / published. */
  sent: boolean;
  published: boolean;
}

export interface Checklist {
  items: ChecklistItem[];
  papersTotal: number;
  papersLocked: number;
  /** Paper ids the board says are ready to lock and are not locked yet. */
  readyPaperIds: string[];
  /** Send for approval is possible (every paper locked, not sent yet). */
  canSend: boolean;
  /** Approve & publish is possible (sent, not published). */
  canApprove: boolean;
}

/** Bundles still with a teacher (not back at the Office, not waiting on the Office's receive). */
export const bundlesOut = (board: readonly ScriptBoardRowT[]): number =>
  board.reduce((n, r) => n + r.batches.filter((b) => b.left !== null && b.left !== "RECEIVE").length, 0);

export function checklistOf(i: ChecklistInput): Checklist {
  const open = i.board.filter((r) => !r.tabulated);
  const second = open.filter((r) => r.nextRound === 2).reduce((n, r) => n + waitingScripts(r), 0);
  const mismatches = i.board.reduce((n, r) => n + r.openDifferences, 0);
  const out = bundlesOut(i.board);
  const verbalWaiting = verbalByClass(i.classes).reduce((n, v) => n + v.waiting, 0);
  const papersTotal = i.papers.length;
  const papersLocked = i.papers.filter((p) => p.tabulated).length;
  const allLocked = papersTotal > 0 && papersLocked === papersTotal;
  const readyPaperIds = i.board.filter((r) => r.readyToTabulate && !r.tabulated).map((r) => r.paperId);
  return {
    items: [
      { key: "marks", ok: i.marksMissing === 0, left: i.marksMissing },
      { key: "second", ok: second === 0, left: second },
      { key: "mismatch", ok: mismatches === 0, left: mismatches },
      { key: "back", ok: out === 0, left: out },
      { key: "verbal", ok: verbalWaiting === 0, left: verbalWaiting },
      { key: "locked", ok: allLocked, left: papersTotal - papersLocked },
      { key: "sent", ok: i.sent || i.published, left: i.sent || i.published ? 0 : 1 },
      { key: "published", ok: i.published, left: i.published ? 0 : 1 },
    ],
    papersTotal,
    papersLocked,
    readyPaperIds,
    canSend: allLocked && !i.sent && !i.published,
    canApprove: allLocked && i.sent && !i.published, // a paper re-opened after sending must be locked again first
  };
}

/** Which correction actions the Results tab offers. Mirrors the server: `exam_results:publish` sends back and
 *  unpublishes, `exam_results:reopen` re-opens a paper; the server re-checks all of it. */
export interface Corrections {
  sendBack: boolean;
  unpublish: boolean;
  /** "blocked" = may re-open, but not while the results are published. */
  reopen: "no" | "blocked" | "yes";
  any: boolean;
}
export function correctionsOf(i: { can: (perm: string) => boolean; sent: boolean; published: boolean; papersLocked: number }): Corrections {
  const publish = i.can("exam_results:publish");
  const sendBack = publish && (i.sent || i.published);
  const unpublish = publish && i.published;
  const reopen = !i.can("exam_results:reopen") || i.papersLocked === 0 ? "no" : i.published ? "blocked" : "yes";
  return { sendBack, unpublish, reopen, any: sendBack || unpublish || reopen !== "no" };
}

/** Outcome of one paper in "Lock the ready papers". */
export interface LockOutcome {
  paperId: string;
  ok: boolean;
  /** The server's plain-language reason when it refused. */
  message?: string;
}

/** Locks papers one at a time (never in parallel: each lock writes an audit row); a refusal does not stop the rest. */
export async function lockPapers(
  paperIds: readonly string[],
  lock: (paperId: string) => Promise<{ ok: boolean; message?: string }>,
): Promise<LockOutcome[]> {
  const out: LockOutcome[] = [];
  for (const paperId of paperIds) {
    try {
      const r = await lock(paperId);
      out.push({ paperId, ok: r.ok, message: r.message });
    } catch (e) {
      out.push({ paperId, ok: false, message: e instanceof Error ? e.message : String(e) });
    }
  }
  return out;
}
