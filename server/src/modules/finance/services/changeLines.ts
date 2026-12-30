/**
 * The lines of a change request's approval card: every field asked for, "now → after" where there is a
 * present value. App only; push and notice text never carry them.
 */
export const NONE = "নেই";
export const taka = (n: number): string => `৳${n.toLocaleString("en-IN")}`;
export const label = (map: Record<string, string>, key: string): string => map[key] ?? key;
export const line = (name: string, value: string | number | null | undefined): string => `${name}: ${value === null || value === undefined || value === "" ? NONE : value}`;
/** The first `max` names, then how many more. */
export function someNames(names: string[], max = 5): string {
  const rest = names.length - max;
  return [...names.slice(0, max), ...(rest > 0 ? [`আরও ${rest.toLocaleString("bn-BD")} জন`] : [])].join(", ");
}
export const change = (name: string, now: string | null | undefined, after: string | null | undefined): string =>
  `${name}: ${now || NONE} → ${after || NONE}`;
