/**
 * FinanceImportBatch — one Eximus import run (finance adoption S1): who, when, which file,
 * which ledger, the counts and the dry-run report summary. A dry run creates the batch
 * (status DRY_RUN) and keeps the uploaded text so `apply(batchId)` writes exactly what the
 * report showed; apply flips it to APPLIED. Identity/operational plane (ADR-005).
 */
import { Schema, model, Document, Types } from "mongoose";

export const IMPORT_BATCH_STATUSES = ["DRY_RUN", "APPLYING", "APPLIED", "CHECKED"] as const;

export interface IImportCounts {
  rows: number;
  new: number;
  duplicate: number;
  unmapped: number;
  skipped: number;
  studentNotFound: number; // = fee rows posted without a student link (studentNotLinked)
  invalid: number;
  /** Rows deliberately never posted (owner ruling: e.g. the "Guardian Quran Study" ledger). */
  excluded?: number;
}

export interface IFinanceImportBatch extends Document {
  _id: Types.ObjectId;
  system: string;
  /** IMPORT (default, also when absent) writes postings; CHECK = an S6 parallel-check upload that writes none (status CHECKED). */
  kind?: string;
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
  /** Qard/IOU only: the lead's `alias,canonical` CSV and the optional `party,amount` opening split. */
  aliasText?: string | null;
  openingSplitText?: string | null;
  from?: string | null;
  to?: string | null;
  createdByUserId: Types.ObjectId;
  /** When the APPLYING lock was taken (a lock older than 15 min may be taken over). */
  applyingAt?: Date | null;
  appliedByUserId?: Types.ObjectId | null;
  appliedAt?: Date | null;
  appliedCounts?: { postings: number; opening: boolean; parties?: number } | null;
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
    excluded: Number,
  },
  { _id: false },
);

const FinanceImportBatchSchema = new Schema<IFinanceImportBatch>(
  {
    system: { type: String, required: true, default: "EXIMUS" },
    kind: { type: String, enum: ["IMPORT", "CHECK"], default: "IMPORT" },
    ledger: { type: String, required: true },
    branch: { type: String, required: true },
    fileName: { type: String, required: true, trim: true },
    status: { type: String, required: true, enum: IMPORT_BATCH_STATUSES as unknown as string[], default: "DRY_RUN" },
    counts: { type: CountsSchema, required: true },
    reportJson: { type: String, required: true },
    csvText: { type: String, select: false },
    sidecarText: { type: String, default: null, select: false },
    aliasText: { type: String, default: null, select: false },
    openingSplitText: { type: String, default: null, select: false },
    from: { type: String, default: null },
    to: { type: String, default: null },
    createdByUserId: { type: Schema.Types.ObjectId, ref: "User", required: true },
    applyingAt: { type: Date, default: null },
    appliedByUserId: { type: Schema.Types.ObjectId, ref: "User", default: null },
    appliedAt: { type: Date, default: null },
    appliedCounts: { type: new Schema({ postings: Number, opening: Boolean, parties: Number }, { _id: false }), default: null },
  },
  { timestamps: true },
);

FinanceImportBatchSchema.index({ createdAt: -1 });
// Per-ledger apply lock: at most ONE batch per ledger may be APPLYING (two applies cannot both write).
FinanceImportBatchSchema.index({ ledger: 1 }, { unique: true, partialFilterExpression: { status: "APPLYING" }, name: "one_applying_per_ledger" });

export const FinanceImportBatch = model<IFinanceImportBatch>("FinanceImportBatch", FinanceImportBatchSchema);
