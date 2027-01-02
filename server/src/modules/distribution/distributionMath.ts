/** Pure distribution arithmetic. No database. */
import type { DistributionCell } from "./types";

type Numbers = Record<string, number>;
const own = (o: Numbers | null | undefined, k: string): boolean => !!o && Object.prototype.hasOwnProperty.call(o, k);

/** The child's exception, else the number of the child's current section, else 0. */
export function plannedOf(itemKey: string, numbers: Numbers | null | undefined, overrides: Numbers | null | undefined): number {
  if (own(overrides, itemKey)) return overrides![itemKey];
  return own(numbers, itemKey) ? numbers![itemKey] : 0;
}

export function cellOf(
  itemKey: string,
  numbers: Numbers | null | undefined,
  rec: { overrides?: Numbers | null; given?: Numbers | null } | null | undefined,
): DistributionCell {
  const planned = plannedOf(itemKey, numbers, rec?.overrides);
  const given = own(rec?.given, itemKey) ? rec!.given![itemKey] : 0;
  return { itemKey, planned, given, missing: Math.max(0, planned - given), exception: own(rec?.overrides, itemKey) };
}

/** School IDs in numeric order ("9" before "10"). */
export function compareSchoolId(a: string, b: string): number {
  return a.localeCompare(b, "en", { numeric: true });
}
