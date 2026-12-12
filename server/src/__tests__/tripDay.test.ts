/**
 * Trip day changes (owner 12 Dec 2026): move children between groups / vehicles, hand a group to
 * another teacher, groups into one vehicle, a child leaving part-way, the change log.
 * In-memory MongoDB, real services, made-up names.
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
import { TRIP_DAY_ERRORS_BN, handOverTripGroup, mostCommonVehicleId, moveTripGroupsToVehicle, moveTripPeople, setTripPersonLeft, tripDayChanges } from "../modules/trips/services/TripDayService";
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


describe("trip day changes", () => {
  test("a teacher moves her own children; another teacher cannot; office moves anyone and changes vehicles", async () => {
    const tripId = await load();
    const c2 = await groupId("C2");
    const s1 = await personId("ছাত্র ১");
    const s3 = await personId("ছাত্রী ৩");
    await expect(moveTripPeople(lead2, tripId, [s1], c2)).rejects.toThrow(TRIP_DAY_ERRORS_BN.forbidden); // not her child
    await expect(moveTripPeople(lead1, tripId, [s1, s3], c2)).rejects.toThrow(TRIP_DAY_ERRORS_BN.forbidden); // s3 is not hers
    await expect(moveTripPeople(lead1, tripId, [s1])).rejects.toThrow(TRIP_DAY_ERRORS_BN.nothingToChange);
    const moved = await moveTripPeople(help1, tripId, [s1], c2);
    expect(moved[0].careGroupId).toBe(c2);
    // the receiving teacher now counts the child
    expect((await submitTripHeadCount(lead2, { tripId, groupId: c2, checkpointKey: "depart", missingPersonIds: [] })).expected).toBe(2);
    const l2 = (await TripGroup.create({ tripId, kind: "VEHICLE", code: "L2", nameBn: "গাড়ি ২", order: 5 }))._id.toString();
    expect((await moveTripPeople(office, tripId, [s1, s3], null, l2)).every((p) => p.vehicleGroupId === l2)).toBe(true);
    await expect(moveTripPeople(guardian, tripId, [s1], c2)).rejects.toThrow();
  });

  test("a teacher leaves early: the group is handed to another teacher on the trip, who can then count it", async () => {
    const tripId = await load();
    const c1 = await groupId("C1");
    const lead2User = (await User.findOne({ name: "শিক্ষক গ" }).lean())!;
    await expect(handOverTripGroup(lead1, tripId, c1, lead2User._id.toString())).rejects.toThrow(TRIP_DAY_ERRORS_BN.staffNotOnTrip);
    await TripPerson.create({ tripId, kind: "STAFF", staffId: lead2User._id, nameBn: "শিক্ষক গ", gender: "M", absent: false, order: 9 });
    await expect(handOverTripGroup(lead2, tripId, c1, lead2User._id.toString())).rejects.toThrow(TRIP_DAY_ERRORS_BN.forbidden); // not her group
    expect(await handOverTripGroup(lead1, tripId, c1, lead2User._id.toString())).toBe(true);
    const g = (await TripGroup.findById(c1).lean())!;
    expect(g.leaderName).toBe("শিক্ষক গ");
    expect((await submitTripHeadCount(lead2, { tripId, groupId: c1, checkpointKey: "depart", missingPersonIds: [] })).expected).toBe(3);
    await expect(submitTripHeadCount(lead1, { tripId, groupId: c1, checkpointKey: "arrive", missingPersonIds: [] })).rejects.toThrow();
  });

  test("groups ride together: every member and their teachers go into one vehicle (supervisors only)", async () => {
    const tripId = await load();
    const c1 = await groupId("C1");
    const c2 = await groupId("C2");
    const l2 = (await TripGroup.create({ tripId, kind: "VEHICLE", code: "L2", nameBn: "গাড়ি ২", order: 5 }))._id.toString();
    await expect(moveTripGroupsToVehicle(lead1, tripId, [c1], l2)).rejects.toThrow(TRIP_DAY_ERRORS_BN.forbidden);
    expect(await moveTripGroupsToVehicle(office, tripId, [c1, c2], l2)).toBe(5); // 4 in groups + leader শিক্ষক ক
    expect(await TripPerson.countDocuments({ tripId, vehicleGroupId: l2 })).toBe(5);
  });

  test("a child leaves part-way: later counts drop the child, an earlier count keeps its number; undo works", async () => {
    const tripId = await load();
    const c1 = await groupId("C1");
    const s2 = await personId("ছাত্র ২");
    const before = await submitTripHeadCount(lead1, { tripId, groupId: c1, checkpointKey: "depart", missingPersonIds: [] });
    expect(before.expected).toBe(3);
    await expect(setTripPersonLeft(lead1, tripId, s2, true, "  ")).rejects.toThrow(TRIP_DAY_ERRORS_BN.needWho);
    await expect(setTripPersonLeft(lead2, tripId, s2, true, "মা")).rejects.toThrow(TRIP_DAY_ERRORS_BN.forbidden);
    const left = await setTripPersonLeft(lead1, tripId, s2, true, "মা");
    expect(left.absent).toBe(true);
    expect(left.leftWithBn).toBe("মা");
    expect(left.leftAt).toBeTruthy();
    expect((await submitTripHeadCount(lead1, { tripId, groupId: c1, checkpointKey: "arrive", missingPersonIds: [] })).expected).toBe(2);
    const status = await getTripCountStatus(office, tripId, "depart");
    expect(status.find((r) => r.groupId === c1)!.expected).toBe(3); // the saved count is unchanged
    const back = await setTripPersonLeft(office, tripId, s2, false);
    expect(back.absent).toBe(false);
    expect(back.leftAt).toBeNull();
    // un-absent through day mode also clears a left mark
    await setTripPersonLeft(office, tripId, s2, true, "চাচা");
    expect((await setTripPersonAbsent(office, tripId, s2, false)).leftWithBn).toBeNull();

    // undo only clears a left mark; a child who did not come cannot "leave"
    await expect(setTripPersonLeft(office, tripId, s2, false)).rejects.toThrow(TRIP_DAY_ERRORS_BN.notLeft);
    await setTripPersonAbsent(office, tripId, s2, true);
    await expect(setTripPersonLeft(office, tripId, s2, true, "মা")).rejects.toThrow(TRIP_DAY_ERRORS_BN.notHere);
    await setTripPersonAbsent(office, tripId, s2, false);
    // another group's teacher, and an id from another trip
    await expect(handOverTripGroup(lead2, tripId, c1, (await User.findOne({ name: "শিক্ষক ক" }).lean())!._id.toString())).rejects.toThrow(TRIP_DAY_ERRORS_BN.forbidden);
    const other = await load({ ...fixture(), trip: { ...fixture().trip, nameBn: "অন্য পিকনিক" } });
    const otherC1 = (await TripGroup.findOne({ tripId: other, code: "C1" }).lean())!._id.toString();
    await expect(moveTripPeople(office, tripId, [s2], otherC1)).rejects.toThrow(TRIP_DAY_ERRORS_BN.groupNotFound);

    const log = await tripDayChanges(lead2, tripId);
    expect(log.map((l) => l.summaryBn)).toEqual(["ছাত্র ২ চলে গেছে — চাচা-এর সাথে", "ছাত্র ২ আবার দলে", "ছাত্র ২ চলে গেছে — মা-এর সাথে"]);
    await expect(tripDayChanges(guardian, tripId)).rejects.toThrow();
  });

  test("moving a child to another care group also moves the vehicle (clear majority only)", async () => {
    const tripId = await load();
    const c2 = await groupId("C2");
    const l1 = await groupId("L1");
    const l2 = (await TripGroup.create({ tripId, kind: "VEHICLE", code: "L2", nameBn: "গাড়ি ২", order: 5 }))._id.toString();
    const s1 = await personId("ছাত্র ১");
    const s3 = await personId("ছাত্রী ৩");
    // C2 has one member (s3) riding in L2 → a clear winner
    await TripPerson.updateOne({ _id: s3 }, { $set: { vehicleGroupId: l2 } });
    const moved = await moveTripPeople(lead1, tripId, [s1], c2);
    expect(moved[0].vehicleGroupId).toBe(l2);
    expect(moved[0].seatLabelBn).toBe("বেঞ্চ ১");
    expect((await tripDayChanges(office, tripId))[0].summaryBn).toContain("গাড়ি ২-এ");
    // a tie (L2 vs L1) leaves the vehicle as it is
    const s2 = await personId("ছাত্র ২");
    await TripPerson.updateOne({ _id: s1 }, { $set: { vehicleGroupId: l1 } });
    const moved2 = await moveTripPeople(lead1, tripId, [s2], c2);
    expect(moved2[0].vehicleGroupId).toBe(l1);
    // an explicit vehicle wins over the follow-the-group rule
    const moved3 = await moveTripPeople(office, tripId, [s2], null, l2);
    expect(moved3[0].vehicleGroupId).toBe(l2);
    expect(mostCommonVehicleId([])).toBeNull();
    expect(mostCommonVehicleId(["a", "a", "b"])).toBe("a");
    expect(mostCommonVehicleId(["a", "b"])).toBeNull();
  });

  test("office can mark a guest or a child who rides with an adult as not came (and back)", async () => {
    const payload = fixture();
    payload.people.push({ kind: "GUEST", nameBn: "অতিথি মা", gender: "F", vehicleGroup: "L1", seatLabelBn: "বেঞ্চ ৩", order: 6 });
    const tripId = await load(payload);
    const guest = await personId("অতিথি মা");
    const child = await personId("অতিথি শিশু");
    expect((await setTripPersonAbsent(office, tripId, guest, true)).absent).toBe(true);
    expect((await setTripPersonAbsent(office, tripId, child, true)).absent).toBe(true);
    expect((await setTripPersonAbsent(office, tripId, guest, false)).absent).toBe(false);
    // a teacher who does not lead a care group cannot mark a guest (no care group)
    await expect(setTripPersonAbsent(lead2, tripId, guest, true)).rejects.toThrow();
  });
});
