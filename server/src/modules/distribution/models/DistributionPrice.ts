/** One price row of one class in one year (বইয়ের দাম). Information only: nothing here reaches fees or finance. */
import { Schema, model, Types } from "mongoose";

export const PRICE_CHANGE_KINDS = ["ADDED", "COPIED", "PRICE", "NAME", "ITEM", "COUNT", "ON", "OFF"] as const;
export type PriceChangeKind = (typeof PRICE_CHANGE_KINDS)[number];

export interface IDistributionPriceChange {
  _id: Types.ObjectId;
  at: Date;
  byUserId: Types.ObjectId;
  what: PriceChangeKind[];
  /** Both always stored; equal when the price did not change. */
  priceFrom: number | null;
  priceTo: number | null;
  nameFrom?: string;
  nameTo?: string;
}

export interface IDistributionPrice {
  _id: Types.ObjectId;
  academicYearId: Types.ObjectId;
  /** -1 = Nursery, 0 = KG, 1..6. */
  classLevel: number;
  nameBn: string;
  /** null = not decided yet. */
  price: number | null;
  /** A distribution item's key. Absent (never null) when not linked. */
  itemKey?: string;
  /** "শিশুর হিসাবে ধরা হবে": only ever true on a linked row. */
  countForChild: boolean;
  order: number;
  active: boolean;
  /** Something was given at this row, so it can only be switched off. */
  used: boolean;
  copiedFromId?: Types.ObjectId;
  /** Only ever pushed. */
  changes: IDistributionPriceChange[];
  __v?: number;
  createdAt: Date;
  updatedAt: Date;
}

const ChangeSchema = new Schema<IDistributionPriceChange>({
  at: { type: Date, required: true },
  byUserId: { type: Schema.Types.ObjectId, ref: "User", required: true },
  what: { type: [String], enum: [...PRICE_CHANGE_KINDS], required: true },
  priceFrom: { type: Number, default: null },
  priceTo: { type: Number, default: null },
  nameFrom: { type: String },
  nameTo: { type: String },
});

const DistributionPriceSchema = new Schema<IDistributionPrice>(
  {
    academicYearId: { type: Schema.Types.ObjectId, ref: "AcademicYear", required: true },
    classLevel: { type: Number, required: true },
    nameBn: { type: String, required: true },
    price: { type: Number, default: null },
    itemKey: { type: String },
    countForChild: { type: Boolean, default: false },
    order: { type: Number, required: true },
    active: { type: Boolean, default: true },
    used: { type: Boolean, default: false },
    copiedFromId: { type: Schema.Types.ObjectId, ref: "DistributionPrice" },
    changes: { type: [ChangeSchema], default: [] },
  },
  { timestamps: true },
);
DistributionPriceSchema.index({ academicYearId: 1, classLevel: 1, order: 1 });
// One active row per item and class.
DistributionPriceSchema.index(
  { academicYearId: 1, classLevel: 1, itemKey: 1 },
  { unique: true, partialFilterExpression: { active: true, itemKey: { $exists: true } } },
);
// Two copies at once cannot both succeed.
DistributionPriceSchema.index(
  { academicYearId: 1, copiedFromId: 1 },
  { unique: true, partialFilterExpression: { copiedFromId: { $exists: true } } },
);

export const DistributionPrice = model<IDistributionPrice>("DistributionPrice", DistributionPriceSchema);
