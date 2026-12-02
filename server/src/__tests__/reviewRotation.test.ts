/**
 * Rotation in the self-serve (.claude/plans/review-rotation.md, Slice A): with rotationChapters = N the
 * next request goes to the book whose first free chapter is in the LOWEST round (a round = N chapters by
 * position), ladder order breaks a tie, and one request never crosses a round. 0 = the old behaviour.
 */
import mongoose, { Types } from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";

const mockEmitTask = jest.fn().mockResolvedValue(undefined);
const mockEmitSelfServe = jest.fn().mockResolvedValue(undefined);
jest.mock("../modules/notifications/services/emitters", () => ({
  ...jest.requireActual("../modules/notifications/services/emitters"),
  emitReviewAssigned: jest.fn().mockResolvedValue(undefined),
  emitQuestionReviewAssigned: jest.fn().mockResolvedValue(undefined),
  emitReviewTaskNotice: (...a: unknown[]) => mockEmitTask(...a),
  emitReviewSelfServeNotice: (...a: unknown[]) => mockEmitSelfServe(...a),
}));

import { User } from "../modules/foundation/models/User";
import { ContentArtifact } from "../modules/content/models/ContentArtifact";
import { ReviewAssignment } from "../modules/content/models/ReviewAssignment";
import { ReviewProgram } from "../modules/review-program/models/ReviewProgram";
import { ReviewTask } from "../modules/review-program/models/ReviewTask";
import { ReviewSelfServeLock } from "../modules/review-program/models/ReviewSelfServeLock";
import { Audit } from "../modules/platform/models/Audit";
import { createProgram } from "../modules/review-program/services/ReviewProgramService";
import { requestMoreReview, setReviewerLadder, updateSelfServeSettings } from "../modules/review-program/services/ReviewMoreService";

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
let PRINCIPAL: Types.ObjectId;
let ME: Types.ObjectId;
let OTHER: Types.ObjectId;
let programId: string;
const ACTOR = () => ({ id: ME.toString(), role: "TEACHER" });
const WORD = "অধ্যায়";

async function user(name: string, role = "TEACHER"): Promise<Types.ObjectId> {
  return (await User.create({ name, role, passwordHash: "x", phone: `0${Math.floor(Math.random() * 1e9)}${name.length}` }))._id;
}

/** A draft chapter of a book: one session plan + `q` questions. */
async function chapter(opts: { classLevel?: number; n: number; q?: number; status?: string; subject?: string }) {
  const classLevel = opts.classLevel ?? 1;
  const subject = opts.subject ?? "BAN";
  const status = opts.status ?? "draft";
  const plan = await ContentArtifact.create({
    docType: "session_plan", subject, classLevel,
    address: { anchorWord: WORD, number: opts.n, title: `t${opts.n}` },
    curationTag: "KEEP_AS_IS", reviewStatus: status, importedBy: oid(),
    envelopeJson: { payload: { session_plan: { period_index: 1 } } },
  });
  const questions = [];
  for (let i = 0; i < (opts.q ?? 2); i += 1) {
    questions.push(
      await ContentArtifact.create({
        docType: "question", subject, classLevel,
        address: { anchorWord: WORD, number: opts.n },
        curationTag: "KEEP_AS_IS", reviewStatus: status, importedBy: oid(),
        envelopeJson: { payload: { qid: `${subject}-C${classLevel}-U${opts.n}-Q${i + 1}` } },
      }),
    );
  }
  return { plan, questions };
}

/** The reviewer already holds a live task for a chapter (their current book). */
async function liveTask(chapterNo: string, classLevel = 1) {
  await ReviewTask.create({
    programId: new Types.ObjectId(programId), batch: 1, reviewerId: ME, kind: "PLAN_CHAPTER", subject: "BAN", classLevel, anchorWord: WORD,
    chapter: chapterNo, status: "OPEN", createdBy: PRINCIPAL,
  });
}

async function openRound(artifactId: Types.ObjectId, reviewer: Types.ObjectId, chapterNo: string, status: "assigned" | "submitted" = "assigned", classLevel = 1) {
  await ReviewAssignment.create({
    docType: "session_plan", subject: "BAN", classLevel, anchorWord: WORD, addressNumber: chapterNo, sessionIndex: 1,
    artifactId, reviewerId: reviewer, assignedBy: PRINCIPAL, roundNumber: 1, status,
    verdict: status === "submitted" ? "APPROVE" : undefined,
  });
}

const myRounds = (status?: string) => ReviewAssignment.find({ reviewerId: ME, ...(status ? { status } : {}) }).lean();

beforeEach(async () => {
  jest.clearAllMocks();
  await Promise.all([User, ContentArtifact, ReviewAssignment, ReviewProgram, ReviewTask, ReviewSelfServeLock, Audit].map((m) => (m as unknown as mongoose.Model<unknown>).deleteMany({})));
  PRINCIPAL = await user("Principal", "PRINCIPAL");
  ME = await user("Reviewer");
  OTHER = await user("Other");
  programId = (await createProgram({ name: "2027", batches: [{ batch: 1, name: "Batch 1", targetDate: "2026-12-15", startAt: "2026-01-01" }], actor: { id: PRINCIPAL.toString(), role: "PRINCIPAL" } })).id;
});


const P = () => ({ id: PRINCIPAL.toString(), role: "PRINCIPAL" });

/** Finish everything the reviewer holds, so the next request is allowed. */
const finishAll = () => ReviewAssignment.updateMany({ reviewerId: ME, status: "assigned" }, { $set: { status: "submitted", verdict: "APPROVE" } });

/** Two ladder books (BAN class 1, BAN class 2) of 5 chapters each. */
async function twoBooks(ladderOrder: number[] = [1, 2]) {
  for (const cl of [1, 2]) for (let n = 1; n <= 5; n += 1) await chapter({ classLevel: cl, n, q: 1 });
  await setReviewerLadder({ programId, reviewerId: ME.toString(), books: ladderOrder.map((c) => ({ subject: "BAN", classLevel: c, anchorWord: WORD })), actor: P() });
  await updateSelfServeSettings({ programId, maxRequestsPerDay: 20, chunkChapters: 2, actor: P() });
}

const got = async () => {
  const r = await requestMoreReview(ACTOR());
  await finishAll();
  return { outcome: r.outcome, cl: r.bookTitleBn?.includes("দ্বিতীয়") ? 2 : r.bookTitleBn ? 1 : 0, chapters: r.chapters, round: r.round };
};

describe("rotation", () => {
  test("off (0, the default): one book is walked to the end before the next", async () => {
    await twoBooks();
    expect((await got())).toMatchObject({ cl: 1, chapters: ["1", "2"], round: null });
    expect((await got())).toMatchObject({ cl: 1, chapters: ["3", "4"] });
    expect((await got())).toMatchObject({ cl: 1, chapters: ["5"] });
    expect((await got())).toMatchObject({ cl: 2, chapters: ["1", "2"] });
  });

  test("2 per round over 2 books: A 1-2, B 1-2, A 3-4, B 3-4, A 5, B 5", async () => {
    await twoBooks();
    await updateSelfServeSettings({ programId, rotationChapters: 2, actor: P() });
    const seq = [];
    for (let i = 0; i < 6; i += 1) seq.push(await got());
    expect(seq.map((s) => [s.cl, s.chapters.join(","), s.round])).toEqual([
      [1, "1,2", 1], [2, "1,2", 1], [1, "3,4", 2], [2, "3,4", 2], [1, "5", 3], [2, "5", 3],
    ]);
    expect((await got()).outcome).toBe("NOTHING_LEFT");
  });

  test("one request never crosses a round (chunk 3, rotation 2 gives 2)", async () => {
    await twoBooks();
    await updateSelfServeSettings({ programId, chunkChapters: 3, rotationChapters: 2, actor: P() });
    expect((await got())).toMatchObject({ cl: 1, chapters: ["1", "2"], round: 1 });
  });

  test("a held chapter is skipped; a tie goes by ladder order", async () => {
    await twoBooks([2, 1]);
    await updateSelfServeSettings({ programId, rotationChapters: 2, actor: P() });
    // Somebody else holds class 2 chapter 1: its first free chapter is 2 (still round 1) - tie, ladder order wins.
    await ReviewTask.create({ programId: new Types.ObjectId(programId), batch: 1, reviewerId: OTHER, kind: "PLAN_CHAPTER", subject: "BAN", classLevel: 2, anchorWord: WORD, chapter: "1", status: "OPEN", createdBy: PRINCIPAL });
    expect((await got())).toMatchObject({ cl: 2, chapters: ["2"], round: 1 });
    expect((await got())).toMatchObject({ cl: 1, chapters: ["1", "2"], round: 1 });
  });

  test("the settings validate and audit rotationChapters", async () => {
    await expect(updateSelfServeSettings({ programId, rotationChapters: 31, actor: P() })).rejects.toThrow(/Rotation/);
    await expect(updateSelfServeSettings({ programId, rotationChapters: -1, actor: P() })).rejects.toThrow(/Rotation/);
    const ov = await updateSelfServeSettings({ programId, rotationChapters: 10, actor: P() });
    expect(ov.settings.rotationChapters).toBe(10);
    const a = await Audit.findOne({ eventKind: "REVIEW_SELF_SERVE", "meta.what": "settings_updated" }).lean();
    expect((a?.meta as { after: { rotationChapters: number } }).after.rotationChapters).toBe(10);
  });
});
