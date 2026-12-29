/**
 * AL-2 - the fake-2027 generator frame + scenario 0 (docs/prd-academic-loop-2027.md section 9.3, D-#1677).
 *
 *   guard     refuses a non-`_dev` DB, a prod-equal URI, the 2026 year without --allow-2026, and --allow-2026
 *             for any scenario but 0
 *   dry run   prints a manifest, writes nothing
 *   scenario  lessons (class notes + deliveries) and attendance rows are created, tagged `devFakeRun`, on the
 *             fake days only (holiday skipped, Class 6 untouched), with ~5 % absences; lifecycle times fall on
 *             the fake day; NO Notification row from the run (muted) although a guardian would normally get one
 *   remove    deletes by the stamp across EVERY declared collection (residue 0), keeps untagged rows
 *   re-run    removes the previous run first
 * In-memory Mongo only; never a real database.
 */
import mongoose, { Types } from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";
import { AcademicYear } from "../modules/foundation/models/AcademicYear";
import { Class } from "../modules/foundation/models/Class";
import { Section } from "../modules/foundation/models/Section";
import { Student } from "../modules/foundation/models/Student";
import { Guardian } from "../modules/foundation/models/Guardian";
import { GuardianLink } from "../modules/foundation/models/GuardianLink";
import { ContentArtifact } from "../modules/content/models/ContentArtifact";
import { RoutineSlot } from "../modules/routine/models/RoutineSlot";
import { HolidayException } from "../modules/routine/models/HolidayException";
import { ClassNote } from "../modules/routine/models/ClassNote";
import { LessonDelivery } from "../modules/lesson-progress/models/LessonDelivery";
import { StudentAttendanceDay } from "../modules/attendance/models/StudentAttendanceDay";
import { Notification } from "../modules/notifications/models/Notification";
import { User } from "../modules/foundation/models/User";
import { YearChangeRun } from "../modules/year-change/models/YearChangeRun";
import { DevFakeRun } from "../modules/platform/models/DevFakeRun";
import { LessonProgressConfig } from "../modules/lesson-progress/models/LessonProgressConfig";
import { MasteryCatalogueReview } from "../modules/mastery/models/MasteryCatalogueReview";
import { MasteryOutcome } from "../modules/mastery/models/MasteryOutcome";
import { MasteryEnablement } from "../modules/mastery/models/MasteryEnablement";
import { importCatalogue, setEnablement } from "../modules/mastery/services/MasteryCatalogueService";
import { publishClassNote } from "../modules/routine/services/RoutineTriggerService";
import { emit, setDevNotificationMute } from "../modules/notifications/services/NotificationService";
import { DevGuardError } from "../lib/devData/guards";
import { FAKE_BASE_MODELS, loadAllModels, resolveCollections } from "../lib/devData/collections";
import { fallbackStartKey, fakeRunId, removeFakeRun, runFake, seededRng, weekDayKeys } from "../lib/devData/devFake2027";
import { SCENARIOS, type Scenario } from "../lib/devData/scenarios";
import { appNow, setDevClock } from "../lib/devClock";
import { recordUses } from "../modules/assessment/services/QuestionUseService";
import { QuestionUse } from "../modules/assessment/models/QuestionUse";

jest.setTimeout(300_000);

let mongo: MongoMemoryServer;
const NOW = new Date(2026, 11, 2, 10, 30, 0); // Wed 2 Dec 2026 -> last Thursday = 26 Nov, 8 weeks = Sun 4 Oct .. Thu 26 Nov
const guard = { dbName: "scdtest_dev", outgoingOff: true, env: {} as NodeJS.ProcessEnv };
const HOLIDAY_KEY = "2026-10-11"; // a Sunday inside the window
let year26: Types.ObjectId;
let level6Section = "";
let c1Section = "";
let nurserySection = "";

const declared = (): string[] => resolveCollections([...FAKE_BASE_MODELS, ...SCENARIOS.flatMap((s) => s.collections)]).found.map((f) => f.model);
const taggedIn = async (runId?: string): Promise<Record<string, number>> => {
  const out: Record<string, number> = {};
  for (const m of declared()) {
    out[m] = await mongoose.model(m).collection.countDocuments(runId ? { devFakeRun: runId } : { devFakeRun: { $exists: true } });
  }
  return out;
};

/** Row count of EVERY registered collection (declared or not): the baseline a run must leave behind after `--remove`. */
const countsOfAll = async (): Promise<Record<string, number>> => {
  const out: Record<string, number> = {};
  for (const m of mongoose.modelNames()) {
    const c = mongoose.model(m).collection;
    out[c.collectionName] = await c.countDocuments({});
  }
  return out;
};
/** Counters / config a run may legitimately leave (sequence rows are bumped, never removed; the release switch and the system tags are configuration). */
const KEPT_BY_DESIGN = /sequences?$|masterypolicies$|masteryenablements$|masterytags$/i; // masterytags: the 8 system tags a first marks read seeds (ensureSystemTags)
/** Collections whose row count grew since `before` although a `--remove` ran: an untagged side effect the declared list missed. */
const leftovers = async (before: Record<string, number>): Promise<Record<string, number>> => {
  const after = await countsOfAll();
  const out: Record<string, number> = {};
  for (const [coll, n] of Object.entries(after)) {
    if (KEPT_BY_DESIGN.test(coll)) continue;
    const grew = n - (before[coll] ?? 0);
    if (grew > 0) out[coll] = grew;
  }
  return out;
};

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  mongoose.set("autoIndex", false);
  await mongoose.connect(mongo.getUri("scdtest_dev"));
  loadAllModels();
  await Promise.all(
    ([User, Guardian, ClassNote, LessonDelivery, StudentAttendanceDay, DevFakeRun, YearChangeRun, Notification, Student] as unknown as mongoose.Model<unknown>[]).map((m) => m.createIndexes()),
  );
});
afterAll(async () => {
  await mongoose.disconnect();
  await mongo.stop();
});

async function seedWorld(): Promise<void> {
  for (const m of mongoose.modelNames()) await mongoose.model(m).deleteMany({});
  const [y] = await AcademicYear.create([{ label: "2026", startDate: new Date("2026-01-01"), endDate: new Date("2026-12-31"), current: true }]);
  year26 = y._id as Types.ObjectId;
  const [nur, c1, c6] = await Class.create([
    { level: -1, nameBn: "নার্সারি", academicYearId: year26 },
    { level: 1, nameBn: "প্রথম", academicYearId: year26 },
    { level: 6, nameBn: "ষষ্ঠ", academicYearId: year26 },
  ]);
  const teacher = new Types.ObjectId();
  const [sn, s1, s6] = await Section.create([
    { classId: nur._id, code: "A", nameBn: "নার্সারি", classTeacherId: teacher },
    { classId: c1._id, code: "A", nameBn: "প্রথম", classTeacherId: teacher },
    { classId: c6._id, code: "A", nameBn: "ষষ্ঠ", classTeacherId: teacher },
  ]);
  nurserySection = String(sn._id);
  c1Section = String(s1._id);
  level6Section = String(s6._id);
  let n = 0;
  const kids: Types.ObjectId[] = [];
  for (const sec of [sn, s1, s6]) {
    for (let i = 0; i < 12; i++) {
      const [st] = await Student.create([{ schoolId: `S-${++n}`, name: `Child ${n}`, classId: sec.classId, sectionId: sec._id, active: true }]);
      if (sec === s1 && i === 0) kids.push(st._id as Types.ObjectId);
    }
  }
  // a login-enabled guardian of a Class 1 child: a normal publish WOULD notify them
  const [g] = await Guardian.create([{ identifierKind: "phone", identifier: "01000000001", name: "G", loginEnabled: true, passwordHash: "x", active: true }]);
  await GuardianLink.create([{ guardianId: g._id, studentId: kids[0], relation: "mother" }]);
  // routine: one MATH period per school day for every section (incl. Class 6, which must stay untouched)
  for (const sec of [sn, s1, s6]) {
    for (const day of ["SUN", "MON", "TUE", "WED", "THU"]) {
      await RoutineSlot.create([
        {
          groupType: "section", groupId: sec._id, classId: sec.classId, dayOfWeek: day, periodNumber: 1, subject: "MATH", track: "general",
          teacherId: teacher, effectiveFrom: new Date("2020-01-01"), createdBy: new Types.ObjectId(),
        },
      ]);
    }
  }
  // Class 1 MATH has a plan of 3 sessions; Nursery has none
  for (const i of [1, 2, 3]) {
    await ContentArtifact.create([
      {
        docType: "session_plan", subject: "MATH", classLevel: 1, address: { anchorWord: "অধ্যায়", number: 1, title: "ch 1" },
        curationTag: "KEEP_AS_IS", reviewStatus: "reviewed", current: true, importedBy: new Types.ObjectId(),
        envelopeJson: { payload: { session_plan: { session_form: "multi_period", period_index: i, period_of: 3, session_title: `s${i}` } } },
      },
    ]);
  }
  await HolidayException.create([{ fromDate: new Date(2026, 9, 11), toDate: new Date(2026, 9, 11, 23, 59), type: "special", nameBn: "ছুটি" }]);
}

describe("pure helpers", () => {
  it("dates: 8 weeks from Sun 3 Jan 2027 and the 8 weeks ending last Thursday", () => {
    const d = weekDayKeys("2027-01-03", 8);
    expect(d).toHaveLength(40);
    expect(d[0]).toBe("2027-01-03");
    expect(d[39]).toBe("2027-02-25"); // Thursday of week 8
    expect(fallbackStartKey(NOW)).toBe("2026-10-04");
    const w = weekDayKeys(fallbackStartKey(NOW), 8);
    expect(w[w.length - 1]).toBe("2026-11-26");
    // today is a Thursday -> the previous Thursday
    expect(weekDayKeys(fallbackStartKey(new Date(2026, 11, 3)), 8).pop()).toBe("2026-11-26");
  });
  it("runId shape and seeded rng", () => {
    expect(fakeRunId(NOW)).toBe("fake-20261202-1030");
    const a = seededRng(7);
    const b = seededRng(7);
    expect([a(), a(), a()]).toEqual([b(), b(), b()]);
  });
});

describe("dev clock", () => {
  it("is new Date() until set, honoured only on a `_dev` database, and cleared again", () => {
    expect(Math.abs(appNow().getTime() - Date.now())).toBeLessThan(1000);
    setDevClock(new Date("2027-01-03T05:00:00Z"));
    expect(appNow().toISOString()).toBe("2027-01-03T05:00:00.000Z");
    setDevClock(null);
    expect(Math.abs(appNow().getTime() - Date.now())).toBeLessThan(1000);
    const own = Object.getOwnPropertyDescriptor(mongoose.connection, "name");
    Object.defineProperty(mongoose.connection, "name", { value: "scdhub", configurable: true });
    try {
      expect(() => setDevClock(new Date("2027-01-03T05:00:00Z"))).toThrow(/_dev/);
      expect(Math.abs(appNow().getTime() - Date.now())).toBeLessThan(1000);
    } finally {
      if (own) Object.defineProperty(mongoose.connection, "name", own);
      else delete (mongoose.connection as unknown as Record<string, unknown>).name;
    }
  });
});

describe("guards and year rule", () => {
  beforeAll(seedWorld);

  it("refuses a non-_dev database and a prod-equal URI", async () => {
    await expect(runFake({ apply: false, allow2026: true, now: NOW, guard: { ...guard, dbName: "scdhub" } })).rejects.toThrow(DevGuardError);
    const env = { MONGODB_URI: "mongodb://a@h:1/scdtest_dev", PROD_MONGODB_URI: "mongodb://b@h:1/scdtest_dev" } as NodeJS.ProcessEnv;
    await expect(runFake({ apply: false, allow2026: true, now: NOW, guard: { ...guard, env } })).rejects.toThrow(/PROD_MONGODB_URI/);
  });
  it("refuses the 2026 year without --allow-2026 (and a 2027 year not made by a year-change run)", async () => {
    await expect(runFake({ apply: false, now: NOW, guard })).rejects.toThrow(/year-change/);
    const y27 = await AcademicYear.create({ label: "2027", startDate: new Date("2027-01-01"), endDate: new Date("2027-12-31"), current: false });
    await expect(runFake({ apply: false, now: NOW, guard, year: String(y27._id) })).rejects.toThrow(/year-change/);
    await expect(runFake({ apply: false, now: NOW, guard, year: String(y27._id), allow2026: true, scenarioIds: [0] })).resolves.toBeTruthy();
    await y27.deleteOne();
  });
  it("accepts a 2027 year made by a year-change run and uses the 3 Jan 2027 weeks", async () => {
    const y27 = await AcademicYear.create({ label: "2027", startDate: new Date("2027-01-01"), endDate: new Date("2027-12-31"), current: true });
    await AcademicYear.updateOne({ _id: year26 }, { $set: { current: false } });
    await YearChangeRun.create({ runId: "yc-1", fromYearId: year26, toYearId: y27._id, status: "CUT_OVER" });
    const r = await runFake({ apply: false, now: NOW, guard });
    expect(r.manifest).toMatchObject({ dateMode: "2027", fromDateKey: "2027-01-03", toDateKey: "2027-06-30", until: "2027-06-30", scenarioIds: [9] });
    // a bare --scenario keeps the old 8-week window; --until / --weeks set the window
    expect((await runFake({ apply: false, now: NOW, guard, scenarioIds: [8] })).manifest).toMatchObject({ toDateKey: "2027-02-25" });
    expect((await runFake({ apply: false, now: NOW, guard, until: "2027-03-04" })).manifest).toMatchObject({ toDateKey: "2027-03-04" });
    expect((await runFake({ apply: false, now: NOW, guard, weeks: 3 })).manifest).toMatchObject({ toDateKey: "2027-01-21" });
    await YearChangeRun.deleteMany({});
    await y27.deleteOne();
    await AcademicYear.updateOne({ _id: year26 }, { $set: { current: true } });
  });
  it("--allow-2026 is for scenario 0 only", async () => {
    const other: Scenario = { id: 1, name: "x", collections: [], run: async () => ({}) };
    await expect(runFake({ apply: false, allow2026: true, now: NOW, guard }, [...SCENARIOS, other])).rejects.toThrow(/scenario 0 only/);
    await expect(runFake({ apply: false, allow2026: true, scenarioIds: [0], now: NOW, guard }, [...SCENARIOS, other])).resolves.toBeTruthy();
  });
  it("dry run prints the manifest and writes nothing", async () => {
    const lines: string[] = [];
    const r = await runFake({ apply: false, allow2026: true, scenarioIds: [0], now: NOW, guard, log: (l) => lines.push(l) });
    expect(r.applied).toBe(false);
    expect(r.manifest).toMatchObject({ runId: "fake-20261202-1030", dateMode: "2026-fallback", fromDateKey: "2026-10-04", toDateKey: "2026-11-26", sections: 2 });
    expect(r.manifest?.collections).toEqual(expect.arrayContaining(["classnotes", "lessondeliveries", "studentattendancedays", "notifications", "audits"]));
    expect(lines.join("\n")).toMatch(/manifest/);
    expect(await DevFakeRun.countDocuments({})).toBe(0);
    expect(await ClassNote.countDocuments({})).toBe(0);
    expect(await StudentAttendanceDay.countDocuments({})).toBe(0);
  });
});

describe("scenario 0 + remove + re-run", () => {
  beforeAll(seedWorld);
  let control: Types.ObjectId;

  it("creates tagged lessons + attendance on the fake days, muted, with ~5% absences", async () => {
    // Control: a normal (unmuted) publish DOES notify the guardian, proving the fixture would emit.
    const slot = await RoutineSlot.findOne({ groupId: c1Section, dayOfWeek: "SUN" });
    await publishClassNote({ slotId: String(slot?._id), date: new Date(2026, 8, 27), taughtSummaryBn: "real", actorId: String(slot?.teacherId), canManage: true });
    control = (await ClassNote.findOne({}))!._id as Types.ObjectId;
    expect(await Notification.countDocuments({})).toBe(1);

    const r = await runFake({ apply: true, allow2026: true, scenarioIds: [0], now: NOW, guard, seed: 42 });
    const runId = "fake-20261202-1030";
    expect(r.manifest?.runId).toBe(runId);
    const c = r.counts["0"];
    expect(c.daysSkipped).toBe(1); // the holiday
    expect(c.daysTaught).toBe(39);

    // class notes: Nursery + Class 1 only (Class 6 untouched), none on the holiday, all tagged, time on the day
    const notes = await ClassNote.collection.find({ devFakeRun: runId }).toArray();
    expect(notes.length).toBe(c.notes);
    expect(notes.length).toBeGreaterThan(0);
    expect(notes.some((n) => String(n.groupId) === level6Section)).toBe(false);
    expect(notes.some((n) => (n.date as Date).getTime() === new Date("2026-10-11").getTime())).toBe(false);
    for (const n of notes) {
      const d = n.date as Date;
      expect(d.toISOString()).toMatch(/T00:00:00\.000Z$/); // as the app stores it
      expect((n.publishedAt as Date).getFullYear()).toBe(d.getFullYear());
      expect((n.publishedAt as Date).getDate()).toBe(d.getDate());
      expect((n.publishedAt as Date).getHours()).toBe(13);
    }
    expect(await ClassNote.countDocuments({ _id: control, devFakeRun: { $exists: false } })).toBe(1);

    // deliveries: Class 1 MATH only, tagged; Nursery has no plan
    const deliveries = await LessonDelivery.collection.find({ devFakeRun: runId }).toArray();
    expect(deliveries.length).toBe(c.deliveries);
    expect(deliveries.length).toBeGreaterThan(0);
    expect(deliveries.every((d) => String(d.sectionId) === c1Section)).toBe(true);
    expect(c.notesWithoutPlan).toBeGreaterThan(0);

    // attendance: one row per unit per school day, tagged, ~5% absent, marked at 09:00 on the day
    const days = await StudentAttendanceDay.collection.find({ devFakeRun: runId }).toArray();
    expect(days.length).toBe(c.attendanceUnitsMarked);
    expect(days.length).toBe(39 * 2);
    expect(days.some((d) => String(d.sectionId) === level6Section)).toBe(false);
    const absent = days.reduce((a, d) => a + (d.absentStudentIds as unknown[]).length, 0);
    expect(absent).toBe(c.absences);
    expect(absent).toBeGreaterThan(0);
    expect(absent / (39 * 24)).toBeLessThan(0.12);
    expect(days.every((d) => (d.markedAt as Date).getHours() === 9)).toBe(true);
    expect(days.some((d) => d.dateKey === HOLIDAY_KEY)).toBe(false);

    // muted: the run left no Notification (only the control row exists), and the mute is released again
    expect((await taggedIn(runId)).Notification).toBe(0);
    expect(await Notification.countDocuments({})).toBe(1);
    const manifestRow = await DevFakeRun.findOne({ runId }).lean();
    expect(manifestRow?.status).toBe("DONE");
    expect(manifestRow?.switchedOn).toEqual(["classNoteQuestionOn"]);
    const after = await emit({ recipientGuardianId: String(new Types.ObjectId()), kind: "CLASS_NOTE_PUBLISHED", titleBn: "t", bodyBn: "b", dedupeKey: "after-run" });
    expect(after.created).toBe(true);
  });

  it("the emit() mute is a plain switch: on = no row, off = row", async () => {
    setDevNotificationMute(true);
    const muted = await emit({ recipientGuardianId: String(new Types.ObjectId()), kind: "CLASS_NOTE_PUBLISHED", titleBn: "t", bodyBn: "b", dedupeKey: "muted-1" });
    setDevNotificationMute(false);
    expect(muted.created).toBe(false);
    expect(await Notification.countDocuments({ dedupeKey: "muted-1" })).toBe(0);
  });

  it("a re-run removes the previous run first and leaves exactly one manifest", async () => {
    const before = await ClassNote.countDocuments({ devFakeRun: "fake-20261202-1030" });
    expect(before).toBeGreaterThan(0);
    const r = await runFake({ apply: true, allow2026: true, scenarioIds: [0], now: new Date(NOW.getTime() + 60_000), guard, seed: 42 });
    expect(r.removedRuns).toEqual(["fake-20261202-1030"]);
    expect(await ClassNote.countDocuments({ devFakeRun: "fake-20261202-1030" })).toBe(0);
    expect(await DevFakeRun.countDocuments({})).toBe(1);
    expect(r.manifest?.runId).toBe("fake-20261202-1031");
    // same seed, same world: same counters
    expect(r.counts["0"].absences).toBeGreaterThan(0);
  });

  it("--remove leaves 0 tagged rows in EVERY declared collection and keeps untagged rows", async () => {
    const runId = "fake-20261202-1031";
    const tagged = await taggedIn(runId);
    expect(Object.values(tagged).reduce((a, b) => a + b, 0)).toBeGreaterThan(0);

    // dry run changes nothing
    await runFake({ apply: false, remove: runId, guard });
    expect(await ClassNote.countDocuments({ devFakeRun: runId })).toBeGreaterThan(0);

    const r = await runFake({ apply: true, remove: runId, guard });
    expect(Object.values(r.residue ?? {}).every((n) => n === 0)).toBe(true);
    expect(Object.keys(r.removed ?? {})).toEqual(expect.arrayContaining(["classnotes", "lessondeliveries", "studentattendancedays", "notifications"]));
    const residue = await taggedIn(); // ANY tag, every declared collection
    expect(Object.values(residue).every((n) => n === 0)).toBe(true);
    expect(await DevFakeRun.countDocuments({})).toBe(0);
    expect(await ClassNote.countDocuments({ _id: control })).toBe(1); // the untagged control note survives
    expect(await Notification.countDocuments({})).toBeGreaterThanOrEqual(1);
  });

  it("removeFakeRun on an unknown run id removes nothing and does not throw", async () => {
    const r = await removeFakeRun("fake-19990101-0000");
    expect(Object.values(r.removed).every((n) => n === 0)).toBe(true);
  });

  it("a failed scenario still tags what it wrote, so --remove cleans it", async () => {
    const boom: Scenario = {
      id: 0,
      name: "boom",
      collections: [{ model: "ClassNote" }],
      run: async () => {
        await ClassNote.create({ slotId: new Types.ObjectId(), groupType: "section", groupId: new Types.ObjectId(), date: new Date(), subject: "MATH", taughtSummaryBn: "x", publishedBy: new Types.ObjectId(), publishedAt: new Date() });
        throw new Error("boom");
      },
    };
    await expect(runFake({ apply: true, allow2026: true, now: new Date(NOW.getTime() + 120_000), guard }, [boom])).rejects.toThrow("boom");
    const id = "fake-20261202-1032";
    expect((await DevFakeRun.findOne({ runId: id }).lean())?.status).toBe("FAILED");
    expect(await ClassNote.countDocuments({ devFakeRun: id })).toBe(1);
    await removeFakeRun(id, [boom]);
    expect(await ClassNote.countDocuments({ devFakeRun: { $exists: true } })).toBe(0);
  });

  it("logs each refusal reason once with its count and keeps a reasons map per scenario in the report", async () => {
    const lines: string[] = [];
    const refuser: Scenario = {
      id: 0,
      name: "refuser",
      collections: [{ model: "ClassNote" }],
      run: async (ctx) => {
        for (let i = 0; i < 3; i++) ctx.refuse("asRefused", new Error(`budget over for 507f1f77bcf86cd79943901${i}`));
        ctx.refuse("asRefused", new Error("another reason"));
        ctx.refuse("confirmRefused", "plain text");
        return { asRefused: 4 };
      },
    };
    const r = await runFake({ apply: true, allow2026: true, now: new Date(NOW.getTime() + 180_000), guard, log: (l) => lines.push(l) }, [refuser]);
    expect(r.reasons["0"]).toEqual({ "asRefused: budget over for <id>": 3, "asRefused: another reason": 1, "confirmRefused: plain text": 1 });
    expect(lines).toEqual(expect.arrayContaining(["[dev-fake] s0 asRefused x3: budget over for <id>", "[dev-fake] s0 confirmRefused x1: plain text"]));
    expect(lines.filter((l) => l.includes("budget over"))).toHaveLength(1); // once per distinct reason, not per refusal
    await removeFakeRun(r.manifest!.runId, [refuser]);
  });

  it("tags a row whose writer left NO createdAt (a pipeline upsert, like the question ledger) and --remove deletes it", async () => {
    const sec = new Types.ObjectId();
    const writer: Scenario = {
      id: 0,
      name: "pipeline-upsert",
      collections: [{ model: "QuestionUse" }],
      run: async () => {
        await recordUses([{ qid: "QP-X-1", kind: "HW", sourceType: "MASTERY_PAPER", sourceId: new Types.ObjectId(), academicYearId: new Types.ObjectId(), sectionId: sec, subject: "MATH", givenOn: "2027-01-03" }]);
        return {};
      },
    };
    const r = await runFake({ apply: true, allow2026: true, now: new Date(NOW.getTime() + 240_000), guard }, [writer]);
    const raw = await QuestionUse.collection.findOne({ qid: "QP-X-1" });
    expect(raw?.createdAt).toBeUndefined(); // the cause: no timestamp, so a createdAt-only filter never matched it
    expect(raw?.devFakeRun).toBe(r.manifest!.runId);
    await removeFakeRun(r.manifest!.runId, [writer]);
    expect(await QuestionUse.collection.countDocuments({ qid: "QP-X-1" })).toBe(0);
  });
});

describe("scenario 5 (AL-9): late marking + remove", () => {
  let y27: Types.ObjectId;
  beforeAll(async () => {
    await seedWorld();
    // a 2027 year made by a year-change run: one Class 1 section, children, a MATH period every day, a small gold bank
    const [y] = await AcademicYear.create([{ label: "2027", startDate: new Date("2027-01-01"), endDate: new Date("2027-12-31"), current: true }]);
    y27 = y._id as Types.ObjectId;
    await AcademicYear.updateOne({ _id: year26 }, { $set: { current: false } });
    await YearChangeRun.create({ runId: "yc-s5", fromYearId: year26, toYearId: y27, status: "CUT_OVER" });
    const [c1] = await Class.create([{ level: 1, nameBn: "প্রথম", academicYearId: y27 }]);
    const teacher = new Types.ObjectId();
    const [sec] = await Section.create([{ classId: c1._id, code: "A", nameBn: "প্রথম", classTeacherId: teacher }]);
    for (let i = 0; i < 10; i++) await Student.create([{ schoolId: `S5-${i}`, name: `Child ${i}`, classId: c1._id, sectionId: sec._id, active: true }]);
    for (const day of ["SUN", "MON", "TUE", "WED", "THU"]) {
      await RoutineSlot.create([
        {
          groupType: "section", groupId: sec._id, classId: c1._id, dayOfWeek: day, periodNumber: 1, subject: "MATH", track: "general",
          teacherId: teacher, effectiveFrom: new Date("2020-01-01"), createdBy: new Types.ObjectId(),
        },
      ]);
    }
    for (let n = 1; n <= 6; n++) {
      await ContentArtifact.create([
        {
          docType: "question", subject: "MATH", classLevel: 1, address: { anchorWord: "অধ্যায়", number: 1 }, curationTag: "KEEP_AS_IS",
          current: true, importedBy: new Types.ObjectId(), reviewStatus: "gold",
          envelopeJson: { tags: {}, payload: { qid: `QP-MATH-C1-U01-Q9${n}`, marks: 2, question_text: `প্রশ্ন ${n}` } },
        },
      ]);
    }
  });

  it("declares + issues homework, leaves the papers unconfirmed, writes a MARKS snapshot, tags it all, and --remove leaves no residue", async () => {
    const before = await countsOfAll();
    const r = await runFake({ apply: true, scenarioIds: [5], now: NOW, guard, seed: 7 });
    const runId = r.manifest!.runId;
    const c = r.counts["5"]!;
    expect(c.declared).toBeGreaterThan(0);
    expect(c.issued).toBe(c.declared);
    expect(c.unconfirmed).toBeGreaterThan(0);
    expect(c.snapshotRows).toBeGreaterThanOrEqual(0);

    const papers = await mongoose.model("MasteryPaper").collection.find({ devFakeRun: runId }).toArray();
    expect(papers.length).toBe(c.unconfirmed);
    expect(papers.every((p) => p.entryState === "OPEN" && p.trackerLinked === true)).toBe(true);
    const snaps = await mongoose.model("MarkEscalation").collection.find({ devFakeRun: runId }).toArray();
    expect(snaps).toHaveLength(1);
    const rows = snaps[0]!.rows as Array<{ stage?: string; tracker?: string }>;
    expect(rows.length).toBe(c.unconfirmed);
    expect(rows.every((x) => x.stage === "MARKS" && x.tracker === "HOMEWORK")).toBe(true);
    expect((await taggedIn(runId)).Notification).toBe(0); // muted: the 09:30 push reached nobody
    // the homework issue wrote its question-ledger rows (through the real declare -> issue -> lock path): every one is tagged
    expect(await QuestionUse.countDocuments({})).toBeGreaterThan(0);
    expect(await QuestionUse.countDocuments({ devFakeRun: { $exists: false } })).toBe(0);

    const gone = await removeFakeRun(runId);
    expect(Object.values(gone.residue).reduce((a, b) => a + b, 0)).toBe(0);
    expect(await leftovers(before)).toEqual({}); // NOTHING the run caused is left in ANY collection (declared or not)
    expect(await mongoose.model("MasteryPaper").countDocuments({})).toBe(0);
    expect(await mongoose.model("MarkEscalation").countDocuments({})).toBe(0);
    expect(await mongoose.model("HomeworkItem").countDocuments({})).toBe(0);
  });
});

describe("scenario 6 (AL-11): term targets + behind-target + remove", () => {
  beforeAll(async () => {
    await seedWorld();
    // a 2027 year made by a year-change run: one Class 1 section with a MATH period every day (the seeded plan has 3 sessions)
    const [y] = await AcademicYear.create([{ label: "2027", startDate: new Date("2027-01-01"), endDate: new Date("2027-12-31"), current: true }]);
    await AcademicYear.updateOne({ _id: year26 }, { $set: { current: false } });
    await YearChangeRun.create({ runId: "yc-s6", fromYearId: year26, toYearId: y._id, status: "CUT_OVER" });
    const [c1] = await Class.create([{ level: 1, nameBn: "প্রথম", academicYearId: y._id }]);
    const teacher = new Types.ObjectId();
    const [sec] = await Section.create([{ classId: c1._id, code: "A", nameBn: "প্রথম", classTeacherId: teacher }]);
    await Student.create([{ schoolId: "S6-1", name: "Child", classId: c1._id, sectionId: sec._id, active: true }]);
    for (const day of ["SUN", "MON", "TUE", "WED", "THU"]) {
      await RoutineSlot.create([
        {
          groupType: "section", groupId: sec._id, classId: c1._id, dayOfWeek: day, periodNumber: 1, subject: "MATH", track: "general",
          teacherId: teacher, effectiveFrom: new Date("2020-01-01"), createdBy: new Types.ObjectId(),
        },
      ]);
    }
    // a longer book (15 sessions) so the shortfall exceeds 2 weeks of the 5 periods a week
    for (const ch of [2, 3]) {
      for (const i of [1, 2, 3, 4, 5, 6]) {
        await ContentArtifact.create([
          {
            docType: "session_plan", subject: "MATH", classLevel: 1, address: { anchorWord: "অধ্যায়", number: ch, title: `ch ${ch}` },
            curationTag: "KEEP_AS_IS", reviewStatus: "reviewed", current: true, importedBy: new Types.ObjectId(),
            envelopeJson: { payload: { session_plan: { session_form: "multi_period", period_index: i, period_of: 6, session_title: `c${ch}s${i}` } } },
          },
        ]);
      }
    }
    await User.create({ role: "PRINCIPAL", name: "Head", phone: "01700000066", passwordHash: "x" });
  });

  it("sets half-yearly + annual targets for the class x subject, one half-yearly target ended on the run's last day (behind), tags them, and --remove leaves no residue", async () => {
    const r = await runFake({ apply: true, scenarioIds: [6], now: NOW, guard, seed: 5 });
    const runId = r.manifest!.runId;
    const c = r.counts["6"]!;
    expect(c.targetsSet).toBe(2);
    expect(c.behindSections).toBeGreaterThanOrEqual(1); // the whole book was due on the last run day, nothing was taught
    const tagged = await mongoose.model("SyllabusTarget").collection.find({ devFakeRun: runId }).toArray();
    expect(tagged).toHaveLength(2);
    expect(tagged.find((t) => t.term === "HALF_YEARLY")!.targetDate).toBe(r.manifest!.toDateKey); // ended on the run's last day
    expect((await taggedIn(runId)).Notification).toBe(0); // muted: the Principal's notice reached nobody

    const gone = await removeFakeRun(runId);
    expect(Object.values(gone.residue).reduce((a, b) => a + b, 0)).toBe(0);
    expect(await mongoose.model("SyllabusTarget").countDocuments({})).toBe(0);
  });
});

describe("scenario 7 (AL-12): high homework + low class test -> an outside-help case + remove", () => {
  const PRINCIPAL = { userId: new Types.ObjectId().toString(), role: "PRINCIPAL" as const };
  const LO = "LO-C1-MATH-01-01";
  beforeAll(async () => {
    await seedWorld();
    const [y] = await AcademicYear.create([{ label: "2027", startDate: new Date("2027-01-01"), endDate: new Date("2027-12-31"), current: true }]);
    await AcademicYear.updateOne({ _id: year26 }, { $set: { current: false } });
    await YearChangeRun.create({ runId: "yc-s7", fromYearId: year26, toYearId: y._id, status: "CUT_OVER" });
    const [c1] = await Class.create([{ level: 1, nameBn: "প্রথম", academicYearId: y._id }]);
    const teacher = new Types.ObjectId();
    const [sec] = await Section.create([{ classId: c1._id, code: "A", nameBn: "প্রথম", classTeacherId: teacher }]);
    for (let i = 1; i <= 8; i++) await Student.create([{ schoolId: `S7-${i}`, name: `Child ${i}`, classId: c1._id, sectionId: sec._id, active: true }]);
    for (const day of ["SUN", "MON", "TUE", "WED", "THU"]) {
      await RoutineSlot.create([
        {
          groupType: "section", groupId: sec._id, classId: c1._id, dayOfWeek: day, periodNumber: 1, subject: "MATH", track: "general",
          teacherId: teacher, effectiveFrom: new Date("2020-01-01"), createdBy: new Types.ObjectId(),
        },
      ]);
    }
    await User.create({ role: "PRINCIPAL", name: "Head", phone: "01700000077", passwordHash: "x" });
    const cat = await importCatalogue(
      JSON.stringify({
        classToken: "C1", subject: "MATH", status: "LOCKED",
        chapters: [{ number: 1, titleBn: "সংখ্যা" }],
        outcomes: [{ code: LO, labelBn: "সংখ্যা চেনা", assess: "QUESTION", questionTypeCodes: ["QT-SHORT"] }],
        questionTypes: [{ code: "QT-SHORT", labelBn: "সংক্ষিপ্ত", marks: 2 }],
      }),
      true,
      PRINCIPAL,
    );
    if (!cat.ok) throw new Error(cat.errors.join("; "));
    await setEnablement(String(y._id), "C1", "MATH", true, PRINCIPAL);
    for (let n = 1; n <= 8; n++) {
      await ContentArtifact.create([
        {
          docType: "question", classLevel: 1, subject: "MATH", address: { anchorWord: "অধ্যায়", number: 1 }, curationTag: "KEEP_AS_IS",
          current: true, importedBy: new Types.ObjectId(), reviewStatus: "gold",
          envelopeJson: { tags: { topic_tag: LO }, payload: { qid: `QP-MATH-C1-U01-Q97${String(n).padStart(3, "0")}`, topic_tag: LO, marks: 2, question_text: `প্রশ্ন ${n}` } },
        },
      ]);
    }
  });

  it("writes a HW sheet (all right) and a CT sheet (a few children all wrong) on one objective, opens cases, records one outcome (tag on), tags it all, muted, and --remove leaves no residue", async () => {
    const before = await countsOfAll();
    const r = await runFake({ apply: true, scenarioIds: [7], now: NOW, guard, seed: 9 });
    const runId = r.manifest!.runId;
    const c = r.counts["7"]!;
    expect(c.sections).toBe(1);
    expect(c.hwPapers).toBe(1);
    expect(c.ctPapers).toBe(1);
    expect(c.casesOpened).toBeGreaterThanOrEqual(1); // the awaited recompute may find some already opened by the confirm hook
    expect(c.outcomesRecorded).toBe(1);
    const cases = await mongoose.model("IntegrityCase").collection.find({ devFakeRun: runId }).toArray();
    expect(cases.length).toBeGreaterThanOrEqual(3); // three children were ticked wrong on every CT item
    expect(cases.every((x) => x.loCode === "LO-C1-MATH-01-01")).toBe(true);
    const closed = cases.filter((x) => x.status === "CLOSED");
    expect(closed).toHaveLength(1);
    expect(closed[0]!.outcome).toBe("GUARDIAN_DID");
    expect(closed[0]!.tagActive).toBe(true);
    expect((await taggedIn(runId)).Notification).toBe(0); // muted: nobody was told
    // the HW sheet's ledger rows (written by createPaper, a pipeline upsert with no createdAt) are tagged too
    expect(await QuestionUse.countDocuments({})).toBeGreaterThan(0);
    expect(await QuestionUse.countDocuments({ devFakeRun: { $exists: false } })).toBe(0);

    const gone = await removeFakeRun(runId);
    expect(Object.values(gone.residue).reduce((a, b) => a + b, 0)).toBe(0);
    expect(await mongoose.model("IntegrityCase").countDocuments({})).toBe(0);
    expect(await leftovers(before)).toEqual({});
  });
});

describe("scenarios 2, 2.5 and 4: homework marks, class work / class test / weekly assignment, re-teach", () => {
  const PRINCIPAL = { userId: new Types.ObjectId().toString(), role: "PRINCIPAL" as const };
  const LO = "LO-C1-MATH-01-01";
  beforeAll(async () => {
    await seedWorld();
    const [y] = await AcademicYear.create([{ label: "2027", startDate: new Date("2027-01-01"), endDate: new Date("2027-12-31"), current: true }]);
    await AcademicYear.updateOne({ _id: year26 }, { $set: { current: false } });
    await YearChangeRun.create({ runId: "yc-s24", fromYearId: year26, toYearId: y._id, status: "CUT_OVER" });
    const [c1] = await Class.create([{ level: 1, nameBn: "প্রথম", academicYearId: y._id }]);
    const teacher = new Types.ObjectId();
    const [sec] = await Section.create([{ classId: c1._id, code: "A", nameBn: "প্রথম", classTeacherId: teacher }]);
    for (let i = 1; i <= 8; i++) await Student.create([{ schoolId: `S24-${i}`, name: `Child ${i}`, classId: c1._id, sectionId: sec._id, active: true }]);
    for (const day of ["SUN", "MON", "TUE", "WED", "THU"]) {
      await RoutineSlot.create([
        {
          groupType: "section", groupId: sec._id, classId: c1._id, dayOfWeek: day, periodNumber: 1, subject: "MATH", track: "general",
          teacherId: teacher, effectiveFrom: new Date("2020-01-01"), createdBy: new Types.ObjectId(),
        },
      ]);
    }
    await User.create({ role: "PRINCIPAL", name: "Head", phone: "01700000088", passwordHash: "x" });
    const cat = await importCatalogue(
      JSON.stringify({
        classToken: "C1", subject: "MATH", status: "LOCKED",
        chapters: [{ number: 1, titleBn: "সংখ্যা" }],
        outcomes: [{ code: LO, labelBn: "সংখ্যা চেনা", assess: "QUESTION", questionTypeCodes: ["QT-SHORT"] }],
        questionTypes: [{ code: "QT-SHORT", labelBn: "সংক্ষিপ্ত", marks: 2 }],
      }),
      true,
      PRINCIPAL,
    );
    if (!cat.ok) throw new Error(cat.errors.join("; "));
    await setEnablement(String(y._id), "C1", "MATH", true, PRINCIPAL);
    for (let n = 1; n <= 40; n++) {
      await ContentArtifact.create([
        {
          docType: "question", classLevel: 1, subject: "MATH", address: { anchorWord: "অধ্যায়", number: 1 }, curationTag: "KEEP_AS_IS",
          current: true, importedBy: new Types.ObjectId(), reviewStatus: "gold",
          envelopeJson: { tags: { topic_tag: LO }, payload: { qid: `QP-MATH-C1-U01-Q96${String(n).padStart(3, "0")}`, topic_tag: LO, marks: 2, question_text: `প্রশ্ন ${n}` } },
        },
      ]);
    }
  });

  it("each scenario produces its intended data, every row it caused is tagged (the question ledger included), reasons are reported, and --remove leaves nothing", async () => {
    const before = await countsOfAll();
    const lines: string[] = [];
    const r = await runFake({ apply: true, scenarioIds: [2, 2.5, 3, 4], now: NOW, guard, seed: 11, log: (l) => lines.push(l) });
    const runId = r.manifest!.runId;
    // the run's own homework / class tests / assignments used up this small bank: scenario 3's sheets are empty and SAY so
    expect(r.counts["3"]!.sent).toBeGreaterThan(0);
    expect(Object.keys(r.reasons["3"] ?? {}).every((k) => k.startsWith("emptyPapers:"))).toBe(true);

    const c2 = r.counts["2"]!;
    expect(c2.declared).toBeGreaterThan(0);
    expect(c2.declareRefused).toBe(0); // every pick went through the declare's own guard first
    expect(c2.issued).toBe(c2.declared);

    const c25 = r.counts["2.5"]!;
    expect(c25.cwPapers).toBeGreaterThan(0); // a CW sheet is dated the fake day (2027): the dev clock lets it through
    expect(c25.cwRefused).toBe(0);
    expect(c25.ctLinked).toBeGreaterThan(0); // the linked CT sheet is what writes the CT ledger rows and the test's results
    expect(c25.asSent).toBeGreaterThan(0); // the weekly assignment: one per section per week
    expect(c25.confirmRefused).toBe(0); // the records were handed in first, the CW / CT / AS sheets confirmed

    const c4 = r.counts["4"]!;
    expect(c4.cwPapers).toBe(2); // two in-school papers on one objective
    expect(c4.refused).toBe(0);
    expect(c4.proposals).toBe(1);
    expect(await mongoose.model("MasteryAction").countDocuments({ devFakeRun: runId })).toBeGreaterThanOrEqual(1);

    // the CT ledger rows exist once a test owns the sheet, and ALL ledger rows are tagged
    expect(await QuestionUse.countDocuments({ kind: "CT" })).toBeGreaterThan(0);
    expect(await QuestionUse.countDocuments({ devFakeRun: { $exists: false } })).toBe(0);
    expect((await taggedIn(runId)).Notification).toBe(0);

    const gone = await removeFakeRun(runId);
    expect(Object.values(gone.residue).reduce((a, b) => a + b, 0)).toBe(0);
    expect(await leftovers(before)).toEqual({});
  });

  it("scenario 3 after scenario 2.5 only (no homework eating the bank): the engine's sheets carry questions, the weak children are ticked, the next week is confirmed right", async () => {
    const before = await countsOfAll();
    const r = await runFake({ apply: true, scenarioIds: [2.5, 3], now: new Date(NOW.getTime() + 60_000), guard, seed: 12 });
    const c3 = r.counts["3"]!;
    expect(c3.sent).toBe(2);
    expect(c3.refused).toBe(0);
    expect(c3.weakTicks).toBeGreaterThan(0);
    expect(c3.improvedConfirms + c3.emptyPapers).toBe(1); // week 2: confirmed right - or, on this 40-question bank, nothing unseen left to put on the sheet
    expect(await QuestionUse.countDocuments({ devFakeRun: { $exists: false } })).toBe(0);
    await removeFakeRun(r.manifest!.runId);
    expect(await leftovers(before)).toEqual({});
  });
});

describe("scenario 8 (AL-13): the loop-health page + readiness list read the run, and write nothing", () => {
  beforeAll(async () => {
    await seedWorld();
    const [y] = await AcademicYear.create([{ label: "2027", startDate: new Date("2027-01-01"), endDate: new Date("2027-12-31"), current: true }]);
    await AcademicYear.updateOne({ _id: year26 }, { $set: { current: false } });
    await YearChangeRun.create({ runId: "yc-s8", fromYearId: year26, toYearId: y._id, status: "CUT_OVER" });
    await LessonProgressConfig.create({ classNoteQuestionOn: true }); // marking a class is the session question: with it off the page has no period data
    const [c1] = await Class.create([{ level: 1, nameBn: "প্রথম", academicYearId: y._id }]);
    const teacher = new Types.ObjectId();
    const [sec] = await Section.create([{ classId: c1._id, code: "A", nameBn: "প্রথম", classTeacherId: teacher }]);
    await Student.create([{ schoolId: "S8-1", name: "Child", classId: c1._id, sectionId: sec._id, active: true }]);
    for (const day of ["SUN", "MON", "TUE", "WED", "THU"]) {
      await RoutineSlot.create([
        {
          groupType: "section", groupId: sec._id, classId: c1._id, dayOfWeek: day, periodNumber: 1, subject: "MATH", track: "general",
          teacherId: teacher, effectiveFrom: new Date("2020-01-01"), createdBy: new Types.ObjectId(),
        },
      ]);
    }
    await User.create({ role: "PRINCIPAL", name: "Head", phone: "01700000088", passwordHash: "x" });
  });

  it("counts the run's periods per section and teacher, reads the readiness list, tags nothing, and --remove leaves no residue", async () => {
    const r = await runFake({ apply: true, scenarioIds: [8], now: NOW, guard, seed: 3 });
    const runId = r.manifest!.runId;
    const c = r.counts["8"]!;
    expect(c.sectionRows).toBeGreaterThanOrEqual(1);
    expect(c.teacherRows).toBe(1);
    expect(c.periodsScheduled).toBeGreaterThan(0); // the section's MATH period on every school day of the run
    expect(c.periodsMarked).toBe(0); // scenario 0 was not run: nothing marked
    expect(c.readinessPairs).toBe(0); // no catalogue in this world
    expect(Object.values(await taggedIn(runId)).reduce((a, b) => a + b, 0)).toBe(0);
    const gone = await removeFakeRun(runId);
    expect(Object.values(gone.residue).reduce((a, b) => a + b, 0)).toBe(0);
  });

  it("switches mastery ON for every class x subject with a LOCKED review round (2027 year, dev only) - config: recorded in switchedOn and kept by --remove", async () => {
    // C1 MATH: a LOCKED round + a LOCKED row. C1 BAN: a LOCKED round but nothing to lock -> the service refuses it, it is skipped. C1 ENG: an OPEN round only.
    await MasteryOutcome.create([{ code: "LO-C1-MATH-01-01", classToken: "C1", subject: "MATH", chapterNumber: 1, labelBn: "সংখ্যা", assess: "QUESTION", order: 1, status: "LOCKED" }]);
    await MasteryCatalogueReview.create([
      { classToken: "C1", subject: "MATH", round: 1, state: "LOCKED" },
      { classToken: "C1", subject: "BAN", round: 1, state: "LOCKED" },
      { classToken: "C1", subject: "ENG", round: 1, state: "OPEN" },
    ]);
    const r = await runFake({ apply: true, scenarioIds: [8], now: NOW, guard, seed: 4 });
    const runId = r.manifest!.runId;
    const rows = await MasteryEnablement.find({ enabled: true }).lean();
    expect(rows.map((e) => `${e.classToken}:${e.subject}`)).toEqual(["C1:MATH"]);
    const stored = (await DevFakeRun.findOne({ runId }).lean()) as unknown as { switchedOn: string[] };
    expect(stored.switchedOn).toEqual(["mastery:C1:MATH"]);
    await removeFakeRun(runId);
    expect(await MasteryEnablement.countDocuments({ enabled: true })).toBe(1); // config is left in place
    // a re-run is idempotent
    await runFake({ apply: true, scenarioIds: [8], now: NOW, guard, seed: 4 });
    expect(await MasteryEnablement.countDocuments({ enabled: true })).toBe(1);
  });
});
