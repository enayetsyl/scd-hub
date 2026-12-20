/**
 * Pure helpers for the "খাতা দেখা ও নম্বর" (Checking & marks) area: which tabs a person sees, where an
 * old route lands, and the class / subject chips of the Give out scripts form. No React, no urql —
 * the server tests load this file directly (see examChecking.test.ts).
 */
import type { ScriptBoardRowT } from "../graphql/examScriptBatches";

export type CheckTab = "overview" | "scripts" | "checks" | "results" | "setup";

export const CHECK_TABS: CheckTab[] = ["overview", "scripts", "checks", "results", "setup"];

export interface CheckingAccess {
  /** May open the area at all: the coordinator (assign) or a read-only supervisor. */
  area: boolean;
  /** May press the buttons (give out, remind, take back, receive). A supervisor may not. */
  act: boolean;
  tabs: CheckTab[];
}

/**
 * Owner rulings 20 Dec 2026 (10.3, 10d): Principal / Office (hold `exam_results:assign`) and a supervisor
 * (`exam_results:supervise`, read-only) see the area; plain teachers do not (they keep আমার খাতা). The Results
 * tab is for the Principal and Office only.
 */
export function checkingAccess(can: (perm: string) => boolean): CheckingAccess {
  const act = can("exam_results:assign");
  const area = act || can("exam_results:supervise");
  if (!area) return { area: false, act: false, tabs: [] };
  const results = act || can("exam_results:publish");
  return { area: true, act, tabs: CHECK_TABS.filter((t) => t !== "results" || results) };
}

/** The tab a (possibly stale or forbidden) request lands on. */
export function resolveTab(requested: string | null | undefined, access: CheckingAccess): CheckTab {
  return access.tabs.find((t) => t === requested) ?? access.tabs[0] ?? "overview";
}

/** Old route name → the tab it now opens. */
export const OLD_ROUTE_TAB: Record<string, CheckTab> = {
  ExamHome: "overview",
  ExamScriptBoard: "scripts",
  ExamScriptBatches: "scripts",
  ExamPaperDuties: "setup",
};

/** Scripts at the Office that can be given out in the paper's next round (what the chips count). */
export function waitingScripts(row: ScriptBoardRowT): number {
  if (row.tabulated || row.nextRound == null) return 0;
  const r1 = row.rounds.find((r) => r.round === 1);
  const r2 = row.rounds.find((r) => r.round === 2);
  if (row.nextRound === 1) return r1?.notGivenOut ?? 0;
  if (row.nextRound === 2) return Math.max(0, (r1?.handedIn ?? 0) - (r2?.assigned ?? 0));
  return 0;
}

export interface ClassChip {
  classId: string;
  label: string;
  count: number;
}

/** Classes with scripts waiting (plus `keepClassId`, so a paper opened from elsewhere stays picked), in class order. */
export function classChipsOf(rows: ScriptBoardRowT[], keepClassId?: string | null): ClassChip[] {
  const by = new Map<string, { label: string; level: number; count: number }>();
  for (const r of rows) {
    const n = waitingScripts(r);
    if (n <= 0 && r.classId !== keepClassId) continue;
    const cur = by.get(r.classId) ?? { label: r.className ?? "—", level: r.classLevel ?? 999, count: 0 };
    cur.count += n;
    by.set(r.classId, cur);
  }
  return [...by.entries()]
    .sort((a, b) => a[1].level - b[1].level || a[1].label.localeCompare(b[1].label))
    .map(([classId, v]) => ({ classId, label: v.label, count: v.count }));
}

/** That class's papers with scripts waiting (plus `keepPaperId`). */
export function subjectRowsOf(rows: ScriptBoardRowT[], classId: string | null, keepPaperId?: string | null): ScriptBoardRowT[] {
  if (!classId) return [];
  return rows
    .filter((r) => r.classId === classId && (waitingScripts(r) > 0 || r.paperId === keepPaperId))
    .sort((a, b) => a.subject.localeCompare(b.subject));
}

/** "Class 3 · English" — the class is printed on every paper name. */
export const paperTitle = (className: string | null | undefined, subject: string): string =>
  className ? `${className} · ${subject}` : subject;

/** Pass mark of a grade scale: the lowest percent that still earns a point (33 for the default scale). */
export function passMarkOf(bands: Array<{ point: number; minPercent: number }>): number | null {
  const passing = bands.filter((b) => b.point > 0).map((b) => b.minPercent);
  return passing.length ? Math.min(...passing) : null;
}

export interface NoScriptDuty {
  paperId: string;
  role: "CHECKER" | "RECHECKER";
}

/**
 * "খাতা ছাড়া নম্বর": the papers where this teacher is checker / rechecker but holds no script bundle for
 * it (and the paper is not locked) — their marks are entered on the old totals / recheck screens.
 */
export function marksWithoutScripts(
  duties: Array<{ paperId: string | null; role: string }>,
  bundlePaperIds: ReadonlySet<string>,
  papers: Array<{ id: string; tabulatedAt?: string | null }>,
): NoScriptDuty[] {
  const open = new Set(papers.filter((p) => !p.tabulatedAt).map((p) => p.id));
  const seen = new Set<string>();
  const out: NoScriptDuty[] = [];
  for (const d of duties) {
    if (!d.paperId || (d.role !== "CHECKER" && d.role !== "RECHECKER")) continue;
    if (bundlePaperIds.has(d.paperId) || !open.has(d.paperId)) continue;
    const key = `${d.paperId}|${d.role}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ paperId: d.paperId, role: d.role });
  }
  return out;
}
