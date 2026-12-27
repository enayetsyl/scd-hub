/**
 * BankStatementUpload (owner 27 Dec 2026) — the exact bytes of a statement file sent for the Principal's
 * approval. Approval applies THIS file, never one a client sends again. Kept for the record whatever the
 * answer. One row per file (sha256). Identity/operational plane — NO corpus path (ADR-005).
 */
import { Schema, model, Document, Types } from "mongoose";

export interface IBankStatementUpload extends Document {
  _id: Types.ObjectId;
  sha256: string;
  bytes: Buffer;
  /** The approved requests that applied this file completely. */
  appliedRequestIds: Types.ObjectId[];
  createdAt: Date;
}

const BankStatementUploadSchema = new Schema<IBankStatementUpload>(
  {
    sha256: { type: String, required: true, unique: true },
    bytes: { type: Buffer, required: true, select: false },
    appliedRequestIds: { type: [Schema.Types.ObjectId], default: [] },
  },
  { timestamps: true },
);

export const BankStatementUpload = model<IBankStatementUpload>("BankStatementUpload", BankStatementUploadSchema);
