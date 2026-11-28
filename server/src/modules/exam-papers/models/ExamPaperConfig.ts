import { Schema, model, Document, Types } from "mongoose";

/**
 * ExamPaperConfig (EF-4, D-#1693) — the school-wide settings of the exam paper bank.
 *
 * Today one setting: the DEFAULT REVIEWER of a draft paper. A draft imported without a reviewer
 * is given to this person, and "ডিফল্ট রিভিউয়ার দিন" gives it to every non-final draft with no
 * reviewer. The Principal changes it on the draft papers screen; no name is hard-coded.
 *
 * At most ONE row (`key: "SINGLETON"`, same pattern as LessonProgressConfig); a missing row means
 * "no default" (read-time default, never seeded by a startup write). Staff-only; no corpus path.
 */
export interface IExamPaperConfig extends Document {
  _id: Types.ObjectId;
  key: string;
  examPaperDefaultReviewerUserId?: Types.ObjectId | null;
  updatedBy?: Types.ObjectId | null;
  createdAt: Date;
  updatedAt: Date;
}

const ExamPaperConfigSchema = new Schema<IExamPaperConfig>(
  {
    key: { type: String, required: true, unique: true, default: "SINGLETON" },
    examPaperDefaultReviewerUserId: { type: Schema.Types.ObjectId, ref: "User", default: null },
    updatedBy: { type: Schema.Types.ObjectId, ref: "User", default: null },
  },
  { timestamps: true },
);

export const ExamPaperConfig = model<IExamPaperConfig>("ExamPaperConfig", ExamPaperConfigSchema);
