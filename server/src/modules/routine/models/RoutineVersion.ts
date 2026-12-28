import { Schema, model, Document, Types } from "mongoose";
import type { DayOfWeek, RoutineSubject, PeriodTrack } from "@scd/shared";

/**
 * A numbered version of the routine, in force from `effectiveFrom` until a later one starts.
 *
 * Slot rows alone cannot keep a routine that was given out (an edit made before its start date
 * overwrites the row), so publishing freezes plain values — ids AND names — into `snapshot`.
 * A published version is never edited or deleted. Staff/operational plane (names teachers).
 */
export interface RoutineVersionSlot {
  dayOfWeek: DayOfWeek;
  periodNumber: number;
  /** Null when no period grid covers the period. */
  startMinutes: number | null;
  endMinutes: number | null;
  /** Exactly one of sectionId / subjectGroupId is set. */
  sectionId: string | null;
  sectionName: string | null;
  subjectGroupId: string | null;
  subjectGroupName: string | null;
  subject: RoutineSubject;
  track: PeriodTrack;
  isBreak: boolean;
  teacherId: string | null;
  teacherName: string | null;
  roomId: string | null;
  roomName: string | null;
}

export interface RoutineVersionPeriod {
  periodNumber: number;
  startMinutes: number;
  endMinutes: number;
  durationMin: number;
  isBreak: boolean;
  track: PeriodTrack;
  nameBn: string;
}

export interface RoutineVersionPeriodList {
  audienceKey: string;
  periods: RoutineVersionPeriod[];
}

export interface RoutineVersionSnapshot {
  slots: RoutineVersionSlot[];
  periodLists: RoutineVersionPeriodList[];
}

export interface IRoutineVersion extends Document {
  _id: Types.ObjectId;
  academicYearId: Types.ObjectId;
  /** Given at publish; absent on a draft. */
  number?: number;
  title: string;
  note: string;
  /** The Dhaka calendar day, stored as slots store dates (UTC midnight of that day). */
  effectiveFrom: Date;
  status: "DRAFT" | "PUBLISHED";
  createdBy: Types.ObjectId;
  publishedBy?: Types.ObjectId;
  publishedAt?: Date;
  snapshot?: RoutineVersionSnapshot | null;
  createdAt: Date;
  updatedAt: Date;
}

const nullableString = { type: String, default: null };

const SlotSchema = new Schema<RoutineVersionSlot>(
  {
    dayOfWeek: { type: String, required: true },
    periodNumber: { type: Number, required: true },
    startMinutes: { type: Number, default: null },
    endMinutes: { type: Number, default: null },
    sectionId: nullableString,
    sectionName: nullableString,
    subjectGroupId: nullableString,
    subjectGroupName: nullableString,
    subject: { type: String, required: true },
    track: { type: String, required: true },
    isBreak: { type: Boolean, default: false },
    teacherId: nullableString,
    teacherName: nullableString,
    roomId: nullableString,
    roomName: nullableString,
  },
  { _id: false },
);

const PeriodSchema = new Schema<RoutineVersionPeriod>(
  {
    periodNumber: { type: Number, required: true },
    startMinutes: { type: Number, required: true },
    endMinutes: { type: Number, required: true },
    durationMin: { type: Number, required: true },
    isBreak: { type: Boolean, default: false },
    track: { type: String, required: true },
    nameBn: { type: String, required: true },
  },
  { _id: false },
);

const PeriodListSchema = new Schema<RoutineVersionPeriodList>(
  { audienceKey: { type: String, required: true }, periods: { type: [PeriodSchema], default: [] } },
  { _id: false },
);

const SnapshotSchema = new Schema<RoutineVersionSnapshot>(
  { slots: { type: [SlotSchema], default: [] }, periodLists: { type: [PeriodListSchema], default: [] } },
  { _id: false },
);

const RoutineVersionSchema = new Schema<IRoutineVersion>(
  {
    academicYearId: { type: Schema.Types.ObjectId, ref: "AcademicYear", required: true },
    number: { type: Number },
    title: { type: String, required: true, trim: true },
    note: { type: String, default: "", trim: true },
    effectiveFrom: { type: Date, required: true },
    status: { type: String, enum: ["DRAFT", "PUBLISHED"], default: "DRAFT" },
    createdBy: { type: Schema.Types.ObjectId, ref: "User", required: true },
    publishedBy: { type: Schema.Types.ObjectId, ref: "User" },
    publishedAt: { type: Date },
    snapshot: { type: SnapshotSchema, default: null },
  },
  { timestamps: true },
);

// Numbers are unique within a year; drafts have none, so the index is partial.
RoutineVersionSchema.index(
  { academicYearId: 1, number: 1 },
  { unique: true, partialFilterExpression: { number: { $exists: true } } },
);
// One draft per (year, start day).
RoutineVersionSchema.index(
  { academicYearId: 1, effectiveFrom: 1 },
  { unique: true, partialFilterExpression: { status: "DRAFT" } },
);

export const RoutineVersion = model<IRoutineVersion>("RoutineVersion", RoutineVersionSchema);
