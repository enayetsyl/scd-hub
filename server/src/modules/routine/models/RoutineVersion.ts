import { Schema, model, Document, Types } from "mongoose";
import type { DayOfWeek, PeriodTrack, RoutineSubject } from "@scd/shared";

/**
 * A numbered version of a routine that stays in force from its effectiveFrom date.
 * Once published, versions are immutable snapshots of the slots in force on that date.
 */
export interface IRoutineVersionSnapshot {
  slots: Array<{
    dayOfWeek: DayOfWeek;
    periodNumber: number;
    subject: RoutineSubject;
    track: PeriodTrack;
    isBreak: boolean;
    sectionId?: string | null;
    sectionName?: string | null;
    subjectGroupId?: string | null;
    subjectGroupName?: string | null;
    teacherId?: string | null;
    teacherName?: string | null;
    roomId?: string | null;
    roomName?: string | null;
    effectiveFrom: Date;
    effectiveTo?: Date | null;
  }>;
  periodLists: Record<string, Array<{
    periodNumber: number;
    durationMin: number;
    isBreak: boolean;
    track: PeriodTrack;
    nameBn: string;
  }>>;
}

export interface IRoutineVersion extends Document {
  _id: Types.ObjectId;
  academicYearId: Types.ObjectId;
  number: number;
  title: string;
  note: string;
  effectiveFrom: Date;
  status: "DRAFT" | "PUBLISHED";
  createdBy: Types.ObjectId;
  publishedBy?: Types.ObjectId;
  publishedAt?: Date;
  snapshot?: IRoutineVersionSnapshot;
  createdAt: Date;
  updatedAt: Date;
}

const SnapshotSlotSchema = new Schema({
  dayOfWeek: { type: String, required: true, enum: ["SUN", "MON", "TUE", "WED", "THU", "FRI", "SAT"] },
  periodNumber: { type: Number, required: true, min: 1 },
  subject: { type: String, required: true },
  track: { type: String, required: true, enum: ["general", "quran", "arabic"] },
  isBreak: { type: Boolean, default: false },
  sectionId: { type: String, nullable: true },
  sectionName: { type: String, nullable: true },
  subjectGroupId: { type: String, nullable: true },
  subjectGroupName: { type: String, nullable: true },
  teacherId: { type: String, nullable: true },
  teacherName: { type: String, nullable: true },
  roomId: { type: String, nullable: true },
  roomName: { type: String, nullable: true },
  effectiveFrom: { type: Date, required: true },
  effectiveTo: { type: Date, nullable: true },
}, { _id: false });

const PeriodListSchema = new Schema({
  periodNumber: { type: Number, required: true },
  durationMin: { type: Number, required: true },
  isBreak: { type: Boolean, default: false },
  track: { type: String, required: true, enum: ["general", "quran", "arabic"] },
  nameBn: { type: String, required: true },
}, { _id: false });

const SnapshotSchema = new Schema({
  slots: [SnapshotSlotSchema],
  periodLists: {
    type: Map,
    of: [PeriodListSchema],
    default: new Map(),
  },
}, { _id: false });

const RoutineVersionSchema = new Schema<IRoutineVersion>({
  academicYearId: { type: Schema.Types.ObjectId, ref: "AcademicYear", required: true },
  number: { type: Number, required: false }, // Null for drafts
  title: { type: String, required: true, trim: true },
  note: { type: String, required: true, trim: true },
  effectiveFrom: { type: Date, required: true },
  status: { type: String, enum: ["DRAFT", "PUBLISHED"], default: "DRAFT" },
  createdBy: { type: Schema.Types.ObjectId, ref: "User", required: true },
  publishedBy: { type: Schema.Types.ObjectId, ref: "User", required: false },
  publishedAt: { type: Date, required: false },
  snapshot: { type: SnapshotSchema, required: false },
}, { timestamps: true });

// Unique index on (academicYearId, number) - partial for drafts (no number)
RoutineVersionSchema.index({ academicYearId: 1, number: 1 }, { 
  unique: true, 
  partialFilterExpression: { number: { $exists: true } } 
});

// Only one DRAFT per (academicYearId, effectiveFrom)
RoutineVersionSchema.index(
  { academicYearId: 1, effectiveFrom: 1, status: 1 },
  { unique: true, partialFilterExpression: { status: "DRAFT" } }
);

export const RoutineVersion = model<IRoutineVersion>("RoutineVersion", RoutineVersionSchema);