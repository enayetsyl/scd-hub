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
}

export interface SeatPlanSummaryT {
  id: string;
  dateKey: string;
  published: boolean;
  roomCount: number;
  studentCount: number;
  missingInvigilators: number;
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
`;

export const EXAM_SEAT_PLANS = gql<{ examSeatPlans: SeatPlanSummaryT[] }, { examId: string }>`
  query ExamSeatPlans($examId: String!) {
    examSeatPlans(examId: $examId) { id dateKey published roomCount studentCount missingInvigilators }
  }
`;

export const EXAM_SEAT_PLAN = gql<{ examSeatPlan: SeatPlanT }, { id: string }>`
  query ExamSeatPlan($id: String!) { examSeatPlan(id: $id) { ${PLAN_FIELDS} } }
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
