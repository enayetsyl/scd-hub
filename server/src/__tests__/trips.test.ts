/**
 * Trip day mode (picnic planner) — a trip loaded by the import script; care-group leaders count heads at
 * checkpoints on the phone; the supervisor sees which groups reported and who is missing.
 *
 *   permissions  a Guardian is refused; a Teacher (trip:view + trip:count) counts only a group she
 *                leads/helps; Office (trip:manage) counts any group and marks anyone absent
 *   import       validation; dry run writes nothing and lists unmatched names; a re-import replaces
 *                groups, people and head counts; a CHILD is linked to their adult
 *   submit       expected = non-absent members; missing ids must be members; CARE groups only; known
 *                checkpoint only; a new count replaces the old one and keeps history
 *   status       every CARE group in order, reported or not, with missing names
 *   audit        every write leaves an audit row
 *
 * In-memory MongoDB, real services. All names are made up.
 */
import mongoose, { Types } from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";
import type { AppContext } from "../context";
import { Audit } from "../modules/platform/models/Audit";
import { User } from "../modules/foundation/models/User";
import { Trip } from "../modules/trips/models/Trip";
import { TripGroup } from "../modules/trips/models/TripGroup";
import { TripPerson } from "../modules/trips/models/TripPerson";
import { TripHeadCount } from "../modules/trips/models/TripHeadCount";
import {
  TRIP_ERRORS_BN,
  getTripCountStatus,
  getTripDetail,
  importTrip,
  listTrips,
  setTripPersonAbsent,
  submitTripHeadCount,
  validateTripImport,
  type TripImportPayload,
} from "../modules/trips/services/TripService";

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

let lead1: AppContext; // leads C1
let help1: AppContext; // helps C1
let lead2: AppContext; // leads C2
let office: AppContext; // trip:manage
const guardian = ctxOf(new Types.ObjectId().toString(), "GUARDIAN");

beforeEach(async () => {
  await Promise.all([Trip, TripGroup, TripPerson, TripHeadCount, Audit, User].map((m) => (m as unknown as mongoose.Model<unknown>).deleteMany({})));
  lead1 = await staff("শিক্ষক ক");
  help1 = await staff("শিক্ষক খ");
  lead2 = await staff("শিক্ষক গ");
  office = await staff("অফিস ঘ", "OFFICE");
});

function fixture(): TripImportPayload {
  return {
    trip: {
      nameBn: "নমুনা পিকনিক",
      dateKey: "2026-12-13",
      placeBn: "নমুনা মাঠ",
      departAt: "07:30",
      returnAt: "14:00",
      status: "ACTIVE",
      checkpoints: [
        { key: "depart", labelBn: "রওনার আগে", order: 1 },
        { key: "arrive", labelBn: "পৌঁছে", order: 2 },
      ],
      supervisorStaffNames: ["অফিস ঘ"],
    },
    groups: [
      { kind: "CARE", code: "C1", nameBn: "দল ১", leaderName: "শিক্ষক ক", helperNames: ["শিক্ষক খ"], order: 1 },
      { kind: "CARE", code: "C2", nameBn: "দল ২", leaderName: "শিক্ষক গ", order: 2 },
      { kind: "GAME", code: "G1", nameBn: "খেলার দল", leaderName: "শিক্ষক গ", order: 3 },
      { kind: "VEHICLE", code: "L1", nameBn: "গাড়ি ১", leaderName: "শিক্ষক ক", order: 4 },
    ],
    people: [
      { kind: "STAFF", staffName: "শিক্ষক ক", nameBn: "শিক্ষক ক", gender: "M", vehicleGroup: "L1", seatLabelBn: "সামনে", order: 1 },
      { kind: "STUDENT", nameBn: "ছাত্র ১", classLabelBn: "৩য় শ্রেণি", gender: "M", careGroup: "C1", gameGroup: "G1", vehicleGroup: "L1", seatLabelBn: "বেঞ্চ ১", order: 2 },
      { kind: "STUDENT", nameBn: "ছাত্র ২", classLabelBn: "৩য় শ্রেণি", gender: "M", careGroup: "C1", gameGroup: "G1", vehicleGroup: "L1", seatLabelBn: "বেঞ্চ ১", order: 3 },
      { kind: "CHILD", nameBn: "অতিথি শিশু", gender: "M", careGroup: "C1", vehicleGroup: "L1", seatLabelBn: "কোলে", withPersonName: "শিক্ষক ক", order: 4 },
      { kind: "STUDENT", nameBn: "ছাত্রী ৩", classLabelBn: "৪র্থ শ্রেণি", gender: "F", careGroup: "C2", gameGroup: "G1", vehicleGroup: "L1", seatLabelBn: "বেঞ্চ ২", order: 5 },
    ],
  };
}

async function load(p: TripImportPayload = fixture()): Promise<string> {
  const v = validateTripImport(p);
  if (!v.ok) throw new Error(v.errors.join("; "));
  await importTrip(v.payload, { apply: true });
  return (await Trip.findOne({ nameBn: p.trip.nameBn, dateKey: p.trip.dateKey }).lean())!._id.toString();
}
const groupId = async (code: string) => (await TripGroup.findOne({ code }).lean())!._id.toString();
const personId = async (nameBn: string) => (await TripPerson.findOne({ nameBn }).lean())!._id.toString();

describe("permissions", () => {
  test("a Guardian is refused everywhere", async () => {
    const tripId = await load();
    const c1 = await groupId("C1");
    await expect(listTrips(guardian)).rejects.toThrow();
    await expect(getTripDetail(guardian, tripId)).rejects.toThrow();
    await expect(getTripCountStatus(guardian, tripId, "depart")).rejects.toThrow();
    await expect(submitTripHeadCount(guardian, { tripId, groupId: c1, checkpointKey: "depart", missingPersonIds: [] })).rejects.toThrow();
    await expect(setTripPersonAbsent(guardian, tripId, await personId("ছাত্র ১"), true)).rejects.toThrow();
  });

  test("a teacher counts and marks absent only in a group she leads or helps; Office does any group", async () => {
    const tripId = await load();
    const c1 = await groupId("C1");
    const c2 = await groupId("C2");
    await expect(submitTripHeadCount(lead2, { tripId, groupId: c1, checkpointKey: "depart", missingPersonIds: [] })).rejects.toThrow(
      TRIP_ERRORS_BN.notLeaderOrHelper,
    );
    await expect(setTripPersonAbsent(lead2, tripId, await personId("ছাত্র ১"), true)).rejects.toThrow(TRIP_ERRORS_BN.notLeaderOrHelper);
    expect((await submitTripHeadCount(help1, { tripId, groupId: c1, checkpointKey: "depart", missingPersonIds: [] })).present).toBe(3);
    expect((await submitTripHeadCount(office, { tripId, groupId: c2, checkpointKey: "depart", missingPersonIds: [] })).present).toBe(1);
    expect((await setTripPersonAbsent(lead1, tripId, await personId("ছাত্র ২"), true)).absent).toBe(true);
    expect((await setTripPersonAbsent(office, tripId, await personId("ছাত্রী ৩"), true)).absent).toBe(true);
  });

  test("a supervisor named on the trip counts any group and marks anyone absent", async () => {
    const p = fixture();
    p.trip.supervisorStaffNames = ["শিক্ষক খ"];
    const tripId = await load(p);
    const c2 = await groupId("C2");
    expect((await getTripDetail(help1, tripId)).countGroupIds).toEqual([await groupId("C1"), c2]);
    expect((await submitTripHeadCount(help1, { tripId, groupId: c2, checkpointKey: "depart", missingPersonIds: [] })).present).toBe(1);
    expect((await setTripPersonAbsent(help1, tripId, await personId("ছাত্রী ৩"), true)).absent).toBe(true);
    expect((await getTripDetail(lead2, tripId)).canManage).toBe(false);
  });

  test("detail: myGroupIds, countGroupIds and canManage follow the role", async () => {
    const tripId = await load();
    const [c1, c2, g1, l1] = await Promise.all(["C1", "C2", "G1", "L1"].map(groupId));
    const d1 = await getTripDetail(lead1, tripId);
    expect(new Set(d1.myGroupIds)).toEqual(new Set([c1, l1]));
    expect(d1.countGroupIds).toEqual([c1]);
    expect(d1.canManage).toBe(false);
    expect(d1.myPersonId).toBe(await personId("শিক্ষক ক"));
    const d2 = await getTripDetail(lead2, tripId);
    expect(new Set(d2.myGroupIds)).toEqual(new Set([c2, g1]));
    const dOffice = await getTripDetail(office, tripId);
    expect(dOffice.countGroupIds).toEqual([c1, c2]);
    expect(dOffice.canManage).toBe(true);
    expect(dOffice.groups.find((g) => g.id === c1)!.memberIds).toHaveLength(3);
    expect(dOffice.groups.find((g) => g.id === g1)!.memberIds).toHaveLength(0);
  });
});

describe("import", () => {
  test("validation refuses a broken plan", () => {
    expect(validateTripImport(fixture()).ok).toBe(true);
    expect(validateTripImport(null).ok).toBe(false);
    const bad = fixture();
    bad.trip.dateKey = "13-12-2026";
    bad.groups.push({ ...bad.groups[0] });
    const r = validateTripImport(bad);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.errors.some((e) => e.includes("dateKey"))).toBe(true);
      expect(r.errors.some((e) => e.includes("repeated"))).toBe(true);
    }
  });

  test("a dry run writes nothing and lists every name it could not match", async () => {
    const p = fixture();
    p.groups[1].leaderName = "অচেনা শিক্ষক";
    p.people[3].withPersonName = "অচেনা মা";
    p.people[4].careGroup = "C9";
    const r = await importTrip(p, { apply: false });
    expect(await Trip.countDocuments()).toBe(0);
    expect(await TripPerson.countDocuments()).toBe(0);
    expect(r.unmatched.leaderNames).toEqual(["অচেনা শিক্ষক"]);
    expect(r.unmatched.withPersonNames).toEqual(["অচেনা মা"]);
    expect(r.unmatched.groupCodes).toEqual(["C9"]);
    expect(r.people).toEqual({ student: 3, staff: 1, guest: 0, child: 1 });
    expect(r.groups).toEqual({ care: 2, game: 1, vehicle: 1 });
  });

  test("a re-import replaces groups, people and head counts; a CHILD is linked to their adult", async () => {
    const tripId = await load();
    await submitTripHeadCount(lead1, { tripId, groupId: await groupId("C1"), checkpointKey: "depart", missingPersonIds: [] });
    const child = await TripPerson.findOne({ nameBn: "অতিথি শিশু" }).lean();
    expect(child!.withPersonId!.toString()).toBe(await personId("শিক্ষক ক"));

    const p = fixture();
    p.people = p.people.filter((x) => x.nameBn !== "ছাত্র ২");
    p.groups = p.groups.filter((g) => g.code !== "G1");
    p.people.forEach((x) => delete x.gameGroup);
    const again = await load(p);
    expect(again).toBe(tripId);
    expect(await Trip.countDocuments()).toBe(1);
    expect(await TripGroup.countDocuments({ tripId })).toBe(3);
    expect(await TripPerson.countDocuments({ tripId })).toBe(4);
    expect(await TripHeadCount.countDocuments({ tripId })).toBe(0);
    const c1 = await TripGroup.findOne({ code: "C1" }).lean();
    expect(c1!.leaderStaffId!.toString()).toBe(lead1.auth!.userId);
  });
});

describe("head count", () => {
  test("expected = non-absent members; present = expected − missing; duplicates count once", async () => {
    const tripId = await load();
    const c1 = await groupId("C1");
    await setTripPersonAbsent(lead1, tripId, await personId("ছাত্র ২"), true);
    const kid = await personId("অতিথি শিশু");
    const r = await submitTripHeadCount(lead1, { tripId, groupId: c1, checkpointKey: "depart", missingPersonIds: [kid, kid] });
    expect(r).toMatchObject({ expected: 2, present: 1, missingNames: ["অতিথি শিশু"], countedByName: "শিক্ষক ক", reported: true });
  });

  test("refuses a non-member, an absent person, a GAME group and an unknown checkpoint", async () => {
    const tripId = await load();
    const c1 = await groupId("C1");
    const other = await personId("ছাত্রী ৩");
    await expect(submitTripHeadCount(lead1, { tripId, groupId: c1, checkpointKey: "depart", missingPersonIds: [other] })).rejects.toThrow(
      TRIP_ERRORS_BN.notMember,
    );
    const away = await personId("ছাত্র ২");
    await setTripPersonAbsent(lead1, tripId, away, true);
    await expect(submitTripHeadCount(lead1, { tripId, groupId: c1, checkpointKey: "depart", missingPersonIds: [away] })).rejects.toThrow(
      TRIP_ERRORS_BN.notMember,
    );
    await expect(
      submitTripHeadCount(office, { tripId, groupId: await groupId("G1"), checkpointKey: "depart", missingPersonIds: [] }),
    ).rejects.toThrow(TRIP_ERRORS_BN.notCareGroup);
    await expect(submitTripHeadCount(lead1, { tripId, groupId: c1, checkpointKey: "nowhere", missingPersonIds: [] })).rejects.toThrow(
      TRIP_ERRORS_BN.checkpointNotFound,
    );
  });

  test("a new count for the same group and checkpoint replaces the old one and keeps history", async () => {
    const tripId = await load();
    const c1 = await groupId("C1");
    await submitTripHeadCount(lead1, { tripId, groupId: c1, checkpointKey: "depart", missingPersonIds: [await personId("ছাত্র ১")] });
    await submitTripHeadCount(help1, { tripId, groupId: c1, checkpointKey: "depart", missingPersonIds: [] });
    const rows = await TripHeadCount.find({ tripId }).lean();
    expect(rows).toHaveLength(1);
    expect(rows[0].present).toBe(3);
    expect(rows[0].countedByName).toBe("শিক্ষক খ");
    expect(rows[0].history.map((h) => h.present)).toEqual([2, 3]);
  });

  test("status: every CARE group in order, reported or not, with missing names", async () => {
    const tripId = await load();
    await submitTripHeadCount(lead1, { tripId, groupId: await groupId("C1"), checkpointKey: "arrive", missingPersonIds: [await personId("ছাত্র ১")] });
    const s = await getTripCountStatus(lead2, tripId, "arrive");
    expect(s.map((g) => g.groupNameBn)).toEqual(["দল ১", "দল ২"]);
    expect(s[0]).toMatchObject({ reported: true, expected: 3, present: 2, missingNames: ["ছাত্র ১"] });
    expect(s[1]).toMatchObject({ reported: false, expected: 1, present: null, missingNames: [] });
    expect((await getTripCountStatus(lead2, tripId, "depart")).every((g) => !g.reported)).toBe(true);
    await expect(getTripCountStatus(lead2, tripId, "nowhere")).rejects.toThrow(TRIP_ERRORS_BN.checkpointNotFound);
  });
});

test("every write leaves an audit row", async () => {
  const tripId = await load();
  await submitTripHeadCount(lead1, { tripId, groupId: await groupId("C1"), checkpointKey: "depart", missingPersonIds: [] });
  await setTripPersonAbsent(office, tripId, await personId("ছাত্রী ৩"), true);
  const kinds = (await Audit.find({}).lean()).map((a) => a.eventKind).sort();
  expect(kinds).toEqual(["TRIP_HEAD_COUNT_SUBMITTED", "TRIP_IMPORTED", "TRIP_PERSON_ABSENT_SET"]);
});
