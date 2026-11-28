/**
 * GET /pdf/exam-paper/:draftId — a draft exam paper as printed (EF-5, D-#1694). Under the existing `/pdf` prefix
 * (Caddy @api). Auth: `exam_papers:manage` (any status — a preview) or the Office (`printing:view_all`) once the
 * paper is FINAL or a live print job references it (the narrowest widening, as `/pdf/mastery-homework`).
 */
import type { Router, Request, Response } from "express";
import { Router as createRouter } from "express";
import { Types } from "mongoose";
import { callerHasPermission } from "@scd/shared";
import { buildContext } from "../../../context";
import { PrintRequest } from "../../printing/models/PrintRequest";
import { ExamPaperPdfError, loadPaperForPdf, renderExamPaperPdf } from "../services/ExamPaperPdf";

export const examPaperPdfRouter: Router = createRouter();

examPaperPdfRouter.get("/:draftId", async (req: Request, res: Response) => {
  const ctx = buildContext(req, res);
  if (!ctx.auth) {
    res.status(401).json({ error: "Unauthenticated" });
    return;
  }
  const manage = callerHasPermission(ctx.auth, "exam_papers:manage");
  const office = callerHasPermission(ctx.auth, "printing:view_all");
  if (!manage && !office) {
    res.status(403).json({ error: "Forbidden" });
    return;
  }
  if (!Types.ObjectId.isValid(req.params.draftId)) {
    res.status(404).json({ error: "প্রশ্নপত্রটি পাওয়া যায়নি।" });
    return;
  }
  try {
    const paper = await loadPaperForPdf(req.params.draftId);
    if (!manage) {
      const live = paper.status === "FINAL" || (await PrintRequest.exists({ examPaperDraftId: paper._id, status: { $ne: "CANCELLED" } }));
      if (!live) {
        res.status(403).json({ error: "Forbidden" });
        return;
      }
    }
    const out = await renderExamPaperPdf(paper);
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `inline; filename="${out.filename}.pdf"`);
    res.setHeader("Content-Length", out.pdf.byteLength);
    res.send(out.pdf);
  } catch (err) {
    if (err instanceof ExamPaperPdfError) {
      res.status(404).json({ error: err.message });
      return;
    }
    console.error(`Exam paper PDF failed for ${req.params.draftId}:`, err);
    res.status(500).json({ error: "Could not generate the PDF" });
  }
});
