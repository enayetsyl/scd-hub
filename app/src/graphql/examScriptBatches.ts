/**
 * Exam script batches (MK-2): Office gives a teacher a batch of one paper's scripts; the
 * teacher accepts it with their own count. MK-3: per-question marking, submit, return and receive.
 */
import { gql } from "urql";

export interface ScriptBatchStudentT {
  id: string;
  schoolId: string;
  name: string;
  /** MK-3: this student's first-check mark is saved for the batch (same rule as submit). */
  saved: boolean;
}

export interface ScriptBatchT {
  id: string;
  examId: string;
  paperId: string;
  classId: string | null;
  className: string | null;
  classLevel: number | null;
  subject: string | null;
  round: number;
  teacherUserId: string;
  teacherName: string | null;
  /** ISSUED | ACCEPTED | SUBMITTED | RETURNED | CANCELLED */
  status: string;
  count: number;
  students: ScriptBatchStudentT[];
  issuedAt: string;
  acceptedAt: string | null;
  acceptedCount: number | null;
  submittedAt: string | null;
  returnedAt: string | null;
  cancelReason: string | null;
  /** The issue handover's state: PENDING_ACK | ACKNOWLEDGED | DISPUTED | CANCELLED. */
  custodyStatus: string | null;
  custodyCounted: number | null;
  custodyNote: string | null;
  /** MK-3: students whose first-check mark is saved (or marked absent). */
  savedCount: number;
  /** The return handover's state: PENDING_ACK | ACKNOWLEDGED | DISPUTED; null until the teacher records it. */
  returnCustodyStatus: string | null;
  scriptsBackDeclared: number | null;
  scriptsBackCounted: number | null;
}

const BATCH_FIELDS = `
  id examId paperId classId className classLevel subject round teacherUserId teacherName status count
  students { id schoolId name saved }
  issuedAt acceptedAt acceptedCount submittedAt returnedAt cancelReason
  custodyStatus custodyCounted custodyNote
  savedCount returnCustodyStatus scriptsBackDeclared scriptsBackCounted
`;

export const EXAM_SCRIPT_BATCHES_QUERY = gql<{ examScriptBatches: ScriptBatchT[] }, { paperId: string }>`
  query ExamScriptBatches($paperId: String!) {
    examScriptBatches(paperId: $paperId) { ${BATCH_FIELDS} }
  }
`;

export const MY_EXAM_SCRIPT_BATCHES_QUERY = gql<{ myExamScriptBatches: ScriptBatchT[] }, Record<string, never>>`
  query MyExamScriptBatches {
    myExamScriptBatches { ${BATCH_FIELDS} }
  }
`;

export const CREATE_EXAM_SCRIPT_BATCH = gql<
  { createExamScriptBatch: ScriptBatchT },
  { paperId: string; round: number; teacherUserId: string; studentIds: string[] }
>`
  mutation CreateExamScriptBatch($paperId: String!, $round: Int!, $teacherUserId: String!, $studentIds: [String!]!) {
    createExamScriptBatch(paperId: $paperId, round: $round, teacherUserId: $teacherUserId, studentIds: $studentIds) {
      ${BATCH_FIELDS}
    }
  }
`;

export const ACCEPT_EXAM_SCRIPT_BATCH = gql<
  { acceptExamScriptBatch: ScriptBatchT },
  { batchId: string; countedCount: number; note?: string | null }
>`
  mutation AcceptExamScriptBatch($batchId: String!, $countedCount: Int!, $note: String) {
    acceptExamScriptBatch(batchId: $batchId, countedCount: $countedCount, note: $note) { ${BATCH_FIELDS} }
  }
`;

export const CANCEL_EXAM_SCRIPT_BATCH = gql<
  { cancelExamScriptBatch: ScriptBatchT },
  { batchId: string; reason: string }
>`
  mutation CancelExamScriptBatch($batchId: String!, $reason: String!) {
    cancelExamScriptBatch(batchId: $batchId, reason: $reason) { ${BATCH_FIELDS} }
  }
`;

export const REFRESH_EXAM_PAPER_SCALES = gql<
  { refreshExamPaperScales: { updated: number; unchanged: number; withMarks: number; noQuestionPaper: number } },
  { examId: string }
>`
  mutation RefreshExamPaperScales($examId: String!) {
    refreshExamPaperScales(examId: $examId) { updated unchanged withMarks noQuestionPaper }
  }
`;

export const SUBMIT_EXAM_SCRIPT_BATCH = gql<{ submitExamScriptBatch: ScriptBatchT }, { batchId: string }>`
  mutation SubmitExamScriptBatch($batchId: String!) {
    submitExamScriptBatch(batchId: $batchId) { ${BATCH_FIELDS} }
  }
`;

export const RETURN_EXAM_SCRIPT_BATCH = gql<{ returnExamScriptBatch: ScriptBatchT }, { batchId: string; count: number }>`
  mutation ReturnExamScriptBatch($batchId: String!, $count: Int!) {
    returnExamScriptBatch(batchId: $batchId, count: $count) { ${BATCH_FIELDS} }
  }
`;

export const RECEIVE_EXAM_SCRIPT_BATCH = gql<
  { receiveExamScriptBatch: ScriptBatchT },
  { batchId: string; countedCount: number; note?: string | null }
>`
  mutation ReceiveExamScriptBatch($batchId: String!, $countedCount: Int!, $note: String) {
    receiveExamScriptBatch(batchId: $batchId, countedCount: $countedCount, note: $note) { ${BATCH_FIELDS} }
  }
`;

// --- the marking screen (MK-3) ---------------------------------------------

export interface PaperQuestionT {
  key: string;
  label: string;
  maxMarks: number;
}

export const EXAM_PAPER_QUESTIONS_QUERY = gql<
  { examPaperQuestions: { questions: PaperQuestionT[]; reason: string | null; draftId: string | null } },
  { paperId: string }
>`
  query ExamPaperQuestions($paperId: String!) {
    examPaperQuestions(paperId: $paperId) { questions { key label maxMarks } reason draftId }
  }
`;

export interface SavedMarkT {
  studentId: string;
  component: string;
  status: string;
  rawMark: number | null;
  parts: Array<{ key: string; mark: number }>;
}

export const EXAM_FINAL_MARKS_QUERY = gql<{ examMarks: SavedMarkT[] }, { paperId: string }>`
  query ExamFinalMarks($paperId: String!) {
    examMarks(paperId: $paperId) { studentId component status rawMark parts { key mark } }
  }
`;

/** One student's FINAL mark: PRESENT with per-question parts (or one total), or ABSENT. */
export const ENTER_BATCH_MARK = gql<
  { enterExamMarks: Array<{ id: string }> },
  { paperId: string; studentIds: string[]; statuses: string[]; rawMarks?: number[] | null; partsJson?: string[] | null }
>`
  mutation EnterBatchMark($paperId: String!, $studentIds: [String!]!, $statuses: [String!]!, $rawMarks: [Float!], $partsJson: [String!]) {
    enterExamMarks(paperId: $paperId, studentIds: $studentIds, components: ["FINAL"], statuses: $statuses, rawMarks: $rawMarks, partsJson: $partsJson) { id }
  }
`;
