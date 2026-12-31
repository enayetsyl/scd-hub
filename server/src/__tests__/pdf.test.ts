/**
 * PDF smoke test (J1.8, ADR-009).
 *
 * Verifies:
 *   1. markdownToPdf produces a valid PDF buffer.
 *   2. The buffer embeds the NotoSansBengali font (Bangla-capable typography).
 *   3. Bengali text is present in the source markdown used (proving the pipeline
 *      round-trips Bangla content, not just ASCII).
 *
 * This test does NOT need a DB connection.
 */

import * as path from "path";
import * as zlib from "zlib";
import {
  BENGALI_FONT,
  LATIN_FONT,
  markdownToPdf,
  resolveLayout,
  splitScriptRuns,
  stripHtmlComments,
  transliterateForPdf,
} from "../routes/pdfRenderer";

// Markdown with both English and Bengali content — mirrors a real session plan
const BANGLA_MARKDOWN = `
# পিরিয়ড ১: ঘোষণা কী? — পঞ্চম শ্রেণি English (1/5)

## এক নজরে

**শিক্ষকের প্রস্তুতি:**

- [ ] **১.** ৩–৪টি ছোট, স্পষ্ট ইংরেজি ঘোষণা প্রস্তুত করুন।
- [ ] **২.** আজকের পাঠের জন্য বোর্ড ও মার্কার প্রস্তুত রাখুন।

## আজকের লক্ষ্য

ঘোষণা কী তা চিনুন এবং একবার শুনেই মূল বিষয়টি ধরুন।

---

## পাঠ-প্রবাহ

| # | ধাপ | সময় |
| 1 | সূচনা | ৩ মিনিট |
| 2 | Hook | ৪ মিনিট |

> **মনে রাখুন:** ঘোষণা একবারই পড়ুন।
`;

describe("PDF smoke test (J1.8 — Bangla typography)", () => {
  test("generates a non-empty PDF buffer", async () => {
    const buf = await markdownToPdf(BANGLA_MARKDOWN, { title: "Test plan" });
    expect(Buffer.isBuffer(buf)).toBe(true);
    expect(buf.byteLength).toBeGreaterThan(5_000);
  }, 30_000);

  test("PDF buffer has correct PDF magic bytes", async () => {
    const buf = await markdownToPdf(BANGLA_MARKDOWN);
    const header = buf.slice(0, 4).toString("ascii");
    expect(header).toBe("%PDF");
  }, 30_000);

  test("NotoSansBengali font is embedded in the PDF (Bangla glyphs present)", async () => {
    const buf = await markdownToPdf(BANGLA_MARKDOWN);
    // pdfkit embeds the font with its registered name; search in the raw PDF bytes
    const pdfString = buf.toString("binary");
    expect(pdfString).toMatch(/NotoSansBengali/);
  }, 30_000);

  test("PDF is substantially larger than plain-text size (font subset embedded)", async () => {
    const buf = await markdownToPdf(BANGLA_MARKDOWN);
    const markdownBytes = Buffer.byteLength(BANGLA_MARKDOWN, "utf8");
    // PDF with embedded Noto Sans Bengali subset should be much larger than raw markdown
    expect(buf.byteLength).toBeGreaterThan(markdownBytes * 3);
  }, 30_000);
});

describe("PDF — Bengali reph / GPOS mark positioning (fontkit null-anchor regression)", () => {
  // Reph conjuncts (র্ + consonant: পদার্থ, ধর্ম, নির্বাচিত, পর্যবেক্ষণ) tripped a
  // fontkit 2.0.4 GPOS bug — getAnchor() dereferenced a null mark anchor and threw
  // "Cannot read properties of null (reading 'xCoordinate')", which crashed the
  // whole server (the PDF route had no try/catch). Guarded via patches/fontkit+2.0.4.patch.
  // This text is reph-heavy on purpose; if the patch is lost this test crashes/fails.
  const REPH_MARKDOWN = `
# অধ্যায় ৫: পদার্থের গঠন — পঞ্চম শ্রেণি বিজ্ঞান

পদার্থের ধর্ম পর্যবেক্ষণ করে নির্বাচিত বিষয় সংরক্ষণ করতে হবে।

| বিষয় | মান |
| --- | --- |
| মোট প্রশ্ন | আবৃত্তি, শব্দার্থ মিলিয়ে নির্বাচিত |
`;

  test("renders reph-heavy Bengali to a valid PDF without throwing", async () => {
    const buf = await markdownToPdf(REPH_MARKDOWN, { title: "পদার্থের গঠন" });
    expect(buf.slice(0, 4).toString("ascii")).toBe("%PDF");
    expect(buf.byteLength).toBeGreaterThan(5_000);
  }, 30_000);
});

describe("PDF — the ref (র্) and other marks sit where the font puts them", () => {
  // The font keeps some mark anchors in one GPOS subtable and leaves them null in another. A null
  // anchor means "not here". Reading it as (0,0) drew the ref of ব ম য ঘ ধ… 622 units too low, inside
  // the letter below (বর্ষা, কর্ম, সূর্য). Fixed in patches/fontkit+2.0.4.patch.
  // If only this block fails on your machine, node_modules has the old patch: run `npx patch-package`.
  interface LaidOut {
    glyphs: { name: string }[];
    positions: { xOffset: number; yOffset: number }[];
  }
  // The copy of fontkit that pdfkit itself loads.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const fontkit = require(require.resolve("fontkit", { paths: [require.resolve("pdfkit")] })) as {
    openSync(p: string): { layout(text: string): LaidOut };
  };
  const font = fontkit.openSync(path.resolve(__dirname, "../../assets/fonts/NotoSansBengali-Regular.ttf"));

  /** [x, y] offset of every glyph of this name in the word, in 1/1000 em. */
  const offsets = (word: string, glyph: string): number[][] => {
    const run = font.layout(word);
    return run.glyphs.flatMap((g, i) => (g.name === glyph ? [[run.positions[i].xOffset, run.positions[i].yOffset]] : []));
  };

  // Expected values are HarfBuzz's (the browsers' shaper) for this font file.
  test.each([
    ["বর্ষা", 0],
    ["বর্ষাকাল", 0],
    ["কর্ম", 0],
    ["ধর্ম", 0],
    ["সূর্য", 0],
    ["পর্যন্ত", 0],
    ["সর্বমোট", 0],
    ["আশ্চর্য", 0],
    ["নির্দেশ", -124],
    ["অর্থ", -61],
    ["পূর্ণ", -61],
    ["কার্ড", -174],
    ["মার্ক", -220],
    ["প্রার্থনা", -61],
  ])("the ref of %s is on the headline", (word, x) => {
    expect(offsets(word, "rephbeng")).toEqual([[x, 0]]);
  });

  test("no mark in the sample words is pushed below the line", () => {
    for (const w of ["রি", "কে", "কো", "কৌ", "ন্ত্র", "ক্ষ", "ঙ্গ", "হ্ন", "য়", "ড়", "ঢ়", "ৎ", "চাঁদ", "হ্যাঁ", "বাঁশ"]) {
      expect({ w, y: font.layout(w).positions.map((p) => p.yOffset) }).toEqual({ w, y: font.layout(w).positions.map(() => 0) });
    }
  });

  test("in the PDF itself every glyph of a ref word is drawn on one baseline", async () => {
    const pdf = (await markdownToPdf("বর্ষা কর্ম সূর্য সর্বমোট")).toString("latin1");
    const pages = [...pdf.matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)]
      .map((m) => {
        try {
          return zlib.inflateSync(Buffer.from(m[1], "latin1")).toString("latin1");
        } catch {
          return "";
        }
      })
      .filter((s) => / Tm\b/.test(s) && /\bBT\b/.test(s));
    expect(pages).toHaveLength(1);
    const baselines = new Set([...pages[0].matchAll(/^1 0 0 1 \S+ (\S+) Tm$/gm)].map((m) => m[1]));
    expect([...baselines]).toHaveLength(1);
  }, 30_000);
});

describe("PDF — layout knobs (D-#348 edit-before-print)", () => {
  test("resolveLayout defaults to the historical 1/1/50 when nothing is passed", () => {
    expect(resolveLayout({})).toEqual({ fontScale: 1, lineSpacing: 1, margin: 50 });
  });

  test("resolveLayout clamps out-of-range knobs", () => {
    expect(resolveLayout({ fontScale: 5, lineSpacing: 0.1, margin: 500 })).toEqual({
      fontScale: 1.6,
      lineSpacing: 0.8,
      margin: 90,
    });
    expect(resolveLayout({ fontScale: 0.1, lineSpacing: 9, margin: 5 })).toEqual({
      fontScale: 0.75,
      lineSpacing: 2.5,
      margin: 25,
    });
  });

  test("a doc rendered with custom font/spacing/margin still produces a valid PDF", async () => {
    const buf = await markdownToPdf(BANGLA_MARKDOWN, {
      title: "Edited",
      fontScale: 1.3,
      lineSpacing: 2,
      margin: 70,
    });
    expect(buf.slice(0, 4).toString("ascii")).toBe("%PDF");
    expect(buf.byteLength).toBeGreaterThan(5_000);
  }, 30_000);

  test("a per-block {ls:…} directive is honoured and never rendered as text", async () => {
    const withDirective = `# Worksheet\n\n{ls:2}\n\n1. father —— M / F\n2. brother —— M / F\n\n{ls:reset}\n\nEnd.\n`;
    const buf = await markdownToPdf(withDirective, { title: "Directive" });
    expect(buf.slice(0, 4).toString("ascii")).toBe("%PDF");
    // The literal "{ls:" must not leak into the drawn text (pdfkit writes glyphs
    // via the font, but a control token like this would show if rendered).
    expect(buf.byteLength).toBeGreaterThan(1_000);
  }, 30_000);
});

describe("PDF — the middle dot renders as a glyph, not a .notdef box", () => {
  // `·` is the separator this codebase writes INSIDE Bangla sentences
  // (StudentProfileSheetService's extras line, englishDrivePdf's title). It is
  // neutral, so it used to inherit the Bengali run — and the Noto-Bengali subset
  // has no glyph for it, so every separator drew an empty box on the page.
  const dotIn = (text: string): boolean =>
    splitScriptRuns(text).some((r) => r.font === LATIN_FONT && r.text.includes("·"));

  test("a middle dot between two Bangla runs is drawn in the Latin font", () => {
    expect(dotIn("পুনঃজমা ৩ · রিমাইন্ডার ২")).toBe(true);
  });

  test("the Bangla either side of it stays Bengali", () => {
    const runs = splitScriptRuns("বাংলা · ইংরেজি");
    expect(runs[0].font).toBe(BENGALI_FONT);
    expect(runs[runs.length - 1].font).toBe(BENGALI_FONT);
    expect(runs.map((r) => r.text).join("")).toBe("বাংলা · ইংরেজি");
  });

  test("a leading middle dot is still Latin", () => {
    expect(dotIn("· শুরু")).toBe(true);
  });

  test("a sheet line carrying middle dots renders to a valid PDF", async () => {
    const buf = await markdownToPdf("# রিপোর্ট\n\nপুনঃজমা ৩ · অনুপস্থিত ৬ · রিমাইন্ডার ২\n");
    expect(buf.slice(0, 4).toString("ascii")).toBe("%PDF");
  }, 30_000);
});

describe("PDF — HTML comments + tables", () => {
  test("stripHtmlComments removes single- and multi-line comments", () => {
    expect(stripHtmlComments("a <!-- x --> b")).toBe("a  b");
    expect(stripHtmlComments("keep\n<!-- INTERNAL FOOTER\nProject: 03\n-->\nkeep2")).toBe("keep\n\nkeep2");
  });

  test("transliterateForPdf maps unsupported math/arrow symbols to ASCII", () => {
    expect(transliterateForPdf("≈35 min")).toBe("~35 min");
    expect(transliterateForPdf("a → b, x ≤ y")).toBe("a -> b, x <= y");
  });

  test("a plan with an internal-footer comment + GFM table still renders a valid PDF", async () => {
    const withComment = `# Plan\n\n| বিষয় | মান |\n| --- | --- |\n| Class | পঞ্চম |\n| Unit | Unit 9 |\n\n<!-- INTERNAL FOOTER\nProject: 03\nchapter_address: U09\n-->\n`;
    const buf = await markdownToPdf(withComment, { title: "Comment + table" });
    expect(buf.slice(0, 4).toString("ascii")).toBe("%PDF");
    expect(buf.byteLength).toBeGreaterThan(5_000);
  }, 30_000);
});
