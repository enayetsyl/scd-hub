/**
 * Lesson-plan progress LP-1 — marking the session plan on the class note
 * (docs/prd-lesson-progress.md §2 + §6, D-#820–#822).
 *
 *  - the plan: current session plans in book order, standalone = 1 of 1, newest import wins
 *  - no plan for the class × subject → applies: false and the input is ignored
 *  - the suggestion: a started session first, else the first unfinished one; the note's own
 *    marks are left out so re-opening a card suggests the same session
 *  - validation: unknown / duplicate session, neither sessions nor reason
 *  - the roster snapshot, the flip sessions ⇄ reason clears the other side, delete
 *  - updateClassNote with only lesson marks is allowed (author) and changes nothing else
 */
import mongoose, { Types } from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";
import { LessonProgressConfig } from "../modules/lesson-progress/models/LessonProgressConfig";
import { bankLineHash } from "../modules/lesson-progress/planBankHomework";

jest.mock("../modules/notifications/services/emitters", () => ({
  emitClassNotePublished: jest.fn(async () => undefined),
}));

import { AcademicYear } from "../modules/foundation/models/AcademicYear";
import { Class } from "../modules/foundation/models/Class";
import { Section } from "../modules/foundation/models/Section";
import { Student } from "../modules/foundation/models/Student";
import { ContentArtifact } from "../modules/content/models/ContentArtifact";
import { RoutineSlot } from "../modules/routine/models/RoutineSlot";
import { LessonDelivery } from "../modules/lesson-progress/models/LessonDelivery";
import { publishClassNote, updateClassNote } from "../modules/routine/services/RoutineTriggerService";
import {
  deleteDeliveryForNote,
  lessonPlanForSlot,
  nextSessionKey,
  prepareDelivery,
  recordDelivery,
  sessionPlansFor,
} from "../modules/lesson-progress/services/LessonDeliveryService";
import { HomeworkTopic } from "../modules/trackers/models/HomeworkTopic";
import { HomeworkItem } from "../modules/trackers/models/HomeworkItem";
import { resolveClassNoteHomework } from "../modules/routine/services/ClassNoteHomeworkService";
import { confirmHomeworkDay, tallyDay } from "../modules/trackers/services/HomeworkReconciliationService";
import { listUnissuedHomework } from "../modules/trackers/services/HomeworkVoidService";

jest.setTimeout(180_000);

let mongo: MongoMemoryServer;
const TEACHER = new Types.ObjectId().toString();
const OTHER = new Types.ObjectId().toString();
let classId: Types.ObjectId;
let sectionId: Types.ObjectId;
const sids: string[] = [];

async function plan(chapter: number, period: number | null, of: number | null, title: string, over: Record<string, unknown> = {}) {
  const session_plan: Record<string, unknown> = period
    ? { session_form: "multi_period", period_index: period, period_of: of, session_title: title }
    : { session_form: "single_period_standalone" };
  await ContentArtifact.create([
    {
      docType: "session_plan",
      subject: "MATH",
      classLevel: 3,
      address: { anchorWord: "অধ্যায়", number: chapter, title: `অধ্যায়-শিরোনাম ${chapter}` },
      curationTag: "KEEP_AS_IS",
      reviewStatus: "reviewed",
      current: true,
      importedBy: new Types.ObjectId(),
      envelopeJson: { payload: { session_plan } },
      ...over,
    },
  ]);
}

async function slot(subject: string, period: number) {
  const [s] = await RoutineSlot.create([
    {
      groupType: "section", groupId: sectionId, classId, dayOfWeek: "SUN", periodNumber: period, subject, track: "general",
      teacherId: new Types.ObjectId(TEACHER), effectiveFrom: new Date("2027-01-01"), createdBy: new Types.ObjectId(),
    },
  ]);
  return s;
}

const publish = (slotId: Types.ObjectId, date: string) =>
  publishClassNote({ slotId: String(slotId), date: new Date(date), taughtSummaryBn: "পড়ানো হলো", actorId: TEACHER, canManage: false });

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
  await Promise.all(Object.values(mongoose.models).map((m) => m.init()));
  // D-#952: the class note's lesson-plan question is OFF by default — these suites test it ON.
  await LessonProgressConfig.create({ classNoteQuestionOn: true });
  const [year] = await AcademicYear.create([{ label: "2027", startDate: new Date("2027-01-01"), endDate: new Date("2027-12-31") }]);
  const [cls] = await Class.create([{ level: 3, nameBn: "তৃতীয়", academicYearId: year._id }]);
  classId = cls._id as Types.ObjectId;
  const [sec] = await Section.create([{ classId: cls._id, code: "B", nameBn: "বালক" }]);
  sectionId = sec._id as Types.ObjectId;
  for (let i = 1; i <= 3; i++) {
    const [s] = await Student.create([{ schoolId: `LP-${i}`, name: `Student ${i}`, rollNumber: String(i), classId: cls._id, sectionId: sec._id, active: true }]);
    sids.push(String(s._id));
  }
  // Out of order on purpose: chapter 10 must sort after chapter 2.
  await plan(10, null, null, "");
  await plan(2, 2, 2, "ভাগ — অনুশীলন");
  await plan(2, 1, 2, "ভাগ — ধারণা");
  await plan(1, 1, 1, "পুরনো সংস্করণ", { current: false });
  await plan(1, 1, 1, "স্থানীয় মান");
  // Another class level and subject must not leak in.
  await plan(4, 1, 1, "অন্য শ্রেণি", { classLevel: 4 });
});

afterAll(async () => {
  await mongoose.disconnect();
  await mongo.stop();
});

describe("the plan", () => {
  it("is the current session plans of the class × subject in book order", async () => {
    const p = await sessionPlansFor(3, "MATH");
    expect(p.map((s) => `${s.key}/${s.sessionOf}`)).toEqual(["1:1/1", "2:1/2", "2:2/2", "10:1/1"]);
    expect(p[0].titleBn).toBe("স্থানীয় মান");
    // A standalone plan without a session title falls back to the chapter title.
    expect(p[3].titleBn).toBe("অধ্যায়-শিরোনাম 10");
  });

  it("the suggestion prefers a started session, else the first unfinished", () => {
    const p = [{ key: "1:1" }, { key: "2:1" }, { key: "2:2" }] as never;
    const st = (m: Record<string, [string[], string[]]>) =>
      new Map(Object.entries(m).map(([k, [f, s]]) => [k, { finishedOn: f, startedOn: s }]));
    expect(nextSessionKey(p, st({}))).toBe("1:1");
    expect(nextSessionKey(p, st({ "1:1": [["2027-03-01"], []] }))).toBe("2:1");
    expect(nextSessionKey(p, st({ "1:1": [["2027-03-01"], []], "2:2": [[], ["2027-03-02"]] }))).toBe("2:2");
  });
});

describe("marking on the class note (DB)", () => {
  it("a class × subject with no plan: applies false, the answer is ignored", async () => {
    const s = await slot("BAN", 1);
    const view = await lessonPlanForSlot(s, new Date("2027-03-07"));
    expect(view.applies).toBe(false);
    expect(await prepareDelivery(s._id, { noneReason: "nonsense" })).toBeNull();
  });

  it("validates: unknown session, duplicate, neither sessions nor a reason", async () => {
    const s = await slot("MATH", 2);
    await expect(prepareDelivery(s._id, { sessions: [{ key: "9:1", finished: true }] })).rejects.toThrow(/পাঠ পরিকল্পনায় নেই/);
    await expect(prepareDelivery(s._id, { sessions: [{ key: "1:1", finished: true }, { key: "1:1", finished: false }] })).rejects.toThrow(/দুবার/);
    await expect(prepareDelivery(s._id, {})).rejects.toThrow(/বাছাই করুন/);
    await expect(prepareDelivery(s._id, { noneReason: "HOLIDAY" })).rejects.toThrow(/বাছাই করুন/);
  });

  it("records sessions with the roster; the next card suggests the following session; re-open keeps its own suggestion", async () => {
    const s = await slot("MATH", 3);
    const day1 = await publish(s._id, "2027-03-07");
    let view = await lessonPlanForSlot(s, new Date("2027-03-07"));
    expect(view).toMatchObject({ applies: true, suggestedKey: "1:1", delivery: null });

    await recordDelivery(day1, { sessions: [{ key: "1:1", finished: true }, { key: "2:1", finished: false }] }, TEACHER);
    const row = await LessonDelivery.findOne({ noteId: day1._id }).lean();
    expect(row).toMatchObject({ classLevel: 3, subject: "MATH", dateKey: "2027-03-07" });
    expect(row!.rosterStudentIds.map(String).sort()).toEqual([...sids].sort());
    expect(row!.sessions.map((x) => `${x.chapter}:${x.sessionIndex}:${x.finished}`)).toEqual(["1:1:true", "2:1:false"]);

    // Re-opening day 1 still suggests 1:1 (its own marks are left out) and shows them.
    view = await lessonPlanForSlot(s, new Date("2027-03-07"));
    expect(view.suggestedKey).toBe("1:1");
    expect(view.delivery?.sessions.map((x) => x.key)).toEqual(["1:1", "2:1"]);

    // Day 2: the started 2:1 is suggested; progress shows on the plan rows.
    view = await lessonPlanForSlot(s, new Date("2027-03-14"));
    expect(view.suggestedKey).toBe("2:1");
    expect(view.sessions.find((x) => x.key === "1:1")).toMatchObject({ finishedOn: ["2027-03-07"], startedOn: [] });
    expect(view.sessions.find((x) => x.key === "2:1")).toMatchObject({ finishedOn: [], startedOn: ["2027-03-07"] });
  });

  it("a correction flips sessions ⇄ reason and clears the other side; lesson-only update leaves the note alone", async () => {
    const s = await slot("MATH", 4);
    const note = await publish(s._id, "2027-03-21");
    await recordDelivery(note, { noneReason: "TEST", noneNote: "ক্লাস টেস্ট ২" }, TEACHER);
    expect(await LessonDelivery.findOne({ noteId: note._id }).lean()).toMatchObject({ noneReason: "TEST", noneNote: "ক্লাস টেস্ট ২", sessions: [] });

    // Another teacher may not touch it; the author may, with marks only.
    await expect(updateClassNote({ id: String(note._id), actorId: OTHER, canManage: false, lessonOnly: true })).rejects.toThrow(/own class note/);
    await expect(updateClassNote({ id: String(note._id), actorId: TEACHER, canManage: false })).rejects.toThrow(/Nothing to update/);
    const same = await updateClassNote({ id: String(note._id), actorId: TEACHER, canManage: false, lessonOnly: true });
    expect(same.taughtSummaryBn).toBe("পড়ানো হলো");
    await recordDelivery(same, { sessions: [{ key: "10:1", finished: true }] }, TEACHER);
    const row = await LessonDelivery.findOne({ noteId: note._id }).lean();
    expect(row!.noneReason).toBeUndefined();
    expect(row!.noneNote).toBeUndefined();
    expect(row!.sessions).toHaveLength(1);

    await deleteDeliveryForNote(String(note._id));
    expect(await LessonDelivery.countDocuments({ noteId: note._id })).toBe(0);
  });
});

describe("class-note auto-fill: what the card gets from the plan (DB)", () => {
  it("objective, homework, stated minutes, draft mark and a topic from the active catalog", async () => {
    await plan(7, 1, 1, "অটো-ফিল", {
      subject: "BAN",
      reviewStatus: "draft",
      envelopeJson: {
        payload: {
          footer: { "Homework topic tag": "TOP-BAN-C3-U07" },
          session_plan: {
            period_index: 1,
            period_of: 1,
            session_title: "অটো-ফিল",
            session_header: { objective: "শিশুরা গল্পটি পড়বে।", homework: "প্রায় ১৫ মিনিটের কাজ: গল্পটি পড়বে।" },
          },
        },
      },
    });
    const s = await slot("BAN", 5);
    // The catalog is empty → the synthetic GEN is the only pickable code.
    const view = await lessonPlanForSlot(s, new Date("2027-03-07"));
    expect(view.sessions[0]).toMatchObject({
      objectiveBn: "শিশুরা গল্পটি পড়বে।",
      homeworkBn: "গল্পটি পড়বে।",
      homeworkMinutes: 15,
      isDraft: true,
      topicCode: "TOP-BAN-C3-GEN",
    });
    await HomeworkTopic.create([{ classLevel: 3, subject: "BAN", code: "TOP-BAN-C3-07", labelBn: "গল্প", order: 1 }]);
    expect((await lessonPlanForSlot(s, new Date("2027-03-07"))).sessions[0].topicCode).toBe("TOP-BAN-C3-07");
  });

  it("teacher notes and bank numbers are left out; the minutes are still read from the plan's own text", async () => {
    const withHomework = (homework: string) => ({
      envelopeJson: { payload: { session_plan: { period_index: 1, period_of: 1, session_header: { homework, objective: "গল্পটি পড়া। সময় ডিফল্ট।" } } } },
    });
    await plan(8, 1, 1, "নোট", { subject: "BAN", ...withHomework("গল্পটি পড়বে। প্রশ্নভান্ডারের 11–14 নম্বর। মোট প্রায় ২০ মিনিট; সময় ডিফল্ট।") });
    await plan(9, 1, 1, "শুধু নোট", { subject: "BAN", ...withHomework("প্রশ্নভান্ডারের 1–8 নম্বর; শিক্ষক প্রয়োজনে সময় বাড়াতে পারেন।") });
    const view = await lessonPlanForSlot(await slot("BAN", 2), new Date("2027-03-07"));
    const at = (chapter: string) => view.sessions.find((x) => x.chapter === chapter);
    expect(at("8")).toMatchObject({ objectiveBn: "গল্পটি পড়া।", homeworkBn: "গল্পটি পড়বে।", homeworkMinutes: 20 });
    expect(at("9")).toMatchObject({ homeworkBn: null });
  });

  it("only the class-note card loads the question banks and writes the questions in", async () => {
    await plan(11, 1, 1, "ভান্ডার", {
      subject: "BAN",
      envelopeJson: {
        payload: {
          session_plan: {
            period_index: 1,
            period_of: 1,
            session_header: { homework: "গল্পটি পড়বে। প্রশ্নভান্ডারের ১ নম্বর লিখবে।" },
            flex_zone: { example_banks: [{ heading: "প্রশ্নভান্ডার", items: ["১. গল্পের নাম কী? উত্তর: নদী"] }] },
          },
        },
      },
    });
    const select = jest.spyOn(mongoose.Query.prototype, "select");
    const loaded = () => select.mock.calls.some((c) => String(JSON.stringify(c[0])).includes("example_banks"));
    const other = (await sessionPlansFor(3, "BAN")).find((x) => x.chapter === "11");
    expect(loaded()).toBe(false);
    expect(other).toMatchObject({ homeworkBn: "গল্পটি পড়বে।", homeworkNeedsPick: false });

    const view = await lessonPlanForSlot(await slot("BAN", 3), new Date("2027-03-07"));
    expect(loaded()).toBe(true);
    expect(view.sessions.find((x) => x.chapter === "11")?.homeworkBn).toBe("গল্পটি পড়বে। নিচের প্রশ্নটি লিখবে।\nপ্রশ্ন:\n• গল্পের নাম কী?");
    select.mockRestore();

    // reviewed guardian questions stored beside the plan are read with it
    await ContentArtifact.updateOne(
      { subject: "BAN", "address.number": 11 },
      { $set: { guardianQuestions: { status: "READY", questions: { "1": { text: "গল্পটির নাম বলো।", lineHash: bankLineHash("১. গল্পের নাম কী? উত্তর: নদী") } } } } },
    );
    const after = await lessonPlanForSlot(await slot("BAN", 4), new Date("2027-03-07"));
    expect(after.sessions.find((x) => x.chapter === "11")?.homeworkBn).toBe("গল্পটি পড়বে। নিচের প্রশ্নটি লিখবে।\nপ্রশ্ন:\n• গল্পটির নাম বলো।");
  });

  it("a plan without header texts gives nulls", async () => {
    const view = await lessonPlanForSlot(await slot("MATH", 6), new Date("2027-03-07"));
    expect(view.sessions[0]).toMatchObject({ objectiveBn: null, homeworkBn: null, homeworkMinutes: null, isDraft: false });
  });

  it("homework without a question count is stored as not given, and is still issued (R3)", async () => {
    const [year] = await AcademicYear.find();
    const target = { classId: String(classId), sectionId: String(sectionId), classLevel: 3, academicYearId: String(year._id), subject: "MATH" };
    const date = new Date("2027-04-05T00:00:00.000Z") /* a Monday: no routine subjects owe a declaration */;
    const itemId = await resolveClassNoteHomework({
      target,
      date,
      hw: { mode: "DECLARE", topTags: ["TOP-MATH-C3-GEN"], description: "পৃষ্ঠা ৫", qCount: null, timeDecl: 15 },
      actorId: TEACHER,
    });
    const stored = await HomeworkItem.collection.findOne({ _id: new Types.ObjectId(String(itemId)) });
    expect(stored).not.toHaveProperty("qCount");
    expect((await tallyDay(String(classId), date, String(sectionId))).items[0].qCount).toBeNull();
    // Not on the never-issued clean-up list, and confirm issues it.
    expect(await listUnissuedHomework(date)).toEqual([]);
    const res = await confirmHomeworkDay({
      classId: String(classId),
      sectionId: String(sectionId),
      date,
      roster: sids.map((studentId) => ({ studentId, present: true })),
      actorId: TEACHER,
    });
    expect(res.issuedItems).toBe(1);
  });
});
