/** Passage questions: the basket keeps a passage's questions together; the passage text splitter; the set's order. Pure. */
import { passagePlace, splitPassageText } from "@scd/shared";
import { groupByPassage } from "../modules/assessment/services/SetPassages";

type Item = { artifactId: string; stimulusRef?: string | null };
// The app has no jest runner: pure modules are required.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { addToGroups, moveInGroups } = require("../../../app/src/lib/passageGroups") as {
  addToGroups: (items: Item[], e: Item) => Item[];
  moveInGroups: (items: Item[], id: string, dir: -1 | 1) => Item[];
};
const n = (artifactId: string, stimulusRef: string | null = null): Item => ({ artifactId, stimulusRef });
const ids = (xs: Item[]) => xs.map((x) => x.artifactId).join("");

describe("the basket", () => {
  const items = [n("a"), n("p", "S"), n("b")];
  test("a question joins the passage that is already there; others go to the end; no duplicates", () => {
    expect(ids(addToGroups(items, n("q", "S")))).toBe("apqb");
    expect(ids(addToGroups(items, n("t", "T")))).toBe("apbt");
    expect(ids(addToGroups(items, n("c")))).toBe("apbc");
    expect(addToGroups(items, n("a"))).toBe(items);
  });
  test("moving: inside the passage a swap, at its edge the whole passage; never splits another passage", () => {
    const g = [n("a"), n("p", "S"), n("q", "S"), n("b"), n("x", "T"), n("y", "T")];
    expect(ids(moveInGroups(g, "q", -1))).toBe("aqpbxy");
    expect(ids(moveInGroups(g, "q", 1))).toBe("abpqxy");
    expect(ids(moveInGroups(g, "p", -1))).toBe("pqabxy");
    expect(ids(moveInGroups(g, "a", 1))).toBe("pqabxy");
    expect(ids(moveInGroups(g, "b", 1))).toBe("apqxyb");
    expect(ids(moveInGroups(g, "b", -1))).toBe("abpqxy");
    expect(moveInGroups(g, "a", -1)).toBe(g);
    expect(moveInGroups(g, "y", 1)).toBe(g);
  });
});

test("above a question of a stored set: the passage at its first question, a line back where others stand between", () => {
  const g = [n("a"), n("p", "S"), n("q", "S"), n("x", "T"), n("r", "S"), n("s", "S")];
  expect(g.map((_, i) => passagePlace(g, i))).toEqual([null, { seeNo: null }, null, { seeNo: null }, { seeNo: 2 }, { seeNo: 2 }]);
});

test("a set being created: a passage's questions gather at the first one, in the teacher's own order (not by qid)", () => {
  const saved = [n("1"), n("9", "S"), n("2"), n("3", "S")];
  expect(ids(groupByPassage(saved, (i) => i.stimulusRef ?? null))).toBe("1932");
});

describe("splitPassageText", () => {
  test("line breaks and blank lines stay; a table is cut out with its cells", () => {
    expect(splitPassageText("এক\r\n\r\nদুই\n| ক | খ |\n| --- | :-: |\n| ১ |  |\nশেষ\n")).toEqual([
      { kind: "text", text: "এক\n\nদুই" },
      { kind: "table", rows: [["ক", "খ"], ["১", ""]], hasHeader: true },
      { kind: "text", text: "শেষ" },
    ]);
  });
  test("no rule line = no header row; one lone | line is text", () => {
    expect(splitPassageText("| a | b |\n| c | d |")).toEqual([{ kind: "table", rows: [["a", "b"], ["c", "d"]], hasHeader: false }]);
    expect(splitPassageText("| a |")).toEqual([{ kind: "text", text: "| a |" }]);
  });
});
