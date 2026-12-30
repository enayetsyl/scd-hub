/**
 * Set PDF renderer — GET /pdf/set/:id (J3.4, ADR-003, ADR-009).
 *
 * Renders an assembled AssessmentSet to PDF using pdfkit + NotoSansBengali.
 * Questions do NOT have rendered_markdown (ADR-006: no re-render from JSON for
 * plans; questions have no markdown surface). Instead we render structured fields
 * from each question's envelopeJson.payload directly.
 *
 * Rendered per question: number, marks, question_text, answer-carrier
 * (options for MCQ, tf_answer for T/F, blanks, pairs, answer_key/rubric
 *  rendered as meta lines for the teacher's answer sheet).
 *
 * A passage question prints under its passage (title + text, once, above the first question that uses it); a passage
 * that cannot be found is said on the paper, like a question that no longer exists (SetPassages.ts).
 *
 * Requires set:read permission (JWT in Authorization header or query param).
 */
import PDFDocument from "pdfkit";
import * as path from "path";
import type { Router, Request, Response } from "express";
import { Router as createRouter } from "express";
import { mixedText, mixedTextInBox, renderPdfTable, stripUnsupportedGlyphs, transliterateForPdf } from "../../../routes/pdfRenderer";
import { AssessmentSet } from "../models/AssessmentSet";
import { ContentArtifact } from "../../content/models/ContentArtifact";
import { buildContext, type AppContext } from "../../../context";
import { PrintRequest } from "../../printing/models/PrintRequest";
import { callerHasPermission, matchingLayout, splitPassageText, type MatchingPair } from "@scd/shared";
import { setLines, type SetLine } from "../services/SetPassages";
import type { IAssessmentSet, BasketItem } from "../models/AssessmentSet";
import type { FlattenMaps, Types } from "mongoose";

type LeanSet = FlattenMaps<IAssessmentSet> & { _id: Types.ObjectId };

const FONT_PATH = path.resolve(__dirname, "../../../../assets/fonts/NotoSansBengali-Regular.ttf");

export const setPdfRouter: Router = createRouter();

/**
 * GATE — `question_sets:export`, PLUS the print-scoped exception (D-#281): the Office holds
 * `printing:view_all` but NOT `question_sets:export`, yet it must open the paper a teacher sent to the
 * print queue. So a `printing:view_all` caller may render a set **iff a live PrintRequest
 * references it** — the narrowest widening, and cancelling the job withdraws it again.
 * Identical to the `/pdf/artifact/:id` rule; found in live testing (the Office's "Open"
 * button 403'd on every question-set job).
 */
export async function mayRenderSet(ctx: AppContext, setId: string): Promise<boolean> {
  if (!ctx.auth) return false;
  if (callerHasPermission(ctx.auth, "question_sets:export")) return true;
  if (!callerHasPermission(ctx.auth, "printing:view_all")) return false;
  const queued = await PrintRequest.exists({ setId, status: { $ne: "CANCELLED" } });
  return queued !== null;
}

setPdfRouter.get("/:id", async (req: Request, res: Response) => {
  const ctx = buildContext(req, res);
  if (!(await mayRenderSet(ctx, req.params.id))) {
    res.status(403).json({ error: "Forbidden" });
    return;
  }

  const set = await AssessmentSet.findById(req.params.id).lean() as LeanSet | null;
  if (!set) {
    res.status(404).json({ error: "Assessment set not found" });
    return;
  }
  if (set.status !== "assembled") {
    res.status(422).json({ error: "Set is not yet assembled" });
    return;
  }

  const items = (set.basketItems ?? []) as unknown as BasketItem[];

  // Fetch all question artifacts, then the lines as printed (passage questions together, one passage lookup)
  const artifactIds = items.map((item) => item.artifactId);
  const payloadById = new Map<string, Record<string, unknown>>();
  const artifacts = await ContentArtifact.find({ _id: { $in: artifactIds } }).lean();
  for (const a of artifacts) {
    payloadById.set(a._id.toString(), ((a.envelopeJson as Record<string, unknown>).payload ?? {}) as Record<string, unknown>);
  }
  const lines = await setLines(items, payloadById);

  // Answer-key vs student-copy toggles (J3.4, default OFF = student copy). The client
  // sends answers=1 / marks=1 from the Set-detail switches; absent params → student paper.
  const truthy = (v: unknown): boolean => v === "1" || v === "true";
  const opts: RenderOptions = {
    showAnswers: truthy(req.query.answers),
    showMarks: truthy(req.query.marks),
    whenLine: await asWhenLine(set, lines.map((l) => ({ no: l.no, marks: l.item.marks }))),
  };

  // Isolate the render: a renderer/font failure returns 500 instead of rejecting
  // out of the async handler and crashing the Node process (Express 4 quirk).
  try {
    const pdfBuffer = await renderSetToPdf(set, lines, opts);
    const filename = `set_${req.params.id}.pdf`;
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `inline; filename="${filename}"`);
    res.setHeader("Content-Length", pdfBuffer.byteLength);
    res.send(pdfBuffer);
  } catch (err) {
    console.error(`PDF render failed for set ${req.params.id}:`, err);
    res.status(500).json({ error: "Could not generate the PDF" });
  }
});

// ---------------------------------------------------------------------------
// PDF renderer
// ---------------------------------------------------------------------------

interface RenderOptions {
  /** Render answer carriers (MCQ ✓, T/F answer, accepted blanks, matched pairs, keys). */
  showAnswers: boolean;
  /** Render per-question [marks] and the total-marks meta line. */
  showMarks: boolean;
  /** AL-6b: "কবে করবে: …" for an AS set whose tracker item carries a 2027 day split; null otherwise. */
  whenLine?: string | null;
}

/**
 * AL-6b (§4.4): the untailored weekly-assignment sheet printed from its set says when to do it, like the tailored one.
 * Only with the 2027 release switch on and only when the item that uses this set holds a split.
 */
export async function asWhenLine(set: Pick<LeanSet, "_id" | "setType">, items: { marks: number; no?: number }[]): Promise<string | null> {
  if (set.setType !== "AS") return null;
  const { isLoop2027On } = await import("../services/QuestionUseService");
  if (!(await isLoop2027On())) return null;
  const { AssignmentItem } = await import("../../trackers/models/AssignmentItem");
  const it = await AssignmentItem.findOne({ setId: set._id, doOnDay: { $exists: true, $ne: null } }).sort({ dueDate: -1 }).select("doOnDay minutesByDay").lean();
  if (!it?.doOnDay) return null;
  const { budgetPolicy, childDayLabel } = await import("../../mastery/assignmentBudget");
  const label = childDayLabel("bn", it.doOnDay, items.map((x, i) => ({ no: x.no ?? i + 1, marks: x.marks })), it.minutesByDay?.FRI ?? 0, (await budgetPolicy()).minutesPerMark);
  return label ? `কবে করবে: ${label}` : null;
}

export async function renderSetToPdf(
  set: LeanSet,
  lines: SetLine<BasketItem>[],
  opts: RenderOptions,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];

    const setTypeName = set.setType === "CT" ? "শ্রেণি পরীক্ষা" :
                        set.setType === "HW" ? "বাড়ির কাজ" : "অ্যাসাইনমেন্ট";
    const totalMarks = typeof set.totalMarks === "number" ? set.totalMarks :
      lines.reduce((s, l) => s + l.item.marks, 0);

    const doc = new PDFDocument({
      margin: 50,
      size: "A4",
      info: {
        Title: opts.showMarks ? `${setTypeName} — ${totalMarks} marks` : setTypeName,
        Creator: "SCD Hub",
      },
    });

    doc.on("data", (chunk: Buffer) => chunks.push(chunk));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);

    doc.registerFont("NotoSansBengali", FONT_PATH);
    doc.font("NotoSansBengali");

    // Title block
    doc.fontSize(16);
    mixedText(doc, setTypeName, { align: "center" });
    doc.moveDown(0.2);

    const metaLine: string[] = [];
    if (set.setType === "CT") {
      if (totalMarks && opts.showMarks) metaLine.push(`মোট নম্বর: ${totalMarks}`);
      if (set.durationMinutes) metaLine.push(`সময়: ${set.durationMinutes} মিনিট`);
    } else {
      if (set.dueDate) {
        const due = (set.dueDate as unknown as Date);
        metaLine.push(`জমার তারিখ: ${due instanceof Date ? due.toLocaleDateString("bn-BD") : String(due)}`);
      }
    }
    if (opts.whenLine) metaLine.push(opts.whenLine);
    if (metaLine.length > 0) {
      doc.fontSize(10);
      mixedText(doc, metaLine.join("   |   "), { align: "center" });
      doc.moveDown(0.3);
    }

    // Separator
    doc.moveTo(50, doc.y).lineTo(doc.page.width - 50, doc.y).stroke().moveDown(0.5);

    // Questions, each passage above the first question that uses it
    const heightOf = measurer(doc);
    for (const line of lines) {
      const draw = (d: PDFKit.PDFDocument) => {
        if (line.startsPassage) renderPassage(d, line);
        if (line.payload) {
          renderQuestion(d, line.printNo, line.item.marks, line.payload, opts);
          return;
        }
        // Q3.6 (D-#508): the question this set cites no longer exists. Render a VISIBLE gap
        // rather than skipping silently — a silent `continue` renumbers every later question
        // and hands out a paper that looks complete but isn't.
        d.fontSize(11);
        mixedText(d, `${line.printNo}. [প্রশ্নটি আর নেই]`, { lineGap: 2 });
        d.moveDown(0.6);
      };
      // A passage stays on one page with its first question whenever the two fit on a page.
      if (line.startsPassage) {
        const h = heightOf(draw);
        const bottom = doc.page.height - doc.page.margins.bottom;
        if (doc.y + h > bottom && h <= bottom - doc.page.margins.top) doc.addPage();
      }
      draw(doc);
    }

    doc.end();
  });
}

/**
 * How tall a block will be: drawn once on a scratch document with one very tall page, so tables, Arabic lines and
 * font changes measure exactly as they print. A block taller than that page measures as Infinity.
 */
function measurer(doc: PDFKit.PDFDocument): (draw: (d: PDFKit.PDFDocument) => void) => number {
  let scratch: PDFKit.PDFDocument | null = null;
  return (draw) => {
    if (!scratch) {
      scratch = new PDFDocument({ size: [doc.page.width, 14_000], margins: doc.page.margins });
      scratch.registerFont("NotoSansBengali", FONT_PATH);
    }
    scratch.font("NotoSansBengali");
    scratch.x = scratch.page.margins.left;
    scratch.y = scratch.page.margins.top;
    const page = scratch.page;
    draw(scratch);
    return scratch.page === page ? scratch.y - page.margins.top : Infinity;
  };
}

const PASSAGE_PROBLEM_BN = {
  MISSING: "[এই প্রশ্নের অনুচ্ছেদটি পাওয়া যায়নি]",
  PICTURES: "[এই অংশের ছবি এখানে ছাপা হয়নি]",
} as const;

/** The passage of a question: its title and text between two thin rules, line breaks and tables kept. */
function renderPassage(doc: PDFKit.PDFDocument, line: SetLine<unknown>): void {
  const clean = (t: string) => transliterateForPdf(stripUnsupportedGlyphs(t.replace(/\t/g, "    ")));
  const left = doc.page.margins.left;
  const rule = () => {
    doc.moveTo(left, doc.y).lineTo(doc.page.width - doc.page.margins.right, doc.y).lineWidth(0.5).strokeColor("#999999").stroke();
    doc.lineWidth(1).strokeColor("#000000");
  };
  rule();
  doc.moveDown(0.3);
  if (line.passageText && line.passageTitle) {
    doc.fontSize(12);
    mixedText(doc, clean(line.passageTitle), { align: "center" });
    doc.moveDown(0.2);
  }
  for (const seg of splitPassageText(line.passageText ?? "")) {
    if (seg.kind === "table") {
      doc.moveDown(0.2);
      renderPdfTable(doc, seg.rows.map((r) => r.map(clean)), seg.hasHeader, 1.15);
      continue;
    }
    doc.fontSize(11);
    for (const l of seg.text.split("\n")) {
      if (l.trim()) mixedText(doc, clean(l), { lineGap: 2 });
      else doc.moveDown(0.5);
    }
  }
  if (line.passageProblem) {
    doc.fontSize(11);
    mixedText(doc, PASSAGE_PROBLEM_BN[line.passageProblem], { lineGap: 2 });
  }
  doc.moveDown(0.3);
  rule();
  doc.moveDown(0.4);
}

export function renderQuestion(
  doc: PDFKit.PDFDocument,
  num: number | string,
  marks: number,
  payload: Record<string, unknown>,
  opts: RenderOptions,
): void {
  const questionText = String(payload.question_text ?? "");
  const questionType = String(payload.question_type ?? "");

  // Question stem line (mixed Bengali/Latin via the shared fallback renderer)
  doc.fontSize(11);
  const marksSuffix = opts.showMarks ? `   [${marks} marks]` : "";
  // A matching stem must not sit alone at the foot of a page with its rows on the next one:
  // keep room for the stem plus about two rows, or start a new page.
  if (questionType === "matching") {
    const usable = doc.page.width - doc.page.margins.left - doc.page.margins.right;
    const stemH = doc.heightOfString(`${num}. ${questionText}${marksSuffix}`, { width: usable });
    if (doc.y + stemH + 40 > doc.page.height - doc.page.margins.bottom) doc.addPage();
  }
  mixedText(doc, `${num}. ${questionText}${marksSuffix}`, { lineGap: 2 });
  doc.moveDown(0.2);

  // MCQ options are part of the QUESTION (students need them), so they always render;
  // the ✓ on the correct option is the ANSWER, gated by showAnswers. Every other
  // carrier IS the answer, so the whole block is gated.
  if (questionType === "mcq") {
    const options = (payload.options as Array<Record<string, unknown>>) ?? [];
    for (const opt of options) {
      const isCorrect = opts.showAnswers && opt.is_correct ? " ✓" : "";
      doc.fontSize(10);
      mixedText(doc, `    ${String(opt.option_id ?? "")}. ${String(opt.text ?? "")}${isCorrect}`, { lineGap: 1 });
    }
  } else if (opts.showAnswers && questionType === "true_false") {
    const answer = payload.tf_answer === true ? "সত্য (True)" : "মিথ্যা (False)";
    doc.fontSize(10);
    mixedText(doc, `    উত্তর: ${answer}`, { lineGap: 1 });
  } else if (opts.showAnswers && questionType === "fill_blank") {
    const blanks = (payload.blanks as Array<Record<string, unknown>>) ?? [];
    for (const b of blanks) {
      const accepted = Array.isArray(b.accepted) ? (b.accepted as string[]).join(" / ") : "";
      doc.fontSize(10);
      mixedText(doc, `    শূন্যস্থান ${String(b.blank_no ?? "")}: ${accepted}`, { lineGap: 1 });
    }
  } else if (questionType === "matching") {
    // Both columns are part of the QUESTION (the child cannot answer without them), so
    // they print on the student copy too; the key is the ANSWER, gated by showAnswers.
    const layout = matchingLayout(payload.pairs as MatchingPair[] | undefined, String(payload.qid ?? questionText));
    const left = doc.page.margins.left + 14;
    const colW = (doc.page.width - doc.page.margins.left - doc.page.margins.right - 14) / 2 - 8;
    const rightX = left + colW + 16;
    doc.fontSize(10);
    for (let i = 0; i < layout.left.length; i++) {
      const lt = `${layout.left[i].label}. ${layout.left[i].text}`;
      const rt = `${layout.right[i].label}. ${layout.right[i].text}`;
      // Measure first, so a row never splits across pages (also covers the Arabic pageBreak:false path).
      const h = Math.max(doc.heightOfString(lt, { width: colW }), doc.heightOfString(rt, { width: colW })) + 3;
      if (doc.y + h > doc.page.height - doc.page.margins.bottom) doc.addPage();
      const y = doc.y;
      mixedTextInBox(doc, lt, left, y, colW, { lineGap: 1 });
      mixedTextInBox(doc, rt, rightX, y, colW, { lineGap: 1 });
      doc.x = doc.page.margins.left;
      doc.y = y + h;
    }
    if (opts.showAnswers) {
      doc.fontSize(10);
      // "→" is in neither PDF font (it prints as an empty box), so the printed key uses "=" and "-".
      for (const k of layout.key) mixedText(doc, `    ${k.left} = ${k.right}  (${k.leftText} - ${k.rightText})`, { lineGap: 1 });
    }
  } else if (opts.showAnswers && questionType === "short_answer") {
    const ak = (payload.answer_key ?? {}) as Record<string, unknown>;
    const accepted = Array.isArray(ak.accepted) ? (ak.accepted as string[]).join(" / ") : "";
    doc.fontSize(10);
    mixedText(doc, `    উত্তর: ${accepted}`, { lineGap: 1 });
    if (ak.model_note) {
      doc.fontSize(9).fillColor("#444444");
      mixedText(doc, `    নোট: ${String(ak.model_note)}`, { lineGap: 1 });
      doc.fillColor("#000000");
    }
  } else if (opts.showAnswers && questionType === "descriptive") {
    // model_answer, rubric, or both (D-#529). Rubric-only items keep the pointer line.
    const ma = (payload.model_answer ?? {}) as Record<string, unknown>;
    const maText = typeof ma.text === "string" ? ma.text : "";
    const keyPoints = Array.isArray(ma.key_points) ? (ma.key_points as string[]) : [];
    if (maText || keyPoints.length) {
      if (maText) {
        doc.fontSize(10);
        mixedText(doc, `    নমুনা উত্তর: ${maText}`, { lineGap: 1 });
      }
      if (keyPoints.length) {
        doc.fontSize(9).fillColor("#444444");
        mixedText(doc, "    মূল বিষয়:", { lineGap: 1 });
        for (const p of keyPoints) {
          mixedText(doc, `      • ${p}`, { lineGap: 1 });
        }
        doc.fillColor("#000000");
      }
    } else {
      doc.fontSize(10).fillColor("#444444");
      mixedText(doc, "    [বর্ণনামূলক — রুব্রিক দেখুন]", { lineGap: 1 });
      doc.fillColor("#000000");
    }
  }

  doc.moveDown(0.5);
}
