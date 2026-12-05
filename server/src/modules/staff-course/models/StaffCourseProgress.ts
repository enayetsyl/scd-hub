import mongoose, { Schema, type Document } from "mongoose";

export interface IStaffCourseProgress extends Document {
  course: "PHONICS";
  chapterKey: string;
  userId: mongoose.Types.ObjectId;
  readAt?: Date;
  quizScore?: number;
  quizTotal?: number;
  createdAt: Date;
  updatedAt: Date;
}

const StaffCourseProgressSchema = new Schema<IStaffCourseProgress>(
  {
    course: { type: String, enum: ["PHONICS"], required: true },
    chapterKey: { type: String, required: true },
    userId: { type: Schema.Types.ObjectId, ref: "User", required: true },
    readAt: { type: Date },
    quizScore: { type: Number },
    quizTotal: { type: Number },
  },
  { timestamps: true },
);

StaffCourseProgressSchema.index({ course: 1, chapterKey: 1, userId: 1 }, { unique: true });

export const StaffCourseProgress = mongoose.model<IStaffCourseProgress>(
  "StaffCourseProgress",
  StaffCourseProgressSchema,
);