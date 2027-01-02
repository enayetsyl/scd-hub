/** Bank numbers in a homework text → the questions from the same plan's bank. All sample texts are made up. */
import { guardianHomeworkText } from "../modules/lesson-progress/planHomework";
import { bankLineHash, bankQuestion, planHomeworkText, planSourceHash, type GuardianQuestions } from "../modules/lesson-progress/planBankHomework";

const bank = (items: string[], heading = "বাড়তি অনুশীলন — প্রশ্নভান্ডার (উত্তর শুধু আপনার জন্য)") => [{ heading, items }];
const BANK = bank([
  "১. আকাশের রং কী? — উত্তর: নীল",
  "২. পানি কোথা থেকে আসে? — বৃষ্টি থেকে।",
  "৩. সত্য না মিথ্যা — মাছ পানিতে থাকে। (উত্তর: সত্য)",
  "৪. টিক দাও: গাছের রং? ক) সবুজ খ) লাল উত্তর: ক) সবুজ",
  "৫. Write the plural of cat. Answer: cats",
  "১১. নদী কাকে বলে? — উত্তর: বড় জলধারা",
]);
const limit = "সব মিলিয়ে আট বাক্যের বেশি নয়।";
const run = (text: string, banks = BANK) => planHomeworkText(text, banks);

describe("bankQuestion", () => {
  it("cuts the answer in each recognised form", () => {
    expect(bankQuestion("১. আকাশের রং কী? — উত্তর: নীল")).toBe("আকাশের রং কী?");
    expect(bankQuestion("২. পানি কোথা থেকে আসে? — বৃষ্টি থেকে।")).toBe("পানি কোথা থেকে আসে?");
    expect(bankQuestion("৩. সত্য না মিথ্যা — মাছ পানিতে থাকে। (উত্তর: সত্য)")).toBe("সত্য না মিথ্যা — মাছ পানিতে থাকে।");
    expect(bankQuestion("৪. টিক দাও: গাছের রং? ক) সবুজ খ) লাল উত্তর: ক) সবুজ")).toBe("টিক দাও: গাছের রং? ক) সবুজ খ) লাল");
    expect(bankQuestion("5. Write the plural of cat. Answer: cats")).toBe("Write the plural of cat.");
    expect(bankQuestion("8. Write the full answer: Who reads? — Rima reads.")).toBe("Write the full answer: Who reads?");
    expect(bankQuestion("6. Last sound of 'sun'? (n / s) — n")).toBe("Last sound of 'sun'? (n / s)");
    expect(bankQuestion("৭. [সত্য/মিথ্যা] মাছ উড়ে। (সত্য / মিথ্যা) (উত্তর: মিথ্যা)")).toBe("[সত্য/মিথ্যা] মাছ উড়ে। (সত্য / মিথ্যা)");
  });

  it("drops a type label in front of a question", () => {
    expect(bankQuestion("১. (জ্ঞান-যাচাই): আকাশের রং কী? — উত্তর: নীল")).toBe("আকাশের রং কী?");
    expect(bankQuestion("৩. ঠিক না ভুল (জ্ঞান-যাচাই): মাছ উড়ে। — ভুল")).toBe("ঠিক না ভুল: মাছ উড়ে।");
    expect(bankQuestion("২. The sky is ___ . (a / the) — the")).toBe("The sky is ___ . (a / the)");
  });

  it.each([
    ["no answer marker", "১. নিজের নাম লেখো"],
    ["a dash inside the question only", "১. সত্য না মিথ্যা — মাছ উড়ে"],
    ["two markers", "১. রং কী? উত্তর: নীল। ফল কী? উত্তর: আম"],
    ["a second dash after the answer", "১. রং কী? — নীল — আকাশের মতো"],
    ["a marking bracket", "১. ঘর নিয়ে লেখো। (পাঁচটি কথা) উত্তর: নিজের"],
    ["marking points", "১. ঘর নিয়ে লেখো। পয়েন্ট: ঘর ছোট। — নিজের"],
    ["an example answer", "১. একটি ফল বলো যেমন আম। উত্তর: নিজের"],
    ["a teacher note", "১. পড়ো, শিক্ষক শুনবেন। উত্তর: নিজের"],
    ["the working before the answer", "১. যোগফল কত? — কাজ: ২ আর ৩। উত্তর: ৫"],
    ["a reference to a list", "১. কোন কিতাব? — তালিকা ২-এর শেষ জোড়া — উত্তর: যাবূর"],
    ["a ticked option", "১. কোনটি ফল? ক) আম ✓ খ) ইট উত্তর: ক"],
    ["the answer before the marker after a dash", "১. আকাশের রং কী? — নীল (উত্তর: নীল)"],
    ["the answer after the question mark", "১. 2 + 3 কত? 5 — উত্তর: 5"],
    ["a Bangla answer before the dash", "১. আকাশের রং কী? নীল। — বই থেকে"],
    ["an English answer before the dash", "১. Who reads? Rima reads. — Rima"],
    ["উ:", "১. আকাশের রং কী? উ: নীল। — বই"],
    ["সমাধান:", "১. রং বলো। সমাধান: নীল। — বই"],
    ["Ans.", "১. Name a pet. Ans. cat. — home"],
    ["সঠিক:", "১. রং বলো। সঠিক: নীল। — বই"],
    ["মূল্যায়ন", "১. আকাশের রং কী? মূল্যায়ন: নীল বললে পূর্ণ। উত্তর: নীল"],
    ["options followed by the answer", "১. রং কী? ক) নীল খ) লাল — ক (উত্তর: ক)"],
    ["a choice already printed in the question", "১. Two windows: window or windows? (windows / window) — windows"],
  ])("refuses %s", (_name, line) => {
    expect(bankQuestion(line)).toBeNull();
  });
});

describe("planHomeworkText", () => {
  it("writes in a range, keeping the condition and the limit", () => {
    const r = run(`বাকি না থাকলে প্রশ্নভান্ডারের ১–৩ নম্বর খাতায় লিখবে। ${limit}`);
    expect(r).toEqual({
      needsPick: false,
      text: `বাকি না থাকলে নিচের প্রশ্নগুলো খাতায় লিখবে। ${limit}\nপ্রশ্ন:\n• আকাশের রং কী?\n• পানি কোথা থেকে আসে?\n• সত্য না মিথ্যা — মাছ পানিতে থাকে।`,
    });
  });

  it("takes a list, a থেকে range and Latin digits", () => {
    const list = run("প্রশ্নভান্ডারের ১ ও ৪ নম্বর প্রশ্নের উত্তর লিখবে।");
    expect(list.text).toBe("নিচের প্রশ্নগুলোর উত্তর লিখবে।\nপ্রশ্ন:\n• আকাশের রং কী?\n• টিক দাও: গাছের রং? ক) সবুজ খ) লাল");
    expect(run("প্রশ্নভান্ডারের ১ থেকে ২ নম্বর লিখবে।").text).toContain("• পানি কোথা থেকে আসে?");
    expect(run("প্রশ্নভান্ডারের 5 নম্বর লিখবে।").text).toBe("নিচের প্রশ্নটি লিখবে।\nপ্রশ্ন:\n• Write the plural of cat.");
  });

  it("treats a follow-on without the bank's name as the same reference", () => {
    const r = run("আগে মুখে বলবে; তারপর প্রশ্নভান্ডারের ১–২ নম্বরের প্রশ্ন, খাতায়; আর ১১ নম্বর সংক্ষিপ্ত প্রশ্ন দুই বাক্যে।");
    expect(r.needsPick).toBe(false);
    expect(r.text).toContain("নিচের প্রথম তালিকার প্রশ্নগুলো, খাতায়; আর নিচের দ্বিতীয় তালিকার সংক্ষিপ্ত প্রশ্নটি দুই বাক্যে।");
    expect(r.text).toContain("দ্বিতীয় তালিকা:\n• নদী কাকে বলে?");
    expect(r.text).not.toMatch(/[০-৯0-9]/);
  });

  it.each([
    ["a missing number", "প্রশ্নভান্ডারের ১ ও ৯ নম্বর লিখবে।", BANK],
    ["a number found twice", "প্রশ্নভান্ডারের ১ নম্বর লিখবে।", [...BANK, ...bank(["১. আরেক প্রশ্ন? উত্তর: হ্যাঁ"])]],
    ["a line with no marker", "প্রশ্নভান্ডারের ৭ নম্বর লিখবে।", bank(["৭. নিজের নাম লেখো"])],
    ["a number outside any bank block", "প্রশ্নভান্ডারের ১ নম্বর লিখবে।", bank(["১. রং কী? উত্তর: নীল"], "সাধারণ ভুল")],
    ["no numbers", "প্রশ্নভান্ডার থেকে দুটি প্রশ্ন লিখবে।", BANK],
    ["another lesson's bank", "আগের পাঠের প্রশ্নভান্ডারের ১ নম্বর লিখবে।", BANK],
    ["a stray number left over", "প্রশ্নভান্ডারের ১ নম্বর লিখবে; পরের রাতে ২–৩।", BANK],
  ])("flags %s and keeps the old text", (_name, sentence, banks) => {
    const text = `আজকের পাঠ পড়বে। ${sentence}`;
    expect(planHomeworkText(text, banks)).toEqual({ text: guardianHomeworkText(text), needsPick: true });
    expect(guardianHomeworkText(text)).not.toMatch(/ভান্ডার/);
  });

  it("keeps the limit while another task is left, and never puts the flag in the text", () => {
    const text = `আজকের পাঠ পড়বে। বাকি না থাকলে প্রশ্নভান্ডারের ৯ নম্বর; ${limit} খাতা আনবে।`;
    const r = run(text);
    expect(r).toEqual({ text: guardianHomeworkText(text), needsPick: true });
    expect(r.text).toContain("সব মিলিয়ে আট বাক্যের বেশি নয়");
  });

  it.each([
    ["a condition in a bracket", "প্রশ্নভান্ডারের (সময় থাকলে) ১ নম্বর লিখবে।"],
    ["a শুধু bracket", "প্রশ্নভান্ডারের (শুধু যারা পারে) ১ নম্বর লিখবে।"],
    ["বাকি before the numbers", "প্রশ্নভান্ডারের বাকি ১ নম্বর লিখবে।"],
    ["the previous day's bank", "আগের দিনের প্রশ্নভান্ডারের ১ নম্বর লিখবে।"],
    ["a session's bank", "ওই সেশনের প্রশ্নভান্ডারের ১ নম্বর লিখবে।"],
    ["a class's bank", "আগে পড়া ক্লাসের প্রশ্নভান্ডারের ১ নম্বর লিখবে।"],
    ["yesterday's bank", "গতকালের প্রশ্নভান্ডারের ১ নম্বর লিখবে।"],
    ["an earlier chapter's bank", "আগের অধ্যায়ের (৩) প্রশ্নভান্ডারের ১ নম্বর লিখবে।"],
    ["a number that may be the book's", "প্রশ্নভান্ডারের ১ নম্বর লিখবে; বইয়ের গল্প ও ৫ নম্বর প্রশ্ন পড়বে।"],
    ["an unexplained number before the reference", "১১ নম্বর পড়বে। প্রশ্নভান্ডারের ১ নম্বর লিখবে।"],
    ["a number of the same task left out", "প্রশ্নভান্ডারের ১–২ নম্বর ভাঙবে; ৪ ও ৫ নম্বর দুটি প্রশ্নের উত্তর লিখবে।"],
    ["a number listed before the name", "৪ ও প্রশ্নভান্ডারের ১ নম্বর লিখবে।"],
  ])("flags %s", (_name, text) => {
    expect(run(text)).toEqual({ text: guardianHomeworkText(text), needsPick: true });
  });

  it("takes today's own bank", () => {
    expect(run("আজকের ক্লাসের প্রশ্নভান্ডারের ১ নম্বর লিখবে।").needsPick).toBe(false);
    expect(run("এই অধ্যায়ের প্রশ্নভান্ডারের ১ নম্বর লিখবে।").needsPick).toBe(false);
  });

  it("leaves exercise numbers of the book alone", () => {
    const r = run("ক্লাসে যা বাকি: C-র ৩ ও ৫ নম্বর; বাকি না থাকলে প্রশ্নভান্ডারের ১ নম্বর; তারপর E-র ১–৪ লিখবে।");
    expect(r.needsPick).toBe(false);
    expect(r.text).toContain("C-র ৩ ও ৫ নম্বর; বাকি না থাকলে নিচের প্রশ্নটি; তারপর E-র ১–৪ লিখবে।");
  });

  it("does not flag a text without a lost bank task", () => {
    expect(run("আজকের পাঠ পড়বে।")).toEqual({ text: "আজকের পাঠ পড়বে।", needsPick: false });
    expect(run("প্রশ্নভান্ডারের ১ নম্বরের মতো তিনটি বাক্য লিখবে।")).toEqual({ text: "তিনটি বাক্য লিখবে।", needsPick: false });
    expect(run("শব্দভান্ডার থেকে দুটি শব্দ লিখবে।").needsPick).toBe(false);
  });
});

describe("reviewed guardian questions", () => {
  const lines = ["১. রঙের নাম বলো। (শিক্ষক দেখবেন)", "২. আকাশের রং কী? — উত্তর: নীল", "৩. নিজের নাম লেখো"];
  const banks = bank(lines);
  const ready = (...nums: number[]): GuardianQuestions => ({
    status: "READY",
    questions: Object.fromEntries(nums.map((n) => [String(n), { text: `যাচাই করা প্রশ্ন ${n}`, lineHash: bankLineHash(lines[n - 1]) }])),
  });
  const text = "প্রশ্নভান্ডারের ১–২ নম্বর লিখবে।";

  it("are used first, also for lines the rules cannot cut", () => {
    expect(planHomeworkText(text, banks)).toEqual({ text: null, needsPick: true });
    expect(planHomeworkText(text, banks, ready(1, 2))).toEqual({
      text: "নিচের প্রশ্নগুলো লিখবে।\nপ্রশ্ন:\n• যাচাই করা প্রশ্ন 1\n• যাচাই করা প্রশ্ন 2",
      needsPick: false,
    });
  });

  it("leave the present rules in place unless they cover every number", () => {
    const two = "প্রশ্নভান্ডারের ২ নম্বর লিখবে।";
    expect(planHomeworkText(two, banks, ready(1)).text).toBe("নিচের প্রশ্নটি লিখবে।\nপ্রশ্ন:\n• আকাশের রং কী?");
    expect(planHomeworkText(text, banks, ready(1))).toEqual({ text: null, needsPick: true });
  });

  it("are ignored once their bank line changed", () => {
    const changed = bank(["১. ফলের নাম বলো। (শিক্ষক দেখবেন)", ...lines.slice(1)]);
    expect(planHomeworkText(text, changed, ready(1, 2))).toEqual({ text: null, needsPick: true });
  });

  it("TEACHER forces the flag, until the homework or the bank is corrected", () => {
    const hw = "গল্পটি পড়বে। প্রশ্নভান্ডারের ২ নম্বর লিখবে।";
    const teacher: GuardianQuestions = { status: "TEACHER", sourceHash: planSourceHash(hw, banks) };
    expect(planHomeworkText(hw, banks, teacher)).toEqual({ text: "গল্পটি পড়বে।", needsPick: true });
    expect(planHomeworkText(`${hw} নাম লিখবে।`, banks, teacher).needsPick).toBe(false);
    expect(planHomeworkText(hw, bank([lines[0], "২. আকাশ কেমন? — উত্তর: নীল", lines[2]]), teacher).needsPick).toBe(false);
  });
});
