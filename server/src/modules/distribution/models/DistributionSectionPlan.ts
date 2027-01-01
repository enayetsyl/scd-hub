/** The numbers per child and the responsible teacher of one section. */
import { Schema, model, Types } from "mongoose";

export interface IDistributionSectionPlan {
  _id: Types.ObjectId;
  planId: Types.ObjectId;
  sectionId: Types.ObjectId;
  /** No key = 0. */
  numbers: Record<string, number>;
  /** Absent = Section.classTeacherId. */
  responsibleTeacherId?: Types.ObjectId;
  fillRunId?: string;
  createdAt: Date;
  updatedAt: Date;
}

const DistributionSectionPlanSchema = new Schema<IDistributionSectionPlan>(
  {
    planId: { type: Schema.Types.ObjectId, ref: "DistributionPlan", required: true },
    sectionId: { type: Schema.Types.ObjectId, ref: "Section", required: true },
    numbers: { type: Schema.Types.Mixed, default: () => ({}) },
    responsibleTeacherId: { type: Schema.Types.ObjectId, ref: "User" },
    fillRunId: { type: String },
  },
  { timestamps: true, minimize: false },
);
DistributionSectionPlanSchema.index({ planId: 1, sectionId: 1 }, { unique: true });

export const DistributionSectionPlan = model<IDistributionSectionPlan>("DistributionSectionPlan", DistributionSectionPlanSchema);
