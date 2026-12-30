/**
 * ExamScript (EF-3, D-#1692) — the scan of ONE student's answer script for ONE exam paper.
 * Identity plane (named papers); NO corpus path (ADR-005). A row exists only once something
 * was done for the student: pages attached (`fileIds`) or the paper marked missing. A student
 * with no row is simply "not scanned yet" — the archive gate counts those.
 *
 * A guardian sees the pages only after the paper is released by a publish and while it is not held
 * (D-#1750, `isScriptGuardianVisible` in services/ExamScriptPublishService.ts). Old rows: neither.
 */
import { Schema, model, Document, Types } from "mongoose";

export interface IExamScript extends Document {
  _id: Types.ObjectId;
  examId: Types.ObjectId;
  paperId: Types.ObjectId;
  studentId: Types.ObjectId;
  /** StoredFile kind exam_script, in page order. */
  fileIds: Types.ObjectId[];
  /** The paper never came (absent, lost) — resolves the student without pages. */
  missing: boolean;
  missingNote?: string | null;
  scannedBy?: Types.ObjectId | null;
  scannedAt?: Date | null;
  /** Set by a publish; cleared by a hold or any change to the pages. */
  releasedAt?: Date | null;
  /** The publish number that released it (one message per child per number). */
  releasedSeq?: number | null;
  /** Kept back from guardians. `note` is for staff only. */
  hold?: { at: Date; by: Types.ObjectId; note: string } | null;
  createdAt: Date;
  updatedAt: Date;
}

const ExamScriptSchema = new Schema<IExamScript>(
  {
    examId: { type: Schema.Types.ObjectId, ref: "Exam", required: true },
    paperId: { type: Schema.Types.ObjectId, ref: "ExamPaper", required: true },
    studentId: { type: Schema.Types.ObjectId, ref: "Student", required: true },
    fileIds: { type: [Schema.Types.ObjectId], ref: "StoredFile", default: [] },
    missing: { type: Boolean, default: false },
    missingNote: { type: String, default: null, trim: true },
    scannedBy: { type: Schema.Types.ObjectId, ref: "User", default: null },
    scannedAt: { type: Date, default: null },
    releasedAt: { type: Date },
    releasedSeq: { type: Number },
    hold: {
      type: new Schema(
        {
          at: { type: Date, required: true },
          by: { type: Schema.Types.ObjectId, ref: "User", required: true },
          note: { type: String, required: true, trim: true },
        },
        { _id: false },
      ),
      default: undefined,
    },
  },
  { timestamps: true },
);

ExamScriptSchema.index({ paperId: 1, studentId: 1 }, { unique: true });
ExamScriptSchema.index({ examId: 1 });
ExamScriptSchema.index({ fileIds: 1 });

export const ExamScript = model<IExamScript>("ExamScript", ExamScriptSchema);
