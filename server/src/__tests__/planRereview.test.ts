/**
 * Re-review notice — "you already reviewed an earlier version of this plan".
 *
 *   • earlierVerdictRounds: the reviewer's own latest OLDER round with a verdict on the same plan
 *     thread (submitted or superseded), another reviewer's / a question's / an unreviewed round ignored.
 *   • diffPlanSections: identical, one field changed, unknown key, cap at 6.
 *   • planEarlierReviewFor + buildReviewPath: the screen notice and the "হালনাগাদ n" count.
 *
 * In-memory MongoDB, real service. Fake names only.
 */
import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";
import { ContentArtifact } from "../modules/content/models/ContentArtifact";
import { ReviewAssignment } from "../modules/content/models/ReviewAssignment";
import {
  earlierVerdictRounds,
  diffPlanSections,
  planEarlierReviewFor,
  shortFeedback,
  OTHER_SECTION,
  type RereviewProbe,
} from "../modules/content/services/PlanRereviewService";
import { buildReviewPath } from "../modules/review-program/services/ReviewPathService";

const oid = (): mongoose.Types.ObjectId => new mongoose.Types.ObjectId();
const REVIEWER = oid();
const OTHER = oid();
const BOSS = oid();

let mongo: MongoMemoryServer;
beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
  await ReviewAssignment.init();
});
afterAll(async () => {
  await mongoose.disconnect();
  await mongo.stop();
});
beforeEach(async () => {
  await Promise.all([ContentArtifact.deleteMany({}), ReviewAssignment.deleteMany({})]);
});

const T0 = new Date("2026-12-01T10:00:00Z");
const T1 = new Date("2026-12-05T10:00:00Z");
const T2 = new Date("2026-12-10T10:00:00Z");

async function art(docType: "session_plan" | "chapter_plan" | "question", body: Record<string, unknown>, current = true) {
  const payload = docType === "question" ? { qid: "Q-1", ...body } : { [docType]: body };
  return ContentArtifact.create({
    docType,
    subject: "BAN",
    classLevel: 5,
    address: { anchorWord: "পাঠ", number: 3, title: "Plan A" },
    curationTag: "KEEP_AS_IS",
    reviewStatus: "draft",
    current,
    envelopeJson: { payload },
    importedBy: BOSS,
  });
}

async function round(
  a: { _id: mongoose.Types.ObjectId; docType: string },
  over: Record<string, unknown> = {},
) {
  return ReviewAssignment.create({
    docType: a.docType,
    subject: "BAN",
    classLevel: 5,
    anchorWord: "পাঠ",
    addressNumber: "3",
    sessionIndex: a.docType === "session_plan" ? 1 : undefined,
    artifactId: a._id,
    reviewerId: REVIEWER,
    assignedBy: BOSS,
    assignedAt: T0,
    roundNumber: 1,
    status: "assigned",
    ...over,
  });
}

const probeOf = (r: InstanceType<typeof ReviewAssignment>): RereviewProbe => ({
  id: r._id.toString(),
  reviewerId: r.reviewerId.toString(),
  artifactId: r.artifactId.toString(),
  docType: r.docType,
  subject: r.subject,
  classLevel: r.classLevel,
  anchorWord: r.anchorWord,
  addressNumber: r.addressNumber,
  sessionIndex: r.sessionIndex ?? null,
  assignedAt: r.assignedAt,
});

describe("earlierVerdictRounds", () => {
  test("a superseded round with a verdict on the older version is found", async () => {
    const v1 = await art("session_plan", { period_index: 1, summary: "a" }, false);
    const v2 = await art("session_plan", { period_index: 1, summary: "b" });
    await round(v1, { status: "superseded", verdict: "APPROVE", feedback: "ভালো", submittedAt: T1 });
    const cur = await round(v2, { assignedAt: T2, roundNumber: 2 });
    const m = await earlierVerdictRounds([probeOf(cur)]);
    expect(m.get(cur._id.toString())).toMatchObject({ verdict: "APPROVE", artifactId: v1._id.toString(), feedback: "ভালো" });
  });

  test("a still-submitted earlier round counts too", async () => {
    const v1 = await art("session_plan", { period_index: 1 }, false);
    const v2 = await art("session_plan", { period_index: 1 });
    await round(v1, { status: "submitted", verdict: "CHANGES_REQUESTED", submittedAt: T1 });
    const cur = await round(v2, { assignedAt: T2 });
    expect((await earlierVerdictRounds([probeOf(cur)])).get(cur._id.toString())?.verdict).toBe("CHANGES_REQUESTED");
  });

  test("the LATEST earlier verdict wins", async () => {
    const v1 = await art("session_plan", { period_index: 1, summary: "1" }, false);
    const v2 = await art("session_plan", { period_index: 1, summary: "2" }, false);
    const v3 = await art("session_plan", { period_index: 1, summary: "3" });
    await round(v1, { status: "superseded", verdict: "CHANGES_REQUESTED", submittedAt: T0 });
    await round(v2, { status: "superseded", verdict: "APPROVE", submittedAt: T1, assignedAt: T1 });
    const cur = await round(v3, { assignedAt: T2 });
    const e = (await earlierVerdictRounds([probeOf(cur)])).get(cur._id.toString());
    expect(e?.verdict).toBe("APPROVE");
    expect(e?.artifactId).toBe(v2._id.toString());
  });

  test("another reviewer's round, an unreviewed round and a newer round are ignored", async () => {
    const v1 = await art("session_plan", { period_index: 1, summary: "1" }, false);
    const v2 = await art("session_plan", { period_index: 1, summary: "2" });
    await round(v1, { status: "superseded", verdict: "APPROVE", reviewerId: OTHER, submittedAt: T1 }); // someone else's
    await round(v1, { status: "superseded", assignedAt: T1 }); // closed with no verdict
    const cur = await round(v2, { assignedAt: T1 });
    const v3 = await art("session_plan", { period_index: 1, summary: "3" }, false);
    await round(v3, { status: "submitted", verdict: "APPROVE", assignedAt: T2, submittedAt: T2 }); // newer, other version
    expect((await earlierVerdictRounds([probeOf(cur)])).size).toBe(0);
  });

  test("a round with a different anchorWord is a different thread", async () => {
    const v1 = await art("session_plan", { period_index: 1 }, false);
    const v2 = await art("session_plan", { period_index: 1, summary: "2" });
    await round(v1, { status: "superseded", verdict: "APPROVE", anchorWord: "কবিতা", submittedAt: T1 });
    const cur = await round(v2, { assignedAt: T2 });
    expect((await earlierVerdictRounds([probeOf(cur)])).size).toBe(0);
  });

  test("latest earlier round on the SAME version as the current one → no notice (even if an older version was reviewed)", async () => {
    const v1 = await art("session_plan", { period_index: 1, summary: "1" }, false);
    const v2 = await art("session_plan", { period_index: 1, summary: "2" });
    await round(v1, { status: "superseded", verdict: "CHANGES_REQUESTED", submittedAt: T0 });
    await round(v2, { status: "superseded", verdict: "APPROVE", submittedAt: T1, assignedAt: T1 });
    const cur = await round(v2, { assignedAt: T2 }); // same v2 re-assigned
    expect((await earlierVerdictRounds([probeOf(cur)])).size).toBe(0);
    expect(await planEarlierReviewFor(cur._id.toString(), REVIEWER.toString())).toBeNull();
  });

  test("a different session of the same chapter is a different thread", async () => {
    const s1 = await art("session_plan", { period_index: 1 }, false);
    const s2 = await art("session_plan", { period_index: 2 });
    await round(s1, { status: "superseded", verdict: "APPROVE", sessionIndex: 1, submittedAt: T1 });
    const cur = await round(s2, { sessionIndex: 2, assignedAt: T2 });
    expect((await earlierVerdictRounds([probeOf(cur)])).size).toBe(0);
  });

  test("the same version is not a re-review", async () => {
    const v1 = await art("session_plan", { period_index: 1 });
    await round(v1, { status: "superseded", verdict: "APPROVE", submittedAt: T1 });
    const cur = await round(v1, { assignedAt: T2 });
    expect((await earlierVerdictRounds([probeOf(cur)])).size).toBe(0);
  });

  test("question rounds are untouched", async () => {
    const q1 = await art("question", { x: 1 }, false);
    const q2 = await art("question", { x: 2 });
    await round(q1, { status: "superseded", verdict: "APPROVE", qid: "Q-1", submittedAt: T1 });
    const cur = await round(q2, { qid: "Q-1", assignedAt: T2 });
    expect((await earlierVerdictRounds([probeOf(cur)])).size).toBe(0);
  });

  test("a whole list is answered with one lookup per reviewer (batched, right row each)", async () => {
    const a1 = await art("chapter_plan", { period_count: 3 }, false);
    const a2 = await art("chapter_plan", { period_count: 4 });
    const s1 = await art("session_plan", { period_index: 1 }, false);
    const s2 = await art("session_plan", { period_index: 1, summary: "new" });
    await round(a1, { status: "superseded", verdict: "APPROVE", submittedAt: T1 });
    await round(s1, { status: "superseded", verdict: "CHANGES_REQUESTED", submittedAt: T1 });
    const c1 = await round(a2, { assignedAt: T2 });
    const c2 = await round(s2, { assignedAt: T2 });
    const spy = jest.spyOn(ReviewAssignment, "find");
    const m = await earlierVerdictRounds([probeOf(c1), probeOf(c2)]);
    expect(spy).toHaveBeenCalledTimes(1);
    spy.mockRestore();
    expect(m.get(c1._id.toString())?.verdict).toBe("APPROVE");
    expect(m.get(c2._id.toString())?.verdict).toBe("CHANGES_REQUESTED");
  });
});

describe("diffPlanSections", () => {
  const env = (body: unknown, docType = "session_plan") => ({ payload: { [docType]: body } });
  const spine = (over: Record<string, unknown> = {}) => ({
    objective: { text: "t" },
    homework: { reason: "r" },
    exit_check: { bank: [] },
    ...over,
  });

  test("identical payloads (key order does not matter)", () => {
    const d = diffPlanSections(
      env({ summary: { a: 1, b: 2 }, spine: spine() }),
      env({ spine: spine(), summary: { b: 2, a: 1 } }),
      "session_plan",
    );
    expect(d).toEqual({ comparable: true, identical: true, sections: [], moreCount: 0 });
  });

  test("one field changed → its Bangla name", () => {
    const d = diffPlanSections(env({ summary: "a", lesson_flow: { x: 1 } }), env({ summary: "a", lesson_flow: { x: 2 } }), "session_plan");
    expect(d.identical).toBe(false);
    expect(d.sections).toEqual(["পাঠ-প্রবাহ (ধাপ ও সময়)"]);
  });

  test("a spine change names the spine section, not the whole spine", () => {
    const d = diffPlanSections(
      env({ spine: spine() }),
      env({ spine: spine({ homework: { reason: "changed" }, exit_check: { bank: [1] } }) }),
      "session_plan",
    );
    expect(d.sections).toEqual(["Exit-Check", "বাড়ির কাজ"]);
  });

  test("a period-count-only change is not a title change", () => {
    const d = diffPlanSections(
      env({ session_title: "T", period_of: 3 }),
      env({ session_title: "T", period_of: 4 }),
      "session_plan",
    );
    expect(d.sections).toEqual(["পিরিয়ডের ক্রম ও সংখ্যা"]);
    expect(d.sections).not.toContain("শিরোনাম");
  });

  test("an unknown key becomes one generic section, once", () => {
    const d = diffPlanSections(env({ summary: "a", zzz: 1, qqq: 1 }), env({ summary: "a", zzz: 2, qqq: 2 }), "session_plan");
    expect(d.sections).toEqual([OTHER_SECTION]);
  });

  test("a field added or removed counts as changed", () => {
    expect(diffPlanSections(env({ summary: "a" }), env({ summary: "a", flex_zone: {} }), "session_plan").sections).toEqual(["মুক্ত-অঞ্চল"]);
  });

  test("chapter plans use the chapter names", () => {
    const d = diffPlanSections(env({ session_map: [1] }, "chapter_plan"), env({ session_map: [2] }, "chapter_plan"), "chapter_plan");
    expect(d.sections).toEqual(["কোন পিরিয়ডে কী"]);
  });

  test("capped at 6 with the rest counted", () => {
    const a = spine();
    const b = spine({
      objective: { text: "x" }, must_cover: { lead: "x" }, bloom: { arc: "x" }, exit_check: { bank: [9] },
      islamic_alignment: { text: "x" }, revision: { before: "x" }, homework: { reason: "x" },
    });
    const d = diffPlanSections(env({ spine: a }), env({ spine: b }), "session_plan");
    expect(d.sections).toHaveLength(6);
    expect(d.moreCount).toBe(1);
  });

  test("a version with no plan body is not comparable", () => {
    expect(diffPlanSections({ payload: {} }, env({ summary: "a" }), "session_plan").comparable).toBe(false);
  });
});

describe("shortFeedback", () => {
  test("trims, collapses, cuts at 200 and returns null for blanks", () => {
    expect(shortFeedback("  a \n b  ")).toBe("a b");
    expect(shortFeedback("   ")).toBeNull();
    expect(shortFeedback("ক".repeat(500))?.length).toBe(200);
  });
});

describe("planEarlierReviewFor", () => {
  test("verdict + changed sections for the owner of the round; null for anyone else", async () => {
    const v1 = await art("session_plan", { period_index: 1, summary: "a", flex_zone: 1 }, false);
    const v2 = await art("session_plan", { period_index: 1, summary: "a", flex_zone: 2 });
    await round(v1, { status: "superseded", verdict: "APPROVE", feedback: "ঠিক আছে", submittedAt: T1 });
    const cur = await round(v2, { assignedAt: T2 });
    const r = await planEarlierReviewFor(cur._id.toString(), REVIEWER.toString());
    expect(r).toMatchObject({ verdict: "APPROVE", feedback: "ঠিক আছে", comparable: true, identical: false, sections: ["মুক্ত-অঞ্চল"] });
    expect(r?.submittedAt).toBe(T1.toISOString());
    expect(await planEarlierReviewFor(cur._id.toString(), OTHER.toString())).toBeNull();
    expect(await planEarlierReviewFor("not-an-id", REVIEWER.toString())).toBeNull();
  });

  test("identical text → identical flag; no earlier round → null", async () => {
    const v1 = await art("session_plan", { period_index: 1, summary: "a" }, false);
    const v2 = await art("session_plan", { period_index: 1, summary: "a" });
    const first = await round(v1, { assignedAt: T0 });
    expect(await planEarlierReviewFor(first._id.toString(), REVIEWER.toString())).toBeNull();
    await ReviewAssignment.updateOne({ _id: first._id }, { $set: { status: "superseded", verdict: "APPROVE", submittedAt: T1 } });
    const cur = await round(v2, { assignedAt: T2 });
    const r = await planEarlierReviewFor(cur._id.toString(), REVIEWER.toString());
    expect(r).toMatchObject({ comparable: true, identical: true, sections: [] });
  });
});

describe("review path counts re-reviews", () => {
  const pr = (id: string, over: Record<string, unknown> = {}) => ({
    id, artifactId: `art-${id}`, docType: "session_plan", subject: "BAN", classLevel: 5, anchorWord: "পাঠ",
    addressNumber: "3", sessionIndex: Number(id), status: "assigned", verdict: null, feedback: null, ...over,
  });

  test("rereviewLeft counts only the still-open re-reviews, per chapter and book", () => {
    const path = buildReviewPath({
      planRounds: [pr("1", { rereview: true }), pr("2", { rereview: true, status: "submitted", verdict: "APPROVE" }), pr("3")],
      questionGroups: [],
    });
    const ch = path.books[0]!.chapters[0]!;
    expect(ch.left).toBe(2);
    expect(ch.rereviewLeft).toBe(1);
    expect(path.books[0]!.rereviewLeft).toBe(1);
    expect(ch.items.map((i) => i.rereview)).toEqual([true, true, false]);
  });
});
