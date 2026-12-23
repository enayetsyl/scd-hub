/**
 * reportCardTranscriptPdf — the printed "Academic Transcript" (owner 23 Dec 2026).
 *
 * One A4 LANDSCAPE page per student, drawn to the owner's picture of 24 Dec 2026: guilloche
 * border, faint watermark, navy logo over the school name, student block beside the grades
 * reference, the results table and the signature line. English labels, as
 * the cards the school already issues. A component a subject does not have prints "N/A"
 * (never blank); an absent one prints "Abs". Quran and Arabic show their marks but are not in
 * the GPA (see reportCardMath).
 *
 * `buildTranscriptModel` is the pure part (what each cell says); `renderTranscriptPdf` draws it.
 */
import PDFDocument from "pdfkit";
import * as fs from "fs";
import * as path from "path";
import { GRADE_LETTER_DISPLAY, type GradeLetter } from "@scd/shared";
import { bandFor, roundMark, subjectPassPercent } from "./reportCardMath";
import type { ReportCard } from "./services/ReportCardService";

// src/modules/exams → server/assets (the same assets dir pdfRenderer.ts finds its fonts in,
// one level deeper here; dist/ has the same depth as src/).
const ASSET_DIR = path.resolve(__dirname, "../../../assets");
const BORDER_PNG = path.join(ASSET_DIR, "report-card/border.png");
const WATERMARK_PNG = path.join(ASSET_DIR, "report-card/watermark.png");
const LOGO_PNG = path.join(ASSET_DIR, "report-card/logo-navy.png");
const BENGALI_FONT_PATH = path.join(ASSET_DIR, "fonts/NotoSansBengali-Regular.ttf");

export const SUBJECT_EN: Record<string, string> = {
  ISLAM: "Islam", BAN: "Bangla", ENG: "English", MATH: "Mathematics", SCI: "Science",
  BGS: "Bangladesh & Global Studies", ARABIC: "Arabic", QURAN: "Quran",
};
/** Print order of the subject rows; anything unknown sorts last in its stored order. */
const SUBJECT_ORDER = ["ISLAM", "BAN", "ENG", "MATH", "SCI", "BGS", "ARABIC", "QURAN"];
const CLASS_EN: Record<number, string> = { [-1]: "Nursery", 0: "KG", 1: "One", 2: "Two", 3: "Three", 4: "Four", 5: "Five", 6: "Six" };
const COMPONENT_EN: Record<string, string> = { CT: "CT", ADAB: "Performance", ORAL: "Oral", FINAL: "Semester Final" };
const COMPONENT_ORDER = ["CT", "ADAB", "ORAL", "FINAL"] as const;

export const subjectNameEn = (code: string): string => SUBJECT_EN[code.toUpperCase()] ?? code;
export const letterText = (l: string | null | undefined): string => (l ? GRADE_LETTER_DISPLAY[l as GradeLetter] ?? l : "");
const num = (v: number | null | undefined): string => (v === null || v === undefined ? "" : String(Math.round(v * 100) / 100));
/** Printed marks are whole numbers; subject totals arrive whole already (reportCardMath, D-#1734). */
const mark = (v: number | null | undefined): string => (v === null || v === undefined ? "" : String(roundMark(v)));

/**
 * A row's component marks as whole numbers that still add up to its rounded total: when
 * rounding each part on its own would miss it (17.5 + 60.5 = 78), the largest part takes the difference.
 */
function wholeParts(cells: ReportCard["rows"][number]["cells"], obtained: number | null): Map<string, number> {
  const parts = cells.filter((c) => !c.absent && c.value !== null).map((c) => ({ key: c.component as string, exact: c.value as number, shown: roundMark(c.value as number) }));
  const exactSum = parts.reduce((a, c) => a + c.exact, 0);
  if (parts.length && obtained !== null && roundMark(exactSum) === roundMark(obtained)) {
    const diff = roundMark(obtained) - parts.reduce((a, c) => a + c.shown, 0);
    parts.reduce((a, c) => (c.exact > a.exact ? c : a)).shown += diff;
  }
  return new Map(parts.map((c) => [c.key, c.shown]));
}

export interface TranscriptRow {
  name: string;
  /** "Hifz 3" on a Quran-exam row. */
  level: string | null;
  fullMarks: string;
  /** One text per component column, "N/A" / "Abs" / the mark. */
  cells: string[];
  obtained: string;
  highest: string;
  point: string;
  letter: string;
}

export interface TranscriptModel {
  classLabel: string;
  /** "Annual" over the mark columns: the exam name without its year (Session shows the year). */
  examLabel: string;
  components: { key: string; label: string }[];
  rows: TranscriptRow[];
  total: { fullMarks: string; obtained: string; gpa: string; letter: string };
  /** The line explaining a 0.00 GPA, or null. */
  failNote: string | null;
  /** Explains a Quran F that the grades reference alone would call a pass, or null. */
  passNote: string | null;
}

export function buildTranscriptModel(card: ReportCard): TranscriptModel {
  const rank = (s: string) => {
    const i = SUBJECT_ORDER.indexOf(s.toUpperCase());
    return i < 0 ? 99 : i;
  };
  const ordered = card.rows.map((r, i) => ({ r, i })).sort((a, b) => rank(a.r.subject) - rank(b.r.subject) || a.i - b.i).map((x) => x.r);
  const keys = COMPONENT_ORDER.filter((c) => ordered.some((r) => r.cells.some((x) => x.component === c)));
  const rows: TranscriptRow[] = ordered.map((r) => {
    const parts = wholeParts(r.cells, r.obtained);
    return {
    name: subjectNameEn(r.subject),
    level: r.level ?? null,
    fullMarks: num(r.fullMarks),
    cells: keys.map((k) => {
      const cell = r.cells.find((x) => x.component === k);
      if (!cell) return "N/A";
      if (cell.absent) return "Abs";
      return cell.value === null ? "N/A" : String(parts.get(k));
    }),
    obtained: mark(r.obtained),
    highest: mark(r.highest),
    point: num(r.point),
    letter: letterText(r.letter),
    };
  });
  const failNote = card.totals.failedBySubject
    ? `GPA is 0.00 because of grade F in: ${card.totals.failedSubjects.map(subjectNameEn).join(", ")}.`
    : null;
  // Only when the subject's own pass mark made the F (43% reads as "C" in the reference table).
  const ownPassF = ordered.find((r) => r.letter === "F" && bandFor(card.gradeScale, r.percent).letter !== "F");
  const passNote = ownPassF ? `The pass mark for ${subjectNameEn(ownPassF.subject)} is ${subjectPassPercent(ownPassF.subject)}%.` : null;
  return {
    examLabel: card.examName.replace(/\s*\d{4}$/, "") || card.examName,
    classLabel: card.student.classLevel === null ? "" : CLASS_EN[card.student.classLevel] ?? String(card.student.classLevel),
    components: keys.map((k) => ({ key: k, label: COMPONENT_EN[k] })),
    rows,
    total: {
      fullMarks: num(card.totals.totalFullMarks),
      obtained: mark(card.totals.totalObtained),
      gpa: card.totals.gpa.toFixed(2),
      letter: letterText(card.totals.letter),
    },
    failNote,
    passNote,
  };
}

// ---------------------------------------------------------------------------
// Drawing
// ---------------------------------------------------------------------------

// The page is laid out in the units of the owner's picture (2246 × 1588 = A4 landscape).
const PAGE_W = 2246;
const PAGE_H = 1588;
const PT = 841.89 / PAGE_W;
const u = (v: number) => v * PT;

const NAVY = "#193b63";
const SUBTITLE = "#647d98";
const GOLD = "#b69a62";
const INK = "#252b33";
const GRID = "#ccd5e1";
const TINT = "#edf2f7";

const LEFT = 204;
const RIGHT = 2040;
const TABLE_TOP = 735;
const SIGN_Y = 1369;

type Weight = "Regular" | "Medium" | "SemiBold" | "Bold";
const hasBengali = (t: string) => /[\u0980-\u09FF]/.test(t);

function setFont(doc: PDFKit.PDFDocument, text: string, weight: Weight, size: number): void {
  // Latin → Inter; Bengali text → the bundled Noto (no bold face).
  doc.font(hasBengali(text) ? "NotoBengali" : `Inter-${weight}`).fontSize(u(size));
}

interface TextOpts { weight?: Weight; size?: number; align?: "left" | "center"; color?: string; pad?: number }

/** One line of text inside a box, centred vertically; it shrinks when it would not fit the width. */
function textIn(doc: PDFKit.PDFDocument, text: string, x: number, y: number, w: number, h: number, o: TextOpts = {}): void {
  if (!text) return;
  const pad = o.pad ?? 4;
  let size = o.size ?? 23.5;
  setFont(doc, text, o.weight ?? "Regular", size);
  while (size > 12 && doc.widthOfString(text) > u(w - pad * 2)) {
    size -= 0.5;
    doc.fontSize(u(size));
  }
  const tw = doc.widthOfString(text);
  const tx = o.align === "left" ? u(x + pad) : u(x) + (u(w) - tw) / 2;
  // Centre the CAPITALS in the box (Inter cap height 0.727 em), as in the picture.
  doc.fillColor(o.color ?? INK).text(text, tx, u(y + h / 2 + size * 0.364), { lineBreak: false, baseline: "alphabetic" });
}

/** A bordered cell with optional tint. */
function cell(doc: PDFKit.PDFDocument, text: string, x: number, y: number, w: number, h: number, o: TextOpts & { fill?: string } = {}): void {
  if (o.fill) doc.rect(u(x), u(y), u(w), u(h)).fill(o.fill);
  doc.lineWidth(u(2)).strokeColor(GRID).rect(u(x), u(y), u(w), u(h)).stroke();
  textIn(doc, text, x, y, w, h, o);
}

const LABEL: TextOpts & { fill?: string } = { weight: "SemiBold", color: NAVY, align: "left", pad: 16, fill: TINT };

function band(doc: PDFKit.PDFDocument, text: string, x: number, w: number): void {
  doc.rect(u(x - 1), u(469), u(w + 2), u(56)).fill(NAVY);
  textIn(doc, text, x, 469, w, 56, { weight: "SemiBold", color: "#ffffff", size: 22.8 });
}

function rule(doc: PDFKit.PDFDocument, x1: number, x2: number, y: number, color: string, width: number): void {
  doc.lineWidth(u(width)).strokeColor(color).moveTo(u(x1), u(y)).lineTo(u(x2), u(y)).stroke();
}

function drawHeader(doc: PDFKit.PDFDocument, card: ReportCard): void {
  // The border art is portrait: turn it a quarter to frame the landscape page.
  if (fs.existsSync(BORDER_PNG)) {
    doc.save().translate(u(13), u(PAGE_H - 10)).rotate(-90)
      .image(BORDER_PNG, 0, 0, { width: u(PAGE_H - 20), height: u(PAGE_W - 26) }).restore();
  }
  if (fs.existsSync(WATERMARK_PNG)) {
    const s = 655;
    doc.save().opacity(0.04).image(WATERMARK_PNG, u(PAGE_W / 2 - s / 2), u(951 - s / 2), { width: u(s), height: u(s) }).restore();
  }
  if (fs.existsSync(LOGO_PNG)) doc.image(LOGO_PNG, u(PAGE_W / 2 - 60), u(164), { width: u(119), height: u(119) });
  textIn(doc, card.profile.schoolName, LEFT, 300, RIGHT - LEFT, 64, { weight: "Bold", size: 54.4, color: NAVY });
  const sub = "ACADEMIC TRANSCRIPT";
  const gap = u(5);
  setFont(doc, sub, "SemiBold", 25);
  const subW = doc.widthOfString(sub) + gap * (sub.length - 1);
  doc.fillColor(SUBTITLE).text(sub, u(PAGE_W / 2) - subW / 2, u(395), { lineBreak: false, baseline: "alphabetic", characterSpacing: gap });
  rule(doc, LEFT, RIGHT, 420.5, GOLD, 2);
}

function drawPage(doc: PDFKit.PDFDocument, card: ReportCard): void {
  const model = buildTranscriptModel(card);
  drawHeader(doc, card);

  // Student information (left).
  const value: TextOpts = { align: "left", pad: 16, weight: "Medium" };
  const sx = [LEFT, 336, 632, 763, 1059];
  band(doc, "Student Information", LEFT, sx[4] - LEFT);
  cell(doc, "Name", sx[0], 525, sx[1] - sx[0], 59.5, LABEL);
  cell(doc, card.student.name, sx[1], 525, sx[4] - sx[1], 59.5, { ...value, weight: "SemiBold" });
  const pair = (y: number, k1: string, v1: string, k2: string, v2: string) => {
    cell(doc, k1, sx[0], y, sx[1] - sx[0], 60, LABEL);
    cell(doc, v1, sx[1], y, sx[2] - sx[1], 60, value);
    cell(doc, k2, sx[2], y, sx[3] - sx[2], 60, LABEL);
    cell(doc, v2, sx[3], y, sx[4] - sx[3], 60, value);
  };
  pair(584.5, "ID", card.student.schoolId, "Class", model.classLabel);
  pair(644.5, "Session", card.session, "Branch", card.profile.branch);

  // Grades reference (right): one column per grade.
  const gx = 1100;
  const gk = 189;
  const gw = (RIGHT - gx - gk) / Math.max(1, card.gradeScale.length);
  band(doc, "Grades Reference", gx, RIGHT - gx);
  const refs: [string, (g: ReportCard["gradeScale"][number]) => string][] = [
    ["Grade", (g) => letterText(g.letter)],
    ["Point", (g) => num(g.point)],
    ["Marks Range", (g) => `${Math.round(g.minPercent)}\u2013${Math.floor(g.maxPercent)}%`],
  ];
  refs.forEach(([label, text], i) => {
    const y = i === 0 ? 525 : 584.5 + (i - 1) * 60;
    const h = i === 0 ? 59.5 : 60;
    cell(doc, label, gx, y, gk, h, { ...LABEL, size: 21.8 });
    card.gradeScale.forEach((g, j) => cell(doc, text(g), gx + gk + gw * j, y, gw, h, { size: 21.4 }));
  });

  // Results table. The subject column takes what the mark columns leave.
  const compW = (key: string) => (key === "FINAL" ? 218 : 182);
  const fixed = [182, ...model.components.map((c) => compW(c.key)), 218, 218, 200, 200];
  const squeeze = Math.min(1, (RIGHT - LEFT - 380) / fixed.reduce((a, b) => a + b, 0));
  const marksW = fixed.map((w) => w * squeeze);
  const widths = [RIGHT - LEFT - marksW.reduce((a, b) => a + b, 0), ...marksW];
  const xs = widths.reduce<number[]>((acc, w) => [...acc, acc[acc.length - 1] + w], [LEFT]);

  // Rows keep the picture's height while they fit; more subjects share the room above the signature.
  const notes = [model.failNote, model.passNote].filter((n): n is string => n !== null);
  const room = SIGN_Y - 80 - (notes.length ? 18 + notes.length * 30 : 0) - TABLE_TOP;
  const natural = 138 + 63.5 * model.rows.length + 71;
  const k = Math.min(1, room / natural);
  const h1 = 58 * k;
  const h2 = 80 * k;
  const rowH = 63.5 * k;
  const totalH = 71 * k;
  let y = TABLE_TOP;

  const head: TextOpts & { fill?: string } = { weight: "SemiBold", color: NAVY, fill: TINT };
  const name: TextOpts = { align: "left", pad: 23 };
  cell(doc, "Subject", xs[0], y, widths[0], h1 + h2, { ...head, ...name });
  cell(doc, "Full Marks", xs[1], y, widths[1], h1 + h2, head);
  cell(doc, model.examLabel, xs[2], y, RIGHT - xs[2], h1, head);
  [...model.components.map((c) => c.label), "Obtained Marks", "Highest Marks", "Grade Point", "Grade Letter"]
    .forEach((t, i) => cell(doc, t, xs[2 + i], y + h1, widths[2 + i], h2, head));
  y += h1 + h2;

  for (const r of model.rows) {
    const first = r.level ? `${r.name} (${r.level})` : r.name;
    [first, r.fullMarks, ...r.cells, r.obtained, r.highest, r.point, r.letter]
      .forEach((t, i) => cell(doc, t, xs[i], y, widths[i], rowH, i === 0 ? { ...name, weight: "Medium" } : { weight: "Medium" }));
    y += rowH;
  }
  const t = model.total;
  ["Total/GPA", t.fullMarks, ...model.components.map(() => ""), t.obtained, "", t.gpa, t.letter]
    .forEach((v, i) => cell(doc, v, xs[i], y, widths[i], totalH, { weight: "Bold", fill: TINT, ...(i === 0 ? name : {}) }));
  rule(doc, LEFT, RIGHT, y, NAVY, 3.5);
  y += totalH;
  rule(doc, LEFT, RIGHT, y, NAVY, 3.5);

  notes.forEach((n, i) => textIn(doc, n, LEFT, y + 14 + i * 30, RIGHT - LEFT, 30, { align: "left", pad: 0, size: 21, color: INK }));

  // Signature (no comment box on the printed card — owner 23 Dec 2026).
  rule(doc, 1604, RIGHT, SIGN_Y, INK, 2);
  textIn(doc, "Principal's Signature", 1604, 1380, RIGHT - 1604, 40);
}

/** One page per card, in the order given (callers sort by school ID). */
export async function renderTranscriptPdf(cards: readonly ReportCard[], title: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    const doc = new PDFDocument({ size: "A4", layout: "landscape", margin: 0, autoFirstPage: false, info: { Title: title, Creator: "SCD Hub" } });
    doc.on("data", (c: Buffer) => chunks.push(c));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
    doc.registerFont("NotoBengali", BENGALI_FONT_PATH);
    for (const w of ["Regular", "Medium", "SemiBold", "Bold"]) doc.registerFont(`Inter-${w}`, path.join(ASSET_DIR, `fonts/Inter-${w}.otf`));
    try {
      for (const card of cards) {
        doc.addPage({ size: "A4", layout: "landscape", margin: 0 });
        drawPage(doc, card);
      }
      doc.end();
    } catch (err) {
      reject(err);
    }
  });
}
