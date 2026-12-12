import { Schema, model, Document, Types } from "mongoose";

/**
 * TripGame — school-wide game library (not per trip).
 * Games have Bangla name/rules, equipment list, optional min players and class guidance.
 */

export interface ITripGameItem {
  itemBn: string;
  qty: number;
}

export interface ITripGame extends Document {
  _id: Types.ObjectId;
  nameBn: string;
  rulesBn: string;
  equipment: ITripGameItem[];
  minPlayers?: number;
  forClassesBn?: string;
  active: boolean;
  createdAt: Date;
  updatedAt: Date;
}

const GameItemSchema = new Schema<ITripGameItem>(
  {
    itemBn: { type: String, required: true, trim: true },
    qty: { type: Number, required: true, min: 1, default: 1 },
  },
  { _id: false },
);

const TripGameSchema = new Schema<ITripGame>(
  {
    nameBn: { type: String, required: true, trim: true },
    rulesBn: { type: String, default: "", trim: true },
    equipment: { type: [GameItemSchema], default: [] },
    minPlayers: { type: Number, min: 1 },
    forClassesBn: { type: String, trim: true },
    active: { type: Boolean, default: true },
  },
  { timestamps: true },
);

TripGameSchema.index({ nameBn: 1 }, { unique: true });

export const TripGame = model<ITripGame>("TripGame", TripGameSchema);
