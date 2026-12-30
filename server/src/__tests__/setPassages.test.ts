/**
 * Question sets show and print the passage of passage questions (stimulus_ref → stimulus artifact).
 *
 *   PDF     GET /pdf/set/:id — the passage once, above its first question; numbers 1, 2, 3 in the STORED order on
 *           both copies (a paper printed before still matches); a later question that stands apart gets a line back
 *           to the passage; a missing / empty / picture passage is said, never silent
 *   build   createSetWithQuestions / addQuestionToSet store a passage's questions together
 *   screen  the assessmentSet query — same order and numbers as the paper, the passage text, the problem code
 *   bank    question / questions — the passage of a question, ONE lookup per page and only when asked for
 *
 * In-memory MongoDB, the real route and the real pdfkit; only the text calls are recorded. Fake data.
 */
import express from "express";
import request from "supertest";
import mongoose, { Types } from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";
import { graphql } from "graphql";

const mockCalls: { doc: unknown; text: string }[] = [];
jest.mock("../routes/pdfRenderer", () => {
  const real = jest.requireActual("../routes/pdfRenderer");
  return {
    ...real,
    mixedText: (d: unknown, t: string, o: unknown) => { mockCalls.push({ doc: d, text: t }); real.mixedText(d, t, o); },
    renderPdfTable: (d: unknown, rows: string[][], ...rest: unknown[]) => { rows.flat().forEach((text) => mockCalls.push({ doc: d, text })); real.renderPdfTable(d, rows, ...rest); },
    mixedTextInBox: (d: unknown, t: string, ...rest: unknown[]) => { mockCalls.push({ doc: d, text: t }); real.mixedTextInBox(d, t, ...rest); },
  };
});
const mockAuth = { role: "PRINCIPAL", userId: "000000000000000000000001" };
jest.mock("../context", () => ({ ...jest.requireActual("../context"), buildContext: () => ({ auth: mockAuth }) }));

import { AssessmentSet } from "../modules/assessment/models/AssessmentSet";
import { ContentArtifact } from "../modules/content/models/ContentArtifact";
import { addQuestionToSet, createSet, createSetWithQuestions } from "../modules/assessment/services/AssessmentService";
import { setPdfRouter } from "../modules/assessment/routes/setPdf";
import { builder } from "../schema";
import "../modules/assessment/resolvers/assessment";
import "../modules/questions/resolvers/questions";

jest.setTimeout(120_000);

let mongo: MongoMemoryServer;
const app = express().use("/pdf/set", setPdfRouter);
const schema = builder.toSchema();
const run = (source: string) => graphql({ schema, source, contextValue: { auth: mockAuth } });

const artifact = (docType: "question" | "stimulus", payload: Record<string, unknown>, over: Record<string, unknown> = {}) => ({
  _id: new Types.ObjectId(), docType, subject: "ENG", classLevel: 2, current: true, reviewStatus: "gold", curationTag: "clean",
  importedAt: new Date(), envelopeJson: { tags: {}, payload }, ...over,
});
const q = (qid: string, text: string, ref: string | null, over: Record<string, unknown> = {}, subject = "ENG") =>
  artifact("question", { qid, question_text: text, question_type: "short_answer", marks: 2, answer_key: { accepted: [`ans-${qid}`] }, ...(ref ? { stimulus_ref: ref } : {}), ...over }, { subject });

const CROW = "The crow has a nest.\nThere are three eggs in the nest.";
// Basket order: N1, P2 (nest), N2, P1 (nest), B1 (Bangla), M1 (missing), E1 (empty).
const N1 = q("Q-01", "Write your name.", null);
const P2 = q("Q-03", "How many eggs are in the nest?", "STIM-ENG-C2-U2-01");
const N2 = q("Q-04", "Name two birds.", null, { marks: 5 });
const P1 = q("Q-02", "Who has a nest?", "STIM-ENG-C2-U2-01");
const B1 = q("Q-05", "নদীটি কোথায়?", "STIM-BAN-C2-U1-01", {}, "BAN");
const M1 = q("Q-06", "What did the fox say?", "STIM-ENG-C2-U9-99");
const E1 = q("Q-07", "What did the hen say?", "STIM-ENG-C2-U9-98");

const insert = (docs: ReturnType<typeof artifact>[]) => ContentArtifact.collection.insertMany(docs as never[]);
const makeSet = async (docs: ReturnType<typeof artifact>[]) =>
  (await AssessmentSet.create({
    setType: "HW", sectionId: new Types.ObjectId(), classId: new Types.ObjectId(), status: "assembled", createdBy: new Types.ObjectId(),
    basketItems: docs.map((d) => { const p = d.envelopeJson.payload as { qid: string; marks: number }; return { artifactId: d._id, qid: p.qid, marks: p.marks }; }),
  }))._id.toString();

/** Every text drawn on the paper itself, in order (the first document the route draws on). */
async function printed(setId: string, query = ""): Promise<string[]> {
  mockCalls.length = 0;
  const res = await request(app).get(`/pdf/set/${setId}${query}`);
  expect(res.status).toBe(200);
  expect(res.headers["content-type"]).toContain("application/pdf");
  return mockCalls.filter((c) => c.doc === mockCalls[0].doc).map((c) => c.text);
}
const spyFind = () => jest.spyOn(ContentArtifact, "find") as unknown as jest.SpyInstance<unknown, unknown[]>;
const stimulusLookups = (find: { mock: { calls: unknown[][] } }) => find.mock.calls.filter((c) => (c[0] as { docType?: string } | undefined)?.docType === "stimulus");
const at = (lines: string[], needle: string) => lines.findIndex((l) => l.includes(needle));

let setId = "";
beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
  await insert([
    N1, P2, N2, P1, B1, M1, E1,
    // Passages are never gated by publish status: these stay "draft".
    artifact("stimulus", { stimulus_id: "STIM-ENG-C2-U2-01", stimulus_type: "passage", title: "The Crow's Nest", content: CROW }, { reviewStatus: "draft" }),
    artifact("stimulus", { stimulus_id: "STIM-BAN-C2-U1-01", stimulus_type: "passage", title: "আমাদের নদী", content: "নদীটি গ্রামের পাশে।" }, { reviewStatus: "draft" }),
    artifact("stimulus", { stimulus_id: "STIM-ENG-C2-U9-98", stimulus_type: "passage", title: "The Hen", content: "   " }),
  ]);
  setId = await makeSet([N1, P2, N2, P1, B1, M1, E1]);
});
afterAll(async () => {
  await mongoose.disconnect();
  await mongo.stop();
});

describe("the set PDF", () => {
  test("an old set with a passage's questions apart: the stored order stays, the passage prints once, the later question points back", async () => {
    const lines = await printed(setId);
    expect(lines.filter((l) => l.includes("The Crow's Nest"))).toHaveLength(1);
    expect(lines.filter((l) => l.includes("There are three eggs in the nest."))).toHaveLength(1);
    const order = ["Write your name.", "The Crow's Nest", "The crow has a nest.", "How many eggs", "Name two birds.", "See the passage above question 2", "Who has a nest?", "আমাদের নদী", "নদীটি গ্রামের পাশে।", "নদীটি কোথায়?"].map((t) => at(lines, t));
    expect(order.every((i) => i >= 0)).toBe(true);
    expect([...order].sort((x, y) => x - y)).toEqual(order);
  });

  test("the same numbers and order as a paper printed before: 1, 2, 3 … by stored place, on both copies", async () => {
    for (const query of ["?marks=1", "?marks=1&answers=1"]) {
      const numbered = (await printed(setId, query)).filter((l) => /^\d+\. /.test(l));
      expect(numbered).toEqual([
        "1. Write your name.   [2 marks]",
        "2. How many eggs are in the nest?   [2 marks]",
        "3. Name two birds.   [5 marks]",
        "4. Who has a nest?   [2 marks]",
        "5. নদীটি কোথায়?   [2 marks]",
        "6. What did the fox say?   [2 marks]",
        "7. What did the hen say?   [2 marks]",
      ]);
    }
    const answers = await printed(setId, "?answers=1");
    expect(at(answers, "ans-Q-03")).toBe(at(answers, "How many eggs") + 1);
    expect(at(answers, "ans-Q-02")).toBe(at(answers, "Who has a nest?") + 1);
  });

  test("questions that stand together get no line; on a Bangla paper the line is in Bangla", async () => {
    const B2 = q("Q-08", "নদীর পাশে কী?", "STIM-BAN-C2-U1-01", {}, "BAN");
    const B3 = q("Q-09", "গ্রামটি কেমন?", "STIM-BAN-C2-U1-01", {}, "BAN");
    await insert([B2, B3]);
    const together = await printed(await makeSet([N1, B1, B2]));
    expect(together.some((l) => l.includes("উপরের অনুচ্ছেদ দেখো"))).toBe(false);
    const apart = await printed(await makeSet([N1, B1, N2, B2, B3]));
    expect(apart.filter((l) => l === "উপরের অনুচ্ছেদ দেখো (প্রশ্ন 2)")).toHaveLength(2);
    expect(apart[at(apart, "নদীর পাশে কী?") - 1]).toBe("উপরের অনুচ্ছেদ দেখো (প্রশ্ন 2)");
    expect(apart.some((l) => l.includes("See the passage"))).toBe(false);
  });

  test("a missing passage never gets a line that points to nothing: the warning is repeated", async () => {
    const M2 = q("Q-10", "Where is the fox?", "STIM-ENG-C2-U9-99");
    await insert([M2]);
    const lines = await printed(await makeSet([M1, N1, M2]));
    expect(lines[at(lines, "Where is the fox?") - 1]).toContain("অনুচ্ছেদটি পাওয়া যায়নি");
    expect(lines.some((l) => l.includes("See the passage"))).toBe(false);
  });

  test("a passage that is missing or empty is said on the paper, above the question", async () => {
    const lines = await printed(setId);
    for (const text of ["What did the fox say?", "What did the hen say?"]) {
      expect(lines[at(lines, text) - 1]).toContain("অনুচ্ছেদটি পাওয়া যায়নি");
    }
  });

  test("one passage lookup for the whole set", async () => {
    const find = spyFind();
    await printed(setId);
    expect(stimulusLookups(find)).toHaveLength(1);
    find.mockRestore();
  });

  test("a table in a passage prints as cells, its other lines stay lines", async () => {
    const T = q("Q-20", "Who has two?", "STIM-ENG-C2-U3-01");
    await insert([T, artifact("stimulus", { stimulus_id: "STIM-ENG-C2-U3-01", stimulus_type: "passage", title: "Pets", content: "Look at the table.\n| Name | Pets |\n|---|---|\n| Rafi | 2 |\nThe end." })]);
    const lines = await printed(await makeSet([T]));
    expect(lines).toEqual(expect.arrayContaining(["Look at the table.", "Name", "Pets", "Rafi", "2", "The end."]));
    expect(lines.some((l) => l.includes("|"))).toBe(false);
  });

  test("a passage near the foot of a page moves to the next page with its first question", async () => {
    const fill = Array.from({ length: 60 }, (_, i) => q(`Q-F${i}`, `Filler ${i}`, null));
    await insert(fill);
    // Whatever room is left, the passage title and the first question are drawn on the same page.
    for (const n of [18, 19, 20, 21, 22, 23, 24, 25, 26, 27]) {
      mockCalls.length = 0;
      const pages: Record<string, number> = {};
      const id = await makeSet([...fill.slice(0, n), P2]);
      const push = mockCalls.push.bind(mockCalls);
      let paper: unknown = null;
      let page = 0;
      mockCalls.push = (c: { doc: unknown; text: string }) => {
        if (!paper) { paper = c.doc; (c.doc as { on: (e: string, f: () => void) => void }).on("pageAdded", () => { page += 1; }); }
        if (c.doc === paper && (c.text.includes("The Crow's Nest") || c.text.includes("How many eggs"))) pages[c.text.includes("How many") ? "q" : "p"] = page;
        return push(c);
      };
      await request(app).get(`/pdf/set/${id}`).expect(200);
      mockCalls.push = push;
      expect(pages.p).toBeDefined();
      expect(pages.p).toBe(pages.q);
    }
  });
});

describe("the set screen's query", () => {
  test("the stored order, the passage and the problem code", async () => {
    const find = spyFind();
    const r = await run(`query { assessmentSet(id: "${setId}") { basketItems { qid marks stimulusRef passageTitle passageText passageProblem } } }`);
    expect(r.errors).toBeUndefined();
    expect(stimulusLookups(find)).toHaveLength(1);
    find.mockRestore();
    const rows = (r.data as { assessmentSet: { basketItems: Record<string, unknown>[] } }).assessmentSet.basketItems;
    expect(rows.map((x) => [x.qid, x.passageProblem])).toEqual([
      ["Q-01", null], ["Q-03", null], ["Q-04", null], ["Q-02", null], ["Q-05", null], ["Q-06", "MISSING"], ["Q-07", "MISSING"],
    ]);
    expect(rows[1]).toMatchObject({ stimulusRef: "STIM-ENG-C2-U2-01", passageTitle: "The Crow's Nest", passageText: CROW });
    expect(rows[0]).toMatchObject({ stimulusRef: null, passageTitle: null, passageText: null });
  });

  test("a picture passage says its pictures are not shown", async () => {
    const I = q("Q-30", "Which one is round?", "STIM-MATH-C2-U1-01");
    await insert([I, artifact("stimulus", { stimulus_id: "STIM-MATH-C2-U1-01", stimulus_type: "image_set", content: "Look at the shapes.", media: [{ media_type: "diagram", ref: "x", alt_text: "a", curation_status: "clean" }] })]);
    const id = await makeSet([I]);
    const r = await run(`query { assessmentSet(id: "${id}") { basketItems { passageText passageProblem } } }`);
    expect((r.data as { assessmentSet: { basketItems: unknown[] } }).assessmentSet.basketItems).toEqual([{ passageText: "Look at the shapes.", passageProblem: "PICTURES" }]);
    expect((await printed(id)).some((l) => l.includes("ছবি"))).toBe(true);
  });

  test("a picture passage with no text says it has a picture the app cannot print — not that it was not found", async () => {
    const I = q("Q-31", "What do you see?", "STIM-ENG-C2-U1-02");
    await insert([I, artifact("stimulus", { stimulus_id: "STIM-ENG-C2-U1-02", stimulus_type: "image_set", title: "At the fair", media: [{ media_type: "picture", ref: "x", alt_text: "a", curation_status: "clean" }] })]);
    const id = await makeSet([I]);
    const r = await run(`query { assessmentSet(id: "${id}") { basketItems { passageTitle passageText passageProblem } } }`);
    expect((r.data as { assessmentSet: { basketItems: unknown[] } }).assessmentSet.basketItems).toEqual([{ passageTitle: "At the fair", passageText: null, passageProblem: "PICTURES" }]);
    const lines = await printed(id);
    expect(at(lines, "At the fair")).toBeGreaterThanOrEqual(0);
    expect(lines[at(lines, "What do you see?") - 1]).toBe("[এই অনুচ্ছেদে ছবি আছে, যা অ্যাপ ছাপতে পারে না]");
    expect(lines.some((l) => l.includes("পাওয়া যায়নি"))).toBe(false);
  });
});

describe("building a set stores the questions of one passage together", () => {
  const scope = () => ({ setType: "HW" as const, sectionId: String(new Types.ObjectId()), classId: String(new Types.ObjectId()), actorId: String(new Types.ObjectId()) });
  const qidsOf = async (id: string) => (await AssessmentSet.findById(id).lean())!.basketItems.map((b) => b.qid);
  const id = (d: { _id: Types.ObjectId }) => String(d._id);

  test("create: the later question moves up beside the first; the teacher's order otherwise, also inside the passage", async () => {
    const r = await createSetWithQuestions({ ...scope(), artifactIds: [N1, P2, N2, P1, B1].map(id) });
    expect(await qidsOf(r.setId)).toEqual(["Q-01", "Q-03", "Q-02", "Q-04", "Q-05"]);
  });

  test("add to a draft: beside its passage, else at the end; questions already there keep their order", async () => {
    const { setId: draft } = await createSet(scope());
    for (const d of [N1, P2, N2, P1, B1]) await addQuestionToSet(draft, id(d), String(new Types.ObjectId()));
    expect(await qidsOf(draft)).toEqual(["Q-01", "Q-03", "Q-02", "Q-04", "Q-05"]);
  });
});

describe("overlapping adds (quick taps)", () => {
  const actor = String(new Types.ObjectId());
  const draftOf = async (docs: ReturnType<typeof artifact>[]) => {
    const { setId: draft } = await createSet({ setType: "HW", sectionId: String(new Types.ObjectId()), classId: String(new Types.ObjectId()), actorId: actor });
    for (const d of docs) await addQuestionToSet(draft, String(d._id), actor);
    return draft;
  };
  const tap = (draft: string, docs: ReturnType<typeof artifact>[]) => Promise.all(docs.map((d) => addQuestionToSet(draft, String(d._id), actor)));
  const qidsOf = async (id: string) => (await AssessmentSet.findById(id).lean())!.basketItems.map((b) => b.qid);
  const plain = Array.from({ length: 5 }, (_, i) => q(`Q-T${i}`, `Tap ${i}`, null));
  const parts = Array.from({ length: 5 }, (_, i) => q(`Q-S${i}`, `Part ${i}`, "STIM-ENG-C2-U2-01"));
  const names = (docs: ReturnType<typeof artifact>[]) => docs.map((d) => (d.envelopeJson.payload as { qid: string }).qid);
  beforeAll(() => insert([...plain, ...parts]));

  test.each([2, 5])("%i at the end: every question is in the set once", async (n) => {
    const draft = await draftOf([N1]);
    await tap(draft, plain.slice(0, n));
    const got = await qidsOf(draft);
    expect(got[0]).toBe("Q-01");
    expect(got.slice(1).sort()).toEqual(names(plain.slice(0, n)));
  });

  test.each([2, 5])("%i in the middle, into a passage group: every question is in the set once", async (n) => {
    const draft = await draftOf([P1, N2]);
    await tap(draft, parts.slice(0, n));
    const got = await qidsOf(draft);
    expect([...got].sort()).toEqual(["Q-02", "Q-04", ...names(parts.slice(0, n))].sort());
    expect(got[0]).toBe("Q-02");
    // With at most three clashes in a row the group stays whole; past that a question goes to the end.
    if (n <= 3) expect(got[got.length - 1]).toBe("Q-04");
  });

  test("the same question tapped twice is added once, at the end and in the middle", async () => {
    const end = await draftOf([N1]);
    await tap(end, [plain[0], plain[0]]);
    expect(await qidsOf(end)).toEqual(["Q-01", "Q-T0"]);
    const middle = await draftOf([P1, N2]);
    await tap(middle, [parts[0], parts[0]]);
    expect(await qidsOf(middle)).toEqual(["Q-02", "Q-S0", "Q-04"]);
  });
});

describe("the question bank", () => {
  test("a page of questions carries its passages with one lookup — and none when they are not asked for", async () => {
    const find = spyFind();
    const lookups = () => stimulusLookups(find).length;
    const plain = await run(`query { questions(limit: 100) { qid } }`);
    expect(plain.errors).toBeUndefined();
    expect(lookups()).toBe(0);
    const r = await run(`query { questions(limit: 100) { qid passageText passageProblem } }`);
    expect(r.errors).toBeUndefined();
    expect(lookups()).toBe(1);
    find.mockRestore();
    const rows = (r.data as { questions: { qid: string; passageText: string | null; passageProblem: string | null }[] }).questions;
    expect(rows.find((x) => x.qid === "Q-02")).toMatchObject({ passageText: CROW, passageProblem: null });
    expect(rows.find((x) => x.qid === "Q-06")).toMatchObject({ passageText: null, passageProblem: "MISSING" });
    expect(rows.find((x) => x.qid === "Q-01")).toMatchObject({ passageText: null, passageProblem: null });
  });

  test("one question opened in the preview shows its passage", async () => {
    const r = await run(`query { question(id: "${P1._id.toString()}") { passageTitle passageText } }`);
    expect(r.data).toEqual({ question: { passageTitle: "The Crow's Nest", passageText: CROW } });
  });
});
