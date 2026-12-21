/**
 * Pure helpers for the Exam centre ("পরীক্ষা কেন্দ্র", the exam-day area): who sees which tab, the day that opens
 * first, and the two status chips of a room (question papers handed out, scripts collected). No React, no urql —
 * the server tests load this file directly (see examCentre.test.ts).
 */
/**
 * The room fields these helpers read. Declared here, not imported from ../graphql, so the server tests can load
 * this file without pulling urql / app graphql files into the server typecheck (rootDir). `CentreRoomT` (graphql) fits it.
 */
export interface CentreRoomLike {
  start: string;
  end: string;
  seated: number;
  present: number;
  absent: number;
  papersNeeded: number;
  scriptsExpected: number;
  papersOut: { count: number } | null;
  chain: { scriptsBack: { status: string; declared: number; counted: number | null } | null };
}

export type CentreTab = "today" | "papers" | "collect" | "setup";
export const CENTRE_TABS: CentreTab[] = ["today", "papers", "collect", "setup"];

export interface CentreAccess {
  /** May open the area at all. */
  area: boolean;
  /** Office / Principal: may act on every room. */
  office: boolean;
  /** A read-only supervisor: sees every room, no action button anywhere. */
  readOnly: boolean;
  tabs: CentreTab[];
}

/**
 * Owner rulings 20 Dec 2026 (10c, 10d): Principal / Office (`exam_results:assign`) and a supervisor
 * (`exam_results:supervise`, read only) see every room and the Setup tab; a plain teacher (an invigilator,
 * `exam_custody:hand_over`) sees only their own room(s) and no Setup tab.
 */
export function centreAccess(can: (perm: string) => boolean): CentreAccess {
  const office = can("exam_results:assign");
  const readOnly = !office && can("exam_results:supervise");
  const area = office || readOnly || can("exam_custody:hand_over");
  if (!area) return { area: false, office: false, readOnly: false, tabs: [] };
  return { area: true, office, readOnly, tabs: CENTRE_TABS.filter((t) => t !== "setup" || office || readOnly) };
}

export function resolveCentreTab(requested: string | null | undefined, access: CentreAccess): CentreTab {
  return access.tabs.find((t) => t === requested) ?? access.tabs[0] ?? "today";
}

/** The day that opens first: today when it has sittings, else the next day with sittings, else the last one. */
export function defaultCentreDay(days: string[], today: string): string {
  if (days.includes(today)) return today;
  return days.find((d) => d > today) ?? days[days.length - 1] ?? today;
}

export type PapersState = { kind: "none" } | { kind: "ok" } | { kind: "extra"; n: number } | { kind: "short"; n: number };

/** Question papers: not handed out / matches the seats / n extra / n short. */
export function papersState(room: Pick<CentreRoomLike, "papersOut" | "papersNeeded">): PapersState {
  if (!room.papersOut) return { kind: "none" };
  const d = room.papersOut.count - room.papersNeeded;
  return d === 0 ? { kind: "ok" } : d > 0 ? { kind: "extra", n: d } : { kind: "short", n: -d };
}

export type ScriptsState =
  | { kind: "none" }
  /** Handed back by the invigilator; the Office has not counted them yet. */
  | { kind: "waiting"; n: number }
  | { kind: "done" }
  | { kind: "short"; n: number }
  | { kind: "extra"; n: number }
  | { kind: "disputed" };

/** Scripts collected: judged on the Office's own count once there is one, else on what was handed in. */
export function scriptsState(room: Pick<CentreRoomLike, "chain" | "scriptsExpected">): ScriptsState {
  const s = room.chain.scriptsBack;
  if (!s) return { kind: "none" };
  if (s.status === "DISPUTED") return { kind: "disputed" };
  const d = (s.counted ?? s.declared) - room.scriptsExpected;
  if (s.status === "PENDING_ACK") return { kind: "waiting", n: d };
  return d === 0 ? { kind: "done" } : d < 0 ? { kind: "short", n: -d } : { kind: "extra", n: d };
}

/** A room whose scripts are all counted at the Office. */
export const fullyCollected = (room: Pick<CentreRoomLike, "chain" | "scriptsExpected">): boolean => scriptsState(room).kind === "done";

export interface CentreTiles {
  rooms: number;
  seated: number;
  present: number;
  absent: number;
  collected: number;
}

export function centreTiles(rooms: CentreRoomLike[]): CentreTiles {
  return {
    rooms: rooms.length,
    seated: rooms.reduce((a, r) => a + r.seated, 0),
    present: rooms.reduce((a, r) => a + r.present, 0),
    absent: rooms.reduce((a, r) => a + r.absent, 0),
    collected: rooms.filter(fullyCollected).length,
  };
}

/** "10:00–12:00", or "" when the routine has no time for the room. */
export const timeSpan = (r: Pick<CentreRoomLike, "start" | "end">): string => (r.start ? (r.end ? `${r.start}–${r.end}` : r.start) : "");

/** Tab badge counts: rooms still without question papers / without all scripts counted. */
export function centreBadges(rooms: CentreRoomLike[]): { papers: number; collect: number } {
  return { papers: rooms.filter((r) => !r.papersOut).length, collect: rooms.filter((r) => !fullyCollected(r)).length };
}
