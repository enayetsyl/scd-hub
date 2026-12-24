/**
 * Q_COUNT may be "not given" (homework taken from a session plan, class-note auto-fill R3).
 * Not given still means there IS homework; only a stated 0 is a zeroed item.
 */
export const hasQuestions = (qCount: number | null | undefined): boolean => qCount == null || qCount > 0;
