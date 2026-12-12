/**
 * TripProgram (picnic planner phase P2) — game library, schedule, duties, rounds (rotation),
 * equipment, flow.
 *
 *   permissions   Guardian refused; Teacher (trip:view) reads but cannot write; Office (trip:manage) full access
 *   schedule/duties replace on set
 *   autoTripRotation 3 teams × 3 games: every team plays each game once, no clash in a round;
 *                    2 teams × 3 games: 3 rounds, one game idle per round
 *   flow steps    from = team in previous round, to = team in current round (null for first)
 *   buildTripEquipmentFromGames qty = item qty × max teams playing that game in one round,
 *                    merges with existing row of same itemBn (keeps larger qty), never deletes manual rows
 *   packed toggle
 *   audit rows    every write leaves TRIP_PROGRAM_CHANGED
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
import { TripGame } from "../modules/trips/models/TripGame";
import { TripScheduleItem } from "../modules/trips/models/TripScheduleItem";
import { TripDuty } from "../modules/trips/models/TripDuty";
import { TripRound } from "../modules/trips/models/TripRound";
import { TripEquipmentItem } from "../modules/trips/models/TripEquipmentItem";
import {
  TRIP_PROGRAM_ERRORS_BN,
  getTripProgram,
  listTripGames,
  upsertTripGame,
  setTripSchedule,
  setTripDuties,
  setTripRounds,
  autoTripRotation,
  setTripEquipment,
  buildTripEquipmentFromGames,
  setTripEquipmentPacked,
} from "../modules/trips/services/TripProgramService";
import { importTrip, validateTripImport, type TripImportPayload } from "../modules/trips/services/TripService";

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

let teacher: AppContext; // trip:view
let office: AppContext; // trip:manage
const guardian = ctxOf(new Types.ObjectId().toString(), "GUARDIAN");

beforeEach(async () => {
  await Promise.all([Trip, TripGroup, TripGame, TripScheduleItem, TripDuty, TripRound, TripEquipmentItem, Audit, User].map((m) => (m as unknown as mongoose.Model<unknown>).deleteMany({})));
  teacher = await staff("শিক্ষক প্রোগ্রাম", "TEACHER");
  office = await staff("অফিস প্রোগ্রাম", "OFFICE");
});

async function loadTripWithGameGroups(): Promise<string> {
  const payload: TripImportPayload = {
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
      supervisorStaffNames: ["অফিস প্রোগ্রাম"],
    },
    groups: [
      { kind: "CARE", code: "C1", nameBn: "দল ১", leaderName: "শিক্ষক প্রোগ্রাম", order: 1 },
      { kind: "GAME", code: "G1", nameBn: "শাপলা", order: 2 },
      { kind: "GAME", code: "G2", nameBn: "দোয়েল", order: 3 },
      { kind: "GAME", code: "G3", nameBn: "গুডু", order: 4 },
    ],
    people: [
      { kind: "STAFF", staffName: "শিক্ষক প্রোগ্রাম", nameBn: "শিক্ষক প্রোগ্রাম", gender: "M", careGroup: "C1", gameGroup: "G1", order: 1 },
    ],
  };
  const v = validateTripImport(payload);
  if (!v.ok) throw new Error(v.errors.join("; "));
  await importTrip(v.payload, { apply: true });
  return (await Trip.findOne({ nameBn: payload.trip.nameBn, dateKey: payload.trip.dateKey }).lean())!._id.toString();
}

async function createGames(): Promise<string[]> {
  const g1 = await TripGame.create({ nameBn: "বুড়ো-বুড়ি", rulesBn: "নিয়ম ১", equipment: [{ itemBn: "ফিতা", qty: 1 }], active: true });
  const g2 = await TripGame.create({ nameBn: "হাঁড়ি ভাঙা", rulesBn: "নিয়ম ২", equipment: [{ itemBn: "রশি", qty: 2 }], active: true });
  const g3 = await TripGame.create({ nameBn: "খো-খো", rulesBn: "নিয়ম ৩", equipment: [{ itemBn: "চোঙা", qty: 5 }], active: true });
  return [g1._id.toString(), g2._id.toString(), g3._id.toString()];
}

describe("permissions", () => {
  test("a Guardian is refused on reads and writes", async () => {
    const tripId = await loadTripWithGameGroups();
    await expect(getTripProgram(guardian, tripId)).rejects.toThrow();
    await expect(listTripGames(guardian, true)).rejects.toThrow();
    await expect(upsertTripGame(guardian, { gameId: undefined, nameBn: "G", rulesBn: "R", itemBns: ["i"], qtys: [1], minPlayers: 2, forClassesBn: "C", active: true })).rejects.toThrow();
    await expect(setTripSchedule(guardian, tripId, ["08:00"], ["09:00"], ["T"], ["W"])).rejects.toThrow();
    await expect(setTripDuties(guardian, tripId, ["D"], [""], ["N"])).rejects.toThrow();
    await expect(setTripRounds(guardian, tripId, ["08:00"], ["09:00"], ["G1"], ["G1"])).rejects.toThrow();
    await expect(autoTripRotation(guardian, tripId, [], "08:00", 30)).rejects.toThrow();
    await expect(setTripEquipment(guardian, tripId, ["I"], [1], ["R"], ["W"], ["N"], [false])).rejects.toThrow();
    await expect(buildTripEquipmentFromGames(guardian, tripId)).rejects.toThrow();
  });

  test("a Teacher (trip:view) can read but cannot write", async () => {
    const tripId = await loadTripWithGameGroups();
    const prog = await getTripProgram(teacher, tripId);
    expect(prog.canManage).toBe(false);
    const games = await listTripGames(teacher, true);
    expect(Array.isArray(games)).toBe(true);
    await expect(upsertTripGame(teacher, { gameId: undefined, nameBn: "G", rulesBn: "R", itemBns: ["i"], qtys: [1], minPlayers: 2, forClassesBn: "C", active: true })).rejects.toThrow(TRIP_PROGRAM_ERRORS_BN.forbidden);
    await expect(setTripSchedule(teacher, tripId, ["08:00"], ["09:00"], ["T"], ["W"])).rejects.toThrow(TRIP_PROGRAM_ERRORS_BN.forbidden);
  });

  test("Office (trip:manage) can write", async () => {
    const tripId = await loadTripWithGameGroups();
    const prog = await getTripProgram(office, tripId);
    expect(prog.canManage).toBe(true);
  });
});

describe("schedule / duties replace", () => {
  test("setTripSchedule replaces existing items", async () => {
    const tripId = await loadTripWithGameGroups();
    await setTripSchedule(office, tripId, ["08:00", "09:00"], ["08:30", "09:30"], ["আগমন", "নামাজ"], ["সকল", "সকল"]);
    await setTripSchedule(office, tripId, ["08:15"], ["08:45"], ["শুধু একটা"], ["শুধু সে"]);
    const prog = await getTripProgram(office, tripId);
    expect(prog.schedule).toHaveLength(1);
    expect(prog.schedule[0].titleBn).toBe("শুধু একটা");
  });

  test("setTripDuties replaces existing duties; staffNames filled from User.name", async () => {
    const tripId = await loadTripWithGameGroups();
    const u1 = await User.create({ name: "দায়িত্ব শিক্ষক ১", role: "TEACHER", passwordHash: "x", phone: "01700001111" });
    const u2 = await User.create({ name: "দায়িত্ব শিক্ষক ২", role: "TEACHER", passwordHash: "x", phone: "01700002222" });
    await setTripDuties(office, tripId, ["জলপান", "পরিবহন"], [`${u1._id},${u2._id}`, u1._id.toString()], ["নোট ১", ""]);
    const prog = await getTripProgram(office, tripId);
    expect(prog.duties).toHaveLength(2);
    expect(prog.duties[0].staffNames).toEqual(["দায়িত্ব শিক্ষক ১", "দায়িত্ব শিক্ষক ২"]);
    expect(prog.duties[1].staffNames).toEqual(["দায়িত্ব শিক্ষক ১"]);
    // the office user has no duty; teacher 1 has both
    expect(prog.myDutyIds).toHaveLength(0);
    expect((await getTripProgram(ctxOf(u1._id.toString(), "TEACHER"), tripId)).myDutyIds).toHaveLength(2);
  });
});

describe("autoTripRotation", () => {
  test("3 teams × 3 games: every team plays each game once, no clash in a round", async () => {
    const tripId = await loadTripWithGameGroups();
    const gameIds = await createGames(); // 3 games
    const rounds = await autoTripRotation(office, tripId, gameIds, "09:00", 45);
    expect(rounds).toHaveLength(3); // nRounds = nGames = 3
    // Each round has 3 teams (G1, G2, G3)
    for (const r of rounds) {
      expect(r.cells).toHaveLength(3);
      const played = r.cells.filter((c) => c.gameId).map((c) => c.gameId);
      expect(new Set(played).size).toBe(3); // no duplicate game in a round
    }
    // Each team plays each game exactly once
    const gameGroups = await TripGroup.find({ tripId: tripId, kind: "GAME" }).sort({ order: 1 }).lean();
    for (const gg of gameGroups) {
      const gamesPlayed = rounds.flatMap((r) => r.cells.filter((c) => c.gameGroupId === gg._id.toString()).map((c) => c.gameId).filter((id): id is string => !!id));
      expect(gamesPlayed.sort()).toEqual(gameIds.sort());
    }
  });

  test("4 teams × 3 games: 4 rounds, every team plays each game once and rests once, no clash", async () => {
    const tripId = await loadTripWithGameGroups();
    await TripGroup.create({ tripId, kind: "GAME", code: "G4", nameBn: "জবা", order: 5 });
    const gameIds = await createGames();
    const rounds = await autoTripRotation(office, tripId, gameIds, "09:00", 30);
    expect(rounds).toHaveLength(4);
    expect(rounds.map((r) => r.startAt)).toEqual(["09:00", "09:30", "10:00", "10:30"]);
    for (const r of rounds) {
      const played = r.cells.map((c) => c.gameId).filter(Boolean);
      expect(new Set(played).size).toBe(played.length); // no game twice in a round
      expect(played).toHaveLength(3); // one team rests
    }
    for (let t = 0; t < 4; t++) {
      const games = rounds.map((r) => r.cells[t].gameId);
      expect(games.filter((g) => g === null)).toHaveLength(1);
      expect(new Set(games.filter(Boolean))).toEqual(new Set(gameIds));
    }
  });

  test("2 teams × 3 games: 3 rounds, one game idle per round", async () => {
    // Create a trip with only 2 GAME groups
    const payload: TripImportPayload = {
      trip: {
        nameBn: "দুই দল পিকনিক",
        dateKey: "2026-12-14",
        placeBn: "নমুনা মাঠ ২",
        departAt: "07:30",
        returnAt: "14:00",
        status: "ACTIVE",
        checkpoints: [{ key: "depart", labelBn: "রওনা", order: 1 }],
        supervisorStaffNames: ["অফিস প্রোগ্রাম"],
      },
      groups: [
        { kind: "CARE", code: "C1", nameBn: "দল ১", leaderName: "শিক্ষক প্রোগ্রাম", order: 1 },
        { kind: "GAME", code: "G1", nameBn: "টিম এ", order: 2 },
        { kind: "GAME", code: "G2", nameBn: "টিম বি", order: 3 },
      ],
      people: [
        { kind: "STAFF", staffName: "শিক্ষক প্রোগ্রাম", nameBn: "শিক্ষক প্রোগ্রাম", gender: "M", careGroup: "C1", gameGroup: "G1", order: 1 },
      ],
    };
    const v = validateTripImport(payload);
    if (!v.ok) throw new Error(v.errors.join("; "));
    await importTrip(v.payload, { apply: true });
    const tripId2 = (await Trip.findOne({ nameBn: payload.trip.nameBn, dateKey: payload.trip.dateKey }).lean())!._id.toString();

    const gameIds = await createGames(); // 3 games
    const rounds = await autoTripRotation(office, tripId2, gameIds, "09:00", 45);
    expect(rounds).toHaveLength(3); // nRounds = nGames = 3
    // Each round has 2 teams
    for (const r of rounds) {
      expect(r.cells).toHaveLength(2);
      const played = r.cells.filter((c) => c.gameId).map((c) => c.gameId);
      expect(new Set(played).size).toBe(played.length); // no duplicate among played
      // Since 2 teams < 3 games, one game is idle each round
      expect(played.length).toBe(2);
    }
  });

  test("replaces existing rounds", async () => {
    const tripId = await loadTripWithGameGroups();
    const gameIds = await createGames();
    await autoTripRotation(office, tripId, gameIds, "09:00", 45);
    await autoTripRotation(office, tripId, gameIds, "10:00", 30);
    const prog = await getTripProgram(office, tripId);
    expect(prog.rounds).toHaveLength(3);
    expect(prog.rounds[0].startAt).toBe("10:00");
  });
});

describe("flow steps", () => {
  test("flow: from = previous round's team, to = current round's team (null for first)", async () => {
    const tripId = await loadTripWithGameGroups();
    const gameIds = await createGames();
    await autoTripRotation(office, tripId, gameIds, "09:00", 45);
    const prog = await getTripProgram(office, tripId);
    // Find a game that was played in all rounds
    for (const flow of prog.flow) {
      expect(flow.steps.length).toBe(3);
      expect(flow.steps[0].fromGroupNameBn).toBeNull();
      expect(flow.steps[0].toGroupNameBn).toBeTruthy();
      expect(flow.steps[1].fromGroupNameBn).toBe(flow.steps[0].toGroupNameBn);
      expect(flow.steps[1].toGroupNameBn).toBeTruthy();
      expect(flow.steps[2].fromGroupNameBn).toBe(flow.steps[1].toGroupNameBn);
      expect(flow.steps[2].toGroupNameBn).toBeTruthy();
    }
  });
});

describe("buildTripEquipmentFromGames", () => {
  test("qty = item qty × max teams playing that game in one round; merges with existing (keeps larger)", async () => {
    const tripId = await loadTripWithGameGroups();
    const gameIds = await createGames();
    // Game 1 (বুড়ো-বুড়ি) has equipment ফিতা ×1
    // Game 2 (হাঁড়ি ভাঙা) has equipment রশি ×2
    // Game 3 (খো-খো) has equipment চোঙা ×5
    // With 3 teams and 3 games, each game is played by 1 team per round
    // So max teams per game per round = 1
    await autoTripRotation(office, tripId, gameIds, "09:00", 45);
    const equip = await buildTripEquipmentFromGames(office, tripId);
    // 3 items, each qty = base qty × 1
    const fita = equip.find((e) => e.itemBn === "ফিতা");
    const rassi = equip.find((e) => e.itemBn === "রশি");
    const chura = equip.find((e) => e.itemBn === "চোঙা");
    expect(fita?.qty).toBe(1);
    expect(rassi?.qty).toBe(2);
    expect(chura?.qty).toBe(5);
    expect(fita?.kind).toBe("REUSABLE");
    // Add a manual row with same itemBn but smaller qty — should keep larger
    await setTripEquipment(office, tripId, ["ফিতা"], [10], ["REUSABLE"], [""], [""], [false]);
    const equip2 = await buildTripEquipmentFromGames(office, tripId);
    const fita2 = equip2.find((e) => e.itemBn === "ফিতা");
    expect(fita2?.qty).toBe(10); // manual 10 > auto 1
    // Manual rows are never deleted
    expect(equip2.find((e) => e.itemBn === "রশি")).toBeTruthy();
  });
});

describe("packed toggle", () => {
  test("setTripEquipmentPacked toggles packed flag", async () => {
    const tripId = await loadTripWithGameGroups();
    await setTripEquipment(office, tripId, ["টেন্ট"], [2], ["REUSABLE"], [""], [""], [false]);
    const prog = await getTripProgram(office, tripId);
    const item = prog.equipment.find((e) => e.itemBn === "টেন্ট")!;
    expect(item.packed).toBe(false);
    await setTripEquipmentPacked(office, tripId, item.id, true);
    const prog2 = await getTripProgram(office, tripId);
    const item2 = prog2.equipment.find((e) => e.id === item.id)!;
    expect(item2.packed).toBe(true);
  });
});

describe("audit rows", () => {
  test("every write leaves TRIP_PROGRAM_CHANGED", async () => {
    const tripId = await loadTripWithGameGroups();
    const gameIds = await createGames();
    await upsertTripGame(office, { gameId: undefined, nameBn: "নতুন খেলা", rulesBn: "নতুন নিয়ম", itemBns: ["বল"], qtys: [1], minPlayers: 4, forClassesBn: "সকল", active: true });
    await setTripSchedule(office, tripId, ["08:00"], ["09:00"], ["একটা"], ["সে"]);
    await setTripDuties(office, tripId, ["ডিউটি"], [""], ["নোট"]);
    const g1 = (await TripGroup.findOne({ code: "G1" }).lean())!._id.toString();
    await setTripRounds(office, tripId, ["09:00"], ["10:00"], [g1], [gameIds[0]]);
    await autoTripRotation(office, tripId, gameIds, "09:00", 45);
    await setTripEquipment(office, tripId, ["আইটেম"], [1], ["REUSABLE"], [""], [""], [false]);
    await buildTripEquipmentFromGames(office, tripId);
    const kinds = (await Audit.find({}).lean()).map((a) => a.eventKind).sort();
    expect(kinds.filter((k) => k === "TRIP_PROGRAM_CHANGED")).toHaveLength(7);
  });
});