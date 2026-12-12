import { Schema, model, Document, Types } from "mongoose";

/**
 * TripDuty — a duty assigned to staff members for the trip.
 */

export interface ITripDuty extends Document {
  _id: Types.ObjectId;
  tripId: Types.ObjectId;
  titleBn: string;
  staffIds: Types.ObjectId[];
  staffNames: string[]; // filled from User.name
  noteBn?: string;
  order: number;
  createdAt: Date;
  updatedAt: Date;
}

const TripDutySchema = new Schema<ITripDuty>(
  {
    tripId: { type: Schema.Types.ObjectId, ref: "Trip", required: true },
    titleBn: { type: String, required: true, trim: true },
    staffIds: { type: [Schema.Types.ObjectId], ref: "User", default: [] },
    staffNames: { type: [String], default: [] },
    noteBn: { type: String, trim: true },
    order: { type: Number, required: true, min: 0 },
  },
  { timestamps: true },
);

TripDutySchema.index({ tripId: 1, order: 1 });

export const TripDuty = model<ITripDuty>("TripDuty", TripDutySchema);