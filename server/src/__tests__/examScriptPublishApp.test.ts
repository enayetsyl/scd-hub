/** Showing exam papers to guardians (D-#1749): the app's pure helpers. The app has no test runner of its own. */
export {};
type Input = { resultsPublished: boolean; published: boolean; readyCount: number; newCount: number };
const lib = require("../../../app/src/lib/examScriptPublish") as {
  publishCardView: (s: Input) => { publish: { kind: string; count?: number } | null; blocked: string | null; canUnpublish: boolean };
  fillCounts: (t: string, v: Record<string, string>) => string;
  paperPageButtons: (p: Array<{ fileId: string }>) => Array<{ fileId: string; page: number | null }>;
};

const base: Input = { resultsPublished: true, published: false, readyCount: 3, newCount: 3 };

it("off: the publish button, no stop button", () => {
  expect(lib.publishCardView(base)).toEqual({ publish: { kind: "FIRST" }, blocked: null, canUnpublish: false });
});

it("off without published results, or with nothing to show: the button is off and says why", () => {
  expect(lib.publishCardView({ ...base, resultsPublished: false }).blocked).toBe("RESULTS");
  expect(lib.publishCardView({ ...base, readyCount: 0, newCount: 0 }).blocked).toBe("NOTHING");
});

it("on: a button only while there are new papers, with their number", () => {
  const on = { ...base, published: true };
  expect(lib.publishCardView({ ...on, newCount: 2 })).toEqual({ publish: { kind: "NEW", count: 2 }, blocked: null, canUnpublish: true });
  expect(lib.publishCardView({ ...on, newCount: 0 })).toEqual({ publish: null, blocked: null, canUnpublish: true });
});

it("turned off and on again with nothing new can still be published", () => {
  expect(lib.publishCardView({ ...base, newCount: 0 })).toMatchObject({ publish: { kind: "FIRST" }, blocked: null });
});

it("fills counts and numbers pages only when there is more than one file", () => {
  expect(lib.fillCounts("{a} of {b}, {a}", { a: "২", b: "৩" })).toBe("২ of ৩, ২");
  expect(lib.paperPageButtons([{ fileId: "a" }])).toEqual([{ fileId: "a", page: null }]);
  expect(lib.paperPageButtons([{ fileId: "a" }, { fileId: "b" }]).map((b) => b.page)).toEqual([1, 2]);
});
