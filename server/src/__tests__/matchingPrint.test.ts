/** Matching questions print BOTH columns on the student copy (A8). */
const lines: string[] = [];
jest.mock("../routes/pdfRenderer", () => ({
  mixedText: (_d: unknown, t: string) => { lines.push(t); },
  mixedTextInBox: (_d: unknown, t: string) => { lines.push(t); },
  BENGALI_FONT: "x",
}));
jest.mock("../modules/printing/models/PrintRequest", () => ({ PrintRequest: {} }));
jest.mock("../modules/assessment/models/AssessmentSet", () => ({ AssessmentSet: {} }));
jest.mock("../modules/content/models/ContentArtifact", () => ({ ContentArtifact: {} }));

import { matchingLayout, seededPermutation } from "@scd/shared";
import { renderQuestion } from "../modules/assessment/routes/setPdf";
import { bankQuestionBody } from "../modules/mastery/services/MasteryHomeworkPdf";

const pairs = [
  { left: "আম", right: "ফল" },
  { left: "গোলাপ", right: "ফুল" },
  { left: "কাক", right: "পাখি" },
  { left: "রুই", right: "মাছ" },
];
const payload = { qid: "Q-1", question_type: "matching", question_text: "মেলাও", pairs };
const doc = { fontSize: () => doc, moveDown: () => doc, fillColor: () => doc, addPage: () => doc, heightOfString: () => 12, x: 0, y: 0, page: { margins: { left: 50, right: 50, bottom: 50 }, width: 595, height: 842 } } as unknown as PDFKit.PDFDocument;
const opts = { showAnswers: false, showMarks: false } as never;

beforeEach(() => { lines.length = 0; });

describe("matchingLayout", () => {
  test("deterministic, never identity, keeps every item", () => {
    const a = matchingLayout(pairs, "Q-1");
    expect(matchingLayout(pairs, "Q-1")).toEqual(a);
    expect(a.right.map((r) => r.text).sort()).toEqual(pairs.map((p) => p.right).sort());
    expect(a.left.map((l) => l.text)).toEqual(pairs.map((p) => p.left));
    expect(a.right.map((r) => r.text)).not.toEqual(pairs.map((p) => p.right));
    for (let i = 0; i < a.key.length; i++) {
      const slot = "কখগঘ".indexOf(a.key[i].right);
      expect(a.right[slot].text).toBe(pairs[i].right);
    }
  });
  test("derangement: no pair on its own row, n=2..8, many qid-style seeds, all kept, stable", () => {
    for (let n = 2; n <= 8; n++) for (let s = 0; s < 200; s++) {
      const seed = "C3-BGS-U02-Q" + String(s).padStart(4, "0");
      const perm = seededPermutation(n, seed);
      expect(perm.some((v, i) => v === i)).toBe(false);
      expect([...perm].sort((x, y) => x - y)).toEqual(Array.from({ length: n }, (_, i) => i));
      expect(seededPermutation(n, seed)).toEqual(perm);
    }
  });
  test("more than 20 pairs keep Bengali letters", () => {
    const many = Array.from({ length: 22 }, (_, i) => ({ left: "l" + i, right: "r" + i }));
    expect(matchingLayout(many, "x").right.every((r) => !/[0-9০-৯]/.test(r.label))).toBe(true);
  });
});

// A printed key line: "১ = গ  (left - right)".
const KEY_LINE = /^\s*[০-৯]+ = \S+ {2}\(/;

describe("setPdf renderQuestion for matching", () => {
  test("student copy prints every left and right text, no key", () => {
    renderQuestion(doc, 1, 4, payload, opts);
    const all = lines.join("\n");
    for (const p of pairs) { expect(all).toContain(p.left); expect(all).toContain(p.right); }
    expect(lines.some((l) => KEY_LINE.test(l))).toBe(false);
  });
  test("answer copy adds the key lines, with no glyph the PDF fonts lack", () => {
    renderQuestion(doc, 1, 4, payload, { showAnswers: true, showMarks: false } as never);
    expect(lines.filter((l) => KEY_LINE.test(l)).length).toBe(4);
    expect(lines.join("\n")).not.toContain("→");
  });
});

describe("mastery bank body", () => {
  test("matching and mcq items carry what the child needs", () => {
    const m = bankQuestionBody(payload);
    for (const p of pairs) { expect(m).toContain(p.left); expect(m).toContain(p.right); }
    const q = bankQuestionBody({ question_type: "mcq", options: [{ option_id: "A", text: "এক" }, { option_id: "B", text: "দুই" }] });
    expect(q).toContain("A. এক");
    expect(bankQuestionBody({ question_type: "short_answer" })).toBe("");
  });
});
