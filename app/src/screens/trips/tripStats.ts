/**
 * Head-count maths for the trip board and the print page — computed in the app from TRIP_QUERY.
 */
// Structural copies of TripGroupT / TripPersonT (app/src/graphql/trips.ts) — kept local so this pure file
// can be unit-tested from the server workspace without pulling the app's GraphQL module.
export interface TripGroupT {
  id: string;
  kind: string;
  code: string;
  nameBn: string;
  leaderName: string | null;
  helperNames: string[];
  order: number;
  memberIds: string[];
  capacity: number | null;
  leaderStaffId: string | null;
  helperStaffIds: string[];
}
export interface TripPersonT {
  id: string;
  kind: string;
  nameBn: string;
  classLabelBn: string | null;
  gender: string;
  careGroupId: string | null;
  gameGroupId: string | null;
  vehicleGroupId: string | null;
  seatLabelBn: string | null;
  withPersonId: string | null;
  noteBn: string | null;
  absent: boolean;
  staffId: string | null;
  leftAt: string | null;
  leftWithBn: string | null;
}

/** The lap seat word — the same string as LAP_SEAT in server/src/modules/trips/services/TripPlannerService.ts. */
export const LAP_SEAT = "কোলে";

export interface VehicleRow {
  vehicle: TripGroupT;
  occupants: TripPersonT[];
  seated: number;
  lap: number;
  capacity: number | null;
  over: boolean;
  careGroups: TripGroupT[];
}
export interface CareRow {
  group: TripGroupT;
  members: TripPersonT[];
  vehicles: TripGroupT[];
  /** The group's leader is marked "did not come": the children are unassigned until it is handed over. */
  leaderAbsent: boolean;
  /** Children (students / non-rider children) who need a new teacher because the leader is absent. */
  orphans: number;
}
export interface ClassRow {
  label: string;
  boys: number;
  girls: number;
  total: number;
}
export interface TripStats {
  students: number;
  staff: number;
  guests: number;
  children: number;
  all: number;
  boys: number;
  girls: number;
  /** Did not come (absent) — NOT the children who left part-way. */
  absent: number;
  /** Left part-way ("চলে গেছে"). */
  left: number;
  byClass: ClassRow[];
  vehicles: VehicleRow[];
  careGroups: CareRow[];
  noVehicle: number;
  /** No care group, plus children whose group leader did not come (until the group is handed over). */
  noCareGroup: number;
  /** Of noCareGroup: children left under an absent teacher's group. */
  leaderAbsentChildren: number;
}

const BN_DIGITS = "০১২৩৪৫৬৭৮৯";
const ORDINAL_WORDS = ["প্রথম", "দ্বিতীয়", "তৃতীয়", "চতুর্থ", "পঞ্চম", "ষষ্ঠ", "সপ্তম", "অষ্টম", "নবম", "দশম"];

/** Class order for the "by class" table: প্লে, নার্সারি, কেজি, ১ম, ২য় … ; null = unknown label (goes last). */
export function classLevelRank(label: string): number | null {
  const t = label.trim();
  if (!t) return null;
  if (t.includes("প্লে")) return 0;
  if (t.includes("নার্সারি") || t.includes("নার্সারী")) return 1;
  if (t.includes("কেজি")) return 2;
  const word = ORDINAL_WORDS.findIndex((w) => t.includes(w));
  if (word >= 0) return 3 + word;
  const digits = t.replace(/[০-৯]/g, (d) => String(BN_DIGITS.indexOf(d))).match(/\d+/);
  return digits ? 2 + Number(digits[0]) : null;
}

/** Sort rows by class level; unknown labels last in their first-seen order. */
export function sortByClassLevel<T extends { label: string }>(rows: T[]): T[] {
  return rows
    .map((r, i) => ({ r, i, k: classLevelRank(r.label) }))
    .sort((a, b) => (a.k ?? Infinity) - (b.k ?? Infinity) || a.i - b.i)
    .map((x) => x.r);
}

/** Care groups whose leader is a trip teacher marked "did not come" (or gone home). Handing the group over clears it. */
export function absentLeaderGroupIds(people: TripPersonT[], groups: TripGroupT[]): Set<string> {
  const absentStaff = new Set(people.filter((p) => p.kind === "STAFF" && p.absent && !!p.staffId).map((p) => p.staffId as string));
  // A helper (second teacher) on the trip who is present is in charge — the server treats the group as covered.
  const presentStaff = new Set(people.filter((p) => p.kind === "STAFF" && !p.absent && !!p.staffId).map((p) => p.staffId as string));
  return new Set(
    groups
      .filter((g) => g.kind === "CARE" && !!g.leaderStaffId && absentStaff.has(g.leaderStaffId) && !(g.helperStaffIds ?? []).some((id) => presentStaff.has(id)))
      .map((g) => g.id),
  );
}

/** A child who must be under some teacher: a student / non-rider child who is here (not absent / gone home) and rides with no adult. */
export function needsCareGroup(p: TripPersonT): boolean {
  return (p.kind === "STUDENT" || p.kind === "CHILD") && !p.withPersonId && !p.absent;
}

/** How many of these members have "no teacher" (their group's leader did not come). Shared by the trip screen and the board. */
export function countOrphans(members: TripPersonT[]): number {
  return members.filter(needsCareGroup).length;
}

/**
 * Vehicles a moved child could ride in the target care group (vehicles of its present members, not counting the movers).
 * `single` is set only when there is exactly one — the server then moves the child there by itself; with several the
 * app offers one tap per vehicle.
 */
export function vehicleOptionsForGroup(people: TripPersonT[], careGroupId: string, movingIds: string[]): { single: string | null; options: string[] } {
  const skip = new Set(movingIds);
  const counts = new Map<string, number>();
  for (const p of people) if (p.careGroupId === careGroupId && !skip.has(p.id) && p.vehicleGroupId) counts.set(p.vehicleGroupId, (counts.get(p.vehicleGroupId) ?? 0) + 1);
  const ranked = [...counts.entries()].sort((a, b) => b[1] - a[1]);
  const clear = ranked.length === 1 || (ranked.length > 1 && ranked[0][1] > ranked[1][1]);
  return { single: clear ? ranked[0][0] : null, options: ranked.map(([id]) => id) };
}

const byOrder = (a: TripGroupT, b: TripGroupT): number => a.order - b.order;

export function computeTripStats(people: TripPersonT[], groups: TripGroupT[]): TripStats {
  const students = people.filter((p) => p.kind === "STUDENT");
  const care = groups.filter((g) => g.kind === "CARE").sort(byOrder);
  const vehicles = groups.filter((g) => g.kind === "VEHICLE").sort(byOrder);

  const classMap = new Map<string, ClassRow>();
  for (const s of students) {
    if (!s.classLabelBn) continue;
    const row = classMap.get(s.classLabelBn) ?? { label: s.classLabelBn, boys: 0, girls: 0, total: 0 };
    if (s.gender === "M") row.boys++;
    else if (s.gender === "F") row.girls++;
    row.total++;
    classMap.set(s.classLabelBn, row);
  }

  const vehicleRows: VehicleRow[] = vehicles.map((vehicle) => {
    // Absent people (did not come / gone home) do not take a seat.
    const occupants = people.filter((p) => p.vehicleGroupId === vehicle.id && !p.absent);
    const lap = occupants.filter((p) => p.seatLabelBn === LAP_SEAT).length;
    const seated = occupants.length - lap;
    const capacity = vehicle.capacity || null; // 0 = not set, same as null
    const careIds = new Set(occupants.map((p) => p.careGroupId).filter((id): id is string => !!id));
    return { vehicle, occupants, seated, lap, capacity, over: capacity !== null && seated > capacity, careGroups: care.filter((g) => careIds.has(g.id)) };
  });

  const orphanGroups = absentLeaderGroupIds(people, groups);
  const careRows: CareRow[] = care.map((group) => {
    const members = people.filter((p) => p.careGroupId === group.id);
    const vIds = new Set(members.map((p) => p.vehicleGroupId).filter((id): id is string => !!id));
    const leaderAbsent = orphanGroups.has(group.id);
    return {
      group,
      members,
      vehicles: vehicles.filter((v) => vIds.has(v.id)),
      leaderAbsent,
      orphans: leaderAbsent ? countOrphans(members) : 0,
    };
  });
  const leaderAbsentChildren = careRows.reduce((sum, r) => sum + r.orphans, 0);

  return {
    students: students.length,
    staff: people.filter((p) => p.kind === "STAFF").length,
    guests: people.filter((p) => p.kind === "GUEST").length,
    children: people.filter((p) => p.kind === "CHILD").length,
    all: people.length,
    boys: students.filter((s) => s.gender === "M").length,
    girls: students.filter((s) => s.gender === "F").length,
    absent: people.filter((p) => p.absent && !p.leftAt).length,
    left: people.filter((p) => !!p.leftAt).length,
    byClass: sortByClassLevel([...classMap.values()]),
    vehicles: vehicleRows,
    careGroups: careRows,
    noVehicle: people.filter((p) => !p.vehicleGroupId).length,
    // A child who rides with an adult (withPersonId) is cared for by that adult.
    noCareGroup: people.filter((p) => !p.careGroupId && needsCareGroup(p)).length + leaderAbsentChildren,
    leaderAbsentChildren,
  };
}
