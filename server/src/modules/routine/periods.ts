import { IPeriodGrid, IPeriodGridRevision } from "./models/PeriodGrid";
import { dayKeyInDhaka } from "../foundation/services/dayKey";

/**
 * Get the periods for a grid on a specific date, taking into account revisions.
 * Returns the newest revision with effectiveFrom <= date, or the base periods if no revisions.
 */
export function periodsOn(grid: IPeriodGrid, date: Date): IGridPeriod[] {
  // Convert to Dhaka day key for comparison (same as existing helpers)
  const dateKey = dayKeyInDhaka(date);
  
  // Find the newest revision that is effective on or before the date
  const applicableRevision = grid.revisions
    .filter(revision => dayKeyInDhaka(revision.effectiveFrom) <= dateKey)
    .sort((a, b) => dayKeyInDhaka(b.effectiveFrom) - dayKeyInDhaka(a.effectiveFrom))[0];
  
  return applicableRevision?.periods ?? grid.periods;
}