/**
 * Exam centre ("পরীক্ষা কেন্দ্র") operations: one exam day's rooms, and the question-paper hand-out record.
 * The scripts side reuses the room envelope mutations of examSeatPlan.ts.
 */
import { gql } from "urql";
import type { EnvelopeRoomT } from "./examSeatPlan";

export interface CentrePapersOutT {
  count: number;
  byUserId: string;
  byName: string;
  at: string;
  recordedByName: string;
}

export interface CentreRoomT {
  planId: string;
  roomNo: number;
  roomTitle: string;
  dateKey: string;
  start: string;
  end: string;
  papers: { label: string; count: number }[];
  invigilatorUserId: string;
  invigilatorName: string;
  duties: { userId: string; name: string; seat: number }[];
  seated: number;
  absent: number;
  absentNames: string[];
  present: number;
  papersNeeded: number;
  scriptsExpected: number;
  papersOut: CentrePapersOutT | null;
  canAct: boolean;
  chain: EnvelopeRoomT;
}

export interface CentreSetupT {
  routinePublished: boolean;
  routineSittings: number;
  seatPlanDays: number;
  seatPlanPublished: number;
  dutySittings: number;
  sittingsWithoutDuty: number;
}

export interface CentreDayT {
  examId: string;
  dateKey: string;
  days: string[];
  isOffice: boolean;
  readOnly: boolean;
  rooms: CentreRoomT[];
  setup: CentreSetupT | null;
}

const EVENT = `eventId declared counted status fromName toName at note`;
const CHAIN = `
  planId examId dateKey roomNo roomTitle invigilatorUserId invigilatorName total
  counts { label count }
  envelope { ${EVENT} }
  scriptsBack { ${EVENT} }
  unusedBack { ${EVENT} }
  students { studentId name schoolId classLabelBn }
  absentStudentIds
`;
const ROOM = `
  planId roomNo roomTitle dateKey start end
  papers { label count }
  invigilatorUserId invigilatorName
  duties { userId name seat }
  seated absent absentNames present papersNeeded scriptsExpected
  papersOut { count byUserId byName at recordedByName }
  canAct
  chain { ${CHAIN} }
`;

export const EXAM_CENTRE_DAY = gql<{ examCentreDay: CentreDayT }, { examId: string; dateKey?: string | null }>`
  query ExamCentreDay($examId: String!, $dateKey: String) {
    examCentreDay(examId: $examId, dateKey: $dateKey) {
      examId dateKey days isOffice readOnly
      rooms { ${ROOM} }
      setup { routinePublished routineSittings seatPlanDays seatPlanPublished dutySittings sittingsWithoutDuty }
    }
  }
`;

export const RECORD_EXAM_PAPERS_OUT = gql<
  { recordExamPapersOut: CentreRoomT },
  { seatPlanId: string; roomNo: number; count: number; time?: string | null }
>`
  mutation RecordExamPapersOut($seatPlanId: String!, $roomNo: Int!, $count: Int!, $time: String) {
    recordExamPapersOut(seatPlanId: $seatPlanId, roomNo: $roomNo, count: $count, time: $time) { ${ROOM} }
  }
`;
