/**
 * Trip day mode (picnic planner, phase "day") — D-#1680
 * The plan is loaded by a server script; the app shows the plan and enables
 * care-group leaders to count heads at each checkpoint.
 */
import { gql } from "urql";

export interface TripT {
  id: string;
  nameBn: string;
  dateKey: string;
  placeBn: string;
  departAt: string | null;
  returnAt: string | null;
  status: string;
}

export interface TripCheckpointT {
  key: string;
  labelBn: string;
  order: number;
}

export interface TripGroupT {
  id: string;
  kind: string;
  code: string;
  nameBn: string;
  leaderName: string | null;
  helperNames: string[];
  order: number;
  memberIds: string[];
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
}

export interface TripDetailT {
  trip: TripT;
  checkpoints: TripCheckpointT[];
  groups: TripGroupT[];
  people: TripPersonT[];
  myGroupIds: string[];
  countGroupIds: string[];
  canManage: boolean;
  myPersonId: string | null;
}

export interface TripGroupCountT {
  groupId: string;
  groupNameBn: string;
  leaderName: string | null;
  expected: number;
  present: number | null;
  missingNames: string[];
  countedByName: string | null;
  at: string | null;
  reported: boolean;
}

const TRIP_ROW = `id nameBn dateKey placeBn departAt returnAt status`;
const CHECKPOINT = `key labelBn order`;
const GROUP = `id kind code nameBn leaderName helperNames order memberIds`;
const PERSON = `id kind nameBn classLabelBn gender careGroupId gameGroupId vehicleGroupId seatLabelBn withPersonId noteBn absent`;
const GROUP_COUNT = `groupId groupNameBn leaderName expected present missingNames countedByName at reported`;

export const TRIPS_QUERY = gql<{ trips: TripT[] }>`
  query Trips { trips { ${TRIP_ROW} } }
`;

export const TRIP_QUERY = gql<{ trip: TripDetailT }, { id: string }>`
  query Trip($id: String!) {
    trip(id: $id) {
      trip { ${TRIP_ROW} }
      checkpoints { ${CHECKPOINT} }
      groups { ${GROUP} }
      people { ${PERSON} }
      myGroupIds
      countGroupIds
      canManage
      myPersonId
    }
  }
`;

export const TRIP_COUNT_STATUS_QUERY = gql<{ tripCountStatus: TripGroupCountT[] }, { tripId: string; checkpointKey: string }>`
  query TripCountStatus($tripId: String!, $checkpointKey: String!) {
    tripCountStatus(tripId: $tripId, checkpointKey: $checkpointKey) { ${GROUP_COUNT} }
  }
`;

export const SUBMIT_TRIP_HEAD_COUNT = gql<
  { submitTripHeadCount: TripGroupCountT },
  { tripId: string; groupId: string; checkpointKey: string; missingPersonIds: string[] }
>`
  mutation SubmitTripHeadCount($tripId: String!, $groupId: String!, $checkpointKey: String!, $missingPersonIds: [String!]!) {
    submitTripHeadCount(tripId: $tripId, groupId: $groupId, checkpointKey: $checkpointKey, missingPersonIds: $missingPersonIds) { ${GROUP_COUNT} }
  }
`;

export const SET_TRIP_PERSON_ABSENT = gql<
  { setTripPersonAbsent: TripPersonT },
  { tripId: string; personId: string; absent: boolean }
>`
  mutation SetTripPersonAbsent($tripId: String!, $personId: String!, $absent: Boolean!) {
    setTripPersonAbsent(tripId: $tripId, personId: $personId, absent: $absent) { ${PERSON} }
  }
`;