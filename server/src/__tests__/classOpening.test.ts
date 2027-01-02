/**
 * Class opening: a few Quran groups have class on calendar holidays. In-memory MongoDB,
 * real services. Invented people and dates only.
 * Calendar used: holiday Mon 1 Feb – Sun 28 Feb 2027; opening Tue 2 – Thu 25 Feb
 * except Tue 9 Feb, 10:00–13:00.
 */
import mongoose, { Types } from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";
import { DAYS_OF_WEEK } from "@scd/shared";
import { Class } from "../modules/foundation/models/Class";
import { Section } from "../modules/foundation/models/Section";
import { Student } from "../modules/foundation/models/Student";
import { User } from "../modules/foundation/models/User";
import { HolidayException } from "../modules/routine/models/HolidayException";
import { ClassOpening } from "../modules/routine/models/ClassOpening";
import { RoutineSlot } from "../modules/routine/models/RoutineSlot";
import { SubjectGroup } from "../modules/routine/models/SubjectGroup";
import { SubjectGroupMembership } from "../modules/routine/models/SubjectGroupMembership";
import { SubjectGroupPastMembership } from "../modules/routine/models/SubjectGroupPastMembership";
import { StudentAttendanceDay } from "../modules/attendance/models/StudentAttendanceDay";
import { Notification } from "../modules/notifications/models/Notification";
import { parseDateKey } from "../modules/attendance/dates";
import {
  amendAttendanceUnit,
  markAttendanceUnit,
  myMarkingUnits,
} from "../modules/attendance/services/StudentAttendanceService";
import {
  attendanceUnitsForDate,
  studentAttendanceHistory,
  unmarkedSections,
} from "../modules/attendance/services/AttendanceReportService";
import { dispatchAttendanceReminders } from "../modules/attendance/services/AttendanceReminderService";
import { myDayFor } from "../modules/routine/services/MyDayService";
import { childRoutine, childRoutineRange } from "../modules/guardian/services/GuardianPortalService";
import { resetSchedulerMemory, runSchedulerTick } from "../modules/notifications/services/SchedulerService";
import type { AppContext } from "../context";

jest.setTimeout(120_000);

const OPEN = "2027-02-08"; // a Monday inside the opening
const NORMAL = "2027-03-01"; // a Monday after the holiday

let mongo: MongoMemoryServer;
beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
  // allSettled: one unrelated model has a partial index this in-memory MongoDB cannot build.
  await Promise.allSettled(Object.values(mongoose.models).map((model) => model.init()));
});
afterAll(async () => {
  await mongoose.disconnect();
  await mongo.stop();
});

const insert = async (model: mongoose.Model<any>, doc: Record<string, unknown>): Promise<Types.ObjectId> =>
  (await model.collection.insertOne(doc)).insertedId as Types.ObjectId;

const at = (key: string, hour: number, minute = 0): Date => {
  const d = parseDateKey(key);
  d.setHours(hour, minute);
  return d;
};
const ctx = (userId: Types.ObjectId): AppContext =>
  ({ auth: { userId: userId.toString(), role: "TEACHER" } }) as unknown as AppContext;
const unit = (id: Types.ObjectId) => ({ unitType: "subjectgroup" as const, unitId: id.toString() });

interface World {
  teacher: Types.ObjectId;
  otherTeacher: Types.ObjectId;
  open: Types.ObjectId;
  closed: Types.ObjectId;
  section: Types.ObjectId;
  member: string;
  outsider: string;
}
let w: World;

const user = (name: string, role: string) =>
  insert(User, { name, role, active: true, email: `${name}@example.test`, additionalTemplates: [] });
const group = (code: string, track = "quran") =>
  insert(SubjectGroup, { track, level: "L", gender: "mixed", code, nameBn: code, active: true });

async function slots(
  groupType: "section" | "subjectgroup",
  groupId: Types.ObjectId,
  teacherId: Types.ObjectId,
  periodNumber: number,
  track: string,
): Promise<void> {
  for (const dayOfWeek of DAYS_OF_WEEK.slice(0, 5)) {
    await insert(RoutineSlot, {
      groupType, groupId, teacherId, dayOfWeek, periodNumber, track,
      subject: track === "general" ? "MATH" : track.toUpperCase(),
      isBreak: false, active: true, effectiveFrom: new Date(2026, 0, 1),
    });
  }
}

const opening = (over: Record<string, unknown> = {}) =>
  ClassOpening.create({
    fromKey: "2027-02-02", toKey: "2027-02-25", exceptKeys: ["2027-02-09"],
    groupIds: [w.open], startTime: "10:00", endTime: "13:00", active: true, ...over,
  });

beforeEach(async () => {
  resetSchedulerMemory();
  await Promise.all(Object.values(mongoose.models).map((model) => model.deleteMany({})));
  const teacher = await user("teacher", "TEACHER");
  const otherTeacher = await user("other", "TEACHER");
  await user("office", "OFFICE");
  await user("principal", "PRINCIPAL");
  const classId = await insert(Class, { level: 3, nameBn: "C3", active: true });
  // The open group's teacher is also a class teacher and has general + Arabic periods.
  const section = await insert(Section, { classId, code: "ALL", nameBn: "S", active: true, classTeacherId: teacher });
  const open = await group("OPEN");
  const closed = await group("CLOSED");
  const arabic = await group("ARABIC", "arabic");
  await slots("subjectgroup", open, teacher, 1, "quran");
  await slots("subjectgroup", open, teacher, 2, "quran");
  await slots("subjectgroup", closed, otherTeacher, 1, "quran");
  await slots("subjectgroup", arabic, teacher, 3, "arabic");
  await slots("section", section, teacher, 4, "general");
  const child = async (n: number, groupId: Types.ObjectId): Promise<string> => {
    const id = await insert(Student, { name: `Child ${n}`, schoolId: `T-${n}`, classId, sectionId: section, active: true });
    await insert(SubjectGroupMembership, { groupId, studentId: id, track: "quran" });
    return id.toString();
  };
  const member = await child(1, open);
  const outsider = await child(2, closed);
  await insert(HolidayException, {
    fromDate: parseDateKey("2027-02-01"), toDate: parseDateKey("2027-02-28"),
    type: "special", nameBn: "H", active: true,
  });
  w = { teacher, otherTeacher, open, closed, section, member, outsider };
});

const mark = (key: string, id = w.open, teacher = w.teacher, absent: string[] = []) =>
  markAttendanceUnit(ctx(teacher), unit(id), key, absent, at(key, 11));
const amend = (key: string, id = w.open) =>
  amendAttendanceUnit(unit(id), key, [], w.otherTeacher.toString(), at("2027-03-10", 11));
const reminders = async () =>
  (await Notification.find({ kind: "ATTENDANCE_REMINDER" }).lean()).map((n) => String(n.recipientUserId));
const myDaySlots = async (key: string) =>
  (await myDayFor(ctx(w.teacher), key)).slots.map((s) => ({
    group: String(s.groupId), period: s.periodNumber, start: s.startTime, end: s.endTime,
  }));
const childSlots = async (id: string, key: string) =>
  (await childRoutine(id, parseDateKey(key))).slots.map((s) => [s.subject, s.startHHMM, s.endHHMM]);
const BLOCK = [["QURAN", "10:00", "13:00"]];

describe("marking on a holiday", () => {
  beforeEach(() => opening());

  it("an open group can be marked and amended", async () => {
    await expect(mark(OPEN, w.open, w.teacher, [w.member])).resolves.toBeTruthy();
    await expect(amend(OPEN)).resolves.toBeTruthy();
  });

  it("a group that is not open, and a section, are refused", async () => {
    await expect(mark(OPEN, w.closed, w.otherTeacher)).rejects.toThrow("HOLIDAY");
    await expect(amend(OPEN, w.closed)).rejects.toThrow("HOLIDAY");
    await expect(
      amendAttendanceUnit({ unitType: "section", unitId: w.section.toString() }, OPEN, [], w.teacher.toString(), at("2027-03-10", 11)),
    ).rejects.toThrow("HOLIDAY");
  });

  it.each([
    ["an excepted day", "2027-02-09"],
    ["a Friday", "2027-02-05"],
    ["a Saturday", "2027-02-06"],
    ["the day before the range", "2027-02-01"],
    ["the day after the range", "2027-02-28"],
  ])("%s is refused", async (_label, key) => {
    await expect(amend(key)).rejects.toThrow("HOLIDAY");
    expect(await attendanceUnitsForDate(key)).toEqual([]);
  });

  it("an inactive row opens nothing", async () => {
    await ClassOpening.updateMany({}, { active: false });
    await expect(mark(OPEN)).rejects.toThrow("HOLIDAY");
    expect(await myMarkingUnits(w.teacher.toString(), OPEN)).toEqual([]);
  });

  it("the teacher's list and the Office list hold only the open group", async () => {
    expect((await myMarkingUnits(w.teacher.toString(), OPEN)).map((u) => u.unitId)).toEqual([w.open.toString()]);
    expect(await myMarkingUnits(w.otherTeacher.toString(), OPEN)).toEqual([]);
    const units = await attendanceUnitsForDate(OPEN);
    expect(units.map((u) => [u.unitId, u.studentCount])).toEqual([[w.open.toString(), 1]]);
    // The whole-school chase list stays empty on a holiday.
    expect(await unmarkedSections(OPEN)).toEqual([]);
  });

  it("a mark counts only for children of the open group", async () => {
    await mark(OPEN, w.open, w.teacher, [w.member]);
    const of = (id: string) => studentAttendanceHistory(id, "2027-02-01", "2027-02-28");
    expect(await of(w.member)).toMatchObject({ markedDays: 1, absentDays: 1 });
    expect(await of(w.outsider)).toMatchObject({ markedDays: 0, absentDays: 0 });
    // Nobody is messaged about the absence.
    expect(await Notification.countDocuments({})).toBe(0);
  });
});

describe("what teacher and guardian see", () => {
  beforeEach(() => opening());

  it("My Day shows one block for the open group, 10:00 to 13:00", async () => {
    expect(await myDaySlots(OPEN)).toEqual([{ group: w.open.toString(), period: 1, start: "10:00", end: "13:00" }]);
  });

  it("a member sees one block and the holiday name; another child the holiday only", async () => {
    expect(await childSlots(w.member, OPEN)).toEqual(BLOCK);
    expect(await childRoutine(w.member, parseDateKey(OPEN))).toMatchObject({ dayType: "HOLIDAY", holidayNameBn: "H" });
    expect(await childSlots(w.outsider, OPEN)).toEqual([]);
  });

  it("a child who left the group before the date sees the holiday only", async () => {
    const studentId = new Types.ObjectId(w.member);
    await SubjectGroupMembership.deleteMany({ studentId });
    await insert(SubjectGroupPastMembership, {
      studentId, groupId: w.open, track: "quran", fromKey: "", toKey: "2027-02-07", reason: "moved",
    });
    expect(await childSlots(w.member, "2027-02-07")).toEqual(BLOCK);
    expect(await childSlots(w.member, OPEN)).toEqual([]);
    const days = await childRoutineRange(w.member, parseDateKey("2027-02-07"), parseDateKey(OPEN));
    expect(days.map((d) => [d.dateKey, d.slots.length])).toEqual([[OPEN, 0], ["2027-02-07", 1]]);
  });

  it("the range read agrees with the single day", async () => {
    const days = await childRoutineRange(w.member, parseDateKey("2027-02-05"), parseDateKey("2027-02-09"));
    expect(days.map((d) => [d.dateKey, d.slots.map((s) => [s.subject, s.startHHMM, s.endHHMM])])).toEqual([
      ["2027-02-09", []],
      [OPEN, BLOCK],
      ["2027-02-07", BLOCK],
      ["2027-02-06", []],
      ["2027-02-05", []],
    ]);
  });
});

describe("reminder", () => {
  beforeEach(() => opening());
  const tick = (hour: number, minute = 0, key = OPEN) => runSchedulerTick(at(key, hour, minute));

  it("goes once, only to the open group's teacher, 30 minutes after the start", async () => {
    for (const [h, m] of [[9, 59], [10, 0], [10, 29]]) await tick(h, m);
    expect(await reminders()).toEqual([]);
    await tick(10, 30);
    // Later ticks, a restarted process and the normal day's tier times add nothing.
    await tick(10, 31);
    resetSchedulerMemory();
    for (const [h, m] of [[10, 45], [12, 10], [12, 45], [14, 0]]) await tick(h, m);
    expect(await reminders()).toEqual([w.teacher.toString()]);
    expect(await Notification.countDocuments({})).toBe(1);
  });

  it("is not sent for the Office or Principal step, even when asked directly", async () => {
    await dispatchAttendanceReminders("T1245", OPEN, at(OPEN, 16));
    await dispatchAttendanceReminders("T1400", OPEN, at(OPEN, 16));
    await dispatchAttendanceReminders("T1210", OPEN, at(OPEN, 10, 29));
    expect(await reminders()).toEqual([]);
  });

  it("is not sent once the group is marked", async () => {
    await mark(OPEN);
    await tick(10, 30);
    expect(await reminders()).toEqual([]);
  });

  it("nothing on an excepted day or a holiday Friday", async () => {
    await tick(10, 30, "2027-02-09");
    await tick(10, 30, "2027-02-05");
    expect(await reminders()).toEqual([]);
  });
});

describe("a raw row with fields left out", () => {
  it("has no excepted day without exceptKeys, and no open group without groupIds", async () => {
    const row = { fromKey: "2027-02-02", toKey: "2027-02-25", startTime: "10:00", endTime: "13:00", active: true };
    await insert(ClassOpening, { ...row, groupIds: [w.open] });
    await insert(ClassOpening, { ...row }); // no groupIds
    await insert(ClassOpening, { ...row, groupIds: [] });

    expect(await myDaySlots(OPEN)).toEqual([{ group: w.open.toString(), period: 1, start: "10:00", end: "13:00" }]);
    expect(await childSlots(w.member, OPEN)).toEqual(BLOCK);
    await runSchedulerTick(at(OPEN, 10, 30));
    expect(await reminders()).toEqual([w.teacher.toString()]);
  });
});

describe("with no opening row", () => {
  it("a holiday is as before everywhere", async () => {
    await expect(mark(OPEN)).rejects.toThrow("HOLIDAY");
    expect(await myMarkingUnits(w.teacher.toString(), OPEN)).toEqual([]);
    expect(await attendanceUnitsForDate(OPEN)).toEqual([]);
    expect(await myDaySlots(OPEN)).toEqual([]);
    expect(await childSlots(w.member, OPEN)).toEqual([]);
    const days = await childRoutineRange(w.member, parseDateKey(OPEN), parseDateKey(OPEN));
    expect(days[0].slots).toEqual([]);
    await runSchedulerTick(at(OPEN, 10, 30));
    expect(await Notification.countDocuments({})).toBe(0);
  });
});

describe("a normal school day", () => {
  it("is unchanged by an opening row that covers it", async () => {
    const read = async () => ({
      marking: await myMarkingUnits(w.teacher.toString(), NORMAL),
      units: await attendanceUnitsForDate(NORMAL),
      day: await myDaySlots(NORMAL),
      child: await childSlots(w.member, NORMAL),
      unmarked: await unmarkedSections(NORMAL),
    });
    const before = await read();
    await opening({ fromKey: NORMAL, toKey: NORMAL, exceptKeys: [] });
    expect(await read()).toEqual(before);
    expect(before.day.length).toBeGreaterThan(1);
  });
});

describe("the row itself", () => {
  it.each([
    [{ fromKey: "2027-2-2" }],
    [{ toKey: "2027-02-01" }],
    [{ endTime: "10:00" }],
    [{ groupIds: [] }],
  ])("rejects %j", async (bad) => {
    await expect(opening(bad)).rejects.toThrow();
  });
});
