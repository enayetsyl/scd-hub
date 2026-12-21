/**
 * Second/third-check totals (MK-4): the student's first-check total, the checker's own total and the
 * difference. Pure arithmetic, no UI. When a case cannot be computed the answer is "unknown" (null) —
 * a screen shows nothing rather than a wrong number.
 *
 * Rules
 *  - PRESENT in the first check: first = rawMark. Own total = first with every ✗ question replaced by the
 *    checker's correct mark, i.e. first + Σ(correct − first figure of that question). A ✗ with no valid
 *    half-mark number yet, or with no first-check figure, makes the own total unknown (first is still shown).
 *    No ✗ → own = first, diff = 0 ("no difference"). This also covers total-only papers (one `__total` target).
 *  - ABSENT in the first check: kind "absent". If the checker says that was wrong and every question has a
 *    valid mark, own = their sum and there is NO difference.
 *  - No first-check mark at all: null.
 */
export interface CheckItemIn { key: string; ok: boolean; mark: number | string | null | undefined }

export interface CheckTotalsInput {
  status: string | null;
  rawMark: number | null;
  figures: Array<{ key: string; mark: number }>;
  /** Keys of the questions this student is checked on. */
  targetKeys: string[];
  /** The checker's tick / cross per key (live from the screen, or saved). */
  items: CheckItemIn[];
  /** ABSENT students only: true = the absence was right; false = they sat; null = not answered. */
  absentOk: boolean | null;
}

export interface CheckTotals {
  kind: "present" | "absent";
  /** First-check total (null for an absent student). */
  first: number | null;
  /** The checker's own total; null when it cannot be computed. */
  mine: number | null;
  /** mine − first, signed; null for absent students or when unknown. */
  diff: number | null;
}

const r2 = (n: number): number => Math.round(n * 100) / 100;
const isHalf = (n: number): boolean => Number.isFinite(n) && n >= 0 && Number.isInteger(n * 2);
const num = (v: number | string | null | undefined): number =>
  typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN;

export function computeCheckTotals(inp: CheckTotalsInput): CheckTotals | null {
  if (inp.status === "ABSENT") {
    if (inp.absentOk !== false) return { kind: "absent", first: null, mine: null, diff: null };
    let sum = 0;
    for (const k of inp.targetKeys) {
      const it = inp.items.find((i) => i.key === k);
      const n = it ? num(it.mark) : NaN;
      if (!isHalf(n)) return { kind: "absent", first: null, mine: null, diff: null };
      sum += n;
    }
    return { kind: "absent", first: null, mine: inp.targetKeys.length ? r2(sum) : null, diff: null };
  }
  if (inp.status !== "PRESENT" || inp.rawMark === null || !Number.isFinite(inp.rawMark)) return null;
  const first = inp.rawMark;
  let delta = 0;
  for (const k of inp.targetKeys) {
    const it = inp.items.find((i) => i.key === k);
    if (!it || it.ok) continue;
    const n = num(it.mark);
    const fig = inp.figures.find((f) => f.key === k)?.mark;
    if (!isHalf(n) || fig === undefined) return { kind: "present", first, mine: null, diff: null };
    delta += n - fig;
  }
  return { kind: "present", first, mine: r2(first + delta), diff: r2(delta) };
}

/** "+২" / "-১.৫" given a localized-digit function; "০" is never signed. */
export function signedDiff(d: number, fmt: (n: number) => string): string {
  return d > 0 ? `+${fmt(d)}` : d < 0 ? `-${fmt(Math.abs(d))}` : fmt(0);
}
