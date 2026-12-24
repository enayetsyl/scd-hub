/**
 * PhonicsChant — the short class chant of one phonics sound (owner 24 Dec 2026). One row per sound,
 * so a chant's words or recording change alone, with no app update. The recording is optional: the
 * words show first and the play button appears once `fileId` is set (StoredFile, kind `phonics_sound`).
 */
import { Schema, model, Document, Types } from "mongoose";

export interface IPhonicsChant extends Document {
  _id: Types.ObjectId;
  key: string;
  lines: string[];
  fileId?: Types.ObjectId | null;
  sha256?: string | null;
  updatedAt: Date;
  updatedBy: Types.ObjectId;
}

const PhonicsChantSchema = new Schema<IPhonicsChant>(
  {
    key: { type: String, required: true, unique: true },
    lines: { type: [String], required: true },
    fileId: { type: Schema.Types.ObjectId, ref: "StoredFile", default: null },
    sha256: { type: String, default: null },
    updatedAt: { type: Date, required: true },
    updatedBy: { type: Schema.Types.ObjectId, ref: "User", required: true },
  },
  { versionKey: false },
);

PhonicsChantSchema.index({ fileId: 1 });

export const PhonicsChant = model<IPhonicsChant>("PhonicsChant", PhonicsChantSchema);
