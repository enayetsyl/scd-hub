/**
 * ExamScriptGroupService — one script handover that spans several classes (owner 2 Dec 2026).
 *
 * Arabic is checked BOOK-wise (Book 1 / 2 / 3 / Quranic), not class-wise: Office collects, say, the
 * 15 Book 1 scripts of Classes 1–3 and gives them to one teacher. Marks and custody stay per paper
 * (one ExamPaper per class), so the handover is stored as one ordinary ExamScriptBatch per class,
 * tied together by a shared `groupId`. Everything a batch does is unchanged; this service only adds
 * the "all at once" steps:
 *
 *   create  → validate every class first (all-or-nothing), then one batch per class (quiet custody
 *             handovers) + ONE notice to the teacher with the total;
 *   accept  → the teacher's ONE count; equal to the total → every class accepted with its own count;
 *             different → refused, the teacher counts class by class (the old per-batch accept keeps
 *             the custody DISPUTED rule exact per paper);
 *   submit  → every class submitted (all saved first) + ONE notice to Office;
 *   return  → the teacher's ONE count back; equal → every class returned (quiet) + ONE notice;
 *   receive → Office's ONE count; equal → every class received; different → class by class.
 */
import { Types } from "mongoose";
import { isOralOnly } from "../examDefaults";
import { ExamScriptBatch, SCRIPT_BATCH_OPEN, type IExamScriptBatch } from "../models/ExamScriptBatch";
import { ExamPaper, type IExamPaper } from "../models/ExamPaper";
import { Exam } from "../models/Exam";
import { ExamCustodyEvent } from "../models/ExamCustodyEvent";
import { Student } from "../../foundation/models/Student";
import { Class } from "../../foundation/models/Class";
import { User } from "../../foundation/models/User";
import { AcademicYear } from "../../foundation/models/AcademicYear";
import { ExamError } from "./ExamService";
import { emit } from "../../notifications/services/NotificationService";
import { bnNum } from "../../../lib/bnNum";
import { personName } from "../../../lib/personName";
import { arabicSchemeSetFor, schemeCodeForClassLevel, schemeCodeForGroupLevel } from "../arabicSchemes";
import { arabicGroupLevels } from "./ExamPaperQuestionService";
import {

  acceptScriptBatch,
  persistCheckedBatch,
  receiveScriptBatch,
  returnScriptBatch,
  submitBatchQuietly,
  validateNewBatch,
} from "./ExamScriptBatchService";

export const MY_SCRIPTS_SCREEN_TARGET = "ExamsTab/MyExamScriptBatches";

const idStr = (v: unknown): string => String(v);
const DONE = ["SUBMITTED", "RETURNED"];

export interface SubjectRosterRow {
  id: string;
  schoolId: string;
  name: string;
  paperId: string;
  classId: string;
  className: string;
  classLevel: number;
  /** ARABIC only: NUR | KG | BOOK1 | BOOK2 | BOOK3 | QURANIC (null = no group / other subject). */
  bookCode: string | null;
  bookLabel: string | null;
  /** Rounds in which this student's script is already in a (non-cancelled) batch. */
  takenRounds: number[];
  /** Rounds whose check is submitted / returned. */
  doneRounds: number[];
  /** Teachers who already checked this student in any round (a later round needs someone else). */
  checkerIds: string[];
}

async function examYear(examId: string): Promise<{ year: number | null; term: string; startDateKey?: string | null } | null> {
  const exam = await Exam.findById(examId);
  if (!exam) return null;
  const ay = await AcademicYear.findById(exam.academicYearId);
  const m = ay?.label?.match(/\d{4}/);
  return { year: m ? Number(m[0]) : ay ? ay.startDate.getUTCFullYear() : null, term: exam.term, startDateKey: exam.startDateKey };
}

/** Every student who sits `subject` in this exam, across all classes, with their book and batch state. */
export async function examSubjectRoster(examId: string, subject: string): Promise<SubjectRosterRow[]> {
  const papers = (await ExamPaper.find({ examId: new Types.ObjectId(examId), subject })).filter((p) => !p.tabulatedAt && !isOralOnly(p));
  if (!papers.length) return [];
  const classes = await Class.find({ _id: { $in: [...new Set(papers.map((p) => idStr(p.classId)))] } });
  const cById = new Map(classes.map((c) => [idStr(c._id), c]));

  const rows: Array<{ paper: IExamPaper; student: { _id: unknown; schoolId?: string; name?: string; nameBn?: string } }> = [];
  for (const paper of papers) {
    const filter: Record<string, unknown> = { classId: paper.classId, active: true };
    if (paper.sectionId) filter.sectionId = paper.sectionId;
    for (const s of await Student.find(filter)) rows.push({ paper, student: s as never });
  }
  const studentIds = rows.map((r) => idStr(r.student._id));

  let levels = new Map<string, string>();
  let set: ReturnType<typeof arabicSchemeSetFor> = null;
  if (subject === "ARABIC") {
    const yt = await examYear(examId);
    set = yt && yt.year !== null ? arabicSchemeSetFor(yt.year, yt.term as never) : null;
    levels = await arabicGroupLevels(studentIds, yt?.startDateKey);
  }

  const batches = await ExamScriptBatch.find({
    paperId: { $in: papers.map((p) => p._id) },
    status: { $in: [...SCRIPT_BATCH_OPEN] },
  });
  const key = (paperId: string, sid: string): string => `${paperId}:${sid}`;
  const taken = new Map<string, Set<number>>();
  const done = new Map<string, Set<number>>();
  const checkers = new Map<string, Set<string>>();
  for (const b of batches) {
    for (const s of b.studentIds) {
      const k = key(idStr(b.paperId), idStr(s));
      if (!taken.has(k)) taken.set(k, new Set());
      taken.get(k)!.add(b.round);
      if (DONE.includes(b.status)) {
        if (!done.has(k)) done.set(k, new Set());
        done.get(k)!.add(b.round);
      }
      if (!checkers.has(k)) checkers.set(k, new Set());
      checkers.get(k)!.add(idStr(b.teacherUserId));
    }
  }

  return rows
    .map(({ paper, student }) => {
      const cls = cById.get(idStr(paper.classId));
      const sid = idStr(student._id);
      const k = key(idStr(paper._id), sid);
      let bookCode: string | null = null;
      if (subject === "ARABIC" && cls) {
        bookCode = schemeCodeForClassLevel(cls.level) ?? schemeCodeForGroupLevel(levels.get(sid));
      }
      return {
        id: sid,
        schoolId: student.schoolId ?? "",
        name: personName(student as { name?: string; nameBn?: string }),
        paperId: idStr(paper._id),
        classId: idStr(paper.classId),
        className: cls?.nameBn ?? "",
        classLevel: cls?.level ?? 0,
        bookCode,
        bookLabel: bookCode ? (set?.[bookCode as keyof typeof set]?.bookLabel ?? bookCode) : null,
        takenRounds: [...(taken.get(k) ?? [])].sort(),
        doneRounds: [...(done.get(k) ?? [])].sort(),
        checkerIds: [...(checkers.get(k) ?? [])],
      };
    })
    .sort((a, b) => a.classLevel - b.classLevel || Number(a.schoolId) - Number(b.schoolId) || a.schoolId.localeCompare(b.schoolId));
}

export interface CreateGroupInput {
  examId: string;
  subject: string;
  round: number;
  teacherUserId: string;
  studentIds: string[];
}

/** One handover across classes. Every class is checked before anything is written. */
export async function createScriptBatchGroup(input: CreateGroupInput, actorId: string): Promise<IExamScriptBatch[]> {
  const ids = [...new Set(input.studentIds)];
  if (!ids.length) throw new ExamError("অন্তত একজন শিক্ষার্থী বাছাই করুন");
  const roster = await examSubjectRoster(input.examId, input.subject);
  const paperOf = new Map(roster.map((r) => [r.id, r]));
  const byPaper = new Map<string, string[]>();
  for (const sid of ids) {
    const r = paperOf.get(sid);
    if (!r) throw new ExamError("এক বা একাধিক শিক্ষার্থী এই বিষয়ের পরীক্ষার তালিকায় নেই");
    if (!byPaper.has(r.paperId)) byPaper.set(r.paperId, []);
    byPaper.get(r.paperId)!.push(sid);
  }

  // All-or-nothing: every class passes every rule before the first batch is written.
  const checked = [];
  for (const [paperId, studentIds] of byPaper) {
    checked.push(await validateNewBatch({ paperId, round: input.round, teacherUserId: input.teacherUserId, studentIds }, actorId));
  }

  const groupId = new Types.ObjectId();
  const made: IExamScriptBatch[] = [];
  for (const c of checked) made.push(await persistCheckedBatch(c, input.teacherUserId, actorId, { quiet: true, groupId }));

  try {
    const parts = byPaper.size > 1 ? `: ${classBreakdown(roster, made)}` : "";
    await emit({
      recipientUserId: input.teacherUserId,
      kind: "EXAM_CUSTODY_HANDOVER",
      titleBn: "খাতা গ্রহণ করুন",
      bodyBn: `আপনাকে ${bnNum(ids.length)}টি খাতা দেওয়া হয়েছে${parts}। "আমার খাতা" পর্দায় গুনে একবারে গ্রহণ করুন।`,
      refs: { examId: input.examId, screenTarget: MY_SCRIPTS_SCREEN_TARGET },
      dedupeKey: `exam-script-group:${idStr(groupId)}`,
    });
  } catch (err) {
    console.error("[ExamScriptGroup] notice failed (ignored):", err);
  }
  return made;
}

function classBreakdown(roster: SubjectRosterRow[], batches: IExamScriptBatch[]): string {
  const name = new Map(roster.map((r) => [r.paperId, r.className]));
  return batches.map((b) => `${name.get(idStr(b.paperId)) ?? ""} ${bnNum(b.studentIds.length)}টি`).join(", ");
}

async function groupBatches(groupId: string): Promise<IExamScriptBatch[]> {
  if (!Types.ObjectId.isValid(groupId)) throw new ExamError("খাতার দল পাওয়া যায়নি");
  const rows = await ExamScriptBatch.find({ groupId: new Types.ObjectId(groupId), status: { $ne: "CANCELLED" } }).sort({ issuedAt: 1 });
  if (!rows.length) throw new ExamError("খাতার দল পাওয়া যায়নি");
  return rows;
}

const total = (rows: IExamScriptBatch[]): number => rows.reduce((s, b) => s + b.studentIds.length, 0);

/** The teacher's ONE count for the whole handover. */
export async function acceptScriptBatchGroup(groupId: string, countedCount: number, actorId: string): Promise<IExamScriptBatch[]> {
  const rows = await groupBatches(groupId);
  if (rows.some((b) => idStr(b.teacherUserId) !== actorId)) throw new ExamError("এই খাতা আপনাকে দেওয়া হয়নি");
  const waiting = rows.filter((b) => b.status === "ISSUED");
  if (!waiting.length) throw new ExamError("এই খাতা আগেই গ্রহণ করা হয়েছে");
  const expected = total(waiting);
  if (countedCount !== expected) {
    throw new ExamError(
      `দেওয়া হয়েছে ${bnNum(expected)}টি, আপনি গুনেছেন ${bnNum(countedCount)}টি — নিচে শ্রেণি অনুযায়ী আলাদা করে গুনে গ্রহণ করুন`,
    );
  }
  const out: IExamScriptBatch[] = [];
  for (const b of waiting) out.push(await acceptScriptBatch(idStr(b._id), b.studentIds.length, null, actorId));
  return out;
}

/** Submit every class of the handover at once — every student saved first. */
export async function submitScriptBatchGroup(groupId: string, actorId: string): Promise<IExamScriptBatch[]> {
  const rows = await groupBatches(groupId);
  if (rows.some((b) => idStr(b.teacherUserId) !== actorId)) throw new ExamError("এই খাতা আপনাকে দেওয়া হয়নি");
  const open = rows.filter((b) => b.status === "ACCEPTED");
  if (!open.length) throw new ExamError(rows.some((b) => b.status === "ISSUED") ? "আগে খাতা গ্রহণ করুন" : "এই খাতা আগেই জমা হয়েছে");
  if (rows.some((b) => b.status === "ISSUED")) throw new ExamError("আগে সব খাতা গ্রহণ করুন");
  // submitBatchQuietly checks "everyone saved" per class; check all classes before submitting any.
  const out: IExamScriptBatch[] = [];
  for (const b of open) out.push(await submitBatchQuietly(b, actorId, { dryRun: true }));
  out.length = 0;
  for (const b of open) out.push(await submitBatchQuietly(b, actorId, { dryRun: false }));

  try {
    const teacher = (await User.findById(actorId)) as { nameBn?: string; name?: string } | null;
    const who = teacher?.nameBn ?? teacher?.name ?? "শিক্ষক";
    const round = open[0].round;
    await emit({
      recipientUserId: idStr(open[0].issuedBy),
      kind: "SCHOOL_NOTICE",
      titleBn: round === 1 ? "খাতার নম্বর জমা হয়েছে" : "খাতার চেক জমা হয়েছে",
      bodyBn: `${who} ${bnNum(total(open))}টি খাতার ${round === 1 ? "নম্বর" : "চেক"} জমা দিয়েছেন। খাতা ফেরত নিতে "একসাথে খাতা বণ্টন" পর্দা দেখুন।`,
      refs: { screenTarget: GROUP_SCREEN_TARGET },
      dedupeKey: `exam-script-group-submitted:${groupId}`,
    });
  } catch (err) {
    console.error("[ExamScriptGroup] submit notice failed (ignored):", err);
  }
  return out;
}

export const GROUP_SCREEN_TARGET = "ExamsTab/ExamScriptGroupGive";

/** The teacher gives every class back at once, with ONE count. */
export async function returnScriptBatchGroup(groupId: string, count: number, actorId: string): Promise<IExamScriptBatch[]> {
  const rows = await groupBatches(groupId);
  if (rows.some((b) => idStr(b.teacherUserId) !== actorId)) throw new ExamError("এই খাতা আপনাকে দেওয়া হয়নি");
  if (rows.some((b) => b.status !== "SUBMITTED" && b.status !== "RETURNED")) throw new ExamError("আগে সব খাতার নম্বর জমা দিন, তারপর ফেরত দিন");
  const toReturn = rows.filter((b) => b.status === "SUBMITTED" && !b.returnCustodyEventId);
  if (!toReturn.length) throw new ExamError("খাতা ফেরতের তথ্য আগেই দেওয়া হয়েছে");
  const expected = total(toReturn);
  if (count !== expected) {
    throw new ExamError(`খাতা ছিল ${bnNum(expected)}টি, আপনি লিখেছেন ${bnNum(count)}টি — সংখ্যা মিলিয়ে আবার দিন`);
  }
  const out: IExamScriptBatch[] = [];
  for (const b of toReturn) out.push(await returnScriptBatch(idStr(b._id), b.studentIds.length, actorId, true));
  try {
    // Tell the person the scripts were actually handed to (the exam office — owner, 17 Dec 2026), not the issuer.
    const firstEv = out[0]?.returnCustodyEventId ? await ExamCustodyEvent.findById(out[0].returnCustodyEventId) : null;
    await emit({
      recipientUserId: firstEv ? idStr(firstEv.toUserId) : idStr(toReturn[0].issuedBy),
      kind: "EXAM_CUSTODY_HANDOVER",
      titleBn: "খাতা ফেরত — গ্রহণ স্বীকার করুন",
      bodyBn: `${bnNum(expected)}টি খাতা আপনার কাছে ফেরত দেওয়া হয়েছে। "একসাথে খাতা বণ্টন" পর্দায় গুনে একবারে গ্রহণ করুন।`,
      refs: { screenTarget: GROUP_SCREEN_TARGET },
      dedupeKey: `exam-script-group-returned:${groupId}`,
    });
  } catch (err) {
    console.error("[ExamScriptGroup] return notice failed (ignored):", err);
  }
  return out;
}

/** Office counts the whole handover back in with ONE count. */
export async function receiveScriptBatchGroup(groupId: string, countedCount: number, actorId: string): Promise<IExamScriptBatch[]> {
  const rows = await groupBatches(groupId);
  const waiting = rows.filter((b) => b.status === "SUBMITTED" && b.returnCustodyEventId);
  if (!waiting.length) throw new ExamError("ফেরত নেওয়ার মতো খাতা নেই");
  // What the teacher declared on each return (normally the class's own count).
  const evs = await ExamCustodyEvent.find({ _id: { $in: waiting.map((b) => b.returnCustodyEventId) } });
  const declared = new Map(evs.map((e) => [idStr(e._id), e.declaredCount]));
  const declOf = (b: IExamScriptBatch): number => declared.get(idStr(b.returnCustodyEventId)) ?? b.studentIds.length;
  const expected = waiting.reduce((s, b) => s + declOf(b), 0);
  if (countedCount !== expected) {
    throw new ExamError(
      `শিক্ষক ফেরত দিয়েছেন ${bnNum(expected)}টি, আপনি গুনেছেন ${bnNum(countedCount)}টি — "খাতা বণ্টন" পর্দায় শ্রেণি অনুযায়ী আলাদা করে গ্রহণ করুন`,
    );
  }
  const out: IExamScriptBatch[] = [];
  for (const b of waiting) out.push(await receiveScriptBatch(idStr(b._id), declOf(b), null, actorId));
  return out;
}

/** Every multi-class handover of the exam (Office list), newest first. */
export async function scriptBatchGroupsForExam(examId: string): Promise<IExamScriptBatch[]> {
  return ExamScriptBatch.find({ examId: new Types.ObjectId(examId), groupId: { $exists: true } }).sort({ issuedAt: -1 });
}
