/** One giving-out plan per academic year: the item list. */
import { Schema, model, Types } from "mongoose";

export interface IDistributionPlan {
  _id: Types.ObjectId;
  academicYearId: Types.ObjectId;
  items: { key: string; nameBn: string; order: number; active: boolean }[];
  fillRunId?: string;
  createdById: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const ItemSchema = new Schema(
  {
    key: { type: String, required: true },
    nameBn: { type: String, required: true, trim: true },
    order: { type: Number, required: true },
    active: { type: Boolean, default: true },
  },
  { _id: false },
);

const DistributionPlanSchema = new Schema<IDistributionPlan>(
  {
    academicYearId: { type: Schema.Types.ObjectId, ref: "AcademicYear", required: true },
    items: { type: [ItemSchema], default: [] },
    fillRunId: { type: String },
    createdById: { type: Schema.Types.ObjectId, ref: "User", required: true },
  },
  { timestamps: true, minimize: false },
);
DistributionPlanSchema.index({ academicYearId: 1 }, { unique: true });

export const DistributionPlan = model<IDistributionPlan>("DistributionPlan", DistributionPlanSchema);
