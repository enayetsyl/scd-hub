/**
 * Exam seat plan operations (EF-1, D-#1690): the day-by-day room and seat plan of an exam,
 * edited by Office/Principal, read by invigilators and (own child only) by families.
 */
import { gql } from "urql";

export interface SeatT {
  /** "" = an empty seat. */
  studentId: string;
  name: string;
  schoolId: string;
  classLabelBn: string;
  gender: string;
  label: string;
}

export interface SeatTableT {
  t: number;
  row: number;
  side: string;
  seats: SeatT[];
}

export interface SeatRoomT {
  no: number;
  title: string;
  /** TABLES | CIRCLE */
  layout: string;
  invigilatorUserId: string;
  invigilatorName: string;
  studentCount: number;
  tables: SeatTableT[];
}

export interface SeatFlagT {
  kind: string;
  roomNo: number;
  label: string;
  a: { t: number; i: number; name: string };
  b: { t: number; i: number; name: string };
}

export interface EnvelopeCountT {
  label: string;
  count: number;
}

export interface SeatCommentT {
  id: string;
  byUserId: string;
  byName: string;
  text: string;
  /** 0 = the whole day. */
  roomNo: number;
  at: string;
  resolved: boolean;
  resolvedAt: string | null;
  resolvedByName: string;
}

export interface SeatPlanT {
  id: string;
  examId: string;
  dateKey: string;
  published: boolean;
  publishedAt: string | null;
  rooms: SeatRoomT[];
  supportBoysUserId: string;
  supportBoysName: string;
  supportGirlsUserId: string;
  supportGirlsName: string;
  envelopes: {
    envelopeCount: number;
    labels: EnvelopeCountT[];
    rooms: { roomNo: number; title: string; total: number; counts: EnvelopeCountT[] }[];
  };
  flags: SeatFlagT[];
  comments: SeatCommentT[];
}

export interface SeatPlanSummaryT {
  id: string;
  dateKey: string;
  published: boolean;
  roomCount: number;
  studentCount: number;
  missingInvigilators: number;
  openCommentCount: number;
}

export interface MySeatDutyT {
  planId: string;
  examId: string;
  examName: string;
  dateKey: string;
  /** ROOM | SUPPORT_BOYS | SUPPORT_GIRLS */
  kind: string;
  roomNo: number;
  roomTitle: string;
  studentCount: number;
}

export interface GuardianSeatT {
  examId: string;
  examName: string;
  dateKey: string;
  roomNo: number;
  roomTitle: string;
  tableNo: number;
  tableSide: string;
  seatNo: number;
}

export interface SeatSearchDayT {
  planId: string;
  dateKey: string;
  roomNo: number;
  roomTitle: string;
  tableNo: number;
  tableSide: string;
  seatNo: number;
  published: boolean;
}

export interface SeatSearchHitT {
  studentId: string;
  name: string;
  schoolId: string;
  classLabelBn: string;
  sectionLabelBn: string;
  days: SeatSearchDayT[];
}

const PLAN_FIELDS = `
  id examId dateKey published publishedAt
  supportBoysUserId supportBoysName supportGirlsUserId supportGirlsName
  rooms {
    no title layout invigilatorUserId invigilatorName studentCount
    tables { t row side seats { studentId name schoolId classLabelBn gender label } }
  }
  envelopes {
    envelopeCount
    labels { label count }
    rooms { roomNo title total counts { label count } }
  }
  flags { kind roomNo label a { t i name } b { t i name } }
  comments { id byUserId byName text roomNo at resolved resolvedAt resolvedByName }
`;

export const EXAM_SEAT_PLANS = gql<{ examSeatPlans: SeatPlanSummaryT[] }, { examId: string }>`
  query ExamSeatPlans($examId: String!) {
    examSeatPlans(examId: $examId) { id dateKey published roomCount studentCount missingInvigilators openCommentCount }
  }
`;

export const EXAM_SEAT_PLAN = gql<{ examSeatPlan: SeatPlanT }, { id: string }>`
  query ExamSeatPlan($id: String!) { examSeatPlan(id: $id) { ${PLAN_FIELDS} } }
`;

export const EXAM_SEAT_SEARCH = gql<{ examSeatSearch: SeatSearchHitT[] }, { examId: string; q: string }>`
  query ExamSeatSearch($examId: String!, $q: String!) {
    examSeatSearch(examId: $examId, q: $q) {
      studentId name schoolId classLabelBn sectionLabelBn
      days { planId dateKey roomNo roomTitle tableNo tableSide seatNo published }
    }
  }
`;

export const EXAM_SEAT_STAFF = gql<{ examSeatStaffCandidates: { userId: string; name: string }[] }>`
  query ExamSeatStaffCandidates { examSeatStaffCandidates { userId name } }
`;

export const MY_EXAM_SEAT_DUTIES = gql<{ myExamSeatDuties: MySeatDutyT[] }>`
  query MyExamSeatDuties {
    myExamSeatDuties { planId examId examName dateKey kind roomNo roomTitle studentCount }
  }
`;

export const GUARDIAN_EXAM_SEATS = gql<{ guardianExamSeats: GuardianSeatT[] }, { studentId: string }>`
  query GuardianExamSeats($studentId: String!) {
    guardianExamSeats(studentId: $studentId) { examId examName dateKey roomNo roomTitle tableNo tableSide seatNo }
  }
`;

export interface SeatPosVars {
  roomNo: number;
  t: number;
  i: number;
}

export const SWAP_EXAM_SEATS = gql<{ swapExamSeats: SeatPlanT }, { planId: string; a: SeatPosVars; b: SeatPosVars }>`
  mutation SwapExamSeats($planId: String!, $a: ExamSeatPosInput!, $b: ExamSeatPosInput!) {
    swapExamSeats(planId: $planId, a: $a, b: $b) { ${PLAN_FIELDS} }
  }
`;

export const SET_EXAM_ROOM_INVIGILATOR = gql<
  { setExamRoomInvigilator: SeatPlanT },
  { planId: string; roomNo: number; userId?: string | null }
>`
  mutation SetExamRoomInvigilator($planId: String!, $roomNo: Int!, $userId: String) {
    setExamRoomInvigilator(planId: $planId, roomNo: $roomNo, userId: $userId) { ${PLAN_FIELDS} }
  }
`;

export const SET_EXAM_SEAT_SUPPORT = gql<
  { setExamSeatSupport: SeatPlanT },
  { planId: string; boysUserId?: string | null; girlsUserId?: string | null }
>`
  mutation SetExamSeatSupport($planId: String!, $boysUserId: String, $girlsUserId: String) {
    setExamSeatSupport(planId: $planId, boysUserId: $boysUserId, girlsUserId: $girlsUserId) { ${PLAN_FIELDS} }
  }
`;

export const PUBLISH_EXAM_SEAT_PLAN = gql<{ publishExamSeatPlan: SeatPlanT }, { planId: string; publish: boolean }>`
  mutation PublishExamSeatPlan($planId: String!, $publish: Boolean!) {
    publishExamSeatPlan(planId: $planId, publish: $publish) { ${PLAN_FIELDS} }
  }
`;

export const RENAME_EXAM_ROOM = gql<
  { renameExamRoom: SeatPlanT },
  { planId: string; roomNo: number; newNo: number; title: string; allDays: boolean }
>`
  mutation RenameExamRoom($planId: String!, $roomNo: Int!, $newNo: Int!, $title: String!, $allDays: Boolean!) {
    renameExamRoom(planId: $planId, roomNo: $roomNo, newNo: $newNo, title: $title, allDays: $allDays) { ${PLAN_FIELDS} }
  }
`;

export const ADD_EXAM_SEAT_PLAN_COMMENT = gql<
  { addExamSeatPlanComment: SeatPlanT },
  { planId: string; text: string; roomNo?: number | null }
>`
  mutation AddExamSeatPlanComment($planId: String!, $text: String!, $roomNo: Int) {
    addExamSeatPlanComment(planId: $planId, text: $text, roomNo: $roomNo) { ${PLAN_FIELDS} }
  }
`;

export const RESOLVE_EXAM_SEAT_PLAN_COMMENT = gql<
  { resolveExamSeatPlanComment: SeatPlanT },
  { planId: string; commentId: string; resolved: boolean }
>`
  mutation ResolveExamSeatPlanComment($planId: String!, $commentId: String!, $resolved: Boolean!) {
    resolveExamSeatPlanComment(planId: $planId, commentId: $commentId, resolved: $resolved) { ${PLAN_FIELDS} }
  }
`;

export interface SeatImportReportT {
  created: number;
  updated: number;
  skippedPublished: string[];
  unmatchedSeats: { dateKey: string; roomNo: number; name: string; cls: string; reason: string }[];
  unmatchedStaff: string[];
}

export const IMPORT_EXAM_SEAT_PLANS = gql<
  { importExamSeatPlans: SeatImportReportT },
  { examId: string; json: string; force?: boolean }
>`
  mutation ImportExamSeatPlans($examId: String!, $json: String!, $force: Boolean) {
    importExamSeatPlans(examId: $examId, json: $json, force: $force) {
      created updated skippedPublished unmatchedStaff
      unmatchedSeats { dateKey roomNo name cls reason }
    }
  }
`;

// --- Room envelope handover ("খাম দিন", 30 Nov 2026) -----------------------------------------

export interface EnvelopeEventT {
  eventId: string;
  declared: number;
  counted: number | null;
  /** PENDING_ACK | ACKNOWLEDGED | DISPUTED */
  status: string;
  fromName: string;
  toName: string;
  at: string;
  note: string;
}

export interface EnvelopeRoomT {
  planId: string;
  examId: string;
  dateKey: string;
  roomNo: number;
  roomTitle: string;
  invigilatorUserId: string;
  invigilatorName: string;
  total: number;
  counts: EnvelopeCountT[];
  envelope: EnvelopeEventT | null;
  scriptsBack: EnvelopeEventT | null;
  unusedBack: EnvelopeEventT | null;
  /** Everyone seated in the room (D-#1709). */
  students: { studentId: string; name: string; schoolId: string; classLabelBn: string }[];
  /** The absentees named when the scripts were handed back. */
  absentStudentIds: string[];
}

const EVENT_FIELDS = `eventId declared counted status fromName toName at note`;
const ROOM_FIELDS = `
  planId examId dateKey roomNo roomTitle invigilatorUserId invigilatorName total
  counts { label count }
  envelope { ${EVENT_FIELDS} }
  scriptsBack { ${EVENT_FIELDS} }
  unusedBack { ${EVENT_FIELDS} }
  students { studentId name schoolId classLabelBn }
  absentStudentIds
`;

export const EXAM_ENVELOPE_STATUS = gql<{ examEnvelopeStatus: EnvelopeRoomT[] }, { seatPlanId: string }>`
  query ExamEnvelopeStatus($seatPlanId: String!) { examEnvelopeStatus(seatPlanId: $seatPlanId) { ${ROOM_FIELDS} } }
`;

export const MY_EXAM_ENVELOPE_STATUS = gql<{ myExamEnvelopeStatus: EnvelopeRoomT[] }>`
  query MyExamEnvelopeStatus { myExamEnvelopeStatus { ${ROOM_FIELDS} } }
`;

export const GIVE_EXAM_ENVELOPE = gql<{ giveExamEnvelope: EnvelopeRoomT }, { seatPlanId: string; roomNo: number }>`
  mutation GiveExamEnvelope($seatPlanId: String!, $roomNo: Int!) {
    giveExamEnvelope(seatPlanId: $seatPlanId, roomNo: $roomNo) { ${ROOM_FIELDS} }
  }
`;

export const RETURN_EXAM_ROOM_SCRIPTS = gql<
  { returnExamRoomScripts: EnvelopeRoomT },
  { seatPlanId: string; roomNo: number; scripts: number; unused: number; absentStudentIds?: string[] }
>`
  mutation ReturnExamRoomScripts($seatPlanId: String!, $roomNo: Int!, $scripts: Int!, $unused: Int!, $absentStudentIds: [String!]) {
    returnExamRoomScripts(seatPlanId: $seatPlanId, roomNo: $roomNo, scripts: $scripts, unused: $unused, absentStudentIds: $absentStudentIds) { ${ROOM_FIELDS} }
  }
`;

export const ACKNOWLEDGE_EXAM_ENVELOPE_RETURN = gql<
  { acknowledgeExamEnvelopeReturn: EnvelopeRoomT },
  { eventId: string; countedCount: number; note?: string | null }
>`
  mutation AcknowledgeExamEnvelopeReturn($eventId: String!, $countedCount: Int!, $note: String) {
    acknowledgeExamEnvelopeReturn(eventId: $eventId, countedCount: $countedCount, note: $note) { ${ROOM_FIELDS} }
  }
`;
