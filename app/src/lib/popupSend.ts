/**
 * Sending from a pop-up: the time limit, what the answer means for the sheet, and when an
 * answer is already final. Pure (no React), so jest covers it from the server package.
 */
import type { PopupShowT } from "../graphql/popupNotice";

/** Neither urql nor React Native's fetch gives up on a hung network, so the sheet does. */
export const SEND_TIMEOUT_MS = 15_000;

export type Limited<T> = { done: true; value: T } | { done: false };

/**
 * Wait for `work` at most `ms`. `done: false` = gave up (or it threw). A value that arrives
 * after giving up goes to `onLate`: the request was not cancelled and may still have worked.
 */
export function withTimeLimit<T>(work: Promise<T>, onLate: (value: T) => void, ms = SEND_TIMEOUT_MS): Promise<Limited<T>> {
  return new Promise((resolve) => {
    let gaveUp = false;
    const timer = setTimeout(() => {
      gaveUp = true;
      resolve({ done: false });
    }, ms);
    work.then(
      (value) => {
        clearTimeout(timer);
        if (gaveUp) onLate(value);
        else resolve({ done: true, value });
      },
      () => {
        clearTimeout(timer);
        resolve({ done: false });
      },
    );
  });
}

export interface SendResult {
  error: string | null;
  /** The comment the server holds after this send; left out when it did not say. */
  savedText?: string | null;
}

/**
 * What the sheet does with the result of an answer:
 *   close     it is recorded as typed (or there was no comment box at all)
 *   notSaved  the server kept another comment: say so, keep the text, offer to close
 *   keep      stay as is (a failure; or a late success while a newer, still allowed, text waits)
 */
export function afterSend(a: {
  result: SendResult;
  /** undefined = a button without the comment box. */
  sentText?: string;
  /** The box's text now — it can differ from `sentText` only when the result came late. */
  typedNow?: string;
  late: boolean;
  canChange: boolean;
}): "close" | "notSaved" | "keep" {
  if (a.result.error) return "keep";
  if (a.sentText === undefined || a.result.savedText === undefined) return "close";
  const saved = (a.result.savedText ?? "").trim();
  if ((a.typedNow ?? a.sentText).trim() === saved) return "close";
  return a.late && a.canChange ? "keep" : "notSaved";
}

/**
 * A comment-box pop-up that comes back (window repeat) after an answer that may not be
 * changed: the answer and comment are shown read-only and it closes like an ordinary one.
 */
export function answerIsFinal(show: PopupShowT, reread: boolean): boolean {
  if (reread || show.perChild || !show.choiceId || show.canChangeAnswer) return false;
  if (!show.actions.some((a) => a.needsText)) return false;
  return show.actions.some((a) => a.id === show.choiceId && a.kind === "CHOICE");
}

export interface CommentStep<A> {
  comment: A | null;
  drafts: Record<string, string>;
}

/** Back / ✕ / Android Back on the comment step: to the buttons, typed text kept. Not while sending. */
export function stepBack<A>(s: CommentStep<A>, busy: boolean): CommentStep<A> {
  return busy ? s : { comment: null, drafts: s.drafts };
}
