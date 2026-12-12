/**
 * Head-count maths for the trip board and the print page — computed in the app from TRIP_QUERY.
 */
import type { TripGroupT, TripPersonT } from "../../graphql/trips";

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
    const occupants = people.filter((p) => p.vehicleGroupId === vehicle.id);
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
    byClass: [...classMap.values()],
    vehicles: vehicleRows,
    careGroups: careRows,
    noVehicle: people.filter((p) => !p.vehicleGroupId).length,
    noCareGroup: people.filter((p) => !p.careGroupId && (p.kind === "STUDENT" || p.kind === "CHILD")).length,
  };
}
