import mongoose, { Schema, type Document } from "mongoose";

export interface IStaffCourseChapter extends Document {
  course: "PHONICS";
  key: string;
  order: number;
  titleEn: string;
  titleBn: string;
  brief: string[];
  briefBn: string[];
  sections: Array<{
    heading: string;
    blocks: Array<{
      p?: string;
      list?: string[];
      check?: string[];
      tableHead?: string[];
      tableRows?: string[][];
    }>;
  }>;
  watch: Array<{
    label: string;
    code: string;
    youtubeUrl: string;
    driveUrl: string;
    from: string;
    to: string;
    notice: string;
  }>;
  quiz: Array<{
    q: string;
    options: string[];
    answer: number;
    why: string;
  }>;
  openQuestions: string[];
  createdAt: Date;
  updatedAt: Date;
}

const BlockSchema = new Schema(
  {
    p: { type: String },
    list: { type: [String] },
    check: { type: [String] },
    tableHead: { type: [String] },
    tableRows: { type: [[String]] },
  },
  { _id: false },
);

const SectionSchema = new Schema(
  {
    heading: { type: String, required: true },
    blocks: { type: [BlockSchema], required: true },
  },
  { _id: false },
);

const WatchSchema = new Schema(
  {
    label: { type: String, required: true },
    code: { type: String, required: true },
    youtubeUrl: { type: String, default: "" }, // owner 5 Dec 2026: YouTube first, Drive copy as the fallback
    driveUrl: { type: String, default: "" },
    from: { type: String, required: true },
    to: { type: String, required: true },
    notice: { type: String },
  },
  { _id: false },
);

const QuizSchema = new Schema(
  {
    q: { type: String, required: true },
    options: { type: [String], required: true },
    answer: { type: Number, required: true },
    why: { type: String, required: true },
  },
  { _id: false },
);

const StaffCourseChapterSchema = new Schema<IStaffCourseChapter>(
  {
    course: { type: String, enum: ["PHONICS"], required: true },
    key: { type: String, required: true },
    order: { type: Number, required: true },
    titleEn: { type: String, required: true },
    titleBn: { type: String, required: true },
    brief: { type: [String], default: [] },
    briefBn: { type: [String], default: [] },
    sections: { type: [SectionSchema], default: [] },
    watch: { type: [WatchSchema], default: [] },
    quiz: { type: [QuizSchema], default: [] },
    openQuestions: { type: [String], default: [] },
  },
  { timestamps: true },
);

StaffCourseChapterSchema.index({ course: 1, key: 1 }, { unique: true });

export const StaffCourseChapter = mongoose.model<IStaffCourseChapter>(
  "StaffCourseChapter",
  StaffCourseChapterSchema,
);