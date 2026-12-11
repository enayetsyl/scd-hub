/**
 * ReconciliationEntry — one dual-reconciliation check for a date (FIN-4,
 * prd-finance-fin4.md §3, D-#235/#236). DATED, append-only: a re-reconciliation for the
 * same day is a NEW entry (history preserved; the latest by `createdAt` is current).
 *
 * The app balance is captured DERIVED at save (a snapshot of the `ledgerBalanceAsOf`
 * seam) so the recorded diff stays reproducible even if a later back-dated posting moves
 * the live balance. Eximus is parallel — manual figures only, no live link (D-#186).
 *
 *   bankDiff   = appBankBalance − bankStatementBalance
 *   eximusDiff = per ledger (CASH/BANK/ONLINE): appClosing − eximusClosing (D-#236)
 *
 * No `schoolId` (D-#145). Identity plane — no corpus path (ADR-005).
 */
import { Schema, model, Document, Types } from "mongoose";

export interface ILedgerTriple {
  CASH: number;
  BANK: number;
  ONLINE: number;
}

/** One ledger's Eximus closing as recorded from an uploaded ledger file (finance adoption S6). */
export interface IEximusLedgerCheck {
  /** The Eximus running balance at the end of the day (all branches, as the file shows it). */
  closing: number;
  /** The part of `closing` the app never holds (excluded rows + other branches' rows), cumulative to the day. */
  knownDifference: number;
  /** The app's derived closing when it was recorded. */
  appClosing: number;
  /** appClosing − (closing − knownDifference). */
  difference: number;
  batchId: Types.ObjectId;
  fileName: string;
  recordedAt: Date;
  recordedByUserId: Types.ObjectId;
}

export interface IReconciliationEntry extends Document {
  _id: Types.ObjectId;
  date: Date;
  // --- bank ---
  bankStatementBalance?: number | null;
  appBankBalance: number; // DERIVED at save
  bankDiff?: number | null;
  // --- Eximus (per ledger) ---
  eximusClosing?: ILedgerTriple | null;
  appClosing: ILedgerTriple; // DERIVED at save
  eximusDiff?: ILedgerTriple | null;
  /** S6: the per-ledger figures taken from uploaded Eximus ledger files (latest upload wins). */
  eximusCheck?: { CASH?: IEximusLedgerCheck | null; BANK?: IEximusLedgerCheck | null; ONLINE?: IEximusLedgerCheck | null } | null;
  note?: string | null;
  enteredByUserId: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const TripleSchema = new Schema<ILedgerTriple>(
  {
    CASH: { type: Number, required: true },
    BANK: { type: Number, required: true },
    ONLINE: { type: Number, required: true },
  },
  { _id: false },
);

const LedgerCheckSchema = new Schema<IEximusLedgerCheck>(
  {
    closing: { type: Number, required: true },
    knownDifference: { type: Number, required: true },
    appClosing: { type: Number, required: true },
    difference: { type: Number, required: true },
    batchId: { type: Schema.Types.ObjectId, ref: "FinanceImportBatch", required: true },
    fileName: { type: String, required: true },
    recordedAt: { type: Date, required: true },
    recordedByUserId: { type: Schema.Types.ObjectId, ref: "User", required: true },
  },
  { _id: false },
);

const ReconciliationEntrySchema = new Schema<IReconciliationEntry>(
  {
    date: { type: Date, required: true },
    bankStatementBalance: { type: Number, default: null },
    appBankBalance: { type: Number, required: true },
    bankDiff: { type: Number, default: null },
    eximusClosing: { type: TripleSchema, default: null },
    appClosing: { type: TripleSchema, required: true },
    eximusDiff: { type: TripleSchema, default: null },
    eximusCheck: {
      type: new Schema({ CASH: { type: LedgerCheckSchema, default: null }, BANK: { type: LedgerCheckSchema, default: null }, ONLINE: { type: LedgerCheckSchema, default: null } }, { _id: false }),
      default: null,
    },
    note: { type: String, default: null, trim: true },
    enteredByUserId: { type: Schema.Types.ObjectId, ref: "User", required: true },
  },
  { timestamps: true },
);

ReconciliationEntrySchema.index({ date: -1, createdAt: -1 });

export const ReconciliationEntry = model<IReconciliationEntry>(
  "ReconciliationEntry",
  ReconciliationEntrySchema,
);
