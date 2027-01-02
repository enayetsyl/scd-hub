/**
 * শিক্ষার্থী তালিকা — three read-only queries behind `students:directory` (owner 2 Jan 2027).
 * A guardian login is refused even if the right was stored for it.
 */
import { callerHasPermission } from "@scd/shared";
import { builder } from "../../../schema";
import { pageRef } from "../../../pageRef";
import type { AppContext } from "../../../context";
import { ForbiddenError } from "../../../middleware/authz";
import { assertStudentProfileRead } from "../../trackers/resolvers/studentProfile";
import {
  studentListCard,
  studentListClasses,
  studentListPage,
  type StudentListCard,
  type StudentListClassCount,
  type StudentListRow,
} from "../services/StudentListService";

const SectionCountRef = builder.objectRef<StudentListClassCount["sections"][number]>("StudentListSectionCount");
SectionCountRef.implement({
  fields: (t) => ({
    sectionId: t.exposeString("sectionId", { nullable: true }),
    code: t.exposeString("code", { nullable: true }),
    nameBn: t.exposeString("nameBn", { nullable: true }),
    count: t.exposeInt("count", { nullable: true }),
  }),
});

const ClassCountRef = builder.objectRef<StudentListClassCount>("StudentListClass");
ClassCountRef.implement({
  fields: (t) => ({
    classId: t.exposeString("classId", { nullable: true }),
    level: t.exposeInt("level", { nullable: true }),
    nameBn: t.exposeString("nameBn", { nullable: true }),
    count: t.exposeInt("count", { nullable: true }),
    sections: t.field({ type: [SectionCountRef], nullable: true, resolve: (c) => c.sections }),
  }),
});

const RowRef = builder.objectRef<StudentListRow>("StudentListRow");
const CardRef = builder.objectRef<StudentListCard>("StudentListCard");
RowRef.implement({});
CardRef.implement({});
// The card is the row plus a few fields, so both types take the row fields from one list.
for (const ref of [RowRef, CardRef as unknown as typeof RowRef]) {
  builder.objectFields(ref, (t) => ({
    id: t.exposeString("id", { nullable: true }),
    schoolId: t.exposeString("schoolId", { nullable: true }),
    name: t.exposeString("name", { nullable: true }),
    nameBn: t.exposeString("nameBn", { nullable: true }),
    classId: t.exposeString("classId", { nullable: true }),
    classLevel: t.exposeInt("classLevel", { nullable: true }),
    classNameBn: t.exposeString("classNameBn", { nullable: true }),
    sectionId: t.exposeString("sectionId", { nullable: true }),
    sectionCode: t.exposeString("sectionCode", { nullable: true }),
    sectionNameBn: t.exposeString("sectionNameBn", { nullable: true }),
  }));
}
builder.objectFields(CardRef, (t) => ({
  gender: t.exposeString("gender", { nullable: true }),
  classTeacherName: t.exposeString("classTeacherName", { nullable: true }),
  quranGroupNameBn: t.exposeString("quranGroupNameBn", { nullable: true }),
  quranGroupLevel: t.exposeString("quranGroupLevel", { nullable: true }),
  quranGroupGender: t.exposeString("quranGroupGender", { nullable: true }),
  arabicGroupNameBn: t.exposeString("arabicGroupNameBn", { nullable: true }),
  arabicGroupLevel: t.exposeString("arabicGroupLevel", { nullable: true }),
  arabicGroupGender: t.exposeString("arabicGroupGender", { nullable: true }),
  canOpenProfile: t.exposeBoolean("canOpenProfile", { nullable: true }),
}));

const PageRef = pageRef("StudentListPage", RowRef);

function assertStaff(ctx: AppContext): void {
  if (ctx.auth?.role === "GUARDIAN") throw new ForbiddenError();
}

/** The profile's own gate, asked in advance so the card only offers a button that will work. */
async function canOpenProfile(ctx: AppContext, card: StudentListCard): Promise<boolean> {
  // A child with no section has no profile scope to test (the gate reads the section).
  if (!card.sectionId || !callerHasPermission(ctx.auth!, "student_profile:view")) return false;
  try {
    await assertStudentProfileRead(ctx, card.id);
    return true;
  } catch (e) {
    if (e instanceof ForbiddenError) return false;
    throw e;
  }
}

builder.queryFields((t) => ({
  studentListClasses: t.field({
    type: [ClassCountRef],
    nullable: true,
    authScopes: { hasPermission: "students:directory" },
    resolve: (_r, _a, ctx) => {
      assertStaff(ctx);
      return studentListClasses();
    },
  }),
  studentListPage: t.field({
    type: PageRef,
    nullable: true,
    authScopes: { hasPermission: "students:directory" },
    args: {
      classId: t.arg.string({ required: false }),
      sectionId: t.arg.string({ required: false }),
      search: t.arg.string({ required: false }),
      page: t.arg.int({ required: false }),
      pageSize: t.arg.int({ required: false }),
    },
    resolve: (_r, args, ctx) => {
      assertStaff(ctx);
      return studentListPage(args);
    },
  }),
  studentListCard: t.field({
    type: CardRef,
    nullable: true,
    authScopes: { hasPermission: "students:directory" },
    args: { studentId: t.arg.string({ required: true }) },
    resolve: async (_r, { studentId }, ctx) => {
      assertStaff(ctx);
      const card = await studentListCard(studentId);
      return card && { ...card, canOpenProfile: await canOpenProfile(ctx, card) };
    },
  }),
}));
