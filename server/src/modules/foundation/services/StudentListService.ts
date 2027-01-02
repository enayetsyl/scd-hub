/**
 * শিক্ষার্থী তালিকা — the read-only list of the children on roll, for any staff member with
 * `students:directory` (owner 2 Jan 2027). Deliberately thin: the Student select names only
 * schoolId, name, nameBn, classId, sectionId (the card adds gender). No guardian, phone, address,
 * date of birth, blood group, fee, mark, health or attendance is read here.
 *
 * Identity plane (ADR-005) — no corpus path.
 */
import { Types, isValidObjectId } from "mongoose";
import { Student } from "../models/Student";
import { Class } from "../models/Class";
import { Section } from "../models/Section";
import { User } from "../models/User";
import { SubjectGroup } from "../../routine/models/SubjectGroup";
import { membershipTimeline, todayKey } from "../../routine/services/GroupMembershipService";
import { normalizeBanglaDigits } from "../../questions/search";
import { personName } from "../../../lib/personName";
import { pageOf, type Page, type PageArgs } from "../../../lib/paging";
import { currentYearFilter } from "./currentYear";

export interface StudentListRow {
  id: string;
  schoolId: string;
  name: string;
  nameBn: string | null;
  classId: string;
  classLevel: number;
  classNameBn: string;
  sectionId: string | null;
  sectionCode: string | null;
  sectionNameBn: string | null;
}

export interface StudentListClassCount {
  classId: string;
  level: number;
  nameBn: string;
  count: number;
  sections: Array<{ sectionId: string; code: string; nameBn: string; count: number }>;
}

export interface StudentListCard extends StudentListRow {
  gender: string | null;
  classTeacherName: string | null;
  quranGroupNameBn: string | null;
  quranGroupLevel: string | null;
  quranGroupGender: string | null;
  arabicGroupNameBn: string | null;
  arabicGroupLevel: string | null;
  arabicGroupGender: string | null;
  canOpenProfile: boolean;
}

interface StudentDoc {
  _id: Types.ObjectId;
  schoolId: string;
  name: string;
  nameBn?: string;
  classId: Types.ObjectId;
  sectionId?: Types.ObjectId;
  gender?: string;
}
interface ClassDoc {
  _id: Types.ObjectId;
  level: number;
  nameBn: string;
}
interface SectionDoc {
  _id: Types.ObjectId;
  code: string;
  nameBn: string;
  classTeacherId?: Types.ObjectId;
}

const FIELDS = "schoolId name nameBn classId sectionId";

const toRow = (s: StudentDoc, c: ClassDoc, sec: SectionDoc | undefined): StudentListRow => ({
  id: String(s._id),
  schoolId: s.schoolId,
  name: s.name,
  nameBn: s.nameBn ?? null,
  classId: String(c._id),
  classLevel: c.level,
  classNameBn: c.nameBn,
  sectionId: sec ? String(sec._id) : null,
  sectionCode: sec?.code ?? null,
  sectionNameBn: sec?.nameBn ?? null,
});

/** Every listed child (active, in a class of the current year), in four reads. */
async function listedRows(): Promise<StudentListRow[]> {
  const classes = (await Class.find(await currentYearFilter()).select("level nameBn").lean()) as unknown as ClassDoc[];
  const students = (await Student.find({ active: true, classId: { $in: classes.map((c) => c._id) } })
    .select(FIELDS)
    .lean()) as unknown as StudentDoc[];
  const sections = (await Section.find({ _id: { $in: students.map((s) => s.sectionId).filter(Boolean) } })
    .select("code nameBn")
    .lean()) as unknown as SectionDoc[];
  const classOf = new Map(classes.map((c) => [String(c._id), c]));
  const sectionOf = new Map(sections.map((s) => [String(s._id), s]));
  return students.map((s) => toRow(s, classOf.get(String(s.classId))!, sectionOf.get(String(s.sectionId))));
}

const bySection = (a: string | null, b: string | null): number =>
  a === b ? 0 : a === null ? 1 : b === null ? -1 : a.localeCompare(b);

export async function studentListClasses(): Promise<StudentListClassCount[]> {
  const byClass = new Map<string, StudentListClassCount>();
  for (const r of await listedRows()) {
    let c = byClass.get(r.classId);
    if (!c) byClass.set(r.classId, (c = { classId: r.classId, level: r.classLevel, nameBn: r.classNameBn, count: 0, sections: [] }));
    c.count++;
    if (!r.sectionId) continue;
    const s = c.sections.find((x) => x.sectionId === r.sectionId);
    if (s) s.count++;
    else c.sections.push({ sectionId: r.sectionId, code: r.sectionCode!, nameBn: r.sectionNameBn!, count: 1 });
  }
  for (const c of byClass.values()) c.sections.sort((a, b) => a.code.localeCompare(b.code));
  return [...byClass.values()].sort((a, b) => a.level - b.level);
}

/** Both sides of a search go through this: NFC (the two encodings of য়), Latin digits, single spaces. */
const norm = (s: string): string =>
  normalizeBanglaDigits(s.normalize("NFC")).replace(/\s+/g, " ").trim().toLowerCase();

export interface StudentListArgs extends PageArgs {
  classId?: string | null;
  sectionId?: string | null;
  search?: string | null;
}

export async function studentListPage(args: StudentListArgs): Promise<Page<StudentListRow>> {
  const { classId, sectionId } = args;
  if ((classId && !isValidObjectId(classId)) || (sectionId && !isValidObjectId(sectionId))) return pageOf([], args);
  const q = norm(args.search ?? "").slice(0, 100);
  const rows = (await listedRows()).filter(
    (r) =>
      (!classId || r.classId === classId) &&
      (!sectionId || r.sectionId === sectionId) &&
      (!q || [r.name, r.nameBn ?? "", r.schoolId].some((v) => norm(v).includes(q))),
  );
  rows.sort(
    (a, b) =>
      a.classLevel - b.classLevel ||
      bySection(a.sectionCode, b.sectionCode) ||
      personName(a).localeCompare(personName(b)) ||
      a.schoolId.localeCompare(b.schoolId, undefined, { numeric: true }),
  );
  return pageOf(rows, args);
}

/** The card of one listed child; null for a bad id, a child who left, or a class outside the current year.
 *  `canOpenProfile` is left false — the resolver knows the caller. */
export async function studentListCard(studentId: string): Promise<StudentListCard | null> {
  if (!isValidObjectId(studentId)) return null;
  const s = (await Student.findOne({ _id: studentId, active: true })
    .select(`${FIELDS} gender`)
    .lean()) as unknown as StudentDoc | null;
  if (!s) return null;
  const cls = (await Class.findOne({ _id: s.classId, ...(await currentYearFilter()) })
    .select("level nameBn")
    .lean()) as unknown as ClassDoc | null;
  if (!cls) return null;
  const section = s.sectionId
    ? ((await Section.findById(s.sectionId).select("code nameBn classTeacherId").lean()) as unknown as SectionDoc | null)
    : null;
  const teacher = section?.classTeacherId
    ? ((await User.findById(section.classTeacherId).select("name").lean()) as unknown as { name: string } | null)
    : null;

  const id = String(s._id);
  const held = (await membershipTimeline([id])).allOn(id, todayKey());
  const groups = held.length
    ? await SubjectGroup.find({ _id: { $in: held.map((m) => m.groupId) } }).select("track nameBn level gender active").lean()
    : [];
  const groupOf = (track: "quran" | "arabic") =>
    held
      .map((m) => ({ past: m.past, g: groups.find((g) => String(g._id) === m.groupId) }))
      // A retired group still owns the days of a closed period that covers today.
      .find((x) => x.g?.track === track && (x.past || x.g.active !== false))?.g;
  const quran = groupOf("quran");
  const arabic = groupOf("arabic");

  return {
    ...toRow(s, cls, section ?? undefined),
    gender: s.gender ?? null,
    classTeacherName: teacher?.name ?? null,
    quranGroupNameBn: quran?.nameBn ?? null,
    quranGroupLevel: quran?.level ?? null,
    quranGroupGender: quran?.gender ?? null,
    arabicGroupNameBn: arabic?.nameBn ?? null,
    arabicGroupLevel: arabic?.level ?? null,
    arabicGroupGender: arabic?.gender ?? null,
    canOpenProfile: false,
  };
}
