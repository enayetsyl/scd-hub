/**
 * Pure view helpers for the exam paper tracker (18 Dec 2026): the phase chip, the holder line and the
 * "problems" filter. Shared by the board screen and the Exam home card so both say the same thing.
 */
import type { ScriptBoardRowT, ScriptBoardBatchT } from "../graphql/examScriptBatches";
import { STR, bnNum } from "./labels";

export type PhaseTone = "ok" | "warn" | "danger" | "muted" | "info";

const phaseLabels = (): Record<string, string> => ({
  NOT_GIVEN: STR.sbpNotGiven,
  R1_CHECKING: STR.sbpR1,
  R2_CHECKING: STR.sbpR2,
  R3_CHECKING: STR.sbpR3,
  DIFFERENCES_OPEN: STR.sbpDiff,
  SCRIPTS_BACK_DUE: STR.sbpBack,
  AWAITING_NEXT: STR.sbpNext,
  REST_NOT_GIVEN: STR.sbpRest,
  BLOCKED: STR.sbpBlocked,
  READY: STR.sbpReady,
  TABULATED: STR.sbpTab,
  ORAL_NOT_PULLED: STR.sbpOralNot,
  ORAL_PULLED: STR.sbpOralDone,
});

const PHASE_TONE: Record<string, PhaseTone> = {
  NOT_GIVEN: "muted",
  R1_CHECKING: "info",
  R2_CHECKING: "info",
  R3_CHECKING: "info",
  DIFFERENCES_OPEN: "danger",
  SCRIPTS_BACK_DUE: "warn",
  AWAITING_NEXT: "warn",
  REST_NOT_GIVEN: "warn",
  BLOCKED: "danger",
  READY: "ok",
  TABULATED: "ok",
  ORAL_NOT_PULLED: "warn",
  ORAL_PULLED: "ok",
};

export const phaseLabel = (phase: string): string => phaseLabels()[phase] ?? phase;
export const phaseTone = (phase: string): PhaseTone => PHASE_TONE[phase] ?? "muted";

const leftLabels = (): Record<string, string> => ({
  ACCEPT: STR.sblAccept,
  ENTER_MARKS: STR.sblEnter,
  CHECK: STR.sblCheck,
  HAND_IN: STR.sblHandIn,
  RETURN_SCRIPTS: STR.sblReturn,
  RECEIVE: STR.sblReceive,
});
export const leftLabel = (left: string | null): string => (left ? leftLabels()[left] ?? left : "");

export const roundShort = (r: number): string => (r === 1 ? STR.sbdR1 : r === 2 ? STR.sbdR2 : STR.sbdR3);

/** A bundle held MORE than this many days counts as late (owner 20 Dec 2026: more than 2 days). */
export const LATE_DAYS = 2;

/** "১ম: করিম ১২/১৫" — one batch's holder and progress. */
export function holderText(b: ScriptBoardBatchT): string {
  const who = b.teacherName ?? "—";
  const done = b.stage === "BACK" ? " ✔" : "";
  return `${roundShort(b.round)}: ${who}${done} ${bnNum(b.saved)}/${bnNum(b.students)}`;
}

/** Batches still with a teacher (not back at Office, and not waiting on Office's receive). */
export const heldBatches = (row: ScriptBoardRowT): ScriptBoardBatchT[] =>
  row.batches.filter((b) => b.left !== null && b.left !== "RECEIVE");

/** Closed-card lines: one per batch, oldest round first (১ম, ২য়, ৩য়) — finished rounds stay beside the ones still out. */
export const cardBatches = (row: ScriptBoardRowT): ScriptBoardBatchT[] =>
  [...row.batches].sort((a, b) => a.round - b.round);

/** The one-line "এখন: ২য় দেখা — রহিম" for a paper (phase + the names of who holds it). */
export function nowLine(row: ScriptBoardRowT): string {
  const names = [...new Set(heldBatches(row).map((b) => b.teacherName).filter((n): n is string => !!n))];
  const base = `${STR.sbdNow}: ${phaseLabel(row.phase)}`;
  return names.length ? `${base} — ${names.join(", ")}` : base;
}

export type ProblemKind = "DIFFERENCES" | "CUSTODY" | "BLOCKED" | "RECEIVE" | "LATE";

/** Why a paper is on the "সমস্যা" tab (empty = no problem). */
export function problemsOf(row: ScriptBoardRowT): ProblemKind[] {
  if (row.tabulated) return [];
  const out: ProblemKind[] = [];
  if (row.openDifferences > 0) out.push("DIFFERENCES");
  if (row.custodyIssues > 0) out.push("CUSTODY");
  if (row.phase === "BLOCKED") out.push("BLOCKED");
  if (row.batches.some((b) => b.left === "RECEIVE")) out.push("RECEIVE");
  if (heldBatches(row).some((b) => b.daysHeld > LATE_DAYS)) out.push("LATE");
  return out;
}

/** Search by class name or subject (as shown). */
export function matchesSearch(row: ScriptBoardRowT, q: string, subjectName: (r: ScriptBoardRowT) => string): boolean {
  const needle = q.trim().toLowerCase();
  if (!needle) return true;
  return `${row.className ?? ""} ${subjectName(row)} ${row.subject}`.toLowerCase().includes(needle);
}
