import mongoose, { Schema, type Document } from "mongoose";

export interface IStaffCourseNote extends Document {
  course: "PHONICS";
  chapterKey: string;
  userId: mongoose.Types.ObjectId;
  text: string;
  createdAt: Date;
  updatedAt: Date;
}

const StaffCourseNoteSchema = new Schema<IStaffCourseNote>(
  {
    course: { type: String, enum: ["PHONICS"], required: true },
    chapterKey: { type: String, required: true },
    userId: { type: Schema.Types.ObjectId, ref: "User", required: true },
    text: { type: String, required: true, maxlength: 2000 },
  },
  { timestamps: true },
);

StaffCourseNoteSchema.index({ course: 1, chapterKey: 1, userId: 1 }, { unique: true });

export const StaffCourseNote = mongoose.model<IStaffCourseNote>(
  "StaffCourseNote",
  StaffCourseNoteSchema,
);