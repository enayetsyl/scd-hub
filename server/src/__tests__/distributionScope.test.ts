/** Giving out books and supplies: who reaches which section, and the arithmetic. In-memory MongoDB; invented names. */
import mongoose, { Types } from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";
import type { AppContext } from "../context";
import { ForbiddenError } from "../middleware/authz";
import { AcademicYear } from "../modules/foundation/models/AcademicYear";
import { Class } from "../modules/foundation/models/Class";
import { Section } from "../modules/foundation/models/Section";
import { DistributionPlan } from "../modules/distribution/models/DistributionPlan";
import { DistributionSectionPlan } from "../modules/distribution/models/DistributionSectionPlan";
import {
  assertDistributionRead, assertDistributionWrite, currentDistributionPlan, distributionSectionIds, distributionWriter,
  loadDistributionSection, ownDistributionSectionIds, requireDistributionPlan,
} from "../modules/distribution/services/distributionScope";
import { cellOf, compareSchoolId, plannedOf } from "../modules/distribution/distributionMath";
import { DistributionError } from "../modules/distribution/distributionText";
import type { IDistributionPlan } from "../modules/distribution/models/DistributionPlan";

let mongo: MongoMemoryServer;
const id = () => new Types.ObjectId();
const teacherId = id();
const otherTeacherId = id();

const ctxOf = (role: string, userId = String(id()), extra: Record<string, unknown> = {}) =>
  ({ auth: { userId, role, ...extra } }) as unknown as AppContext;
const teacher = ctxOf("TEACHER", String(teacherId));
const office = ctxOf("OFFICE");
const guardian = ctxOf("GUARDIAN", String(teacherId));

let plan: IDistributionPlan;
let mine: string; // class teacher
let chosen: string; // responsible teacher
let other: string;
let replaced: string; // class teacher, but another teacher is responsible
let lastYear: string;

const code = async (p: Promise<unknown>): Promise<string> =>
  p.then(
    () => "ok",
    (e) => (e instanceof DistributionError ? e.code : e instanceof ForbiddenError ? "FORBIDDEN" : String(e)),
  );

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
  const dates = { startDate: new Date("2027-01-01"), endDate: new Date("2027-12-31") };
  const year = await AcademicYear.create({ label: "2027", ...dates, current: true });
  const old = await AcademicYear.create({ label: "2026", ...dates, current: false });
  const cls = await Class.create({ level: 1, nameBn: "ক", academicYearId: year._id });
  const oldCls = await Class.create({ level: 1, nameBn: "ক", academicYearId: old._id });
  const section = async (classId: Types.ObjectId, c: string, classTeacherId?: Types.ObjectId) =>
    String((await Section.create({ classId, code: c, nameBn: c, classTeacherId }))._id);
  mine = await section(cls._id, "A", teacherId);
  chosen = await section(cls._id, "B", otherTeacherId);
  other = await section(cls._id, "C", otherTeacherId);
  replaced = await section(cls._id, "D", teacherId);
  lastYear = await section(oldCls._id, "A", teacherId);
  const created = await DistributionPlan.create({ academicYearId: year._id, createdById: id() });
  await DistributionSectionPlan.create({ planId: created._id, sectionId: chosen, responsibleTeacherId: teacherId });
  await DistributionSectionPlan.create({ planId: created._id, sectionId: replaced, responsibleTeacherId: otherTeacherId });
  plan = await requireDistributionPlan();
});

afterAll(async () => {
  await mongoose.disconnect();
  await mongo.stop();
});

describe("scope", () => {
  test("the current year's plan", async () => {
    expect(String((await currentDistributionPlan())?._id)).toBe(String(plan._id));
  });

  test("own sections: class teacher and responsible teacher, not last year's", async () => {
    // The class teacher keeps the section even when another teacher is responsible.
    expect((await ownDistributionSectionIds(teacher, plan)).sort()).toEqual([mine, chosen, replaced].sort());
    expect((await distributionSectionIds(teacher, plan)).sort()).toEqual([mine, chosen, replaced].sort());
    for (const s of [mine, chosen]) {
      expect(await code(assertDistributionRead(teacher, plan, s))).toBe("ok");
      expect(await code(assertDistributionWrite(teacher, plan, s))).toBe("ok");
    }
  });

  test("another section and a guardian are refused", async () => {
    expect(await code(assertDistributionRead(teacher, plan, other))).toBe("FORBIDDEN");
    expect(await code(assertDistributionWrite(teacher, plan, other))).toBe("FORBIDDEN");
    expect(await ownDistributionSectionIds(guardian, plan)).toEqual([]);
    expect(await code(assertDistributionRead(guardian, plan, mine))).toBe("FORBIDDEN");
    expect(await code(assertDistributionWrite(guardian, plan, mine))).toBe("FORBIDDEN");
  });

  test("the office reaches every section of the year", async () => {
    expect((await distributionSectionIds(office, plan)).sort()).toEqual([mine, chosen, other, replaced].sort());
    expect(await code(assertDistributionRead(office, plan, other))).toBe("ok");
    expect(await code(assertDistributionWrite(office, plan, other))).toBe("ok");
  });

  test("View as cannot write; a real login can", () => {
    expect(() => distributionWriter(ctxOf("TEACHER", String(teacherId), { impersonatorId: String(id()) }))).toThrow(
      expect.objectContaining({ code: "VIEW_AS" }),
    );
    expect(() => distributionWriter({ auth: null } as unknown as AppContext)).toThrow(ForbiddenError);
    expect(distributionWriter(teacher)).toEqual({ userId: String(teacherId), role: "TEACHER" });
  });

  test("loading a section: level, bad id, last year", async () => {
    expect((await loadDistributionSection(plan, mine)).classLevel).toBe(1);
    expect(await code(loadDistributionSection(plan, "nope"))).toBe("BAD_ID");
    expect(await code(loadDistributionSection(plan, String(id())))).toBe("NO_SECTION");
    expect(await code(loadDistributionSection(plan, lastYear))).toBe("NO_SECTION");
  });
});

describe("maths", () => {
  test("planned: exception, else section number, else 0", () => {
    expect(plannedOf("book", { book: 3 }, {})).toBe(3);
    expect(plannedOf("book", { book: 3 }, { book: 0 })).toBe(0);
    expect(plannedOf("bag", { book: 3 }, { bag: 1 })).toBe(1);
    expect(plannedOf("pot", {}, null)).toBe(0);
  });

  test("cell: missing never negative, no record", () => {
    expect(cellOf("cw", { cw: 5 }, null)).toEqual({ itemKey: "cw", planned: 5, given: 0, missing: 5, exception: false });
    expect(cellOf("cw", { cw: 5 }, { overrides: { cw: 2 }, given: { cw: 4 } })).toEqual({
      itemKey: "cw", planned: 2, given: 4, missing: 0, exception: true,
    });
  });

  test("school ids sort as numbers", () => {
    expect(["10", "9", "100"].sort(compareSchoolId)).toEqual(["9", "10", "100"]);
  });
});
