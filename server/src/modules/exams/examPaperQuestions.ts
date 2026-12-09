/**
 * Exam script checking MK-1 — the question list of a paper, derived live from its FINAL
 * question paper (`ExamPaperDraft`). Nothing is stored on `ExamPaper`: the link is resolved by
 * exam year + term + class level + subject, so a re-finalised draft is picked up with no
 * migration. When there is no usable draft (Arabic, Quran, not finalised, marks do not add up
 * to the paper's full marks) the list is EMPTY with a reason and the screen falls back to the
 * one-total-box entry that exists today.
 *
 * The two builders are PURE (no DB) so they can be tested without a database.
 */
import type { ExamTerm } from "@scd/shared";
import type { IExamPaperDraft } from "../exam-papers/models/ExamPaperDraft";

export interface PaperQuestion {
  /** The draft item key — what `ExamMark.parts[].key` refers to. */
  key: string;
  /** Printed number, e.g. "৫(ক)". A section with ONE live item shows just "৫". */
  label: string;
  maxMarks: number;
}

export type QuestionListReason =
  | "NO_DRAFT"
  | "NOT_FINAL"
  | "NO_WRITTEN_ITEMS"
  | "MARKS_UNKNOWN"
  | "SUM_MISMATCH"
  /** MK-6: an ARABIC paper — the list depends on the student (ask per student). */
  | "PER_STUDENT"
  /** MK-6: the student has no Arabic group (or an unknown one) — one total box. */
  | "NO_ARABIC_GROUP";

export interface QuestionList {
  questions: PaperQuestion[];
  /** Why `questions` is empty; null when it is not. */
  reason: QuestionListReason | null;
  /** The linked draft id (for the UI to open the paper), when one matched. */
  draftId: string | null;
  /** MK-6: the Arabic book / level a per-student list belongs to (absent for every other paper). */
  bookLabel?: string | null;
  /** MK-6: the scheme's own total, so a SUM_MISMATCH can say "list /40 vs paper /100". */
  listTotal?: number | null;
}

const BN_DIGITS = ["০", "১", "২", "৩", "৪", "৫", "৬", "৭", "৮", "৯"];
export const toBnDigits = (n: number): string =>
  String(n).replace(/\d/g, (d) => BN_DIGITS[Number(d)]);

/** ক খ গ ঘ ঙ চ ছ জ ঝ ঞ ট ঠ ড ঢ ণ ত থ দ ধ ন — the school's list-letter run. */
export const BN_ITEM_LETTERS = [
  "ক", "খ", "গ", "ঘ", "ঙ", "চ", "ছ", "জ", "ঝ", "ঞ", "ট", "ঠ", "ড", "ঢ", "ণ", "ত", "থ", "দ", "ধ", "ন",
];
const letterOf = (i: number): string => BN_ITEM_LETTERS[i] ?? String(i + 1);

/** English papers (ENG, and ENG2 = English 2nd paper) number questions 1(a), 1(b), 2 …. Display only:
 *  marks are stored by item `key`, never by label, so old entries are untouched. */
export const isEnglishSubject = (subject?: string | null): boolean => subject === "ENG" || subject === "ENG2";
const EN_LETTERS = "abcdefghijklmnopqrstuvwxyz";
export function questionLabel(seq: number, idx: number, single: boolean, subject?: string | null): string {
  if (isEnglishSubject(subject)) return single ? String(seq) : `${seq}(${EN_LETTERS[idx] ?? idx + 1})`;
  return single ? toBnDigits(seq) : `${toBnDigits(seq)}(${letterOf(idx)})`;
}

export interface DraftMatchKey {
  year: number;
  term: ExamTerm;
  classLevel: number;
  subject: string;
}

type DraftForMatch = Pick<IExamPaperDraft, "year" | "term" | "classLevel" | "subject" | "status">;

/** Pick the draft for a paper. Only a FINAL paper is the question paper that was printed;
 *  a draft in review is reported as NOT_FINAL rather than silently used. */
export function matchDraft<T extends DraftForMatch>(
  drafts: readonly T[],
  key: DraftMatchKey,
): { draft: T | null; reason: "NO_DRAFT" | "NOT_FINAL" | null } {
  const same = drafts.filter(
    (d) =>
      d.year === key.year &&
      d.term === key.term &&
      d.classLevel === key.classLevel &&
      d.subject === key.subject,
  );
  if (!same.length) return { draft: null, reason: "NO_DRAFT" };
  const final = same.find((d) => d.status === "FINAL");
  return final ? { draft: final, reason: null } : { draft: null, reason: "NOT_FINAL" };
}

type DraftForQuestions = Pick<IExamPaperDraft, "sections"> & { _id?: { toString(): string } };

/** The WRITTEN sections' live items in order, each with its own maximum. The sum must equal
 *  the paper's FINAL scale, else the list is refused (a choice-question section — "answer any
 *  5 of 7" — cannot be added up per item, so it falls back to the total box). */
export function buildQuestionList(draft: DraftForQuestions, paperFullMarks: number, subject?: string | null): QuestionList {
  const draftId = draft._id ? draft._id.toString() : null;
  const questions: PaperQuestion[] = [];
  let unknown = false;
  // Printed order: by section number, whatever order the editor stored them in.
  const ordered = [...draft.sections].sort((a, b) => a.seq - b.seq);
  for (const section of ordered) {
    if (section.kind !== "WRITTEN") continue;
    const live = section.items.filter((i) => !i.removed);
    live.forEach((item, idx) => {
      let max = item.marks ?? section.marksEach ?? null;
      if (max === null && live.length === 1) max = section.total;
      if (max === null || !Number.isFinite(max) || max < 0) {
        unknown = true;
        return;
      }
      questions.push({
        key: item.key,
        label: questionLabel(section.seq, idx, live.length === 1, subject),
        maxMarks: max,
      });
    });
  }
  if (unknown) return { questions: [], reason: "MARKS_UNKNOWN", draftId };
  if (!questions.length) return { questions: [], reason: "NO_WRITTEN_ITEMS", draftId };
  const sum = questions.reduce((s, q) => s + q.maxMarks, 0);
  if (sum !== paperFullMarks) return { questions: [], reason: "SUM_MISMATCH", draftId };
  return { questions, reason: null, draftId };
}

/** Owner ruling 30 Nov 2026: a mark may be a whole or a HALF mark (teachers deduct ½ for handwriting
 *  etc.) — any multiple of 0.5, even when the question's maximum is a whole number. */
export const isHalfStep = (n: number): boolean => Number.isFinite(n) && Number.isInteger(n * 2);
export const HALF_RULE_BN = "শুধু পূর্ণ বা আধা নম্বর (০.৫) দেওয়া যাবে";

export interface MarkPartInput {
  key: string;
  mark: number;
}

/** Validate typed per-question marks against the question list; returns their sum. EVERY question
 *  must be present exactly once (a partial list would silently under-count the script).
 *  Whole or half marks (multiples of 0.5), 0 ≤ mark ≤ the question's max, keys
 *  must be the paper's, no key twice. Throws `Error(messageBn)` — the caller wraps it. */
export function validateParts(parts: readonly MarkPartInput[], questions: readonly PaperQuestion[]): number {
  if (!questions.length) throw new Error("এই বিষয়পত্রের প্রশ্নভিত্তিক নম্বর নেই — মোট নম্বর দিন");
  const byKey = new Map(questions.map((q) => [q.key, q]));
  const seen = new Set<string>();
  let sum = 0;
  for (const p of parts) {
    const q = byKey.get(p.key);
    if (!q) throw new Error(`অজানা প্রশ্ন: ${p.key}`);
    if (seen.has(p.key)) throw new Error(`প্রশ্ন ${q.label} দুইবার দেওয়া হয়েছে`);
    seen.add(p.key);
    if (!isHalfStep(p.mark)) throw new Error(`প্রশ্ন ${q.label}: ${HALF_RULE_BN}`);
    if (p.mark < 0) throw new Error(`প্রশ্ন ${q.label}: নম্বর ঋণাত্মক হতে পারে না`);
    if (p.mark > q.maxMarks) {
      throw new Error(`প্রশ্ন ${q.label}: নম্বর ${toBnDigits(q.maxMarks)}-এর বেশি হতে পারে না`);
    }
    sum += p.mark;
  }
  if (seen.size !== questions.length) {
    throw new Error("সব প্রশ্নের নম্বর দিন — কিছু প্রশ্নের নম্বর বাদ পড়েছে");
  }
  return sum;
}

/** MK-2: what a question paper's WRITTEN sections add up to — the scale its scripts are marked
 *  out of (2026 scripts /100, Nursery BAN 90, ENG 85). Null when there is no written total. */
export function writtenTotal(draft: Pick<IExamPaperDraft, "sections">): number | null {
  let sum = 0;
  for (const s of draft.sections) {
    if (s.kind !== "WRITTEN") continue;
    if (!Number.isFinite(s.total) || s.total < 0) return null;
    sum += s.total;
  }
  return sum > 0 ? sum : null;
}

/** MK-2: the draft that sets a paper's scale — the FINAL one when there is one, else the most
 *  recently updated (any status: the scale is known long before the paper is finalised). */
export function pickDraftForScale<T extends Pick<IExamPaperDraft, "status"> & { updatedAt?: Date }>(
  drafts: readonly T[],
): T | null {
  if (!drafts.length) return null;
  const final = drafts.find((d) => d.status === "FINAL");
  if (final) return final;
  return [...drafts].sort((a, b) => (b.updatedAt?.getTime() ?? 0) - (a.updatedAt?.getTime() ?? 0))[0];
}
