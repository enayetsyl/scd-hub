/**
 * FinanceImportBatch — one Eximus import run (finance adoption S1): who, when, which file,
 * which ledger, the counts and the dry-run report summary. A dry run creates the batch
 * (status DRY_RUN) and keeps the uploaded text so `apply(batchId)` writes exactly what the
 * report showed; apply flips it to APPLIED. Identity/operational plane (ADR-005).
 */
import { Schema, model, Document, Types } from "mongoose";

export const IMPORT_BATCH_STATUSES = ["DRY_RUN", "APPLIED"] as const;

export interface IImportCounts {
  rows: number;
  new: number;
  duplicate: number;
  unmapped: number;
  skipped: number;
  studentNotFound: number; // = fee rows posted without a student link (studentNotLinked)
  invalid: number;
}

export interface IFinanceImportBatch extends Document {
  _id: Types.ObjectId;
  system: string;
  ledger: string;
  branch: string;
  fileName: string;
  status: string;
  counts: IImportCounts;
  /** The dry-run report (JSON string; no raw rows). */
  reportJson: string;
  /** Uploaded CSV + optional voucher→school-id sidecar, kept so apply matches the dry run. */
  csvText?: string;
  sidecarText?: string | null;
  from?: string | null;
  to?: string | null;
  createdByUserId: Types.ObjectId;
  appliedByUserId?: Types.ObjectId | null;
  appliedAt?: Date | null;
  appliedCounts?: { postings: number; opening: boolean } | null;
  createdAt: Date;
  updatedAt: Date;
}

const CountsSchema = new Schema<IImportCounts>(
  {
    rows: Number,
    new: Number,
    duplicate: Number,
    unmapped: Number,
    skipped: Number,
    studentNotFound: Number,
    invalid: Number,
  },
  { _id: false },
);

const FinanceImportBatchSchema = new Schema<IFinanceImportBatch>(
  {
    system: { type: String, required: true, default: "EXIMUS" },
    ledger: { type: String, required: true },
    branch: { type: String, required: true },
    fileName: { type: String, required: true, trim: true },
    status: { type: String, required: true, enum: IMPORT_BATCH_STATUSES as unknown as string[], default: "DRY_RUN" },
    counts: { type: CountsSchema, required: true },
    reportJson: { type: String, required: true },
    csvText: { type: String, select: false },
    sidecarText: { type: String, default: null, select: false },
    from: { type: String, default: null },
    to: { type: String, default: null },
    createdByUserId: { type: Schema.Types.ObjectId, ref: "User", required: true },
    appliedByUserId: { type: Schema.Types.ObjectId, ref: "User", default: null },
    appliedAt: { type: Date, default: null },
    appliedCounts: { type: new Schema({ postings: Number, opening: Boolean }, { _id: false }), default: null },
  },
  { timestamps: true },
);

FinanceImportBatchSchema.index({ createdAt: -1 });

export const FinanceImportBatch = model<IFinanceImportBatch>("FinanceImportBatch", FinanceImportBatchSchema);
