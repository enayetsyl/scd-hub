/**
 * StudentFeePlan (owner 27 Dec 2026) — a student's fixed fee heads and amounts. APPEND-ONLY versions, each
 * from an effective day: on a date the one with the latest effective day not after it counts (same day:
 * the one written last). A version exists only once it is approved: the Principal writes it directly,
 * anybody else asks (FinanceChangeRequest FEE_PLAN_CHANGE).
 * Kept apart from Student so the general student queries never carry money.
 * Identity plane — no corpus path (ADR-005).
 */
import { Schema, model, Document, Types } from "mongoose";
import { FINANCE_STUDENT_FEE_HEADS } from "@scd/shared";

export interface FeePlanHead {
  head: string;
  active: boolean;
  /** Whole taka. */
  amount: number;
}

export interface IStudentFeePlan extends Document {
  _id: Types.ObjectId;
  studentId: Types.ObjectId;
  heads: FeePlanHead[];
  /** UTC midnight of the first day it counts, as postings are dated. */
  effectiveDate: Date;
  status: "APPROVED";
  enteredByUserId: Types.ObjectId;
  approvedByUserId: Types.ObjectId;
  approvedAt: Date;
  /** The approved change request that wrote this row (one row per request). */
  changeRequestId?: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const FeePlanHeadSchema = new Schema<FeePlanHead>(
  {
    head: { type: String, required: true, enum: FINANCE_STUDENT_FEE_HEADS as unknown as string[] },
    active: { type: Boolean, required: true },
    amount: { type: Number, required: true },
  },
  { _id: false },
);

const StudentFeePlanSchema = new Schema<IStudentFeePlan>(
  {
    studentId: { type: Schema.Types.ObjectId, ref: "Student", required: true },
    heads: { type: [FeePlanHeadSchema], required: true },
    effectiveDate: { type: Date, required: true },
    status: { type: String, required: true, enum: ["APPROVED"], default: "APPROVED" },
    enteredByUserId: { type: Schema.Types.ObjectId, ref: "User", required: true },
    approvedByUserId: { type: Schema.Types.ObjectId, ref: "User", required: true },
    approvedAt: { type: Date, required: true },
    changeRequestId: { type: Schema.Types.ObjectId },
  },
  { timestamps: true },
);

StudentFeePlanSchema.index({ studentId: 1, effectiveDate: -1, createdAt: -1 });
StudentFeePlanSchema.index({ studentId: 1, createdAt: -1 });
StudentFeePlanSchema.index({ changeRequestId: 1 }, { unique: true, partialFilterExpression: { changeRequestId: { $type: "objectId" } }, name: "one_row_per_change_request" });

export const StudentFeePlan = model<IStudentFeePlan>("StudentFeePlan", StudentFeePlanSchema);
