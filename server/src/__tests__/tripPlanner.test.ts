/**
 * Trip planner (picnic planner phase P2) — Office/Principal set up the next picnic in the app.
 *
 *   permissions   a Teacher is refused; Office (trip:manage) can do everything
 *   create        new trip with default checkpoints; copyFrom copies checkpoints/groups/people (no head counts)
 *   checkpoints   keeps keys so counts stay; refuses removing a checkpoint with head counts
 *   groups        upsert (create/update with code generation), delete (refuses CARE with counts)
 *   people        add students/staff/guest; update (kind checks, withPersonId validation); assign bulk; remove (refuses if in head count)
 *   plan checks   every warning kind fires correctly
 *   deleteTrip    refused when head counts exist
 *   audit         every write leaves a TRIP_PLAN_CHANGED audit row
 *
 * In-memory MongoDB, real services. All names are made up.
 */
import mongoose, { Types } from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";
import type { AppContext } from "../context";
import { Audit } from "../modules/platform/models/Audit";
import { User } from "../modules/foundation/models/User";
import { Student } from "../modules/foundation/models/Student";
import { Class } from "../modules/foundation/models/Class";
import { Section } from "../modules/foundation/models/Section";
import { AcademicYear } from "../modules/foundation/models/AcademicYear";
import { Trip } from "../modules/trips/models/Trip";
import { TripGroup } from "../modules/trips/models/TripGroup";
import { TripPerson } from "../modules/trips/models/TripPerson";
import { TripHeadCount } from "../modules/trips/models/TripHeadCount";
import { TripGame, TripScheduleItem, TripRound, TripEquipmentItem } from "../modules/trips/models";
import {
  TRIP_PLANNER_ERRORS_BN,
  addTripGuest,
  addTripStaff,
  addTripStudents,
  assignTripPeople,
  createTrip,
  deleteTrip,
  deleteTripGroup,
  tripCandidateStaff,
  tripCandidateStudents,
  tripPlanCheck,
  updateTrip,
  updateTripPerson,
  upsertTripGroup,
  removeTripPerson,
  setTripCheckpoints,
} from "../modules/trips/services/TripPlannerService";

jest.setTimeout(120_000);

let mongo: MongoMemoryServer;
beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
  await Promise.all(Object.values(mongoose.models).map((m) => m.init()));
});
afterAll(async () => {
  await mongoose.disconnect();
  await mongo.stop();
});

const ctxOf = (userId: string, role: string, granted: string[] = []): AppContext =>
  ({ auth: { userId, role, grantedPermissions: granted } } as unknown as AppContext);

let seq = 0;
async function staff(name: string, role = "TEACHER"): Promise<AppContext> {
  seq += 1;
  const u = await User.create({ name, role, passwordHash: "x", phone: `0170000${String(seq).padStart(4, "0")}` });
  return ctxOf(u._id.toString(), role);
}

let teacher: AppContext;  // trip:view, trip:count but NOT trip:manage
let office: AppContext;  // trip:manage
let principal: AppContext; // trip:manage (Principal has all)

beforeEach(async () => {
  await Promise.all([
    Trip,
    TripGroup,
    TripPerson,
    TripHeadCount,
    TripGame,
    TripScheduleItem,
    TripRound,
    TripEquipmentItem,
    Audit,
    User,
    Student,
    Class,
    Section,
    AcademicYear,
  ].map((m) => (m as unknown as mongoose.Model<unknown>).deleteMany({})));

  teacher = await staff("শিক্ষক ক", "TEACHER");
  office = await staff("অফিস ঘ", "OFFICE");
  principal = await staff("প্রধান শিক্ষক", "PRINCIPAL");

  // Set up academic year and classes for candidate queries
  const year = await AcademicYear.create({ label: "২০২৬-২৭", startDate: new Date("2026-01-01"), endDate: new Date("2026-12-31"), current: true });
  const cls3 = await Class.create({ level: 3, nameBn: "তৃতীয় শ্রেণি", academicYearId: year._id, active: true });
  const cls4 = await Class.create({ level: 4, nameBn: "চতুর্থ শ্রেণি", academicYearId: year._id, active: true });
  const sec3 = await Section.create({ classId: cls3._id, code: "Main", nameBn: "ক", active: true });
  const sec4 = await Section.create({ classId: cls4._id, code: "Main", nameBn: "খ", active: true });

  await Student.create([
    { schoolId: "S1", name: "ছাত্র ১", nameBn: "ছাত্র ১", classId: cls3._id, sectionId: sec3._id, gender: "male", active: true },
    { schoolId: "S2", name: "ছাত্র ২", nameBn: "ছাত্র ২", classId: cls3._id, sectionId: sec3._id, gender: "male", active: true },
    { schoolId: "S3", name: "ছাত্রী ৩", nameBn: "ছাত্রী ৩", classId: cls4._id, sectionId: sec4._id, gender: "female", active: true },
    { schoolId: "S4", name: "ছাত্র ৪", nameBn: "ছাত্র ৪", classId: cls3._id, sectionId: sec3._id, gender: "other", active: true },
  ]);
});

async function createBasicTrip(ctx: AppContext): Promise<string> {
  const trip = await createTrip(ctx, {
    nameBn: "টেস্ট পিকনিক",
    dateKey: "2026-12-13",
    placeBn: "টেস্ট মাঠ",
    departAt: "07:30",
    returnAt: "14:00",
  });
  return trip.id;
}

describe("permissions", () => {
  test("a Teacher (no trip:manage) is refused on all planner queries and mutations", async () => {
    const tripId = await createBasicTrip(office);

    await expect(tripCandidateStudents(teacher, tripId)).rejects.toThrow(TRIP_PLANNER_ERRORS_BN.forbidden);
    await expect(tripCandidateStaff(teacher, tripId)).rejects.toThrow(TRIP_PLANNER_ERRORS_BN.forbidden);
    await expect(tripPlanCheck(teacher, tripId)).rejects.toThrow(TRIP_PLANNER_ERRORS_BN.forbidden);
    await expect(createTrip(teacher, { nameBn: "নতুন", dateKey: "2026-12-14", placeBn: "নতুন মাঠ" })).rejects.toThrow(TRIP_PLANNER_ERRORS_BN.forbidden);
    await expect(updateTrip(teacher, tripId, { nameBn: "নতুন", dateKey: "2026-12-13", placeBn: "নতুন মাঠ", status: "ACTIVE" })).rejects.toThrow(TRIP_PLANNER_ERRORS_BN.forbidden);
    await expect(setTripCheckpoints(teacher, tripId, ["রওনা"], ["depart"])).rejects.toThrow(TRIP_PLANNER_ERRORS_BN.forbidden);
    await expect(deleteTrip(teacher, tripId)).rejects.toThrow(TRIP_PLANNER_ERRORS_BN.forbidden);
    await expect(upsertTripGroup(teacher, { tripId, kind: "CARE", nameBn: "দল", helperStaffIds: [] })).rejects.toThrow(TRIP_PLANNER_ERRORS_BN.forbidden);
    await expect(deleteTripGroup(teacher, tripId, "invalid")).rejects.toThrow(TRIP_PLANNER_ERRORS_BN.forbidden);
    await expect(addTripStudents(teacher, tripId, [])).rejects.toThrow(TRIP_PLANNER_ERRORS_BN.forbidden);
    await expect(addTripStaff(teacher, tripId, [])).rejects.toThrow(TRIP_PLANNER_ERRORS_BN.forbidden);
    await expect(addTripGuest(teacher, { tripId, kind: "GUEST", nameBn: "অতিথি", gender: "M" })).rejects.toThrow(TRIP_PLANNER_ERRORS_BN.forbidden);
  });

  test("Office and Principal can access all planner operations", async () => {
    const tripId = await createBasicTrip(office);

    const students = await tripCandidateStudents(office, tripId);
    expect(Array.isArray(students)).toBe(true);

    const staffList = await tripCandidateStaff(office, tripId);
    expect(Array.isArray(staffList)).toBe(true);

    const warnings = await tripPlanCheck(office, tripId);
    expect(Array.isArray(warnings)).toBe(true);

    // Principal should also work
    const tripId2 = await createTrip(principal, { nameBn: "প্রধান পিকনিক", dateKey: "2026-12-15", placeBn: "প্রধান মাঠ" });
    expect(tripId2).toBeDefined();
  });
});

describe("createTrip", () => {
  test("creates a new trip with default checkpoints", async () => {
    const trip = await createTrip(office, {
      nameBn: "নতুন পিকনিক",
      dateKey: "2026-12-14",
      placeBn: "নতুন মাঠ",
      departAt: "08:00",
      returnAt: "15:00",
    });
    expect(trip.nameBn).toBe("নতুন পিকনিক");
    expect(trip.dateKey).toBe("2026-12-14");
    expect(trip.placeBn).toBe("নতুন মাঠ");
    expect(trip.status).toBe("ACTIVE");
    const tripDoc = (await Trip.findById(trip.id).lean())!;
    expect(tripDoc.checkpoints).toHaveLength(5);
    expect(tripDoc.checkpoints.map((c) => c.key)).toEqual(["depart", "arrive", "lunch", "board_return", "back_school"]);

    const audit = await Audit.findOne({ eventKind: "TRIP_PLAN_CHANGED", "meta.action": "createTrip" }).lean();
    expect(audit).toBeDefined();
    expect(audit?.meta?.tripId).toBe(trip.id);
  });

  test("copyFromTripId copies checkpoints, groups, people (no head counts)", async () => {
    // Create source trip with groups and people
    const srcId = await createBasicTrip(office);
    const srcTrip = await Trip.findById(srcId).lean();

    // Add groups
    const c1 = await TripGroup.create({ tripId: srcId, kind: "CARE", code: "C1", nameBn: "দল ১", leaderStaffId: new Types.ObjectId(office.auth!.userId), leaderName: "অফিস ঘ", helperStaffIds: [], helperNames: [], order: 1 });
    const g1 = await TripGroup.create({ tripId: srcId, kind: "GAME", code: "G1", nameBn: "খেলা", order: 2 });
    const v1 = await TripGroup.create({ tripId: srcId, kind: "VEHICLE", code: "L1", nameBn: "গাড়ি ১", capacity: 10, order: 3 });

    // Add people
    const p1 = await TripPerson.create({ tripId: srcId, kind: "STUDENT", nameBn: "ছাত্র ১", gender: "M", careGroupId: c1._id, gameGroupId: g1._id, vehicleGroupId: v1._id, order: 1, absent: false });
    const p2 = await TripPerson.create({ tripId: srcId, kind: "STAFF", nameBn: "শিক্ষক ক", gender: "M", staffId: new Types.ObjectId(office.auth!.userId), careGroupId: c1._id, vehicleGroupId: v1._id, order: 2, absent: false });
    const p3 = await TripPerson.create({ tripId: srcId, kind: "CHILD", nameBn: "শিশু", gender: "M", careGroupId: c1._id, vehicleGroupId: v1._id, withPersonId: p2._id, order: 3, absent: false });

    // Add a head count to source
    await TripHeadCount.create({ tripId: srcId, groupId: c1._id, checkpointKey: "depart", countedByStaffId: new Types.ObjectId(office.auth!.userId), countedByName: "অফিস ঘ", expected: 2, present: 2, missingPersonIds: [], history: [], at: new Date() });

    // Copy
    const copied = await createTrip(office, {
      nameBn: "কপি পিকনিক",
      dateKey: "2026-12-15",
      placeBn: "কপি মাঠ",
      copyFromTripId: srcId,
    });

    // Check checkpoints copied
    const copiedDoc = (await Trip.findById(copied.id).lean())!;
    expect(copiedDoc.checkpoints).toHaveLength(5);
    expect(copiedDoc.checkpoints.map((c) => c.key)).toEqual(["depart", "arrive", "lunch", "board_return", "back_school"]);

    // Check groups copied with all fields
    const copiedGroups = await TripGroup.find({ tripId: copied.id }).lean();
    expect(copiedGroups).toHaveLength(3);
    const copiedCare = copiedGroups.find((g) => g.kind === "CARE");
    expect(copiedCare?.nameBn).toBe("দল ১");
    expect(copiedCare?.leaderStaffId?.toString()).toBe(office.auth!.userId);
    const copiedVehicle = copiedGroups.find((g) => g.kind === "VEHICLE");
    expect(copiedVehicle?.capacity).toBe(10);

    // Check people copied with remapped refs
    const copiedPeople = await TripPerson.find({ tripId: copied.id }).lean();
    expect(copiedPeople).toHaveLength(3);
    const copiedStudent = copiedPeople.find((p) => p.kind === "STUDENT");
    const copiedStaff = copiedPeople.find((p) => p.kind === "STAFF");
    const copiedChild = copiedPeople.find((p) => p.kind === "CHILD");
    expect(copiedStudent?.careGroupId?.toString()).toBe(copiedCare!._id.toString());
    expect(copiedStaff?.careGroupId?.toString()).toBe(copiedCare!._id.toString());
    expect(copiedChild?.careGroupId?.toString()).toBe(copiedCare!._id.toString());
    expect(copiedChild?.withPersonId?.toString()).toBe(copiedStaff!._id.toString());

    // Head counts NOT copied
    const copiedCounts = await TripHeadCount.find({ tripId: copied.id }).lean();
    expect(copiedCounts).toHaveLength(0);
  });

  test("copy carries the program (schedule, rounds with remapped teams, equipment unpacked); delete removes it", async () => {
    const srcId = await createBasicTrip(office);
    const team = await upsertTripGroup(office, { tripId: srcId, kind: "GAME", nameBn: "শাপলা", helperStaffIds: [] });
    const game = await TripGame.create({ nameBn: "দৌড়", rulesBn: "", equipment: [], active: true });
    await TripScheduleItem.create({ tripId: srcId, startAt: "09:00", titleBn: "খেলা শুরু", order: 0 });
    await TripRound.create({ tripId: srcId, order: 1, startAt: "09:00", cells: [{ gameGroupId: team.id, gameId: game._id }] });
    await TripEquipmentItem.create({ tripId: srcId, itemBn: "বল", qty: 2, kind: "REUSABLE", packed: true, order: 0 });

    const copied = await createTrip(office, { nameBn: "কপি", dateKey: "2027-01-10", placeBn: "মাঠ", copyFromTripId: srcId });
    const newTeam = (await TripGroup.findOne({ tripId: copied.id, kind: "GAME" }).lean())!;
    expect(await TripScheduleItem.countDocuments({ tripId: copied.id })).toBe(1);
    const round = (await TripRound.findOne({ tripId: copied.id }).lean())!;
    expect(round.cells[0].gameGroupId.toString()).toBe(newTeam._id.toString());
    expect((await TripEquipmentItem.findOne({ tripId: copied.id }).lean())!.packed).toBe(false);

    await deleteTrip(office, copied.id);
    expect(await TripScheduleItem.countDocuments({ tripId: copied.id })).toBe(0);
    expect(await TripRound.countDocuments({ tripId: copied.id })).toBe(0);
    expect(await TripScheduleItem.countDocuments({ tripId: srcId })).toBe(1);
  });

  test("refuses duplicate nameBn + dateKey", async () => {
    await createBasicTrip(office);
    await expect(createTrip(office, { nameBn: "টেস্ট পিকনিক", dateKey: "2026-12-13", placeBn: "আন্য মাঠ" })).rejects.toThrow(TRIP_PLANNER_ERRORS_BN.duplicateNameDate);
  });
});

describe("updateTrip", () => {
  test("updates trip fields", async () => {
    const tripId = await createBasicTrip(office);
    const updated = await updateTrip(office, tripId, {
      nameBn: "আপডেটেড পিকনিক",
      dateKey: "2026-12-13",
      placeBn: "আপডেটেড মাঠ",
      departAt: "09:00",
      returnAt: "16:00",
      status: "DONE",
    });
    expect(updated.nameBn).toBe("আপডেটেড পিকনিক");
    expect(updated.placeBn).toBe("আপডেটেড মাঠ");
    expect(updated.departAt).toBe("09:00");
    expect(updated.returnAt).toBe("16:00");
    expect(updated.status).toBe("DONE");
  });

  test("refuses duplicate nameBn + dateKey", async () => {
    const tripId1 = await createBasicTrip(office);
    await createTrip(office, { nameBn: "দ্বিতীয় পিকনিক", dateKey: "2026-12-14", placeBn: "দ্বিতীয় মাঠ" });
    await expect(updateTrip(office, tripId1, { nameBn: "দ্বিতীয় পিকনিক", dateKey: "2026-12-14", placeBn: "আপডেটেড মাঠ", status: "ACTIVE" })).rejects.toThrow(TRIP_PLANNER_ERRORS_BN.duplicateNameDate);
  });
});

describe("setTripCheckpoints", () => {
  test("replaces checkpoints, keeps existing keys (so counts stay)", async () => {
    const tripId = await createBasicTrip(office);

    // Add a head count on "depart"
    const c1 = await TripGroup.create({ tripId, kind: "CARE", code: "C1", nameBn: "দল", order: 1 });
    await TripHeadCount.create({ tripId, groupId: c1._id, checkpointKey: "depart", countedByStaffId: new Types.ObjectId(office.auth!.userId), countedByName: "অফিস ঘ", expected: 1, present: 1, missingPersonIds: [], history: [], at: new Date() });

    // Update checkpoints: keep "depart" key, rename "arrive" to "পৌঁছালাম", add new "snack"
    const checkpoints = await setTripCheckpoints(office, tripId, ["রওনা", "পৌঁছালাম", "স্ন্যাক"], ["depart", "arrive", ""]);
    expect(checkpoints.map((c) => c.key)).toEqual(["depart", "arrive", "cp1"]);
    expect(checkpoints.map((c) => c.labelBn)).toEqual(["রওনা", "পৌঁছালাম", "স্ন্যাক"]);

    // The head count on "depart" should still exist
    const counts = await TripHeadCount.find({ tripId, checkpointKey: "depart" }).lean();
    expect(counts).toHaveLength(1);
  });

  test("refuses removing a checkpoint that has head counts", async () => {
    const tripId = await createBasicTrip(office);

    // Add a head count on "arrive"
    const c1 = await TripGroup.create({ tripId, kind: "CARE", code: "C1", nameBn: "দল", order: 1 });
    await TripHeadCount.create({ tripId, groupId: c1._id, checkpointKey: "arrive", countedByStaffId: new Types.ObjectId(office.auth!.userId), countedByName: "অফিস ঘ", expected: 1, present: 1, missingPersonIds: [], history: [], at: new Date() });

    // Try to remove "arrive" checkpoint
    await expect(setTripCheckpoints(office, tripId, ["রওনা", "ফেরার আগে"], ["depart", "back_school"])).rejects.toThrow(TRIP_PLANNER_ERRORS_BN.checkpointHasCounts);
  });

  test("allows removing a checkpoint with no head counts", async () => {
    const tripId = await createBasicTrip(office);
    const checkpoints = await setTripCheckpoints(office, tripId, ["রওনা"], ["depart"]);
    expect(checkpoints).toHaveLength(1);
    expect(checkpoints[0].key).toBe("depart");
  });
});

describe("deleteTrip", () => {
  test("deletes trip, groups, people when no head counts", async () => {
    const tripId = await createBasicTrip(office);
    await TripGroup.create({ tripId, kind: "CARE", code: "C1", nameBn: "দল", order: 1 });
    await TripPerson.create({ tripId, kind: "STUDENT", nameBn: "ছাত্র", gender: "M", order: 1, absent: false });

    await deleteTrip(office, tripId);

    expect(await Trip.findById(tripId)).toBeNull();
    expect(await TripGroup.countDocuments({ tripId })).toBe(0);
    expect(await TripPerson.countDocuments({ tripId })).toBe(0);
  });

  test("refuses when head counts exist", async () => {
    const tripId = await createBasicTrip(office);
    const c1 = await TripGroup.create({ tripId, kind: "CARE", code: "C1", nameBn: "দল", order: 1 });
    await TripHeadCount.create({ tripId, groupId: c1._id, checkpointKey: "depart", countedByStaffId: new Types.ObjectId(office.auth!.userId), countedByName: "অফিস ঘ", expected: 1, present: 1, missingPersonIds: [], history: [], at: new Date() });

    await expect(deleteTrip(office, tripId)).rejects.toThrow(TRIP_PLANNER_ERRORS_BN.headCountExists);
  });
});

describe("upsertTripGroup / deleteTripGroup", () => {
  test("creates a group with auto-generated code", async () => {
    const tripId = await createBasicTrip(office);
    const group = await upsertTripGroup(office, { tripId, kind: "CARE", nameBn: "দেখভাল দল", helperStaffIds: [] });
    expect(group.code).toBe("C1");
    expect(group.kind).toBe("CARE");
    expect(group.nameBn).toBe("দেখভাল দল");
    expect(group.order).toBe(1);

    const group2 = await upsertTripGroup(office, { tripId, kind: "CARE", nameBn: "দেখভাল দল ২", helperStaffIds: [] });
    expect(group2.code).toBe("C2");

    const gameGroup = await upsertTripGroup(office, { tripId, kind: "GAME", nameBn: "খেলার দল", helperStaffIds: [] });
    expect(gameGroup.code).toBe("G1");

    const vehicleGroup = await upsertTripGroup(office, { tripId, kind: "VEHICLE", nameBn: "গাড়ি", helperStaffIds: [], capacity: 12 });
    expect(vehicleGroup.code).toBe("L1");
    expect(vehicleGroup.capacity).toBe(12);
  });

  test("updates a group (cannot change kind)", async () => {
    const tripId = await createBasicTrip(office);
    const group = await upsertTripGroup(office, { tripId, kind: "CARE", nameBn: "দল", helperStaffIds: [] });
    const updated = await upsertTripGroup(office, { tripId, groupId: group.id, kind: "CARE", nameBn: "নতুন নাম", helperStaffIds: [], capacity: 5 });
    expect(updated.nameBn).toBe("নতুন নাম");
    expect(updated.kind).toBe("CARE");
    expect(updated.capacity).toBeNull(); // seats only for a vehicle

    // Try to change kind - should fail
    await expect(upsertTripGroup(office, { tripId, groupId: group.id, kind: "GAME", nameBn: "নতুন নাম", helperStaffIds: [] })).rejects.toThrow(TRIP_PLANNER_ERRORS_BN.cannotChangeKind);
  });

  test("fills leaderName/helperNames from User.name", async () => {
    const tripId = await createBasicTrip(office);
    const group = await upsertTripGroup(office, {
      tripId,
      kind: "CARE",
      nameBn: "দল",
      leaderStaffId: office.auth!.userId,
      helperStaffIds: [teacher.auth!.userId],
    });
    expect(group.leaderName).toBe("অফিস ঘ");
    expect(group.helperNames).toContain("শিক্ষক ক");
  });

  test("deleteTripGroup refuses CARE group with head counts", async () => {
    const tripId = await createBasicTrip(office);
    const careGroup = await upsertTripGroup(office, { tripId, kind: "CARE", nameBn: "দল", helperStaffIds: [] });
    await TripHeadCount.create({ tripId, groupId: careGroup.id, checkpointKey: "depart", countedByStaffId: new Types.ObjectId(office.auth!.userId), countedByName: "অফিস ঘ", expected: 1, present: 1, missingPersonIds: [], history: [], at: new Date() });

    await expect(deleteTripGroup(office, tripId, careGroup.id)).rejects.toThrow(TRIP_PLANNER_ERRORS_BN.careGroupHasCounts);
  });

  test("deleteTripGroup clears group from people and deletes", async () => {
    const tripId = await createBasicTrip(office);
    const gameGroup = await upsertTripGroup(office, { tripId, kind: "GAME", nameBn: "খেলা", helperStaffIds: [] });
    await TripPerson.create({ tripId, kind: "STUDENT", nameBn: "ছাত্র", gender: "M", gameGroupId: gameGroup.id, order: 1, absent: false });

    await deleteTripGroup(office, tripId, gameGroup.id);

    expect(await TripGroup.findById(gameGroup.id)).toBeNull();
    const person = await TripPerson.findOne({ tripId, gameGroupId: gameGroup.id }).lean();
    expect(person).toBeNull(); // cleared
  });
});

describe("addTripStudents / addTripStaff / addTripGuest", () => {
  test("addTripStudents skips students already on trip", async () => {
    const tripId = await createBasicTrip(office);
    const students = await Student.find({}).lean();
    const studentIds = students.map((s) => s._id.toString());

    const added1 = await addTripStudents(office, tripId, studentIds);
    expect(added1).toHaveLength(4);

    const added2 = await addTripStudents(office, tripId, studentIds);
    expect(added2).toHaveLength(0); // all skipped

    const allPeople = await TripPerson.find({ tripId, kind: "STUDENT" }).lean();
    expect(allPeople).toHaveLength(4);
  });

  test("addTripStudents sets gender correctly (male->M, female->F, other->M)", async () => {
    const tripId = await createBasicTrip(office);
    const students = await Student.find({}).lean();
    const added = await addTripStudents(office, tripId, students.map((s) => s._id.toString()));

    const male = added.find((p) => p.nameBn === "ছাত্র ১");
    const female = added.find((p) => p.nameBn === "ছাত্রী ৩");
    const other = added.find((p) => p.nameBn === "ছাত্র ৪");

    expect(male?.gender).toBe("M");
    expect(female?.gender).toBe("F");
    expect(other?.gender).toBe("M"); // other -> M
  });

  test("addTripStaff skips staff already on trip", async () => {
    const tripId = await createBasicTrip(office);
    const userIds = [office.auth!.userId, teacher.auth!.userId];

    const added1 = await addTripStaff(office, tripId, userIds);
    expect(added1).toHaveLength(2);

    const added2 = await addTripStaff(office, tripId, userIds);
    expect(added2).toHaveLength(0);

    const allPeople = await TripPerson.find({ tripId, kind: "STAFF" }).lean();
    expect(allPeople).toHaveLength(2);
  });

  test("addTripGuest creates GUEST or CHILD with withPersonId", async () => {
    const tripId = await createBasicTrip(office);
    const staffPerson = await TripPerson.create({ tripId, kind: "STAFF", nameBn: "শিক্ষক", gender: "M", staffId: new Types.ObjectId(office.auth!.userId), order: 1, absent: false });

    const guest = await addTripGuest(office, { tripId, kind: "GUEST", nameBn: "অতিথি", gender: "F" });
    expect(guest.kind).toBe("GUEST");
    expect(guest.gender).toBe("F");

    const child = await addTripGuest(office, { tripId, kind: "CHILD", nameBn: "শিশু", gender: "M", withPersonId: staffPerson._id.toString() });
    expect(child.kind).toBe("CHILD");
    expect(child.withPersonId?.toString()).toBe(staffPerson._id.toString());
  });

  test("addTripGuest validates withPersonId is on the same trip", async () => {
    const tripId = await createBasicTrip(office);
    const otherTripId = (await createTrip(office, { nameBn: "অন্য", dateKey: "2026-12-14", placeBn: "অন্য মাঠ" })).id;
    const otherStaff = await TripPerson.create({ tripId: otherTripId, kind: "STAFF", nameBn: "অন্য শিক্ষক", gender: "M", staffId: new Types.ObjectId(teacher.auth!.userId), order: 1, absent: false });

    await expect(addTripGuest(office, { tripId, kind: "CHILD", nameBn: "শিশু", gender: "M", withPersonId: otherStaff._id.toString() })).rejects.toThrow(TRIP_PLANNER_ERRORS_BN.withPersonNotOnTrip);
  });
});

describe("updateTripPerson", () => {
  test("updates person fields with kind checks", async () => {
    const tripId = await createBasicTrip(office);
    const careGroup = await upsertTripGroup(office, { tripId, kind: "CARE", nameBn: "দेखভাল", helperStaffIds: [] });
    const gameGroup = await upsertTripGroup(office, { tripId, kind: "GAME", nameBn: "খেলা", helperStaffIds: [] });
    const vehicleGroup = await upsertTripGroup(office, { tripId, kind: "VEHICLE", nameBn: "গাড়ি", helperStaffIds: [] });

    const person = await TripPerson.create({ tripId, kind: "STUDENT", nameBn: "ছাত্র", gender: "M", order: 1, absent: false });

    const updated = await updateTripPerson(office, {
      tripId,
      personId: person._id.toString(),
      gender: "F",
      careGroupId: careGroup.id,
      gameGroupId: gameGroup.id,
      vehicleGroupId: vehicleGroup.id,
      seatLabelBn: "সামনে",
      noteBn: "নোট",
    });

    expect(updated.gender).toBe("F");
    expect(updated.careGroupId).toBe(careGroup.id);
    expect(updated.gameGroupId).toBe(gameGroup.id);
    expect(updated.vehicleGroupId).toBe(vehicleGroup.id);
    expect(updated.seatLabelBn).toBe("সামনে");
    expect(updated.noteBn).toBe("নোট");
  });

  test("refuses wrong kind for careGroupId", async () => {
    const tripId = await createBasicTrip(office);
    const gameGroup = await upsertTripGroup(office, { tripId, kind: "GAME", nameBn: "খেলা", helperStaffIds: [] });
    const person = await TripPerson.create({ tripId, kind: "STUDENT", nameBn: "ছাত্র", gender: "M", order: 1, absent: false });

    await expect(updateTripPerson(office, { tripId, gender: "M", personId: person._id.toString(), careGroupId: gameGroup.id })).rejects.toThrow(TRIP_PLANNER_ERRORS_BN.kindMismatch);
  });

  test("refuses wrong kind for vehicleGroupId", async () => {
    const tripId = await createBasicTrip(office);
    const careGroup = await upsertTripGroup(office, { tripId, kind: "CARE", nameBn: "দল", helperStaffIds: [] });
    const person = await TripPerson.create({ tripId, kind: "STUDENT", nameBn: "ছাত্র", gender: "M", order: 1, absent: false });

    await expect(updateTripPerson(office, { tripId, gender: "M", personId: person._id.toString(), vehicleGroupId: careGroup.id })).rejects.toThrow(TRIP_PLANNER_ERRORS_BN.kindMismatch);
  });

  test("clears group when null passed", async () => {
    const tripId = await createBasicTrip(office);
    const careGroup = await upsertTripGroup(office, { tripId, kind: "CARE", nameBn: "দল", helperStaffIds: [] });
    const person = await TripPerson.create({ tripId, kind: "STUDENT", nameBn: "ছাত্র", gender: "M", careGroupId: careGroup.id, order: 1, absent: false });

    const updated = await updateTripPerson(office, { tripId, gender: "M", personId: person._id.toString(), careGroupId: null });
    expect(updated.careGroupId).toBeNull();
  });

  test("validates withPersonId is on same trip and not self", async () => {
    const tripId = await createBasicTrip(office);
    const person1 = await TripPerson.create({ tripId, kind: "STAFF", nameBn: "শিক্ষক ১", gender: "M", staffId: new Types.ObjectId(office.auth!.userId), order: 1, absent: false });
    const person2 = await TripPerson.create({ tripId, kind: "CHILD", nameBn: "শিশু", gender: "M", order: 2, absent: false });

    // Valid
    const updated = await updateTripPerson(office, { tripId, gender: "M", personId: person2._id.toString(), withPersonId: person1._id.toString() });
    expect(updated.withPersonId).toBe(person1._id.toString());

    // Self
    await expect(updateTripPerson(office, { tripId, gender: "M", personId: person1._id.toString(), withPersonId: person1._id.toString() })).rejects.toThrow(TRIP_PLANNER_ERRORS_BN.selfWithPerson);

    // Other trip
    const otherTripId = (await createTrip(office, { nameBn: "অন্য", dateKey: "2026-12-14", placeBn: "অন্য মাঠ" })).id;
    const otherPerson = await TripPerson.create({ tripId: otherTripId, kind: "STAFF", nameBn: "অন্য শিক্ষক", gender: "M", staffId: new Types.ObjectId(teacher.auth!.userId), order: 1, absent: false });
    await expect(updateTripPerson(office, { tripId, gender: "M", personId: person2._id.toString(), withPersonId: otherPerson._id.toString() })).rejects.toThrow(TRIP_PLANNER_ERRORS_BN.withPersonNotOnTrip);
  });

  test("validates gender", async () => {
    const tripId = await createBasicTrip(office);
    const person = await TripPerson.create({ tripId, kind: "STUDENT", nameBn: "ছাত্র", gender: "M", order: 1, absent: false });

    await expect(updateTripPerson(office, { tripId, personId: person._id.toString(), gender: "X" })).rejects.toThrow(TRIP_PLANNER_ERRORS_BN.invalidGender);
  });
});

describe("assignTripPeople", () => {
  test("bulk assigns people to a group", async () => {
    const tripId = await createBasicTrip(office);
    const careGroup = await upsertTripGroup(office, { tripId, kind: "CARE", nameBn: "দল", helperStaffIds: [] });

    const p1 = await TripPerson.create({ tripId, kind: "STUDENT", nameBn: "ছাত্র ১", gender: "M", order: 1, absent: false });
    const p2 = await TripPerson.create({ tripId, kind: "STUDENT", nameBn: "ছাত্র ২", gender: "M", order: 2, absent: false });

    const updated = await assignTripPeople(office, tripId, [p1._id.toString(), p2._id.toString()], "CARE", careGroup.id);
    expect(updated).toHaveLength(2);
    expect(updated.every((p) => p.careGroupId === careGroup.id)).toBe(true);
  });

  test("clears group when groupId is null", async () => {
    const tripId = await createBasicTrip(office);
    const careGroup = await upsertTripGroup(office, { tripId, kind: "CARE", nameBn: "দল", helperStaffIds: [] });
    const p1 = await TripPerson.create({ tripId, kind: "STUDENT", nameBn: "ছাত্র ১", gender: "M", careGroupId: careGroup.id, order: 1, absent: false });

    const updated = await assignTripPeople(office, tripId, [p1._id.toString()], "CARE", null);
    expect(updated[0].careGroupId).toBeNull();
  });
});

describe("removeTripPerson", () => {
  test("removes person and clears withPersonId references", async () => {
    const tripId = await createBasicTrip(office);
    const adult = await TripPerson.create({ tripId, kind: "STAFF", nameBn: "শিক্ষক", gender: "M", staffId: new Types.ObjectId(office.auth!.userId), order: 1, absent: false });
    const child = await TripPerson.create({ tripId, kind: "CHILD", nameBn: "শিশু", gender: "M", withPersonId: adult._id, order: 2, absent: false });

    await removeTripPerson(office, tripId, adult._id.toString());

    expect(await TripPerson.findById(adult._id)).toBeNull();
    const childAfter = await TripPerson.findById(child.id).lean();
    expect(childAfter?.withPersonId).toBeUndefined();
  });

  test("refuses when person appears in head count missingPersonIds", async () => {
    const tripId = await createBasicTrip(office);
    const careGroup = await upsertTripGroup(office, { tripId, kind: "CARE", nameBn: "দল", helperStaffIds: [] });
    const person = await TripPerson.create({ tripId, kind: "STUDENT", nameBn: "ছাত্র", gender: "M", careGroupId: careGroup.id, order: 1, absent: false });
    await TripHeadCount.create({ tripId, groupId: careGroup.id, checkpointKey: "depart", countedByStaffId: new Types.ObjectId(office.auth!.userId), countedByName: "অফিস ঘ", expected: 1, present: 0, missingPersonIds: [person._id], history: [], at: new Date() });

    await expect(removeTripPerson(office, tripId, person._id.toString())).rejects.toThrow(TRIP_PLANNER_ERRORS_BN.personInHeadCount);
  });
});

describe("tripPlanCheck - every warning kind", () => {
  test("NO_CARE: student or child without withPersonId has no care group", async () => {
    const tripId = await createBasicTrip(office);
    await TripPerson.create({ tripId, kind: "STUDENT", nameBn: "ছাত্র ১", gender: "M", order: 1, absent: false });
    await TripPerson.create({ tripId, kind: "CHILD", nameBn: "শিশু", gender: "M", order: 2, absent: false }); // no withPersonId, no careGroupId

    const warnings = await tripPlanCheck(office, tripId);
    const noCare = warnings.find((w) => w.kind === "NO_CARE");
    expect(noCare).toBeDefined();
    expect(noCare?.messageBn).toContain("ছাত্র ১");
    expect(noCare?.messageBn).toContain("শিশু");
  });

  test("NO_VEHICLE: person has no vehicle", async () => {
    const tripId = await createBasicTrip(office);
    await TripPerson.create({ tripId, kind: "STUDENT", nameBn: "ছাত্র", gender: "M", order: 1, absent: false });
    await TripPerson.create({ tripId, kind: "STAFF", nameBn: "শিক্ষক", gender: "M", staffId: new Types.ObjectId(office.auth!.userId), order: 2, absent: false });

    const warnings = await tripPlanCheck(office, tripId);
    const noVehicle = warnings.find((w) => w.kind === "NO_VEHICLE");
    expect(noVehicle).toBeDefined();
    expect(noVehicle?.messageBn).toContain("ছাত্র");
    expect(noVehicle?.messageBn).toContain("শিক্ষক");
  });

  test("OVER_CAPACITY: vehicle with capacity exceeded (excluding seatLabelBn='কোলে')", async () => {
    const tripId = await createBasicTrip(office);
    const vehicle = await upsertTripGroup(office, { tripId, kind: "VEHICLE", nameBn: "গাড়ি", helperStaffIds: [], capacity: 2 });
    await TripPerson.create({ tripId, kind: "STUDENT", nameBn: "ছাত্র ১", gender: "M", vehicleGroupId: vehicle.id, seatLabelBn: "সামনে", order: 1, absent: false });
    await TripPerson.create({ tripId, kind: "STUDENT", nameBn: "ছাত্র ২", gender: "M", vehicleGroupId: vehicle.id, seatLabelBn: "বেঞ্চ ১", order: 2, absent: false });
    await TripPerson.create({ tripId, kind: "STUDENT", nameBn: "ছাত্র ৩", gender: "M", vehicleGroupId: vehicle.id, seatLabelBn: "বেঞ্চ ২", order: 3, absent: false });
    await TripPerson.create({ tripId, kind: "CHILD", nameBn: "শিশু", gender: "M", vehicleGroupId: vehicle.id, seatLabelBn: "কোলে", order: 4, absent: false }); // lap doesn't count

    const warnings = await tripPlanCheck(office, tripId);
    const overCap = warnings.find((w) => w.kind === "OVER_CAPACITY");
    expect(overCap).toBeDefined();
    expect(overCap?.messageBn).toContain("গাড়ি");
    expect(overCap?.messageBn).toContain("বসছেন 3 জন"); // 3 people not on lap
  });

  test("NO_LEADER: care group without leaderStaffId", async () => {
    const tripId = await createBasicTrip(office);
    await upsertTripGroup(office, { tripId, kind: "CARE", nameBn: "দল", helperStaffIds: [] }); // no leader
    await TripPerson.create({ tripId, kind: "STUDENT", nameBn: "ছাত্র", gender: "M", order: 1, absent: false });

    const warnings = await tripPlanCheck(office, tripId);
    const noLeader = warnings.find((w) => w.kind === "NO_LEADER");
    expect(noLeader).toBeDefined();
    expect(noLeader?.messageBn).toContain("দল");
  });

  test("GENDER_MIX: care group members not same gender as leader", async () => {
    const tripId = await createBasicTrip(office);
    const careGroup = await upsertTripGroup(office, { tripId, kind: "CARE", nameBn: "দল", leaderStaffId: office.auth!.userId, helperStaffIds: [] }); // leader is male (default)
    await TripPerson.create({ tripId, kind: "STAFF", nameBn: "অফিস ঘ", gender: "M", staffId: new Types.ObjectId(office.auth!.userId), order: 1, absent: false }); // leader person
    await TripPerson.create({ tripId, kind: "STUDENT", nameBn: "ছাত্র ১", gender: "M", careGroupId: careGroup.id, order: 2, absent: false });
    await TripPerson.create({ tripId, kind: "STUDENT", nameBn: "ছাত্রী ২", gender: "F", careGroupId: careGroup.id, order: 3, absent: false }); // female in male-led group

    const warnings = await tripPlanCheck(office, tripId);
    const genderMix = warnings.find((w) => w.kind === "GENDER_MIX");
    expect(genderMix).toBeDefined();
    expect(genderMix?.messageBn).toContain("দলে মেয়ে আছে");
  });

  test("CARE_SPLIT: care group members in different vehicles or not in leader's vehicle", async () => {
    const tripId = await createBasicTrip(office);
    const careGroup = await upsertTripGroup(office, { tripId, kind: "CARE", nameBn: "দল", leaderStaffId: office.auth!.userId, helperStaffIds: [] });
    const vehicle1 = await upsertTripGroup(office, { tripId, kind: "VEHICLE", nameBn: "গাড়ি ১", helperStaffIds: [] });
    const vehicle2 = await upsertTripGroup(office, { tripId, kind: "VEHICLE", nameBn: "গাড়ি ২", helperStaffIds: [] });

    await TripPerson.create({ tripId, kind: "STAFF", nameBn: "অফিস ঘ", gender: "M", staffId: new Types.ObjectId(office.auth!.userId), vehicleGroupId: vehicle1.id, order: 1, absent: false }); // leader in vehicle1
    await TripPerson.create({ tripId, kind: "STUDENT", nameBn: "ছাত্র ১", gender: "M", careGroupId: careGroup.id, vehicleGroupId: vehicle1.id, order: 2, absent: false });
    await TripPerson.create({ tripId, kind: "STUDENT", nameBn: "ছাত্র ২", gender: "M", careGroupId: careGroup.id, vehicleGroupId: vehicle2.id, order: 3, absent: false }); // different vehicle

    const warnings = await tripPlanCheck(office, tripId);
    const careSplit = warnings.find((w) => w.kind === "CARE_SPLIT");
    expect(careSplit).toBeDefined();
    expect(careSplit?.messageBn).toContain("আলাদা গাড়িতে");
  });

  test("WITH_SPLIT: person with withPersonId in different vehicle from adult", async () => {
    const tripId = await createBasicTrip(office);
    const vehicle1 = await upsertTripGroup(office, { tripId, kind: "VEHICLE", nameBn: "গাড়ি ১", helperStaffIds: [] });
    const vehicle2 = await upsertTripGroup(office, { tripId, kind: "VEHICLE", nameBn: "গাড়ি ২", helperStaffIds: [] });

    const adult = await TripPerson.create({ tripId, kind: "STAFF", nameBn: "শিক্ষক", gender: "M", staffId: new Types.ObjectId(office.auth!.userId), vehicleGroupId: vehicle1.id, order: 1, absent: false });
    const child = await TripPerson.create({ tripId, kind: "CHILD", nameBn: "শিশু", gender: "M", vehicleGroupId: vehicle2.id, withPersonId: adult._id, order: 2, absent: false });

    const warnings = await tripPlanCheck(office, tripId);
    const withSplit = warnings.find((w) => w.kind === "WITH_SPLIT");
    expect(withSplit).toBeDefined();
    expect(withSplit?.messageBn).toContain("একই গাড়িতে নেই");
  });

  test("EMPTY_GROUP: group with no members", async () => {
    const tripId = await createBasicTrip(office);
    await upsertTripGroup(office, { tripId, kind: "CARE", nameBn: "খালি দল", helperStaffIds: [] });

    const warnings = await tripPlanCheck(office, tripId);
    const empty = warnings.find((w) => w.kind === "EMPTY_GROUP");
    expect(empty).toBeDefined();
    expect(empty?.messageBn).toContain("খালি দল");
  });

  test("GENDER_UNKNOWN: student with missing/other gender", async () => {
    const tripId = await createBasicTrip(office);
    // Student with gender "other" was created in beforeEach
    await addTripStudents(office, tripId, (await Student.find({ gender: "other" }).lean()).map((s) => s._id.toString()));

    const warnings = await tripPlanCheck(office, tripId);
    const genderUnknown = warnings.find((w) => w.kind === "GENDER_UNKNOWN");
    expect(genderUnknown).toBeDefined();
    expect(genderUnknown?.messageBn).toContain("ছেলে না মেয়ে");
  });

  test("returns empty when all ok", async () => {
    const tripId = await createBasicTrip(office);
    const careGroup = await upsertTripGroup(office, { tripId, kind: "CARE", nameBn: "দল", leaderStaffId: office.auth!.userId, helperStaffIds: [] });
    const vehicle = await upsertTripGroup(office, { tripId, kind: "VEHICLE", nameBn: "গাড়ি", helperStaffIds: [] });
    await TripPerson.create({ tripId, kind: "STAFF", nameBn: "অফিস ঘ", gender: "M", staffId: new Types.ObjectId(office.auth!.userId), careGroupId: careGroup.id, vehicleGroupId: vehicle.id, order: 1, absent: false });
    await TripPerson.create({ tripId, kind: "STUDENT", nameBn: "ছাত্র", gender: "M", careGroupId: careGroup.id, vehicleGroupId: vehicle.id, order: 2, absent: false });

    const warnings = await tripPlanCheck(office, tripId);
    expect(warnings).toHaveLength(0);
  });
});

describe("audit", () => {
  test("every planner write leaves a TRIP_PLAN_CHANGED audit row", async () => {
    const tripId = await createBasicTrip(office);

    // updateTrip
    await updateTrip(office, tripId, { nameBn: "আপডেটেড", dateKey: "2026-12-13", placeBn: "আপডেটেড মাঠ", status: "ACTIVE" });
    // setTripCheckpoints
    await setTripCheckpoints(office, tripId, ["রওনা"], ["depart"]);
    // upsertTripGroup create
    const group = await upsertTripGroup(office, { tripId, kind: "CARE", nameBn: "দল", helperStaffIds: [] });
    // upsertTripGroup update
    await upsertTripGroup(office, { tripId, groupId: group.id, kind: "CARE", nameBn: "নতুন দল", helperStaffIds: [] });
    // deleteTripGroup
    await deleteTripGroup(office, tripId, group.id);
    // addTripStudents
    const students = await Student.find({}).lean();
    await addTripStudents(office, tripId, students.slice(0, 1).map((s) => s._id.toString()));
    // addTripStaff
    await addTripStaff(office, tripId, [teacher.auth!.userId]);
    // addTripGuest
    await addTripGuest(office, { tripId, kind: "GUEST", nameBn: "অতিথি", gender: "M" });
    // updateTripPerson
    const person = await TripPerson.findOne({ tripId }).lean();
    if (person) await updateTripPerson(office, { tripId, personId: person._id.toString(), gender: "F" });
    // assignTripPeople
    const person2 = await TripPerson.findOne({ tripId }).lean();
    if (person2) await assignTripPeople(office, tripId, [person2._id.toString()], "CARE", null);
    // removeTripPerson
    const person3 = await TripPerson.findOne({ tripId }).lean();
    if (person3) await removeTripPerson(office, tripId, person3._id.toString());

    const auditRows = await Audit.find({ eventKind: "TRIP_PLAN_CHANGED" }).lean();
    // createTrip (1) + updateTrip (1) + setTripCheckpoints (1) + upsertTripGroup create (1) + upsertTripGroup update (1) + deleteTripGroup (1) + addTripStudents (1) + addTripStaff (1) + addTripGuest (1) + updateTripPerson (1) + assignTripPeople (1) + removeTripPerson (1) = 12
    expect(auditRows.length).toBeGreaterThanOrEqual(12);
    for (const row of auditRows) {
      expect(row.meta?.action).toBeDefined();
      expect(row.meta?.tripId).toBeDefined();
    }
  });
});

describe("candidate queries", () => {
  test("tripCandidateStudents returns all active students of current year ordered by class level then name", async () => {
    const tripId = await createBasicTrip(office);
    const candidates = await tripCandidateStudents(office, tripId);

    expect(candidates.length).toBe(4);
    // Ordered by class level (3 then 4) then name
    expect(candidates[0].classLabelBn).toBe("তৃতীয় শ্রেণি");
    expect(candidates[1].classLabelBn).toBe("তৃতীয় শ্রেণি");
    expect(candidates[2].classLabelBn).toBe("তৃতীয় শ্রেণি");
    expect(candidates[3].classLabelBn).toBe("চতুর্থ শ্রেণি");
  });

  test("tripCandidateStudents marks onTrip correctly", async () => {
    const tripId = await createBasicTrip(office);
    const students = await Student.find({}).lean();
    await addTripStudents(office, tripId, [students[0]._id.toString()]);

    const candidates = await tripCandidateStudents(office, tripId);
    const onTrip = candidates.find((c) => c.studentId === students[0]._id.toString());
    expect(onTrip?.onTrip).toBe(true);

    const notOnTrip = candidates.find((c) => c.studentId === students[1]._id.toString());
    expect(notOnTrip?.onTrip).toBe(false);
  });

  test("tripCandidateStaff returns active TEACHER/OFFICE/PRINCIPAL users", async () => {
    const tripId = await createBasicTrip(office);
    const candidates = await tripCandidateStaff(office, tripId);

    expect(candidates.length).toBe(3); // teacher, office, principal
    const roles = candidates.map((c) => c.role).sort();
    expect(roles).toEqual(["OFFICE", "PRINCIPAL", "TEACHER"]);
  });

  test("tripCandidateStaff marks onTrip correctly", async () => {
    const tripId = await createBasicTrip(office);
    await addTripStaff(office, tripId, [teacher.auth!.userId]);

    const candidates = await tripCandidateStaff(office, tripId);
    const onTrip = candidates.find((c) => c.userId === teacher.auth!.userId);
    expect(onTrip?.onTrip).toBe(true);

    const notOnTrip = candidates.find((c) => c.userId === office.auth!.userId);
    expect(notOnTrip?.onTrip).toBe(false);
  });
});