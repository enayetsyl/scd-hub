/**
 * AL-5 (docs/prd-academic-loop-2027.md §5 B): the pure logic behind the 2027 homework screens —
 * the level words (AC-B18), the question picker's reducer + running minutes (B1/B2, AC-B16, R26),
 * the tick-wrong grid's cell cycle (B7, AC-B4) and the "no result word" rule (AC-B12, R35).
 *
 * The app workspace has no test runner, so the pure modules `app/src/lib/marksDisplay.ts`,
 * `homeworkPicker.ts` and `homeworkGrid.ts` are required from here (the `giftGrouping.test.ts` posture).
 */
import { readFileSync } from "fs";
import path from "path";

interface PickerItem { key: string; origin: "BANK" | "TEACHER"; qid: string | null; textBn: string; loCode: string; marks: number; repeat: boolean }
interface FreeLine { kind: string; textBn: string; estMinutes: number }
interface PickerState { items: PickerItem[]; freeLines: FreeLine[]; seq: number; carry?: FreeLine | null }
interface Candidate { qid: string; textBn: string; loCodes: string[]; marks: number; repeat?: boolean }
type Action =
  | { type: "load"; items: PickerItem[]; freeLines: FreeLine[] }
  | { type: "swap"; key: string; candidate: Candidate }
  | { type: "remove"; key: string }
  | { type: "addBank"; candidate: Candidate; loCode: string }
  | { type: "addOwn"; textBn: string; marks: number }
  | { type: "addFreeLine"; line: FreeLine }
  | { type: "removeFreeLine"; index: number }
  | { type: "ownText"; line: FreeLine | null }
  | { type: "editText"; text: string }
  | { type: "merge"; items: PickerItem[]; freeLines: FreeLine[] };

const picker = require("../../../app/src/lib/homeworkPicker") as {
  emptyPicker: (carry?: FreeLine | null, saved?: string | null) => PickerState;
  ownTextLine: (description: string | null, timeDecl: number) => FreeLine | null;
  sameAsDescription: (lineText: string, description: string | null | undefined) => boolean;
  pickerReducer: (s: PickerState, a: Action) => PickerState;
  totalMarks: (items: PickerItem[]) => number;
  estMinutes: (s: Pick<PickerState, "items" | "freeLines">, rate: number) => number;
  nextCandidate: (pool: Candidate[], items: PickerItem[], item: PickerItem) => Candidate | null;
  addableCandidates: (pool: Candidate[], items: PickerItem[], filter?: string) => Candidate[];
  saveArgs: (s: PickerState) => { selectedQids: string[]; teacherItems: { textBn: string; marks: number }[]; freeLines: FreeLine[] };
  draftToPicker: (items: { origin: string; qid: string | null; textBn: string | null; loCode: string; marks: number; fromBook?: boolean; repeat?: boolean }[], rate: number) => PickerState;
};

interface DayItem { itemId: string; subject: string; status: string; declaredBy?: string | null; [k: string]: unknown }
const dayHw = require("../../../app/src/lib/homeworkDayItem") as {
  dayHomeworkFor: (items: DayItem[] | undefined | null, subject: string | null) => DayItem | null;
  editItemParam: (it: Record<string, unknown>) => Record<string, unknown>;
  dayNoticeKey: (it: DayItem, canOpen: boolean) => string;
  mayEditDayHomework: (it: DayItem, dayState: string | undefined, who: { userId?: string; declare: boolean; editAll: boolean; supervisor: boolean }) => boolean;
};

type GridItemX = { itemNo: number; marks: number | null; rework: boolean; tags: string[] };
const grid = require("../../../app/src/lib/homeworkGrid") as {
  allowsHalf: (m: number) => boolean;
  cellState: (earned: number, max: number) => "FULL" | "HALF" | "ZERO" | "CUSTOM";
  nextEarned: (earned: number, max: number) => number;
  earnedOf: (items: GridItemX[], itemNo: number, max: number) => number;
  tapCell: (items: GridItemX[], itemNo: number, max: number) => GridItemX[];
  childTotal: (items: GridItemX[], paperItems: { itemNo: number; marks: number }[]) => { earned: number; available: number };
  cellLabel: (earned: number, max: number, num: (n: number | string) => string) => string;
  toggleNotDone: (n: number[], i: number) => number[];
  rowEditable: (defaultStatus: string, resultStatus: string | null, hasRecord: boolean) => boolean;
  printedLabels: (items: { stimulusRef?: string | null }[], num: (n: number | string) => string) => string[];
  byStudentId: <T extends { schoolId?: string | null; name: string }>(rows: T[]) => T[];
};

const marks = require("../../../app/src/lib/marksDisplay") as {
  toBnDigits: (n: number | string) => string;
  fmtMarks: (n: number) => string;
  marksPercent: (e: number | null | undefined, a: number | null | undefined) => number | null;
  marksLine: (e: number | null | undefined, a: number | null | undefined, num?: (n: number | string) => string) => string | null;
  marksLevelLabel: (pct: number, lang?: "bn" | "en") => string;
  guardianMarksLine: (e: number | null | undefined, a: number | null | undefined, num?: (n: number | string) => string, lang?: "bn" | "en") => string | null;
};

const bank = (qid: string, lo = "LO1", m = 2): Candidate => ({ qid, textBn: `প্রশ্ন ${qid}`, loCodes: [lo], marks: m });
const item = (qid: string, lo = "LO1", m = 2, repeat = false): PickerItem => ({ key: qid, origin: "BANK", qid, textBn: `প্রশ্ন ${qid}`, loCode: lo, marks: m, repeat });

describe("level words (AC-B18, R32)", () => {
  it("9/10 খুব ভালো · 7/10 ভালো · 5/10 মোটামুটি · 4/10 আরও অনুশীলন দরকার", () => {
    expect(marks.marksLevelLabel(90)).toBe("খুব ভালো");
    expect(marks.marksLevelLabel(70)).toBe("ভালো");
    expect(marks.marksLevelLabel(50)).toBe("মোটামুটি");
    expect(marks.marksLevelLabel(40)).toBe("আরও অনুশীলন দরকার");
    expect(marks.marksLevelLabel(100)).toBe("খুব ভালো");
    expect(marks.marksLevelLabel(89.4)).toBe("ভালো");
    expect(marks.marksLevelLabel(0)).toBe("আরও অনুশীলন দরকার");
  });

  it("the thresholds are the shared vocab's, not a copy", () => {
    const { MARKS_LEVEL_WORDS } = require("@scd/shared") as { MARKS_LEVEL_WORDS: readonly { minPct: number; bn: string }[] };
    for (const w of MARKS_LEVEL_WORDS) expect(marks.marksLevelLabel(w.minPct)).toBe(w.bn);
  });

  it("the guardian line is marks + a level word: ৮/১০ — ভালো", () => {
    expect(marks.guardianMarksLine(8, 10)).toBe("৮/১০ — ভালো");
    expect(marks.guardianMarksLine(9, 10)).toBe("৯/১০ — খুব ভালো");
    expect(marks.guardianMarksLine(4, 10)).toBe("৪/১০ — আরও অনুশীলন দরকার");
    expect(marks.guardianMarksLine(null, 10)).toBeNull();
    expect(marks.guardianMarksLine(3, 0)).toBeNull();
  });
});

describe("marks line (AC-B12): ৭/১০ · ৭০%", () => {
  it("whole and half marks", () => {
    expect(marks.marksLine(7, 10)).toBe("৭/১০ · ৭০%");
    expect(marks.marksLine(4.5, 10)).toBe("৪.৫/১০ · ৪৫%");
    expect(marks.marksLine(10, 10)).toBe("১০/১০ · ১০০%");
  });
  it("nothing without a total", () => {
    expect(marks.marksLine(undefined, 10)).toBeNull();
    expect(marks.marksLine(5, null)).toBeNull();
    expect(marks.marksLine(0, 0)).toBeNull();
  });
  it("takes the screen's own digit formatter", () => {
    expect(marks.marksLine(7, 10, String)).toBe("7/10 · 70%");
  });
});

describe("picker reducer (B1/B2, AC-B16)", () => {
  const loaded = (): PickerState => picker.pickerReducer(picker.emptyPicker(), { type: "load", items: [item("A"), item("B", "LO2", 1, true)], freeLines: [] });

  it("a draft loads: bank items, a repeat kept with its flag, a book exercise becomes a free line", () => {
    const s = picker.draftToPicker(
      [
        { origin: "BANK", qid: "Q1", textBn: "এক", loCode: "L1", marks: 2 },
        { origin: "BANK", qid: "Q2", textBn: "দুই", loCode: "L1", marks: 1, repeat: true },
        { origin: "TEACHER", qid: null, textBn: "বইয়ের অনুশীলনী: ৩", loCode: "L2", marks: 5, fromBook: true },
      ],
      1.8,
    );
    expect(s.items.map((i) => [i.qid, i.repeat])).toEqual([["Q1", false], ["Q2", true]]);
    expect(s.freeLines).toEqual([{ kind: "TEXTBOOK", textBn: "বইয়ের অনুশীলনী: ৩", estMinutes: 9 }]);
  });

  it("remove drops one item", () => {
    const s = picker.pickerReducer(loaded(), { type: "remove", key: "A" });
    expect(s.items.map((i) => i.key)).toEqual(["B"]);
  });

  it("swap replaces in place with the candidate, never one already on the sheet", () => {
    const s = picker.pickerReducer(loaded(), { type: "swap", key: "A", candidate: bank("C") });
    expect(s.items.map((i) => i.key)).toEqual(["C", "B"]);
    expect(s.items[0]!.repeat).toBe(false);
    expect(picker.pickerReducer(s, { type: "swap", key: "C", candidate: bank("B") })).toBe(s);
  });

  it("nextCandidate walks the objective's pool after the current one, skips the taken, wraps, and ends at null", () => {
    const pool = [bank("A"), bank("C"), bank("D"), bank("X", "LO9")];
    const s = loaded();
    expect(picker.nextCandidate(pool, s.items, s.items[0]!)?.qid).toBe("C");
    const s2 = picker.pickerReducer(s, { type: "swap", key: "A", candidate: bank("C") });
    expect(picker.nextCandidate(pool, s2.items, s2.items[0]!)?.qid).toBe("D");
    const s3 = picker.pickerReducer(s2, { type: "swap", key: "C", candidate: bank("D") });
    expect(picker.nextCandidate(pool, s3.items, s3.items[0]!)?.qid).toBe("A"); // wraps to the freed one
    expect(picker.nextCandidate([bank("A")], s.items, s.items[0]!)).toBeNull(); // only itself
    expect(picker.nextCandidate(pool, s.items, s.items[1]!)).toBeNull(); // LO2 has no other candidate
  });

  it("repeats are ranked last in the swap walk and in the add list, a swapped-in repeat keeps its \"আবার\" flag, and the add list filters by text", () => {
    const rep = { ...bank("R"), repeat: true };
    const pool = [rep, bank("C"), bank("D")];
    const s = loaded();
    expect(picker.nextCandidate(pool, s.items, s.items[0]!)?.qid).toBe("C"); // not the repeat, though it is first in the pool
    const swapped = picker.pickerReducer(s, { type: "swap", key: "A", candidate: rep });
    expect(swapped.items[0]!.repeat).toBe(true);
    expect(picker.addableCandidates(pool, s.items).map((c) => c.qid)).toEqual(["C", "D", "R"]);
    expect(picker.addableCandidates(pool, s.items, "d").map((c) => c.qid)).toEqual(["D"]);
    expect(picker.addableCandidates(pool, s.items, "zzz")).toEqual([]);
  });

  it("add from the bank skips duplicates; the addable list is the pool minus the sheet", () => {
    let s = picker.pickerReducer(loaded(), { type: "addBank", candidate: bank("C"), loCode: "LO1" });
    expect(s.items.map((i) => i.key)).toEqual(["A", "B", "C"]);
    expect(picker.pickerReducer(s, { type: "addBank", candidate: bank("C"), loCode: "LO1" })).toBe(s);
    expect(picker.addableCandidates([bank("A"), bank("D")], s.items).map((c) => c.qid)).toEqual(["D"]);
  });

  it("the teacher's own item needs text and marks in steps of 0.5", () => {
    const s0 = loaded();
    expect(picker.pickerReducer(s0, { type: "addOwn", textBn: "  ", marks: 2 })).toBe(s0);
    expect(picker.pickerReducer(s0, { type: "addOwn", textBn: "প্রশ্ন", marks: 0 })).toBe(s0);
    expect(picker.pickerReducer(s0, { type: "addOwn", textBn: "প্রশ্ন", marks: 1.3 })).toBe(s0);
    const s1 = picker.pickerReducer(s0, { type: "addOwn", textBn: " নিজের ", marks: 1.5 });
    expect(s1.items[2]).toMatchObject({ origin: "TEACHER", textBn: "নিজের", marks: 1.5, qid: null });
    const s2 = picker.pickerReducer(s1, { type: "addOwn", textBn: "আরেক", marks: 2 });
    expect(s2.items[3]!.key).not.toBe(s2.items[2]!.key);
  });

  it("free lines: a kind, a text, whole minutes 0..240", () => {
    const s0 = picker.emptyPicker();
    expect(picker.pickerReducer(s0, { type: "addFreeLine", line: { kind: "READING", textBn: "", estMinutes: 10 } })).toBe(s0);
    expect(picker.pickerReducer(s0, { type: "addFreeLine", line: { kind: "READING", textBn: "পাঠ ৩", estMinutes: 241 } })).toBe(s0);
    expect(picker.pickerReducer(s0, { type: "addFreeLine", line: { kind: "READING", textBn: "পাঠ ৩", estMinutes: 2.5 } })).toBe(s0);
    const s1 = picker.pickerReducer(s0, { type: "addFreeLine", line: { kind: "READING", textBn: "পাঠ ৩ পড়ে আসবে", estMinutes: 10 } });
    expect(s1.freeLines).toHaveLength(1);
    expect(picker.pickerReducer(s1, { type: "removeFreeLine", index: 0 }).freeLines).toEqual([]);
  });

  it("running total: marks × the policy rate + the free lines' minutes (R26, AC-B17)", () => {
    let s = picker.pickerReducer(picker.emptyPicker(), { type: "load", items: [item("A", "L", 4), item("B", "L", 6)], freeLines: [] });
    expect(picker.totalMarks(s.items)).toBe(10);
    expect(picker.estMinutes(s, 1.8)).toBe(18); // a 10-mark homework counts 18 minutes, not grid × 2
    s = picker.pickerReducer(s, { type: "addFreeLine", line: { kind: "HANDWRITING", textBn: "হাতের লেখা ১ পৃষ্ঠা", estMinutes: 7 } });
    expect(picker.estMinutes(s, 1.8)).toBe(25);
    expect(picker.estMinutes(s, 2)).toBe(27); // the rate is an input, never a constant here
    expect(picker.estMinutes(s, Number.NaN)).toBe(7);
    s = picker.pickerReducer(s, { type: "remove", key: "A" });
    expect(picker.totalMarks(s.items)).toBe(6);
    expect(picker.estMinutes(s, 1.8)).toBe(18); // 10.8 + 7 = 17.8 → 18
  });

  it("save sends selectedQids (bank), teacherItems (own) and freeLines", () => {
    let s = loaded();
    s = picker.pickerReducer(s, { type: "addOwn", textBn: "নিজের", marks: 2 });
    s = picker.pickerReducer(s, { type: "addFreeLine", line: { kind: "MEMORISE", textBn: "সূরা", estMinutes: 5 } });
    expect(picker.saveArgs(s)).toEqual({
      selectedQids: ["A", "B"],
      teacherItems: [{ textBn: "নিজের", marks: 2 }],
      freeLines: [{ kind: "MEMORISE", textBn: "সূরা", estMinutes: 5 }],
    });
  });
});

describe("R11: the description is written once on the homework form", () => {
  it("only the free line that repeats the description is named instead", () => {
    const line = picker.ownTextLine("  পৃষ্ঠা ৫ পড়বে। ", 15)!;
    expect(picker.sameAsDescription(line.textBn, "পৃষ্ঠা ৫ পড়বে।")).toBe(true);
    expect(picker.sameAsDescription("হাতের লেখা", "পৃষ্ঠা ৫ পড়বে।")).toBe(false);
    expect(picker.sameAsDescription("হাতের লেখা", undefined)).toBe(false);
  });
});

describe("tick-wrong grid cells (B7, AC-B4)", () => {
  it("the ½ step exists only where half the marks is a multiple of 0.5", () => {
    expect(grid.allowsHalf(1)).toBe(true);
    expect(grid.allowsHalf(2)).toBe(true);
    expect(grid.allowsHalf(3)).toBe(true);
    expect(grid.allowsHalf(1.5)).toBe(false);
    expect(grid.allowsHalf(2.5)).toBe(false);
    expect(grid.allowsHalf(0.5)).toBe(false);
  });

  it("a tap cycles full → ½ → 0 → full", () => {
    let e = 2;
    e = grid.nextEarned(e, 2);
    expect(e).toBe(1);
    expect(grid.cellState(e, 2)).toBe("HALF");
    e = grid.nextEarned(e, 2);
    expect(e).toBe(0);
    e = grid.nextEarned(e, 2);
    expect(e).toBe(2);
  });

  it("a question that cannot be halved goes full → 0 → full", () => {
    expect(grid.nextEarned(1.5, 1.5)).toBe(0);
    expect(grid.nextEarned(0, 1.5)).toBe(1.5);
  });

  it("a stored odd value (3 of 5) shows as CUSTOM and a tap resets it to full", () => {
    expect(grid.cellState(3, 5)).toBe("CUSTOM");
    expect(grid.nextEarned(3, 5)).toBe(5);
  });

  it("only exceptions are kept: a tap to ½ adds a row, three taps drop it again", () => {
    let items: GridItemX[] = [];
    items = grid.tapCell(items, 3, 2);
    expect(items).toEqual([{ itemNo: 3, marks: 1, rework: false, tags: [] }]);
    items = grid.tapCell(items, 3, 2);
    expect(items[0]!.marks).toBe(0);
    items = grid.tapCell(items, 3, 2);
    expect(items).toEqual([]);
  });

  it("a tap keeps the item's re-work flag and tags (the entry screen's) and keeps their row at full marks", () => {
    const items: GridItemX[] = [{ itemNo: 1, marks: 0, rework: true, tags: ["T1"] }];
    const back = grid.tapCell(items, 1, 2); // 0 → full (null marks)
    expect(back).toEqual([{ itemNo: 1, marks: null, rework: true, tags: ["T1"] }]);
  });

  it("a child's total: 28 children style — one ½ of 2 on item 3 = 9 of 10", () => {
    const paper = [{ itemNo: 1, marks: 2 }, { itemNo: 2, marks: 2 }, { itemNo: 3, marks: 2 }, { itemNo: 4, marks: 2 }, { itemNo: 5, marks: 2 }];
    const tapped = grid.tapCell([], 3, 2);
    expect(grid.childTotal(tapped, paper)).toEqual({ earned: 9, available: 10 });
    expect(marks.marksLine(9, 10)).toBe("৯/১০ · ৯০%");
    expect(grid.childTotal([], paper)).toEqual({ earned: 10, available: 10 });
  });

  it("a free-line 'হয়নি' tick toggles, sorted, no duplicates", () => {
    expect(grid.toggleNotDone([], 1)).toEqual([1]);
    expect(grid.toggleNotDone([1], 0)).toEqual([0, 1]);
    expect(grid.toggleNotDone([0, 1], 0)).toEqual([1]);
  });

  it("an absent child, one who did not hand in, or one with no record is not editable (AC-B9)", () => {
    expect(grid.rowEditable("PRESENT", null, true)).toBe(true);
    expect(grid.rowEditable("ABSENT", null, true)).toBe(false);
    expect(grid.rowEditable("NOT_SUBMITTED", null, true)).toBe(false);
    expect(grid.rowEditable("PRESENT", null, false)).toBe(false);
    expect(grid.rowEditable("PRESENT", "ABSENT", true)).toBe(false);
    expect(grid.rowEditable("ABSENT", "PRESENT", true)).toBe(true);
  });

  it("rows are in student-ID order, numeric-aware, no ID last — never by roll number", () => {
    const rows = [
      { schoolId: "0103", name: "গ" },
      { schoolId: "0059", name: "ক" },
      { schoolId: null, name: "অ" },
      { schoolId: "0100", name: "খ" },
    ];
    expect(grid.byStudentId(rows).map((r) => r.name)).toEqual(["ক", "খ", "গ", "অ"]);
  });

  it("question numbers are printed as on the sheet (ক/খ parts share a number)", () => {
    expect(grid.printedLabels([{}, { stimulusRef: "S1" }, { stimulusRef: "S1" }, {}], String)).toEqual(["1", "2(ক)", "2(খ)", "3"]);
  });
});

describe("no CORRECT / PARTIAL / WRONG word next to marks (AC-B12, R35)", () => {
  const read = (rel: string) => readFileSync(path.resolve(__dirname, "../../../app/src", rel), "utf8");
  const RESULT_WORD = /\b(CORRECT|PARTIAL|WRONG)\b|hwResultLabel|hwOutcome(Correct|Partial|Wrong)/;

  it("the cell label is a plain figure", () => {
    const s = grid.cellLabel(1, 2, String);
    expect(s).toBe("1/2");
    expect(s).not.toMatch(RESULT_WORD);
  });

  it("the grid screen, the picker and the display helpers never name a result", () => {
    for (const f of ["screens/mastery/HomeworkMarksGridScreen.tsx", "components/HomeworkQuestionPicker.tsx", "lib/marksDisplay.ts", "lib/homeworkGrid.ts"]) {
      const src = read(f).replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
      expect({ f, hit: RESULT_WORD.test(src) }).toEqual({ f, hit: false });
    }
  });

  it("the guardian card and the profile show marks first and fall back to a result word only when there are none", () => {
    expect(read("screens/guardian/ChildHomeworkScreen.tsx")).toMatch(/guardianMarksLine\(r\.earnedMarks, r\.availableMarks[\s\S]{0,900}hwResultLabel\(r\.result\)/);
    expect(read("screens/student/profile/TrackerTab.tsx")).toMatch(/marksLine\(it\.earnedMarks, it\.availableMarks, bnNum\) \?\? \(it\.result/);
  });

  it("the workspace opens the grid by the paper CODE, gates on mastery:view + the release switch, never disables on a chasing child, and shows marks in the view-only fold", () => {
    const ws = read("screens/homework/HomeworkWorkspaceScreen.tsx");
    expect(ws).toContain("params: { paperId: paperCode }");
    expect(ws).toContain('can("mastery:view") && (can("mastery:enter_results") || can("homework:check"))');
    expect(ws).toContain("const paperCode = loopOn ?");
    expect(ws).not.toContain("disabled={(tally?.pendingSubmission");
    expect(ws).toContain("marksLine(r.earnedMarks, r.availableMarks, bnNum)");
    const decl = read("screens/homework/DeclareHomeworkScreen.tsx");
    expect(decl).toContain("pick || editPaperId || pickerActive ? {} : { timeDecl: td, qCount: q }");
  });
});

describe("the homework's own text and minutes survive the question sheet", () => {
  const line = (): FreeLine => picker.ownTextLine("  বইয়ের ৫ নং অঙ্ক  ", 40)!;
  const start = (): PickerState =>
    picker.pickerReducer(picker.emptyPicker(line()), { type: "load", items: [], freeLines: [] });

  it("the line is TEXTBOOK, trimmed, minutes capped to the server's 0..240; no text = no line", () => {
    expect(line()).toEqual({ kind: "TEXTBOOK", textBn: "বইয়ের ৫ নং অঙ্ক", estMinutes: 40 });
    expect(picker.ownTextLine("ক", 300)!.estMinutes).toBe(240);
    expect(picker.ownTextLine("   ", 40)).toBeNull();
    expect(picker.ownTextLine(null, 40)).toBeNull();
  });

  it("opening the form adds nothing", () => {
    expect(start().freeLines).toEqual([]);
    expect(picker.saveArgs(start()).freeLines).toEqual([]);
  });

  it("the first bank or own question brings it in once, and the total shows both", () => {
    const s = picker.pickerReducer(start(), { type: "addBank", candidate: bank("C"), loCode: "LO1" });
    expect(s.freeLines).toEqual([line()]);
    expect(picker.estMinutes(s, 2)).toBe(44);
    const s2 = picker.pickerReducer(s, { type: "addOwn", textBn: "নিজের", marks: 1 });
    expect(s2.freeLines).toHaveLength(1);
    expect(picker.pickerReducer(start(), { type: "addOwn", textBn: "নিজের", marks: 1 }).freeLines).toEqual([line()]);
  });

  it("so does a first free line, which would otherwise replace the minutes", () => {
    const other = { kind: "READING", textBn: "পাঠ পড়বে", estMinutes: 5 };
    expect(picker.pickerReducer(start(), { type: "addFreeLine", line: other }).freeLines).toEqual([line(), other]);
  });

  it("a loaded draft brings it in; an empty draft does not use it up", () => {
    const empty = picker.pickerReducer(start(), { type: "merge", items: [], freeLines: [] });
    expect(empty.freeLines).toEqual([]);
    const s = picker.pickerReducer(empty, { type: "merge", items: [item("A")], freeLines: [] });
    expect(s.items.map((i) => i.key)).toEqual(["A"]);
    expect(s.freeLines).toEqual([line()]);
  });

  it("removed once, it stays removed", () => {
    let s = picker.pickerReducer(start(), { type: "addBank", candidate: bank("C"), loCode: "LO1" });
    s = picker.pickerReducer(s, { type: "removeFreeLine", index: 0 });
    s = picker.pickerReducer(s, { type: "addBank", candidate: bank("D"), loCode: "LO1" });
    expect(s.freeLines).toEqual([]);
  });

  it("merging a draft keeps what the teacher already added, without doubles or clashing keys", () => {
    let s = picker.pickerReducer(picker.emptyPicker(), { type: "addOwn", textBn: "নিজের", marks: 1 });
    s = picker.pickerReducer(s, { type: "addBank", candidate: bank("A"), loCode: "LO1" });
    const own: PickerItem = { key: "own:1", origin: "TEACHER", qid: null, textBn: "খসড়ার", loCode: "L", marks: 2, repeat: false };
    const l = { kind: "TEXTBOOK", textBn: "অনুশীলনী", estMinutes: 3 };
    s = picker.pickerReducer(s, { type: "merge", items: [item("A"), item("B"), own], freeLines: [l, l] });
    expect(s.items.map((i) => i.textBn)).toEqual(["নিজের", "প্রশ্ন A", "প্রশ্ন B", "খসড়ার"]);
    expect(new Set(s.items.map((i) => i.key)).size).toBe(4);
    expect(s.freeLines).toEqual([l]);
  });
});

describe("a homework that already exists for the day", () => {
  const it1: DayItem = { itemId: "1", subject: "MATH", status: "declared", declaredBy: "me" };

  it("is found by subject", () => {
    expect(dayHw.dayHomeworkFor([it1], "MATH")).toBe(it1);
    expect(dayHw.dayHomeworkFor([it1], "BAN")).toBeNull();
    expect(dayHw.dayHomeworkFor(undefined, "MATH")).toBeNull();
    expect(dayHw.dayHomeworkFor([it1], null)).toBeNull();
  });

  it("opens with the same edit item the list builds", () => {
    const p = dayHw.editItemParam({ itemId: "1", hwId: "HW-1", subject: "MATH", status: "declared", description: "d", timeDecl: 40, qCount: null, revItem: false });
    expect(p).toMatchObject({ itemId: "1", hwId: "HW-1", topTags: [], poolRef: null, attachmentIds: [], paperId: null, paperCode: null, freeLines: [] });
    const read = (rel: string) => readFileSync(path.resolve(__dirname, "../../../app/src", rel), "utf8");
    expect(read("screens/homework/HomeworkHomeScreen.tsx")).toContain("editItem: editItemParam(it)");
    expect(read("screens/homework/DeclareHomeworkScreen.tsx")).toContain("editItem: editItemParam(existing)");
  });

  it("the edit rule is the list's: own (or edit_all / supervisor), and not a closed day", () => {
    const me = { userId: "me", declare: true, editAll: false, supervisor: false };
    expect(dayHw.mayEditDayHomework(it1, "open", me)).toBe(true);
    expect(dayHw.mayEditDayHomework(it1, "reconciled", me)).toBe(false);
    expect(dayHw.mayEditDayHomework(it1, "open", { ...me, userId: "other" })).toBe(false);
    expect(dayHw.mayEditDayHomework(it1, "open", { ...me, userId: "other", editAll: true })).toBe(true);
    expect(dayHw.mayEditDayHomework(it1, "open", { ...me, declare: false })).toBe(false);
  });

  it("the form looks it up only with the switch on, and the menu opens the list", () => {
    const read = (rel: string) => readFileSync(path.resolve(__dirname, "../../../app/src", rel), "utf8");
    const form = read("screens/homework/DeclareHomeworkScreen.tsx");
    expect(form).toContain("const lookUpDay = loopOn && !isEdit");
    expect(form).toContain("HOMEWORK_DAY_TALLY");
    expect(read("navigation/DrawerContent.tsx")).toMatch(/route: "HomeworkTab", labelKey: "tabHomework", icon: "📒", home: "HomeworkHome"/);
  });
});

describe("a printed homework sheet opens from the print screens", () => {
  const read = (rel: string) => readFileSync(path.resolve(__dirname, "../../../app/src", rel), "utf8");
  it("the queries ask for the paper id and the open path uses it", () => {
    expect(read("graphql/printing.ts")).toMatch(/const PRINT_REQUEST_FIELDS = `[^`]*\bmasteryPaperId\b/);
    expect(read("lib/printSource.ts")).toMatch(/r\.sourceType === "MASTERY_PAPER" && r\.masteryPaperId[\s\S]{0,120}\/pdf\/mastery-homework\/\$\{r\.masteryPaperId\}/);
  });
});

describe("the line made from the homework's own text follows the form (review of #1845)", () => {
  const line = (text: string, min: number): FreeLine => picker.ownTextLine(text, min)!;
  const run = (s: PickerState, ...actions: Action[]): PickerState => actions.reduce(picker.pickerReducer, s);
  const open = (): PickerState => run(picker.emptyPicker(line("পৃষ্ঠা ১২", 40)), { type: "load", items: [], freeLines: [] });
  const addQ: Action = { type: "addBank", candidate: bank("C"), loCode: "LO1" };

  it("an edit before the first question: the sheet gets the current text and minutes", () => {
    const s = run(open(), { type: "ownText", line: line("পৃষ্ঠা ১৪", 20) }, addQ);
    expect(picker.saveArgs(s).freeLines).toEqual([line("পৃষ্ঠা ১৪", 20)]);
  });

  it("an edit after it: the line on the sheet follows, in place, beside the teacher's own lines", () => {
    const other = { kind: "READING", textBn: "পাঠ পড়বে", estMinutes: 5 };
    const s = run(open(), addQ, { type: "addFreeLine", line: other }, { type: "ownText", line: line("পৃষ্ঠা ১৪", 20) });
    expect(s.freeLines).toEqual([line("পৃষ্ঠা ১৪", 20), other]);
    expect(run(s, { type: "ownText", line: line("পৃষ্ঠা ১৫", 20) }).freeLines).toEqual([line("পৃষ্ঠা ১৫", 20), other]);
  });

  it("a line the teacher removed stays removed; a blank text changes nothing", () => {
    const s = run(open(), addQ, { type: "removeFreeLine", index: 0 });
    expect(run(s, { type: "ownText", line: line("পৃষ্ঠা ১৪", 20) })).toBe(s);
    const kept = run(open(), addQ);
    expect(run(kept, { type: "ownText", line: null })).toBe(kept);
  });

  it("the screen sends every change of the fields to the picker", () => {
    const src = readFileSync(path.resolve(__dirname, "../../../app/src/screens/homework/DeclareHomeworkScreen.tsx"), "utf8");
    expect(src).toContain('dispatchPicker({ type: "ownText", line: ownLine });\n  }, [ownLine?.textBn, ownLine?.estMinutes]);');
  });
});

describe("the day-exists notice says only what can be done (review of #1845)", () => {
  const it1: DayItem = { itemId: "1", subject: "MATH", status: "declared", declaredBy: "other" };

  it("asks to add questions only when the homework can be opened", () => {
    expect(dayHw.dayNoticeKey(it1, true)).toBe("hwDayExists");
    expect(dayHw.dayNoticeKey(it1, false)).toBe("hwDayExistsLocked");
    expect(dayHw.dayNoticeKey({ ...it1, status: "issued" }, false)).toBe("hwDayIssued");
  });
});

interface FormInput { description: string; timeDecl: string; qCount: string; poolRef: string; revItem: boolean; fileIds: string[]; topics: string[]; sheetTouched: boolean; pendingText: boolean }
describe("a half-filled form is not dropped by the menu without asking (review of #1845)", () => {
  // Required inside the tests so that a missing module fails them, not the whole file.
  const load = () =>
    require("../../../app/src/lib/unsavedForm") as {
      registerUnsavedForm: (isDirty: () => boolean) => () => void;
      leaveUnlessKept: (ask: () => Promise<boolean>, leave: () => void) => Promise<void>;
      homeworkFormDirty: (start: FormInput, now: FormInput) => boolean;
    };
  const start: FormInput = { description: "", timeDecl: "20", qCount: "", poolRef: "", revItem: false, fileIds: [], topics: [], sheetTouched: false, pendingText: false };

  it("asks while a form has unsaved input; keeping it does not leave, confirming does", async () => {
    const form = load();
    let dirty = true;
    const off = form.registerUnsavedForm(() => dirty);
    const leave = jest.fn();
    const no = jest.fn(async () => false);
    await form.leaveUnlessKept(no, leave);
    expect(no).toHaveBeenCalledTimes(1);
    expect(leave).not.toHaveBeenCalled();
    await form.leaveUnlessKept(async () => true, leave);
    expect(leave).toHaveBeenCalledTimes(1);
    dirty = false;
    await form.leaveUnlessKept(no, leave);
    dirty = true;
    off(); // the form closed
    await form.leaveUnlessKept(no, leave);
    expect(no).toHaveBeenCalledTimes(1);
    expect(leave).toHaveBeenCalledTimes(3);
  });

  it("any typed or picked field counts; an untouched form does not", () => {
    const { homeworkFormDirty } = load();
    expect(homeworkFormDirty(start, { ...start })).toBe(false);
    const changes: Partial<FormInput>[] = [{ description: "অ" }, { timeDecl: "25" }, { qCount: "3" }, { poolRef: "x" }, { revItem: true }, { fileIds: ["f"] }, { topics: ["T"] }, { sheetTouched: true }, { pendingText: true }];
    for (const c of changes) expect(homeworkFormDirty(start, { ...start, ...c })).toBe(true);
  });

  it("the form registers itself and the menu goes back to the list through the check", () => {
    const read = (rel: string) => readFileSync(path.resolve(__dirname, "../../../app/src", rel), "utf8");
    expect(read("screens/homework/DeclareHomeworkScreen.tsx")).toContain("registerUnsavedForm(() => formDirty.current)");
    expect(read("navigation/DrawerContent.tsx")).toContain("leaveUnlessKept(ask, () => navigate(leaf.route, { screen: home }))");
  });
});

describe("a saved sheet's own-text line follows a changed description", () => {
  const saved = { kind: "TEXTBOOK", textBn: "পৃষ্ঠা ১২", estMinutes: 40 };
  const other = { kind: "READING", textBn: "পাঠ পড়বে", estMinutes: 5 };
  const run = (s: PickerState, ...actions: Action[]): PickerState => actions.reduce(picker.pickerReducer, s);
  const reopen = (words = "পৃষ্ঠা ১২"): PickerState =>
    run(picker.emptyPicker(null, words), { type: "load", items: [item("C")], freeLines: [other, saved] });

  it("the line takes the new words and keeps its minutes; the teacher's other line is left alone", () => {
    const s = run(reopen(), { type: "editText", text: " পৃষ্ঠা ১৪ " });
    expect(picker.saveArgs(s).freeLines).toEqual([other, { ...saved, textBn: "পৃষ্ঠা ১৪" }]);
    expect(picker.saveArgs(run(s, { type: "editText", text: "পৃষ্ঠা ১৫" })).freeLines[1]!.textBn).toBe("পৃষ্ঠা ১৫");
  });

  it("nothing changes for an unchanged or blank text, a removed line, or a line the teacher wrote", () => {
    const s = reopen();
    expect(run(s, { type: "editText", text: "পৃষ্ঠা ১২" })).toBe(s);
    expect(run(s, { type: "editText", text: "  " })).toBe(s);
    const removed = run(s, { type: "removeFreeLine", index: 1 });
    expect(run(removed, { type: "editText", text: "পৃষ্ঠা ১৪" })).toBe(removed);
    const unrelated = reopen("অন্য বিবরণ");
    expect(run(unrelated, { type: "editText", text: "পৃষ্ঠা ১৪" })).toBe(unrelated);
  });

  it("the screen sends the changed description to the sheet unless it is locked", () => {
    const src = readFileSync(path.resolve(__dirname, "../../../app/src/screens/homework/DeclareHomeworkScreen.tsx"), "utf8");
    expect(src).toContain('if (!paperLocked) dispatchPicker({ type: "editText", text: description });');
  });
});

describe("leaving the homework form by a back button asks first", () => {
  const src = readFileSync(path.resolve(__dirname, "../../../app/src/screens/homework/DeclareHomeworkScreen.tsx"), "utf8");
  it("the back arrow and the phone's back go through the unsaved-form guard", () => {
    expect(src).toContain("usePreventRemove(dirty,");
    expect(src).toContain("leaveUnlessKept(ask, leave)");
    // A save marks the form clean before it leaves for the list (on the edited homework's day).
    expect(src).toMatch(/formDirty\.current = false;[^\n]*\n(?:\s*\/\/[^\n]*\n)*\s*navigation\.navigate\(\{ name: "HomeworkHome", params: \{ date \}, merge: true \}\);/);
  });
  it("the browser's back / reload / close warns only while something is unsaved", () => {
    expect(src).toContain('if (!dirty || Platform.OS !== "web") return;');
    expect(src).toContain('window.addEventListener("beforeunload", warn)');
  });
});

describe("the class-note button opens its own class", () => {
  interface Cls { id: string; level: number; nameBn: string; sections: { id: string; code: string; nameBn: string }[] }
  const load = () =>
    require("../../../app/src/lib/sectionPicks") as {
      findLessonSection: (
        sectionId: string,
        selected: { yearId: string | null; classes: Cls[] },
        years: () => Promise<{ id: string; current: boolean }[]>,
        classesOf: (yearId: string) => Promise<Cls[]>,
      ) => Promise<{ yearId: string | null; pick: Record<string, unknown> } | null>;
    };
  const cls = (id: string, sectionId: string): Cls => ({ id, level: 2, nameBn: "দ্বিতীয়", sections: [{ id: sectionId, code: "B", nameBn: "শাখা B" }] });
  const years = async () => [{ id: "y25", current: false }, { id: "y27", current: true }, { id: "y26", current: false }];
  const byYear: Record<string, Cls[]> = { y27: [cls("c27", "s27")], y26: [cls("c26", "s26")], y25: [] };
  const classesOf = async (y: string) => byYear[y]!;

  it("a section of the picked year is taken without looking further", async () => {
    const never = jest.fn(years);
    const got = await load().findLessonSection("s27", { yearId: "y27", classes: byYear.y27! }, never, classesOf);
    expect(got).toEqual({ yearId: null, pick: { classId: "c27", sectionId: "s27", classLevel: 2, classNameBn: "দ্বিতীয়", sectionCode: "B", sectionNameBn: "শাখা B" } });
    expect(never).not.toHaveBeenCalled();
  });

  it("a note of another school year than the picked one is still found, with that year", async () => {
    const got = await load().findLessonSection("s27", { yearId: "y26", classes: byYear.y26! }, years, classesOf);
    expect(got).toMatchObject({ yearId: "y27", pick: { classId: "c27", sectionId: "s27" } });
  });

  it("an unknown section is not found", async () => {
    expect(await load().findLessonSection("zz", { yearId: "y27", classes: byYear.y27! }, years, classesOf)).toBeNull();
  });

  it("the screen uses it, and the button does not carry an earlier edit into the new form", () => {
    const read = (rel: string) => readFileSync(path.resolve(__dirname, "../../../app/src", rel), "utf8");
    expect(read("screens/homework/DeclareHomeworkScreen.tsx")).toContain("findLessonSection(");
    expect(read("components/HomeworkFromLessonLink.tsx")).toContain("editItem: undefined, loadQuestions: undefined");
  });
});
