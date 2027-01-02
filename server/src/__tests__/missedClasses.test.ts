/**
 * missed-classes (D-#1758) — what an absent child missed, lesson by lesson: the rows (MissedLessonService), the
 * staff and guardian reads, the tracker's absentee list and the "absent every day" MISSED rule.
 */
import mongoose, { Types } from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";
import { graphql, type ExecutionResult } from "graphql";

jest.mock("../modules/notifications/services/emitters", () => ({
  emitClassNotePublished: jest.fn(async () => undefined),
}));
jest.unmock("../modules/academic-pause/services/AcademicPauseService"); // case d pauses a day

import { LessonProgressConfig } from "../modules/lesson-progress/models/LessonProgressConfig";
import { ClassNote } from "../modules/routine/models/ClassNote";
import { HomeworkItem } from "../modules/trackers/models/HomeworkItem";
import { SessionHomeGuide } from "../modules/lesson-progress/models/SessionHomeGuide";
import { LessonDelivery } from "../modules/lesson-progress/models/LessonDelivery";
import { AcademicYear } from "../modules/foundation/models/AcademicYear";
import { Class } from "../modules/foundation/models/Class";
import { Section } from "../modules/foundation/models/Section";
import { SectionMerge } from "../modules/foundation/models/SectionMerge";
import { Student } from "../modules/foundation/models/Student";
import { Enrolment } from "../modules/foundation/models/Enrolment";
import { User } from "../modules/foundation/models/User";
import { Guardian } from "../modules/foundation/models/Guardian";
import { GuardianLink } from "../modules/foundation/models/GuardianLink";
import { ContentArtifact } from "../modules/content/models/ContentArtifact";
import { MasteryOutcome } from "../modules/mastery/models/MasteryOutcome";
import { RoutineSlot } from "../modules/routine/models/RoutineSlot";
import { PeriodGrid } from "../modules/routine/models/PeriodGrid";
import { RoutineSubstitution } from "../modules/routine/models/RoutineSubstitution";
import { HolidayException } from "../modules/routine/models/HolidayException";
import { SubjectGroup } from "../modules/routine/models/SubjectGroup";
import { SubjectGroupMembership } from "../modules/routine/models/SubjectGroupMembership";
import { SubjectGroupPastMembership } from "../modules/routine/models/SubjectGroupPastMembership";
import { StudentAttendanceDay } from "../modules/attendance/models/StudentAttendanceDay";
import { StudentLeaveApplication } from "../modules/attendance/models/StudentLeaveApplication";
import { AcademicPause } from "../modules/academic-pause/models/AcademicPause";
import { Exam } from "../modules/exams/models/Exam";
import { ExamRoutine } from "../modules/exams/models/ExamRoutine";
import { publishClassNote } from "../modules/routine/services/RoutineTriggerService";
import { recordDelivery } from "../modules/lesson-progress/services/LessonDeliveryService";
import { missedClassesPage, studentMissedClassesPage, type MissedClass } from "../modules/lesson-progress/services/MissedLessonService";
import { studentLessonsFor } from "../modules/lesson-progress/services/StudentLessonService";
import { planTeaching } from "../modules/lesson-progress/planTeaching";
import { objectiveStatusOf, studentObjectiveLessons } from "../modules/lesson-progress/services/ObjectiveLessonService";
import { sectionTracker, sessionAbsenteesPage } from "../modules/lesson-progress/services/LessonProgressService";
import { lessonFactsOf } from "../modules/mastery/services/AssignmentSuggestionService";
import "../registerResolvers";
import { builder } from "../schema";

jest.setTimeout(180_000);

let mongo: MongoMemoryServer;
const id = () => new Types.ObjectId().toString();
const T = { eng: id(), math: id(), cover: id(), q1: id(), q2: id(), ct: id(), other: id() };
const OFFICE = { userId: id(), role: "OFFICE" as const };
const TEACHER = (userId: string) => ({ userId, role: "TEACHER" as const });
const TODAY = new Date("2026-12-31T06:00:00Z");
const kid: Record<string, string> = {};
const sec: Record<string, string> = {};
const slot: Record<string, string> = {};
const grp: Record<string, string> = {};
const cls: Record<number, Types.ObjectId> = {};
const oid = (s: string) => new Types.ObjectId(s);

const LO = "LO-C3-MATH-03-01";

async function plan(subject: string, classLevel: number, chapter: number, index: number, of: number, extra: Record<string, unknown> = {}, loCodes?: string[]) {
  await ContentArtifact.create([{
    docType: "session_plan", subject, classLevel, address: { anchorWord: "অধ্যায়", number: chapter, title: `${subject} অধ্যায় ${chapter}` },
    curationTag: "KEEP_AS_IS", reviewStatus: "reviewed", current: true, importedBy: new Types.ObjectId(),
    ...(loCodes ? { tags: { lo_codes: loCodes } } : {}),
    envelopeJson: { payload: { session_plan: { session_form: "multi_period", period_index: index, period_of: of, session_title: `${subject} ${chapter}:${index}`, ...extra } } },
  }]);
}

async function makeSlot(name: string, unit: string, day: string, period: number, subject: string, teacher: string, opts: Record<string, unknown> = {}) {
  const group = unit in grp;
  const [s] = await RoutineSlot.create([{
    groupType: group ? "subjectgroup" : "section", groupId: oid(group ? grp[unit] : sec[unit]),
    ...(group ? {} : { classId: cls[unit === "C" ? 4 : 3] }),
    dayOfWeek: day, periodNumber: period, subject, track: group ? "quran" : "general",
    teacherId: oid(teacher), effectiveFrom: new Date("2026-01-01"), createdBy: new Types.ObjectId(), ...opts,
  }]);
  slot[name] = String(s._id);
}

async function makeKid(name: string, section: string, level = 3) {
  const [s] = await Student.create([{ schoolId: `MC-${name}`, name, rollNumber: "1", classId: cls[level], sectionId: oid(sec[section]), active: true }]);
  kid[name] = String(s._id);
}

/** Record a unit's day attendance, adding the listed children to its absentees. */
async function attend(unit: string, dateKey: string, absent: string[] = []) {
  const key = unit in grp ? { subjectGroupId: oid(grp[unit]) } : { sectionId: oid(sec[unit]) };
  await StudentAttendanceDay.updateOne(
    { ...key, dateKey },
    { $addToSet: { absentStudentIds: { $each: absent.map(oid) } }, $setOnInsert: { markedBy: new Types.ObjectId(), markedAt: new Date() } },
    { upsert: true },
  );
}

/** Publish a slot's class note; `keys` are the sessions chosen (null = the note carries no lesson answer). */
async function teach(name: string, dateKey: string, keys: string[] | null, noneReason?: string) {
  const s = (await RoutineSlot.findById(slot[name]).lean())!;
  const actor = String(s.teacherId);
  const note = await publishClassNote({ slotId: slot[name], date: new Date(dateKey), taughtSummaryBn: `নোট ${name} ${dateKey}`, actorId: actor, canManage: false });
  if (keys) await recordDelivery(note, { sessions: keys.map((key) => ({ key, finished: true })), noneReason }, actor);
  return note;
}

const missed = async (name: string) => (await missedClassesPage(kid[name], { today: TODAY }, { pageSize: 100 })).rows;
const brief = (r: MissedClass) => `${r.dateKey} ${r.periodNumber} ${r.subject} ${r.state}`;

const schema = builder.toSchema();
const run = (source: string, auth: Record<string, unknown> | null, variableValues?: Record<string, unknown>): Promise<ExecutionResult> =>
  graphql({ schema, source, contextValue: { auth }, variableValues }) as Promise<ExecutionResult>;

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
  await Promise.allSettled(Object.values(mongoose.models).map((m) => m.init()));
  await LessonProgressConfig.create({ classNoteQuestionOn: true });
  const [year] = await AcademicYear.create([{ label: "2026", startDate: new Date("2026-01-01"), endDate: new Date("2026-12-31"), current: true }]);
  for (const level of [3, 4]) {
    const [c] = await Class.create([{ level, nameBn: `শ্রেণি ${level}`, academicYearId: year._id }]);
    cls[level] = c._id as Types.ObjectId;
  }
  for (const [name, level] of [["A", 3], ["B", 3], ["C", 4], ["D", 3], ["E", 3], ["F", 3]] as const) {
    const [s] = await Section.create([{ classId: cls[level], code: name, nameBn: `শাখা ${name}`, ...(name === "A" ? { classTeacherId: oid(T.ct) } : {}) }]);
    sec[name] = String(s._id);
  }
  for (const [key, userId] of Object.entries(T)) {
    await User.create([{ _id: oid(userId), email: `${key}@mc.test`, passwordHash: "x", role: "TEACHER", name: `শিক্ষক ${key}`, active: true }]);
  }
  for (const [name, code] of [["Q1", "QA"], ["Q2", "QB"]] as const) {
    const [g] = await SubjectGroup.create([{ track: "quran", level: code, gender: "mixed", code, nameBn: `দল ${name}` }]);
    grp[name] = String(g._id);
  }

  await plan("ENG", 3, 2, 2, 2, { session_header: { must_cover: "নতুন শব্দ (Must-Cover 1–2)", objective: "শিশু ছবি দেখে বলবে।" } });
  await plan("ENG", 3, 1, 1, 1);
  await plan("ENG", 3, 4, 1, 1);
  await plan("BAN", 3, 1, 1, 1);
  await plan("MATH", 3, 3, 5, 5, { session_header: { must_cover: "ভাগের নিয়ম", objective: "শিশু ভাগ করবে।" } }, [LO]);
  await plan("MATH", 3, 1, 1, 1);
  await plan("MATH", 4, 3, 5, 5);
  await plan("SCI", 3, 1, 1, 2, {}, ["LO-C3-SCI-01-01"]);
  await plan("SCI", 3, 1, 2, 2, {}, ["LO-C3-SCI-01-02"]);
  await MasteryOutcome.collection.insertOne({ code: LO, labelBn: "ভাগফল বলতে পারে", classToken: "C3", subject: "MATH", status: "LOCKED" });

  await makeSlot("aSunEng", "A", "SUN", 1, "ENG", T.eng);
  await makeSlot("aSunMath", "A", "SUN", 2, "MATH", T.math);
  await makeSlot("aSunBreak", "A", "SUN", 3, "BAN", T.eng, { isBreak: true });
  await makeSlot("aSunNobody", "A", "SUN", 4, "SCI", T.eng, { teacherId: undefined }); // no teacher, no cover: no note is owed
  await makeSlot("aMonMath", "A", "MON", 1, "MATH", T.math);
  await makeSlot("aTueEng", "A", "TUE", 1, "ENG", T.eng);
  await makeSlot("aWedEng", "A", "WED", 1, "ENG", T.eng);
  await makeSlot("aThuBan", "A", "THU", 1, "BAN", T.eng);
  await makeSlot("aThuMath", "A", "THU", 2, "MATH", T.math);
  await makeSlot("aThuEng", "A", "THU", 3, "ENG", T.eng);
  await makeSlot("aSatBan", "A", "SAT", 1, "BAN", T.eng);
  await makeSlot("bMonMath", "B", "MON", 1, "MATH", T.other);
  await makeSlot("bMonEng", "B", "MON", 2, "ENG", T.other);
  await makeSlot("cThuMath", "C", "THU", 1, "MATH", T.math);
  await makeSlot("q1Sat", "Q1", "SAT", 2, "QURAN", T.q1);
  await makeSlot("q1Tue", "Q1", "TUE", 4, "QURAN", T.q1);
  await makeSlot("q2Thu", "Q2", "THU", 4, "QURAN", T.q2);
  for (const day of ["SUN", "MON", "TUE", "WED", "THU"]) await makeSlot(`d${day}`, "D", day, 1, "MATH", T.math);

  for (const name of ["ali", "beli", "two", "dola", "gina", "noor", "pointer"]) await makeKid(name, "A");
  await SubjectGroupMembership.create([{ groupId: oid(grp.Q1), studentId: oid(kid.noor), track: "quran" }]);
});

afterAll(async () => {
  await mongoose.disconnect();
  await mongo.stop();
});

describe("planTeaching", () => {
  it("a single_period_standalone plan reads its spine, without pointers or codes", () => {
    const spine = {
      must_cover: { items: ["যোগের অর্থ (Must-Cover 1–2)", "", "হাতে রেখে যোগ [TOP-MATH-3-01]"] },
      objective: { text: "যোগ করতে পারবে LO-MATH-3.1" },
    };
    expect(planTeaching({ spine })).toEqual({ topicsBn: ["যোগের অর্থ", "হাতে রেখে যোগ"], objectiveBn: "যোগ করতে পারবে" });
    // A bare code or pointer leaves no stray colon or dash.
    expect(planTeaching({ session_header: { must_cover: "Must-Cover 1: TOP-MATH-3-01: শব্দ", objective: "LO-C3-MATH-03-01 — ভাগফল বলবে" } })).toEqual({ topicsBn: ["শব্দ"], objectiveBn: "ভাগফল বলবে" });
    expect(planTeaching({ spine: {} })).toEqual({ topicsBn: [], objectiveBn: null });
  });
});

describe("missed rows", () => {
  it("a: exactly the absent day's lessons, with period, teacher, chapter, session, topics and objectives", async () => {
    await attend("A", "2026-11-01", [kid.ali]);
    await attend("A", "2026-11-02");
    await teach("aSunEng", "2026-11-01", ["2:2"]);
    await teach("aSunMath", "2026-11-01", ["3:5"]);
    await teach("aMonMath", "2026-11-02", ["1:1"]);
    const rows = await missed("ali");
    expect(rows.map(brief)).toEqual(["2026-11-01 1 ENG LESSON", "2026-11-01 2 MATH LESSON"]);
    expect(rows[0]).toMatchObject({ teacherName: "শিক্ষক eng", onLeave: false, noteBn: "নোট aSunEng 2026-11-01", groupNameBn: null });
    expect(rows[0].sessions).toEqual([
      expect.objectContaining({ chapter: "2", chapterTitle: "ENG অধ্যায় 2", sessionIndex: 2, sessionOf: 2, titleBn: "ENG 2:2", topics: ["নতুন শব্দ"], objectives: ["শিশু ছবি দেখে বলবে।"], presentOtherDay: false }),
    ]);
    expect(rows[1].sessions[0]).toMatchObject({ key: "3:5", chapter: "3", topics: ["ভাগের নিয়ম"], objectives: ["শিশু ভাগ করবে।", "ভাগফল বলতে পারে"] });
  });

  it("a: catalogue wording shows only when LOCKED; otherwise the plan's own lines and title stay", async () => {
    for (const status of ["DRAFT", "RETIRED"]) {
      await MasteryOutcome.collection.updateOne({ code: LO }, { $set: { status } });
      expect((await missed("ali"))[1].sessions[0]).toMatchObject({ titleBn: "MATH 3:5", objectives: ["শিশু ভাগ করবে।"] });
    }
    await MasteryOutcome.collection.updateOne({ code: LO }, { $set: { status: "LOCKED" } });
  });

  it("b: leave + absent → onLeave; leave recorded but marked present → nothing", async () => {
    await StudentLeaveApplication.create([{ studentId: oid(kid.beli), fromKey: "2026-11-03", toKey: "2026-11-10", reason: "জ্বর", submittedBy: new Types.ObjectId(), submittedAt: new Date() }]);
    await attend("A", "2026-11-03", [kid.beli]);
    await attend("A", "2026-11-10");
    await teach("aTueEng", "2026-11-03", ["1:1"]);
    await teach("aTueEng", "2026-11-10", ["1:1"]);
    const rows = await missed("beli");
    expect(rows.map((r) => [brief(r), r.onLeave])).toEqual([["2026-11-03 1 ENG LESSON", true]]);
  });

  it("c: a two-day session shows only the absent day; presentOtherDay only when recorded present there", async () => {
    await attend("A", "2026-11-09", [kid.two]);
    await attend("A", "2026-11-02");
    await attend("A", "2026-11-04", [kid.two]);
    await teach("aMonMath", "2026-11-09", ["1:1"]);
    await teach("aWedEng", "2026-11-04", ["4:1"]);
    await teach("aWedEng", "2026-11-11", ["4:1"]); // no attendance taken on the 11th
    const rows = await missed("two");
    expect(rows.map((r) => [brief(r), r.sessions[0].presentOtherDay])).toEqual([
      ["2026-11-09 1 MATH LESSON", true],
      ["2026-11-04 1 ENG LESSON", false],
    ]);
  });

  it("d: a note without a lesson, no note (with the cover); never on a holiday, exam day, pause or break", async () => {
    await attend("A", "2026-11-05", [kid.dola]);
    await teach("aThuBan", "2026-11-05", [], "REVISION");
    await teach("aThuEng", "2026-11-05", null);
    await RoutineSubstitution.create([{ slotId: oid(slot.aThuMath), date: new Date("2026-11-05"), coverTeacherId: oid(T.cover), createdBy: new Types.ObjectId() }]);

    await HolidayException.create([{ fromDate: new Date("2026-11-08"), toDate: new Date("2026-11-08"), type: "govt", nameBn: "ছুটি" }]);
    const exam = await Exam.collection.insertOne({ startDateKey: "2026-11-15", endDateKey: "2026-11-15" });
    await ExamRoutine.collection.insertOne({ examId: exam.insertedId, slots: [{ dateKey: "2026-11-15", classId: cls[3] }] });
    await AcademicPause.create([{ fromKey: "2026-11-22", toKey: "2026-11-22", label: "বিরতি", pauses: ["CLASS_NOTE_CHASE"] }]);
    for (const d of ["2026-11-08", "2026-11-15", "2026-11-22", "2026-11-29"]) await attend("A", d, [kid.dola]);

    const rows = await missed("dola");
    expect(rows.map((r) => [brief(r), r.teacherName, r.noneReason])).toEqual([
      ["2026-11-29 1 ENG NO_NOTE", "শিক্ষক eng", null],
      ["2026-11-29 2 MATH NO_NOTE", "শিক্ষক math", null],
      ["2026-11-05 1 BAN NO_LESSON", "শিক্ষক eng", "REVISION"],
      ["2026-11-05 2 MATH NO_NOTE", "শিক্ষক cover", null],
      ["2026-11-05 3 ENG NO_LESSON", "শিক্ষক eng", null],
    ]);
    // A day after today has no "no note" row.
    const early = await missedClassesPage(kid.dola, { dateKey: "2026-11-29", today: new Date("2026-11-28T06:00:00Z") });
    expect(early.rows).toEqual([]);
    await expect(missedClassesPage(kid.dola, { dateKey: "29-11" })).rejects.toThrow(/তারিখ/);
    await expect(missedClassesPage("x", {})).rejects.toThrow(/শিক্ষার্থী/);
  });

  it("e: a Quran-group child gets the group's note and name; that group's teacher reads it, another's is refused", async () => {
    await attend("Q1", "2026-11-07", [kid.noor]); // Saturday: Quran groups only
    const saturday = await missed("noor");
    expect(saturday.map((r) => [brief(r), r.groupNameBn])).toEqual([["2026-11-07 2 QURAN NO_NOTE", "দল Q1"]]);
    await teach("q1Sat", "2026-11-07", null);
    const rows = await missed("noor");
    expect(rows.map((r) => [brief(r), r.groupNameBn, r.noteBn])).toEqual([["2026-11-07 2 QURAN NO_LESSON", "দল Q1", "নোট q1Sat 2026-11-07"]]);
    const own = await studentMissedClassesPage(kid.noor, { today: TODAY }, TEACHER(T.q1));
    expect(own).toMatchObject({ total: 1, narrowed: false, subjects: ["QURAN"] });
    await expect(studentMissedClassesPage(kid.noor, { today: TODAY }, TEACHER(T.q2))).rejects.toThrow(/অনুমতি/);
  });

  it("g: switch OFF → a new note gives NO_LESSON, old chosen lessons still show", async () => {
    await attend("A", "2026-11-18", [kid.gina]);
    await attend("A", "2026-11-25", [kid.gina]);
    await teach("aWedEng", "2026-11-18", ["1:1"]);
    await LessonProgressConfig.updateMany({}, { $set: { classNoteQuestionOn: false } });
    await teach("aWedEng", "2026-11-25", ["1:1"]);
    await LessonProgressConfig.updateMany({}, { $set: { classNoteQuestionOn: true } });
    expect((await missed("gina")).map(brief)).toEqual(["2026-11-25 1 ENG NO_LESSON", "2026-11-18 1 ENG LESSON"]);
  });

  it("f: the pointer fallback reads the roster snapshot, not today's section", async () => {
    await attend("A", "2026-11-23", [kid.pointer]);
    await teach("aMonMath", "2026-11-23", ["1:1"]);
    await teach("bMonMath", "2026-11-23", ["1:1"]);
    await Student.updateOne({ _id: kid.pointer }, { $set: { sectionId: oid(sec.B) } });
    // Nor does today's শাখা add its own period without a note (bMonEng) or with a plain note to that day.
    expect((await missed("pointer")).map((r) => [brief(r), r.noteBn])).toEqual([["2026-11-23 1 MATH LESSON", "নোট aMonMath 2026-11-23"]]);
    await teach("bMonEng", "2026-11-23", null);
    expect(await missed("pointer")).toHaveLength(1);
  });
});

describe("today's periods", () => {
  it("a period with no note is listed only once it has ended, by the grid's times in Dhaka", async () => {
    await makeKid("today", "A");
    await attend("A", "2026-12-27", [kid.today]); // Sunday: ENG is period 1, MATH period 2
    const period = (number: number) => ({ number, durationMin: 40, isBreak: false, track: "general" as const, nameBn: `পিরিয়ড ${number}` });
    const at = async (hhmm: string) =>
      (await missedClassesPage(kid.today, { today: new Date(`2026-12-27T${hhmm}:00+06:00`) })).rows.map((r) => r.periodNumber);
    expect(await at("12:00")).toEqual([]); // no period times known: nothing is claimed today
    await PeriodGrid.create([{ audienceKey: "t", classLevels: [3], season: "regular", periods: [period(1), period(2)] }]);
    // Default day start 07:00: period 1 ends 07:40, period 2 ends 08:20.
    expect(await at("06:30")).toEqual([]);
    expect(await at("07:39")).toEqual([]);
    expect(await at("07:40")).toEqual([1]);
    expect(await at("08:00")).toEqual([1]);
    expect(await at("08:20")).toEqual([1, 2]);
    await PeriodGrid.deleteMany({});
  });
});

describe("gates", () => {
  it("h: another section's teacher is refused; a subject teacher sees and counts only their subject", async () => {
    await expect(studentMissedClassesPage(kid.ali, { today: TODAY }, TEACHER(T.other))).rejects.toThrow(/অনুমতি/);
    const eng = await studentMissedClassesPage(kid.ali, { today: TODAY }, TEACHER(T.eng));
    expect(eng).toMatchObject({ total: 1, narrowed: true, subjects: ["ENG"] });
    // The subject chips list every missed subject, whatever subject is open.
    // A past year's window (the profile's year picker).
    expect(await studentMissedClassesPage(kid.ali, { fromKey: "2025-01-01", toKey: "2025-12-31", today: TODAY }, OFFICE)).toMatchObject({ total: 0 });
    expect(await studentMissedClassesPage(kid.ali, { fromKey: "2026-01-01", toKey: "2026-12-31", today: new Date("2027-03-01T06:00:00Z") }, OFFICE)).toMatchObject({ total: 2 });
    expect(await studentMissedClassesPage(kid.ali, { subject: "ENG", today: TODAY }, OFFICE)).toMatchObject({ total: 1, subjects: ["ENG", "MATH"] });
    expect(eng.rows.map((r) => r.subject)).toEqual(["ENG"]);
    for (const auth of [TEACHER(T.ct), OFFICE]) {
      expect(await studentMissedClassesPage(kid.ali, { today: TODAY }, auth)).toMatchObject({ total: 2, narrowed: false });
    }
    const Q = `query($s: String!) { studentMissedClassesPage(studentId: $s, subject: "ENG") { total narrowed rows { subject teacherName sessions { topics objectives classroom: key } } } }`;
    const ok = await run(Q, OFFICE, { s: kid.ali });
    expect(ok.errors).toBeUndefined();
    expect((ok.data as any).studentMissedClassesPage.total).toBe(1);
    const no = await run(Q, { userId: id(), role: "GUARDIAN" }, { s: kid.ali });
    expect(no.errors?.length).toBeGreaterThan(0);
  });

  it("h: a teacher whose slot has ended is refused", async () => {
    await makeSlot("ended", "A", "SAT", 6, "ENG", T.cover, { effectiveTo: new Date("2026-12-15") });
    await expect(studentMissedClassesPage(kid.ali, { today: TODAY }, TEACHER(T.cover))).rejects.toThrow(/অনুমতি/);
    const before = await studentMissedClassesPage(kid.ali, { today: new Date("2026-12-15T06:00:00Z") }, TEACHER(T.cover));
    expect(before.subjects).toEqual(["ENG"]);
    await RoutineSlot.deleteOne({ _id: slot.ended });
  });

  it("i: guardians — only a linked child, no teacher anywhere, and the old call is unchanged", async () => {
    const guardianId = new Types.ObjectId();
    await Guardian.collection.insertOne({ _id: guardianId, active: true });
    for (const name of ["ali", "dola"]) await GuardianLink.create([{ guardianId, studentId: oid(kid[name]), relation: "মা", active: true }]);
    const auth = { userId: String(guardianId), role: "GUARDIAN" };
    const FIELDS = `total rows { dateKey subject periodNumber state groupNameBn noteBn onLeave homework { description }
      sessions { chapter chapterTitle topics objectives presentOtherDay sessionIndex } }`;
    const OLD = `query($s: String!) { childMissedLessonsPage(studentId: $s) { ${FIELDS} } }`;
    const ALL = `query($s: String!) { childMissedLessonsPage(studentId: $s, allClasses: true) { ${FIELDS} } }`;
    const DAY = `query($s: String!) { childMissedLessonsPage(studentId: $s, dateKey: "2026-11-05") { ${FIELDS} } }`;
    const page = async (q: string, s: string) => {
      const r = await run(q, auth, { s });
      expect(r.errors).toBeUndefined();
      return (r.data as any).childMissedLessonsPage;
    };
    // Without the new args only chosen lessons, with none of the new values.
    expect((await page(OLD, kid.dola)).total).toBe(0);
    const old = await page(OLD, kid.ali);
    expect(old.total).toBe(2);
    expect(old.rows[0]).toMatchObject({ periodNumber: null, state: null, groupNameBn: null });
    expect(old.rows[0].sessions[0]).toMatchObject({ chapterTitle: null, topics: null, objectives: null, presentOtherDay: null });
    expect((await page(ALL, kid.dola)).total).toBe(5);
    expect((await page(DAY, kid.dola)).rows.map((r: any) => r.state)).toEqual(["NO_LESSON", "NO_NOTE", "NO_LESSON"]);
    expect((await page(ALL, kid.ali)).rows[0].sessions[0].topics).toEqual(["নতুন শব্দ"]);
    // The day's homework and home guide come with both reads.
    const hwId = new Types.ObjectId();
    await HomeworkItem.collection.insertOne({ _id: hwId, description: "পৃষ্ঠা ১২ পড়বে", qCount: 3, timeDecl: 10 } as never);
    await ClassNote.updateMany({ _id: { $in: (await LessonDelivery.find({ rosterStudentIds: oid(kid.ali), subject: "ENG", "sessions.chapter": "2" }).lean()).map((d) => d.noteId) } }, { $set: { homeworkItemId: hwId } });
    await SessionHomeGuide.collection.insertOne({ classToken: "C3", subject: "ENG", chapter: 2, sessionIndex: 2, steps: [{ textBn: "ছবি দেখান" }], homeTimeMin: 15, classworkItems: [], active: true } as never);
    const EXTRA = (args: string) => `query($s: String!) { childMissedLessonsPage(studentId: $s${args}) { rows { subject noteBn homework { description qCount } sessions { guide { steps } } } } }`;
    for (const args of ["", ", allClasses: true"]) {
      const row = (await page(EXTRA(args), kid.ali)).rows.find((r: any) => r.subject === "ENG");
      expect(row).toMatchObject({ homework: { description: "পৃষ্ঠা ১২ পড়বে", qCount: 3 }, sessions: [{ guide: { steps: ["ছবি দেখান"] } }] });
      expect(row.noteBn).toMatch(/^নোট aSunEng/);
    }
    const other = await run(ALL, auth, { s: kid.beli });
    expect(other.errors?.[0]?.message).toMatch(/অনুমতি/);
    // The teacher's reason reaches the guardian; a note that was never asked carries none.
    const reasons = (await page(`query($s: String!) { childMissedLessonsPage(studentId: $s, dateKey: "2026-11-05") { rows { subject noneReason } } }`, kid.dola)).rows;
    expect(reasons.map((r: any) => [r.subject, r.noneReason])).toEqual([["BAN", "REVISION"], ["MATH", null], ["ENG", null]]);
    const types = await run(`{ a: __type(name: "MissedLesson") { fields { name } } b: __type(name: "MissedLessonSession") { fields { name } } }`, auth);
    const names = [...(types.data as any).a.fields, ...(types.data as any).b.fields].map((f: any) => f.name);
    expect(names.filter((n: string) => /teacher|cover/i.test(n))).toEqual([]);
  });
});

describe("paging", () => {
  const dates = ["2026-09-06", "2026-09-07", "2026-09-08", "2026-09-09", "2026-09-10", "2026-09-13", "2026-09-14", "2026-09-15", "2026-09-16", "2026-09-17", "2026-09-20", "2026-09-21"];
  const slotFor = (k: string) => `d${["SUN", "MON", "TUE", "WED", "THU", "FRI", "SAT"][new Date(k).getUTCDay()]}`;

  it("j: ten a page, newest first, no overlap, and the same number of queries for 2 and 12 absent days", async () => {
    await makeKid("few", "D");
    await makeKid("many", "D");
    for (const [i, d] of dates.entries()) {
      await attend("D", d, i < 2 ? [kid.few, kid.many] : [kid.many]);
      await teach(slotFor(d), d, ["3:5"]);
    }
    const count = async (name: string) => {
      let n = 0;
      mongoose.set("debug", () => {
        n += 1;
      });
      const r = await missedClassesPage(kid[name], { today: TODAY }, { pageSize: 10 });
      mongoose.set("debug", false);
      return { n, r };
    };
    const few = await count("few");
    const many = await count("many");
    expect(few.r.total).toBe(2);
    expect(many.r.total).toBe(12);
    expect(many.n).toBe(few.n);
    const second = await missedClassesPage(kid.many, { today: TODAY }, { page: 2, pageSize: 10 });
    expect([...many.r.rows, ...second.rows].map((r) => r.dateKey)).toEqual([...dates].reverse());
    expect(many.r.rows).toHaveLength(10);
  });
});

describe("the tracker's absentees", () => {
  it("l: total equals the session's absentCount; names by name; another section's teacher is refused", async () => {
    const tracker = await sectionTracker(sec.D, "MATH", OFFICE, TODAY);
    const count = tracker.sessions.find((s) => s.key === "3:5")!.absentCount;
    const page = await sessionAbsenteesPage(sec.D, "MATH", "3:5", {}, OFFICE);
    expect(page.total).toBe(count);
    expect(page.rows.map((r) => [r.name, r.absentOn.length, r.leaveOn.length, r.presentOtherDay])).toEqual([
      ["few", 2, 0, true],
      ["many", 12, 0, false],
    ]);
    await expect(sessionAbsenteesPage(sec.D, "MATH", "3:5", {}, TEACHER(T.other))).rejects.toThrow(/অনুমতি/);
    const Q = `query($s: String!) { lessonSessionAbsenteesPage(sectionId: $s, subject: "MATH", sessionKey: "3:5") { total rows { studentId name absentOn leaveOn presentOtherDay } } }`;
    const r = await run(Q, OFFICE, { s: sec.D });
    expect(r.errors).toBeUndefined();
    expect((r.data as any).lessonSessionAbsenteesPage.total).toBe(count);
  });
});

describe("MISSED = absent on every taught day", () => {
  it("k: the status rule", () => {
    const days = ["d1", "d2", "d3"];
    expect(objectiveStatusOf({ absentOn: ["d1"], unknownOn: [] }, days)).toBe("TAUGHT");
    expect(objectiveStatusOf({ absentOn: days, unknownOn: [] }, days)).toBe("MISSED");
    expect(objectiveStatusOf({ absentOn: ["d1"], unknownOn: ["d2", "d3"] }, days)).toBe("UNKNOWN");
    expect(objectiveStatusOf({ absentOn: [], unknownOn: [] }, [])).toBe("NOT_TAUGHT");
  });

  it("k: the suggestion engine and the child view, across merged source sections", async () => {
    for (const [name, section] of [["half", "E"], ["whole", "E"], ["moved1", "F"], ["moved2", "F"], ["blank", "E"]] as const) await makeKid(name, section);
    await makeSlot("eSunSci", "E", "SUN", 1, "SCI", T.math);
    await makeSlot("fSunSci", "F", "SUN", 1, "SCI", T.math);
    // The source শাখা taught 1:1 first: moved1 and moved2 were absent.
    await attend("F", "2026-10-04", [kid.moved1, kid.moved2]);
    await teach("fSunSci", "2026-10-04", ["1:1"]);
    await Student.updateMany({ _id: { $in: [kid.moved1, kid.moved2] } }, { $set: { sectionId: oid(sec.E) } });
    await SectionMerge.create([{ classId: cls[3], combinedSectionId: oid(sec.E), sourceSectionIds: [oid(sec.F)], mergedBy: new Types.ObjectId() }]);
    // The combined শাখা taught it again: moved1 was there, moved2 was not; half missed one of two days, whole both.
    await attend("E", "2026-10-11", [kid.moved2, kid.half, kid.whole]);
    await teach("eSunSci", "2026-10-11", ["1:1"]);
    await attend("E", "2026-10-18", [kid.whole, kid.blank, kid.moved2]);
    await teach("eSunSci", "2026-10-18", ["1:1"]);
    await teach("eSunSci", "2026-10-25", ["1:2"]); // nobody's attendance taken

    const outcomes = new Map([
      ["LO-C3-SCI-01-01", { chapterNumber: 1 }],
      ["LO-C3-SCI-01-02", { chapterNumber: 1 }],
    ]) as never;
    const facts = await lessonFactsOf(oid(sec.E), "SCI", outcomes);
    const of = (name: string) => (facts.missedBy.get(kid[name]) ?? []).map((m) => m.missedOn).sort();
    expect(of("half")).toEqual([]);
    expect(of("whole")).toEqual(["2026-10-11", "2026-10-18"]);
    expect(of("moved1")).toEqual([]);
    expect(of("moved2")).toEqual(["2026-10-04", "2026-10-11", "2026-10-18"]);
    expect(of("blank")).toEqual([]);

    // The combined শাখা's absentees include the source শাখা's day, like its absentCount.
    const count = (await sectionTracker(sec.E, "SCI", OFFICE, TODAY)).sessions.find((s) => s.key === "1:1")!.absentCount;
    const absentees = await sessionAbsenteesPage(sec.E, "SCI", "1:1", {}, OFFICE);
    expect([count, absentees.total]).toEqual([5, 5]);
    expect(absentees.rows.find((r) => r.name === "moved1")!.absentOn).toEqual(["2026-10-04"]);

    const lesson = async (name: string) => (await studentObjectiveLessons(kid[name], "SCI", ["LO-C3-SCI-01-01", "LO-C3-SCI-01-02"])).map((l) => [l.status, l.absentOn.length, l.taughtOn.length]);
    expect(await lesson("half")).toEqual([["TAUGHT", 1, 2], ["UNKNOWN", 0, 1]]);
    expect(await lesson("whole")).toEqual([["MISSED", 2, 2], ["UNKNOWN", 0, 1]]);
  });
});

// Last: enrolment rows switch the whole database to enrolment-dated rosters.
describe("class change", () => {
  it("f: each absent day shows that day's section and group only; the same chapter:session never merges", async () => {
    await makeKid("moved", "C", 4);
    const year = (await AcademicYear.findOne({ current: true }).lean())!._id;
    await Enrolment.create([
      { studentId: oid(kid.moved), academicYearId: year, classId: cls[3], classLevel: 3, sectionId: oid(sec.A), status: "CLOSED", startKey: "2026-01-01", endKey: "2026-12-01" },
      { studentId: oid(kid.moved), academicYearId: year, classId: cls[4], classLevel: 4, sectionId: oid(sec.C), status: "ACTIVE", startKey: "2026-12-02" },
    ]);
    await SubjectGroupPastMembership.create([{ studentId: oid(kid.moved), groupId: oid(grp.Q1), track: "quran", fromKey: "", toKey: "2026-12-01", reason: "moved" }]);
    await SubjectGroupMembership.create([{ groupId: oid(grp.Q2), studentId: oid(kid.moved), track: "quran" }]);

    await attend("Q1", "2026-11-16"); // present for class 3's MATH 3:5
    await attend("A", "2026-11-16");
    await teach("aMonMath", "2026-11-16", ["3:5"]);
    await attend("Q1", "2026-12-01", [kid.moved]);
    await attend("Q2", "2026-12-03", [kid.moved]);
    await teach("aTueEng", "2026-12-01", ["1:1"]);
    await teach("aThuBan", "2026-12-03", [], "TEST"); // the old section, after the change
    await teach("cThuMath", "2026-12-03", ["3:5"]);
    await teach("q1Tue", "2026-12-01", null);
    await teach("q2Thu", "2026-12-03", null);

    const rows = await missed("moved");
    expect(rows.map((r) => [brief(r), r.groupNameBn])).toEqual([
      ["2026-12-03 1 MATH LESSON", null],
      ["2026-12-03 4 QURAN NO_LESSON", "দল Q2"],
      ["2026-12-01 1 ENG LESSON", null],
      ["2026-12-01 4 QURAN NO_LESSON", "দল Q1"],
    ]);
    expect(rows[0].sessions[0].presentOtherDay).toBe(false);

    const math = (await studentLessonsFor(kid.moved, OFFICE)).subjects.find((s) => s.subject === "MATH")!;
    expect(math.sessions.filter((s) => s.key === "3:5").map((s) => [s.classLevel, s.taughtOn])).toEqual([
      [3, ["2026-11-16"]],
      [4, ["2026-12-03"]],
    ]);
    expect(await LessonDelivery.countDocuments({ rosterStudentIds: oid(kid.moved), dateKey: "2026-12-03" })).toBe(1);
  });
});
