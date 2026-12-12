import { Schema, model, Document, Types } from "mongoose";
import { TRIP_PERSON_KINDS, TripPersonKind, GENDERS, Gender } from "./Trip";

/**
 * TripPerson — a person on a trip (STUDENT, STAFF, GUEST, or CHILD).
 * Linked to care/game/vehicle groups by code/ID.
 */

export interface ITripPerson extends Document {
  _id: Types.ObjectId;
  tripId: Types.ObjectId;
  kind: TripPersonKind;
  studentId?: Types.ObjectId;
  staffId?: Types.ObjectId;
  nameBn: string;
  classLabelBn?: string;
  gender: Gender;
  careGroupId?: Types.ObjectId; // ref to TripGroup (CARE)
  gameGroupId?: Types.ObjectId; // ref to TripGroup (GAME)
  vehicleGroupId?: Types.ObjectId; // ref to TripGroup (VEHICLE)
  seatLabelBn?: string; // e.g. "সামনে", "বেঞ্চ ১", "কোলে"
  withPersonId?: Types.ObjectId; // a CHILD's adult (ref to another TripPerson)
  noteBn?: string;
  absent: boolean;
  /** Left part-way (taken home by a guardian / someone else): absent from then on. */
  leftAt?: Date;
  leftWithBn?: string;
  order: number;
  createdAt: Date;
  updatedAt: Date;
}

const TripPersonSchema = new Schema<ITripPerson>(
  {
    tripId: { type: Schema.Types.ObjectId, ref: "Trip", required: true },
    kind: { type: String, enum: TRIP_PERSON_KINDS, required: true },
    studentId: { type: Schema.Types.ObjectId, ref: "Student" },
    staffId: { type: Schema.Types.ObjectId, ref: "User" },
    nameBn: { type: String, required: true, trim: true },
    classLabelBn: { type: String, trim: true },
    gender: { type: String, enum: GENDERS, required: true },
    careGroupId: { type: Schema.Types.ObjectId, ref: "TripGroup" },
    gameGroupId: { type: Schema.Types.ObjectId, ref: "TripGroup" },
    vehicleGroupId: { type: Schema.Types.ObjectId, ref: "TripGroup" },
    seatLabelBn: { type: String, trim: true },
    withPersonId: { type: Schema.Types.ObjectId, ref: "TripPerson" },
    noteBn: { type: String, trim: true },
    absent: { type: Boolean, default: false },
    leftAt: { type: Date },
    leftWithBn: { type: String, trim: true },
    order: { type: Number, required: true, min: 1 },
  },
  { timestamps: true },
);

TripPersonSchema.index({ tripId: 1, careGroupId: 1, order: 1 });
TripPersonSchema.index({ tripId: 1, staffId: 1 });
TripPersonSchema.index({ tripId: 1, studentId: 1 });

export const TripPerson = model<ITripPerson>("TripPerson", TripPersonSchema);