import { Schema, model, Document, Types } from "mongoose";

/**
 * A data-driven "class opening" for specific Quran groups on dates the calendar
 * marks as HOLIDAY (D-#1651 follow-up). When no opening row exists, every
 * behaviour stays exactly as today — the whole school sees the holiday.
 *
 * Only Quran groups (track:"quran") are referenced. The opening defines a
 * contiguous date range (fromKey..toKey, Dhaka YYYY-MM-DD keys), a set of
 * excepted keys inside that range, the group ids, and a single daily window
 * (startTime/endTime, "HH:MM" 24h). Weekday filtering is applied at read time:
 * only Sunday–Thursday days within the range are admitted (Friday/Saturday are
 * always excluded regardless of the range).
 */
export interface IClassOpening extends Document {
  _id: Types.ObjectId;
  /** Inclusive start of the opening range (Dhaka "YYYY-MM-DD"). */
  fromKey: string;
  /** Inclusive end of the opening range (Dhaka "YYYY-MM-DD"). */
  toKey: string;
  /** Date keys within [fromKey, toKey] that are NOT open (e.g. a single Friday inside a long range). */
  exceptKeys: string[];
  /** The Quran SubjectGroup ids this opening applies to. */
  groupIds: Types.ObjectId[];
  /** Daily start time "HH:MM" (24h, Dhaka). */
  startTime: string;
  /** Daily end time "HH:MM" (24h, Dhaka). */
  endTime: string;
  /** Master switch — inactive rows are ignored everywhere. */
  active: boolean;
  createdAt: Date;
  updatedAt: Date;
}

const ClassOpeningSchema = new Schema<IClassOpening>(
  {
    fromKey: {
      type: String,
      required: true,
      trim: true,
      match: /^\d{4}-\d{2}-\d{2}$/,
    },
    toKey: {
      type: String,
      required: true,
      trim: true,
      match: /^\d{4}-\d{2}-\d{2}$/,
    },
    exceptKeys: {
      type: [String],
      default: [],
      validate: {
        validator: (arr: string[]) => arr.every((k) => /^\d{4}-\d{2}-\d{2}$/.test(k)),
        message: "exceptKeys must be YYYY-MM-DD strings",
      },
    },
    groupIds: {
      type: [Schema.Types.ObjectId],
      required: true,
      ref: "SubjectGroup",
      validate: {
        validator: (arr: Types.ObjectId[]) => arr.length > 0,
        message: "At least one groupId is required",
      },
    },
    startTime: {
      type: String,
      required: true,
      trim: true,
      match: /^([01]\d|2[0-3]):[0-5]\d$/,
    },
    endTime: {
      type: String,
      required: true,
      trim: true,
      match: /^([01]\d|2[0-3]):[0-5]\d$/,
    },
    active: { type: Boolean, default: true },
  },
  { timestamps: true },
);

ClassOpeningSchema.index({ fromKey: 1, toKey: 1 });
ClassOpeningSchema.index({ groupIds: 1, active: 1 });

/** Validate fromKey <= toKey and startTime < endTime at save time. */
ClassOpeningSchema.pre("validate", function (next) {
  if (this.fromKey && this.toKey && this.fromKey > this.toKey) {
    return next(new Error("fromKey must not be after toKey"));
  }
  if (this.startTime && this.endTime && this.startTime >= this.endTime) {
    return next(new Error("startTime must be before endTime"));
  }
  next();
});

export const ClassOpening = model<IClassOpening>("ClassOpening", ClassOpeningSchema);
