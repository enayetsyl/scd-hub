/**
 * TripProgramService — the PROGRAM of a trip (picnic planner phase P2): the school-wide game
 * library, and per trip the time schedule, duties, game rotation rounds and equipment list.
 *
 * Permissions: reading (tripProgram, tripGames) needs `trip:view`; every write `trip:manage`.
 * Every write leaves one TRIP_PROGRAM_CHANGED audit row (meta: tripId, action).
 */
import { Types } from "mongoose";
import { callerHasPermission } from "@scd/shared";
import type { AppContext } from "../../../context";
import { ForbiddenError } from "../../../middleware/authz";
import { User } from "../../foundation/models/User";
import { writeAudit } from "../../platform/services/AuditService";
import { Trip, TripGroup, TripGame, TripScheduleItem, TripDuty, TripRound, TripEquipmentItem, type EquipmentKind } from "../models";

const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const EQUIPMENT_KINDS: readonly EquipmentKind[] = ["REUSABLE", "CONSUMABLE", "OTHER"];

export const TRIP_PROGRAM_ERRORS_BN = {
  forbidden: "এই কাজের অনুমতি আপনার নেই",
  notFound: "ভ্রমণটি পাওয়া যায়নি",
  gameNotFound: "খেলাটি পাওয়া যায়নি",
  groupNotFound: "খেলার দলটি এই ভ্রমণে নেই",
  itemNotFound: "সরঞ্জামটি পাওয়া যায়নি",
  invalidTime: "সময় এভাবে লিখুন: 10:30",
  badMinutes: "প্রতি রাউন্ডের মিনিট ১ বা তার বেশি লিখুন",
  listMismatch: "তালিকা ঠিক নেই — আবার চেষ্টা করুন",
  emptyName: "খেলার নাম লিখুন",
  noGamesSelected: "কমপক্ষে একটি খেলা বাছাই করুন",
  noGameGroups: "এই ভ্রমণে এখনো কোনো খেলার দল নেই — আগে পরিকল্পনায় খেলার দল বানান",
} as const;

const canView = (ctx: AppContext) => !!ctx.auth && callerHasPermission(ctx.auth, "trip:view");
const canManage = (ctx: AppContext) => !!ctx.auth && callerHasPermission(ctx.auth, "trip:manage");

function requireView(ctx: AppContext): string {
  if (!canView(ctx)) throw new ForbiddenError(TRIP_PROGRAM_ERRORS_BN.forbidden);
  return ctx.auth!.userId;
}
function requireManage(ctx: AppContext): Types.ObjectId {
  if (!canManage(ctx)) throw new ForbiddenError(TRIP_PROGRAM_ERRORS_BN.forbidden);
  return new Types.ObjectId(ctx.auth!.userId);
}

const oid = (id: string): Types.ObjectId | null => (Types.ObjectId.isValid(id) ? new Types.ObjectId(id) : null);
const blank = (s: string | null | undefined): string | undefined => {
  const v = (s ?? "").trim();
  return v === "" ? undefined : v;
};
function time(v: string): string {
  const t = (v ?? "").trim();
  if (!TIME_RE.test(t)) throw new Error(TRIP_PROGRAM_ERRORS_BN.invalidTime);
  return t;
}
const optTime = (v: string | null | undefined) => (blank(v) ? time(v!) : undefined);
const csv = (s: string | null | undefined) => (s ?? "").split(",").map((x) => x.trim());
function sameLength(...lists: unknown[][]) {
  if (lists.some((l) => l.length !== lists[0].length)) throw new Error(TRIP_PROGRAM_ERRORS_BN.listMismatch);
}

async function tripOrThrow(tripId: string) {
  const id = oid(tripId);
  const trip = id ? await Trip.findById(id, { _id: 1 }).lean() : null;
  if (!trip) throw new Error(TRIP_PROGRAM_ERRORS_BN.notFound);
  return trip._id;
}

async function audit(actorId: Types.ObjectId, tripId: Types.ObjectId | null, action: string, extra: Record<string, unknown> = {}) {
  await writeAudit({
    eventKind: "TRIP_PROGRAM_CHANGED",
    actorId,
    targetId: tripId ?? undefined,
    targetKind: tripId ? "Trip" : "TripGame",
    meta: { tripId: tripId?.toString() ?? null, action, ...extra },
  });
}

// ---------------------------------------------------------------------------
// Output shapes (the GraphQL contract)
// ---------------------------------------------------------------------------

export interface TripGameOut {
  id: string;
  nameBn: string;
  rulesBn: string;
  equipment: { itemBn: string; qty: number }[];
  minPlayers: number | null;
  forClassesBn: string | null;
  active: boolean;
}
export interface TripScheduleItemOut {
  id: string;
  startAt: string;
  endAt: string | null;
  titleBn: string;
  whoBn: string | null;
  order: number;
}
export interface TripDutyOut {
  id: string;
  titleBn: string;
  staffIds: string[];
  staffNames: string[];
  noteBn: string | null;
  order: number;
}
export interface TripRoundCellOut {
  gameGroupId: string;
  gameGroupNameBn: string;
  gameId: string | null;
  gameNameBn: string | null;
}
export interface TripRoundOut {
  id: string;
  order: number;
  startAt: string;
  endAt: string | null;
  cells: TripRoundCellOut[];
}
export interface TripEquipmentItemOut {
  id: string;
  itemBn: string;
  qty: number;
  kind: string;
  whoBn: string | null;
  noteBn: string | null;
  packed: boolean;
  order: number;
}
export interface TripFlowStepOut {
  round: number;
  fromGroupNameBn: string | null;
  toGroupNameBn: string;
}
export interface TripEquipmentFlowOut {
  gameId: string;
  gameNameBn: string;
  steps: TripFlowStepOut[];
}
export interface TripProgramOut {
  schedule: TripScheduleItemOut[];
  duties: TripDutyOut[];
  rounds: TripRoundOut[];
  equipment: TripEquipmentItemOut[];
  flow: TripEquipmentFlowOut[];
  myDutyIds: string[];
  canManage: boolean;
}

type GameLean = { _id: Types.ObjectId; nameBn: string; rulesBn: string; equipment: { itemBn: string; qty: number }[]; minPlayers?: number; forClassesBn?: string; active: boolean };
const gameOut = (g: GameLean): TripGameOut => ({
  id: g._id.toString(),
  nameBn: g.nameBn,
  rulesBn: g.rulesBn,
  equipment: (g.equipment ?? []).map((e) => ({ itemBn: e.itemBn, qty: e.qty })),
  minPlayers: g.minPlayers ?? null,
  forClassesBn: g.forClassesBn ?? null,
  active: g.active,
});
const scheduleOut = (s: { _id: Types.ObjectId; startAt: string; endAt?: string; titleBn: string; whoBn?: string; order: number }): TripScheduleItemOut => ({
  id: s._id.toString(),
  startAt: s.startAt,
  endAt: s.endAt ?? null,
  titleBn: s.titleBn,
  whoBn: s.whoBn ?? null,
  order: s.order,
});
const dutyOut = (d: { _id: Types.ObjectId; titleBn: string; staffIds: Types.ObjectId[]; staffNames: string[]; noteBn?: string; order: number }): TripDutyOut => ({
  id: d._id.toString(),
  titleBn: d.titleBn,
  staffIds: d.staffIds.map((id) => id.toString()),
  staffNames: d.staffNames,
  noteBn: d.noteBn ?? null,
  order: d.order,
});
const equipmentOut = (e: { _id: Types.ObjectId; itemBn: string; qty: number; kind: string; whoBn?: string; noteBn?: string; packed: boolean; order: number }): TripEquipmentItemOut => ({
  id: e._id.toString(),
  itemBn: e.itemBn,
  qty: e.qty,
  kind: e.kind,
  whoBn: e.whoBn ?? null,
  noteBn: e.noteBn ?? null,
  packed: e.packed,
  order: e.order,
});

/** Rounds with team and game names filled in. */
async function roundsOut(tripId: Types.ObjectId): Promise<TripRoundOut[]> {
  const rounds = await TripRound.find({ tripId }).sort({ order: 1 }).lean();
  const gameIds = [...new Set(rounds.flatMap((r) => r.cells.map((c) => c.gameId?.toString()).filter((x): x is string => !!x)))];
  const [groups, games] = await Promise.all([
    TripGroup.find({ tripId, kind: "GAME" }, { nameBn: 1 }).lean(),
    TripGame.find({ _id: { $in: gameIds } }, { nameBn: 1 }).lean(),
  ]);
  const groupName = new Map(groups.map((g) => [g._id.toString(), g.nameBn]));
  const gameName = new Map(games.map((g) => [g._id.toString(), g.nameBn]));
  return rounds.map((r) => ({
    id: r._id.toString(),
    order: r.order,
    startAt: r.startAt,
    endAt: r.endAt ?? null,
    cells: r.cells
      .filter((c) => groupName.has(c.gameGroupId.toString())) // a deleted team drops out
      .map((c) => ({
        gameGroupId: c.gameGroupId.toString(),
        gameGroupNameBn: groupName.get(c.gameGroupId.toString())!,
        gameId: c.gameId?.toString() ?? null,
        gameNameBn: c.gameId ? gameName.get(c.gameId.toString()) ?? null : null,
      })),
  }));
}

/** For each game in the rotation: which team has it in each round, and who had it before. */
export function equipmentFlow(rounds: TripRoundOut[]): TripEquipmentFlowOut[] {
  const byGame = new Map<string, { name: string; steps: TripFlowStepOut[]; last: string | null }>();
  for (const r of [...rounds].sort((a, b) => a.order - b.order)) {
    for (const c of r.cells) {
      if (!c.gameId) continue;
      const g = byGame.get(c.gameId) ?? { name: c.gameNameBn ?? "—", steps: [], last: null };
      g.steps.push({ round: r.order, fromGroupNameBn: g.last, toGroupNameBn: c.gameGroupNameBn });
      g.last = c.gameGroupNameBn;
      byGame.set(c.gameId, g);
    }
  }
  return [...byGame.entries()].map(([gameId, g]) => ({ gameId, gameNameBn: g.name, steps: g.steps }));
}

// ---------------------------------------------------------------------------
// Queries
// ---------------------------------------------------------------------------

export async function getTripProgram(ctx: AppContext, tripId: string): Promise<TripProgramOut> {
  const userId = requireView(ctx);
  const tid = await tripOrThrow(tripId);
  const [schedule, duties, rounds, equipment] = await Promise.all([
    TripScheduleItem.find({ tripId: tid }).sort({ order: 1 }).lean(),
    TripDuty.find({ tripId: tid }).sort({ order: 1 }).lean(),
    roundsOut(tid),
    TripEquipmentItem.find({ tripId: tid }).sort({ order: 1 }).lean(),
  ]);
  return {
    schedule: schedule.map(scheduleOut),
    duties: duties.map(dutyOut),
    rounds,
    equipment: equipment.map(equipmentOut),
    flow: equipmentFlow(rounds),
    myDutyIds: duties.filter((d) => d.staffIds.some((id) => id.toString() === userId)).map((d) => d._id.toString()),
    canManage: canManage(ctx),
  };
}

export async function listTripGames(ctx: AppContext, activeOnly: boolean): Promise<TripGameOut[]> {
  requireView(ctx);
  const games = await TripGame.find(activeOnly ? { active: true } : {}).lean();
  return games.sort((a, b) => a.nameBn.localeCompare(b.nameBn, "bn")).map(gameOut);
}

// ---------------------------------------------------------------------------
// Game library (school-wide)
// ---------------------------------------------------------------------------

export interface UpsertTripGameInput {
  gameId?: string | null;
  nameBn: string;
  rulesBn: string;
  itemBns: string[];
  qtys: number[];
  minPlayers?: number | null;
  forClassesBn?: string | null;
  active: boolean;
}

export async function upsertTripGame(ctx: AppContext, input: UpsertTripGameInput): Promise<TripGameOut> {
  const actorId = requireManage(ctx);
  sameLength(input.itemBns, input.qtys);
  const nameBn = blank(input.nameBn);
  if (!nameBn) throw new Error(TRIP_PROGRAM_ERRORS_BN.emptyName);
  const equipment = input.itemBns
    .map((itemBn, i) => ({ itemBn: itemBn.trim(), qty: Math.max(1, Math.floor(input.qtys[i] || 1)) }))
    .filter((e) => e.itemBn);
  const fields = { nameBn, rulesBn: (input.rulesBn ?? "").trim(), equipment, active: input.active };
  const $set: Record<string, unknown> = { ...fields };
  const $unset: Record<string, ""> = {};
  if (input.minPlayers && input.minPlayers > 0) $set.minPlayers = Math.floor(input.minPlayers);
  else $unset.minPlayers = "";
  if (blank(input.forClassesBn)) $set.forClassesBn = blank(input.forClassesBn);
  else $unset.forClassesBn = "";

  let game: GameLean | null;
  if (blank(input.gameId)) {
    const id = oid(input.gameId!);
    game = id ? await TripGame.findByIdAndUpdate(id, { $set, $unset }, { new: true, runValidators: true }).lean() : null;
    if (!game) throw new Error(TRIP_PROGRAM_ERRORS_BN.gameNotFound);
  } else {
    game = (await TripGame.create($set)).toObject();
  }
  await audit(actorId, null, blank(input.gameId) ? "updateGame" : "createGame", { gameId: game._id.toString(), nameBn });
  return gameOut(game);
}

// ---------------------------------------------------------------------------
// Per-trip lists (each set* call replaces the whole list; order = position)
// ---------------------------------------------------------------------------

export async function setTripSchedule(ctx: AppContext, tripId: string, startAts: string[], endAts: string[], titleBns: string[], whoBns: string[]): Promise<TripScheduleItemOut[]> {
  const actorId = requireManage(ctx);
  const tid = await tripOrThrow(tripId);
  sameLength(startAts, endAts, titleBns, whoBns);
  const rows = startAts
    .map((s, i) => ({ i, titleBn: blank(titleBns[i]) }))
    .filter((r) => r.titleBn)
    .map((r, order) => ({ tripId: tid, startAt: time(startAts[r.i]), endAt: optTime(endAts[r.i]), titleBn: r.titleBn!, whoBn: blank(whoBns[r.i]), order }));
  await TripScheduleItem.deleteMany({ tripId: tid });
  const created = rows.length ? await TripScheduleItem.insertMany(rows) : [];
  await audit(actorId, tid, "setSchedule", { count: created.length });
  return created.map((d) => scheduleOut(d.toObject()));
}

export async function setTripDuties(ctx: AppContext, tripId: string, titleBns: string[], staffIdsCsv: string[], noteBns: string[]): Promise<TripDutyOut[]> {
  const actorId = requireManage(ctx);
  const tid = await tripOrThrow(tripId);
  sameLength(titleBns, staffIdsCsv, noteBns);
  const allIds = [...new Set(staffIdsCsv.flatMap(csv).filter(Boolean))].map(oid).filter((x): x is Types.ObjectId => !!x);
  const users = await User.find({ _id: { $in: allIds } }, { name: 1 }).lean();
  const nameOf = new Map(users.map((u) => [u._id.toString(), u.name]));
  const rows = titleBns
    .map((t, i) => ({ i, titleBn: blank(t) }))
    .filter((r) => r.titleBn)
    .map((r, order) => {
      const ids = [...new Set(csv(staffIdsCsv[r.i]).filter((id) => nameOf.has(id)))];
      return {
        tripId: tid,
        titleBn: r.titleBn!,
        staffIds: ids.map((id) => new Types.ObjectId(id)),
        staffNames: ids.map((id) => nameOf.get(id)!),
        noteBn: blank(noteBns[r.i]),
        order,
      };
    });
  await TripDuty.deleteMany({ tripId: tid });
  const created = rows.length ? await TripDuty.insertMany(rows) : [];
  await audit(actorId, tid, "setDuties", { count: created.length });
  return created.map((d) => dutyOut(d.toObject()));
}

async function gameTeams(tid: Types.ObjectId) {
  return TripGroup.find({ tripId: tid, kind: "GAME" }, { nameBn: 1, order: 1 }).sort({ order: 1 }).lean();
}

export async function setTripRounds(
  ctx: AppContext,
  tripId: string,
  startAts: string[],
  endAts: string[],
  gameGroupIds: string[],
  gameIdsByRound: string[],
): Promise<TripRoundOut[]> {
  const actorId = requireManage(ctx);
  const tid = await tripOrThrow(tripId);
  sameLength(startAts, endAts, gameIdsByRound);
  const teamIds = new Set((await gameTeams(tid)).map((g) => g._id.toString()));
  if (gameGroupIds.some((g) => !teamIds.has(g))) throw new Error(TRIP_PROGRAM_ERRORS_BN.groupNotFound);

  const grid = gameIdsByRound.map((row) => {
    const ids = csv(row);
    return gameGroupIds.map((_, t) => ids[t] ?? "");
  });
  const usedGames = [...new Set(grid.flat().filter(Boolean))];
  if (usedGames.some((g) => !oid(g))) throw new Error(TRIP_PROGRAM_ERRORS_BN.gameNotFound);
  if ((await TripGame.countDocuments({ _id: { $in: usedGames } })) !== usedGames.length) throw new Error(TRIP_PROGRAM_ERRORS_BN.gameNotFound);

  const rows = grid.map((row, i) => ({
    tripId: tid,
    order: i + 1,
    startAt: time(startAts[i]),
    endAt: optTime(endAts[i]),
    cells: gameGroupIds.map((g, t) => ({ gameGroupId: new Types.ObjectId(g), gameId: row[t] ? new Types.ObjectId(row[t]) : undefined })),
  }));
  await TripRound.deleteMany({ tripId: tid });
  if (rows.length) await TripRound.insertMany(rows);
  await audit(actorId, tid, "setRounds", { rounds: rows.length });
  return roundsOut(tid);
}

/**
 * The rotation as a grid: grid[round][team] = index of the game, or null (the team rests).
 * Rounds = max(games, teams). Team t in round r takes slot (t + r) mod rounds: in one round no two
 * teams share a slot (no game is played by two teams at once), and over all rounds every team
 * passes every slot once — so it plays every game once and rests in the extra rounds.
 */
export function rotationGrid(nTeams: number, nGames: number): (number | null)[][] {
  const nRounds = Math.max(nTeams, nGames);
  return Array.from({ length: nRounds }, (_, r) =>
    Array.from({ length: nTeams }, (_, t) => {
      const slot = (t + r) % nRounds;
      return slot < nGames ? slot : null;
    }),
  );
}

const addMinutes = (hhmm: string, minutes: number) => {
  const total = (Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3)) + minutes) % (24 * 60);
  return `${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
};

export async function autoTripRotation(ctx: AppContext, tripId: string, gameIds: string[], startAt: string, minutesPerRound: number): Promise<TripRoundOut[]> {
  const actorId = requireManage(ctx);
  const tid = await tripOrThrow(tripId);
  const ids = [...new Set(gameIds.map((g) => g.trim()).filter(Boolean))];
  if (!ids.length) throw new Error(TRIP_PROGRAM_ERRORS_BN.noGamesSelected);
  if (ids.some((g) => !oid(g)) || (await TripGame.countDocuments({ _id: { $in: ids } })) !== ids.length) {
    throw new Error(TRIP_PROGRAM_ERRORS_BN.gameNotFound);
  }
  if (!Number.isInteger(minutesPerRound) || minutesPerRound < 1) throw new Error(TRIP_PROGRAM_ERRORS_BN.badMinutes);
  const start = time(startAt);
  const teams = await gameTeams(tid);
  if (!teams.length) throw new Error(TRIP_PROGRAM_ERRORS_BN.noGameGroups);

  const grid = rotationGrid(teams.length, ids.length);
  const rows = grid.map((row, r) => ({
    tripId: tid,
    order: r + 1,
    startAt: addMinutes(start, r * minutesPerRound),
    endAt: addMinutes(start, (r + 1) * minutesPerRound),
    cells: teams.map((team, t) => ({ gameGroupId: team._id, gameId: row[t] === null ? undefined : new Types.ObjectId(ids[row[t]!]) })),
  }));
  await TripRound.deleteMany({ tripId: tid });
  await TripRound.insertMany(rows);
  await audit(actorId, tid, "autoRotation", { rounds: rows.length, teams: teams.length, games: ids.length });
  return roundsOut(tid);
}

export async function setTripEquipment(
  ctx: AppContext,
  tripId: string,
  itemBns: string[],
  qtys: number[],
  kinds: string[],
  whoBns: string[],
  noteBns: string[],
  packeds: boolean[],
): Promise<TripEquipmentItemOut[]> {
  const actorId = requireManage(ctx);
  const tid = await tripOrThrow(tripId);
  sameLength(itemBns, qtys, kinds, whoBns, noteBns, packeds);
  const rows = itemBns
    .map((it, i) => ({ i, itemBn: blank(it) }))
    .filter((r) => r.itemBn)
    .map((r, order) => ({
      tripId: tid,
      itemBn: r.itemBn!,
      qty: Math.max(1, Math.floor(qtys[r.i] || 1)),
      kind: (EQUIPMENT_KINDS as readonly string[]).includes(kinds[r.i]) ? (kinds[r.i] as EquipmentKind) : "OTHER",
      whoBn: blank(whoBns[r.i]),
      noteBn: blank(noteBns[r.i]),
      packed: !!packeds[r.i],
      order,
    }));
  await TripEquipmentItem.deleteMany({ tripId: tid });
  const created = rows.length ? await TripEquipmentItem.insertMany(rows) : [];
  await audit(actorId, tid, "setEquipment", { count: created.length });
  return created.map((d) => equipmentOut(d.toObject()));
}

/**
 * Adds the equipment of every game in the rotation: qty = the game's qty × the most teams that
 * play it in one round. An existing row with the same name keeps the larger qty; manual rows stay.
 */
export async function buildTripEquipmentFromGames(ctx: AppContext, tripId: string): Promise<TripEquipmentItemOut[]> {
  const actorId = requireManage(ctx);
  const tid = await tripOrThrow(tripId);
  const teamIds = new Set((await gameTeams(tid)).map((g) => g._id.toString()));
  const rounds = (await TripRound.find({ tripId: tid }).lean()).map((r) => ({ ...r, cells: r.cells.filter((c) => teamIds.has(c.gameGroupId.toString())) }));
  const maxTeams = new Map<string, number>();
  for (const r of rounds) {
    const perRound = new Map<string, number>();
    for (const c of r.cells) if (c.gameId) perRound.set(c.gameId.toString(), (perRound.get(c.gameId.toString()) ?? 0) + 1);
    for (const [g, n] of perRound) maxTeams.set(g, Math.max(maxTeams.get(g) ?? 0, n));
  }
  const games = await TripGame.find({ _id: { $in: [...maxTeams.keys()] } }).lean();
  const need = new Map<string, { itemBn: string; qty: number }>();
  for (const g of games) {
    for (const e of g.equipment) {
      const key = e.itemBn.trim();
      const qty = e.qty * (maxTeams.get(g._id.toString()) ?? 1);
      // Two games that use the same item share it (they are played by different teams at different times).
      if ((need.get(key)?.qty ?? 0) < qty) need.set(key, { itemBn: key, qty });
    }
  }

  const existing = await TripEquipmentItem.find({ tripId: tid }).lean();
  const byName = new Map(existing.map((e) => [e.itemBn.trim(), e]));
  let order = existing.reduce((m, e) => Math.max(m, e.order), -1) + 1;
  const add: Record<string, unknown>[] = [];
  let raised = 0;
  for (const n of need.values()) {
    const have = byName.get(n.itemBn);
    if (!have) add.push({ tripId: tid, itemBn: n.itemBn, qty: n.qty, kind: "REUSABLE", packed: false, order: order++ });
    else if (have.qty < n.qty) {
      await TripEquipmentItem.updateOne({ _id: have._id }, { $set: { qty: n.qty } });
      raised++;
    }
  }
  if (add.length) await TripEquipmentItem.insertMany(add);
  await audit(actorId, tid, "equipmentFromGames", { added: add.length, raised });
  return (await TripEquipmentItem.find({ tripId: tid }).sort({ order: 1 }).lean()).map(equipmentOut);
}

export async function setTripEquipmentPacked(ctx: AppContext, tripId: string, itemId: string, packed: boolean): Promise<TripEquipmentItemOut> {
  const actorId = requireManage(ctx);
  const tid = await tripOrThrow(tripId);
  const id = oid(itemId);
  const item = id ? await TripEquipmentItem.findOneAndUpdate({ _id: id, tripId: tid }, { $set: { packed } }, { new: true }).lean() : null;
  if (!item) throw new Error(TRIP_PROGRAM_ERRORS_BN.itemNotFound);
  await audit(actorId, tid, "equipmentPacked", { itemId: item._id.toString(), packed });
  return equipmentOut(item);
}

// ---------------------------------------------------------------------------
// Used by the planner: copy a past trip's program, and delete a trip's program
// ---------------------------------------------------------------------------

/** Copies schedule, duties, rounds (team ids remapped) and equipment (unpacked) to a new trip. */
export async function copyTripProgram(fromTripId: Types.ObjectId, toTripId: Types.ObjectId, groupMap: Map<string, Types.ObjectId>): Promise<void> {
  const strip = <T extends { _id: unknown; createdAt?: unknown; updatedAt?: unknown }>({ _id, createdAt, updatedAt, ...rest }: T) => rest;
  const [schedule, duties, rounds, equipment] = await Promise.all([
    TripScheduleItem.find({ tripId: fromTripId }).lean(),
    TripDuty.find({ tripId: fromTripId }).lean(),
    TripRound.find({ tripId: fromTripId }).lean(),
    TripEquipmentItem.find({ tripId: fromTripId }).lean(),
  ]);
  await Promise.all([
    schedule.length && TripScheduleItem.insertMany(schedule.map((s) => ({ ...strip(s), tripId: toTripId }))),
    duties.length && TripDuty.insertMany(duties.map((d) => ({ ...strip(d), tripId: toTripId }))),
    equipment.length && TripEquipmentItem.insertMany(equipment.map((e) => ({ ...strip(e), tripId: toTripId, packed: false }))),
    rounds.length &&
      TripRound.insertMany(
        rounds.map((r) => ({
          ...strip(r),
          tripId: toTripId,
          cells: r.cells
            .filter((c) => groupMap.has(c.gameGroupId.toString()))
            .map((c) => ({ gameGroupId: groupMap.get(c.gameGroupId.toString())!, gameId: c.gameId })),
        })),
      ),
  ]);
}

export async function deleteTripProgram(tripId: Types.ObjectId): Promise<void> {
  await Promise.all([
    TripScheduleItem.deleteMany({ tripId }),
    TripDuty.deleteMany({ tripId }),
    TripRound.deleteMany({ tripId }),
    TripEquipmentItem.deleteMany({ tripId }),
  ]);
}
