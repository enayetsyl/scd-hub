/**
 * Owner ruling 18 Dec 2026: hide the Nursery + KG English plans and home guides, reversibly, without
 * blocking a replacement import. Scope is subject ENG x classLevel -1/0 ONLY.
 */
import mongoose, { Types } from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";
import { ContentArtifact, hideRetiredPlans } from "../modules/content/models/ContentArtifact";
import { ReviewAssignment } from "../modules/content/models/ReviewAssignment";
import { SessionHomeGuide } from "../modules/lesson-progress/models/SessionHomeGuide";
import { guidesForSessions, importSessionHomeGuides } from "../modules/lesson-progress/services/HomeGuideService";
import { sessionPlansFor } from "../modules/lesson-progress/services/LessonDeliveryService";
import { listAssignablePlans } from "../modules/content/services/ReviewService";
import { hideNkgEnglish, HIDE_REASON } from "../modules/lesson-progress/services/HideNkgEnglishService";

jest.setTimeout(120_000);
let mongo: MongoMemoryServer;
const U = new Types.ObjectId();

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
});
afterAll(async () => {
  await mongoose.disconnect();
  await mongo.stop();
});
beforeEach(async () => {
  await Promise.all([ContentArtifact.deleteMany({}), ReviewAssignment.deleteMany({}), SessionHomeGuide.deleteMany({})]);
});

const plan = (subject: string, classLevel: number, n: number, docType = "session_plan", over: Record<string, unknown> = {}) =>
  ContentArtifact.create({
    docType, subject, classLevel, address: { anchorWord: "Unit", number: n, title: `t${n}` }, curationTag: "KEEP_AS_IS", reviewStatus: "draft",
    envelopeJson: { payload: { session_plan: { period_index: 1, period_of: 1, session_title: "s" } } }, current: true, importedBy: U, ...over,
  });
const round = (a: { _id: Types.ObjectId }, subject: string, classLevel: number, status = "assigned") =>
  ReviewAssignment.create({
    docType: "session_plan", subject, classLevel, anchorWord: "Unit", addressNumber: "1", sessionIndex: 1, artifactId: a._id,
    reviewerId: U, assignedBy: U, assignedAt: new Date(), roundNumber: 1, status,
  });
const guide = (classToken: string, subject: string, chapter: number) =>
  SessionHomeGuide.create({ classToken, subject, chapter, sessionIndex: 1, steps: [{ textBn: "এক" }], classworkItems: [], homeTimeMin: 10, updatedBy: U });

async function seed() {
  const nur = await plan("ENG", -1, 1);
  const kg = await plan("ENG", 0, 1);
  await plan("ENG", 0, 1, "chapter_plan");
  const c1 = await plan("ENG", 1, 1); // other class: untouched
  const math = await plan("MATH", -1, 1); // other subject: untouched
  const ban = await plan("BAN", 0, 1);
  await round(nur, "ENG", -1);
  await round(kg, "ENG", 0, "submitted");
  await round(c1, "ENG", 1);
  await round(math, "MATH", -1);
  await round(ban, "BAN", 0);
  await guide("NUR", "ENG", 1);
  await guide("KG", "ENG", 1);
  await guide("C1", "ENG", 1);
  await guide("NUR", "MATH", 1);
}

describe("hideNkgEnglish", () => {
  it("dry run writes nothing and reports counts", async () => {
    await seed();
    const r = await hideNkgEnglish();
    expect(r.mode).toBe("dry-run");
    expect(r.before.plans).toEqual({ NUR: { chapter_plan: 0, session_plan: 1 }, KG: { chapter_plan: 1, session_plan: 1 } });
    expect(r.before.openRounds).toBe(2);
    expect(r.before.guides).toEqual({ NUR: 1, KG: 1 });
    expect(r.after).toEqual(r.before);
    expect(await ContentArtifact.countDocuments({ retiredAt: { $ne: null } })).toBe(0);
  });

  it("apply hides only ENG x NUR/KG, closes their rounds, and reads back", async () => {
    await seed();
    const r = await hideNkgEnglish({ apply: true });
    expect(r.changed).toEqual({ plans: 3, rounds: 2, guides: 2 });
    expect(r.after.openRounds).toBe(0);
    expect(r.after.plans).toEqual({ NUR: { chapter_plan: 0, session_plan: 0 }, KG: { chapter_plan: 0, session_plan: 0 } });
    expect(r.after.plansAlreadyHidden).toBe(3);
    expect(await ContentArtifact.countDocuments({ retiredAt: { $ne: null } })).toBe(3);
    expect(await ContentArtifact.countDocuments({ subject: { $ne: "ENG" }, retiredAt: { $ne: null } })).toBe(0);
    expect(await ContentArtifact.countDocuments({ classLevel: 1, retiredAt: { $ne: null } })).toBe(0);
    expect(await ReviewAssignment.countDocuments({ status: "assigned" })).toBe(3); // c1, math, ban stay open
    expect(await SessionHomeGuide.countDocuments({ hiddenAt: { $ne: null } })).toBe(2);
    expect(await SessionHomeGuide.countDocuments({ classToken: "C1", hiddenAt: null })).toBe(1);
    expect(await SessionHomeGuide.countDocuments({ classToken: "NUR", subject: "MATH", hiddenAt: null })).toBe(1);
    // idempotent
    expect((await hideNkgEnglish({ apply: true })).changed).toEqual({ plans: 0, rounds: 0, guides: 0 });
  });

  it("readers stop seeing hidden plans / guides; other classes stay", async () => {
    await seed();
    await hideNkgEnglish({ apply: true });
    expect(await sessionPlansFor(-1, "ENG")).toHaveLength(0);
    expect(await sessionPlansFor(0, "ENG")).toHaveLength(0);
    expect(await sessionPlansFor(1, "ENG")).toHaveLength(1);
    expect((await guidesForSessions(-1, "ENG", [{ chapter: "1", sessionIndex: 1 }])).size).toBe(0);
    expect((await guidesForSessions(1, "ENG", [{ chapter: "1", sessionIndex: 1 }])).size).toBe(1);
    const picker = await listAssignablePlans();
    expect(picker.map((p) => `${p.subject}${p.classLevel}`).sort()).toEqual(["BAN0", "ENG1", "MATH-1"]);
    const f: Record<string, unknown> = {};
    hideRetiredPlans(f);
    expect(await ContentArtifact.countDocuments(f)).toBe(3);
  });

  it("hideRetiredPlans leaves non-plan documents alone", async () => {
    await plan("ENG", 1, 1, "question", { retiredAt: new Date() });
    const f: Record<string, unknown> = {};
    hideRetiredPlans(f);
    expect(await ContentArtifact.countDocuments(f)).toBe(1);
  });

  it("a re-imported guide un-hides (even with identical content)", async () => {
    await guide("NUR", "ENG", 1);
    await hideNkgEnglish({ apply: true });
    const file = { guides: [{ classToken: "NUR", subject: "ENG", chapter: 1, sessionIndex: 1, steps: ["এক", "দুই", "তিন", "চার", "পাঁচ"], classworkItems: [], homeTimeMin: 10 }] };
    const res = await importSessionHomeGuides(file, String(U), { dryRun: false });
    expect(res.updated).toBe(1);
    const row = await SessionHomeGuide.findOne({ classToken: "NUR" }).lean();
    expect(row?.hiddenAt ?? null).toBeNull();
    expect((await guidesForSessions(-1, "ENG", [{ chapter: "1", sessionIndex: 1 }])).size).toBe(1);
    // an identical re-import of a still-hidden row also un-hides (never "unchanged")
    await SessionHomeGuide.updateOne({ classToken: "NUR" }, { $set: { hiddenAt: new Date() } });
    expect((await importSessionHomeGuides(file, String(U), { dryRun: false })).updated).toBe(1);
    expect((await guidesForSessions(-1, "ENG", [{ chapter: "1", sessionIndex: 1 }])).size).toBe(1);
  });

  it("undo restores exactly what was hidden", async () => {
    await seed();
    const retiredElsewhere = await plan("ENG", -1, 9, "session_plan", { retiredAt: new Date(), retireReason: "other" });
    await hideNkgEnglish({ apply: true });
    const u = await hideNkgEnglish({ undo: true, apply: true });
    expect(u.changed.plans).toBe(3);
    expect(u.changed.guides).toBe(2);
    expect(await ContentArtifact.countDocuments({ retiredAt: { $ne: null } })).toBe(1);
    expect((await ContentArtifact.findById(retiredElsewhere._id).lean())?.retireReason).toBe("other");
    expect(await ContentArtifact.countDocuments({ retireReason: HIDE_REASON })).toBe(0);
  });
});
