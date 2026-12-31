/**
 * ExamScriptService (EF-3, D-#1692) — the scan desk for term-exam answer scripts, BEFORE they are
 * archived. Mirrors the class-test pattern (ClassTestScriptService): upload pages, tag them to one
 * rostered student, or mark "খাতা নেই". The archive (ArchiveService, source EXAM) refuses a paper
 * until every rostered student is resolved ({@link assertExamScriptsComplete}).
 *
 * Roster = the ACTIVE students of the paper's class; for a paper corrected after publishing or after the
 * year change, the ones who sat the exam (./examClass.ts).
 * A guardian sees a script only after it is published (ExamScriptPublishService, D-#1750); adding or removing
 * a page takes that release away. The resolver gates permissions; this service trusts the actor.
 */
import { Types } from "mongoose";
import { isOralOnly } from "../examDefaults";
import { ROSTER_CLASS_LABELS_BN, ROUTINE_SUBJECT_LABELS_BN, type RosterClassLevel } from "@scd/shared";
import { ExamPaper, type IExamPaper } from "../models/ExamPaper";
import { ExamScript, type IExamScript } from "../models/ExamScript";
import { Class } from "../../foundation/models/Class";
import { Student } from "../../foundation/models/Student";
import { StoredFile } from "../../platform/models/StoredFile";
import { ScriptBundle } from "../../archive/models/ScriptBundle";
import { writeAudit } from "../../platform/services/AuditService";
import { bnNum } from "../../../lib/bnNum";
import { correctionRosters } from "./examClass";
import { releaseCounts } from "./ExamScriptPublishService";

export class ExamScriptError extends Error {}

/** A student's script is a handful of pages; the cap only stops a runaway tag. */
export const MAX_EXAM_SCRIPT_PAGES = 30;

export interface ExamScriptPage {
  fileId: string;
  mime: string;
  originalName: string;
}

export interface ExamScriptStudent {
  studentId: string;
  name: string;
  nameBn: string | null;
  schoolId: string;
  pages: ExamScriptPage[];
  missing: boolean;
  missingNote: string | null;
  /** Released to the guardian by a publish (seen only while the exam's papers are shown). */
  released: boolean;
  /** Kept back from the guardian; staff only. */
  hold: { note: string; at: string } | null;
}

export interface ExamScriptCounts {
  rosterCount: number;
  /** Students with at least one page. */
  scannedCount: number;
  /** Students marked khata nei (and no pages). */
  missingCount: number;
  pageCount: number;
  /** rosterCount - scanned - missing. */
  pendingCount: number;
  complete: boolean;
}

export interface ExamScriptPaperRow extends ExamScriptCounts {
  paperId: string;
  examId: string;
  classId: string;
  classLabelBn: string;
  classLevel: number;
  subject: string;
  subjectLabelBn: string;
  examDateKey: string | null;
  /** The paper's scripts are already filed in the archive. */
  archived: boolean;
  releasedCount: number;
  /** Scanned, not held, not yet released. */
  waitingCount: number;
  heldCount: number;
}

export interface ExamScriptSheet {
  paper: ExamScriptPaperRow;
  students: ExamScriptStudent[];
}

type RosterStudent = { _id: Types.ObjectId; name: string; nameBn?: string; schoolId?: string };

async function loadPaper(paperId: string): Promise<IExamPaper> {
  if (!Types.ObjectId.isValid(paperId)) throw new ExamScriptError("বিষয়পত্রটি পাওয়া যায়নি");
  const paper = await ExamPaper.findById(paperId);
  if (!paper) throw new ExamScriptError("বিষয়পত্রটি পাওয়া যায়নি");
  return paper;
}

async function rosterOf(paper: IExamPaper): Promise<RosterStudent[]> {
  const corrected = (await correctionRosters([paper])).get(paper._id.toString());
  if (corrected) return corrected.required.map((c) => c.student as unknown as RosterStudent);
  return (await Student.find({ classId: paper.classId, active: true })
    .select("name nameBn schoolId")
    .lean()) as unknown as RosterStudent[];
}

/** Student-ID order: ids are mixed ("0059" / "103"), so compare numerically; the school has no roll numbers. */
function idOrder(a: { schoolId: string; name: string }, b: { schoolId: string; name: string }): number {
  const ra = /^\d+$/.test(a.schoolId) ? Number(a.schoolId) : NaN;
  const rb = /^\d+$/.test(b.schoolId) ? Number(b.schoolId) : NaN;
  if (Number.isFinite(ra) && Number.isFinite(rb) && ra !== rb) return ra - rb;
  if (Number.isFinite(ra) !== Number.isFinite(rb)) return Number.isFinite(ra) ? -1 : 1;
  return a.schoolId.localeCompare(b.schoolId) || a.name.localeCompare(b.name);
}

function countsFrom(rosterIds: string[], scripts: IExamScript[]): ExamScriptCounts {
  const byStudent = new Map(scripts.map((s) => [s.studentId.toString(), s]));
  let scanned = 0;
  let missing = 0;
  let pages = 0;
  for (const id of rosterIds) {
    const s = byStudent.get(id);
    const n = s?.fileIds?.length ?? 0;
    pages += n;
    if (n > 0) scanned += 1;
    else if (s?.missing) missing += 1;
  }
  const pending = rosterIds.length - scanned - missing;
  return {
    rosterCount: rosterIds.length,
    scannedCount: scanned,
    missingCount: missing,
    pageCount: pages,
    pendingCount: pending,
    complete: rosterIds.length > 0 && pending === 0,
  };
}

/** The archive gate's numbers for one paper. */
export async function examScriptCompleteness(paperId: string): Promise<ExamScriptCounts> {
  const paper = await loadPaper(paperId);
  const [roster, scripts] = await Promise.all([rosterOf(paper), ExamScript.find({ paperId: paper._id })]);
  return countsFrom(roster.map((s) => s._id.toString()), scripts);
}

/** Throws the Bangla refusal unless every rostered student's script is scanned or marked missing. */
export async function assertExamScriptsComplete(paperId: string): Promise<void> {
  const c = await examScriptCompleteness(paperId);
  if (c.rosterCount === 0) throw new ExamScriptError("এই শ্রেণিতে কোনো শিক্ষার্থী নেই");
  if (!c.complete) {
    throw new ExamScriptError(`সব খাতা স্ক্যান হয়নি — ${bnNum(c.pendingCount)} জনের খাতা বাকি`);
  }
}

async function classInfo(classIds: Types.ObjectId[]): Promise<Map<string, { label: string; level: number }>> {
  const classes = (await Class.find({ _id: { $in: classIds } }).select("level").lean()) as unknown as Array<{
    _id: Types.ObjectId;
    level: RosterClassLevel;
  }>;
  return new Map(
    classes.map((c) => [c._id.toString(), { label: ROSTER_CLASS_LABELS_BN[c.level] ?? String(c.level), level: Number(c.level) }]),
  );
}

function rowFor(
  paper: IExamPaper,
  rosterIds: string[],
  scripts: IExamScript[],
  cls: { label: string; level: number } | undefined,
  archived: boolean,
): ExamScriptPaperRow {
  return {
    paperId: paper._id.toString(),
    examId: paper.examId.toString(),
    classId: paper.classId.toString(),
    classLabelBn: cls?.label ?? "",
    classLevel: cls?.level ?? 99,
    subject: paper.subject,
    subjectLabelBn: ROUTINE_SUBJECT_LABELS_BN[paper.subject] ?? paper.subject,
    examDateKey: paper.examDateKey ?? null,
    archived,
    ...countsFrom(rosterIds, scripts),
    ...releaseCounts(scripts),
  };
}

async function archivedPaperIds(paperIds: Types.ObjectId[]): Promise<Set<string>> {
  const bundles = await ScriptBundle.find({
    "source.kind": "EXAM",
    "source.refId": { $in: paperIds },
    status: { $ne: "VOID" },
  })
    .select("source")
    .lean();
  return new Set(bundles.map((b) => b.source.refId.toString()));
}

/** Per paper of the exam: roster / scanned / missing / pending, ordered by class level then subject. */
export async function scanQueue(examId: string): Promise<ExamScriptPaperRow[]> {
  if (!Types.ObjectId.isValid(examId)) throw new ExamScriptError("পরীক্ষাটি পাওয়া যায়নি");
  const examOid = new Types.ObjectId(examId);
  const papers = (await ExamPaper.find({ examId: examOid })).filter((p) => !isOralOnly(p));
  if (papers.length === 0) return [];
  const classOids = [...new Set(papers.map((p) => p.classId.toString()))].map((id) => new Types.ObjectId(id));
  const corrected = await correctionRosters(papers);
  const [info, students, scripts, archived] = await Promise.all([
    classInfo(classOids),
    Student.find({ classId: { $in: classOids }, active: true }).select("classId").lean() as unknown as Promise<
      Array<{ _id: Types.ObjectId; classId: Types.ObjectId }>
    >,
    ExamScript.find({ examId: examOid }),
    archivedPaperIds(papers.map((p) => p._id)),
  ]);
  const rosterByClass = new Map<string, string[]>();
  for (const s of students) {
    const k = s.classId.toString();
    rosterByClass.set(k, [...(rosterByClass.get(k) ?? []), s._id.toString()]);
  }
  const scriptsByPaper = new Map<string, IExamScript[]>();
  for (const s of scripts) {
    const k = s.paperId.toString();
    scriptsByPaper.set(k, [...(scriptsByPaper.get(k) ?? []), s]);
  }
  const rows = papers.map((p) =>
    rowFor(
      p,
      corrected.get(p._id.toString())?.required.map((c) => c.student._id.toString()) ?? rosterByClass.get(p.classId.toString()) ?? [],
      scriptsByPaper.get(p._id.toString()) ?? [],
      info.get(p.classId.toString()),
      archived.has(p._id.toString()),
    ),
  );
  rows.sort((a, b) => a.classLevel - b.classLevel || a.subject.localeCompare(b.subject));
  return rows;
}

export async function examScriptSheet(paperId: string): Promise<ExamScriptSheet> {
  const paper = await loadPaper(paperId);
  const [roster, scripts, info, archived] = await Promise.all([
    rosterOf(paper),
    ExamScript.find({ paperId: paper._id }),
    classInfo([paper.classId]),
    archivedPaperIds([paper._id]),
  ]);
  const fileIds = scripts.flatMap((s) => s.fileIds ?? []);
  const files = fileIds.length
    ? ((await StoredFile.find({ _id: { $in: fileIds } })
        .select("mime originalName")
        .lean()) as unknown as Array<{ _id: Types.ObjectId; mime: string; originalName: string }>)
    : [];
  const fileById = new Map(files.map((f) => [f._id.toString(), f]));
  const byStudent = new Map(scripts.map((s) => [s.studentId.toString(), s]));
  const students: ExamScriptStudent[] = roster.map((st) => {
    const s = byStudent.get(st._id.toString());
    return {
      studentId: st._id.toString(),
      name: st.name,
      nameBn: st.nameBn ?? null,
      schoolId: st.schoolId ?? "",
      pages: (s?.fileIds ?? []).map((id) => {
        const f = fileById.get(id.toString());
        return { fileId: id.toString(), mime: f?.mime ?? "application/octet-stream", originalName: f?.originalName ?? "" };
      }),
      missing: !!s?.missing,
      missingNote: s?.missingNote ?? null,
      released: !!s?.releasedAt,
      hold: s?.hold ? { note: s.hold.note, at: s.hold.at.toISOString() } : null,
    };
  });
  students.sort(idOrder);
  return {
    paper: rowFor(paper, roster.map((s) => s._id.toString()), scripts, info.get(paper.classId.toString()), archived.has(paper._id.toString())),
    students,
  };
}

async function assertRostered(paper: IExamPaper, studentId: string): Promise<void> {
  if (!Types.ObjectId.isValid(studentId)) throw new ExamScriptError("শিক্ষার্থী পাওয়া যায়নি");
  const corrected = (await correctionRosters([paper])).get(paper._id.toString());
  const ok = corrected
    ? corrected.required.some((c) => c.student._id.toString() === studentId)
    : await Student.exists({ _id: studentId, classId: paper.classId, active: true });
  if (!ok) throw new ExamScriptError("এই শিক্ষার্থী এই বিষয়পত্রের শ্রেণিতে নেই");
}

async function assertNotArchived(paper: IExamPaper): Promise<void> {
  const filed = await ScriptBundle.exists({
    "source.kind": "EXAM",
    "source.refId": paper._id,
    status: { $ne: "VOID" },
  });
  if (filed) throw new ExamScriptError("এই বিষয়পত্রের খাতা আগেই আর্কাইভ করা হয়েছে");
}

async function audit(actorId: string, paper: IExamPaper, meta: Record<string, unknown>): Promise<void> {
  await writeAudit({
    eventKind: "EXAM_SCRIPT_TAGGED",
    actorId,
    targetId: paper._id,
    targetKind: "ExamPaper",
    meta: { examId: paper.examId.toString(), paperId: paper._id.toString(), ...meta },
  });
}

export async function attachExamScriptPages(
  paperId: string,
  studentId: string,
  fileIds: string[],
  actorId: string,
  now = new Date(),
): Promise<ExamScriptSheet> {
  const paper = await loadPaper(paperId);
  await assertNotArchived(paper);
  await assertRostered(paper, studentId);
  const ids = [...new Set(fileIds)];
  if (ids.length === 0) throw new ExamScriptError("কোনো ফাইল দেওয়া হয়নি");
  if (!ids.every((id) => Types.ObjectId.isValid(id))) throw new ExamScriptError("ফাইলটি পাওয়া যায়নি");
  const oids = ids.map((id) => new Types.ObjectId(id));
  const files = await StoredFile.countDocuments({ _id: { $in: oids }, kind: "exam_script" });
  if (files !== oids.length) throw new ExamScriptError("শুধু খাতার স্ক্যান ফাইল যোগ করা যাবে");
  // A page belongs to exactly one student's script.
  const taken = await ExamScript.exists({ fileIds: { $in: oids } });
  if (taken) throw new ExamScriptError("এই ফাইল আগেই অন্য শিক্ষার্থীর খাতায় যোগ করা হয়েছে");
  const key = { paperId: paper._id, studentId: new Types.ObjectId(studentId) };
  const existing = await ExamScript.findOne(key).lean();
  const before = existing?.fileIds?.length ?? 0;
  if (before + oids.length > MAX_EXAM_SCRIPT_PAGES) {
    throw new ExamScriptError(`একজনের খাতায় সর্বোচ্চ ${bnNum(MAX_EXAM_SCRIPT_PAGES)} পৃষ্ঠা`);
  }
  await ExamScript.updateOne(
    key,
    {
      $setOnInsert: { examId: paper.examId },
      $push: { fileIds: { $each: oids } },
      $set: { missing: false, missingNote: null, scannedBy: new Types.ObjectId(actorId), scannedAt: now },
      // A changed paper must be published again.
      $unset: { releasedAt: 1, releasedSeq: 1 },
    },
    { upsert: true },
  );
  await audit(actorId, paper, { studentId, action: "add", fileIds: ids, pagesBefore: before, pagesAfter: before + oids.length });
  return examScriptSheet(paperId);
}

export async function removeExamScriptPage(
  paperId: string,
  studentId: string,
  fileId: string,
  actorId: string,
  now = new Date(),
): Promise<ExamScriptSheet> {
  const paper = await loadPaper(paperId);
  await assertNotArchived(paper);
  await assertRostered(paper, studentId);
  const row = await ExamScript.findOne({ paperId: paper._id, studentId: new Types.ObjectId(studentId) }).lean();
  const has = (row?.fileIds ?? []).some((id) => id.toString() === fileId);
  if (!row || !has) throw new ExamScriptError("এই পৃষ্ঠাটি এই শিক্ষার্থীর খাতায় নেই");
  await ExamScript.updateOne(
    { _id: row._id },
    {
      $pull: { fileIds: new Types.ObjectId(fileId) },
      $set: { scannedBy: new Types.ObjectId(actorId), scannedAt: now },
      $unset: { releasedAt: 1, releasedSeq: 1 },
    },
  );
  const before = row.fileIds.length;
  await audit(actorId, paper, { studentId, action: "remove", fileId, pagesBefore: before, pagesAfter: before - 1 });
  return examScriptSheet(paperId);
}

export async function setExamScriptMissing(
  paperId: string,
  studentId: string,
  missing: boolean,
  note: string | null | undefined,
  actorId: string,
  now = new Date(),
): Promise<ExamScriptSheet> {
  const paper = await loadPaper(paperId);
  await assertNotArchived(paper);
  await assertRostered(paper, studentId);
  const key = { paperId: paper._id, studentId: new Types.ObjectId(studentId) };
  const row = await ExamScript.findOne(key).lean();
  if (missing && (row?.fileIds ?? []).length > 0) {
    throw new ExamScriptError("এই শিক্ষার্থীর খাতায় পৃষ্ঠা আছে — আগে সেগুলো সরান");
  }
  await ExamScript.updateOne(
    key,
    {
      $setOnInsert: { examId: paper.examId },
      $set: {
        missing,
        missingNote: missing ? (note ?? "").trim() || null : null,
        scannedBy: new Types.ObjectId(actorId),
        scannedAt: now,
      },
    },
    { upsert: true },
  );
  await audit(actorId, paper, {
    studentId,
    action: missing ? "missing" : "not_missing",
    missingBefore: !!row?.missing,
    missingAfter: missing,
  });
  return examScriptSheet(paperId);
}
