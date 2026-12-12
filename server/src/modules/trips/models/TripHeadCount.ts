import { Schema, model, Document, Types } from "mongoose";

/**
 * TripHeadCount — a head count submission for a CARE group at a checkpoint.
 * Unique per (tripId, groupId, checkpointKey). New submission replaces the old one
 * but keeps history.
 */

export interface IHeadCountHistoryEntry {
  at: Date;
  present: number;
  missingPersonIds: Types.ObjectId[];
  countedByName: string;
}

export interface ITripHeadCount extends Document {
  _id: Types.ObjectId;
  tripId: Types.ObjectId;
  groupId: Types.ObjectId; // CARE group
  checkpointKey: string;
  countedByStaffId: Types.ObjectId;
  countedByName: string;
  expected: number;
  present: number;
  missingPersonIds: Types.ObjectId[];
  history: IHeadCountHistoryEntry[];
  at: Date;
  createdAt: Date;
  updatedAt: Date;
}

const HistoryEntrySchema = new Schema<IHeadCountHistoryEntry>(
  {
    at: { type: Date, required: true },
    present: { type: Number, required: true, min: 0 },
    missingPersonIds: { type: [Schema.Types.ObjectId], ref: "TripPerson", default: [] },
    countedByName: { type: String, required: true, trim: true },
  },
  { _id: false },
);

const TripHeadCountSchema = new Schema<ITripHeadCount>(
  {
    tripId: { type: Schema.Types.ObjectId, ref: "Trip", required: true },
    groupId: { type: Schema.Types.ObjectId, ref: "TripGroup", required: true },
    checkpointKey: { type: String, required: true, trim: true },
    countedByStaffId: { type: Schema.Types.ObjectId, ref: "User", required: true },
    countedByName: { type: String, required: true, trim: true },
    expected: { type: Number, required: true, min: 0 },
    present: { type: Number, required: true, min: 0 },
    missingPersonIds: { type: [Schema.Types.ObjectId], ref: "TripPerson", default: [] },
    history: { type: [HistoryEntrySchema], default: [] },
    at: { type: Date, required: true },
  },
  { timestamps: true },
);

TripHeadCountSchema.index({ tripId: 1, groupId: 1, checkpointKey: 1 }, { unique: true });
TripHeadCountSchema.index({ tripId: 1, checkpointKey: 1 });

export const TripHeadCount = model<ITripHeadCount>("TripHeadCount", TripHeadCountSchema);