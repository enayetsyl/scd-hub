/**
 * ExamSeatPlan — who sits where on one exam day (EF-1, D-#1690).
 *
 * One row per (exam, date). `rooms` holds the rooms of that day; each room is a list of
 * tables (two seats each, left and right of the table; a CIRCLE room — Nursery/KG on the
 * floor — uses one seat per entry). A seat holds a student id or null (empty).
 *
 * Nothing here is visible to a teacher or a family until `publishedAt` is set. The paper
 * label of a seat (class + the routine subject of that date, or the Arabic book) is NEVER
 * stored: it is derived live from the routine and the Arabic groups, so a routine edit is
 * followed, not copied.
 *
 * Identity/operational plane; no corpus path (ADR-005).
 */
import { Schema, model, Document, Types } from "mongoose";

export const SEAT_LAYOUTS = ["TABLES", "CIRCLE"] as const;
export type SeatLayout = (typeof SEAT_LAYOUTS)[number];
export const SEAT_SIDES = ["L", "R", "C"] as const;
export type SeatSide = (typeof SEAT_SIDES)[number];

export interface ISeatTable {
  /** Table number inside the room (1-based). */
  t: number;
  /** Row from the front, 0-based. */
  row: number;
  side: SeatSide;
  /** Exactly two entries: a student id or null. */
  seats: (Types.ObjectId | null)[];
}

export interface ISeatRoom {
  no: number;
  title: string;
  layout: SeatLayout;
  invigilatorUserId?: Types.ObjectId | null;
  tables: ISeatTable[];
}

export interface ISeatComment {
  _id: Types.ObjectId;
  byUserId: Types.ObjectId;
  text: string;
  /** The room the comment is about; null = the whole day. */
  roomNo?: number | null;
  at: Date;
  resolvedAt?: Date | null;
  resolvedBy?: Types.ObjectId | null;
}

/** Question papers handed out to the students of one room on this day (Exam centre, "প্রশ্নপত্র বিতরণ"). */
export interface IPapersOut {
  roomNo: number;
  count: number;
  /** The invigilator who handed them out. */
  byUserId: Types.ObjectId;
  /** When (the exam day, Dhaka). */
  at: Date;
  recordedBy: Types.ObjectId;
}

export interface IExamSeatPlan extends Document {
  _id: Types.ObjectId;
  examId: Types.ObjectId;
  /** `YYYY-MM-DD`. */
  dateKey: string;
  rooms: ISeatRoom[];
  support: { boysUserId?: Types.ObjectId | null; girlsUserId?: Types.ObjectId | null };
  publishedAt?: Date | null;
  publishedBy?: Types.ObjectId | null;
  /** A senior teacher's check notes on this day (owner 29 Nov 2026). */
  comments: ISeatComment[];
  /**
   * Question papers handed out per room, kept beside `rooms` (not inside) so a re-import of the rooms never wipes it.
   * One row per room number; recording again replaces it. Everything else of a room's day (envelope, scripts
   * back) stays in ExamCustodyEvent.
   */
  papersOut: IPapersOut[];
  createdAt: Date;
  updatedAt: Date;
}

const TableSchema = new Schema<ISeatTable>(
  {
    t: { type: Number, required: true },
    row: { type: Number, required: true, default: 0 },
    side: { type: String, enum: SEAT_SIDES, required: true, default: "L" },
    seats: { type: [Schema.Types.Mixed], default: [null, null] },
  },
  { _id: false },
);

const RoomSchema = new Schema<ISeatRoom>(
  {
    no: { type: Number, required: true },
    title: { type: String, default: "", trim: true },
    layout: { type: String, enum: SEAT_LAYOUTS, default: "TABLES" },
    invigilatorUserId: { type: Schema.Types.ObjectId, ref: "User", default: null },
    tables: { type: [TableSchema], default: [] },
  },
  { _id: false },
);

const CommentSchema = new Schema<ISeatComment>({
  byUserId: { type: Schema.Types.ObjectId, ref: "User", required: true },
  text: { type: String, required: true, trim: true, maxlength: 1000 },
  roomNo: { type: Number, default: null },
  at: { type: Date, default: () => new Date() },
  resolvedAt: { type: Date, default: null },
  resolvedBy: { type: Schema.Types.ObjectId, ref: "User", default: null },
});

const PapersOutSchema = new Schema<IPapersOut>(
  {
    roomNo: { type: Number, required: true },
    count: { type: Number, required: true, min: 0 },
    byUserId: { type: Schema.Types.ObjectId, ref: "User", required: true },
    at: { type: Date, required: true },
    recordedBy: { type: Schema.Types.ObjectId, ref: "User", required: true },
  },
  { _id: false },
);

const ExamSeatPlanSchema = new Schema<IExamSeatPlan>(
  {
    examId: { type: Schema.Types.ObjectId, ref: "Exam", required: true },
    dateKey: { type: String, required: true },
    rooms: { type: [RoomSchema], default: [] },
    support: {
      boysUserId: { type: Schema.Types.ObjectId, ref: "User", default: null },
      girlsUserId: { type: Schema.Types.ObjectId, ref: "User", default: null },
    },
    publishedAt: { type: Date, default: null },
    publishedBy: { type: Schema.Types.ObjectId, ref: "User", default: null },
    comments: { type: [CommentSchema], default: [] },
    papersOut: { type: [PapersOutSchema], default: [] },
  },
  { timestamps: true },
);

ExamSeatPlanSchema.index({ examId: 1, dateKey: 1 }, { unique: true });
ExamSeatPlanSchema.index({ "rooms.invigilatorUserId": 1 });

export const ExamSeatPlan = model<IExamSeatPlan>("ExamSeatPlan", ExamSeatPlanSchema);
