/**
 * Pure helpers for the Overview tab of "খাতা দেখা ও নম্বর" (exam UX job B, research 4.2 / 6): the "needs attention"
 * rows, the progress strip, the all-papers order and the verbal (মৌখিক) marks per class. Everything is summed on the
 * client from `examScriptBoard` rows. No React, no urql, no labels — the screen turns the codes into words.
 */
import type { ScriptBoardRowT } from "../graphql/examScriptBatches";
import { LATE_DAYS, heldBatches } from "./examBoardView";
import { waitingScripts } from "./examChecking";
import type { CheckTab } from "./examChecking";

export type AttentionKind =
  | "LATE" // bundles held more than LATE_DAYS
  | "NOT_ACCEPTED" // issued, the teacher has not accepted yet
  | "OFFICE_RECEIVE" // handed in, Office has to count the scripts
  | "NOT_GIVEN" // scripts still at the Office for the 1st check
  | "SECOND_WAITING" // 1st check done, 2nd check not given
  | "MISMATCH" // open mark mismatches
  | "READY_TO_LOCK" // papers that can be locked now
  | "VERBAL_WAITING"; // oral-only papers whose verbal marks are not in yet

export interface AttentionRow {
  kind: AttentionKind;
  /** The number the row is about (bundles / papers / mismatches). */
  count: number;
  /** Scripts behind it, where that makes sense (0 otherwise). */
  scripts: number;
  /** The tab a tap opens. */
  tab: CheckTab;
}

const isOralRow = (r: ScriptBoardRowT): boolean => r.phase === "ORAL_NOT_PULLED" || r.phase === "ORAL_PULLED";

/** Bundles still with a teacher, over the late limit. */
export const lateBundles = (rows: ScriptBoardRowT[]): number =>
  rows.reduce((n, r) => n + (r.tabulated ? 0 : heldBatches(r).filter((b) => b.daysHeld > LATE_DAYS).length), 0);

/**
 * The Needs-attention list, most urgent first; a row with a zero count is left out. `results` = the person may open the
 * Results tab (Principal / Office); without it the rows that point there still show but point nowhere else useful, so
 * they fall back to the Overview itself (the screen shows them without a tap).
 */
export function attentionRows(rows: ScriptBoardRowT[], opts: { results: boolean }): AttentionRow[] {
  const open = rows.filter((r) => !r.tabulated);
  const sum = (f: (r: ScriptBoardRowT) => number): number => open.reduce((n, r) => n + f(r), 0);
  const count = (f: (r: ScriptBoardRowT) => boolean): number => open.filter(f).length;
  const batches = open.flatMap((r) => r.batches);

  const out: AttentionRow[] = [];
  const add = (kind: AttentionKind, n: number, scripts: number, tab: CheckTab): void => {
    if (n > 0) out.push({ kind, count: n, scripts, tab });
  };
  add("LATE", lateBundles(rows), 0, "scripts");
  add("NOT_ACCEPTED", batches.filter((b) => b.status === "ISSUED").length, 0, "scripts");
  add("OFFICE_RECEIVE", batches.filter((b) => b.left === "RECEIVE").length, 0, "scripts");
  add("NOT_GIVEN", count((r) => r.nextRound === 1 && waitingScripts(r) > 0), sum((r) => (r.nextRound === 1 ? waitingScripts(r) : 0)), "scripts");
  add("SECOND_WAITING", count((r) => r.nextRound === 2 && waitingScripts(r) > 0), sum((r) => (r.nextRound === 2 ? waitingScripts(r) : 0)), "checks");
  add("MISMATCH", sum((r) => r.openDifferences), 0, "checks");
  add("READY_TO_LOCK", count((r) => r.readyToTabulate), 0, opts.results ? "results" : "overview");
  add("VERBAL_WAITING", count((r) => r.phase === "ORAL_NOT_PULLED"), 0, opts.results ? "results" : "overview");
  return out;
}

export interface Progress {
  /** Written scripts of the exam: one student in one paper. Oral-only papers are not counted here. */
  scripts: number;
  givenOut: number;
  /** 1st-check scripts back at the Office. */
  back: number;
  secondDone: number;
  papers: number;
  locked: number;
  ready: number;
}

export function progressOf(rows: ScriptBoardRowT[], oralOnly: ReadonlySet<string> = new Set()): Progress {
  const written = rows.filter((r) => !isOralRow(r) && !oralOnly.has(r.paperId));
  const round = (r: ScriptBoardRowT, n: number) => r.rounds.find((x) => x.round === n);
  const total = (f: (r: ScriptBoardRowT) => number): number => written.reduce((s, r) => s + f(r), 0);
  return {
    scripts: total((r) => r.students),
    givenOut: total((r) => round(r, 1)?.assigned ?? 0),
    back: total((r) => round(r, 1)?.scriptsBack ?? 0),
    secondDone: total((r) => round(r, 2)?.handedIn ?? 0),
    papers: rows.length,
    locked: rows.filter((r) => r.tabulated).length,
    ready: rows.filter((r) => !r.tabulated && r.readyToTabulate).length,
  };
}

/** Lower = needs action sooner. */
const PHASE_RANK: Record<string, number> = {
  DIFFERENCES_OPEN: 1,
  BLOCKED: 2,
  SCRIPTS_BACK_DUE: 3,
  READY: 4,
  AWAITING_NEXT: 5,
  REST_NOT_GIVEN: 6,
  NOT_GIVEN: 7,
  ORAL_NOT_PULLED: 8,
  R3_CHECKING: 9,
  R2_CHECKING: 10,
  R1_CHECKING: 11,
  ORAL_PULLED: 12,
  TABULATED: 13,
};

/** Whole days since an ISO time (never negative; null when unknown). */
export function daysSince(iso: string | null | undefined, now: Date): number | null {
  if (!iso) return null;
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return null;
  return Math.max(0, Math.floor((now.getTime() - t) / 86_400_000));
}

/** A paper with a late bundle comes first (rank 0), then by phase, then the longest in its phase, then class and subject. */
export function sortPapers(rows: ScriptBoardRowT[], now: Date): ScriptBoardRowT[] {
  const rank = (r: ScriptBoardRowT): number =>
    !r.tabulated && heldBatches(r).some((b) => b.daysHeld > LATE_DAYS) ? 0 : PHASE_RANK[r.phase] ?? 14;
  return [...rows].sort(
    (a, b) =>
      rank(a) - rank(b) ||
      (daysSince(b.phaseSince, now) ?? -1) - (daysSince(a.phaseSince, now) ?? -1) ||
      (a.classLevel ?? 999) - (b.classLevel ?? 999) ||
      a.subject.localeCompare(b.subject),
  );
}

/** Who holds the scripts right now: the distinct teacher names of the bundles still out. */
export const holderNames = (r: ScriptBoardRowT): string[] => [
  ...new Set(heldBatches(r).map((b) => b.teacherName).filter((n): n is string => !!n)),
];

/** From the exam's papers: those with an ORAL component (any), and those with nothing else (Quran). */
export function oralPaperSets(papers: Array<{ id: string; components: Array<{ component: string }> }>): { any: Set<string>; only: Set<string> } {
  const any = new Set<string>();
  const only = new Set<string>();
  for (const p of papers) {
    if (!p.components.some((c) => c.component === "ORAL")) continue;
    any.add(p.id);
    if (p.components.every((c) => c.component === "ORAL")) only.add(p.id);
  }
  return { any, only };
}

export interface VerbalClass {
  classId: string;
  className: string;
  level: number;
  /** Papers that carry verbal marks, and how many of them have them all in. */
  papers: number;
  inCount: number;
}

/**
 * Verbal (মৌখিক) marks in / waiting per class (owner 10.6). `verbalIn` says, for each paper id that has an ORAL
 * component, whether every student's verbal mark is in; without an entry the board phase decides.
 */
export function verbalPerClass(
  rows: ScriptBoardRowT[],
  oralPaperIds: ReadonlySet<string>,
  verbalIn: ReadonlyMap<string, boolean>,
): VerbalClass[] {
  const by = new Map<string, VerbalClass>();
  for (const r of rows) {
    if (!isOralRow(r) && !oralPaperIds.has(r.paperId)) continue;
    // A locked paper has its verbal marks in; an oral-only paper says so itself (ORAL_PULLED); a mixed paper is counted from its marks.
    const isIn = verbalIn.get(r.paperId) ?? (r.tabulated || r.phase === "ORAL_PULLED");
    const cur = by.get(r.classId) ?? { classId: r.classId, className: r.className ?? "—", level: r.classLevel ?? 999, papers: 0, inCount: 0 };
    cur.papers += 1;
    if (isIn) cur.inCount += 1;
    by.set(r.classId, cur);
  }
  return [...by.values()].sort((a, b) => a.level - b.level || a.className.localeCompare(b.className));
}
