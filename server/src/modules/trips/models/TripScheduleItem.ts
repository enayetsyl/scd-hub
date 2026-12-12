import { Schema, model, Document, Types } from "mongoose";

/**
 * TripScheduleItem — a time slot in the trip's master schedule.
 */

export interface ITripScheduleItem extends Document {
  _id: Types.ObjectId;
  tripId: Types.ObjectId;
  startAt: string; // "HH:MM"
  endAt?: string; // "HH:MM" nullable
  titleBn: string;
  whoBn?: string;
  order: number;
  createdAt: Date;
  updatedAt: Date;
}

const TIME_RE = /^\d{2}:\d{2}$/;

const TripScheduleItemSchema = new Schema<ITripScheduleItem>(
  {
    tripId: { type: Schema.Types.ObjectId, ref: "Trip", required: true },
    startAt: { type: String, required: true, trim: true, match: TIME_RE },
    endAt: { type: String, trim: true, match: TIME_RE },
    titleBn: { type: String, required: true, trim: true },
    whoBn: { type: String, trim: true },
    order: { type: Number, required: true, min: 0 },
  },
  { timestamps: true },
);

TripScheduleItemSchema.index({ tripId: 1, order: 1 });
TripScheduleItemSchema.index({ tripId: 1, startAt: 1 });

export const TripScheduleItem = model<ITripScheduleItem>("TripScheduleItem", TripScheduleItemSchema);