import { Schema, model, Document, Types } from "mongoose";

/**
 * A CLOSED period of a child's Quran/Arabic group (YC-8, docs/prd-year-change.md).
 *
 * `SubjectGroupMembership` stays "the current group only"; this collection holds what was
 * true before each change, so a reader asking about a past date (attendance, ranking,
 * revision, exam views) still sees the group of that date. `groupId: null` = the child was
 * in NO group of that track then (a new admission assigned later, or removed and re-added).
 *
 * `fromKey` "" = from the start; `toKey` = the last day. The periods of one child+track are
 * contiguous and never overlap. Written only by `GroupMembershipService`.
 *
 * Identity-bearing (references a Student) → operational/identity plane, behind the
 * ADR-005 firewall; the corpus plane never imports it.
 */
export interface ISubjectGroupPastMembership extends Document {
  _id: Types.ObjectId;
  studentId: Types.ObjectId;
  groupId: Types.ObjectId | null;
  track: string;
  fromKey: string;
  toKey: string;
  reason: string;
  createdAt: Date;
  updatedAt: Date;
}

const SubjectGroupPastMembershipSchema = new Schema<ISubjectGroupPastMembership>(
  {
    studentId: { type: Schema.Types.ObjectId, ref: "Student", required: true },
    groupId: { type: Schema.Types.ObjectId, ref: "SubjectGroup", default: null },
    track: { type: String, required: true },
    fromKey: { type: String, default: "" },
    toKey: { type: String, required: true },
    reason: { type: String, required: true },
  },
  { timestamps: true },
);

// One period per child+track ends on a given day (also refuses a concurrent double write).
SubjectGroupPastMembershipSchema.index({ studentId: 1, track: 1, toKey: 1 }, { unique: true });
SubjectGroupPastMembershipSchema.index({ groupId: 1, track: 1 });

export const SubjectGroupPastMembership = model<ISubjectGroupPastMembership>(
  "SubjectGroupPastMembership",
  SubjectGroupPastMembershipSchema,
);
