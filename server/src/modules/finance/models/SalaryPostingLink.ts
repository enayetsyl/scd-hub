/**
 * SalaryPostingLink (finance adoption S5, D-#1726) — ties one SALARY expense posting to the HR
 * payroll run it paid. Finance stores ONLY this pointer: no per-staff amount ever crosses
 * (ADR-005). Postings stay append-only (D-#224) — a link is a separate row, so linking never
 * edits a posting; unlinking deletes the link row (audit-logged) and re-linking is allowed.
 *
 * `postingId` is unique (a posting belongs to at most one run); a run may hold many postings
 * (bank + cash, instalments). Identity/operational plane; no corpus path.
 */
import { Schema, model, Document, Types } from "mongoose";

export interface ISalaryPostingLink extends Document {
  _id: Types.ObjectId;
  payrollRunId: Types.ObjectId;
  postingId: Types.ObjectId;
  linkedBy: Types.ObjectId;
  linkedAt: Date;
  note?: string | null;
}

const SalaryPostingLinkSchema = new Schema<ISalaryPostingLink>({
  payrollRunId: { type: Schema.Types.ObjectId, ref: "PayrollRun", required: true, index: true },
  postingId: { type: Schema.Types.ObjectId, ref: "FinancePosting", required: true, unique: true },
  linkedBy: { type: Schema.Types.ObjectId, ref: "User", required: true },
  linkedAt: { type: Date, required: true, default: () => new Date() },
  note: { type: String, default: null, trim: true },
});

export const SalaryPostingLink = model<ISalaryPostingLink>("SalaryPostingLink", SalaryPostingLinkSchema);
