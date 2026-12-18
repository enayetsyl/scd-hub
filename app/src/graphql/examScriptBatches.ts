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
  /** Set when this batch is one class of a multi-class handover. */
  groupId: string | null;
}

const BATCH_FIELDS = `
  id examId paperId classId className classLevel subject round teacherUserId teacherName status count
  students { id schoolId name saved }
  issuedAt acceptedAt acceptedCount submittedAt returnedAt cancelReason
  custodyStatus custodyCounted custodyNote
  savedCount returnCustodyStatus scriptsBackDeclared scriptsBackCounted groupId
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

export const FORCE_SUBMIT_EXAM_SCRIPT_BATCH = gql<
  { forceSubmitExamScriptBatch: ScriptBatchT },
  { batchId: string; reason: string; leaveUnsaved?: boolean | null }
>`
  mutation ForceSubmitExamScriptBatch($batchId: String!, $reason: String!, $leaveUnsaved: Boolean) {
    forceSubmitExamScriptBatch(batchId: $batchId, reason: $reason, leaveUnsaved: $leaveUnsaved) { ${BATCH_FIELDS} }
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

// --- multi-class handover (one handover across classes) ---------------------

export interface SubjectRosterStudentT {
  id: string;
  schoolId: string;
  name: string;
  paperId: string;
  classId: string;
  className: string;
  classLevel: number;
  bookCode: string | null;
  bookLabel: string | null;
  takenRounds: number[];
  doneRounds: number[];
  checkerIds: string[];
}

export const EXAM_SUBJECT_ROSTER_QUERY = gql<
  { examSubjectRoster: SubjectRosterStudentT[] },
  { examId: string; subject: string }
>`
  query ExamSubjectRoster($examId: String!, $subject: String!) {
    examSubjectRoster(examId: $examId, subject: $subject) {
      id schoolId name paperId classId className classLevel bookCode bookLabel takenRounds doneRounds checkerIds
    }
  }
`;

export const EXAM_SCRIPT_BATCH_GROUPS_QUERY = gql<{ examScriptBatchGroups: ScriptBatchT[] }, { examId: string }>`
  query ExamScriptBatchGroups($examId: String!) {
    examScriptBatchGroups(examId: $examId) { ${BATCH_FIELDS} }
  }
`;

export const CREATE_EXAM_SCRIPT_BATCH_GROUP = gql<
  { createExamScriptBatchGroup: ScriptBatchT[] },
  { examId: string; subject: string; round: number; teacherUserId: string; studentIds: string[] }
>`
  mutation CreateExamScriptBatchGroup($examId: String!, $subject: String!, $round: Int!, $teacherUserId: String!, $studentIds: [String!]!) {
    createExamScriptBatchGroup(examId: $examId, subject: $subject, round: $round, teacherUserId: $teacherUserId, studentIds: $studentIds) { ${BATCH_FIELDS} }
  }
`;

export const ACCEPT_EXAM_SCRIPT_BATCH_GROUP = gql<
  { acceptExamScriptBatchGroup: ScriptBatchT[] },
  { groupId: string; countedCount: number }
>`
  mutation AcceptExamScriptBatchGroup($groupId: String!, $countedCount: Int!) {
    acceptExamScriptBatchGroup(groupId: $groupId, countedCount: $countedCount) { ${BATCH_FIELDS} }
  }
`;

export const SUBMIT_EXAM_SCRIPT_BATCH_GROUP = gql<{ submitExamScriptBatchGroup: ScriptBatchT[] }, { groupId: string }>`
  mutation SubmitExamScriptBatchGroup($groupId: String!) {
    submitExamScriptBatchGroup(groupId: $groupId) { ${BATCH_FIELDS} }
  }
`;

export const RETURN_EXAM_SCRIPT_BATCH_GROUP = gql<
  { returnExamScriptBatchGroup: ScriptBatchT[] },
  { groupId: string; count: number }
>`
  mutation ReturnExamScriptBatchGroup($groupId: String!, $count: Int!) {
    returnExamScriptBatchGroup(groupId: $groupId, count: $count) { ${BATCH_FIELDS} }
  }
`;

export const RECEIVE_EXAM_SCRIPT_BATCH_GROUP = gql<
  { receiveExamScriptBatchGroup: ScriptBatchT[] },
  { groupId: string; countedCount: number }
>`
  mutation ReceiveExamScriptBatchGroup($groupId: String!, $countedCount: Int!) {
    receiveExamScriptBatchGroup(groupId: $groupId, countedCount: $countedCount) { ${BATCH_FIELDS} }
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

/** MK-6: one student's own list (an ARABIC paper — their Arabic group's scheme; `reason` PER_STUDENT on the paper-level query). */
export interface StudentQuestionListT {
  studentId: string;
  questions: PaperQuestionT[];
  reason: string | null;
  bookLabel: string | null;
  listTotal: number | null;
}

export const EXAM_QUESTIONS_BY_STUDENT_QUERY = gql<
  { examQuestionsByStudent: StudentQuestionListT[] },
  { paperId: string; studentIds: string[] }
>`
  query ExamQuestionsByStudent($paperId: String!, $studentIds: [String!]!) {
    examQuestionsByStudent(paperId: $paperId, studentIds: $studentIds) { studentId questions { key label maxMarks } reason bookLabel listTotal }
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

// --- the 2nd / 3rd check (MK-4) ---------------------------------------------

export interface CheckItemT {
  key: string;
  ok: boolean;
  /** The checker's number for a ✗ (whole or half). */
  mark: number | null;
}
export interface CheckT {
  round: number;
  absentOk: boolean | null;
  items: CheckItemT[];
}
export interface CheckTargetT {
  key: string;
  label: string;
  maxMarks: number;
}
export interface CheckStudentT {
  studentId: string;
  schoolId: string;
  name: string;
  /** The first check's status; null when it has no mark. */
  status: string | null;
  rawMark: number | null;
  figures: Array<{ key: string; mark: number }>;
  /** MK-6: this student's own questions (Arabic group scheme); null = the sheet's targets. */
  targets: CheckTargetT[] | null;
  bookLabel: string | null;
  listReason: string | null;
  listTotal: number | null;
  earlier: CheckT[];
  mine: CheckT | null;
}
export interface CheckSheetT {
  batchId: string;
  round: number;
  paperId: string;
  totalBox: boolean;
  reason: string | null;
  fullMarks: number;
  targets: CheckTargetT[];
  students: CheckStudentT[];
}

const CHECK_FIELDS = `round absentOk items { key ok mark }`;

export const EXAM_SCRIPT_CHECK_SHEET_QUERY = gql<{ examScriptCheckSheet: CheckSheetT }, { batchId: string }>`
  query ExamScriptCheckSheet($batchId: String!) {
    examScriptCheckSheet(batchId: $batchId) {
      batchId round paperId totalBox reason fullMarks
      targets { key label maxMarks }
      students {
        studentId schoolId name status rawMark
        figures { key mark }
        targets { key label maxMarks }
        bookLabel listReason listTotal
        earlier { ${CHECK_FIELDS} }
        mine { ${CHECK_FIELDS} }
      }
    }
  }
`;

export const SAVE_EXAM_SCRIPT_CHECK = gql<
  { saveExamScriptCheck: boolean },
  { batchId: string; studentId: string; absentOk?: boolean | null; itemsJson: string }
>`
  mutation SaveExamScriptCheck($batchId: String!, $studentId: String!, $absentOk: Boolean, $itemsJson: String!) {
    saveExamScriptCheck(batchId: $batchId, studentId: $studentId, absentOk: $absentOk, itemsJson: $itemsJson)
  }
`;

export interface CheckDifferenceT {
  studentId: string;
  schoolId: string;
  name: string;
  /** A question key, `__total`, or `__absent`. */
  key: string;
  label: string;
  maxMarks: number | null;
  firstMark: number | null;
  /** The figure that stands now (latest decision, else the first check). */
  standingMark: number | null;
  /** Rounds whose check agreed (a tick) on this question. */
  agreeRounds: number[];
  /** Closed without a mark. */
  dismissed: boolean;
  checks: Array<{ round: number; mark: number | null }>;
  decidedMark: number | null;
  decidedAt: string | null;
  keptAbsent: boolean;
  open: boolean;
}

export const EXAM_CHECK_DIFFERENCES_QUERY = gql<{ examCheckDifferences: CheckDifferenceT[] }, { paperId: string }>`
  query ExamCheckDifferences($paperId: String!) {
    examCheckDifferences(paperId: $paperId) {
      studentId schoolId name key label maxMarks firstMark standingMark agreeRounds dismissed
      checks { round mark }
      decidedMark decidedAt keptAbsent open
    }
  }
`;

export const DECIDE_EXAM_CHECK_DIFFERENCE = gql<
  { decideExamCheckDifference: boolean },
  { paperId: string; studentId: string; key: string; mark?: number | null; present?: boolean | null; note?: string | null; dismiss?: boolean | null }
>`
  mutation DecideExamCheckDifference($paperId: String!, $studentId: String!, $key: String!, $mark: Float, $present: Boolean, $note: String, $dismiss: Boolean) {
    decideExamCheckDifference(paperId: $paperId, studentId: $studentId, key: $key, mark: $mark, present: $present, note: $note, dismiss: $dismiss)
  }
`;

// ---------------------------------------------------------------------------
// MK-5: the Office board "খাতা দেখার অবস্থা" — one query for the whole exam.
// ---------------------------------------------------------------------------

export interface ScriptBoardRoundT {
  round: number;
  assigned: number;
  accepted: number;
  saved: number;
  handedIn: number;
  scriptsBack: number;
  notGivenOut: number;
}

export interface ScriptBoardRowT {
  paperId: string;
  classId: string;
  className: string | null;
  classLevel: number | null;
  subject: string;
  students: number;
  rounds: ScriptBoardRoundT[];
  openDifferences: number;
  custodyOk: boolean;
  custodyIssues: number;
  tabulated: boolean;
  readyToTabulate: boolean;
  workLeft: boolean;
  nextRound: number | null;
  phase: string;
  phaseSince: string | null;
  blockedReason: string | null;
  batches: ScriptBoardBatchT[];
}

export interface ScriptBoardBatchT {
  batchId: string;
  round: number;
  teacherUserId: string;
  teacherName: string | null;
  students: number;
  saved: number;
  status: string;
  stage: string;
  left: string | null;
  returnRecorded: boolean;
  issuedAt: string;
  daysHeld: number;
}

export interface ScriptTeacherBatchT extends ScriptBoardBatchT {
  paperId: string;
  classId: string;
  className: string | null;
  classLevel: number | null;
  subject: string;
}

export interface ScriptTeacherLoadT {
  teacherUserId: string;
  teacherName: string | null;
  open: ScriptTeacherBatchT[];
  atOffice: ScriptTeacherBatchT[];
  done: ScriptTeacherBatchT[];
  leftCounts: { left: string; count: number }[];
}

export const EXAM_SCRIPT_BOARD_QUERY = gql<{ examScriptBoard: ScriptBoardRowT[] }, { examId: string }>`
  query ExamScriptBoard($examId: String!) {
    examScriptBoard(examId: $examId) {
      paperId classId className classLevel subject students
      rounds { round assigned accepted saved handedIn scriptsBack notGivenOut }
      openDifferences custodyOk custodyIssues tabulated readyToTabulate workLeft nextRound
      phase phaseSince blockedReason
      batches { batchId round teacherUserId teacherName students saved status stage left returnRecorded issuedAt daysHeld }
    }
  }
`;

const TEACHER_BATCH_FIELDS = `batchId paperId classId className classLevel subject round students saved status stage left returnRecorded issuedAt daysHeld`;

export const EXAM_SCRIPTS_BY_TEACHER_QUERY = gql<{ examScriptsByTeacher: ScriptTeacherLoadT[] }, { examId: string }>`
  query ExamScriptsByTeacher($examId: String!) {
    examScriptsByTeacher(examId: $examId) {
      teacherUserId teacherName
      open { ${TEACHER_BATCH_FIELDS} }
      atOffice { ${TEACHER_BATCH_FIELDS} }
      done { ${TEACHER_BATCH_FIELDS} }
      leftCounts { left count }
    }
  }
`;

export const REMIND_EXAM_SCRIPT_BATCH = gql<{ remindExamScriptBatch: boolean }, { batchId: string }>`
  mutation RemindExamScriptBatch($batchId: String!) {
    remindExamScriptBatch(batchId: $batchId)
  }
`;
