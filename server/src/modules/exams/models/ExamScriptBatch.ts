/**
 * ExamScriptBatch — one bundle of answer scripts given to one teacher to check (MK-2,
 * docs: .claude/plans/exam-script-checking.md).
 *
 * Office hands a teacher the scripts of SOME students of one paper (e.g. 10 of Class 3 Bangla).
 * `round` 1 is the first check, 2 the second (a DIFFERENT teacher), 3 only when Office asks.
 * The physical handover is recorded by the existing custody chain (CHECK_ISSUE / RECHECK_ISSUE);
 * this row only adds WHICH students the bundle holds and where the bundle is in its life:
 *
 *   ISSUED → ACCEPTED (teacher's own count agreed to the handover) → SUBMITTED (MK-3)
 *          → RETURNED (MK-3, Office received the scripts back)    · or CANCELLED at ISSUED/ACCEPTED.
 *
 * Staff-only operational record; no corpus path (ADR-005).
 */
import { Schema, model, Document, Types } from "mongoose";

export const SCRIPT_BATCH_STATUSES = ["ISSUED", "ACCEPTED", "SUBMITTED", "RETURNED", "CANCELLED"] as const;
export type ScriptBatchStatus = (typeof SCRIPT_BATCH_STATUSES)[number];

/** Statuses that still hold the student's slot for that round. */
export const SCRIPT_BATCH_OPEN: readonly ScriptBatchStatus[] = ["ISSUED", "ACCEPTED", "SUBMITTED", "RETURNED"];

export const SCRIPT_BATCH_ROUNDS = [1, 2, 3] as const;
export type ScriptBatchRound = (typeof SCRIPT_BATCH_ROUNDS)[number];

export interface IExamScriptBatch extends Document {
  _id: Types.ObjectId;
  examId: Types.ObjectId;
  paperId: Types.ObjectId;
  round: ScriptBatchRound;
  teacherUserId: Types.ObjectId;
  studentIds: Types.ObjectId[];
  status: ScriptBatchStatus;
  issuedBy: Types.ObjectId;
  issuedAt: Date;
  /** The CHECK_ISSUE / RECHECK_ISSUE custody event that carries the count. */
  issueCustodyEventId?: Types.ObjectId;
  acceptedAt?: Date;
  /** What the teacher counted when accepting (may differ from studentIds.length → custody DISPUTED). */
  acceptedCount?: number;
  submittedAt?: Date;
  returnedAt?: Date;
  receivedBy?: Types.ObjectId;
  /** MK-3: the CHECK_RETURN / RECHECK_RETURN custody event. */
  returnCustodyEventId?: Types.ObjectId;
  cancelledAt?: Date;
  cancelledBy?: Types.ObjectId;
  cancelReason?: string;
  /** One handover spanning several classes (e.g. every Book 1 Arabic script): the per-class batches
   *  share this id, so the teacher accepts / submits / returns them once and Office receives once. */
  groupId?: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const ExamScriptBatchSchema = new Schema<IExamScriptBatch>(
  {
    examId: { type: Schema.Types.ObjectId, ref: "Exam", required: true },
    paperId: { type: Schema.Types.ObjectId, ref: "ExamPaper", required: true },
    round: { type: Number, enum: [1, 2, 3], required: true },
    teacherUserId: { type: Schema.Types.ObjectId, ref: "User", required: true },
    studentIds: { type: [{ type: Schema.Types.ObjectId, ref: "Student" }], required: true },
    status: { type: String, enum: SCRIPT_BATCH_STATUSES, required: true, default: "ISSUED" },
    issuedBy: { type: Schema.Types.ObjectId, required: true },
    issuedAt: { type: Date, required: true, default: () => new Date() },
    issueCustodyEventId: { type: Schema.Types.ObjectId, ref: "ExamCustodyEvent" },
    acceptedAt: { type: Date },
    acceptedCount: { type: Number, min: 0 },
    submittedAt: { type: Date },
    returnedAt: { type: Date },
    receivedBy: { type: Schema.Types.ObjectId },
    returnCustodyEventId: { type: Schema.Types.ObjectId, ref: "ExamCustodyEvent" },
    cancelledAt: { type: Date },
    cancelledBy: { type: Schema.Types.ObjectId },
    cancelReason: { type: String, trim: true },
    groupId: { type: Schema.Types.ObjectId },
  },
  { timestamps: true },
);

ExamScriptBatchSchema.index({ paperId: 1, round: 1, status: 1 });
// "My scripts" — the teacher's list.
ExamScriptBatchSchema.index({ teacherUserId: 1, status: 1 });
ExamScriptBatchSchema.index({ examId: 1 });
ExamScriptBatchSchema.index({ groupId: 1 }, { sparse: true });

export const ExamScriptBatch = model<IExamScriptBatch>("ExamScriptBatch", ExamScriptBatchSchema);
