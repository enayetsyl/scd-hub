/**
 * EximusDayCheck (finance adoption S6) — the Eximus end-of-day figure of one ledger as read from an
 * uploaded Eximus ledger file, kept APART from the manual reconciliation history (ReconciliationEntry):
 * a check never creates a reconciliation row. One row per (dateKey, ledger); a re-upload replaces it
 * (latest wins) and every write is audited. Identity/operational plane; no corpus path (ADR-005).
 */
import { Schema, model, Document, Types } from "mongoose";

export const EXIMUS_CHECK_LEDGERS = ["CASH", "BANK", "ONLINE"] as const;
export type EximusCheckLedger = (typeof EXIMUS_CHECK_LEDGERS)[number];

export interface IEximusDayCheck extends Document {
  _id: Types.ObjectId;
  /** YYYY-MM-DD of the day the figure is for. */
  dateKey: string;
  ledger: EximusCheckLedger;
  /** The Eximus running balance at the end of the day, as the file shows it (all branches). */
  eximusClosing: number;
  /** The part of eximusClosing the app never holds (excluded rows + other branches' rows), cumulative to the day. */
  knownDifference: number;
  /** eximusClosing − knownDifference + openingGap (the figure the app should equal). */
  adjustedClosing: number;
  /** The gap at the file's opening row (app balance then − the file's opening figure), carried into adjustedClosing. */
  openingGap: number;
  /** The app's derived closing of the day when it was recorded. */
  appClosing: number;
  /** appClosing − adjustedClosing. */
  difference: number;
  batchId: Types.ObjectId;
  fileName: string;
  recordedByUserId: Types.ObjectId;
  recordedAt: Date;
}

const EximusDayCheckSchema = new Schema<IEximusDayCheck>(
  {
    dateKey: { type: String, required: true },
    ledger: { type: String, enum: EXIMUS_CHECK_LEDGERS, required: true },
    eximusClosing: { type: Number, required: true },
    knownDifference: { type: Number, required: true },
    adjustedClosing: { type: Number, required: true },
    openingGap: { type: Number, default: 0 },
    appClosing: { type: Number, required: true },
    difference: { type: Number, required: true },
    batchId: { type: Schema.Types.ObjectId, ref: "FinanceImportBatch", required: true },
    fileName: { type: String, required: true },
    recordedByUserId: { type: Schema.Types.ObjectId, ref: "User", required: true },
    recordedAt: { type: Date, required: true },
  },
  { timestamps: false },
);
EximusDayCheckSchema.index({ dateKey: 1, ledger: 1 }, { unique: true });

export const EximusDayCheck = model<IEximusDayCheck>("EximusDayCheck", EximusDayCheckSchema);
