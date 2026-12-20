/**
 * Pure helpers for the Paper page of "খাতা দেখা ও নম্বর" (exam UX job B, research 4.7): the timeline of the check
 * rounds and each student's 2nd-check state. No React, no urql, no labels.
 */
import type { CheckDifferenceT, ScriptBatchT } from "../graphql/examScriptBatches";

export interface RoundTimeline {
  round: number;
  teachers: string[];
  /** Students in this round's bundles (a student in two bundles counts once). */
  students: number;
  /** Students whose check is saved. */
  saved: number;
  givenAt: string | null;
  /** The last hand-in of a bundle of this round, once every bundle is in. */
  handedInAt: string | null;
  /** The last return of scripts to the Office, once every bundle is back. */
  backAt: string | null;
}

const live = (b: ScriptBatchT): boolean => b.status !== "CANCELLED";
const maxIso = (xs: Array<string | null>): string | null => xs.reduce<string | null>((m, x) => (x && (!m || x > m) ? x : m), null);
const minIso = (xs: Array<string | null>): string | null => xs.reduce<string | null>((m, x) => (x && (!m || x < m) ? x : m), null);

/** One entry per check round that has a live bundle, in round order. */
export function timelineOf(batches: ScriptBatchT[]): RoundTimeline[] {
  const rounds = [...new Set(batches.filter(live).map((b) => b.round))].sort((a, b) => a - b);
  return rounds.map((round) => {
    const bs = batches.filter((b) => live(b) && b.round === round);
    const allIn = bs.every((b) => !!b.submittedAt);
    const allBack = bs.every((b) => !!b.returnedAt);
    return {
      round,
      teachers: [...new Set(bs.map((b) => b.teacherName).filter((n): n is string => !!n))],
      students: new Set(bs.flatMap((b) => b.students.map((s) => s.id))).size,
      saved: new Set(bs.flatMap((b) => b.students.filter((s) => s.saved).map((s) => s.id))).size,
      givenAt: minIso(bs.map((b) => b.issuedAt)),
      handedInAt: allIn ? maxIso(bs.map((b) => b.submittedAt)) : null,
      backAt: allBack ? maxIso(bs.map((b) => b.returnedAt)) : null,
    };
  });
}

export type StudentCheckState = "MISMATCH" | "SETTLED" | "AGREED" | "CHECKING" | "NOT_CHECKED";

/**
 * A student's 2nd-check state: open mismatches first; then settled ones; else agreed once a later-round bundle holding
 * the student is handed in, "checking" while it is still out, and "not checked" when no later round holds them.
 */
export function studentCheckState(studentId: string, batches: ScriptBatchT[], diffs: CheckDifferenceT[]): { state: StudentCheckState; open: number } {
  const mine = diffs.filter((d) => d.studentId === studentId);
  const open = mine.filter((d) => d.open).length;
  if (open > 0) return { state: "MISMATCH", open };
  if (mine.length > 0) return { state: "SETTLED", open: 0 };
  const later = batches.filter((b) => live(b) && b.round >= 2 && b.students.some((s) => s.id === studentId));
  if (later.length === 0) return { state: "NOT_CHECKED", open: 0 };
  return { state: later.some((b) => !!b.submittedAt) ? "AGREED" : "CHECKING", open: 0 };
}
