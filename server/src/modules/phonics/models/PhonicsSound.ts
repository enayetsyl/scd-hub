/**
 * PhonicsSound — one of the 42 sound buttons (owner 24 Dec 2026). The audio bytes are a StoredFile
 * (kind `phonics_sound`, Drive backed). `sha256` is server-internal: the loader uses it to skip an
 * unchanged recording. Replacing a recording repoints `fileId`; nothing is ever deleted.
 */
import { Schema, model, Document, Types } from "mongoose";

export interface IPhonicsSound extends Document {
  _id: Types.ObjectId;
  key: string;
  group: number;
  order: number;
  label: string;
  word: string;
  fileId: Types.ObjectId;
  sha256: string;
  updatedAt: Date;
  updatedBy: Types.ObjectId;
}

const PhonicsSoundSchema = new Schema<IPhonicsSound>(
  {
    key: { type: String, required: true, unique: true },
    group: { type: Number, required: true, min: 1, max: 7 },
    order: { type: Number, required: true, min: 1, max: 42 },
    label: { type: String, required: true },
    word: { type: String, required: true },
    fileId: { type: Schema.Types.ObjectId, ref: "StoredFile", required: true },
    sha256: { type: String, required: true },
    updatedAt: { type: Date, required: true },
    updatedBy: { type: Schema.Types.ObjectId, ref: "User", required: true },
  },
  { versionKey: false },
);

PhonicsSoundSchema.index({ fileId: 1 });

export const PhonicsSound = model<IPhonicsSound>("PhonicsSound", PhonicsSoundSchema);
