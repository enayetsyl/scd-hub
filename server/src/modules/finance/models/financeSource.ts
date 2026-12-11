/**
 * `source` sub-document shared by FinancePosting and QardIouEntry (finance adoption S1):
 * where the row came from. APP = typed in the app (the default; the other fields stay null);
 * EXIMUS = imported from an Eximus export (voucherNo + lineNo identify the row, so a re-import
 * can never double it); BANK = from a bank statement line (S2).
 */
import { Schema, Types } from "mongoose";
import { FINANCE_SOURCE_SYSTEMS, type FinanceSourceSystem } from "@scd/shared";

export interface IFinanceSource {
  system: FinanceSourceSystem;
  /** The Eximus ledger export the row came from (a voucher no. repeats across ledgers). */
  ledger?: string | null;
  /** EXIMUS only: the student as the export names them, kept so the row can be linked later. */
  student?: { schoolId: string; name?: string | null } | null;
  voucherNo?: string | null;
  lineNo?: number | null;
  /** EXIMUS only: the row's day (YYYY-MM-DD, Dhaka) — part of the line key. */
  dateKey?: string | null;
  branch?: string | null;
  batchId?: Types.ObjectId | null;
}

export const FinanceSourceSchema = new Schema<IFinanceSource>(
  {
    system: { type: String, enum: FINANCE_SOURCE_SYSTEMS as unknown as string[], default: "APP" },
    ledger: { type: String, default: null },
    student: { type: new Schema({ schoolId: { type: String, required: true }, name: { type: String, default: null } }, { _id: false }), default: null },
    voucherNo: { type: String, default: null },
    lineNo: { type: Number, default: null },
    dateKey: { type: String, default: null },
    branch: { type: String, default: null },
    batchId: { type: Schema.Types.ObjectId, ref: "FinanceImportBatch", default: null },
  },
  { _id: false },
);

/** Unique key for imported rows only (APP rows have no voucher; a reversal copies the source
 *  but NOT voucherNo/lineNo/dateKey, so it is outside the partial filter). lineNo counts within
 *  (branch, dateKey, voucherNo), so a re-export with another date range gives the same key. */
export const EXIMUS_SOURCE_INDEX = {
  "source.system": 1,
  "source.ledger": 1,
  "source.branch": 1,
  "source.dateKey": 1,
  "source.voucherNo": 1,
  "source.lineNo": 1,
} as const;
export const EXIMUS_SOURCE_INDEX_OPTS = {
  unique: true,
  partialFilterExpression: { "source.system": "EXIMUS", "source.voucherNo": { $type: "string" } },
  name: "source_eximus_unique",
} as const;
