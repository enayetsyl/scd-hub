import { Schema, model, Document, Types } from "mongoose";

/**
 * TripRound — a rotation round in the trip's game rotation.
 * Each round has cells mapping game groups to games.
 */

export interface ITripRoundCell {
  gameGroupId: Types.ObjectId; // a GAME TripGroup
  gameId?: Types.ObjectId; // TripGame (null = that team rests this round)
}

export interface ITripRound extends Document {
  _id: Types.ObjectId;
  tripId: Types.ObjectId;
  order: number; // 1-based round number
  startAt: string; // "HH:MM"
  endAt?: string; // "HH:MM" nullable
  cells: ITripRoundCell[];
  createdAt: Date;
  updatedAt: Date;
}

const TIME_RE = /^\d{2}:\d{2}$/;

const RoundCellSchema = new Schema<ITripRoundCell>(
  {
    gameGroupId: { type: Schema.Types.ObjectId, ref: "TripGroup", required: true },
    gameId: { type: Schema.Types.ObjectId, ref: "TripGame" },
  },
  { _id: false },
);

const TripRoundSchema = new Schema<ITripRound>(
  {
    tripId: { type: Schema.Types.ObjectId, ref: "Trip", required: true },
    order: { type: Number, required: true, min: 1 },
    startAt: { type: String, required: true, trim: true, match: TIME_RE },
    endAt: { type: String, trim: true, match: TIME_RE },
    cells: { type: [RoundCellSchema], default: [] },
  },
  { timestamps: true },
);

TripRoundSchema.index({ tripId: 1, order: 1 });

export const TripRound = model<ITripRound>("TripRound", TripRoundSchema);
