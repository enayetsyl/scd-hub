/**
 * ✓ ✗ ⚠ are drawn, not typed: no bundled font has them, so pdfkit printed "Tick (' )" or an empty box.
 */
import path from "path";
import PDFDocument from "pdfkit";
import { BENGALI_FONT, mixedText, stripUnsupportedGlyphs } from "../routes/pdfRenderer";
import { MARK_EM } from "../routes/pdfMarks";

const FONT = path.resolve(__dirname, "../../assets/fonts/NotoSansBengali-Regular.ttf");

/** One line in an uncompressed PDF, so the page's drawing commands can be read. */
async function render(text: string, align?: "center"): Promise<{ raw: string; endY: number }> {
  const doc = new PDFDocument({ compress: false });
  const chunks: Buffer[] = [];
  doc.on("data", (c: Buffer) => chunks.push(c));
  const done = new Promise<void>((resolve) => doc.on("end", () => resolve()));
  doc.registerFont(BENGALI_FONT, FONT);
  mixedText(doc, text, align ? { align, width: 400 } : {});
  const endY = doc.y;
  doc.end();
  await done;
  return { raw: Buffer.concat(chunks).toString("latin1"), endY };
}
/** Where each run of text starts (x of its text matrix). */
const starts = (raw: string): number[] => [...raw.matchAll(/1 0 0 1 ([\d.]+) [\d.]+ Tm/g)].map((m) => Number(m[1]));
const strokes = (raw: string): number => raw.match(/^S$/gm)?.length ?? 0;

describe("drawn marks in PDF text", () => {
  it.each(["Tick (✓) the right answer", "ঠিক উত্তরে টিক (✓) দাও", "✗ ⚠ ✔ ✘"])("%s: every sign is stroked", async (text) => {
    const { raw } = await render(text);
    expect(strokes(raw)).toBe([...text].filter((c) => "✓✔✗✘⚠".includes(c)).length);
    expect(raw).not.toContain("<27>"); // Helvetica's stray apostrophe for U+2713
  });

  it("the sign takes a fixed room and the text after it follows on, on the same line", async () => {
    const doc = new PDFDocument();
    doc.font("Helvetica").fontSize(10);
    expect(doc.widthOfString("(✓)")).toBeCloseTo(doc.widthOfString("()") + MARK_EM * 10, 5);
    const marked = await render("Tick (✓) now");
    expect(marked.endY).toBeCloseTo((await render("Tick () now")).endY, 5);
    const [before, after] = starts(marked.raw);
    expect(after - before).toBeCloseTo(doc.fontSize(12).widthOfString("Tick (✓"), 1); // pdfkit's default size
  });

  it("a centred line stays centred", async () => {
    const doc = new PDFDocument();
    doc.font("Helvetica").fontSize(12);
    const [first] = starts((await render("Tick (✓)", "center")).raw);
    expect(first).toBeCloseTo(72 + (400 - doc.widthOfString("Tick (✓)")) / 2, 1);
  });

  it("a text with no sign is drawn as before, and the glyph strip keeps the signs", async () => {
    expect(strokes((await render("Tick () বাংলা")).raw)).toBe(0);
    expect(stripUnsupportedGlyphs("Tick (✓) ✗ ⚠️ 🟦")).toBe("Tick (✓) ✗ ⚠ ");
  });
});
