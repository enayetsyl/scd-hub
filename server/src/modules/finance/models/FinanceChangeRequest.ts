/**
 * FinanceChangeRequest (owner 27 Dec 2026) — any change (undo, edit, delete) of money data is made only
 * with the Principal's approval; anybody else asks, with a reason. Nothing is touched until the Principal
 * approves. One row per request: which kind of change, what it is about, what was asked, and the state
 * the target was in when it was asked.
 * Identity plane (user ids + free text), no corpus path (ADR-005).
 */
import { Schema, model, Document, Types } from "mongoose";
import { FINANCE_CHANGE_KINDS, type FinanceChangeKind } from "@scd/shared";

export type FinanceChangeTarget = FinanceChangeKind;

export const FINANCE_CHANGE_STATUSES = ["PENDING", "APPROVED", "REFUSED", "WITHDRAWN"] as const;
export type FinanceChangeStatus = (typeof FINANCE_CHANGE_STATUSES)[number];

export interface IFinanceChangeRequest extends Document {
  _id: Types.ObjectId;
  targetKind: FinanceChangeTarget;
  /** The row's id, or a key naming what would change (ledger, year|head, student). */
  targetId: string;
  /** What was asked, as JSON. */
  payload: string;
  /** The target's state when asked; approval refuses a target that moved. */
  snapshot: string;
  /** Bangla line the Principal reads. */
  summary: string;
  amount?: number | null;
  /** Every field asked for, "now → after", as it stood when asked (approval refuses a target that moved). */
  details: string[];
  reason: string;
  status: FinanceChangeStatus;
  requestedByUserId: Types.ObjectId;
  decidedByUserId?: Types.ObjectId | null;
  decidedAt?: Date | null;
  decisionNote?: string | null;
  /** What an approval wrote or changed; null on an approval that did not finish. */
  resultId?: string | null;
  /** Set while an approval is running, so a second tap does not run beside it. */
  applyingAt?: Date | null;
  /** The warnings shown to and accepted by the approver (statement uploads). */
  acceptedWarnings?: string[];
  createdAt: Date;
  updatedAt: Date;
}

const FinanceChangeRequestSchema = new Schema<IFinanceChangeRequest>(
  {
    targetKind: { type: String, required: true, enum: FINANCE_CHANGE_KINDS as unknown as string[] },
    targetId: { type: String, required: true },
    payload: { type: String, required: true },
    snapshot: { type: String, default: "" },
    summary: { type: String, required: true },
    amount: { type: Number, default: null },
    details: { type: [String], default: [] },
    reason: { type: String, required: true, trim: true },
    status: { type: String, required: true, enum: FINANCE_CHANGE_STATUSES as unknown as string[], default: "PENDING" },
    requestedByUserId: { type: Schema.Types.ObjectId, ref: "User", required: true },
    decidedByUserId: { type: Schema.Types.ObjectId, ref: "User", default: null },
    decidedAt: { type: Date, default: null },
    decisionNote: { type: String, default: null, trim: true },
    resultId: { type: String, default: null },
    applyingAt: { type: Date, default: null },
    acceptedWarnings: { type: [String], default: undefined },
  },
  { timestamps: true },
);

// One OPEN request per target, held by the database (two sends at once make one).
FinanceChangeRequestSchema.index(
  { targetKind: 1, targetId: 1 },
  { unique: true, partialFilterExpression: { status: "PENDING" }, name: "one_open_change_per_target" },
);
FinanceChangeRequestSchema.index({ status: 1, createdAt: -1 });
FinanceChangeRequestSchema.index({ requestedByUserId: 1, createdAt: -1 });

export const FinanceChangeRequest = model<IFinanceChangeRequest>("FinanceChangeRequest", FinanceChangeRequestSchema);
