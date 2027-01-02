/** The 2027 fill and its undo. In-memory MongoDB; invented names and IDs only. */
import mongoose, { Types } from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";
import { fillDistribution2027, undoDistribution2027, FillStop } from "../modules/distribution/services/fillDistribution2027";
import { DistributionPlan } from "../modules/distribution/models/DistributionPlan";
import { DistributionSectionPlan } from "../modules/distribution/models/DistributionSectionPlan";
import { DistributionChildRecord } from "../modules/distribution/models/DistributionChildRecord";
import { DistributionHandover } from "../modules/distribution/models/DistributionHandover";
import { AcademicYear } from "../modules/foundation/models/AcademicYear";
import { Class } from "../modules/foundation/models/Class";
import { Section } from "../modules/foundation/models/Section";
import { Student } from "../modules/foundation/models/Student";

let mongo: MongoMemoryServer;
const actorId = String(new Types.ObjectId());
let yearId: Types.ObjectId;

/** KG: one old, one new. Class 2: one old, one new. Plus a child who left. */
const NEW_IDS = ["SYN-KG-NEW", "SYN-2-NEW"];
const fill = (apply: boolean, newSchoolIds = NEW_IDS) => fillDistribution2027({ newSchoolIds, apply, actorId });
const counts = async () => [
  await DistributionPlan.countDocuments(),
  await DistributionSectionPlan.countDocuments(),
  await DistributionChildRecord.countDocuments(),
];

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
});
afterAll(async () => {
  await mongoose.disconnect();
  await mongo.stop();
});
beforeEach(async () => {
  await Promise.all(Object.values(mongoose.connection.collections).map((c) => c.deleteMany({})));
  const year = await AcademicYear.create({ label: "2027", startDate: new Date("2027-01-01"), endDate: new Date("2027-12-31"), current: true });
  yearId = year._id;
  for (const [level, tag] of [[0, "KG"], [2, "2"]] as const) {
    const cls = await Class.create({ level, nameBn: tag, academicYearId: yearId });
    const section = await Section.create({ classId: cls._id, code: "A", nameBn: "ক" });
    for (const [suffix, active] of [["OLD", true], ["NEW", true], ["LEFT", false]] as const) {
      await Student.create({ schoolId: `SYN-${tag}-${suffix}`, name: "Syn Child", classId: cls._id, sectionId: section._id, active });
    }
  }
});

// Written out here on purpose: a slip in the rules file must not pass by agreeing with itself.
const SUBJECTS = ["ban", "eng", "mat", "bgs", "sci", "isl", "ban2", "eng2"];
const KEYS = [...SUBJECTS.map((s) => `b${s}`), ...SUBJECTS.map((s) => `s${s}`), "oban", "oeng", "omth", "omat", "islam", "cw", "hw", "bag", "pot", "arabic", "qaida"];
/** Every item, 0 unless given. */
const all = (given: Record<string, number>) => ({ ...Object.fromEntries(KEYS.map((k) => [k, 0])), ...given });
const books = (n: number, each = 1) =>
  Object.fromEntries(SUBJECTS.slice(0, n).flatMap((s) => [[`b${s}`, each], [`s${s}`, each]]));
const TOTALS = all({ ...books(3, 2), oban: 2, oeng: 2, omat: 2, islam: 2, cw: 18, hw: 18, bag: 2, pot: 2, arabic: 4, qaida: 2 });

describe("fill", () => {
  test("a dry run counts and writes nothing", async () => {
    const r = await fill(false);
    expect(r).toMatchObject({ status: "dry", runId: null, childCount: 4, newCount: 2, totals: TOTALS, sum: 66 });
    expect(r.sections).toEqual([
      { classLevel: 0, code: "A", children: 2, hasClassTeacher: false },
      { classLevel: 2, code: "A", children: 2, hasClassTeacher: false },
    ]);
    expect(JSON.stringify(r)).not.toMatch(/SYN-|Syn Child/);
    expect(await counts()).toEqual([0, 0, 0]);
  });

  test("apply writes the plan, reads back, and a second run writes nothing", async () => {
    const r = await fill(true);
    expect(r).toMatchObject({ status: "applied", totals: TOTALS, problems: [] });
    expect(await counts()).toEqual([1, 2, 2]);
    const plan = (await DistributionPlan.findOne().lean())!;
    expect(plan.items.map((i) => i.key)).toEqual(KEYS);
    expect(plan.fillRunId).toBe(r.runId);
    const records = await DistributionChildRecord.find().lean();
    expect(records.map((c) => c.overrides)).toEqual(
      expect.arrayContaining([{ bag: 1, pot: 1 }, { bag: 1, pot: 1, islam: 2 }]),
    );
    expect(records.every((c) => c.arabicBook === undefined && c.entries.length === 0)).toBe(true);

    // The office changes a number: the next run must not put it back, only report it.
    await DistributionSectionPlan.updateOne({}, { $set: { "numbers.cw": 9 } });
    const again = await fill(true);
    expect(again).toMatchObject({ status: "exists", runId: r.runId });
    expect(again.problems).toHaveLength(1);
    expect(await counts()).toEqual([1, 2, 2]);
    expect(await DistributionSectionPlan.countDocuments({ "numbers.cw": 9 })).toBe(1);
  });

  test("every class gets its own numbers", async () => {
    const EXPECTED: Record<string, Record<string, number>> = {
      "-1": all({ oban: 1, oeng: 1, omth: 1, omat: 1, cw: 4, hw: 4, arabic: 1 }),
      "0": all({ oban: 1, oeng: 1, omat: 1, cw: 4, hw: 4, arabic: 1, qaida: 1 }),
      "1": all({ ...books(3), islam: 2, cw: 5, hw: 5, arabic: 1 }),
      "2": all({ ...books(3), cw: 5, hw: 5, arabic: 1 }),
      "3": all({ ...books(6), cw: 7, hw: 7, arabic: 1 }),
      "4": all({ ...books(6), cw: 7, hw: 7, arabic: 1 }),
      "5": all({ ...books(6), cw: 7, hw: 7, arabic: 1 }),
      "6": all({ ...books(8), cw: 7, hw: 7, arabic: 1 }),
    };
    for (const level of [-1, 1, 3, 4, 5, 6]) {
      const cls = await Class.create({ level, nameBn: String(level), academicYearId: yearId });
      await Section.create({ classId: cls._id, code: "A", nameBn: "ক" });
    }
    await fill(true);
    const written: Record<string, Record<string, number>> = {};
    for (const row of await DistributionSectionPlan.find().lean()) {
      const section = (await Section.findById(row.sectionId).lean())!;
      written[String((await Class.findById(section.classId).lean())!.level)] = row.numbers as Record<string, number>;
    }
    expect(written).toEqual(EXPECTED);
  });

  test("two runs at once make one plan", async () => {
    await DistributionPlan.init();
    const both = await Promise.allSettled([fill(true), fill(true)]);
    expect(both.some((x) => x.status === "fulfilled")).toBe(true);
    expect(await counts()).toEqual([1, 2, 2]);
  });

  test.each([
    ["an unknown school ID", ["SYN-KG-NEW", "SYN-NOBODY"], /SYN-NOBODY/],
    ["a child who left", ["SYN-KG-LEFT"], /SYN-KG-LEFT/],
    ["an ID listed twice", ["SYN-KG-NEW", "SYN-KG-NEW"], /twice/],
  ])("stops on %s", async (_label, ids, message) => {
    await expect(fill(true, ids)).rejects.toThrow(message);
    expect(await counts()).toEqual([0, 0, 0]);
  });

  test("stops when the current year is not 2027", async () => {
    await AcademicYear.updateOne({ _id: yearId }, { endDate: new Date("2026-12-31") });
    await expect(fill(true)).rejects.toThrow(FillStop);
    expect(await counts()).toEqual([0, 0, 0]);
  });

  test("stops on a plan this script did not make", async () => {
    await DistributionPlan.create({ academicYearId: yearId, createdById: actorId });
    await expect(fill(true)).rejects.toThrow(/did not make/);
    expect(await counts()).toEqual([1, 0, 0]);
  });
});

describe("undo", () => {
  test("dry run deletes nothing; apply deletes the run's rows", async () => {
    const { runId } = await fill(true);
    expect(await undoDistribution2027({ runId: runId!, apply: false })).toEqual({ applied: false, plans: 1, sections: 2, children: 2 });
    expect(await counts()).toEqual([1, 2, 2]);
    expect(await undoDistribution2027({ runId: runId!, apply: true })).toEqual({ applied: true, plans: 1, sections: 2, children: 2 });
    expect(await counts()).toEqual([0, 0, 0]);
    await expect(undoDistribution2027({ runId: runId!, apply: true })).rejects.toThrow(FillStop);
  });

  test("refused after the first entry", async () => {
    const { runId } = await fill(true);
    const record = (await DistributionChildRecord.findOne())!;
    record.entries.push({
      _id: new Types.ObjectId(), itemKey: "bban", kind: "GIVE", qty: 1, totalAfter: 1,
      sectionId: new Types.ObjectId(), byUserId: new Types.ObjectId(), at: new Date(), clientKey: "syn-key-1",
    });
    await record.save();
    await expect(undoDistribution2027({ runId: runId!, apply: true })).rejects.toThrow(/refused/);
    expect(await counts()).toEqual([1, 2, 2]);
  });

  test("refused after the first hand-over", async () => {
    const { runId } = await fill(true);
    const plan = (await DistributionPlan.findOne().lean())!;
    await DistributionHandover.create({
      planId: plan._id, sectionId: new Types.ObjectId(), kind: "OUT", lines: [{ itemKey: "bban", qty: 1 }],
      sentById: new Types.ObjectId(), sentAt: new Date(), clientKey: "syn-key-2",
    });
    await expect(undoDistribution2027({ runId: runId!, apply: true })).rejects.toThrow(/refused/);
    expect(await counts()).toEqual([1, 2, 2]);
  });
});
