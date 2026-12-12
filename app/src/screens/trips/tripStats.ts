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
  noCareGroup: number;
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
    const capacity = vehicle.capacity ?? null;
    const careIds = new Set(occupants.map((p) => p.careGroupId).filter((id): id is string => !!id));
    return { vehicle, occupants, seated, lap, capacity, over: capacity !== null && seated > capacity, careGroups: care.filter((g) => careIds.has(g.id)) };
  });

  const careRows: CareRow[] = care.map((group) => {
    const members = people.filter((p) => p.careGroupId === group.id);
    const vIds = new Set(members.map((p) => p.vehicleGroupId).filter((id): id is string => !!id));
    return { group, members, vehicles: vehicles.filter((v) => vIds.has(v.id)) };
  });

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
    noCareGroup: people.filter((p) => !p.careGroupId && !p.withPersonId && (p.kind === "STUDENT" || p.kind === "CHILD")).length,
  };
}
