/**
 * Period times that depend on the date: a PeriodGrid may carry dated `revisions`, so a
 * school-day change (e.g. 3 January 2027) does not rewrite the times of earlier dates.
 * Pure. Days are compared as Asia/Dhaka "YYYY-MM-DD" keys.
 */
import { dhakaDayKey } from "../../lib/dhakaDay";
import type { IGridPeriod, IPeriodGrid, IPeriodGridRevision } from "./models/PeriodGrid";

/** A grid as read with `.lean()`: records saved before revisions existed have no field. */
type DatedGrid = Pick<IPeriodGrid, "periods" | "revisions">;

/** The newest revision in force on `date`, or undefined (= the base periods apply). */
export function revisionOn(grid: DatedGrid, date: Date): IPeriodGridRevision | undefined {
  const day = dhakaDayKey(date);
  let best: IPeriodGridRevision | undefined;
  let bestKey = "";
  for (const r of grid.revisions ?? []) {
    const key = dhakaDayKey(new Date(r.effectiveFrom));
    if (key <= day && key > bestKey) {
      best = r;
      bestKey = key;
    }
  }
  return best;
}

/** The periods of `grid` in force on `date`. */
export function periodsOn(grid: DatedGrid, date: Date): IGridPeriod[] {
  return revisionOn(grid, date)?.periods ?? grid.periods;
}
