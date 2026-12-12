import { Schema, model, Document, Types } from "mongoose";

/**
 * Trip day mode (picnic planner, phase "day") — a trip loaded by a server script.
 * The app shows the plan and lets care-group leaders count heads at checkpoints.
 */

export const TRIP_STATUSES = ["ACTIVE", "DONE"] as const;
export type TripStatus = (typeof TRIP_STATUSES)[number];

export const TRIP_PERSON_KINDS = ["STUDENT", "STAFF", "GUEST", "CHILD"] as const;
export type TripPersonKind = (typeof TRIP_PERSON_KINDS)[number];

export const TRIP_GROUP_KINDS = ["CARE", "GAME", "VEHICLE"] as const;
export type TripGroupKind = (typeof TRIP_GROUP_KINDS)[number];

export const GENDERS = ["M", "F"] as const;
export type Gender = (typeof GENDERS)[number];

export interface ITripCheckpoint {
  key: string;
  labelBn: string;
  order: number;
}

export interface ITrip extends Document {
  _id: Types.ObjectId;
  nameBn: string;
  dateKey: string; // "YYYY-MM-DD"
  placeBn: string;
  departAt?: string; // "HH:MM"
  returnAt?: string; // "HH:MM"
  status: TripStatus;
  checkpoints: ITripCheckpoint[];
  supervisorStaffIds: Types.ObjectId[];
  /** The per-child pop-up whose answers are this trip's RSVP (who is coming). */
  popupNoticeId?: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const CheckpointSchema = new Schema<ITripCheckpoint>(
  {
    key: { type: String, required: true, trim: true },
    labelBn: { type: String, required: true, trim: true },
    order: { type: Number, required: true, min: 1 },
  },
  { _id: false },
);

const TripSchema = new Schema<ITrip>(
  {
    nameBn: { type: String, required: true, trim: true },
    dateKey: { type: String, required: true, trim: true, match: /^\d{4}-\d{2}-\d{2}$/ },
    placeBn: { type: String, required: true, trim: true },
    departAt: { type: String, trim: true, match: /^\d{2}:\d{2}$/ },
    returnAt: { type: String, trim: true, match: /^\d{2}:\d{2}$/ },
    status: { type: String, enum: TRIP_STATUSES, default: "ACTIVE" },
    checkpoints: { type: [CheckpointSchema], default: [] },
    supervisorStaffIds: { type: [Schema.Types.ObjectId], ref: "User", default: [] },
    popupNoticeId: { type: Schema.Types.ObjectId, ref: "PopupNotice" },
  },
  { timestamps: true },
);

TripSchema.index({ nameBn: 1, dateKey: 1 }, { unique: true });

export const Trip = model<ITrip>("Trip", TripSchema);
