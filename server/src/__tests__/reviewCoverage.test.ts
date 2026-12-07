/**
 * Review coverage board (.claude/plans/review-rotation.md, Slice B) - reviewCoverage.
 *
 *   items    reviewed via reviewStatus, reviewed via the LATEST round's verdict (artifact still draft),
 *            in review (open round), not started
 *   chapter  DONE | IN_REVIEW | PARTLY | NOT_STARTED, reviewer names of the open rounds
 *   rounds   position-based round numbers when rotation is on, null when off; currentRound
 *   gate     the resolver is open to review_program:supervise, plan_review:review, question_review:review
 *
 * In-memory MongoDB, real service.
 */
import fs from "fs";
import path from "path";
import mongoose, { Types } from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";
import { User } from "../modules/foundation/models/User";
import { ContentArtifact } from "../modules/content/models/ContentArtifact";
import { ReviewAssignment } from "../modules/content/models/ReviewAssignment";
import { ReviewProgram } from "../modules/review-program/models/ReviewProgram";
import { chapterStateOf, reviewCoverage } from "../modules/review-program/services/ReviewCoverageService";

let mongo: MongoMemoryServer;
beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
  await Promise.allSettled(Object.values(mongoose.models).map((m) => m.init()));
});
afterAll(async () => {
  await mongoose.disconnect();
  await mongo.stop();
});

const oid = () => new Types.ObjectId();
const WORD = "অধ্যায়";
let ME: Types.ObjectId;

async function plan(n: number, session: number, status = "draft") {
  return ContentArtifact.create({
    docType: "session_plan", subject: "BAN", classLevel: 1, address: { anchorWord: WORD, number: n, title: `t${n}` },
    curationTag: "KEEP_AS_IS", reviewStatus: status, importedBy: oid(),
    envelopeJson: { payload: { session_plan: { period_index: session } } },
  });
}
async function question(n: number, i: number, status = "draft") {
  return ContentArtifact.create({
    docType: "question", subject: "BAN", classLevel: 1, address: { anchorWord: WORD, number: n },
    curationTag: "KEEP_AS_IS", reviewStatus: status, importedBy: oid(),
    envelopeJson: { payload: { qid: `BAN-C1-U${n}-Q${i}` } },
  });
}
async function planRound(a: { _id: Types.ObjectId }, n: number, session: number, status: string, verdict?: string, roundNumber = 1) {
  await ReviewAssignment.create({
    docType: "session_plan", subject: "BAN", classLevel: 1, anchorWord: WORD, addressNumber: String(n), sessionIndex: session,
    artifactId: a._id, reviewerId: ME, assignedBy: oid(), roundNumber, status, ...(verdict ? { verdict } : {}),
  });
}

beforeEach(async () => {
  await Promise.all([User, ContentArtifact, ReviewAssignment, ReviewProgram].map((m) => (m as unknown as mongoose.Model<unknown>).deleteMany({})));
  ME = (await User.create({ name: "Reviewer", role: "TEACHER", passwordHash: "x", phone: "01700000001" }))._id;
  // ch1: s1 in review; s2 approved but artifact still draft (verdict counts); q1 reviewed status; q2 untouched
  const s1 = await plan(1, 1); await planRound(s1, 1, 1, "assigned");
  const s2 = await plan(1, 2); await planRound(s2, 1, 2, "submitted", "APPROVE");
  await question(1, 1, "reviewed"); await question(1, 2);
  // ch2: all reviewed by status
  await plan(2, 1, "reviewed"); await question(2, 1, "gold");
  // ch3: untouched
  await plan(3, 1); await question(3, 1);
  // ch4: plan approved via a superseded latest round with a verdict (still draft), question untouched
  const p4 = await plan(4, 1); await planRound(p4, 4, 1, "superseded", "APPROVE");
  await question(4, 1);
});

test("item states and chapter states, per book", async () => {
  const cov = await reviewCoverage();
  expect(cov.books).toHaveLength(1);
  const b = cov.books[0];
  expect(b).toMatchObject({ subject: "BAN", classLevel: 1, anchorWord: WORD });
  expect(b.chapters.map((c) => [c.number, c.state])).toEqual([["1", "IN_REVIEW"], ["2", "DONE"], ["3", "NOT_STARTED"], ["4", "PARTLY"]]);
  const c1 = b.chapters[0];
  expect(c1.plans).toEqual({ total: 2, reviewed: 1, inReview: 1, notStarted: 0 }); // verdict on a draft artifact = reviewed
  expect(c1.questions).toEqual({ total: 2, reviewed: 1, inReview: 0, notStarted: 1 });
  expect(c1.reviewerNames).toEqual(["Reviewer"]);
  expect(b.chapters[3].plans).toEqual({ total: 1, reviewed: 1, inReview: 0, notStarted: 0 });
  expect(b.chapterStates).toEqual({ done: 1, inReview: 1, partly: 1, notStarted: 1 });
  expect(b.plans).toEqual({ total: 5, reviewed: 3, inReview: 1, notStarted: 1 });
  expect(cov.plans.total).toBe(5);
  expect(cov.questions).toEqual({ total: 5, reviewed: 2, inReview: 0, notStarted: 3 });
  // D-#1710: chapter plans + session plans always add up to plans, at every level.
  const add = (x: { total: number; reviewed: number; inReview: number; notStarted: number }, y: typeof x) =>
    ({ total: x.total + y.total, reviewed: x.reviewed + y.reviewed, inReview: x.inReview + y.inReview, notStarted: x.notStarted + y.notStarted });
  for (const c of b.chapters) expect(add(c.chapterPlans, c.sessionPlans)).toEqual(c.plans);
  expect(add(b.chapterPlans, b.sessionPlans)).toEqual(b.plans);
  expect(add(cov.chapterPlans, cov.sessionPlans)).toEqual(cov.plans);
  expect(b.chapterPlans.total + b.sessionPlans.total).toBe(5);
});

test("rotation off: rounds are null; on: rounds follow position and currentRound is the lowest open one", async () => {
  expect(await reviewCoverage()).toMatchObject({ rotationChapters: 0, currentRound: null });
  expect((await reviewCoverage()).books[0].chapters.every((c) => c.round === null)).toBe(true);
  const admin = oid();
  await ReviewProgram.create({ name: "p", createdBy: admin, selfServe: { enabled: true, chunkChapters: 2, releasePlansLeft: 0, releaseQuestionsLeft: 20, maxRequestsPerDay: 2, rotationChapters: 2 } });
  const cov = await reviewCoverage();
  expect(cov.rotationChapters).toBe(2);
  expect(cov.books[0].chapters.map((c) => [c.position, c.round])).toEqual([[0, 1], [1, 1], [2, 2], [3, 2]]);
  expect(cov.currentRound).toBe(1); // ch1 is in review but its question q2 is still untouched, so round 1 still has free work
});

test("chapterStateOf", () => {
  const z = { total: 0, reviewed: 0, inReview: 0, notStarted: 0 };
  expect(chapterStateOf({ ...z, total: 1, reviewed: 1 }, z)).toBe("DONE");
  expect(chapterStateOf({ ...z, total: 1, notStarted: 1 }, z)).toBe("NOT_STARTED");
  expect(chapterStateOf({ ...z, total: 2, reviewed: 1, notStarted: 1 }, z)).toBe("PARTLY");
});

test("the query is open to supervise OR plan review OR question review, nothing else", () => {
  const src = fs.readFileSync(path.join(__dirname, "../modules/review-program/resolvers/reviewCoverage.ts"), "utf8");
  expect(src).toMatch(/hasAnyPermission:\s*\[\s*"review_program:supervise",\s*"plan_review:review",\s*"question_review:review"\s*\]/);
});
