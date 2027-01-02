/**
 * MasteryWorkService — M-2 of the mastery tracker (docs/prd-mastery.md §5.2, D-#778/#787).
 *
 * Work sheets (homework, class test, rubric session) with per-question items, exceptions-only
 * result entry, and the evidence log written at confirmation. Corrections after confirmation
 * supersede that student's rows and write new ones.
 *
 * Scope: the resolver gates on the catalogue action (`mastery:create` / `mastery:enter_results`
 * / `mastery:view`); this service adds the ROW rule — the caller holds `mastery:edit_all`, or
 * the routine names them on this section × subject on that date. Never a role check (D-#799).
 * And the add-on must be switched on for the year × class × subject (D-#775).
 */
import { appNow } from "../../../lib/devClock";
import { Types } from "mongoose";
import { untaggedRefusal } from "../taggedGuard";
import { callerHasPermission, MASTERY_CLASS_TOKENS, MASTERY_RUBRIC_STEPS } from "@scd/shared";
import type { AccessProfile, MasteryClassToken, MasterySubject } from "@scd/shared";
import { MasteryPaper, type IMasteryPaper, type IMasteryPaperItem, type MasteryPaperSource } from "../models/MasteryPaper";
import { MasteryResult, type MasteryResultStatus } from "../models/MasteryResult";
import { MasteryEvidence } from "../models/MasteryEvidence";
import { MasterySequence } from "../models/MasterySequence";
import { MasteryOutcome } from "../models/MasteryOutcome";
import { MasteryQuestionType } from "../models/MasteryQuestionType";
import { MasteryTag } from "../models/MasteryTag";
import { MasteryAction } from "../models/MasteryAction";
import { Section } from "../../foundation/models/Section";
import { Class } from "../../foundation/models/Class";
import { Student } from "../../foundation/models/Student";
import { ContentArtifact } from "../../content/models/ContentArtifact";
import { HomeworkItem } from "../../trackers/models/HomeworkItem";
import { HomeworkStudentRecord } from "../../trackers/models/HomeworkStudentRecord";
import { AssignmentStudentRecord } from "../../trackers/models/AssignmentStudentRecord";
import { AssignmentItem } from "../../trackers/models/AssignmentItem";
import { resolveSubjectTeacher } from "../../trackers/subjectTeacher";
import { writeAudit } from "../../platform/services/AuditService";
import { queryPage, type Page, type PageArgs } from "../../../lib/paging";
import { personName } from "../../../lib/personName";
import { getPolicy, isMasteryEnabled, ensureDefaultTags } from "./MasteryCatalogueService";
import { loCodesOf, questionTypeCodeOf } from "../bank";
import { groupStimulusParts, printPlan, stimulusRefOf } from "../parts";
import { computeEvidence, isoWeekKey, type ResultLike, type TagLike } from "../evidence";
import { reapplyExclusions } from "../exclusions";
import { recordPlaceMistake } from "../../staff-mistakes/services/StaffMistakeNoteService";
import { ClassTest } from "../../trackers/models/ClassTest";
import { heldRefusal } from "../examHold";
import { assertCtAddable, CtBlockError, isLoop2027On, recordUsesSafe, usesOfPaper, withdrawUsesSafe } from "../../assessment/services/QuestionUseService";
import { dhakaDayKey } from "../../../lib/dhakaDay";
import { isTrackerLinked } from "../paperLink";
import { bySchoolId } from "../../year-change/setup";
import { PrintRequest } from "../../printing/models/PrintRequest";
import {
  classTestMismatches,
  ctOutcomeOf,
  linkedTestOf,
  lockedChangeMessage,
  storedOutcomes,
  syncClassTestResults,
  testNotReadyMessage,
  type CtOutcome,
} from "../classTestLink";

export type Auth = AccessProfile & { userId: string; role: string };

export class MasteryWorkError extends Error {
  /** `{ code: "FORBIDDEN" }` on a refusal of the caller (not of the input); it reaches the client (errorMask). */
  readonly extensions?: { code: "FORBIDDEN" };

  constructor(message: string, code?: "FORBIDDEN") {
    super(message);
    this.name = "MasteryWorkError";
    if (code) this.extensions = { code };
  }
}

const oid = (s: string) => new Types.ObjectId(s);
/** Numbers inside a Bangla sentence are written in Bangla digits. */
const bn = (n: number | string) => String(n).replace(/[0-9]/g, (d) => "০১২৩৪৫৬৭৮৯"[Number(d)]);
const isHalf = (n: number) => Number.isFinite(n) && n >= 0 && Math.round(n * 2) === n * 2;

/** A roster level → the catalogue class token (Nursery = -1, KG = 0). */
export function classTokenForLevel(level: number): MasteryClassToken | null {
  if (level === -1) return "NUR";
  if (level === 0) return "KG";
  return level >= 1 && level <= 6 ? (`C${level}` as MasteryClassToken) : null;
}

/** Class order for the earlier-class rule (D-#1314): NUR < KG < C1 … C6 (MASTERY_CLASS_TOKENS order). */
export function classIndex(token: string): number {
  return (MASTERY_CLASS_TOKENS as readonly string[]).indexOf(token);
}

/** True when `token` is the section's own class or an earlier one. */
export function isSameOrEarlierClass(token: string, sectionToken: string): boolean {
  const i = classIndex(token);
  const j = classIndex(sectionToken);
  return i >= 0 && j >= 0 && i <= j;
}

/** The default title of a sheet made only of earlier-class codes (PR-B). */
export const EARLIER_ONLY_TITLE_BN = "ভিত্তি যাচাই";

/** "YYYY-MM-DD" → that calendar day at 00:00Z (the HomeworkItem.dateGiven convention). */
export function dayOf(ymd: string): Date {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(ymd)) throw new MasteryWorkError("তারিখ YYYY-MM-DD আকারে দিন।");
  const d = new Date(`${ymd}T00:00:00.000Z`);
  if (Number.isNaN(d.getTime())) throw new MasteryWorkError("তারিখ ঠিক নয়।");
  return d;
}

export interface SectionCtx {
  sectionId: Types.ObjectId;
  classId: Types.ObjectId;
  academicYearId: Types.ObjectId;
  classToken: MasteryClassToken;
}

export async function sectionContext(sectionId: string): Promise<SectionCtx> {
  if (!Types.ObjectId.isValid(sectionId)) throw new MasteryWorkError("শাখা পাওয়া যায়নি।");
  const section = await Section.findById(sectionId).select("classId").lean();
  if (!section) throw new MasteryWorkError("শাখা পাওয়া যায়নি।");
  const cls = await Class.findById(section.classId).select("level academicYearId").lean();
  if (!cls) throw new MasteryWorkError("শ্রেণি পাওয়া যায়নি।");
  const classToken = classTokenForLevel(cls.level as number);
  if (!classToken) throw new MasteryWorkError("এই শ্রেণির জন্য শিখন-দক্ষতা নেই।");
  return { sectionId: section._id as Types.ObjectId, classId: cls._id as Types.ObjectId, academicYearId: cls.academicYearId, classToken };
}

/** The row rule: edit_all, or the routine names the caller on this section × subject that day. */
export async function assertMayWork(auth: Auth, sectionId: Types.ObjectId, subject: MasterySubject, on: Date): Promise<void> {
  if (callerHasPermission(auth, "mastery:edit_all")) return;
  const teacherId = await resolveSubjectTeacher(String(sectionId), subject, on);
  if (teacherId && String(teacherId) === String(auth.userId)) return;
  // AL-4 / AC-S1 (switch on): today's substitute for the absent subject teacher reaches the শাখা × subject for the
  // day — pick, enter marks, finalise — the same rule the mark reminders use (§7). Off → exactly the 2026 rule.
  if (dhakaDayKey(on) === dhakaDayKey(appNow()) && (await isLoop2027On())) {
    const { isTodaySubstituteFor } = await import("./HomeworkPaperService");
    if (await isTodaySubstituteFor(String(auth.userId), sectionId, subject)) return;
  }
  throw new MasteryWorkError("রুটিন অনুযায়ী এই শাখা ও বিষয়ের দায়িত্ব আপনার নয়।", "FORBIDDEN");
}

export async function assertEnabled(ctx: SectionCtx, subject: MasterySubject): Promise<void> {
  if (!(await isMasteryEnabled(ctx.academicYearId, ctx.classToken, subject))) {
    throw new MasteryWorkError("এই শ্রেণি-বিষয়ে এই শিক্ষাবর্ষে শিখন-দক্ষতা চালু নেই।");
  }
}

export async function loadPaperFor(paperId: string, auth: Auth): Promise<IMasteryPaper> {
  const paper = await MasteryPaper.findOne({ paperId });
  if (!paper) throw new MasteryWorkError("এই কাজটি পাওয়া যায়নি।");
  await assertMayWork(auth, paper.sectionId, paper.subject, paper.date);
  return paper;
}

// ---------------------------------------------------------------------------
// Create / delete a sheet
// ---------------------------------------------------------------------------

/** AL-4: the row rule for a paper named by its Mongo id (the print request carries the id, not the paperId code). */
export async function assertMayWorkPaperId(id: string, auth: Auth): Promise<void> {
  const paper = Types.ObjectId.isValid(id) ? await MasteryPaper.findById(id).select("sectionId subject date").lean() : null;
  if (!paper) throw new MasteryWorkError("এই কাজটি পাওয়া যায়নি।");
  await assertMayWork(auth, paper.sectionId, paper.subject, paper.date);
}

export interface PaperItemInput {
  origin: "BANK" | "TEACHER" | "TEACHER_AI";
  artifactId?: string | null;
  textBn?: string | null;
  loCode: string;
  questionTypeCode: string;
}

export interface CreatePaperInput {
  sectionId: string;
  subject: MasterySubject;
  source: MasteryPaperSource;
  date: string;
  title?: string | null;
  hwItemId?: string | null;
  /** PR-C (D-#1317): link a CT sheet to its class test — the sheet then owns the test's totals. */
  classTestId?: string | null;
  items: PaperItemInput[];
  rubricLoCodes?: string[] | null;
}

export async function nextPaperId(classToken: string, subject: string): Promise<string> {
  const key = `${classToken}-${subject}`;
  const s = await MasterySequence.findOneAndUpdate({ key }, { $inc: { seq: 1 } }, { upsert: true, new: true }).lean();
  return `MP-${key}-${String(s!.seq).padStart(4, "0")}`;
}

export async function createPaper(input: CreatePaperInput, auth: Auth): Promise<PaperView> {
  const ctx = await sectionContext(input.sectionId);
  // PR-C: a linked class test fixes the sheet's date (its exam date) — validated below.
  const test = input.classTestId ? await classTestToLink(input.classTestId, ctx.sectionId, input) : null;
  const date = test ? new Date(test.examDate) : dayOf(input.date);
  await assertEnabled(ctx, input.subject);
  await assertMayWork(auth, ctx.sectionId, input.subject, date);

  if (!["HW", "CT", "RUBRIC", "CW"].includes(input.source)) {
    throw new MasteryWorkError("অ্যাসাইনমেন্টের কাজ সাপ্তাহিক অ্যাসাইনমেন্ট পাঠালে তৈরি হয়।");
  }
  if (input.source === "CW") {
    // AL-6 (§3.8): the in-class work sheet exists only with the 2027 release switch on; it was done in class, so
    // it is dated today or earlier, and it is never a tracker item (no hwItemId, no classTestId).
    if (!(await isLoop2027On())) throw new MasteryWorkError("এই সুবিধা এখনো চালু হয়নি।");
    if (input.hwItemId || input.classTestId) throw new MasteryWorkError("ক্লাসের কাজ বাড়ির কাজ বা ক্লাস টেস্টের সাথে যুক্ত হয় না।");
    if (dhakaDayKey(date) > dhakaDayKey(appNow())) throw new MasteryWorkError("ক্লাসের কাজের তারিখ আজকের পরে হতে পারে না।");
  }
  const isRubric = input.source === "RUBRIC";
  const rubricCodes = [...new Set(input.rubricLoCodes ?? [])];
  if (isRubric && rubricCodes.length === 0) throw new MasteryWorkError("রুব্রিকের জন্য অন্তত একটি শিখনফল বাছুন।");
  if (!isRubric && input.items.length === 0) throw new MasteryWorkError("অন্তত একটি প্রশ্ন যোগ করুন।");
  if (isRubric && input.items.length > 0) throw new MasteryWorkError("রুব্রিকের কাজে প্রশ্ন থাকে না।");

  const codes = [...new Set([...input.items.map((i) => i.loCode), ...rubricCodes])];
  // D-#943: a tree's grouping row takes no item or grade — name the tagged children instead.
  const grouping = await untaggedRefusal(codes);
  if (grouping) throw new MasteryWorkError(grouping);
  const outcomes = await MasteryOutcome.find({ code: { $in: codes } }).lean();
  const byCode = new Map(outcomes.map((o) => [o.code, o]));
  for (const c of codes) {
    const o = byCode.get(c);
    // PR-B (D-#1314): a code of the same subject from the section's class OR an earlier one
    // (NUR < KG < C1 … C6) — a start-of-year baseline, or tracing a weakness back. A later class is refused.
    if (!o || o.subject !== input.subject || !isSameOrEarlierClass(o.classToken, ctx.classToken)) {
      throw new MasteryWorkError(
        o && o.subject === input.subject
          ? `${c} পরের শ্রেণির — এই শ্রেণি বা আগের শ্রেণির তালিকা থেকেই নেওয়া যায়।`
          : `${c} এই শ্রেণি-বিষয়ের তালিকায় নেই।`,
      );
    }
    if (o.status !== "LOCKED") throw new MasteryWorkError(`${c} লক করা নয় — লক করা শিখনফলই ব্যবহার করা যায়।`);
  }
  for (const c of rubricCodes) {
    if (byCode.get(c)!.assess !== "RUBRIC") throw new MasteryWorkError(`${c} রুব্রিকে যাচাইয়ের শিখনফল নয়।`);
  }

  // Marks come from the marks table of the CODE's own class (an earlier-class code keeps its class's marks).
  const classTokens = [...new Set(outcomes.map((o) => o.classToken))];
  const qtRows = await MasteryQuestionType.find({ classToken: { $in: classTokens }, subject: input.subject, active: true }).lean();
  const qts = new Map(qtRows.map((q) => [`${q.classToken}|${q.code}`, q]));
  const built: Omit<IMasteryPaperItem, "itemNo">[] = [];
  for (const it of input.items) {
    const o = byCode.get(it.loCode)!;
    if (o.assess !== "QUESTION") throw new MasteryWorkError(`${it.loCode} প্রশ্নে যাচাইয়ের শিখনফল নয় — রুব্রিক কাজ তৈরি করুন।`);
    const qt = qts.get(`${o.classToken}|${it.questionTypeCode}`);
    if (!qt) throw new MasteryWorkError(`প্রশ্নের ধরন ${it.questionTypeCode} এই শ্রেণি-বিষয়ে নেই।`);
    if (qt.marks === null || qt.marks === undefined) throw new MasteryWorkError(`${it.questionTypeCode}-এর নম্বর ঠিক করা নেই — আগে নম্বর-তালিকায় দিন।`);
    let artifactId: Types.ObjectId | undefined;
    let qid: string | undefined;
    let textBn: string | undefined;
    let stimulusRef: string | null = null;
    if (it.origin === "BANK") {
      if (!it.artifactId || !Types.ObjectId.isValid(it.artifactId)) throw new MasteryWorkError("ব্যাংকের প্রশ্ন বাছুন।");
      const art = await ContentArtifact.findOne({
        _id: oid(it.artifactId), docType: "question", current: true, retiredAt: null, reviewStatus: "gold",
      }).lean();
      if (!art) throw new MasteryWorkError("প্রশ্নটি গোল্ড ব্যাংকে পাওয়া যায়নি।");
      // PR-I (D-#1408): a question held for the exam papers goes on no sheet — HW, CT, any source.
      if (art.examPoolAt || stimulusRefOf((art.envelopeJson as Record<string, unknown>)?.payload as Record<string, unknown>)) {
        const why = await heldRefusal([it.artifactId]);
        if (why) throw new MasteryWorkError(why);
      }
      const env = art.envelopeJson as Record<string, unknown>;
      const los = loCodesOf(env.tags as Record<string, unknown>, env.payload as Record<string, unknown>);
      if (!los.includes(it.loCode)) throw new MasteryWorkError(`প্রশ্নটি ${it.loCode}-এর সাথে ট্যাগ করা নয়।`);
      // PR-G: a bank question that carries its school type is used as that type only.
      const own = questionTypeCodeOf(env.payload as Record<string, unknown>);
      if (own && own !== it.questionTypeCode) {
        throw new MasteryWorkError(`প্রশ্নটির ধরন ${own} — ${it.questionTypeCode} হিসেবে দেওয়া যায় না।`);
      }
      artifactId = art._id as Types.ObjectId;
      qid = (env.payload as Record<string, unknown>)?.qid as string | undefined;
      stimulusRef = stimulusRefOf(env.payload as Record<string, unknown>);
    } else {
      textBn = (it.textBn ?? "").trim();
      if (!textBn) throw new MasteryWorkError("নিজের প্রশ্নের লেখা দিন।");
    }
    built.push({
      origin: it.origin, artifactId, qid, textBn, loCodes: [it.loCode],
      chapterNumber: o.chapterNumber ?? null, questionTypeCode: it.questionTypeCode, marks: qt.marks,
      ...(stimulusRef ? { stimulusRef } : {}),
    });
  }
  // ক/খ parts (D-#926): the parts of one stem sit together, numbered as separate items (each its
  // own result and code) but labelled ক, খ … so the sheet prints them 4(ক), 4(খ) under the stem.
  const grouped = groupStimulusParts(built);
  const labels = printPlan(grouped).map((l) => l.partLabel);
  const items: IMasteryPaperItem[] = grouped.map((x, i) => ({ ...x, itemNo: i + 1, ...(labels[i] ? { partLabel: labels[i]! } : {}) }));

  if (test) {
    const sum = items.reduce((t, i) => t + i.marks, 0);
    if (Math.abs(sum - test.totalMarks) > 1e-9) {
      throw new MasteryWorkError(
        `প্রশ্নগুলোর মোট নম্বর ${bn(sum)}, কিন্তু ক্লাস টেস্টের পূর্ণ নম্বর ${bn(test.totalMarks)} — দুটো সমান হতে হবে।`,
      );
    }
  }

  // R19 (AL-3, switch on): a class-test sheet takes no question the শাখा or a roster child had as homework /
  // extra homework / assignment in the no-repeat window. Off → no-op (§3.6).
  if (input.source === "CT") {
    try {
      await assertCtAddable({ sectionId: ctx.sectionId, qids: items.flatMap((i) => (i.qid ? [i.qid] : [])), classToken: ctx.classToken, subject: input.subject });
    } catch (err) {
      if (err instanceof CtBlockError) throw new MasteryWorkError(err.message);
      throw err;
    }
  }

  let hwItemId: Types.ObjectId | undefined;
  if (input.hwItemId) {
    const hw = Types.ObjectId.isValid(input.hwItemId)
      ? await HomeworkItem.findOne({ _id: oid(input.hwItemId), sectionId: ctx.sectionId, subject: input.subject }).select("_id").lean()
      : null;
    if (!hw) throw new MasteryWorkError("এই শাখা-বিষয়ের বাড়ির কাজটি পাওয়া যায়নি।");
    hwItemId = hw._id as Types.ObjectId;
  }

  const paper = await MasteryPaper.create({
    paperId: await nextPaperId(ctx.classToken, input.subject),
    source: input.source,
    // A sheet made only of earlier-class codes is a baseline check by default (PR-B).
    title: input.title?.trim() || (codes.every((c) => byCode.get(c)!.classToken !== ctx.classToken) ? EARLIER_ONLY_TITLE_BN : undefined),
    sectionId: ctx.sectionId,
    classId: ctx.classId,
    academicYearId: ctx.academicYearId,
    classToken: ctx.classToken,
    subject: input.subject,
    date,
    links: { hwItemId, ...(test ? { classTestId: test._id } : {}) },
    items,
    rubricLoCodes: rubricCodes,
    entryState: "OPEN",
    createdBy: Types.ObjectId.isValid(auth.userId) ? oid(auth.userId) : undefined,
  }).catch((err: unknown) => {
    // The unique index on links.classTestId closes the race of two sheets for one test.
    if ((err as { code?: number }).code === 11000 && test) throw new MasteryWorkError(ONE_SHEET_PER_TEST);
    // AL-4: the partial unique index on `links.hwItemId` (built by the backfill script) — one class paper per item.
    if ((err as { code?: number }).code === 11000 && hwItemId) throw new MasteryWorkError("এই বাড়ির কাজের প্রশ্নভিত্তিক শিট আগেই তৈরি হয়েছে।");
    throw err;
  });
  // AL-3 (§3.2): a CT sheet linked to its class test is given on the exam date; a hand-made HW sheet on its date.
  // (A CT sheet with no test, a rubric: nothing was given yet.) Written regardless of the release switch.
  // (AL-4: a hand-made paper stays a 2026 paper — only the declare path sets `trackerLinked`.)
  if (paper.source === "HW") await recordUsesSafe(usesOfPaper(paper, "HW", { givenOn: dhakaDayKey(paper.date) }));
  else if (paper.source === "CT" && test) await recordUsesSafe(usesOfPaper(paper, "CT", { givenOn: dhakaDayKey(paper.date) }));
  void writeAudit({
    eventKind: "MASTERY_PAPER_CREATED",
    actorId: auth.userId,
    actorRole: auth.role,
    targetKind: "MasteryPaper",
    targetId: paper._id,
    meta: {
      paperId: paper.paperId, source: paper.source, items: items.length, rubric: rubricCodes.length,
      ...(test ? { classTestId: String(test._id), ctId: test.ctId } : {}),
    },
  });
  return paperView(paper);
}

const ONE_SHEET_PER_TEST = "এই ক্লাস টেস্টের প্রশ্নভিত্তিক শিট আগেই তৈরি হয়েছে।";

/**
 * PR-C (D-#1317): the class test a CT sheet may name — it exists, is REQUESTED or PRINTED, is
 * section-anchored (a group test is refused), has the sheet's section and subject, and no other sheet.
 */
async function classTestToLink(classTestId: string, sectionId: Types.ObjectId, input: CreatePaperInput) {
  if (input.source !== "CT") throw new MasteryWorkError("শুধু ক্লাস টেস্টের শিট একটি ক্লাস টেস্টের সাথে যুক্ত করা যায়।");
  const test = Types.ObjectId.isValid(classTestId) ? await ClassTest.findById(classTestId).lean() : null;
  if (!test) throw new MasteryWorkError("ক্লাস টেস্টটি পাওয়া যায়নি।");
  if (test.status !== "REQUESTED" && test.status !== "PRINTED") throw new MasteryWorkError("বাতিল বা অন্য অবস্থার ক্লাস টেস্টে শিট যুক্ত করা যায় না।");
  if (test.subjectGroupId || !test.sectionId) {
    throw new MasteryWorkError("দলভিত্তিক (গ্রুপ) ক্লাস টেস্টে প্রশ্নভিত্তিক শিট যুক্ত করা যায় না — শাখার ক্লাস টেস্ট বাছুন।");
  }
  if (String(test.sectionId) !== String(sectionId) || test.subject !== input.subject) {
    throw new MasteryWorkError("ক্লাস টেস্টটি এই শাখা ও বিষয়ের নয়।");
  }
  if (await MasteryPaper.exists({ "links.classTestId": test._id })) throw new MasteryWorkError(ONE_SHEET_PER_TEST);
  return test;
}

/** An OPEN sheet with no results yet may be removed (a mistake); a confirmed one never. */
export async function deletePaper(paperId: string, auth: Auth): Promise<boolean> {
  const paper = await loadPaperFor(paperId, auth);
  if (paper.source === "AS" || paper.source === "RETEST") throw new MasteryWorkError("অ্যাসাইনমেন্ট বা রি-টেস্টের কাজ এখান থেকে মোছা যায় না।");
  if (paper.entryState === "CONFIRMED") throw new MasteryWorkError("নিশ্চিত করা কাজ মুছে ফেলা যায় না।");
  if (await MasteryResult.exists({ paperId: paper._id })) throw new MasteryWorkError("নম্বর তোলা শুরু হয়েছে — মুছে ফেলা যায় না।");
  // AL-4 (switch on): a paper sent to print is deleted only after the print request is cancelled (§3.1 guard 4).
  if (isTrackerLinked(paper) && (await isLoop2027On()) && (await PrintRequest.exists({ masteryPaperId: paper._id, status: { $ne: "CANCELLED" } }))) {
    throw new MasteryWorkError("এই কাজের প্রিন্টের অনুরোধ এখনো চালু আছে — আগে সেটি বাতিল করুন।");
  }
  await MasteryPaper.deleteOne({ _id: paper._id, entryState: "OPEN" });
  // AL-3 / AC-B11: the questions were never worked — withdrawn, and offered again.
  await withdrawUsesSafe("MASTERY_PAPER", paper._id);
  // AL-4: the tracker row no longer points at a paper that is gone.
  if (paper.links?.hwItemId) await HomeworkItem.updateOne({ _id: paper.links.hwItemId, paperId: paper._id }, { $unset: { paperId: "" } });
  // PR-D: a deleted extra homework takes its per-child record rows with it (nothing was given).
  if (paper.extra) await MasteryAction.deleteMany({ kind: "EXTRA_HOMEWORK", "plan.note": { $regex: `^${paper.paperId}:` } });
  void writeAudit({
    eventKind: "MASTERY_PAPER_DELETED",
    actorId: auth.userId,
    actorRole: auth.role,
    targetKind: "MasteryPaper",
    targetId: paper._id,
    meta: { paperId },
  });
  return true;
}

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

export interface PaperView {
  paperId: string;
  source: string;
  title: string | null;
  sectionId: string;
  classToken: string;
  subject: string;
  date: string;
  hwItemId: string | null;
  /** The homework's or assignment's own number (HW-… / AS-…); filled by the sheet list and the marks page only. */
  workNo?: string | null;
  /** PR-C: the class test this sheet owns the totals of (null when none). */
  classTestId: string | null;
  /** PR-D: an extra homework for weak children (per-student items). */
  extra: boolean;
  /** AL-4 (R20): a marks-only paper — per-question marks, no outcomes, no evidence on confirm. */
  marksOnly: boolean;
  /** AL-4 (§3.1 guard 4): the items are locked — the sheet went to print or was issued. */
  locked: boolean;
  entryState: string;
  totalMarks: number;
  items: {
    itemNo: number;
    origin: string;
    qid: string | null;
    textBn: string | null;
    loCodes: string[];
    chapterNumber: number | null;
    questionTypeCode: string;
    marks: number;
    /** ক/খ parts (D-#926): the stem this item hangs under, and its part label on this paper. */
    stimulusRef: string | null;
    partLabel: string | null;
  }[];
  rubricLoCodes: string[];
}

export function paperView(p: IMasteryPaper): PaperView {
  return {
    paperId: p.paperId,
    source: p.source,
    title: p.title ?? null,
    sectionId: String(p.sectionId),
    classToken: p.classToken,
    subject: p.subject,
    date: p.date.toISOString().slice(0, 10),
    hwItemId: p.links?.hwItemId ? String(p.links.hwItemId) : null,
    classTestId: p.links?.classTestId ? String(p.links.classTestId) : null,
    extra: Boolean(p.extra),
    marksOnly: Boolean(p.marksOnly),
    locked: Boolean(p.lockedAt),
    entryState: p.entryState,
    totalMarks: p.items.reduce((s, i) => s + i.marks, 0),
    items: p.items.map((i) => ({
      itemNo: i.itemNo, origin: i.origin, qid: i.qid ?? null, textBn: i.textBn ?? null, loCodes: i.loCodes,
      chapterNumber: i.chapterNumber ?? null, questionTypeCode: i.questionTypeCode, marks: i.marks,
      stimulusRef: i.stimulusRef ?? null, partLabel: i.partLabel ?? null,
    })),
    rubricLoCodes: p.rubricLoCodes ?? [],
  };
}

/** Each sheet with its homework's / assignment's own number: one read per kind for the whole list. */
async function withWorkNos(docs: IMasteryPaper[]): Promise<PaperView[]> {
  const ids = (key: "hwItemId" | "asItemId") => docs.flatMap((d) => d.links?.[key] ?? []);
  const hwIds = ids("hwItemId");
  const asIds = ids("asItemId");
  const [homework, assignments] = await Promise.all([
    hwIds.length ? HomeworkItem.find({ _id: { $in: hwIds } }).select("hwId").lean() : [],
    asIds.length ? AssignmentItem.find({ _id: { $in: asIds } }).select("asId").lean() : [],
  ]);
  const noOf = new Map<string, string>([
    ...homework.map((h) => [String(h._id), h.hwId] as const),
    ...assignments.map((a) => [String(a._id), a.asId] as const),
  ]);
  return docs.map((d) => ({ ...paperView(d), workNo: noOf.get(String(d.links?.hwItemId ?? d.links?.asItemId)) ?? null }));
}

export async function listPapersPage(
  sectionId: string,
  subject: MasterySubject,
  args: PageArgs,
  auth: Auth,
): Promise<Page<PaperView>> {
  const ctx = await sectionContext(sectionId);
  await assertMayWork(auth, ctx.sectionId, subject, appNow());
  return queryPage(MasteryPaper, { sectionId: ctx.sectionId, subject }, { date: -1, _id: -1 }, args, (docs) =>
    withWorkNos(docs as unknown as IMasteryPaper[]),
  );
}

export interface RosterRow {
  studentId: string;
  name: string;
  rollNumber: string | null;
  /** AL-4: the student ID — the grid's order and label (D-#1463), never the roll number. */
  schoolId: string | null;
  /** AL-4 (switch on, linked paper): the child's cached total from the last confirm / correction. */
  earnedMarks: number | null;
  availableMarks: number | null;
  /** AL-4 (R22): the free lines (0-based) the child did not do. */
  freeLinesNotDone: number[];
  /** What the student counts as if nothing is entered: the homework record, else PRESENT. */
  defaultStatus: "PRESENT" | "ABSENT" | "NOT_SUBMITTED";
  /** AS papers: the items this student was given; null ⇒ every item. */
  itemNos: number[] | null;
  result: {
    status: MasteryResultStatus | null;
    items: { itemNo: number; marks: number | null; rework: boolean; tags: string[] }[];
    workRework: boolean;
    workTags: string[];
    rubric: { loCode: string; step: number }[];
    note: string | null;
  } | null;
}

export interface PaperDetail {
  paper: PaperView;
  /** AL-4 (R22): the linked homework's free lines (none otherwise). */
  freeLines: { kind: string; textBn: string; estMinutes: number }[];
  roster: RosterRow[];
  /** PR-C: the linked class test (null when none). */
  classTest: { classTestId: string; ctId: string; totalMarks: number; examDate: string; status: string } | null;
  /** PR-C: confirmed linked sheet — students whose class-test mark differs from the sheet total
   *  (left by the recheck / hold / published-correction flows); the page shows a warning line. */
  classTestMismatches: { studentId: string; name: string; sheetStatus: string; sheetMarks: number | null; classTestStatus: string | null; classTestMarks: number | null }[];
}

export async function rosterOf(sectionId: Types.ObjectId) {
  return Student.find({ sectionId, active: true }).select("name nameBn rollNumber schoolId").sort({ rollNumber: 1, name: 1 }).lean() as Promise<
    { _id: Types.ObjectId; name?: string; nameBn?: string; rollNumber?: string; schoolId?: string }[]
  >;
}

/** AS / RETEST / extra-homework papers: studentId → the item numbers on that student's sheet; null on
 *  every other paper. PR-D: an `extra` sheet is read like an assignment sheet — a child answers only
 *  the items on their own list, and an item not given is never counted as wrong. */
export function studentItemsOf(paper: Pick<IMasteryPaper, "source" | "perStudentItems" | "extra">): Map<string, Set<number>> | null {
  if (paper.source !== "AS" && paper.source !== "RETEST" && !paper.extra) return null;
  return new Map((paper.perStudentItems ?? []).map((x) => [String(x.studentId), new Set(x.itemNos)]));
}

/**
 * PR-J (D-#1420): the questions on a child's OPEN (unconfirmed) extra-homework sheets of this section ×
 * subject count as SEEN for that child — an unmarked sheet writes no evidence yet, but the question
 * has been handed out. studentId → qids. Bounded: a section's open extra sheets.
 */
export async function openExtraSeen(sectionId: Types.ObjectId, subject: MasterySubject): Promise<Map<string, Set<string>>> {
  const papers = await MasteryPaper.find({ sectionId, subject, extra: true, entryState: "OPEN" })
    .select("items perStudentItems")
    .lean(); // bounded: open extra sheets of one section × subject
  const out = new Map<string, Set<string>>();
  for (const p of papers) {
    const qidOf = new Map(p.items.filter((i) => i.qid).map((i) => [i.itemNo, i.qid as string]));
    for (const ps of p.perStudentItems ?? []) {
      const set = out.get(String(ps.studentId)) ?? new Set<string>();
      for (const n of ps.itemNos) {
        const q = qidOf.get(n);
        if (q) set.add(q);
      }
      out.set(String(ps.studentId), set);
    }
  }
  return out;
}

/** Homework / assignment record state → the student's default status on a linked sheet. */
async function trackerDefaults(paper: IMasteryPaper): Promise<Map<string, "PRESENT" | "ABSENT" | "NOT_SUBMITTED">> {
  const out = new Map<string, "PRESENT" | "ABSENT" | "NOT_SUBMITTED">();
  const recs = paper.links?.hwItemId
    ? await HomeworkStudentRecord.find({ hwItemId: paper.links.hwItemId, resubOf: null }).select("studentId state").lean()
    : paper.links?.asItemId
      ? await AssignmentStudentRecord.find({ asItemId: paper.links.asItemId, resubOf: null }).select("studentId state").lean()
      : [];
  // AL-4 §3.1 guard 2 (switch on, a tracker-linked paper): SUBMITTED / CHECKED / RETURNED / RESUBMIT → PRESENT, CHASE →
  // NOT_SUBMITTED, ABSENT_REDELIVER → ABSENT. A GIVEN / DUE record is refused at confirm, so it reads as not handed in
  // here — the 2026 map below counted GIVEN as PRESENT (the hole). Off → the 2026 map, unchanged.
  const strict = isTrackerLinked(paper) && (await isLoop2027On());
  // AL-6: an in-class work sheet defaults a child the register shows absent that day to ABSENT — no in-school evidence.
  if (paper.source === "CW" && (await isLoop2027On())) {
    const { absentOnRegister } = await import("../../trackers/services/deliveryAttendanceCheck");
    const roster = await Student.find({ sectionId: paper.sectionId, active: true }).select("_id").lean(); // bounded: one section
    for (const id of await absentOnRegister(roster.map((s) => String(s._id)), dhakaDayKey(paper.date))) out.set(id, "ABSENT");
  }
  for (const r of recs) {
    const s = r.state as string;
    if (strict) {
      out.set(String(r.studentId), s === "ABSENT_REDELIVER" ? "ABSENT" : s === "CHASE" || s === "GIVEN" || s === "DUE" ? "NOT_SUBMITTED" : "PRESENT");
      continue;
    }
    out.set(String(r.studentId), s === "ABSENT_REDELIVER" ? "ABSENT" : s === "DUE" || s === "CHASE" ? "NOT_SUBMITTED" : "PRESENT");
  }
  return out;
}

/** AL-4: is this a tracker-linked paper under the 2027 rules (switch on)? One read of the switch per call. */
async function trackerMode(paper: IMasteryPaper): Promise<boolean> {
  return isTrackerLinked(paper) && (await isLoop2027On());
}

/** The children the paper covers. 2026 / unlinked: the whole roster. Tracker mode: those with a tracker record (§3.1 guard 2). */
async function paperRoster<T extends { _id: Types.ObjectId; schoolId?: string }>(paper: IMasteryPaper, students: T[]): Promise<T[]> {
  if (!(await trackerMode(paper))) return students;
  const { onPaperStudents } = await import("./HomeworkPaperService");
  const keep = new Set(await onPaperStudents(paper, students.map((s) => String(s._id))));
  return students.filter((s) => keep.has(String(s._id))).sort((a, b) => bySchoolId(a.schoolId ?? "", b.schoolId ?? ""));
}

export async function paperDetail(paperId: string, auth: Auth): Promise<PaperDetail> {
  const paper = await loadPaperFor(paperId, auth);
  const [allStudents, results, defaults] = await Promise.all([
    rosterOf(paper.sectionId),
    MasteryResult.find({ paperId: paper._id }).lean(),
    trackerDefaults(paper),
  ]);
  // AL-4: tracker mode (switch on) lists only the children with a tracker record, in student-ID order.
  const students = await paperRoster(paper, allStudents);
  const cache = new Map<string, { earned: number | null; available: number | null; notDone: number[] }>();
  if (paper.links?.hwItemId) {
    for (const r of await HomeworkStudentRecord.find({ hwItemId: paper.links.hwItemId, resubOf: null }).select("studentId earnedMarks availableMarks freeLinesNotDone").lean()) {
      cache.set(String(r.studentId), { earned: r.earnedMarks ?? null, available: r.availableMarks ?? null, notDone: r.freeLinesNotDone ?? [] });
    }
  } else if (paper.links?.asItemId) {
    for (const r of await AssignmentStudentRecord.find({ asItemId: paper.links.asItemId, resubOf: null }).select("studentId marks availableMarks").lean()) {
      cache.set(String(r.studentId), { earned: r.marks ?? null, available: r.availableMarks ?? null, notDone: [] });
    }
  }
  const hwFree = paper.links?.hwItemId && !paper.extra ? await HomeworkItem.findById(paper.links.hwItemId).select("freeLines").lean() : null;
  const byStudent = new Map(results.map((r) => [String(r.studentId), r]));
  const given = studentItemsOf(paper);
  const test = await linkedTestOf(paper);
  const nameOf = new Map(students.map((s) => [String(s._id), personName(s)]));
  const mismatches = test ? await classTestMismatches(paper, students.map((s) => String(s._id))) : [];
  return {
    classTest: test
      ? {
          classTestId: String(test._id), ctId: test.ctId, totalMarks: test.totalMarks,
          examDate: new Date(test.examDate).toISOString().slice(0, 10), status: test.status,
        }
      : null,
    classTestMismatches: mismatches.map((m) => ({ ...m, name: nameOf.get(m.studentId) ?? "" })),
    paper: (await withWorkNos([paper]))[0],
    freeLines: (hwFree?.freeLines ?? []).map((l) => ({ kind: l.kind, textBn: l.textBn, estMinutes: l.estMinutes })),
    roster: students.filter((s) => !given || given.has(String(s._id))).map((s) => {
      const r = byStudent.get(String(s._id));
      return {
        studentId: String(s._id),
        name: personName(s),
        rollNumber: s.rollNumber ?? null,
        schoolId: s.schoolId ?? null,
        earnedMarks: cache.get(String(s._id))?.earned ?? null,
        availableMarks: cache.get(String(s._id))?.available ?? null,
        freeLinesNotDone: cache.get(String(s._id))?.notDone ?? [],
        defaultStatus: defaults.get(String(s._id)) ?? "PRESENT",
        itemNos: given ? [...(given.get(String(s._id)) ?? [])].sort((a, b) => a - b) : null,
        result: r
          ? {
              status: (r.status as MasteryResultStatus) ?? null,
              items: r.items.map((i) => ({ itemNo: i.itemNo, marks: i.marks ?? null, rework: Boolean(i.rework), tags: i.tags ?? [] })),
              workRework: Boolean(r.workRework),
              workTags: r.workTags ?? [],
              rubric: (r.rubric ?? []).map((x) => ({ loCode: x.loCode, step: x.step })),
              note: r.note ?? null,
            }
          : null,
      };
    }),
  };
}

// ---------------------------------------------------------------------------
// Results (exceptions only) and confirmation
// ---------------------------------------------------------------------------

export interface ResultInput {
  studentId: string;
  status?: MasteryResultStatus | null;
  items?: { itemNo: number; marks?: number | null; rework?: boolean | null; tags?: string[] | null }[] | null;
  workRework?: boolean | null;
  workTags?: string[] | null;
  rubric?: { loCode: string; step: number }[] | null;
  note?: string | null;
}

async function liveTags(): Promise<TagLike[]> {
  await ensureDefaultTags();
  const rows = await MasteryTag.find({}).lean();
  return rows.map((t) => ({
    code: t.code,
    effect: t.effect,
    routeStrand: t.routeStrand ?? null,
    routeSeq: t.routeSeq ?? null,
    level: t.level ?? null,
    questionTypeCodes: t.questionTypeCodes ?? [],
    deductionMarks: t.deductionMarks ?? null,
    allScopes: t.allScopes,
    scopes: (t.scopes ?? []).map((s) => ({ classToken: s.classToken, subject: s.subject })),
    active: t.active,
    appliesTo: t.appliesTo,
  })) as (TagLike & { appliesTo: string })[];
}

function validateResult(
  paper: IMasteryPaper,
  r: ResultInput,
  rosterIds: Set<string>,
  tags: Map<string, TagLike & { appliesTo: string }>,
): string | null {
  if (!rosterIds.has(r.studentId)) return "শিক্ষার্থী এই শাখার তালিকায় নেই।";
  // PR-C: a class test has no "not submitted" — a child sat it or was absent.
  if (paper.links?.classTestId && r.status === "NOT_SUBMITTED") return "ক্লাস টেস্টের শিটে \"জমা দেয়নি\" দেওয়া যায় না — উপস্থিত বা অনুপস্থিত দিন।";
  const given = studentItemsOf(paper)?.get(r.studentId);
  if (studentItemsOf(paper) && !given) return "এই কাজে এই শিক্ষার্থীর কোনো প্রশ্ন নেই।";
  for (const it of r.items ?? []) {
    if (given && !given.has(it.itemNo)) return `প্রশ্ন ${bn(it.itemNo)} এই শিক্ষার্থীর শিটে নেই।`;
  }
  const usable = (code: string, where: "ITEM" | "WORK") => {
    const t = tags.get(code);
    if (!t || !t.active) return `ট্যাগ ${code} চালু নেই।`;
    if (!t.allScopes && !t.scopes.some((s) => s.classToken === paper.classToken && s.subject === paper.subject)) {
      return `ট্যাগ ${code} এই শ্রেণি-বিষয়ে চালু নেই।`;
    }
    if (t.appliesTo !== "BOTH" && t.appliesTo !== where) return `ট্যাগ ${code} ${where === "ITEM" ? "প্রশ্নে" : "পুরো কাজে"} দেওয়া যায় না।`;
    return null;
  };
  for (const it of r.items ?? []) {
    const item = paper.items.find((x) => x.itemNo === it.itemNo);
    if (!item) return `প্রশ্ন ${bn(it.itemNo)} এই কাজে নেই।`;
    if (it.marks !== null && it.marks !== undefined) {
      if (!isHalf(it.marks) || it.marks > item.marks) return `প্রশ্ন ${bn(it.itemNo)}: নম্বর ০ থেকে ${bn(item.marks)}-এর মধ্যে, ০.৫-এর ধাপে দিন।`;
    }
    for (const code of it.tags ?? []) {
      const bad = usable(code, "ITEM");
      if (bad) return bad;
      const t = tags.get(code)!;
      if (t.effect === "ROUTE_STRAND" && t.level === "ITEM" && !t.questionTypeCodes.includes(item.questionTypeCode)) {
        return `ট্যাগ ${code} প্রশ্ন ${bn(it.itemNo)}-এর ধরনে (${item.questionTypeCode}) দেওয়া যায় না।`;
      }
    }
  }
  for (const code of r.workTags ?? []) {
    const bad = usable(code, "WORK");
    if (bad) return bad;
  }
  for (const x of r.rubric ?? []) {
    if (!paper.rubricLoCodes.includes(x.loCode)) return `${x.loCode} এই রুব্রিক কাজে নেই।`;
    if (!(MASTERY_RUBRIC_STEPS as readonly number[]).includes(x.step)) return "রুব্রিকের ধাপ ১ থেকে ৪-এর মধ্যে দিন।";
  }
  return null;
}

/** True when a row carries nothing beyond the defaults — it is deleted rather than stored. */
function isEmptyResult(r: ResultInput): boolean {
  return (
    !r.status &&
    !(r.items ?? []).some((i) => (i.marks !== null && i.marks !== undefined) || i.rework || (i.tags ?? []).length > 0) &&
    !r.workRework &&
    (r.workTags ?? []).length === 0 &&
    !(r.rubric ?? []).some((x) => x.step !== 4) &&
    !(r.note ?? "").trim()
  );
}

async function writeEvidenceFor(paper: IMasteryPaper, studentIds: string[]): Promise<{ rows: number; skipped: number; behaviour: number }> {
  if (studentIds.length === 0) return { rows: 0, skipped: 0, behaviour: 0 };
  // AL-4 (R20): a marks-only paper records marks per question but writes NO MasteryEvidence — so no weak-objective state,
  // no re-teach trigger and no GH-3 case can come from it.
  if (paper.marksOnly) return { rows: 0, skipped: 0, behaviour: 0 };
  const [results, defaults, tags, policy, live] = await Promise.all([
    MasteryResult.find({ paperId: paper._id, studentId: { $in: studentIds.map(oid) } }).lean(),
    trackerDefaults(paper),
    liveTags(),
    getPolicy(paper.classToken, paper.subject),
    MasteryOutcome.find({ classToken: paper.classToken, subject: paper.subject, status: { $ne: "RETIRED" } }).select("code").lean(),
  ]);
  const resMap = new Map<string, ResultLike>(
    results.map((r) => [
      String(r.studentId),
      {
        status: r.status as ResultLike["status"],
        items: r.items.map((i) => ({ itemNo: i.itemNo, marks: i.marks, rework: i.rework, tags: i.tags ?? [] })),
        workRework: r.workRework,
        workTags: r.workTags ?? [],
        rubric: r.rubric ?? [],
      },
    ]),
  );
  const out = computeEvidence({
    paper,
    studentIds,
    results: resMap,
    statusDefaults: defaults,
    tags,
    policy: { reworkIsWeak: policy.resolved.reworkIsWeak, workReworkIsLight: policy.resolved.workReworkIsLight },
    liveCodes: new Set(live.map((o) => o.code)),
    studentItems: studentItemsOf(paper) ?? undefined,
  });
  const now = appNow();
  await MasteryEvidence.updateMany(
    { paperId: paper._id, studentId: { $in: studentIds.map(oid) }, supersededAt: null },
    { $set: { supersededAt: now } },
  );
  if (out.rows.length > 0) {
    const week = isoWeekKey(paper.date);
    await MasteryEvidence.insertMany(
      out.rows.map((r) => ({
        ...r,
        studentId: oid(r.studentId),
        sectionId: paper.sectionId,
        academicYearId: paper.academicYearId,
        classToken: paper.classToken,
        subject: paper.subject,
        source: paper.source,
        paperId: paper._id,
        at: paper.date,
        week,
      })),
    );
    await reapplyExclusions(paper.sectionId, { paperId: paper._id });
  }
  return { rows: out.rows.length, skipped: out.skipped.length, behaviour: out.behaviourNotes.length };
}

/**
 * New evidence may push an outcome over the section trigger (M-5, D-#811): open a PROPOSED action
 * if so. Imported lazily (the action service reads diagnosis, which reads this file) and never
 * allowed to fail the save — the next confirmation evaluates again.
 */
export async function afterEvidence(paper: IMasteryPaper): Promise<void> {
  if (paper.marksOnly) return; // AL-4: no evidence was written, so nothing to evaluate
  try {
    const { evaluateSectionTriggers } = await import("./MasteryActionService");
    await evaluateSectionTriggers(paper.sectionId, paper.subject);
  } catch (err) {
    console.error(`[mastery] trigger evaluation failed for ${paper.paperId}:`, err);
  }
  // GH-3 (D-#1522): a class-test paper may open / update homework-honesty cases for its children. Office
  // only, silent; never allowed to fail the save (the nightly sweep catches up).
  if (paper.source === "CT") {
    // Fire and forget: the save never waits for it (the nightly sweep catches up on a failure).
    void import("../../homework-integrity/services/IntegrityService")
      .then((m) => m.recomputeForPaper(paper._id, paper.academicYearId))
      .catch((err) => console.error(`[mastery] homework-integrity recompute failed for ${paper.paperId}:`, err));
  }
}

/**
 * Save exceptions for any number of students. Each row REPLACES that student's exceptions; a
 * row with nothing in it removes them. On a CONFIRMED paper the saved students' evidence is
 * superseded and rewritten at once (a correction).
 */
export async function saveResults(paperId: string, rows: ResultInput[], auth: Auth): Promise<{ saved: number; evidenceRows: number }> {
  const paper = await loadPaperFor(paperId, auth);
  const tracker = await trackerMode(paper); // AL-4: switch on + a tracker-linked paper
  const roster = new Set((await paperRoster(paper, await rosterOf(paper.sectionId))).map((s) => String(s._id)));
  const tags = new Map((await liveTags()).map((t) => [t.code, t as TagLike & { appliesTo: string }]));
  for (const r of rows) {
    const bad = validateResult(paper, r, roster, tags);
    if (bad) throw new MasteryWorkError(bad);
  }
  // PR-C: after confirmation a linked sheet's correction re-writes the class-test total — refuse first
  // when that would change a submitted / published result (a total-neutral change is fine).
  let ctNext: Map<string, CtOutcome> | null = null;
  if (paper.links?.classTestId && paper.entryState === "CONFIRMED") {
    ctNext = new Map(rows.map((r) => [r.studentId, ctOutcomeOf(paper, isEmptyResult(r) ? null : r)]));
    const locked = await lockedChangeMessage(paper.links.classTestId, ctNext);
    if (locked) throw new MasteryWorkError(locked);
  }
  const by = Types.ObjectId.isValid(auth.userId) ? oid(auth.userId) : undefined;
  // D-#954: after confirmation, whoever entered each changed result owns the correction.
  const priorEntrants =
    paper.entryState === "CONFIRMED"
      ? await MasteryResult.find({ paperId: paper._id, studentId: { $in: rows.map((r) => oid(r.studentId)) } }).select("enteredBy").lean()
      : [];
  for (const r of rows) {
    const key = { paperId: paper._id, studentId: oid(r.studentId) };
    if (isEmptyResult(r)) {
      await MasteryResult.deleteOne(key);
      continue;
    }
    await MasteryResult.updateOne(
      key,
      {
        $set: {
          status: r.status ?? undefined,
          items: (r.items ?? [])
            .filter((i) => (i.marks !== null && i.marks !== undefined) || i.rework || (i.tags ?? []).length > 0)
            .map((i) => ({ itemNo: i.itemNo, marks: i.marks ?? undefined, rework: i.rework ?? undefined, tags: [...new Set(i.tags ?? [])] })),
          workRework: Boolean(r.workRework),
          workTags: [...new Set(r.workTags ?? [])],
          rubric: (r.rubric ?? []).filter((x) => x.step !== 4),
          note: r.note?.trim() || undefined,
          enteredBy: by,
        },
      },
      { upsert: true },
    );
  }
  let evidenceRows = 0;
  if (paper.entryState === "CONFIRMED") {
    evidenceRows = (await writeEvidenceFor(paper, rows.map((r) => r.studentId))).rows;
    await afterEvidence(paper);
    if (ctNext && paper.links?.classTestId) await syncClassTestResults(paper.links.classTestId, ctNext, auth.userId);
    // AL-4 (§3.1): a correction rewrites ONLY these children's totals on the tracker.
    if (tracker) await (await import("./HomeworkPaperService")).writeBackTrackers(paper, rows.map((r) => r.studentId), auth.userId);
  }
  void writeAudit({
    eventKind: "MASTERY_RESULTS_SAVED",
    actorId: auth.userId,
    actorRole: auth.role,
    targetKind: "MasteryPaper",
    targetId: paper._id,
    meta: { paperId, students: rows.length, correction: paper.entryState === "CONFIRMED" },
  });
  const perEntrant = new Map<string, number>();
  for (const p of priorEntrants) if (p.enteredBy) perEntrant.set(String(p.enteredBy), (perEntrant.get(String(p.enteredBy)) ?? 0) + 1);
  // AL-4 (AC-B5): a child who was at full marks has no entrant of their own — the confirmer owns that correction.
  if (tracker && paper.entryState === "CONFIRMED" && paper.confirmedBy) {
    const unowned = rows.length - priorEntrants.filter((p) => p.enteredBy).length;
    if (unowned > 0 && perEntrant.size === 0) perEntrant.set(String(paper.confirmedBy), unowned);
  }
  for (const [owner, n] of perEntrant) {
    await recordPlaceMistake({
      kind: "MASTERY_CORRECTION",
      refKey: String(paper._id),
      ownerId: owner,
      correctedBy: auth.userId,
      at: appNow(),
      line: `নিশ্চিত করার পর ${n} জন শিক্ষার্থীর ফল বদলানো হয়েছে`,
    });
  }
  return { saved: rows.length, evidenceRows };
}

export interface ConfirmSummary {
  paperId: string;
  students: number;
  evidenceRows: number;
  skipped: number;
  behaviourNotes: number;
}

/** "সব ঠিক আছে": every present student without a row has full marks; evidence is written. */
export async function confirmPaper(paperId: string, auth: Auth): Promise<ConfirmSummary> {
  const paper = await loadPaperFor(paperId, auth);
  if (paper.entryState === "CONFIRMED") throw new MasteryWorkError("এই কাজটি আগেই নিশ্চিত করা হয়েছে।");
  // AL-4 (switch on, a tracker-linked paper): §3.1 guard 1 — every original record must have left GIVEN / DUE first.
  const tracker = await trackerMode(paper);
  const hp = tracker ? await import("./HomeworkPaperService") : null;
  if (hp) await hp.assertRecordsAccountedFor(paper);
  const everyone = await rosterOf(paper.sectionId);
  const ids = (await paperRoster(paper, everyone)).map((s) => String(s._id));
  // PR-C: a linked sheet first checks the test is printed and its day has come, and that no submitted /
  // published result would change; after confirming it writes every roster student's total.
  let ctNext: Map<string, CtOutcome> | null = null;
  if (paper.links?.classTestId) {
    const test = await linkedTestOf(paper);
    if (!test) throw new MasteryWorkError("যুক্ত ক্লাস টেস্টটি পাওয়া যায়নি।");
    const notReady = testNotReadyMessage(test);
    if (notReady) throw new MasteryWorkError(notReady);
    ctNext = await storedOutcomes(paper, ids);
    const locked = await lockedChangeMessage(paper.links.classTestId, ctNext);
    if (locked) throw new MasteryWorkError(locked);
  }
  const res = await writeEvidenceFor(paper, ids);
  paper.entryState = "CONFIRMED";
  paper.confirmedAt = appNow();
  paper.confirmedBy = Types.ObjectId.isValid(auth.userId) ? oid(auth.userId) : undefined;
  await paper.save();
  await afterEvidence(paper);
  // AL-4 (§3.1): the totals, SUBMITTED → CHECKED and the internal result go back to the tracker records.
  if (hp) await hp.writeBackTrackers(paper, ids, auth.userId);
  const ctWritten = ctNext && paper.links?.classTestId ? await syncClassTestResults(paper.links.classTestId, ctNext, auth.userId) : 0;
  void writeAudit({
    eventKind: "MASTERY_PAPER_CONFIRMED",
    actorId: auth.userId,
    actorRole: auth.role,
    targetKind: "MasteryPaper",
    targetId: paper._id,
    meta: { paperId, students: ids.length, evidenceRows: res.rows, skipped: res.skipped, behaviourNotes: res.behaviour, classTestResults: ctWritten },
  });
  return { paperId, students: ids.length, evidenceRows: res.rows, skipped: res.skipped, behaviourNotes: res.behaviour };
}

// ---------------------------------------------------------------------------
// Pickers
// ---------------------------------------------------------------------------

export interface HomeworkLinkOption {
  hwItemId: string;
  hwId: string;
  date: string;
  description: string | null;
}

/** The section × subject's homework items of the last 21 days — to link a sheet to its tracker row. */
export async function homeworkLinkOptions(sectionId: string, subject: MasterySubject, auth: Auth): Promise<HomeworkLinkOption[]> {
  const ctx = await sectionContext(sectionId);
  await assertMayWork(auth, ctx.sectionId, subject, appNow());
  const since = new Date(Date.now() - 21 * 86_400_000);
  const rows = await HomeworkItem.find({ sectionId: ctx.sectionId, subject, dateGiven: { $gte: since } })
    .select("hwId dateGiven description")
    .sort({ dateGiven: -1 })
    .lean(); // bounded by the window: one item per section × subject × day (unique index)
  return rows.map((h) => ({
    hwItemId: String(h._id),
    hwId: h.hwId,
    date: new Date(h.dateGiven).toISOString().slice(0, 10),
    description: h.description ?? null,
  }));
}

// ---------------------------------------------------------------------------
// PR-C — class tests a CT sheet can be linked to (D-#1317)
// ---------------------------------------------------------------------------

export interface ClassTestLinkOption {
  classTestId: string;
  ctId: string;
  testNumber: number;
  examDate: string;
  totalMarks: number;
  status: string;
}

/**
 * The section × subject's section-anchored class tests (REQUESTED or PRINTED) dated from 30 days ago
 * onwards that have no sheet yet — to link a CT sheet to (mirrors `homeworkLinkOptions`).
 */
export async function classTestLinkOptions(sectionId: string, subject: MasterySubject, auth: Auth): Promise<ClassTestLinkOption[]> {
  const ctx = await sectionContext(sectionId);
  await assertMayWork(auth, ctx.sectionId, subject, appNow());
  const since = new Date(Date.now() - 30 * 86_400_000);
  const tests = await ClassTest.find({
    sectionId: ctx.sectionId, subjectGroupId: null, subject, status: { $in: ["REQUESTED", "PRINTED"] }, examDate: { $gte: since },
  })
    .select("ctId testNumber examDate totalMarks status")
    .sort({ examDate: -1 })
    .lean(); // bounded by the window: a few tests per section × subject × month
  const taken = new Set(
    (await MasteryPaper.find({ "links.classTestId": { $in: tests.map((t) => t._id) } }).select("links.classTestId").lean()).map((p) =>
      String(p.links?.classTestId),
    ),
  );
  return tests
    .filter((t) => !taken.has(String(t._id)))
    .map((t) => ({
      classTestId: String(t._id), ctId: t.ctId, testNumber: t.testNumber,
      examDate: new Date(t.examDate).toISOString().slice(0, 10), totalMarks: t.totalMarks, status: t.status,
    }));
}

export interface ClassTestSheetLink {
  /** Mastery is switched on for the test's class × subject × year — the row shows only then. */
  enabled: boolean;
  paperId: string | null;
  entryState: string | null;
  sectionId: string | null;
  classLevel: number | null;
  /** AL-6 (AC-F1): a mastery-ON class test of a শাখা with no linked question sheet (switch on) — the screen warns, it never blocks. */
  noSheetWarning: boolean;
}

/** The class-test screens' read: is mastery on here, and which sheet (if any) owns this test's totals. */
export async function classTestSheetLink(classTestId: string): Promise<ClassTestSheetLink> {
  const none: ClassTestSheetLink = { enabled: false, paperId: null, entryState: null, sectionId: null, classLevel: null, noSheetWarning: false };
  if (!Types.ObjectId.isValid(classTestId)) return none;
  const test = await ClassTest.findById(classTestId).select("sectionId subjectGroupId subject status").lean();
  if (!test || !test.sectionId || test.subjectGroupId) return none;
  const ctx = await sectionContext(String(test.sectionId)).catch(() => null);
  if (!ctx) return none;
  const cls = await Class.findById(ctx.classId).select("level").lean();
  const enabled = await isMasteryEnabled(ctx.academicYearId, ctx.classToken, test.subject as MasterySubject);
  const paper = await MasteryPaper.findOne({ "links.classTestId": test._id }).select("paperId entryState").lean();
  return {
    enabled,
    paperId: paper?.paperId ?? null,
    entryState: paper?.entryState ?? null,
    sectionId: String(ctx.sectionId),
    classLevel: (cls?.level as number | undefined) ?? null,
    // The warning is for a live test (not cancelled) the sheet could still be linked to; only with the release switch on.
    noSheetWarning: enabled && !paper && (test.status === "REQUESTED" || test.status === "PRINTED") && (await isLoop2027On()),
  };
}
