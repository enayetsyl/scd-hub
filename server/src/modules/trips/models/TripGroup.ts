import { Schema, model, Document, Types } from "mongoose";
import { TRIP_GROUP_KINDS, TripGroupKind } from "./Trip";

/**
 * TripGroup — a group within a trip (CARE, GAME, or VEHICLE).
 * CARE groups are the ones that do head counts at checkpoints.
 */

export interface ITripGroup extends Document {
  _id: Types.ObjectId;
  tripId: Types.ObjectId;
  kind: TripGroupKind;
  code: string; // e.g. "C1", "G-শাপলা", "L1"
  nameBn: string;
  leaderStaffId?: Types.ObjectId;
  leaderName?: string;
  helperStaffIds: Types.ObjectId[];
  helperNames: string[];
  capacity?: number; // VEHICLE: number of seats; optional
  order: number;
  createdAt: Date;
  updatedAt: Date;
}

const TripGroupSchema = new Schema<ITripGroup>(
  {
    tripId: { type: Schema.Types.ObjectId, ref: "Trip", required: true },
    kind: { type: String, enum: TRIP_GROUP_KINDS, required: true },
    code: { type: String, required: true, trim: true },
    nameBn: { type: String, required: true, trim: true },
    leaderStaffId: { type: Schema.Types.ObjectId, ref: "User" },
    leaderName: { type: String, trim: true },
    helperStaffIds: { type: [Schema.Types.ObjectId], ref: "User", default: [] },
    helperNames: { type: [String], default: [] },
    capacity: { type: Number, min: 1 },
    order: { type: Number, required: true, min: 1 },
  },
  { timestamps: true },
);

TripGroupSchema.index({ tripId: 1, code: 1 }, { unique: true });
TripGroupSchema.index({ tripId: 1, order: 1 });

export const TripGroup = model<ITripGroup>("TripGroup", TripGroupSchema);