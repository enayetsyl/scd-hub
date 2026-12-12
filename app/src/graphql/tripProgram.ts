/**
 * TripProgram (picnic planner phase P2) — game library, schedule, duties, rounds, equipment, flow.
 * GraphQL documents and TypeScript types matching the server contract EXACTLY.
 */
import { gql } from "urql";

export interface TripGameT {
  id: string;
  nameBn: string;
  rulesBn: string;
  equipment: TripGameItemT[];
  minPlayers: number | null;
  forClassesBn: string | null;
  active: boolean;
}

export interface TripGameItemT {
  itemBn: string;
  qty: number;
}

export interface TripScheduleItemT {
  id: string;
  startAt: string;
  endAt: string | null;
  titleBn: string;
  whoBn: string | null;
  order: number;
}

export interface TripDutyT {
  id: string;
  titleBn: string;
  staffIds: string[];
  staffNames: string[];
  noteBn: string | null;
  order: number;
}

export interface TripRoundCellT {
  gameGroupId: string;
  gameGroupNameBn: string;
  gameId: string | null;
  gameNameBn: string | null;
}

export interface TripRoundT {
  id: string;
  order: number;
  startAt: string;
  endAt: string | null;
  cells: TripRoundCellT[];
}

export interface TripEquipmentItemT {
  id: string;
  itemBn: string;
  qty: number;
  kind: string;
  whoBn: string | null;
  noteBn: string | null;
  packed: boolean;
  order: number;
}

export interface TripFlowStepT {
  round: number;
  fromGroupNameBn: string | null;
  toGroupNameBn: string;
}

export interface TripEquipmentFlowT {
  gameId: string;
  gameNameBn: string;
  steps: TripFlowStepT[];
}

export interface TripProgramT {
  schedule: TripScheduleItemT[];
  duties: TripDutyT[];
  rounds: TripRoundT[];
  equipment: TripEquipmentItemT[];
  flow: TripEquipmentFlowT[];
  myDutyIds: string[];
  canManage: boolean;
}

const GAME_ITEM = `itemBn qty`;
const GAME = `id nameBn rulesBn equipment { ${GAME_ITEM} } minPlayers forClassesBn active`;
const SCHEDULE = `id startAt endAt titleBn whoBn order`;
const DUTY = `id titleBn staffIds staffNames noteBn order`;
const ROUND_CELL = `gameGroupId gameGroupNameBn gameId gameNameBn`;
const ROUND = `id order startAt endAt cells { ${ROUND_CELL} }`;
const EQUIP = `id itemBn qty kind whoBn noteBn packed order`;
const FLOW_STEP = `round fromGroupNameBn toGroupNameBn`;
const FLOW = `gameId gameNameBn steps { ${FLOW_STEP} }`;
const PROGRAM = `schedule { ${SCHEDULE} } duties { ${DUTY} } rounds { ${ROUND} } equipment { ${EQUIP} } flow { ${FLOW} } myDutyIds canManage`;

export const TRIP_PROGRAM_QUERY = gql<{ tripProgram: TripProgramT }, { tripId: string }>`
  query TripProgram($tripId: String!) {
    tripProgram(tripId: $tripId) { ${PROGRAM} }
  }
`;

export const TRIP_GAMES_QUERY = gql<{ tripGames: TripGameT[] }, { activeOnly?: boolean }>`
  query TripGames($activeOnly: Boolean) {
    tripGames(activeOnly: $activeOnly) { ${GAME} }
  }
`;

export const UPSERT_TRIP_GAME = gql<{ upsertTripGame: TripGameT }, { gameId?: string; nameBn: string; rulesBn: string; itemBns: string[]; qtys: number[]; minPlayers?: number; forClassesBn?: string; active: boolean }>`
  mutation UpsertTripGame($gameId: String, $nameBn: String!, $rulesBn: String!, $itemBns: [String!]!, $qtys: [Int!]!, $minPlayers: Int, $forClassesBn: String, $active: Boolean!) {
    upsertTripGame(gameId: $gameId, nameBn: $nameBn, rulesBn: $rulesBn, itemBns: $itemBns, qtys: $qtys, minPlayers: $minPlayers, forClassesBn: $forClassesBn, active: $active) { ${GAME} }
  }
`;

export const SET_TRIP_SCHEDULE = gql<{ setTripSchedule: TripScheduleItemT[] }, { tripId: string; startAts: string[]; endAts: string[]; titleBns: string[]; whoBns: string[] }>`
  mutation SetTripSchedule($tripId: String!, $startAts: [String!]!, $endAts: [String!]!, $titleBns: [String!]!, $whoBns: [String!]!) {
    setTripSchedule(tripId: $tripId, startAts: $startAts, endAts: $endAts, titleBns: $titleBns, whoBns: $whoBns) { ${SCHEDULE} }
  }
`;

export const SET_TRIP_DUTIES = gql<{ setTripDuties: TripDutyT[] }, { tripId: string; titleBns: string[]; staffIdsCsv: string[]; noteBns: string[] }>`
  mutation SetTripDuties($tripId: String!, $titleBns: [String!]!, $staffIdsCsv: [String!]!, $noteBns: [String!]!) {
    setTripDuties(tripId: $tripId, titleBns: $titleBns, staffIdsCsv: $staffIdsCsv, noteBns: $noteBns) { ${DUTY} }
  }
`;

export const SET_TRIP_ROUNDS = gql<{ setTripRounds: TripRoundT[] }, { tripId: string; startAts: string[]; endAts: string[]; gameGroupIds: string[]; gameIdsByRound: string[] }>`
  mutation SetTripRounds($tripId: String!, $startAts: [String!]!, $endAts: [String!]!, $gameGroupIds: [String!]!, $gameIdsByRound: [String!]!) {
    setTripRounds(tripId: $tripId, startAts: $startAts, endAts: $endAts, gameGroupIds: $gameGroupIds, gameIdsByRound: $gameIdsByRound) { ${ROUND} }
  }
`;

export const AUTO_TRIP_ROTATION = gql<{ autoTripRotation: TripRoundT[] }, { tripId: string; gameIds: string[]; startAt: string; minutesPerRound: number }>`
  mutation AutoTripRotation($tripId: String!, $gameIds: [String!]!, $startAt: String!, $minutesPerRound: Int!) {
    autoTripRotation(tripId: $tripId, gameIds: $gameIds, startAt: $startAt, minutesPerRound: $minutesPerRound) { ${ROUND} }
  }
`;

export const SET_TRIP_EQUIPMENT = gql<{ setTripEquipment: TripEquipmentItemT[] }, { tripId: string; itemBns: string[]; qtys: number[]; kinds: string[]; whoBns: string[]; noteBns: string[]; packeds: boolean[] }>`
  mutation SetTripEquipment($tripId: String!, $itemBns: [String!]!, $qtys: [Int!]!, $kinds: [String!]!, $whoBns: [String!]!, $noteBns: [String!]!, $packeds: [Boolean!]!) {
    setTripEquipment(tripId: $tripId, itemBns: $itemBns, qtys: $qtys, kinds: $kinds, whoBns: $whoBns, noteBns: $noteBns, packeds: $packeds) { ${EQUIP} }
  }
`;

export const BUILD_TRIP_EQUIPMENT_FROM_GAMES = gql<{ buildTripEquipmentFromGames: TripEquipmentItemT[] }, { tripId: string }>`
  mutation BuildTripEquipmentFromGames($tripId: String!) {
    buildTripEquipmentFromGames(tripId: $tripId) { ${EQUIP} }
  }
`;

export const SET_TRIP_EQUIPMENT_PACKED = gql<{ setTripEquipmentPacked: TripEquipmentItemT }, { tripId: string; itemId: string; packed: boolean }>`
  mutation SetTripEquipmentPacked($tripId: String!, $itemId: String!, $packed: Boolean!) {
    setTripEquipmentPacked(tripId: $tripId, itemId: $itemId, packed: $packed) { ${EQUIP} }
  }
`;
export interface TripCandidateStaffT {
  userId: string;
  name: string;
  role: string;
  onTrip: boolean;
}

/** Planner query (trip:manage) — the staff the duties picker offers. */
export const TRIP_CANDIDATE_STAFF_QUERY = gql<{ tripCandidateStaff: TripCandidateStaffT[] }, { tripId: string }>`
  query TripCandidateStaff($tripId: String!) {
    tripCandidateStaff(tripId: $tripId) { userId name role onTrip }
  }
`;
