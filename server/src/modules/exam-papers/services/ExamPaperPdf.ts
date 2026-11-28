/**
 * Exam paper PDF (EF-5, D-#1694): a draft question paper as the Office prints it — header (school, exam term and
 * year, class, subject, full marks, time), then every section with its instruction and its questions in order.
 * Removed questions are skipped; answers, notes and review marks never print. Same pdfkit + Noto Sans Bengali
 * pipeline as the mastery homework sheet (`routes/pdfRenderer`).
 */
import path from "path";
import PDFDocument from "pdfkit";
import { ROSTER_CLASS_LABELS_BN, ROUTINE_SUBJECT_LABELS_BN } from "@scd/shared";
import type { RosterClassLevel } from "@scd/shared";
import { BENGALI_FONT, mixedText } from "../../../routes/pdfRenderer";
import { SCHOOL_PROFILE } from "../../exams/services/ReportCardService";
import { ExamPaperDraft, type IExamPaperDraft } from "../models/ExamPaperDraft";

const FONT_PATH = path.resolve(__dirname, "../../../../assets/fonts/NotoSansBengali-Regular.ttf");
const bn = (n: number | string) => String(n).replace(/[0-9]/g, (d) => "০১২৩৪৫৬৭৮৯"[Number(d)]);
const OPTION_LABELS = ["ক", "খ", "গ", "ঘ", "ঙ", "চ"];

export class ExamPaperPdfError extends Error {
  constructor(msg: string) {
    super(msg);
    this.name = "ExamPaperPdfError";
  }
}

export async function loadPaperForPdf(id: string): Promise<IExamPaperDraft> {
  const paper = await ExamPaperDraft.findById(id);
  if (!paper) throw new ExamPaperPdfError("প্রশ্নপত্রটি পাওয়া যায়নি।");
  return paper;
}

export async function renderExamPaperPdf(paper: IExamPaperDraft): Promise<{ pdf: Buffer; filename: string }> {
  const classLabel = ROSTER_CLASS_LABELS_BN[paper.classLevel as RosterClassLevel] ?? `Class ${paper.classLevel}`;
  const subjectBn = (ROUTINE_SUBJECT_LABELS_BN as Record<string, string>)[paper.subject] ?? paper.subject;

  const pdf = await new Promise<Buffer>((resolve, reject) => {
    const M = 44;
    const doc = new PDFDocument({ size: "A4", margins: { top: M, bottom: M, left: M, right: M } });
    const chunks: Buffer[] = [];
    doc.on("data", (c: Buffer) => chunks.push(c));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
    doc.registerFont(BENGALI_FONT, FONT_PATH);
    const W = 595.28 - 2 * M;
    const opts = (w = W) => ({ width: w }) as PDFKit.Mixins.TextOptions;
    const needs = (h: number) => {
      if (doc.y + h > 841.89 - M - 20) {
        doc.addPage();
        doc.x = M;
        doc.y = M;
      }
    };

    doc.fontSize(11).fillColor("#46554E");
    mixedText(doc, `${SCHOOL_PROFILE.schoolName} · ${SCHOOL_PROFILE.branch}`, opts());
    doc.fontSize(16).fillColor("#111111");
    mixedText(doc, `${paper.examNameBn} ${bn(paper.year)}`, opts());
    doc.fontSize(13);
    mixedText(doc, `${classLabel} · ${subjectBn}`, opts());
    doc.fontSize(11);
    mixedText(doc, `পূর্ণমান: ${bn(paper.fullMarks)}${paper.durationBn ? ` · সময়: ${paper.durationBn}` : ""}`, opts());
    doc.moveTo(M, doc.y + 4).lineTo(M + W, doc.y + 4).strokeColor("#111111").lineWidth(2).stroke();
    doc.x = M;
    doc.y += 14;

    for (const section of [...paper.sections].sort((a, b) => a.seq - b.seq)) {
      const items = section.items.filter((i) => !i.removed);
      needs(60);
      doc.fontSize(12).fillColor("#111111");
      mixedText(doc, `${bn(section.seq)}। ${section.instructionBn}  [${bn(section.total)}]`, opts());
      if (section.choiceNoteBn) {
        doc.fontSize(10).fillColor("#46554E");
        mixedText(doc, section.choiceNoteBn, opts());
      }
      doc.x = M;
      doc.y += 4;
      if (section.stimulusMd) {
        needs(40);
        doc.fontSize(11).fillColor("#111111");
        mixedText(doc, section.stimulusMd, opts());
        doc.x = M;
        doc.y += 6;
      }
      items.forEach((item, idx) => {
        needs(48);
        const y0 = doc.y;
        doc.fontSize(12).fillColor("#111111");
        doc.font(BENGALI_FONT).text(`${bn(idx + 1)}.`, M, y0, { width: 24 });
        doc.x = M + 24;
        doc.y = y0;
        mixedText(doc, item.text, opts(W - 24 - (section.splitMarks && item.marks ? 40 : 0)));
        if (section.splitMarks && item.marks) {
          doc.fontSize(10).font(BENGALI_FONT).text(`[${bn(item.marks)}]`, M + W - 36, y0 + 2, { width: 36, align: "right" });
        }
        doc.x = M + 24;
        item.options.forEach((opt, oi) => {
          needs(18);
          doc.fontSize(11).fillColor("#111111");
          mixedText(doc, `(${OPTION_LABELS[oi] ?? bn(oi + 1)}) ${opt}`, opts(W - 40));
        });
        doc.x = M;
        doc.y += 8;
      });
      if (section.matchRight.length > 0) {
        needs(30);
        doc.fontSize(11).fillColor("#111111");
        section.matchRight.forEach((r, ri) => {
          needs(16);
          mixedText(doc, `(${OPTION_LABELS[ri] ?? bn(ri + 1)}) ${r}`, opts(W - 24));
        });
        doc.x = M;
        doc.y += 6;
      }
      doc.y += 6;
    }
    doc.font("Helvetica").fontSize(8).fillColor("#46554E").text(paper.key, M, 841.89 - M - 12, { width: W, align: "right" });
    doc.end();
  });
  return { pdf, filename: `exam_paper_${paper.key}` };
}
