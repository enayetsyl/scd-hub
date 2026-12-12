/**
 * Trip day changes (owner, 12 Dec 2026) — move children between care groups / vehicles, hand a group to
 * another teacher, put care groups in one vehicle, mark a child as left part-way, and the change log.
 * Matches server/src/modules/trips/resolvers/day.ts exactly. A person comes back in the same shape as TRIP_QUERY.
 */
import { gql } from "urql";
import type { TripPersonT } from "./trips";

export interface TripDayChangeT {
  at: string;
  byName: string;
  summaryBn: string;
}

const PERSON = `id kind nameBn classLabelBn gender careGroupId gameGroupId vehicleGroupId seatLabelBn withPersonId noteBn absent staffId leftAt leftWithBn`;

export const TRIP_DAY_CHANGES_QUERY = gql<{ tripDayChanges: TripDayChangeT[] }, { tripId: string }>`
  query TripDayChanges($tripId: String!) {
    tripDayChanges(tripId: $tripId) { at byName summaryBn }
  }
`;

export const MOVE_TRIP_PEOPLE = gql<
  { moveTripPeople: TripPersonT[] },
  { tripId: string; personIds: string[]; toCareGroupId: string | null; toVehicleGroupId: string | null }
>`
  mutation MoveTripPeople($tripId: String!, $personIds: [String!]!, $toCareGroupId: String, $toVehicleGroupId: String) {
    moveTripPeople(tripId: $tripId, personIds: $personIds, toCareGroupId: $toCareGroupId, toVehicleGroupId: $toVehicleGroupId) { ${PERSON} }
  }
`;

export const HAND_OVER_TRIP_GROUP = gql<{ handOverTripGroup: boolean }, { tripId: string; groupId: string; newLeaderStaffId: string }>`
  mutation HandOverTripGroup($tripId: String!, $groupId: String!, $newLeaderStaffId: String!) {
    handOverTripGroup(tripId: $tripId, groupId: $groupId, newLeaderStaffId: $newLeaderStaffId)
  }
`;

export const MOVE_TRIP_GROUPS_TO_VEHICLE = gql<
  { moveTripGroupsToVehicle: number },
  { tripId: string; careGroupIds: string[]; vehicleGroupId: string }
>`
  mutation MoveTripGroupsToVehicle($tripId: String!, $careGroupIds: [String!]!, $vehicleGroupId: String!) {
    moveTripGroupsToVehicle(tripId: $tripId, careGroupIds: $careGroupIds, vehicleGroupId: $vehicleGroupId)
  }
`;

export const SET_TRIP_PERSON_LEFT = gql<
  { setTripPersonLeft: TripPersonT },
  { tripId: string; personId: string; left: boolean; leftWithBn: string | null }
>`
  mutation SetTripPersonLeft($tripId: String!, $personId: String!, $left: Boolean!, $leftWithBn: String) {
    setTripPersonLeft(tripId: $tripId, personId: $personId, left: $left, leftWithBn: $leftWithBn) { ${PERSON} }
  }
`;
