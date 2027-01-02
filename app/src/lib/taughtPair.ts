/**
 * The section × subject a screen with both pickers should start on: one the caller teaches by their own
 * routine, so the page does not open on the server's "not your duty" refusal. Pure — no imports.
 */
export interface TaughtSlot {
  groupType: string;
  groupId: string;
  subject: string;
}

/** The first subject (in chip order) the routine gives the caller in this section; null = none. */
export function taughtSubject(sectionId: string, subjects: readonly string[], slots: readonly TaughtSlot[]): string | null {
  return subjects.find((s) => slots.some((x) => x.groupType === "section" && x.groupId === sectionId && x.subject === s)) ?? null;
}

/** The first section (in chip order) where the caller teaches one of its subjects; null = none. */
export function firstTaughtSection<T extends { id: string }>(
  sections: readonly T[],
  subjectsOf: (s: T) => readonly string[],
  slots: readonly TaughtSlot[],
): string | null {
  return sections.find((s) => taughtSubject(s.id, subjectsOf(s), slots) !== null)?.id ?? null;
}
