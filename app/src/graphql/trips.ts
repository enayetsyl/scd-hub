/**
 * Trip day mode (picnic planner) — the plan is loaded by a server script; the app
 * shows the plan and enables care-group leaders to count heads at each checkpoint.
 * Trip planner (P2) — Office/Principal create/edit trips, add people, make groups,
 * place everyone, see warnings. GraphQL contract matches server exactly.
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

// --- Trip Planner (P2) types ---
export interface TripCandidateStudentT {
  studentId: string;
  nameBn: string;
  classLabelBn: string;
  gender: "M" | "F";
  onTrip: boolean;
}

export interface TripCandidateStaffT {
  userId: string;
  name: string;
  role: string;
  onTrip: boolean;
}

export interface TripPlanWarningT {
  kind: string;
  messageBn: string;
  groupId: string | null;
  personIds: string[];
}

export interface TripPlanCheckT {
  tripPlanCheck: TripPlanWarningT[];
}

export interface TripCandidateStudentsData {
  tripCandidateStudents: TripCandidateStudentT[];
}

export interface TripCandidateStaffData {
  tripCandidateStaff: TripCandidateStaffT[];
}

export interface CreateTripData {
  createTrip: TripT;
}

export interface UpdateTripData {
  updateTrip: TripT;
}

export interface SetTripCheckpointsData {
  setTripCheckpoints: TripCheckpointT[];
}

export interface DeleteTripData {
  deleteTrip: boolean;
}

export interface UpsertTripGroupData {
  upsertTripGroup: TripGroupT;
}

export interface DeleteTripGroupData {
  deleteTripGroup: boolean;
}

export interface AddTripStudentsData {
  addTripStudents: TripPersonT[];
}

export interface AddTripStaffData {
  addTripStaff: TripPersonT[];
}

export interface AddTripGuestData {
  addTripGuest: TripPersonT;
}

export interface UpdateTripPersonData {
  updateTripPerson: TripPersonT;
}

export interface AssignTripPeopleData {
  assignTripPeople: TripPersonT[];
}

export interface RemoveTripPersonData {
  removeTripPerson: boolean;
}

const TRIP_ROW = `id nameBn dateKey placeBn departAt returnAt status`;
const CHECKPOINT = `key labelBn order`;
const GROUP = `id kind code nameBn leaderName helperNames order memberIds capacity leaderStaffId helperStaffIds`;
const PERSON = `id kind nameBn classLabelBn gender careGroupId gameGroupId vehicleGroupId seatLabelBn withPersonId noteBn absent staffId leftAt leftWithBn`;
const GROUP_COUNT = `groupId groupNameBn leaderName expected present missingNames countedByName at reported`;
const CANDIDATE_STUDENT = `studentId nameBn classLabelBn gender onTrip`;
const CANDIDATE_STAFF = `userId name role onTrip`;
const PLAN_WARNING = `kind messageBn groupId personIds`;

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

// --- Trip Planner (P2) queries ---
export const TRIP_CANDIDATE_STUDENTS_QUERY = gql<TripCandidateStudentsData, { tripId: string }>`
  query TripCandidateStudents($tripId: String!) {
    tripCandidateStudents(tripId: $tripId) { ${CANDIDATE_STUDENT} }
  }
`;

export const TRIP_CANDIDATE_STAFF_QUERY = gql<TripCandidateStaffData, { tripId: string }>`
  query TripCandidateStaff($tripId: String!) {
    tripCandidateStaff(tripId: $tripId) { ${CANDIDATE_STAFF} }
  }
`;

export const TRIP_PLAN_CHECK_QUERY = gql<TripPlanCheckT, { tripId: string }>`
  query TripPlanCheck($tripId: String!) {
    tripPlanCheck(tripId: $tripId) { ${PLAN_WARNING} }
  }
`;

// --- Trip Planner (P2) mutations ---
export const CREATE_TRIP = gql<CreateTripData, { nameBn: string; dateKey: string; placeBn: string; departAt: string | null; returnAt: string | null; copyFromTripId: string | null }>`
  mutation CreateTrip($nameBn: String!, $dateKey: String!, $placeBn: String!, $departAt: String, $returnAt: String, $copyFromTripId: String) {
    createTrip(nameBn: $nameBn, dateKey: $dateKey, placeBn: $placeBn, departAt: $departAt, returnAt: $returnAt, copyFromTripId: $copyFromTripId) { ${TRIP_ROW} }
  }
`;

export const UPDATE_TRIP = gql<UpdateTripData, { tripId: string; nameBn: string; dateKey: string; placeBn: string; departAt: string | null; returnAt: string | null; status: string }>`
  mutation UpdateTrip($tripId: String!, $nameBn: String!, $dateKey: String!, $placeBn: String!, $departAt: String, $returnAt: String, $status: String!) {
    updateTrip(tripId: $tripId, nameBn: $nameBn, dateKey: $dateKey, placeBn: $placeBn, departAt: $departAt, returnAt: $returnAt, status: $status) { ${TRIP_ROW} }
  }
`;

export const SET_TRIP_CHECKPOINTS = gql<SetTripCheckpointsData, { tripId: string; labels: string[]; keys: string[] }>`
  mutation SetTripCheckpoints($tripId: String!, $labels: [String!]!, $keys: [String!]!) {
    setTripCheckpoints(tripId: $tripId, labels: $labels, keys: $keys) { ${CHECKPOINT} }
  }
`;

export const DELETE_TRIP = gql<DeleteTripData, { tripId: string }>`
  mutation DeleteTrip($tripId: String!) {
    deleteTrip(tripId: $tripId)
  }
`;

export const UPSERT_TRIP_GROUP = gql<UpsertTripGroupData, { tripId: string; groupId: string | null; kind: string; nameBn: string; leaderStaffId: string | null; helperStaffIds: string[]; capacity: number | null }>`
  mutation UpsertTripGroup($tripId: String!, $groupId: String, $kind: String!, $nameBn: String!, $leaderStaffId: String, $helperStaffIds: [String!]!, $capacity: Int) {
    upsertTripGroup(tripId: $tripId, groupId: $groupId, kind: $kind, nameBn: $nameBn, leaderStaffId: $leaderStaffId, helperStaffIds: $helperStaffIds, capacity: $capacity) { ${GROUP} }
  }
`;

export const DELETE_TRIP_GROUP = gql<DeleteTripGroupData, { tripId: string; groupId: string }>`
  mutation DeleteTripGroup($tripId: String!, $groupId: String!) {
    deleteTripGroup(tripId: $tripId, groupId: $groupId)
  }
`;

export const ADD_TRIP_STUDENTS = gql<AddTripStudentsData, { tripId: string; studentIds: string[] }>`
  mutation AddTripStudents($tripId: String!, $studentIds: [String!]!) {
    addTripStudents(tripId: $tripId, studentIds: $studentIds) { ${PERSON} }
  }
`;

export const ADD_TRIP_STAFF = gql<AddTripStaffData, { tripId: string; userIds: string[] }>`
  mutation AddTripStaff($tripId: String!, $userIds: [String!]!) {
    addTripStaff(tripId: $tripId, userIds: $userIds) { ${PERSON} }
  }
`;

export const ADD_TRIP_GUEST = gql<AddTripGuestData, { tripId: string; kind: string; nameBn: string; gender: string; classLabelBn: string | null; withPersonId: string | null }>`
  mutation AddTripGuest($tripId: String!, $kind: String!, $nameBn: String!, $gender: String!, $classLabelBn: String, $withPersonId: String) {
    addTripGuest(tripId: $tripId, kind: $kind, nameBn: $nameBn, gender: $gender, classLabelBn: $classLabelBn, withPersonId: $withPersonId) { ${PERSON} }
  }
`;

export const UPDATE_TRIP_PERSON = gql<UpdateTripPersonData, { tripId: string; personId: string; gender: string; careGroupId: string | null; gameGroupId: string | null; vehicleGroupId: string | null; seatLabelBn: string | null; withPersonId: string | null; noteBn: string | null }>`
  mutation UpdateTripPerson($tripId: String!, $personId: String!, $gender: String!, $careGroupId: String, $gameGroupId: String, $vehicleGroupId: String, $seatLabelBn: String, $withPersonId: String, $noteBn: String) {
    updateTripPerson(tripId: $tripId, personId: $personId, gender: $gender, careGroupId: $careGroupId, gameGroupId: $gameGroupId, vehicleGroupId: $vehicleGroupId, seatLabelBn: $seatLabelBn, withPersonId: $withPersonId, noteBn: $noteBn) { ${PERSON} }
  }
`;

export const ASSIGN_TRIP_PEOPLE = gql<AssignTripPeopleData, { tripId: string; personIds: string[]; kind: string; groupId: string | null }>`
  mutation AssignTripPeople($tripId: String!, $personIds: [String!]!, $kind: String!, $groupId: String) {
    assignTripPeople(tripId: $tripId, personIds: $personIds, kind: $kind, groupId: $groupId) { ${PERSON} }
  }
`;

export const REMOVE_TRIP_PERSON = gql<RemoveTripPersonData, { tripId: string; personId: string }>`
  mutation RemoveTripPerson($tripId: String!, $personId: String!) {
    removeTripPerson(tripId: $tripId, personId: $personId)
  }
`;