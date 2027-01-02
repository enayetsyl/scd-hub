/** Class-note auto-fill: the plan's minutes and topic mapping, the refill rules, the teacher-addressed lines,
 *  and "question count not given". Fake data only. */
import { parseHomeworkMinutes, planTopicCode } from "../modules/lesson-progress/planHomework";
import { hasQuestions } from "../modules/trackers/homeworkQCount";

type Form = { taught: string; hwMode: "DECLARE" | "NIL" | null; topics: string[]; hwDesc: string; timeDecl: string; qCount: string };
type Session = { finished: boolean; objectiveBn?: string | null; homeworkBn?: string | null; homeworkMinutes?: number | null; topicCode?: string | null };
type Item = { topTags: string[]; description: string; qCount: number | null; timeDecl: number };
type Fill = { taught: string; homework: string; minutes: number | null; topics: string[] };
const lib = require("../../../app/src/lib/lessonAutofill") as {
  planHomeworkHints: (s: Array<Session & { homeworkNeedsPick?: boolean }>) => { pick: boolean; none: boolean };
  planFill: (s: Session[]) => Fill;
  applyPlanFill: (f: Form, fill: Fill, touched: ReadonlySet<keyof Form>, homeworkToo: boolean) => Form;
  refillFromPlan: (f: Form, fill: Fill) => Form;
  teacherLines: (t: string) => string[];
  touch: (t: Set<keyof Form>, f: keyof Form) => void;
  refilledFields: (fill: Fill) => Array<keyof Form>;
  refillReplacesTyped: (f: Form, fill: Fill, touched: ReadonlySet<keyof Form>) => boolean;
  seedFromDay: (f: Form, touched: ReadonlySet<keyof Form>, item: Item | null, nil: boolean) => Form;
  replacedHomework: (item: Item | null, description: string | null) => string | null;
  keepsPlanText: (plan: string, text: string) => boolean;
  sendsHomeworkFiles: (touched: boolean, read: boolean, item: { attachmentIds?: string[] } | null) => boolean;
};

describe("homework minutes", () => {
  test.each([
    ["প্রায় ২৫ মিনিটের কাজ। বই পড়বে।", 25],
    ["১০–১৫ মিনিটের কাজ", 15],
    ["মোট প্রায় ২৫–৩০ মিনিট (৪০ মিনিটের বেশি নয়)। লিখবে।", 30],
    ["খাতায় ও মুখে — প্রায় কুড়ি মিনিটের কাজ: লিখবে।", 20],
    ["প্রায় পঁচিশ মিনিটের কাজ।", 25],
    ["প্রায় পনেরো মিনিটের কাজ।", 15],
    ["প্রায় ত্রিশ মিনিটের কাজ।", 30],
    ["প্রায় ২১ মিনিটের কাজ, ৪ ভাগে। (১) মুখের কাজ, ৪ মিনিট: বলবে।", 21],
    ["২৫ মিনিটের মতো, তিন ভাগে। (১) লিখবে, ১০ মিনিট।", 25],
    ["খাতায়, প্রায় ১৮ মিনিট: ১) লিখবে (৫ মিনিট)।", 18],
    ["মোট ৩০ মিনিট। নামতা (এ সময় মোট ৪০ মিনিটের ভেতরেই ধরা) বলবে।", 30],
    ["প্রায় পঁয়ত্রিশ মিনিটের কাজ।", 35],
    ["প্রায় ছত্রিশ মিনিটের কাজ।", 36],
    // a headed time beside part times: at the head and not less than the parts
    ["প্রায় ২৫ মিনিটের কাজ: পড়বে (১০ মিনিট), লিখবে (১৫ মিনিট)।", 25],
    // numbered parts: sub-parts and a time that is the subject matter are not added again
    ["২০ মিনিটের মতো, দুই ভাগে। (১) লিখিত, ১৬ মিনিট: প্রথমটি, ৮ মিনিট; পরেরটি, ৮ মিনিট। (২) পড়া, ৪ মিনিট: পড়বে।", 20],
    ["প্রায় কুড়ি মিনিটের কাজ: (১) বাকি কাজ। (২) মুখে বলবে: ১৩০ মিনিট কত ঘণ্টা।", 20],
    ["মোট প্রায় ২৪ মিনিট — পড়া ১০ মিনিট, লেখা ১৪ মিনিট।", 24],
    ["পড়া ও লেখা; মোট 18 মিনিট", 18],
  ])("a stated total: %s", (text, want) => {
    expect(parseHomeworkMinutes(text)).toBe(want);
  });
  test("a decomposed য় reads the same", () => {
    expect(parseHomeworkMinutes("প্রায় ২৫ মিনিটের কাজ".normalize("NFD"))).toBe(25);
    // কুড়ি with ড় as one character
    expect(parseHomeworkMinutes("প্রায় কু\u09DCি মিনিটের কাজ")).toBe(20);
  });
  test.each([
    ["পড়া ১০ মিনিট, লেখা ১৪ মিনিট"],
    ["অংশ ১: ৮ মিনিটের কাজ। অংশ ২: ১০ মিনিটের কাজ।"],
    ["Listening task (about 10–15 min)"],
    ["মোট ২০ মিনিট। বাড়তি সহ মোট ৩০ মিনিট।"],
    ["মুখে (৬ মিনিট): গুনবে"],
    ["পড়া, প্রায় ৫ মিনিটের কাজ: গল্প পড়বে। লেখা (১৫ মিনিট): লিখবে।"],
    ["প্রায় ১০ মিনিট: গল্প পড়বে। তারপর ১৫ মিনিট লিখবে।"],
    ["প্রায় ১০ মিনিটের কাজ: (১) পড়া, ৮ মিনিট: পড়বে। (২) লেখা, ৮ মিনিট: লিখবে।"],
    ["প্রায় আটত্রিশ মিনিটের কাজ।"],
    ["প্রায় ২৫ মিনিটের কাজ — তিন রাত, প্রতি রাতে প্রায় ২৫ মিনিট।"],
    ["মোট প্রায় ২৫ মিনিট, প্রতিদিন।"],
    ["প্রায় ২০ মিনিটের কাজ, প্রতি রাতে।"],
    ["গল্পটি একবার পড়া"],
    [""],
  ])("unclear: %s", (text) => {
    expect(parseHomeworkMinutes(text)).toBeNull();
  });
});

describe("homework topic", () => {
  const catalog = new Set(["TOP-SCI-C4-09", "TOP-SCI-C4-02", "TOP-SCI-C4-GEN"]);
  const code = (footerTag: string | null, chapter = "2", c: ReadonlySet<string> = catalog) =>
    planTopicCode({ footerTag, chapter, subject: "SCI", classLevel: 4, catalog: c });
  test("the exact code, then the footer's number in the catalog spelling", () => {
    expect(code("TOP-SCI-C4-09")).toBe("TOP-SCI-C4-09");
    expect(code("TOP-SCI-C4-U09")).toBe("TOP-SCI-C4-09");
    expect(code("TOP-SCI-C4-U9 (অধ্যায় ৯)")).toBe("TOP-SCI-C4-09");
  });
  test("no footer tag: the chapter number", () => {
    expect(code(null, "২")).toBe("TOP-SCI-C4-02");
  });
  test("else GEN, else null — never a code outside the catalog", () => {
    expect(code("TOP-SCI-C4-U11")).toBe("TOP-SCI-C4-GEN");
    expect(code("TOP-SCI-C4-U11", "2", new Set(["TOP-SCI-C4-09"]))).toBeNull();
    expect(code(null, "ক", new Set())).toBeNull();
  });
  test("KG plans write CKG; the catalog code is CK", () => {
    expect(planTopicCode({ footerTag: "TOP-MATH-CKG-U01", chapter: "1", subject: "MATH", classLevel: 0, catalog: new Set(["TOP-MATH-CK-01"]) })).toBe("TOP-MATH-CK-01");
  });
});

const empty: Form = { taught: "", hwMode: null, topics: [], hwDesc: "", timeDecl: "20", qCount: "" };
const s1: Session = { finished: true, objectiveBn: "পড়তে পারবে", homeworkBn: "পৃষ্ঠা ৫ পড়বে", homeworkMinutes: 10, topicCode: "TOP-BAN-C1-01" };
const s2: Session = { finished: true, objectiveBn: "লিখতে পারবে", homeworkBn: "পাঁচটি শব্দ লিখবে", homeworkMinutes: 15, topicCode: "TOP-BAN-C1-01" };

describe("filling the class note", () => {
  test("several sessions are joined; minutes add up, topics once", () => {
    expect(lib.planFill([s1, s2])).toEqual({
      taught: "পড়তে পারবে\nলিখতে পারবে",
      homework: "পৃষ্ঠা ৫ পড়বে\nপাঁচটি শব্দ লিখবে",
      minutes: 25,
      topics: ["TOP-BAN-C1-01"],
    });
    expect(lib.planFill([s1, { ...s2, homeworkMinutes: null }]).minutes).toBeNull();
  });
  test("a started (চলমান) session gives the objective, not the homework", () => {
    expect(lib.planFill([{ ...s1, finished: false }])).toEqual({ taught: "পড়তে পারবে", homework: "", minutes: null, topics: [] });
  });
  test("an untouched form follows the picked sessions, and goes back when they are removed", () => {
    const filled = lib.applyPlanFill(empty, lib.planFill([s1]), new Set(), true);
    expect(filled).toEqual({ taught: "পড়তে পারবে", hwMode: "DECLARE", topics: ["TOP-BAN-C1-01"], hwDesc: "পৃষ্ঠা ৫ পড়বে", timeDecl: "10", qCount: "" });
    expect(lib.applyPlanFill(filled, lib.planFill([]), new Set(), true)).toEqual(empty);
  });
  test("what the teacher changed is never overwritten", () => {
    const form: Form = { ...empty, taught: "আমার লেখা", hwDesc: "", hwMode: "NIL" };
    const out = lib.applyPlanFill(form, lib.planFill([s1]), new Set<keyof Form>(["taught", "hwDesc", "hwMode"]), true);
    expect(out).toEqual(form);
  });
  test("a day that already has its homework answer keeps it", () => {
    const form: Form = { ...empty, hwMode: "NIL" };
    expect(lib.applyPlanFill(form, lib.planFill([s1]), new Set(), false)).toEqual({ ...form, taught: "পড়তে পারবে" });
  });
  test("bring again: replaces from the plan, never blanks what the plan does not give", () => {
    const mine: Form = { taught: "আমার", hwMode: "DECLARE", topics: ["X"], hwDesc: "আমার কাজ", timeDecl: "5", qCount: "" };
    expect(lib.refillFromPlan(mine, lib.planFill([{ ...s1, finished: false }]))).toEqual({ ...mine, taught: "পড়তে পারবে" });
    expect(lib.refillFromPlan(mine, lib.planFill([s1])).hwDesc).toBe("পৃষ্ঠা ৫ পড়বে");
  });
});

describe("edited homework stays the teacher's", () => {
  test.each(["hwMode", "hwDesc", "topics", "timeDecl", "qCount"] as const)("after editing %s, later session ticks leave the whole homework block alone", (field) => {
    const touched = new Set<keyof Form>();
    const filled = lib.applyPlanFill(empty, lib.planFill([s1]), touched, true);
    lib.touch(touched, field);
    expect(touched.has("hwMode")).toBe(true);
    const { taught: _t, ...homework } = filled;
    for (const sessions of [[s1, s2], [{ ...s1, finished: false }], [], [s2]]) {
      const after = lib.applyPlanFill(filled, lib.planFill(sessions), touched, true);
      expect(after).toMatchObject(homework);
    }
  });
  test("bring again clears the old count, and asks when নেই was chosen", () => {
    const fill = lib.planFill([s1]);
    const nil: Form = { ...empty, hwMode: "NIL", qCount: "7" };
    expect(lib.refillReplacesTyped(nil, fill, new Set<keyof Form>(["hwMode"]))).toBe(true);
    expect(lib.refillReplacesTyped(nil, lib.planFill([{ ...s1, finished: false }]), new Set<keyof Form>(["hwMode"]))).toBe(false);
    expect(lib.refillFromPlan(nil, fill).qCount).toBe("");
    expect(lib.refilledFields(fill)).toContain("qCount");
    // Homework not restored (the day has its answer): the count stays.
    expect(lib.refillFromPlan(nil, { ...fill, homework: "" })).toEqual({ ...nil, taught: fill.taught });
  });
  test("bring again asks only when typed text would be replaced, and releases only what it replaced", () => {
    const fill = lib.planFill([s1]);
    const mine: Form = { ...empty, hwMode: "DECLARE", hwDesc: "আমার কাজ" };
    expect(lib.refillReplacesTyped(mine, fill, new Set<keyof Form>(["hwDesc"]))).toBe(true);
    expect(lib.refillReplacesTyped(mine, fill, new Set())).toBe(false);
    expect(lib.refillReplacesTyped(mine, lib.planFill([{ ...s1, finished: false }]), new Set<keyof Form>(["hwDesc"]))).toBe(false);
    expect(lib.refilledFields(lib.planFill([{ ...s1, finished: false }]))).toEqual(["taught"]);
  });
});

const declared: Item = { topTags: ["TOP-BAN-C1-02"], description: "প্রথম পিরিয়ডের কাজ", qCount: 4, timeDecl: 30 };

describe("a second period never writes over the day's homework", () => {
  test("card 2 was filled from the plan; card 1 publishes: the untouched fields take the declared item", () => {
    const filled = lib.applyPlanFill(empty, lib.planFill([s2]), new Set(), true);
    const seeded = lib.seedFromDay(filled, new Set(), declared, false);
    expect(seeded).toEqual({ ...filled, hwMode: "DECLARE", topics: declared.topTags, hwDesc: declared.description, timeDecl: "30", qCount: "4" });
    expect(lib.replacedHomework(declared, seeded.hwDesc)).toBeNull();
    // A later change of sessions leaves it alone (the day is no longer free).
    expect(lib.applyPlanFill(seeded, lib.planFill([s1]), new Set(), false).hwDesc).toBe(declared.description);
  });
  test("card 2's own typed text is kept, and the sheet is told what it replaces", () => {
    const touched = new Set<keyof Form>();
    lib.touch(touched, "hwDesc");
    const seeded = lib.seedFromDay({ ...empty, hwMode: "DECLARE", hwDesc: "আমার কাজ" }, touched, declared, false);
    expect(seeded).toMatchObject({ hwDesc: "আমার কাজ", topics: declared.topTags, qCount: "4" });
    expect(lib.replacedHomework(declared, seeded.hwDesc)).toBe(declared.description);
  });
  test("a 'no homework' declaration settles an untouched card", () => {
    const filled = lib.applyPlanFill(empty, lib.planFill([s1]), new Set(), true);
    expect(lib.seedFromDay(filled, new Set(), null, true).hwMode).toBe("NIL");
    expect(lib.seedFromDay(filled, new Set<keyof Form>(["hwMode"]), null, true).hwMode).toBe("DECLARE");
  });
});

describe("R3: the count is optional only while the plan's text is there", () => {
  const plan = "পৃষ্ঠা ৫ থেকে দশটি শব্দ লিখবে।";
  test.each(["পৃষ্ঠা ৫ থেকে পাঁচটি শব্দ লিখবে।", "দশটি শব্দ লিখবে", `${plan} সাথে ছবি আঁকবে।`, "পৃষ্ঠা ৫ থেকে শব্দ"])("small edit: %s", (text) => {
    expect(lib.keepsPlanText(plan, text)).toBe(true);
  });
  test.each(["অনুশীলনী ২ করবে", "", "শব্দ মুখস্থ করবে", "লিখবে শব্দ থেকে ৫"])("replaced: %s", (text) => {
    expect(lib.keepsPlanText(plan, text)).toBe(false);
  });
  test("a shared ending is not enough", () => {
    expect(lib.keepsPlanText("বইয়ের গল্পটি পড়ে পাঁচটি নতুন শব্দ খাতায় লিখবে", "অনুশীলনী ২ খাতায় লিখবে।")).toBe(false);
  });
});

describe("the homework's own files", () => {
  test("an untouched picker never overwrites files the card did not load", () => {
    expect(lib.sendsHomeworkFiles(false, true, { attachmentIds: ["a"] })).toBe(false);
    expect(lib.sendsHomeworkFiles(false, false, null)).toBe(false);
    expect(lib.sendsHomeworkFiles(false, true, null)).toBe(true);
    expect(lib.sendsHomeworkFiles(false, true, { attachmentIds: [] })).toBe(true);
    expect(lib.sendsHomeworkFiles(true, true, { attachmentIds: ["a"] })).toBe(true);
  });
});

describe("lines addressed to the teacher (R1)", () => {
  test.each(["শিক্ষক অভিভাবকের সই দেখবেন।", "খাতা দেখে নিন।", "পরদিন খাতা জমা নিন ও দেখুন।"])("marked: %s", (line) => {
    expect(lib.teacherLines(line)).toEqual([line]);
  });
  test("a guardian's checking line, or শিক্ষক as the object, is not", () => {
    expect(lib.teacherLines("অভিভাবক খাতা দেখে নিন। শিক্ষকের দেওয়া গল্পটি পড়বে।")).toEqual([]);
  });
  test("আপনি wins over অভিভাবক; polite verb endings are marked", () => {
    expect(lib.teacherLines("আপনি অভিভাবকের সই দেখে নেবেন।")).toEqual(["আপনি অভিভাবকের সই দেখে নেবেন।"]);
    expect(lib.teacherLines("পরদিন খাতা দেখবেন।")).toEqual(["পরদিন খাতা দেখবেন।"]);
    expect(lib.teacherLines("অভিভাবক খাতা দেখবেন।")).toEqual([]);
  });
  test("marks them, one sentence each", () => {
    expect(lib.teacherLines("পৃষ্ঠা ৫ পড়বে। আপনি পেনসিলে দাগ দিয়ে দেবেন। আপনার কাছে জমা দেবে। শিক্ষক পরদিন দেখবেন।")).toEqual([
      "আপনি পেনসিলে দাগ দিয়ে দেবেন।",
      "আপনার কাছে জমা দেবে।",
      "শিক্ষক পরদিন দেখবেন।",
    ]);
    expect(lib.teacherLines("অভিভাবককে জানিয়ে দেবেন")).toEqual(["অভিভাবককে জানিয়ে দেবেন"]);
  });
  test("a line for the guardian is not marked", () => {
    expect(lib.teacherLines("অভিভাবক পাশে বসে সই করে দেবেন। শিশু নিজে পড়বে।")).toEqual([]);
    expect(lib.teacherLines("শিক্ষার্থী শিক্ষককে দেখাবে।")).toEqual([]);
  });
});

describe("a grown-up at home as the doer (R1)", () => {
  test.each([
    "রং চেনার খেলাটি একজন বড়কে দেখাবে; বড় টিক দেবেন।",
    "বাড়ির একজন বড় গল্পটি শুনবেন।",
    "বাড়ির একজন কয়েকটি শব্দ বলবেন।",
    "বড়ো কেউ কাঁচি ধরবেন।",
    "বাড়ির বড়োরা শুনবেন।",
    "মা বা বাবা খাতায় সই করবেন।",
    "মা-বাবা তিনটি ফলের নাম বলবেন।",
    "দাদি একটি ছড়া শোনাবেন।",
    "তিনি শুনে টিক দেবেন।",
    "আপনি শুধু পাশে বসে দেখবেন।",
  ])("not marked: %s", (line) => {
    expect(lib.teacherLines(line)).toEqual([]);
  });
  test.each([
    "বোর্ডে বড় করে লিখবেন।",
    "বড় অক্ষরে নাম লিখে দেবেন।",
    "ছোট থেকে বড় সাজিয়ে দেখাবেন।",
    "মাকে জানিয়ে দেবেন।",
    "মা-বাবার সই দেখবেন।",
    "বাড়ির একজনকে বলতে দেবেন।",
    "নানা রকম ছবি দেখাবেন।",
    "শিক্ষক মা-বাবাকে ডাকবেন।",
  ])("marked: %s", (line) => {
    expect(lib.teacherLines(line)).toEqual([line]);
  });
  test("both in one text: only the teacher's lines", () => {
    expect(lib.teacherLines("বড় টিক দেবেন। পরদিন ক্লাসে দেখবেন। মা শুনবেন; শিক্ষক খাতা দেখবেন।")).toEqual([
      "পরদিন ক্লাসে দেখবেন।",
      "শিক্ষক খাতা দেখবেন।",
    ]);
  });
});

describe("question count not given (R3)", () => {
  test("still counts as homework; only a stated 0 is zeroed", () => {
    expect([undefined, null, 3, 0].map(hasQuestions)).toEqual([true, true, true, false]);
  });
});

describe("planHomeworkHints", () => {
  it("speaks only for finished sessions", () => {
    const pick = { ...s1, homeworkNeedsPick: true, homeworkBn: null };
    expect(lib.planHomeworkHints([s1, pick])).toEqual({ pick: true, none: false });
    expect(lib.planHomeworkHints([{ ...s1, homeworkBn: null }])).toEqual({ pick: false, none: true });
    expect(lib.planHomeworkHints([{ ...pick, finished: false }])).toEqual({ pick: false, none: false });
  });
});
