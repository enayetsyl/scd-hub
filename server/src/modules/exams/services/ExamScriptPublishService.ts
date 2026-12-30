/**
 * ExamScriptPublishService (D-#1749) — showing a child's scanned term-exam paper to their guardians.
 *
 * Scanning (ExamScriptService) shows nothing by itself. A person with `exam_results:publish` presses
 * publish for the exam: every scanned, not-held paper is "released" and each family gets ONE message.
 * A paper can be held back one by one; a paper whose pages change is taken back until the next publish.
 *
 * {@link isScriptGuardianVisible} is the ONE rule for what a guardian may see. The list and the file
 * gate both go through it. Nothing here reads `student.classId`: after the year change it is the new class.
 */
import { Types } from "mongoose";
import { ROUTINE_SUBJECTS, ROUTINE_SUBJECT_LABELS_BN, callerHasPermission } from "@scd/shared";
import type { AppContext } from "../../../context";
import { ForbiddenError, assertGuardianOfStudent } from "../../../middleware/authz";
import { Exam, type IExam } from "../models/Exam";
import { ExamPaper } from "../models/ExamPaper";
import { ExamScript, type IExamScript } from "../models/ExamScript";
import { Student } from "../../foundation/models/Student";
import { GuardianLink } from "../../foundation/models/GuardianLink";
import { Guardian } from "../../foundation/models/Guardian";
import { StoredFile, type IStoredFile } from "../../platform/models/StoredFile";
import { writeAudit } from "../../platform/services/AuditService";
import { emit } from "../../notifications/services/NotificationService";
import { ExamError } from "./ExamService";
import { isGuardianVisible } from "./ExamPublishService";
import { recentYearIds } from "./recentYears";

/** The same words for every refusal, so the answer never says why (held, another child, not there). */
export const EXAM_SCRIPT_DENIED_BN = "এই খাতা দেখার অনুমতি নেই";

type ScriptState = Pick<IExamScript, "fileIds" | "missing" | "releasedAt" | "hold">;
type ExamState = Pick<IExam, "publishedAt" | "scriptsPublishedAt" | "academicYearId">;

/** The paper itself is ready for families: released, not held, not "khata nei", has pages. */
function isReleased(script: ScriptState): boolean {
  return !!script.releasedAt && !script.hold && !script.missing && (script.fileIds?.length ?? 0) > 0;
}

/** THE guardian rule. `yearIds` is {@link recentYearIds}. Anything missing means no. */
export function isScriptGuardianVisible(exam: ExamState, script: ScriptState, yearIds: readonly Types.ObjectId[]): boolean {
  return (
    isGuardianVisible(exam) &&
    !!exam.scriptsPublishedAt &&
    isReleased(script) &&
    yearIds.some((y) => String(y) === String(exam.academicYearId))
  );
}

/** Staff counts for one paper's script rows. */
export function releaseCounts(scripts: readonly ScriptState[]): { releasedCount: number; waitingCount: number; heldCount: number } {
  let releasedCount = 0;
  let waitingCount = 0;
  let heldCount = 0;
  for (const s of scripts) {
    if (s.hold) heldCount += 1;
    else if (isReleased(s)) releasedCount += 1;
    else if (!s.missing && (s.fileIds?.length ?? 0) > 0) waitingCount += 1;
  }
  return { releasedCount, waitingCount, heldCount };
}

// ---- guardian reads ---------------------------------------------------------------------------

export interface GuardianExamScript {
  subject: string;
  subjectLabelBn: string;
  pages: Array<{ fileId: string; mime: string }>;
}

const subjectOrder = (s: string): number => (ROUTINE_SUBJECTS as readonly string[]).indexOf(s);
const subjectLabel = (s: string): string => (ROUTINE_SUBJECT_LABELS_BN as Record<string, string>)[s] ?? s;

/** One linked child's visible papers for one exam. Anything not visible is simply absent. */
export async function guardianExamScripts(ctx: AppContext, studentId: string, examId: string): Promise<GuardianExamScript[]> {
  if (!Types.ObjectId.isValid(studentId)) throw new ForbiddenError(EXAM_SCRIPT_DENIED_BN);
  await assertGuardianOfStudent(ctx, studentId);
  if (!Types.ObjectId.isValid(examId)) return [];
  const exam = await Exam.findById(examId).lean<IExam>();
  if (!exam) return [];
  const years = await recentYearIds();
  const scripts = (await ExamScript.find({ examId, studentId }).lean<IExamScript[]>()).filter((s) =>
    isScriptGuardianVisible(exam, s, years),
  );
  if (!scripts.length) return [];
  const [papers, files] = await Promise.all([
    ExamPaper.find({ _id: { $in: scripts.map((s) => s.paperId) } }).select("subject").lean(),
    StoredFile.find({ _id: { $in: scripts.flatMap((s) => s.fileIds) }, kind: "exam_script" }).select("mime").lean(),
  ]);
  const subjectOf = new Map(papers.map((p) => [String(p._id), p.subject]));
  const mimeOf = new Map(files.map((f) => [String(f._id), f.mime]));
  return scripts
    .flatMap((s) => {
      const subject = subjectOf.get(String(s.paperId));
      const pages = s.fileIds.flatMap((id) => {
        const mime = mimeOf.get(String(id));
        return mime ? [{ fileId: String(id), mime }] : [];
      });
      return subject && pages.length ? [{ subject, subjectLabelBn: subjectLabel(subject), pages }] : [];
    })
    .sort((a, b) => subjectOrder(a.subject) - subjectOrder(b.subject));
}

/** `GET /files/:id` for kind `exam_script`: the scan desk and exam readers, or the child's own
 *  guardian while the paper is visible. Every refusal to a guardian reads the same. */
export async function assertExamScriptReadAccess(ctx: AppContext, file: Pick<IStoredFile, "_id">): Promise<void> {
  const denied = (): ForbiddenError => new ForbiddenError(EXAM_SCRIPT_DENIED_BN);
  if (!ctx.auth) throw denied();
  if (ctx.auth.role !== "GUARDIAN") {
    if (callerHasPermission(ctx.auth, "class_test_script:scan") || callerHasPermission(ctx.auth, "exam_results:view")) return;
    throw denied();
  }
  const script = await ExamScript.findOne({ fileIds: file._id }).lean<IExamScript>();
  if (!script) throw denied();
  try {
    await assertGuardianOfStudent(ctx, String(script.studentId));
  } catch (err) {
    if (err instanceof ForbiddenError) throw denied();
    throw err;
  }
  const exam = await Exam.findById(script.examId).lean<IExam>();
  if (!exam || !isScriptGuardianVisible(exam, script, await recentYearIds())) throw denied();
}

// ---- staff: state, publish, unpublish, hold ----------------------------------------------------

export interface ExamScriptPublishState {
  examId: string;
  resultsPublished: boolean;
  published: boolean;
  publishedAt: string | null;
  /** Papers families can open right now. */
  showingCount: number;
  /** Papers families would have after publishing now (released + new). */
  readyCount: number;
  /** Scanned papers the next publish would add. */
  newCount: number;
  heldCount: number;
  /** Children whose families can open a paper right now. */
  showingChildren: number;
  /** Children whose families would see papers after publishing now. */
  publishChildren: number;
  /** Children whose families would get a message. */
  messageChildren: number;
}

const releasableFilter = (examId: Types.ObjectId) => ({
  examId,
  "fileIds.0": { $exists: true },
  missing: { $ne: true },
  hold: null,
  releasedAt: null,
});

const releasedFilter = (examId: Types.ObjectId) => ({
  examId,
  "fileIds.0": { $exists: true },
  missing: { $ne: true },
  hold: null,
  releasedAt: { $ne: null },
});

async function loadExam(examId: string): Promise<IExam> {
  const exam = Types.ObjectId.isValid(examId) ? await Exam.findById(examId).lean<IExam>() : null;
  if (!exam) throw new ExamError("পরীক্ষাটি পাওয়া যায়নি");
  return exam;
}

/** Who is told about a child's paper: every active guardian on an active link, for a child still
 *  in the school (the rule of the result notice, `notifyGuardiansOfResults`). */
async function recipientsOf(studentIds: Types.ObjectId[]): Promise<Array<{ studentId: string; guardianId: string; name: string }>> {
  if (!studentIds.length) return [];
  const students = await Student.find({ _id: { $in: studentIds }, active: true }).select("name nameBn").lean();
  const nameOf = new Map(students.map((s) => [String(s._id), s.nameBn?.trim() || s.name]));
  const links = await GuardianLink.find({ studentId: { $in: students.map((s) => s._id) }, active: { $ne: false } })
    .select("guardianId studentId")
    .lean();
  const guardians = await Guardian.find({ _id: { $in: links.map((l) => l.guardianId) }, active: { $ne: false } })
    .select("_id")
    .lean();
  const active = new Set(guardians.map((g) => String(g._id)));
  return links
    .filter((l) => active.has(String(l.guardianId)))
    .map((l) => ({ studentId: String(l.studentId), guardianId: String(l.guardianId), name: nameOf.get(String(l.studentId)) ?? "" }));
}

export async function examScriptPublishState(examId: string): Promise<ExamScriptPublishState> {
  const exam = await loadExam(examId);
  const [scripts, years] = await Promise.all([ExamScript.find({ examId: exam._id }).lean<IExamScript[]>(), recentYearIds()]);
  const inWindow = years.some((y) => String(y) === String(exam.academicYearId));
  const showing = scripts.filter((s) => isScriptGuardianVisible(exam, s, years));
  const fresh = inWindow ? scripts.filter((s) => !s.hold && !s.missing && !s.releasedAt && (s.fileIds?.length ?? 0) > 0) : [];
  const after = inWindow ? [...scripts.filter(isReleased), ...fresh] : [];
  const childrenWithFamily = async (rows: IExamScript[]): Promise<number> =>
    new Set((await recipientsOf(rows.map((s) => s.studentId))).map((r) => r.studentId)).size;
  return {
    examId: String(exam._id),
    resultsPublished: isGuardianVisible(exam),
    published: !!exam.scriptsPublishedAt,
    publishedAt: exam.scriptsPublishedAt?.toISOString() ?? null,
    showingCount: showing.length,
    readyCount: after.length,
    newCount: fresh.length,
    heldCount: releaseCounts(scripts).heldCount,
    showingChildren: await childrenWithFamily(showing),
    publishChildren: await childrenWithFamily(after),
    messageChildren: await childrenWithFamily(fresh),
  };
}

export const examScriptDedupeKey = (examId: string, seq: number, studentId: string, guardianId: string) =>
  `exam-script-published:${examId}:${seq}:${studentId}:${guardianId}`;

/** One message per child and guardian for the papers released in publish number `seq`. Safe to run
 *  again: the dedupe key stops a second message. */
async function sendScriptMessages(examId: Types.ObjectId, seq: number): Promise<void> {
  const exam = await Exam.findById(examId).lean<IExam>();
  if (!exam) return;
  const years = await recentYearIds();
  const scripts = (await ExamScript.find({ examId, releasedSeq: seq }).lean<IExamScript[]>()).filter((s) =>
    isScriptGuardianVisible(exam, s, years),
  );
  if (!scripts.length) return;
  const papers = await ExamPaper.find({ _id: { $in: scripts.map((s) => s.paperId) } }).select("subject").lean();
  const subjectOf = new Map(papers.map((p) => [String(p._id), p.subject]));
  const subjects = new Map<string, Set<string>>();
  for (const s of scripts) {
    const subject = subjectOf.get(String(s.paperId));
    if (!subject) continue;
    const mine = subjects.get(String(s.studentId)) ?? new Set<string>();
    subjects.set(String(s.studentId), mine.add(subject));
  }
  for (const r of await recipientsOf(scripts.map((s) => s.studentId))) {
    const mine = [...(subjects.get(r.studentId) ?? [])].sort((a, b) => subjectOrder(a) - subjectOrder(b));
    if (!mine.length) continue;
    try {
      await emit({
        recipientGuardianId: r.guardianId,
        kind: "EXAM_SCRIPT_PUBLISHED",
        titleBn: "পরীক্ষার খাতা দেখুন",
        bodyBn: `${exam.name}: ${r.name}-এর ${mine.map(subjectLabel).join(", ")} বিষয়ের খাতা অ্যাপে প্রকাশিত হয়েছে। ফলাফল পাতা থেকে দেখুন। খাতার নম্বর ও অ্যাপের নম্বর আলাদা হলে অ্যাপের নম্বরই চূড়ান্ত।`,
        refs: { examId: String(exam._id), studentId: r.studentId },
        dedupeKey: examScriptDedupeKey(String(exam._id), seq, r.studentId, r.guardianId),
      });
    } catch (err) {
      console.error("[ExamScriptPublish] paper notice failed for one guardian (ignored):", err);
    }
  }
}

/**
 * Show the exam's scanned papers to the families. Releases every paper with pages that is not held,
 * not missing and not yet released, under publish number `scriptPublishSeq + 1`.
 *
 * Two presses at once: both read the same number, each paper is released by exactly one of the two
 * updates, and both send under the same number, so the dedupe key leaves one message. The number is
 * raised AFTER the release: a press that reads the raised number finds nothing left to release.
 */
export async function publishExamScripts(examId: string, actorId: string, now = new Date()): Promise<ExamScriptPublishState> {
  const exam = await loadExam(examId);
  if (!isGuardianVisible(exam)) throw new ExamError("আগে পরীক্ষার ফলাফল প্রকাশ করতে হবে, তারপর খাতা দেখানো যাবে");
  const years = await recentYearIds();
  if (!years.some((y) => String(y) === String(exam.academicYearId))) {
    throw new ExamError("শুধু এই বছর ও গত বছরের পরীক্ষার খাতা দেখানো যায়");
  }
  const [fresh, already] = await Promise.all([
    ExamScript.countDocuments(releasableFilter(exam._id)),
    ExamScript.countDocuments(releasedFilter(exam._id)),
  ]);
  if (!fresh && !already) {
    throw new ExamError("দেখানোর মতো কোনো খাতা নেই। আগে খাতা স্ক্যান করুন, অথবা আটকানো খাতার আটক তুলে নিন।");
  }

  const seq = (exam.scriptPublishSeq ?? 0) + 1;
  const released = fresh
    ? (await ExamScript.updateMany(releasableFilter(exam._id), { $set: { releasedAt: now, releasedSeq: seq } })).modifiedCount
    : 0;
  const turnedOn = (
    await Exam.updateOne(
      { _id: exam._id, scriptsPublishedAt: null },
      { $set: { scriptsPublishedAt: now, scriptsPublishedBy: new Types.ObjectId(actorId) } },
    )
  ).modifiedCount;
  // The last number any paper carries (also picks up a publish that stopped before raising it).
  const top = await ExamScript.findOne({ examId: exam._id, releasedSeq: { $ne: null } })
    .sort({ releasedSeq: -1 })
    .select("releasedSeq")
    .lean();
  const last = top?.releasedSeq ?? 0;
  if (last) await Exam.updateOne({ _id: exam._id }, { $max: { scriptPublishSeq: last } });

  if (released || turnedOn) {
    await writeAudit({
      eventKind: "EXAM_SCRIPTS_PUBLISHED",
      actorId,
      targetId: exam._id,
      targetKind: "Exam",
      meta: { seq: last, released },
    });
  }
  if (last) {
    try {
      await sendScriptMessages(exam._id, last);
    } catch (err) {
      console.error("[ExamScriptPublish] paper notices failed (ignored):", err); // the papers are already shown
    }
  }
  return examScriptPublishState(examId);
}

/** Hide the exam's papers. Releases are kept, so publishing again shows them without a new message. */
export async function unpublishExamScripts(examId: string, actorId: string): Promise<ExamScriptPublishState> {
  const exam = await loadExam(examId);
  const moved = await Exam.updateOne(
    { _id: exam._id, scriptsPublishedAt: { $ne: null } },
    { $unset: { scriptsPublishedAt: 1, scriptsPublishedBy: 1 } },
  );
  if (!moved.modifiedCount) throw new ExamError("খাতা দেখানো চালু নেই");
  await writeAudit({ eventKind: "EXAM_SCRIPTS_UNPUBLISHED", actorId, targetId: exam._id, targetKind: "Exam", meta: {} });
  return examScriptPublishState(examId);
}

/** Hold one child's paper back (note required), or lift the hold. Allowed for an archived paper too.
 *  A hold takes the release away, so a lifted paper waits for the next publish. */
export async function setExamScriptHold(
  paperId: string,
  studentId: string,
  hold: boolean,
  note: string | null | undefined,
  actorId: string,
  now = new Date(),
): Promise<void> {
  const row =
    Types.ObjectId.isValid(paperId) && Types.ObjectId.isValid(studentId)
      ? await ExamScript.findOne({ paperId, studentId }).lean<IExamScript>()
      : null;
  if (!row || (!row.hold && !(row.fileIds?.length ?? 0))) throw new ExamError("এই শিক্ষার্থীর স্ক্যান করা খাতা নেই");
  const why = (note ?? "").trim();
  if (hold && !why) throw new ExamError("আটকে রাখার কারণ লিখতে হবে");
  if (!hold && !row.hold) return;
  await ExamScript.updateOne(
    { _id: row._id },
    hold
      ? { $set: { hold: { at: now, by: new Types.ObjectId(actorId), note: why } }, $unset: { releasedAt: 1, releasedSeq: 1 } }
      : { $unset: { hold: 1 } },
  );
  await writeAudit({
    eventKind: hold ? "EXAM_SCRIPT_HELD" : "EXAM_SCRIPT_HOLD_LIFTED",
    actorId,
    targetId: row.paperId,
    targetKind: "ExamPaper",
    meta: { examId: String(row.examId), paperId: String(row.paperId), studentId, wasReleased: !!row.releasedAt },
  });
}
