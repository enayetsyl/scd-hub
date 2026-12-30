/**
 * Correcting an exam of last year after the year change, on an in-memory MongoDB with the real services and the
 * real GraphQL gates. Fake data only. Annual 2026 is published, the children move to their 2027 classes, one
 * leaves; then the results are sent back, a paper re-opened, a mark corrected, the paper locked, published again.
 */
import mongoose, { Types } from "mongoose";
import { graphql, type ExecutionResult } from "graphql";
import { MongoMemoryServer } from "mongodb-memory-server";
import type { AppContext } from "../context";
import { AcademicYear } from "../modules/foundation/models/AcademicYear";
import { Enrolment } from "../modules/foundation/models/Enrolment";
import { Guardian } from "../modules/foundation/models/Guardian";
import { GuardianLink } from "../modules/foundation/models/GuardianLink";
import { Section } from "../modules/foundation/models/Section";
import { Student } from "../modules/foundation/models/Student";
import { User } from "../modules/foundation/models/User";
import { Exam } from "../modules/exams/models/Exam";
import { ExamAssignment } from "../modules/exams/models/ExamAssignment";
import { ExamMark } from "../modules/exams/models/ExamMark";
import { ExamPaper } from "../modules/exams/models/ExamPaper";
import { correctionRosters, paperStudents } from "../modules/exams/services/examClass";
import { examScriptBoard } from "../modules/exams/services/ExamBoardService";
import { enterMarks } from "../modules/exams/services/ExamMarkService";
import { approveExamResults, sendBackExamResults, submitExamResults } from "../modules/exams/services/ExamPublishService";
import { reopenPaper, tabulatePaper, tabulationReadiness } from "../modules/exams/services/ExamRecheckService";
import { examScriptSheet, scanQueue } from "../modules/exams/services/ExamScriptService";
import { buildClassReportCards } from "../modules/exams/services/ReportCardService";
import { Notification } from "../modules/notifications/models/Notification";
import { RoutineSlot } from "../modules/routine/models/RoutineSlot";
import { VivaPaper } from "../modules/viva/models/VivaPaper";
import { lockVivaPaper, myVivaPapers, setVivaMark, vivaSheet } from "../modules/viva/services/VivaService";
import { builder } from "../schema";
import "../modules/exams/resolvers/examMark";
import { seedClasses, seedSections, seedYears, type ClassFixture, type SectionFixture, type YearFixture } from "./fixtures/yearChange";

jest.setTimeout(120_000);

let mongo: MongoMemoryServer;
beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
});
afterAll(async () => {
  await mongoose.disconnect();
  await mongo.stop();
});

const ACTOR = new Types.ObjectId().toString();
let years: YearFixture;
let cls: ClassFixture;
let sec: SectionFixture;
let up: string, repeat: string, gone: string, stranger: string, fresh: string;
let checker: string, adabTeacher: string, otherTeacher: string;
let examId: string, math: string, bangla: string;

const kid = async (n: number, name: string, classId: Types.ObjectId, sectionId: Types.ObjectId, academicYearId: Types.ObjectId, startKey: string) => {
  const s = await Student.create({ schoolId: `T-${n}`, name, classId, sectionId, active: true });
  await Enrolment.create({ studentId: s._id, academicYearId, classId, classLevel: 3, sectionId, status: "ACTIVE", startKey });
  return s.id as string;
};

beforeEach(async () => {
  await mongoose.connection.db!.dropDatabase();
  await Promise.all([Notification.syncIndexes(), ExamMark.syncIndexes()]);
  years = await seedYears();
  cls = await seedClasses(years);
  sec = await seedSections(cls);
  up = await kid(1, "Moves Up", cls.c3Y2026, sec.s3Y2026, years.y2026, "2026-01-01");
  repeat = await kid(2, "Repeats", cls.c3Y2026, sec.s3Y2026, years.y2026, "2026-01-01");
  gone = await kid(3, "Leaves", cls.c3Y2026, sec.s3Y2026, years.y2026, "2026-01-01");
  stranger = await kid(4, "Other Class", cls.c4Y2026, sec.s4Y2026, years.y2026, "2026-01-01");
  [checker, adabTeacher, otherTeacher] = await Promise.all(
    ["Checker", "Adab", "Other"].map(async (name, i) => (await User.create({ name, phone: `0170000090${i}`, passwordHash: "x", role: "TEACHER" })).id as string),
  );
  // Maths of the 2026 section was taught by one teacher; the year's routine then ends.
  await RoutineSlot.collection.insertOne({
    groupType: "section", groupId: sec.s3Y2026, classId: cls.c3Y2026, dayOfWeek: "SUN", periodNumber: 1, subject: "MATH", track: "general", isBreak: false,
    teacherId: new Types.ObjectId(adabTeacher), effectiveFrom: new Date("2026-01-01"), effectiveTo: new Date("2027-01-02"), active: true, createdBy: new Types.ObjectId(),
  });
  const exam = await Exam.create({ academicYearId: years.y2026, term: "ANNUAL", name: "Test Annual", startDateKey: "2026-12-01", endDateKey: "2026-12-10", status: "MARKING", createdBy: ACTOR });
  examId = exam.id;
  math = (await ExamPaper.create({ examId, classId: cls.c3Y2026, subject: "MATH", components: [{ component: "FINAL", maxMarks: 90 }, { component: "ADAB", maxMarks: 10 }], paperFullMarks: 90 })).id;
  bangla = (await ExamPaper.create({ examId, classId: cls.c3Y2026, subject: "BAN", components: [{ component: "FINAL", maxMarks: 90 }, { component: "ORAL", maxMarks: 10 }], paperFullMarks: 90 })).id;
  for (const paperId of [math, bangla]) await ExamAssignment.create({ examId, paperId, userId: checker, role: "CHECKER", assignedBy: ACTOR });
  await ExamAssignment.create({ examId, paperId: math, userId: adabTeacher, role: "CHECKER", assignedBy: ACTOR });
});

const marksOf = (component: "FINAL" | "ADAB", value: number, ids: string[]) =>
  ids.map((studentId) => ({ studentId, component, status: "PRESENT" as const, rawMark: value }));

/** Marks for `ids`; the BAN oral is written as the viva pull leaves it. */
async function fillMarks(ids: string[]) {
  await enterMarks(math, [...marksOf("FINAL", 60, ids), ...marksOf("ADAB", 8, ids)], ACTOR);
  await enterMarks(bangla, marksOf("FINAL", 60, ids), ACTOR);
  for (const studentId of ids) await ExamMark.create({ examId, paperId: bangla, studentId, component: "ORAL", status: "PRESENT", rawMark: 5, source: "VIVA", enteredBy: ACTOR });
}
const lockAll = async () => { for (const p of [math, bangla]) await tabulatePaper(p, ACTOR); };
const publish = async () => {
  await submitExamResults(examId, ACTOR);
  await approveExamResults(examId, ACTOR);
};
async function yearChange() {
  const move = async (id: string, classId: Types.ObjectId, sectionId: Types.ObjectId, outcome: string) => {
    await Enrolment.updateOne({ studentId: id, status: "ACTIVE" }, { $set: { status: "CLOSED", endKey: "2027-01-02", outcome } });
    await Enrolment.create({ studentId: id, academicYearId: years.y2027, classId, classLevel: 3, sectionId, status: "ACTIVE", startKey: "2027-01-03" });
    await Student.updateOne({ _id: id }, { $set: { classId, sectionId } });
  };
  await move(up, cls.c4Y2027, sec.s4Y2027, "PROMOTED");
  await move(repeat, cls.c3Y2027, sec.s3Y2027, "REPEATED");
  await Enrolment.updateOne({ studentId: gone }, { $set: { status: "CLOSED", endKey: "2027-01-02", outcome: "LEFT" } });
  await Student.updateOne({ _id: gone }, { $set: { active: false } });
  fresh = await kid(9, "New In 2027", cls.c3Y2027, sec.s3Y2027, years.y2027, "2027-01-03");
  await Section.updateMany({ _id: { $in: [sec.s3Y2026, sec.s4Y2026] } }, { $set: { active: false } });
  await AcademicYear.updateMany({}, { $set: { current: false } });
  await AcademicYear.updateOne({ _id: years.y2027 }, { $set: { current: true } });
}
const sendBackAndReopen = async () => {
  await sendBackExamResults(examId, "one total is wrong", ACTOR);
  for (const p of [math, bangla]) await reopenPaper(p, "one total is wrong", ACTOR);
};

const schema = builder.toSchema();
const as = (role: string, userId: string) => ({
  req: { headers: {} }, res: {}, auth: { userId, role, additionalTemplates: [], grantedPermissions: [], revokedPermissions: [] },
});
const run = (source: string, contextValue: unknown) => graphql({ schema, source, contextValue }) as Promise<ExecutionResult>;
const ENTER = (paperId: string, studentId: string, component: string, mark: number) =>
  `mutation { enterExamMarks(paperId: "${paperId}", studentIds: ["${studentId}"], components: ["${component}"], statuses: ["PRESENT"], rawMarks: [${mark}]) { studentId } }`;
const refused = async (q: string, ctx: unknown) => expect((await run(q, ctx)).errors).toHaveLength(1);
const accepted = async (q: string, ctx: unknown) => expect((await run(q, ctx)).errors).toBeUndefined();
const grid = async () =>
  ((await run(`{ examPaperRoster(paperId: "${math}") { id } }`, as("PRINCIPAL", ACTOR))).data as { examPaperRoster: { id: string }[] }).examPaperRoster.map((r) => r.id);
const finalOf = async (id: string) => (await ExamMark.findOne({ paperId: math, studentId: id, component: "FINAL" }).lean())!.rawMark;

test("publish → year change → send back → re-open → correct → lock → publish again, for a promoted, a repeating and a gone child", async () => {
  const mum = new Types.ObjectId();
  await Guardian.collection.insertOne({ _id: mum, name: "G", active: true, identifier: "g" });
  await GuardianLink.collection.insertMany([up, repeat, gone].map((id) => ({ guardianId: mum, studentId: new Types.ObjectId(id), active: true })));
  await fillMarks([up, repeat, gone]);
  await lockAll();
  await publish();
  await yearChange();
  await sendBackAndReopen();

  expect(await grid()).toEqual([up, repeat, gone]); // the mark grid lists the children of the exam
  for (const [id, mark] of [[up, 71], [repeat, 72], [gone, 73]] as const) await accepted(ENTER(math, id, "FINAL", mark), as("TEACHER", checker));
  expect([await finalOf(up), await finalOf(repeat), await finalOf(gone)]).toEqual([71, 72, 73]);

  expect(await tabulationReadiness(math)).toMatchObject({ missingMarks: 0 });
  await lockAll();
  await publish();
  expect((await Exam.findById(examId).lean())!.publishedVersion).toBe(2);
  const cards = await buildClassReportCards(examId, String(cls.c3Y2026));
  expect(cards.map((c) => c.student.id).sort()).toEqual([up, repeat].sort());
  const corrected = await Notification.find({ dedupeKey: /^exam-result-corrected/ }).lean();
  expect(corrected.map((n) => n.refs?.studentId).sort()).toEqual([up, repeat].sort());
});

test("rights do not widen: no new child gets a mark, no other teacher enters one", async () => {
  await fillMarks([up, repeat, gone]);
  await lockAll();
  await publish();
  await yearChange();
  await sendBackAndReopen();
  for (const id of [stranger, fresh]) await refused(ENTER(math, id, "FINAL", 50), as("TEACHER", checker));
  await refused(ENTER(math, up, "FINAL", 50), as("TEACHER", otherTeacher));
  await refused(ENTER(math, up, "FINAL", 50), as("GUARDIAN", ACTOR));
  // Adab: the teacher who taught the subject at the exam, not whoever checks the scripts.
  await refused(ENTER(math, up, "ADAB", 9), as("TEACHER", checker));
  await accepted(ENTER(math, up, "ADAB", 9), as("TEACHER", adabTeacher));
  expect(await finalOf(up)).toBe(60);
});

test("a mark removed during the correction blocks the lock, also when somebody who left has all of theirs", async () => {
  await fillMarks([up, repeat, gone]);
  await lockAll();
  await publish();
  await yearChange();
  await sendBackAndReopen();
  await ExamMark.deleteOne({ paperId: math, studentId: up, component: "FINAL" });
  expect((await tabulationReadiness(math)).missingMarks).toBe(1);
  await expect(tabulatePaper(math, ACTOR)).rejects.toThrow(/1টি নম্বর/);
  const row = (await examScriptBoard(examId)).find((r) => r.paperId === math)!;
  expect(row).toMatchObject({ readyToTabulate: false, tabulated: false });
  await ExamMark.deleteMany({ paperId: math, studentId: gone });
  await enterMarks(math, marksOf("FINAL", 61, [up]), ACTOR);
  await tabulatePaper(math, ACTOR); // the child who left never blocks
});

test("the scan desk and the board count the children of the exam", async () => {
  await fillMarks([up, repeat, gone]);
  await lockAll();
  await publish();
  await yearChange();
  expect((await examScriptSheet(math)).students.map((s) => s.studentId)).toEqual([up, repeat]);
  expect((await scanQueue(examId)).map((r) => r.rosterCount)).toEqual([2, 2]);
  expect((await examScriptBoard(examId)).map((r) => r.students)).toEqual([2, 2]);
});

test("same year: a child who joined after the publish blocks nothing, and can still be given a mark", async () => {
  await fillMarks([up, repeat, gone]);
  await lockAll();
  await publish();
  const late = await kid(8, "Joined Later", cls.c3Y2026, sec.s3Y2026, years.y2026, "2026-12-28");
  await sendBackAndReopen();
  expect(await tabulationReadiness(math)).toMatchObject({ missingMarks: 0 });
  await enterMarks(math, marksOf("FINAL", 40, [late]), ACTOR);
  // With one mark they are part of the exam: the rest is asked for.
  expect((await tabulationReadiness(math)).missingMarks).toBe(1);
});

test("never published before the year change: the class of the exam days counts", async () => {
  await fillMarks([up]);
  await yearChange();
  const roster = (await correctionRosters([(await ExamPaper.findById(math))!])).get(math)!;
  const ids = (xs: { student: { _id: unknown } }[]) => xs.map((c) => String(c.student._id)).sort();
  expect(roster.past).toBe(true);
  expect(ids(roster.required)).toEqual([up, repeat].sort());
  expect(ids(roster.all)).toEqual([up, repeat].sort());
  await enterMarks(math, [...marksOf("FINAL", 55, [repeat]), ...marksOf("ADAB", 5, [repeat])], ACTOR);
  await tabulatePaper(math, ACTOR);
});

test("a section paper keeps to the section of the exam", async () => {
  const girls = (await Section.create({ classId: cls.c3Y2026, code: "Girls", nameBn: "Girls", active: true }))._id;
  const girl = await kid(7, "In Girls", cls.c3Y2026, girls, years.y2026, "2026-01-01");
  await fillMarks([up, repeat, gone, girl]);
  await ExamMark.deleteMany({ paperId: math, studentId: girl });
  await ExamPaper.updateOne({ _id: math }, { $set: { sectionId: sec.s3Y2026 } });
  await yearChange();
  const got = await paperStudents((await ExamPaper.findById(math))!, "required", { bySection: true });
  expect(got.map((s) => s.id).sort()).toEqual([up, repeat].sort());
});

test("a running exam that was never published: today's active children, as before", async () => {
  await fillMarks([up, repeat, gone]);
  await Student.updateOne({ _id: gone }, { $set: { active: false } });
  expect((await correctionRosters([(await ExamPaper.findById(math))!])).size).toBe(0);
  expect((await paperStudents((await ExamPaper.findById(math))!, "all")).map((s) => s.id).sort()).toEqual([up, repeat].sort());
});

test("the oral marks: corrected on the oral page by the same examiner, and carried into the exam", async () => {
  await fillMarks([up, repeat, gone]);
  await lockAll();
  await publish();
  const viva = await VivaPaper.create({
    examId, classId: cls.c3Y2026, subject: "BAN", dateKey: "2026-12-02", inRoutine: true, fullMarks: 10, items: [{ key: "q1", label: "Read", marks: 10 }],
    examiners: [{ userId: checker, studentIds: [up, repeat, gone] }], lockedAt: new Date(), createdBy: ACTOR, updatedBy: ACTOR,
  });
  const teacher = (id: string) => as("TEACHER", id) as unknown as AppContext;
  const principal = as("PRINCIPAL", ACTOR) as unknown as AppContext;
  await yearChange();
  expect(await myVivaPapers(teacher(checker))).toEqual([]); // finished and of a past year: not in the list
  await sendBackAndReopen();
  await lockVivaPaper(principal, viva.id, false);
  expect((await myVivaPapers(teacher(checker))).map((p) => p.id)).toEqual([viva.id]);
  expect((await vivaSheet(teacher(checker), viva.id)).rows.map((r) => r.studentId).sort()).toEqual([up, repeat, gone].sort());
  await setVivaMark(teacher(checker), viva.id, up, "q1", 9);
  await expect(setVivaMark(teacher(otherTeacher), viva.id, up, "q1", 1)).rejects.toThrow(/দায়িত্ব আপনার নয়/);
  await expect(setVivaMark(principal, viva.id, fresh, "q1", 1)).rejects.toThrow(/এই শ্রেণির নয়/);
  await setVivaMark(teacher(checker), viva.id, repeat, "q1", 7);
  await setVivaMark(teacher(checker), viva.id, gone, "q1", 6);
  await lockVivaPaper(principal, viva.id, true);
  const oral = await ExamMark.find({ paperId: bangla, component: "ORAL" }).lean();
  expect(Object.fromEntries(oral.map((m) => [String(m.studentId), m.rawMark]))).toEqual({ [up]: 9, [repeat]: 7, [gone]: 6 });
  await lockAll();
  await publish();
});
