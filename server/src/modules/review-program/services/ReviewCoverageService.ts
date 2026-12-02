/**
 * ReviewCoverageService - "বই অনুযায়ী পর্যালোচনা" (owner, 2 Dec 2026, .claude/plans/review-rotation.md,
 * Slice B): for every book, how much of each chapter's plans and questions is reviewed, in review, or
 * not started - so the Principal and reviewers can see what is done and what is still needed.
 *
 * Built from TWO bulk reads (every current plan/question artifact, every non-cancelled round), joined
 * in memory - never a query per chapter. Item rules (per current artifact):
 *   reviewed   = reviewStatus is not draft, OR the item's LATEST round carries a verdict
 *                (many approved plans stay `draft`; the verdict is what counts);
 *   inReview   = draft whose latest round is still open (assigned);
 *   notStarted = anything else.
 * Plans join to rounds by `planThreadKeyOf` (address + session), questions by the payload qid.
 *
 * Operational plane: an aggregate of the school's own content plus staff names. No student data and
 * no corpus path (ADR-005).
 */
import { PLAN_DOC_TYPES, ROSTER_CLASS_LABELS_BN, subjectLabel } from "@scd/shared";
import type { RosterClassLevel } from "@scd/shared";
import { bnNum } from "../../../lib/bnNum";
import { ContentArtifact } from "../../content/models/ContentArtifact";
import { ReviewAssignment } from "../../content/models/ReviewAssignment";
import { planThreadKeyOf } from "../../content/services/ReviewService";
import { QUESTION_DOC_TYPE } from "../../questions/services/QuestionReviewService";
import { ReviewProgram } from "../models/ReviewProgram";
import { namesOf } from "./ReviewProgramService";
import { settingsOf } from "./ReviewMoreService";

const PLAN_TYPES = PLAN_DOC_TYPES as readonly string[];

export type CoverageState = "DONE" | "IN_REVIEW" | "PARTLY" | "NOT_STARTED";

export interface CoverageCounts {
  total: number;
  reviewed: number;
  inReview: number;
  notStarted: number;
}

export interface CoverageChapter {
  number: string;
  /** 0-based index in the book's chapter order. */
  position: number;
  /** Rotation round (1-based), or null when rotation is off. */
  round: number | null;
  plans: CoverageCounts;
  /** D-#1710: the two kinds of plan, split (plans = their sum). */
  chapterPlans: CoverageCounts;
  sessionPlans: CoverageCounts;
  questions: CoverageCounts;
  state: CoverageState;
  reviewerNames: string[];
}

export interface CoverageChapterStates {
  done: number;
  inReview: number;
  partly: number;
  notStarted: number;
}

export interface CoverageBook {
  key: string;
  subject: string;
  classLevel: number;
  anchorWord: string;
  labelBn: string;
  plans: CoverageCounts;
  chapterPlans: CoverageCounts;
  sessionPlans: CoverageCounts;
  questions: CoverageCounts;
  chapterStates: CoverageChapterStates;
  chapters: CoverageChapter[];
}

export interface ReviewCoverage {
  rotationChapters: number;
  /** Lowest round that still has a chapter nobody has finished or holds, or null (rotation off / nothing left). */
  currentRound: number | null;
  books: CoverageBook[];
  chapterStates: CoverageChapterStates;
  plans: CoverageCounts;
  chapterPlans: CoverageCounts;
  sessionPlans: CoverageCounts;
  questions: CoverageCounts;
}

const zero = (): CoverageCounts => ({ total: 0, reviewed: 0, inReview: 0, notStarted: 0 });
const addInto = (a: CoverageCounts, b: CoverageCounts): void => {
  a.total += b.total; a.reviewed += b.reviewed; a.inReview += b.inReview; a.notStarted += b.notStarted;
};

/** Pure: the chapter state from its two halves' counts. */
export function chapterStateOf(plans: CoverageCounts, questions: CoverageCounts): CoverageState {
  const total = plans.total + questions.total;
  const reviewed = plans.reviewed + questions.reviewed;
  const inReview = plans.inReview + questions.inReview;
  if (total > 0 && reviewed === total) return "DONE";
  if (inReview > 0) return "IN_REVIEW";
  if (reviewed > 0) return "PARTLY";
  return "NOT_STARTED";
}

const classLabelBn = (level: number): string =>
  ROSTER_CLASS_LABELS_BN[level as RosterClassLevel] ?? `শ্রেণি ${bnNum(level)}`;

interface RawArt {
  docType: string;
  subject: string;
  classLevel: number;
  address?: { anchorWord?: string; number?: number | string };
  reviewStatus?: string;
  envelopeJson?: { payload?: { qid?: string; session_plan?: { period_index?: number } } };
}

interface RawRound {
  docType: string;
  subject: string;
  classLevel: number;
  anchorWord: string;
  addressNumber: string;
  sessionIndex?: number | null;
  qid?: string;
  roundNumber: number;
  status: string;
  verdict?: string | null;
  reviewerId: { toString(): string };
}

const planKey = (docType: string, subject: string, classLevel: number, anchorWord: string, num: string, session: number | null | undefined): string =>
  `P|${docType}|${subject}|${classLevel}|${anchorWord}|${num}|${session ?? ""}`;

export async function reviewCoverage(): Promise<ReviewCoverage> {
  const [program, arts, rounds] = await Promise.all([
    ReviewProgram.findOne({}).sort({ createdAt: -1 }).lean(),
    ContentArtifact.find({ docType: { $in: [...PLAN_TYPES, QUESTION_DOC_TYPE] }, current: true, retiredAt: null })
      .select({
        docType: 1, subject: 1, classLevel: 1, "address.anchorWord": 1, "address.number": 1, reviewStatus: 1,
        "envelopeJson.payload.qid": 1, "envelopeJson.payload.session_plan.period_index": 1,
      })
      .lean() as unknown as Promise<RawArt[]>,
    ReviewAssignment.find({ status: { $ne: "cancelled" } })
      .select({ docType: 1, subject: 1, classLevel: 1, anchorWord: 1, addressNumber: 1, sessionIndex: 1, qid: 1, roundNumber: 1, status: 1, verdict: 1, reviewerId: 1 })
      .lean() as unknown as Promise<RawRound[]>,
  ]);
  const rotationChapters = settingsOf(program as unknown as Parameters<typeof settingsOf>[0]).rotationChapters;

  // The LATEST round of every thread.
  const latest = new Map<string, RawRound>();
  for (const r of rounds) {
    const k = r.docType === QUESTION_DOC_TYPE
      ? (r.qid ? `Q|${r.qid}` : null)
      : planKey(r.docType, r.subject, r.classLevel, r.anchorWord, r.addressNumber, r.sessionIndex);
    if (!k) continue;
    const cur = latest.get(k);
    if (!cur || r.roundNumber > cur.roundNumber) latest.set(k, r);
  }

  // Books come from the plans; a question joins its plan book (same anchor word, or the only book of that subject+class).
  const bookKeyOf = (subject: string, classLevel: number, anchorWord: string): string => `${subject}|${classLevel}|${anchorWord}`;
  const planBooks = new Map<string, { subject: string; classLevel: number; anchorWord: string }>();
  const anchorsBySubjectClass = new Map<string, Set<string>>();
  for (const a of arts) {
    const anchorWord = a.address?.anchorWord ?? "";
    if (!anchorWord || a.docType === QUESTION_DOC_TYPE) continue;
    planBooks.set(bookKeyOf(a.subject, a.classLevel, anchorWord), { subject: a.subject, classLevel: a.classLevel, anchorWord });
    const sc = `${a.subject}|${a.classLevel}`;
    if (!anchorsBySubjectClass.has(sc)) anchorsBySubjectClass.set(sc, new Set());
    anchorsBySubjectClass.get(sc)!.add(anchorWord);
  }

  type Acc = { plans: CoverageCounts; chapterPlans: CoverageCounts; sessionPlans: CoverageCounts; questions: CoverageCounts; reviewerIds: Set<string> };
  const bookAcc = new Map<string, { meta: { subject: string; classLevel: number; anchorWord: string }; chapters: Map<string, Acc> }>();
  const reviewerIds = new Set<string>();

  for (const a of arts) {
    const isQ = a.docType === QUESTION_DOC_TYPE;
    const rawAnchor = a.address?.anchorWord ?? "";
    const num = String(a.address?.number ?? "").trim();
    if (num === "") continue;
    let anchorWord = rawAnchor;
    if (isQ) {
      const sc = anchorsBySubjectClass.get(`${a.subject}|${a.classLevel}`);
      if (!(rawAnchor && planBooks.has(bookKeyOf(a.subject, a.classLevel, rawAnchor)))) {
        if (sc && sc.size === 1) anchorWord = [...sc][0];
        else if (!rawAnchor) continue;
      }
    } else if (!rawAnchor) continue;

    // The item's thread key and its state.
    let key: string | null;
    if (isQ) {
      const qid = a.envelopeJson?.payload?.qid;
      key = typeof qid === "string" && qid.trim() !== "" ? `Q|${qid.trim()}` : null;
    } else {
      const tk = planThreadKeyOf(a as unknown as Parameters<typeof planThreadKeyOf>[0]);
      key = planKey(tk.docType, tk.subject, tk.classLevel, tk.anchorWord, tk.addressNumber, tk.sessionIndex);
    }
    const round = key ? latest.get(key) : undefined;
    const draft = (a.reviewStatus ?? "draft") === "draft";
    let st: "reviewed" | "inReview" | "notStarted";
    if (!draft || (round && round.verdict)) st = "reviewed";
    else if (round && round.status === "assigned") st = "inReview";
    else st = "notStarted";

    const bk = bookKeyOf(a.subject, a.classLevel, anchorWord);
    let book = bookAcc.get(bk);
    if (!book) { book = { meta: { subject: a.subject, classLevel: a.classLevel, anchorWord }, chapters: new Map() }; bookAcc.set(bk, book); }
    let ch = book.chapters.get(num);
    if (!ch) { ch = { plans: zero(), chapterPlans: zero(), sessionPlans: zero(), questions: zero(), reviewerIds: new Set() }; book.chapters.set(num, ch); }
    const half = isQ ? ch.questions : ch.plans;
    half.total += 1;
    half[st] += 1;
    if (!isQ) {
      const kind = a.docType === "session_plan" ? ch.sessionPlans : ch.chapterPlans;
      kind.total += 1;
      kind[st] += 1;
    }
    if (st === "inReview" && round) { const id = round.reviewerId.toString(); ch.reviewerIds.add(id); reviewerIds.add(id); }
  }

  const names = await namesOf([...reviewerIds]);
  const numOf = (s: string): number => (Number.isFinite(Number(s)) ? Number(s) : Number.MAX_SAFE_INTEGER);

  const books: CoverageBook[] = [];
  const total = { chapterStates: { done: 0, inReview: 0, partly: 0, notStarted: 0 } as CoverageChapterStates, plans: zero(), chapterPlans: zero(), sessionPlans: zero(), questions: zero() };
  let currentRound: number | null = null;
  for (const [bk, b] of bookAcc) {
    const order = [...b.chapters.keys()].sort((x, y) => numOf(x) - numOf(y) || x.localeCompare(y));
    const row: CoverageBook = {
      key: bk, subject: b.meta.subject, classLevel: b.meta.classLevel, anchorWord: b.meta.anchorWord,
      labelBn: `${subjectLabel(b.meta.subject, b.meta.classLevel)} · ${classLabelBn(b.meta.classLevel)}`,
      plans: zero(), chapterPlans: zero(), sessionPlans: zero(), questions: zero(), chapterStates: { done: 0, inReview: 0, partly: 0, notStarted: 0 }, chapters: [],
    };
    order.forEach((number, position) => {
      const ch = b.chapters.get(number)!;
      const state = chapterStateOf(ch.plans, ch.questions);
      const round = rotationChapters > 0 ? Math.floor(position / rotationChapters) + 1 : null;
      row.chapters.push({
        number, position, round, plans: ch.plans, chapterPlans: ch.chapterPlans, sessionPlans: ch.sessionPlans, questions: ch.questions, state,
        reviewerNames: [...ch.reviewerIds].map((id) => names.get(id) ?? "").filter((n) => n !== "").sort(),
      });
      addInto(row.plans, ch.plans);
      addInto(row.chapterPlans, ch.chapterPlans);
      addInto(row.sessionPlans, ch.sessionPlans);
      addInto(row.questions, ch.questions);
      const field = state === "DONE" ? "done" : state === "IN_REVIEW" ? "inReview" : state === "PARTLY" ? "partly" : "notStarted";
      row.chapterStates[field] += 1;
      total.chapterStates[field] += 1;
      // Any chapter that still has an untouched item can be handed out (an IN_REVIEW chapter may hold free questions).
      const free = ch.plans.notStarted + ch.questions.notStarted > 0;
      if (round != null && free && (currentRound == null || round < currentRound)) currentRound = round;
    });
    addInto(total.plans, row.plans);
    addInto(total.chapterPlans, row.chapterPlans);
    addInto(total.sessionPlans, row.sessionPlans);
    addInto(total.questions, row.questions);
    books.push(row);
  }
  books.sort((a, b) => a.classLevel - b.classLevel || a.subject.localeCompare(b.subject) || a.anchorWord.localeCompare(b.anchorWord));

  return {
    rotationChapters, currentRound, books, chapterStates: total.chapterStates,
    plans: total.plans, chapterPlans: total.chapterPlans, sessionPlans: total.sessionPlans, questions: total.questions,
  };
}
