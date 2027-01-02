/**
 * AL-4 (docs/prd-academic-loop-2027.md §3.1, AC-B3): the class homework sheet as printed — ONE sheet for the whole
 * শাখা (the Office prints it CLASS_PRESENT copies): the school header, class / শাখা / subject / date, a name + student
 * ID line to fill in, each question with its marks and an answer box, then the free lines (R22) the teacher added.
 *
 * Questions are read from the PAPER, not re-picked: bank items print the bank question's own text, teacher items their
 * own text. The class-homework twin of `renderExtraHomeworkPdf` (one page per child) — that renderer is untouched.
 */
import path from "path";
import { Types } from "mongoose";
import PDFDocument from "pdfkit";

import { HW_SUBJECT_LABELS_BN, HOMEWORK_FREE_LINE_KIND_LABELS_BN, callerHasPermission, matchingLayout, type MatchingPair } from "@scd/shared";
import type { HomeworkFreeLineKind } from "@scd/shared";
import { ContentArtifact } from "../../content/models/ContentArtifact";
import { HomeworkItem } from "../../trackers/models/HomeworkItem";
import { PrintRequest } from "../../printing/models/PrintRequest";
import { BENGALI_FONT, mixedText, mixedTextInBox } from "../../../routes/pdfRenderer";
import { SCHOOL_PROFILE } from "../../exams/services/ReportCardService";
import { MasteryPaper, type IMasteryPaper } from "../models/MasteryPaper";
import { MasteryWorkError, assertMayWork, type Auth } from "./MasteryWorkService";
import { sectionLabel } from "./MasteryDiagnosisService";
import { stemsFor } from "./MasteryAssignmentService";
import { printLabel, printPlan } from "../parts";

const FONT_PATH = path.resolve(__dirname, "../../../../assets/fonts/NotoSansBengali-Regular.ttf");
const bn = (n: number | string) => String(n).replace(/[0-9]/g, (d) => "০১২৩৪৫৬৭৮৯"[Number(d)]);

/**
 * Who may render the sheet: a `mastery:view` holder with the row rule (the subject teacher, today's substitute, or
 * `mastery:edit_all`) — or the Office (`printing:view_all`) while a live print request references the paper, the
 * narrowest widening (the `/pdf/set` rule): cancelling the job withdraws it again.
 */
export async function loadPaperForPdf(paperId: string, auth: Auth): Promise<IMasteryPaper> {
  // The Office's print row carries the Mongo id; the teacher's screens use the paperId code — accept both.
  const paper = Types.ObjectId.isValid(paperId) ? await MasteryPaper.findById(paperId) : await MasteryPaper.findOne({ paperId });
  if (!paper) throw new MasteryWorkError("এই কাজটি পাওয়া যায়নি।");
  if (callerHasPermission(auth, "printing:view_all")) {
    if (await PrintRequest.exists({ masteryPaperId: paper._id, status: { $ne: "CANCELLED" } })) return paper;
  }
  await assertMayWork(auth, paper.sectionId, paper.subject, paper.date);
  return paper;
}

/** What the child needs besides the stem (student copy: no answers): MCQ option lines or matching rows. */
export interface BankBody {
  options: string[];
  rows: { left: string; right: string }[];
}

export function bankBodyParts(payload: Record<string, unknown>): BankBody {
  const type = String(payload.question_type ?? "");
  const body: BankBody = { options: [], rows: [] };
  if (type === "mcq") {
    for (const o of (payload.options as Array<Record<string, unknown>> | undefined) ?? []) body.options.push(`${String(o.option_id ?? "")}. ${String(o.text ?? "")}`);
  } else if (type === "matching") {
    const l = matchingLayout(payload.pairs as MatchingPair[] | undefined, String(payload.qid ?? payload.question_text ?? ""));
    for (let i = 0; i < l.left.length; i++) body.rows.push({ left: `${l.left[i].label}. ${l.left[i].text}`, right: `${l.right[i].label}. ${l.right[i].text}` });
  }
  return body;
}

/** Plain-text form of the body (used by the tests). */
export function bankQuestionBody(payload: Record<string, unknown>): string {
  const b = bankBodyParts(payload);
  return [...b.options, ...b.rows.map((r) => `${r.left}      ${r.right}`)].join("\n");
}

export async function renderHomeworkPaperPdf(paperId: string, auth: Auth): Promise<{ pdf: Buffer; filename: string }> {
  const paper = await loadPaperForPdf(paperId, auth);
  if (paper.extra || (paper.source !== "HW" && paper.source !== "AS")) throw new MasteryWorkError("এটি বাড়ির কাজ বা অ্যাসাইনমেন্টের শিট নয়।");
  const item = paper.links?.hwItemId ? await HomeworkItem.findById(paper.links.hwItemId).select("freeLines description").lean() : null;
  const bankIds = paper.items.flatMap((i) => (i.artifactId ? [i.artifactId] : []));
  const [label, stems, arts] = await Promise.all([
    sectionLabel(paper.sectionId),
    stemsFor(paper.items),
    bankIds.length ? ContentArtifact.find({ _id: { $in: bankIds } }).select("envelopeJson.payload").lean() : Promise.resolve([]),
  ]);
  // A bank MCQ also prints its options and a matching item both columns (the child needs them to answer).
  const payloadOf = (a: { envelopeJson?: unknown }) => ((a.envelopeJson as Record<string, unknown>)?.payload ?? {}) as Record<string, unknown>;
  const textOf = new Map(arts.map((a) => [String(a._id), String(payloadOf(a).question_text ?? "")]));
  const bodyOf = new Map(arts.map((a) => [String(a._id), bankBodyParts(payloadOf(a))]));
  const subjectBn = (HW_SUBJECT_LABELS_BN as Record<string, string>)[paper.subject] ?? paper.subject;
  const date = paper.date.toISOString().slice(0, 10);
  const total = paper.items.reduce((s, i) => s + i.marks, 0);

  const pdf = await new Promise<Buffer>((resolve, reject) => {
    const M = 44;
    const doc = new PDFDocument({ size: "A4", margins: { top: M, bottom: M, left: M, right: M } });
    const chunks: Buffer[] = [];
    doc.on("data", (c: Buffer) => chunks.push(c));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
    doc.registerFont(BENGALI_FONT, FONT_PATH);
    const W = 595.28 - 2 * M;

    doc.fontSize(11).fillColor("#46554E");
    mixedText(doc, `${SCHOOL_PROFILE.schoolName} · ${SCHOOL_PROFILE.branch}`, { width: W } as PDFKit.Mixins.TextOptions);
    doc.fontSize(17).fillColor("#111111");
    mixedText(doc, `${paper.title ?? (paper.source === "AS" ? "অ্যাসাইনমেন্ট" : "বাড়ির কাজ")} · ${subjectBn}`, { width: W } as PDFKit.Mixins.TextOptions);
    doc.fontSize(11);
    mixedText(doc, `${label.className} ${label.sectionName} · তারিখ: ${bn(date)} · পূর্ণমান: ${bn(total)}`, { width: W } as PDFKit.Mixins.TextOptions);
    doc.fontSize(11).text("নাম: ______________________   আইডি: ____________", M, doc.y + 4, { width: W });
    doc.moveTo(M, doc.y + 4).lineTo(M + W, doc.y + 4).strokeColor("#111111").lineWidth(2).stroke();
    doc.x = M;
    doc.y += 14;

    const needs = (h: number) => {
      if (doc.y + h > 841.89 - M - 20) {
        doc.addPage();
        doc.x = M;
        doc.y = M;
      }
    };
    const question = (lbl: string, text: string, marks: number, indent = 24, body?: BankBody) => {
      const qW = W - indent - 60;
      const boxH = marks <= 1 ? 26 : 48;
      const colW = (qW - 10) / 2;
      const opts = body?.options ?? [];
      const rows = body?.rows ?? [];
      // Estimate the whole item (stem + options/columns + answer box) so it stays on one page.
      doc.font(BENGALI_FONT).fontSize(12);
      const stemH = Math.max(doc.heightOfString(text, { width: qW }), 16);
      doc.fontSize(11);
      const optH = opts.map((o) => doc.heightOfString(o, { width: qW - 10 }) + 2);
      const rowH = rows.map((r) => Math.max(doc.heightOfString(r.left, { width: colW }), doc.heightOfString(r.right, { width: colW })) + 3);
      const sum = (xs: number[]) => xs.reduce((t, x) => t + x, 0);
      needs(stemH + 6 + sum(optH) + sum(rowH) + boxH + 16);
      const y0 = doc.y;
      doc.fontSize(12).fillColor("#111111");
      if (lbl) doc.font(BENGALI_FONT).text(lbl, M, y0, { width: indent });
      doc.x = M + indent;
      doc.y = y0;
      mixedText(doc, text, { width: qW } as PDFKit.Mixins.TextOptions);
      let after = Math.max(doc.y, y0 + 16);
      doc.fontSize(11);
      opts.forEach((o, i) => {
        mixedTextInBox(doc, o, M + indent + 10, after, qW - 10);
        after += optH[i];
      });
      rows.forEach((r, i) => {
        mixedTextInBox(doc, r.left, M + indent, after, colW);
        mixedTextInBox(doc, r.right, M + indent + colW + 10, after, colW);
        after += rowH[i];
      });
      doc.rect(M + W - 52, y0, 52, 22).strokeColor("#9AA59F").lineWidth(0.8).stroke();
      doc.fontSize(9).fillColor("#46554E").font(BENGALI_FONT).text(`/${bn(marks)}`, M + W - 52, y0 + 6, { width: 52, align: "center" });
      doc.rect(M + indent, after + 4, qW, boxH).strokeColor("#9AA59F").lineWidth(0.8).stroke();
      doc.x = M;
      doc.y = after + boxH + 12;
    };
    const stem = (n: number, ref: string) => {
      const s = stems.get(ref);
      needs(60);
      const y0 = doc.y;
      doc.fontSize(12).fillColor("#111111");
      doc.font(BENGALI_FONT).text(`${bn(n)}.`, M, y0, { width: 24 });
      doc.x = M + 24;
      doc.y = y0;
      mixedText(doc, s ? [s.title, s.content].filter(Boolean).join("\n") : ref, { width: W - 24 - 60 } as PDFKit.Mixins.TextOptions);
      doc.x = M;
      doc.y = Math.max(doc.y, y0 + 16) + 6;
    };

    for (const line of printPlan(paper.items, 0)) {
      const aid = line.item.artifactId ? String(line.item.artifactId) : "";
      const stemText = line.item.textBn ?? (aid ? textOf.get(aid) : "") ?? "";
      const body = aid ? bodyOf.get(aid) : undefined;
      const text = stemText;
      if (line.stimulusRef && line.startsGroup) stem(line.no, line.stimulusRef);
      if (line.partLabel) question(printLabel(bn(line.no), line.partLabel), text, line.item.marks, 44, body);
      else if (line.stimulusRef) question("", text, line.item.marks, 24, body);
      else question(`${bn(line.no)}.`, text, line.item.marks, 24, body);
    }
    const lines = item?.freeLines ?? [];
    if (lines.length > 0) {
      needs(40);
      doc.fontSize(12).fillColor("#111111").font(BENGALI_FONT).text("অন্যান্য কাজ", M, doc.y, { width: W });
      doc.y += 4;
      lines.forEach((l, i) => {
        needs(24);
        mixedText(doc, `${bn(i + 1)}. [${HOMEWORK_FREE_LINE_KIND_LABELS_BN[l.kind as HomeworkFreeLineKind] ?? l.kind}] ${l.textBn}`, { width: W } as PDFKit.Mixins.TextOptions);
        doc.y += 4;
      });
    }
    doc.font("Helvetica").fontSize(8).fillColor("#46554E").text(paper.paperId, M, 841.89 - M - 12, { width: W, align: "right" });
    doc.end();
  });
  return { pdf, filename: `homework_${paper.paperId}` };
}

