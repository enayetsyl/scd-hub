/**
 * BankStatementLine — one line of the bank's own statement (finance adoption S2). The
 * accountant uploads the bank's Excel export; every line is kept as the bank printed it
 * (amounts + running balance) and is then matched to the BANK-ledger postings.
 *
 * A re-upload never duplicates: unique on (txnDate, instrumentNo, debit, credit, balance,
 * occurrence) — the occurrence index keeps a genuine same-day repeat (charge / reversal /
 * charge → the same balance twice) as two lines.
 * The statement lines are never edited — only the MATCH fields (matchedPostingIds,
 * matchStatus, claimedBy, eximusReceiptNo, note) move.
 *
 * No `schoolId` (D-#145). Identity/operational plane — NO corpus path (ADR-005).
 */
import { Schema, model, Document, Types } from "mongoose";

export const BANK_MATCH_STATUSES = ["UNMATCHED", "AUTO", "MANUAL", "IGNORED", "ONLINE"] as const;
export type BankMatchStatus = (typeof BANK_MATCH_STATUSES)[number];

/** Lower sorts first: unmatched lines are what the accountant must act on. */
export const BANK_MATCH_STATUS_RANK: Record<BankMatchStatus, number> = {
  UNMATCHED: 0,
  AUTO: 1,
  MANUAL: 2,
  IGNORED: 3,
  /** Settled online receipts (S3) — handled, so not "unmatched", but not a BANK-ledger match either. */
  ONLINE: 1.5,
};

export interface IBankStatementLine extends Document {
  _id: Types.ObjectId;
  txnDate: Date;
  postDate?: Date | null;
  particulars: string;
  /** "" when the bank prints none (kept a string so the unique key is stable). */
  instrumentNo: string;
  debit: number;
  credit: number;
  /** Running balance as printed on the statement. */
  balance: number;
  /** Chronological position inside its file (so "last line of a day" is well defined). */
  rowNo: number;
  /** 0 for the first line with this (date, instrument, debit, credit, balance), 1 for a genuine repeat… */
  occurrence: number;
  matchedPostingIds: Types.ObjectId[];
  matchStatus: BankMatchStatus;
  statusRank: number;
  /**
   * S3: the online receipts (ONLINE-ledger postings) this CREDIT line settled — gateway batch money.
   * Its own unique claim (a receipt reaches the bank once). status ONLINE when the line holds no BANK
   * posting; a line matched in S2 to an ONLINE→BANK transfer (the bridge) keeps its AUTO/MANUAL status.
   */
  onlineReceiptIds?: Types.ObjectId[];
  /** Σ receipts − credit, the gateway fee, in taka (S3). */
  onlineFee?: number;
  onlineMode?: "AUTO" | "MANUAL" | null;
  onlineSettledAt?: Date | null;
  /** Free text: who the deposit came from. */
  claimedBy?: string | null;
  eximusReceiptNo?: string | null;
  note?: string | null;
  importBatch: string;
  importedAt: Date;
  enteredByUserId: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const BankStatementLineSchema = new Schema<IBankStatementLine>(
  {
    txnDate: { type: Date, required: true },
    postDate: { type: Date, default: null },
    particulars: { type: String, default: "", trim: true },
    instrumentNo: { type: String, default: "", trim: true },
    debit: { type: Number, default: 0 },
    credit: { type: Number, default: 0 },
    balance: { type: Number, required: true },
    rowNo: { type: Number, default: 0 },
    occurrence: { type: Number, default: 0 },
    matchedPostingIds: { type: [Schema.Types.ObjectId], ref: "FinancePosting", default: [] },
    matchStatus: { type: String, enum: BANK_MATCH_STATUSES as unknown as string[], default: "UNMATCHED" },
    statusRank: { type: Number, default: 0 },
    onlineReceiptIds: { type: [Schema.Types.ObjectId], ref: "FinancePosting", default: [] },
    onlineFee: { type: Number, default: 0 },
    onlineMode: { type: String, enum: ["AUTO", "MANUAL", null], default: null },
    onlineSettledAt: { type: Date, default: null },
    claimedBy: { type: String, default: null, trim: true },
    eximusReceiptNo: { type: String, default: null, trim: true },
    note: { type: String, default: null, trim: true },
    importBatch: { type: String, required: true },
    importedAt: { type: Date, required: true },
    enteredByUserId: { type: Schema.Types.ObjectId, ref: "User", required: true },
  },
  { timestamps: true },
);

BankStatementLineSchema.index(
  { txnDate: 1, instrumentNo: 1, debit: 1, credit: 1, balance: 1, occurrence: 1 },
  { unique: true },
);
// A posting can be claimed by ONE line only — enforced by the database, not by a read-then-write.
BankStatementLineSchema.index(
  { matchedPostingIds: 1 },
  { unique: true, partialFilterExpression: { "matchedPostingIds.0": { $exists: true } } },
);
// S3: an online receipt can be settled by ONE line only — same database-level claim.
BankStatementLineSchema.index(
  { onlineReceiptIds: 1 },
  { unique: true, partialFilterExpression: { "onlineReceiptIds.0": { $exists: true } }, name: "online_receipt_claim" },
);
BankStatementLineSchema.index({ matchStatus: 1, txnDate: -1 });
BankStatementLineSchema.index({ statusRank: 1, txnDate: -1, rowNo: -1 });

export const BankStatementLine = model<IBankStatementLine>("BankStatementLine", BankStatementLineSchema);
