import { Schema, model, Document, Types } from "mongoose";

/**
 * TripEquipmentItem — an equipment item for the trip.
 * Can be REUSABLE, CONSUMABLE, or OTHER.
 */

export type EquipmentKind = "REUSABLE" | "CONSUMABLE" | "OTHER";

export interface ITripEquipmentItem extends Document {
  _id: Types.ObjectId;
  tripId: Types.ObjectId;
  itemBn: string;
  qty: number;
  kind: EquipmentKind;
  whoBn?: string;
  noteBn?: string;
  packed: boolean;
  order: number;
  createdAt: Date;
  updatedAt: Date;
}

const EQUIPMENT_KINDS = ["REUSABLE", "CONSUMABLE", "OTHER"] as const;

const TripEquipmentItemSchema = new Schema<ITripEquipmentItem>(
  {
    tripId: { type: Schema.Types.ObjectId, ref: "Trip", required: true },
    itemBn: { type: String, required: true, trim: true },
    qty: { type: Number, required: true, min: 1, default: 1 },
    kind: { type: String, enum: EQUIPMENT_KINDS, required: true, default: "OTHER" },
    whoBn: { type: String, trim: true },
    noteBn: { type: String, trim: true },
    packed: { type: Boolean, default: false },
    order: { type: Number, required: true, min: 0 },
  },
  { timestamps: true },
);

TripEquipmentItemSchema.index({ tripId: 1, order: 1 });
TripEquipmentItemSchema.index({ tripId: 1, itemBn: 1 });

export const TripEquipmentItem = model<ITripEquipmentItem>("TripEquipmentItem", TripEquipmentItemSchema);
