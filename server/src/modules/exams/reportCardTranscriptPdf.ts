/**
 * reportCardTranscriptPdf — the printed "Academic Transcript" (owner 23 Dec 2026).
 *
 * One A4 page per student: decorative border, faint watermark, logo, title, student block,
 * grades reference, the results table and the signature line. English labels, as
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
import type { ReportCard } from "./services/ReportCardService";

// src/modules/exams → server/assets (the same assets dir pdfRenderer.ts finds its fonts in,
// one level deeper here; dist/ has the same depth as src/).
const ASSET_DIR = path.resolve(__dirname, "../../../assets");
const BORDER_PNG = path.join(ASSET_DIR, "report-card/border.png");
const WATERMARK_PNG = path.join(ASSET_DIR, "report-card/watermark.png");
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
/** Printed marks are whole numbers, .5 up (owner 23 Dec 2026). Grade, point and GPA are never recalculated from them. */
const whole = (v: number): number => Math.floor(v + 0.5 + 1e-9);
const mark = (v: number | null | undefined): string => (v === null || v === undefined ? "" : String(whole(v)));

/**
 * A row's component marks as whole numbers that still add up to its rounded total: when
 * rounding each part on its own would miss it (17.5 + 60.5 = 78), the largest part takes the difference.
 */
function wholeParts(cells: ReportCard["rows"][number]["cells"], obtained: number | null): Map<string, number> {
  const parts = cells.filter((c) => !c.absent && c.value !== null).map((c) => ({ key: c.component as string, exact: c.value as number, shown: whole(c.value as number) }));
  const exactSum = parts.reduce((a, c) => a + c.exact, 0);
  if (parts.length && obtained !== null && Math.abs(exactSum - obtained) < 0.01) {
    const diff = whole(obtained) - parts.reduce((a, c) => a + c.shown, 0);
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
  components: { key: string; label: string }[];
  rows: TranscriptRow[];
  total: { fullMarks: string; obtained: string; gpa: string; letter: string };
  /** The line explaining a 0.00 GPA, or null. */
  failNote: string | null;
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
  return {
    classLabel: card.student.classLevel === null ? "" : CLASS_EN[card.student.classLevel] ?? String(card.student.classLevel),
    components: keys.map((k) => ({ key: k, label: COMPONENT_EN[k] })),
    rows,
    total: {
      fullMarks: num(card.totals.totalFullMarks),
      // The sum of the printed rows, so the column adds up on paper.
      obtained: String(card.rows.reduce((a, r) => a + (r.obtained === null ? 0 : whole(r.obtained)), 0)),
      gpa: card.totals.gpa.toFixed(2),
      letter: letterText(card.totals.letter),
    },
    failNote,
  };
}

// ---------------------------------------------------------------------------
// Drawing
// ---------------------------------------------------------------------------

const MM = 72 / 25.4;
const mm = (v: number) => v * MM;
const INK = "#111111";
const LINE = "#333333";

const hasBengali = (t: string) => /[\u0980-\u09FF]/.test(t);

function setFont(doc: PDFKit.PDFDocument, text: string, bold: boolean, size: number): void {
  // Latin → built-in Helvetica; Bengali comment text → the bundled Noto (no bold face).
  doc.font(hasBengali(text) ? "NotoBengali" : bold ? "Helvetica-Bold" : "Helvetica").fontSize(size);
}

/** Draw one cell: centred (or left) text, vertically centred in the box. */
function cell(
  doc: PDFKit.PDFDocument, text: string, x: number, y: number, w: number, h: number,
  opts: { bold?: boolean; size?: number; align?: "left" | "center"; fill?: string } = {},
): void {
  if (opts.fill) doc.save().rect(x, y, w, h).fill(opts.fill).restore();
  doc.lineWidth(0.4).strokeColor(LINE).rect(x, y, w, h).stroke();
  if (!text) return;
  const size = opts.size ?? 9;
  setFont(doc, text, opts.bold ?? false, size);
  const pad = 3;
  const th = doc.heightOfString(text, { width: w - pad * 2 });
  doc.fillColor(INK).text(text, x + pad, y + Math.max(1, (h - th) / 2), { width: w - pad * 2, align: opts.align ?? "center" });
}

function drawPage(doc: PDFKit.PDFDocument, card: ReportCard, schoolLogo: boolean): void {
  const model = buildTranscriptModel(card);
  const W = doc.page.width;
  const H = doc.page.height;

  // Decorative border (4 mm inset) and the faint watermark.
  if (fs.existsSync(BORDER_PNG)) doc.image(BORDER_PNG, mm(4), mm(4), { width: W - mm(8), height: H - mm(8) });
  if (fs.existsSync(WATERMARK_PNG)) {
    const s = mm(150);
    doc.save().opacity(0.09).image(WATERMARK_PNG, (W - s) / 2, H * 0.52 - s / 2, { width: s, height: s }).restore();
  }

  const left = mm(28);
  const width = W - mm(56);
  let y = mm(30);

  // Logo at the left; title + badge centred on the PAGE, not on the space beside the logo
  // (owner 23 Dec 2026). The title box keeps the logo's width free on both sides.
  const logo = mm(24);
  if (schoolLogo && fs.existsSync(WATERMARK_PNG)) doc.image(WATERMARK_PNG, left, y + mm(2), { width: logo, height: logo });
  const titleX = left + logo + mm(3);
  doc.font("Helvetica-Bold").fontSize(16).fillColor(INK).text(card.profile.schoolName, titleX, y + mm(6.5), { width: W - 2 * titleX, align: "center" });
  const badgeW = mm(40);
  const badgeX = (W - badgeW) / 2;
  const badgeY = y + mm(16);
  doc.save().roundedRect(badgeX, badgeY, badgeW, mm(6.5), 2).fillAndStroke("#1a5aa6", "#0d3d78").restore();
  doc.font("Helvetica-Bold").fontSize(10).fillColor("#ffffff").text("Academic Transcript", badgeX, badgeY + mm(1.6), { width: badgeW, align: "center" });
  y += mm(28) + mm(9);

  // Student information (left) and grades reference (right).
  const siW = mm(108);
  const rowH = mm(7);
  const keyW = mm(19);
  const valW = (siW - 2 * keyW) / 2;
  cell(doc, "Student Information", left, y, siW, rowH, { bold: true });
  // No Shift on the printed card; the name has the full row so a long one stays inside its
  // cell, and shrinks if it still does not fit on one line (owner 23 Dec 2026).
  const pairRow = (ry: number, k1: string, v1: string, bold1: boolean, k2: string, v2: string) => {
    cell(doc, k1, left, ry, keyW, rowH, { bold: true, align: "left" });
    cell(doc, v1, left + keyW, ry, valW, rowH, { bold: bold1, size: bold1 ? 10 : 9, align: "left" });
    cell(doc, k2, left + keyW + valW, ry, keyW, rowH, { bold: true, align: "left" });
    cell(doc, v2, left + 2 * keyW + valW, ry, valW, rowH, { align: "left" });
  };
  pairRow(y + rowH, "ID", card.student.schoolId, true, "Branch", card.profile.branch);
  const nameW = siW - keyW;
  let nameSize = 10;
  setFont(doc, card.student.name, true, nameSize);
  while (nameSize > 6 && doc.widthOfString(card.student.name) > nameW - 8) {
    nameSize -= 0.5;
    doc.fontSize(nameSize);
  }
  cell(doc, "Name", left, y + rowH * 2, keyW, rowH, { bold: true, align: "left" });
  cell(doc, card.student.name, left + keyW, y + rowH * 2, nameW, rowH, { bold: true, size: nameSize, align: "left" });
  pairRow(y + rowH * 3, "Session", card.session, false, "Class", model.classLabel);

  const grW = mm(39);
  const grX = left + width - grW;
  const gh = mm(4.4);
  const gcols = [grW * 0.28, grW * 0.26, grW * 0.46];
  cell(doc, "Grades Reference", grX, y, grW, gh, { bold: true, size: 6.5 });
  ["Grade", "Point", "Marks Range"].forEach((t, i) =>
    cell(doc, t, grX + gcols.slice(0, i).reduce((a, b) => a + b, 0), y + gh, gcols[i], gh, { bold: true, size: 6.5 }));
  card.gradeScale.forEach((g, i) => {
    const gy = y + gh * (i + 2);
    const vals = [letterText(g.letter), num(g.point), `${Math.round(g.minPercent)}\u2013${Math.floor(g.maxPercent)}%`];
    vals.forEach((t, j) => cell(doc, t, grX + gcols.slice(0, j).reduce((a, b) => a + b, 0), gy, gcols[j], gh, { size: 6.5 }));
  });
  y += Math.max(rowH * 4, gh * (card.gradeScale.length + 2)) + mm(9);

  // Results table.
  const n = model.components.length;
  const wFull = 36, wObt = 48, wHigh = 46, wPt = 34, wLet = 34;
  const wComp = Math.min(52, (width - (wFull + wObt + wHigh + wPt + wLet) - 95) / Math.max(1, n));
  const wSubj = width - (wFull + wObt + wHigh + wPt + wLet) - wComp * n;
  const xs: number[] = [left];
  const widths = [wSubj, wFull, ...model.components.map(() => wComp), wObt, wHigh, wPt, wLet];
  widths.forEach((w, i) => xs.push(xs[i] + w));
  const fs9 = n > 2 ? 8.5 : 9.5;

  const h1 = mm(7);
  const h2 = mm(10);
  // Header: group row (exam name over the mark columns) + column row.
  cell(doc, "Subject", xs[0], y, widths[0], h1 + h2, { bold: true, size: fs9, align: "left" });
  cell(doc, "Full\nMarks", xs[1], y, widths[1], h1 + h2, { bold: true, size: fs9 });
  cell(doc, card.examName, xs[2], y, xs[xs.length - 1] - xs[2], h1, { bold: true, size: fs9 });
  const heads = [...model.components.map((c) => c.label.replace("Semester Final", "Semester\nFinal")), "Obtained\nMarks", "Highest\nMarks", "Grade\nPoint", "Grade\nLetter"];
  heads.forEach((t, i) => cell(doc, t, xs[2 + i], y + h1, widths[2 + i], h2, { bold: true, size: fs9 }));
  y += h1 + h2;

  const drawRow = (vals: string[], opts: { bold?: boolean; fill?: string; level?: string | null }) => {
    const first = opts.level ? `${vals[0]} (${opts.level})` : vals[0];
    setFont(doc, first, false, fs9);
    const need = doc.heightOfString(first, { width: widths[0] - 6 });
    const h = Math.max(mm(7), need + 7);
    vals.forEach((t, i) => cell(doc, i === 0 ? first : t, xs[i], y, widths[i], h, { bold: opts.bold, fill: opts.fill, size: fs9, align: i === 0 ? "left" : "center" }));
    y += h;
  };
  for (const r of model.rows) {
    drawRow([r.name, r.fullMarks, ...r.cells, r.obtained, r.highest, r.point, r.letter], { level: r.level });
  }
  drawRow(["Total/GPA", model.total.fullMarks, ...model.components.map(() => ""), model.total.obtained, "", model.total.gpa, model.total.letter], { bold: true, fill: "#f2f2f2" });

  if (model.failNote) {
    y += mm(2);
    doc.font("Helvetica").fontSize(8.5).fillColor("#333333").text(model.failNote, left, y, { width });
    y = doc.y;
  }

  // Signature (no comment box on the printed card — owner 23 Dec 2026).
  y += mm(30);
  const sigW = mm(45);
  const sigX = left + width - sigW - mm(2);
  doc.lineWidth(0.4).strokeColor(LINE).moveTo(sigX, y).lineTo(sigX + sigW, y).stroke();
  doc.font("Helvetica").fontSize(9).fillColor(INK).text("Principal's Signature", sigX, y + mm(1.5), { width: sigW, align: "center" });
}

/** One page per card, in the order given (callers sort by school ID). */
export async function renderTranscriptPdf(cards: readonly ReportCard[], title: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    const doc = new PDFDocument({ size: "A4", margin: 0, autoFirstPage: false, info: { Title: title, Creator: "SCD Hub" } });
    doc.on("data", (c: Buffer) => chunks.push(c));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
    doc.registerFont("NotoBengali", BENGALI_FONT_PATH);
    try {
      for (const card of cards) {
        doc.addPage({ size: "A4", margin: 0 });
        drawPage(doc, card, true);
      }
      doc.end();
    } catch (err) {
      reject(err);
    }
  });
}
