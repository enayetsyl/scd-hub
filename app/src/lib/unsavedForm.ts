/**
 * Unsaved input of an open form, so a menu entry that goes back to the list can ask first.
 * PURE module (no React / React Native import) so the server suite can unit-test it.
 */
const open = new Set<() => boolean>();

/** A form registers its "is anything unsaved?" check while it is mounted; returns the un-register. */
export function registerUnsavedForm(isDirty: () => boolean): () => void {
  open.add(isDirty);
  return () => {
    open.delete(isDirty);
  };
}

/** Runs `leave` at once when nothing is unsaved, else only after `ask` resolves true. */
export async function leaveUnlessKept(ask: () => Promise<boolean>, leave: () => void): Promise<void> {
  if ([...open].some((isDirty) => isDirty()) && !(await ask())) return;
  leave();
}

/** What a teacher can type or pick on the Declare-homework form. */
export interface HomeworkFormInput {
  description: string;
  timeDecl: string;
  qCount: string;
  poolRef: string;
  revItem: boolean;
  fileIds: string[];
  /** Sorted. */
  topics: string[];
  /** The teacher changed the question sheet (a loaded draft alone does not count). */
  sheetTouched: boolean;
  /** Own question / free line typed but not yet added. */
  pendingText: boolean;
}

export const homeworkFormDirty = (start: HomeworkFormInput, now: HomeworkFormInput): boolean =>
  (Object.keys(now) as (keyof HomeworkFormInput)[]).some((k) => JSON.stringify(start[k]) !== JSON.stringify(now[k]));

/** The form's screen was navigated to again: the same press just updates it, a new one asks before replacing it. */
export async function takeNewParams(samePress: boolean, ask: () => Promise<boolean>, show: () => void): Promise<void> {
  if (samePress) show();
  else await leaveUnlessKept(ask, show);
}
