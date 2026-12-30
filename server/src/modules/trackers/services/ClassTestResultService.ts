/**
 * ClassTestResultService (CT-2, prd-tracker-class-test §3.3/§4/§5, D-#121/#158) —
 * per-student class-test results + the DERIVED percent/pass-fail (never stored,
 * D-#85) + the school-day-aware deadline / overdue derivation (D-#50/#120).
 *
 *   enterResult         — upsert ONE result per (student × exam): PRESENT carries
 *                         marks (0 ≤ marks ≤ totalMarks), ABSENT clears them.
 *                         Allowed only on a PRINTED exam, on/after the exam date
 *                         (J3). Freely re-callable to edit; NO retake (D-#121).
 *   studentResult       — derived score for one student (percent/pass, ABSENT null).
 *   testResults         — derived results for every entered student on an exam.
 *   examReportStatus    — per-exam completion read (entered/present/absent/pending
 *                         over the active roster) + deadline + overdue (CT-4 owns the
 *                         cross-exam Reports-Status / dashboard aggregates).
 *
 * Write-scope (teacher `tracker:write` + `assertCanWrite` on the section) is enforced
 * by the RESOLVER — this service trusts the actor. Publish/guardian delivery is CT-3
 * (this slice never sets publishedAt/publishedVersion beyond the default).
 *
 * Identity-plane (names studentIds); NO corpus path (ADR-005).
 */
import { appNow } from "../../../lib/devClock";
import { Types } from "mongoose";
import { CLASS_TEST_ATTENDANCE_STATUSES } from "@scd/shared";
import type { ClassTestAttendanceStatus } from "@scd/shared";
import { ClassTest, type IClassTest } from "../models/ClassTest";
import { ClassTestResult, type IClassTestResult } from "../models/ClassTestResult";
import { SubjectGroup } from "../../routine/models/SubjectGroup";
import { groupMemberIdsOn } from "../../routine/services/GroupMembershipService";
import { examKeyOf } from "../classTestAnchor";
import { writeAudit } from "../../platform/services/AuditService";
import { rosterCount } from "../classTestAnchor";
import { deriveScore, type DerivedScore } from "../classTestScoring";
import { resolveClassTestDeadline, resolveClassTestOverdue, atMidnight } from "../classTestCalendar";
import { pageOf, type Page, type PageArgs } from "../../../lib/paging";
import type { IAiCheck } from "../../platform/models/aiCheckSchema";
import { absentWeakLoMessage, guardianObjectiveLabels, guardianObjectiveWord, validateWeakLoCodes } from "./ClassTestWeakObjectiveService";

/** A surfaced service error (Bangla-friendly message), mirroring the tracker pattern. */
export class ClassTestResultError extends Error {}

// ---------------------------------------------------------------------------
// enterResult (teacher records / edits one student's result — J3)
// ---------------------------------------------------------------------------

interface ExistingCt {
  publishedAt?: Date | null;
  submittedAt?: Date | null;
  weakness?: string | null;
  teacherAction?: string | null;
  guardianAction?: string | null;
  aiCheck?: IAiCheck | null;
}

/**
 * D-#1175: re-saving UNCHANGED comments needs no new check — keep the earlier CHECKED
 * stamp instead of overwriting it with "saved unchecked".
 */
function keepCtStamp(existing: ExistingCt | null, input: EnterResultInput): boolean {
  if (!existing || existing.aiCheck?.status !== "CHECKED" || input.aiCheck?.status !== "NOT_CHECKED") return false;
  const same = (a?: string | null, b?: string | null) => (a ?? "").trim() === (b ?? "").trim();
  return same(existing.weakness, input.weakness) && same(existing.teacherAction, input.teacherAction) && same(existing.guardianAction, input.guardianAction);
}

export interface EnterResultInput {
  testId: string;
  studentId: string;
  status: string; // PRESENT | ABSENT
  /** Required + 0 ≤ marks ≤ totalMarks when PRESENT; ignored when ABSENT. */
  marks?: number;
  weakness?: string;
  teacherAction?: string;
  guardianAction?: string;
  actorId: string;
  /** AI-5 (D-#1095): the comment-check stamp the resolver worked out (PRESENT only). */
  aiCheck?: IAiCheck;
  /** D-#1360: weak objective codes (≤ 5). Undefined/null keeps what is stored (an older
   *  phone build never sends it); [] clears. PRESENT only. */
  weakLoCodes?: string[] | null;
  /** Injectable for tests; defaults to the live clock. The exam-date gate (J3). */
  now?: Date;
}

export interface ClassTestResultShape extends DerivedScore {
  id: string;
  testId: string;
  studentId: string;
  weakness: string | null;
  /** INTERNAL — the resolver/guardian read must NOT expose this to a guardian (J7). */
  teacherAction: string | null;
  guardianAction: string | null;
  /** D-#1360: the picked weak objective codes ([] when none). */
  weakLoCodes: string[];
  /** CT-8 approval state: submittedAt set + publishedAt null = pending approval. */
  submittedAt: string | null;
  sendBackReason: string | null;
  publishedAt: string | null;
  publishedVersion: number;
}

function resultShape(d: IClassTestResult, test: { totalMarks: number; passMark: number }): ClassTestResultShape {
  const score = deriveScore({
    status: d.status,
    marks: d.marks ?? null,
    totalMarks: test.totalMarks,
    passMark: test.passMark,
  });
  return {
    ...score,
    id: d._id.toString(),
    testId: d.testId.toString(),
    studentId: d.studentId.toString(),
    weakness: d.weakness ?? null,
    teacherAction: d.teacherAction ?? null,
    guardianAction: d.guardianAction ?? null,
    weakLoCodes: d.weakLoCodes ?? [],
    submittedAt: d.submittedAt ? new Date(d.submittedAt).toISOString() : null,
    sendBackReason: d.sendBackReason ?? null,
    publishedAt: d.publishedAt ? new Date(d.publishedAt).toISOString() : null,
    publishedVersion: d.publishedVersion,
  };
}

async function loadTest(testId: string): Promise<IClassTest> {
  const test = (await ClassTest.findById(testId).lean()) as IClassTest | null;
  if (!test) throw new ClassTestResultError("Class test not found");
  return test;
}

export async function enterResult(input: EnterResultInput): Promise<ClassTestResultShape> {
  if (!(CLASS_TEST_ATTENDANCE_STATUSES as readonly string[]).includes(input.status)) {
    throw new ClassTestResultError("status must be PRESENT or ABSENT");
  }
  const status = input.status as ClassTestAttendanceStatus;

  const test = await loadTest(input.testId);

  // The record must be the official exam (PRINTED) — a REQUESTED/CANCELLED request
  // has no exam to score yet.
  if (test.status !== "PRINTED") {
    throw new ClassTestResultError("Results can only be entered on a printed (official) exam");
  }

  // D-#507: on a GROUP-anchored exam the roster is the group's membership, and the
  // write scope ("you teach this group") is not per-student — so without this guard a
  // group teacher could score any child in the school. A section exam keeps its
  // existing behaviour: the section grant is the check, and a mid-year section move
  // must not invalidate marks already entered.
  if (test.subjectGroupId) {
    // YC-8: a member ON THE EXAM DATE - marks can still be entered after the child moves.
    const members = await groupMemberIdsOn(String(test.subjectGroupId), examKeyOf(test.examDate) ?? undefined);
    if (!members.includes(input.studentId)) {
      throw new ClassTestResultError("That student is not a member of this exam's group");
    }
  }

  // On/after the exam date (J3). Date-only comparison (the exam day itself counts).
  const now = input.now ?? appNow();
  if (atMidnight(now).getTime() < atMidnight(new Date(test.examDate)).getTime()) {
    throw new ClassTestResultError("Results can only be entered on or after the exam date");
  }

  // Marks: required + bounded when PRESENT; cleared when ABSENT (§4).
  let marks: number | undefined;
  if (status === "PRESENT") {
    if (input.marks === undefined || input.marks === null) {
      throw new ClassTestResultError("marks are required for a PRESENT student");
    }
    if (typeof input.marks !== "number" || Number.isNaN(input.marks)) {
      throw new ClassTestResultError("marks must be a number");
    }
    if (input.marks < 0 || input.marks > test.totalMarks) {
      throw new ClassTestResultError(`marks must be between 0 and totalMarks (${test.totalMarks})`);
    }
    marks = input.marks;
  } else {
    if (input.marks !== undefined && input.marks !== null) {
      throw new ClassTestResultError("an ABSENT student carries no marks");
    }
    marks = undefined;
    // An absent child sat no paper, so there is nothing to comment on — the
    // weakness / teacher / guardian notes would describe an exam that never
    // happened (owner report 2026-11-06: comments saved on অনুপস্থিত rows).
    const hasText = (v: string | null | undefined): boolean => !!v && v.trim().length > 0;
    if (hasText(input.weakness) || hasText(input.teacherAction) || hasText(input.guardianAction)) {
      throw new ClassTestResultError("অনুপস্থিত শিক্ষার্থীর জন্য মন্তব্য লেখা যাবে না");
    }
    if (input.weakLoCodes && input.weakLoCodes.length > 0) {
      throw new ClassTestResultError(await absentWeakLoMessage());
    }
  }

  const testOid = new Types.ObjectId(input.testId);
  const studentOid = new Types.ObjectId(input.studentId);

  // A PUBLISHED result is locked (owner ruling): guardians have already been notified,
  // so a silent edit would change what they see with no re-notify/version bump. The
  // teacher must Unpublish first, then edit, then Re-publish. Pre-publish stays open.
  const existing = (await ClassTestResult.findOne({ testId: testOid, studentId: studentOid })
    .select("publishedAt submittedAt weakness teacherAction guardianAction aiCheck")
    .lean()) as ExistingCt | null;
  if (existing?.publishedAt) {
    throw new ClassTestResultError(
      "This result is published — unpublish it before editing (guardians have already been notified)",
    );
  }
  if (existing?.submittedAt) {
    // CT-8: submitted for approval — recall (teacher) or send-back (office) returns it to
    // draft before it can be edited, so the approvals queue never shows a moving target.
    throw new ClassTestResultError(
      "This result is submitted for approval — recall it (or ask the office to send it back) before editing",
    );
  }

  // D-#1360: picks are checked only when sent (undefined keeps the stored ones).
  const weakLoCodes =
    status === "PRESENT" && input.weakLoCodes != null ? await validateWeakLoCodes(test, input.weakLoCodes) : undefined;

  // Upsert one row per (student × exam). $unset marks AND the comments on ABSENT so
  // an edit PRESENT→ABSENT does not leave a stale score or stale notes behind.
  // publishedVersion stays on its existing value (default 0; the CT-3 publish flow
  // owns it).
  const update: Record<string, unknown> =
    status === "ABSENT"
      ? {
          $set: { status, enteredBy: new Types.ObjectId(input.actorId) },
          $unset: { marks: "", weakness: "", teacherAction: "", guardianAction: "", aiCheck: "", weakLoCodes: "" },
        }
      : {
          $set: {
            status,
            weakness: input.weakness ?? undefined,
            teacherAction: input.teacherAction ?? undefined,
            guardianAction: input.guardianAction ?? undefined,
            enteredBy: new Types.ObjectId(input.actorId),
            marks,
            ...(input.aiCheck && !keepCtStamp(existing, input) ? { aiCheck: input.aiCheck } : {}),
            ...(weakLoCodes && weakLoCodes.length > 0 ? { weakLoCodes } : {}),
          },
          ...(weakLoCodes && weakLoCodes.length === 0 ? { $unset: { weakLoCodes: "" } } : {}),
        };

  const doc = (await ClassTestResult.findOneAndUpdate(
    { testId: testOid, studentId: studentOid },
    update,
    { new: true, upsert: true, setDefaultsOnInsert: true },
  )) as IClassTestResult;

  await writeAudit({
    eventKind: "CLASS_TEST_RESULT_ENTERED",
    actorId: input.actorId,
    targetId: doc._id,
    targetKind: "ClassTestResult",
    meta: { ctId: test.ctId, testId: input.testId, studentId: input.studentId, status },
  });

  return resultShape(doc, test);
}

// ---------------------------------------------------------------------------
// Derived reads (D-#85 — never stored)
// ---------------------------------------------------------------------------

export async function studentResult(testId: string, studentId: string): Promise<ClassTestResultShape | null> {
  const test = await loadTest(testId);
  const doc = (await ClassTestResult.findOne({
    testId: new Types.ObjectId(testId),
    studentId: new Types.ObjectId(studentId),
  }).lean()) as IClassTestResult | null;
  return doc ? resultShape(doc, test) : null;
}

/** Every entered result on an exam, with derived scores (basic per-exam report). */
export async function testResults(testId: string): Promise<ClassTestResultShape[]> {
  const test = await loadTest(testId);
  const docs = (await ClassTestResult.find({ testId: new Types.ObjectId(testId) })
    .sort({ createdAt: 1 })
    .lean()) as unknown as IClassTestResult[];
  return docs.map((d) => resultShape(d, test));
}

// ---------------------------------------------------------------------------
// Per-exam completion read + deadline / overdue (the CT-2 derivation helper;
// the cross-exam Reports-Status / dashboard aggregates are CT-4)
// ---------------------------------------------------------------------------

export interface ExamReportStatus {
  testId: string;
  ctId: string;
  examDate: string;
  deadline: string;
  deadlineDays: number;
  /** Active students in the section (the denominator for "complete"). */
  rosterCount: number;
  /** Students with any result row entered. */
  enteredCount: number;
  presentCount: number;
  absentCount: number;
  /** rosterCount − enteredCount (never < 0). */
  pendingCount: number;
  /** Every active student has a result row. */
  complete: boolean;
  /** Rows the teacher has HANDED OFF — `submittedAt` set, or already published
   *  (`publishExam` stamps every row, so a published row need not carry a
   *  submittedAt). A send-back/recall `$unset`s submittedAt, which returns the
   *  row — and the delay — to the teacher automatically. */
  submittedCount: number;
  /** Rows visible to a guardian (`publishedAt` set). */
  publishedCount: number;
  /** Every roster row handed off by the teacher. */
  submitComplete: boolean;
  /** Every roster row published — the real finish line (D-#603). */
  publishComplete: boolean;
  /** Past deadline and NOT yet published — the card's বিলম্বিত chip. Stays true
   *  through the approval leg, so entering marks no longer clears the delay. */
  overdue: boolean;
  /** Past deadline and not handed off — the TEACHER's delay (drives the chase
   *  list and overdueByTeacher). Clears the moment they hit submit. */
  teacherOverdue: boolean;
  /** Past deadline, handed off, still unpublished — the OFFICE/PRINCIPAL's delay. */
  publishOverdue: boolean;
  schoolDaysLate: number;
  /** F3 (D-#1659): Office/Principal sent the marks back and the teacher has not
   *  re-submitted. A send-back clears `submittedAt` and stamps `sendBackReason`;
   *  the next submit `$unset`s both, so this clears itself. Drives the "ফেরত এসেছে"
   *  card label (instead of a bare দেরি) and the banner on the entry screen. */
  sentBack: boolean;
  sentBackReason: string | null;
}

/** Row fields `deriveSentBack` reads. */
export interface SentBackRowLite {
  submittedAt?: Date | null;
  publishedAt?: Date | null;
  sendBackAt?: Date | null;
  sendBackReason?: string | null;
}

/** PURE. A test is "sent back" while any row is un-submitted, un-published and still
 *  carries a send-back stamp; the reason is the newest stamp's. */
export function deriveSentBack(rows: SentBackRowLite[]): { sentBack: boolean; sentBackReason: string | null } {
  let best: SentBackRowLite | null = null;
  for (const r of rows) {
    if (r.submittedAt || r.publishedAt || !r.sendBackAt) continue;
    if (!best || new Date(r.sendBackAt).getTime() > new Date(best.sendBackAt as Date).getTime()) best = r;
  }
  return best ? { sentBack: true, sentBackReason: best.sendBackReason?.trim() || null } : { sentBack: false, sentBackReason: null };
}

/** Inputs to the ownership split — the counts, plus the raw calendar verdict. */
export interface ReportOwnershipInput {
  rosterCount: number;
  submittedCount: number;
  publishedCount: number;
  /** `now > deadline`, straight from `deriveOverdue` (no completeness applied). */
  pastDeadline: boolean;
  schoolDaysLate: number;
}

/**
 * The one place the delay is split between its two owners (D-#603). Both the
 * single-exam read and the batched CT-4 aggregate call this, so the rule can
 * never drift between the card and the dashboard.
 *
 * The clock runs from ONE deadline (`deadlineDays` school-days after the exam)
 * and stops only at PUBLISH; who is answerable for it flips at submit.
 */
/** The denominator an exam's completion is judged against. Normally the anchor's
 *  CURRENT roster; but when that section has since been emptied (a boys/girls split
 *  or a merge moves every student out), the exam is judged by the students who sat
 *  it — its result rows. Otherwise `rosterCount > 0` can never hold and every past,
 *  fully-published exam there reads "overdue, entered 12/0" forever (owner report
 *  2026-09-30, after the C4/C5 split). PURE. */
export function effectiveRosterCount(currentRoster: number, enteredCount: number): number {
  return currentRoster > 0 ? currentRoster : enteredCount;
}

export function deriveReportOwnership(i: ReportOwnershipInput): {
  submitComplete: boolean;
  publishComplete: boolean;
  overdue: boolean;
  teacherOverdue: boolean;
  publishOverdue: boolean;
  schoolDaysLate: number;
} {
  const submitComplete = i.rosterCount > 0 && i.submittedCount >= i.rosterCount;
  const publishComplete = i.rosterCount > 0 && i.publishedCount >= i.rosterCount;
  const overdue = i.pastDeadline && !publishComplete;
  return {
    submitComplete,
    publishComplete,
    overdue,
    teacherOverdue: overdue && !submitComplete,
    publishOverdue: overdue && submitComplete,
    schoolDaysLate: overdue ? i.schoolDaysLate : 0,
  };
}

/**
 * The per-exam completion + deadline/overdue read (CT-2). `now` is passed in (§9 —
 * deterministic). Overdue means past-deadline and NOT PUBLISHED (D-#603) — entering
 * every mark no longer stops the clock; only release to guardians does.
 */
export async function examReportStatus(testId: string, now: Date = appNow()): Promise<ExamReportStatus> {
  const test = await loadTest(testId);

  // The denominator is the exam's OWN roster: the section's active students, or —
  // on a group-anchored exam (D-#507) — the group's active members, who come from
  // several sections. Using a section roster there would be wrong in both
  // directions at once (extra children, missing members).
  const [roster, results] = await Promise.all([
    rosterCount({
      sectionId: test.sectionId ? test.sectionId.toString() : null,
      classId: test.classId ? test.classId.toString() : null,
      subjectGroupId: test.subjectGroupId ? test.subjectGroupId.toString() : null,
      subject: test.subject,
      examDate: test.examDate,
    }),
    ClassTestResult.find({ testId: new Types.ObjectId(testId) })
      .select("status submittedAt publishedAt sendBackAt sendBackReason")
      .lean() as Promise<
      Array<{ status: ClassTestAttendanceStatus } & SentBackRowLite>
    >,
  ]);
  const enteredCount = results.length;
  const rosterCountValue = effectiveRosterCount(roster, enteredCount);
  const presentCount = results.filter((r) => r.status === "PRESENT").length;
  const absentCount = enteredCount - presentCount;
  const pendingCount = Math.max(0, rosterCountValue - enteredCount);
  const complete = rosterCountValue > 0 && enteredCount >= rosterCountValue;
  const submittedCount = results.filter((r) => r.submittedAt != null || r.publishedAt != null).length;
  const publishedCount = results.filter((r) => r.publishedAt != null).length;

  const { deadline, overdue, schoolDaysLate } = await resolveClassTestOverdue(
    new Date(test.examDate),
    test.deadlineDays,
    now,
  );
  const owned = deriveReportOwnership({
    rosterCount: rosterCountValue,
    submittedCount,
    publishedCount,
    pastDeadline: overdue,
    schoolDaysLate,
  });

  return {
    testId,
    ctId: test.ctId,
    examDate: new Date(test.examDate).toISOString(),
    deadline: deadline.toISOString(),
    deadlineDays: test.deadlineDays,
    rosterCount: rosterCountValue,
    enteredCount,
    presentCount,
    absentCount,
    pendingCount,
    complete,
    submittedCount,
    publishedCount,
    ...owned,
    ...deriveSentBack(results),
  };
}

/** The school-day-aware deadline for a class test (thin wrapper for callers/UI). */
export async function classTestDeadline(testId: string): Promise<string> {
  const test = await loadTest(testId);
  const deadline = await resolveClassTestDeadline(new Date(test.examDate), test.deadlineDays);
  return deadline.toISOString();
}

// ---------------------------------------------------------------------------
// Guardian read rider (CT-3, §6/J7, D-#68) — the child's PUBLISHED results.
// ---------------------------------------------------------------------------

/**
 * A class-test result as the GUARDIAN portal shows it (J7/D-#68). It carries the
 * derived score + the parent-facing fields ONLY — `teacherAction` is the internal
 * note and is **structurally absent from this shape**, so it can never leak to a
 * guardian (the resolver maps to this type, not the staff `ClassTestResultShape`).
 */
export interface GuardianClassTestResult {
  testId: string;
  ctId: string;
  subject: string;
  testNumber: number;
  examDate: string;
  /** Null on a group-anchored exam (D-#507) — see `groupNameBn` below. */
  classLevel: number | null;
  status: ClassTestAttendanceStatus;
  marks: number | null;
  totalMarks: number;
  percent: number | null;
  pass: boolean | null;
  weakness: string | null;
  guardianAction: string | null;
  /** D-#1360 / D-#925: the picked weak objectives at OBJECTIVE grain — labels only, never a
   *  code or a sub-objective label. */
  weakObjectives: string[];
  /** The level word to name them with (masteryLevelLabels, D-#923); null when none. */
  weakObjectivesWordBn: string | null;
  publishedAt: string | null;
  /** D-#507: the Bangla name of the Arabic GROUP this exam was held for, when it was
   *  a group exam (`classLevel` is then null). A parent needs to know their child
   *  was examined as "আরবি বই ২ (মেয়ে)" and not as their class. */
  groupNameBn: string | null;
}

/**
 * The linked child's PUBLISHED class-test results (read-only, J7). Unpublished rows
 * (publishedAt == null) are excluded; so are results whose exam is not PRINTED
 * (defensive). Row-scope (`assertGuardianOfStudent`) is enforced by the resolver.
 * NEVER returns `teacherAction` — the shape omits it (D-#68).
 */
export async function childTestResults(studentId: string): Promise<GuardianClassTestResult[]> {
  const docs = (await ClassTestResult.find({
    studentId: new Types.ObjectId(studentId),
    publishedAt: { $ne: null },
  })
    .lean()) as unknown as IClassTestResult[];
  if (docs.length === 0) return [];

  const testIds = [...new Set(docs.map((d) => d.testId.toString()))].map((id) => new Types.ObjectId(id));
  const tests = (await ClassTest.find({ _id: { $in: testIds }, status: "PRINTED" })
    .lean()) as unknown as IClassTest[];
  const testById = new Map(tests.map((t) => [t._id.toString(), t]));

  // Group names for the group-anchored exams among them, in one batched read.
  const groupIds = [...new Set(tests.filter((t) => t.subjectGroupId).map((t) => t.subjectGroupId!.toString()))];
  const groups = groupIds.length
    ? ((await SubjectGroup.find({ _id: { $in: groupIds.map((id) => new Types.ObjectId(id)) } })
        .select("nameBn")
        .lean()) as unknown as Array<{ _id: Types.ObjectId; nameBn: string }>)
    : [];
  const groupNameById = new Map(groups.map((g) => [g._id.toString(), g.nameBn]));

  const out: GuardianClassTestResult[] = [];
  const pickedCodes: string[][] = [];
  for (const d of docs) {
    const test = testById.get(d.testId.toString());
    if (!test) continue; // exam not PRINTED / missing — not guardian-visible
    const score = deriveScore({
      status: d.status,
      marks: d.marks ?? null,
      totalMarks: test.totalMarks,
      passMark: test.passMark,
    });
    out.push({
      testId: d.testId.toString(),
      ctId: test.ctId,
      subject: test.subject,
      testNumber: test.testNumber,
      examDate: new Date(test.examDate).toISOString(),
      classLevel: test.classLevel ?? null,
      groupNameBn: test.subjectGroupId ? groupNameById.get(test.subjectGroupId.toString()) ?? null : null,
      status: score.status,
      marks: score.marks,
      totalMarks: score.totalMarks,
      percent: score.percent,
      pass: score.pass,
      weakness: d.weakness ?? null,
      guardianAction: d.guardianAction ?? null,
      weakObjectives: [],
      weakObjectivesWordBn: null,
      publishedAt: d.publishedAt ? new Date(d.publishedAt).toISOString() : null,
    });
    pickedCodes.push(d.weakLoCodes ?? []);
  }
  // D-#1360: one objective-grain read for every row (D-#925).
  const objectiveLabels = await guardianObjectiveLabels(pickedCodes);
  const objectiveWord = await guardianObjectiveWord(objectiveLabels.some((l) => l.length > 0));
  out.forEach((r, i) => {
    r.weakObjectives = objectiveLabels[i];
    r.weakObjectivesWordBn = objectiveLabels[i].length > 0 ? objectiveWord : null;
  });
  // Newest exam first.
  out.sort((a, b) => new Date(b.examDate).getTime() - new Date(a.examDate).getTime());
  return out;
}

/**
 * D-#761: one page of the child's published results, newest exam first (testId breaks
 * ties so a page never shuffles), optionally one subject. Rows are derived (a join to
 * the PRINTED exam), so the page is cut in memory — the wire carries one page, and the
 * resolver reads script info for that page only.
 */
export async function childTestResultsPage(
  studentId: string,
  subject: string | null | undefined,
  args: PageArgs,
): Promise<Page<GuardianClassTestResult>> {
  const all = await childTestResults(studentId);
  const rows = (subject ? all.filter((r) => r.subject === subject) : all).sort(
    (a, b) =>
      new Date(b.examDate).getTime() - new Date(a.examDate).getTime() ||
      (a.testId < b.testId ? 1 : a.testId > b.testId ? -1 : 0),
  );
  return pageOf(rows, args);
}
