/**
 * Exam script scan operations (EF-3, D-#1692) — mirror
 * server/src/modules/exams/resolvers/examScript.ts. Upload is POST /files/examscript.
 */
import { gql } from "urql";

export interface ExamScriptPaperRowT {
  paperId: string;
  examId: string;
  classId: string;
  classLabelBn: string;
  classLevel: number;
  subject: string;
  subjectLabelBn: string;
  examDateKey: string | null;
  archived: boolean;
  rosterCount: number;
  scannedCount: number;
  missingCount: number;
  pendingCount: number;
  pageCount: number;
  complete: boolean;
  releasedCount: number;
  waitingCount: number;
  heldCount: number;
}

export interface ExamScriptPageT {
  fileId: string;
  mime: string;
  originalName: string;
}

export interface ExamScriptStudentT {
  studentId: string;
  name: string;
  nameBn: string | null;
  schoolId: string;
  pages: ExamScriptPageT[];
  missing: boolean;
  missingNote: string | null;
  released: boolean;
  hold: { note: string; at: string } | null;
}

export interface ExamScriptSheetT {
  paper: ExamScriptPaperRowT;
  students: ExamScriptStudentT[];
}

const ROW_FIELDS = `
  paperId examId classId classLabelBn classLevel subject subjectLabelBn examDateKey archived
  rosterCount scannedCount missingCount pendingCount pageCount complete
  releasedCount waitingCount heldCount
`;

const SHEET_FIELDS = `
  paper { ${ROW_FIELDS} }
  students { studentId name nameBn schoolId missing missingNote released hold { note at } pages { fileId mime originalName } }
`;

export const EXAM_SCRIPT_QUEUE = gql<{ examScriptQueue: ExamScriptPaperRowT[] }, { examId: string }>`
  query ExamScriptQueue($examId: String!) {
    examScriptQueue(examId: $examId) { ${ROW_FIELDS} }
  }
`;

export const EXAM_SCRIPT_SHEET = gql<{ examScriptSheet: ExamScriptSheetT }, { paperId: string }>`
  query ExamScriptSheet($paperId: String!) {
    examScriptSheet(paperId: $paperId) { ${SHEET_FIELDS} }
  }
`;

export const ATTACH_EXAM_SCRIPT_PAGES = gql<
  { attachExamScriptPages: ExamScriptSheetT },
  { paperId: string; studentId: string; fileIds: string[] }
>`
  mutation AttachExamScriptPages($paperId: String!, $studentId: String!, $fileIds: [String!]!) {
    attachExamScriptPages(paperId: $paperId, studentId: $studentId, fileIds: $fileIds) { ${SHEET_FIELDS} }
  }
`;

export const REMOVE_EXAM_SCRIPT_PAGE = gql<
  { removeExamScriptPage: ExamScriptSheetT },
  { paperId: string; studentId: string; fileId: string }
>`
  mutation RemoveExamScriptPage($paperId: String!, $studentId: String!, $fileId: String!) {
    removeExamScriptPage(paperId: $paperId, studentId: $studentId, fileId: $fileId) { ${SHEET_FIELDS} }
  }
`;

export const SET_EXAM_SCRIPT_MISSING = gql<
  { setExamScriptMissing: ExamScriptSheetT },
  { paperId: string; studentId: string; missing: boolean; note?: string | null }
>`
  mutation SetExamScriptMissing($paperId: String!, $studentId: String!, $missing: Boolean!, $note: String) {
    setExamScriptMissing(paperId: $paperId, studentId: $studentId, missing: $missing, note: $note) { ${SHEET_FIELDS} }
  }
`;

// ---- showing papers to guardians (server resolvers/examScriptPublish.ts) ----

export interface ExamScriptPublishStateT {
  examId: string;
  resultsPublished: boolean;
  published: boolean;
  publishedAt: string | null;
  showingCount: number;
  readyCount: number;
  newCount: number;
  heldCount: number;
  showingChildren: number;
  publishChildren: number;
  messageChildren: number;
}

export interface GuardianExamScriptT {
  subject: string;
  subjectLabelBn: string;
  pages: Array<{ fileId: string; mime: string }>;
}

const STATE_FIELDS = `
  examId resultsPublished published publishedAt showingCount readyCount newCount heldCount
  showingChildren publishChildren messageChildren
`;

export const EXAM_SCRIPT_PUBLISH_STATE = gql<{ examScriptPublishState: ExamScriptPublishStateT }, { examId: string }>`
  query ExamScriptPublishState($examId: String!) {
    examScriptPublishState(examId: $examId) { ${STATE_FIELDS} }
  }
`;

export const PUBLISH_EXAM_SCRIPTS = gql<{ publishExamScripts: ExamScriptPublishStateT }, { examId: string }>`
  mutation PublishExamScripts($examId: String!) {
    publishExamScripts(examId: $examId) { ${STATE_FIELDS} }
  }
`;

export const UNPUBLISH_EXAM_SCRIPTS = gql<{ unpublishExamScripts: ExamScriptPublishStateT }, { examId: string }>`
  mutation UnpublishExamScripts($examId: String!) {
    unpublishExamScripts(examId: $examId) { ${STATE_FIELDS} }
  }
`;

export const SET_EXAM_SCRIPT_HOLD = gql<
  { setExamScriptHold: ExamScriptSheetT },
  { paperId: string; studentId: string; hold: boolean; note?: string | null }
>`
  mutation SetExamScriptHold($paperId: String!, $studentId: String!, $hold: Boolean!, $note: String) {
    setExamScriptHold(paperId: $paperId, studentId: $studentId, hold: $hold, note: $note) { ${SHEET_FIELDS} }
  }
`;

export const GUARDIAN_EXAM_SCRIPTS = gql<
  { guardianExamScripts: GuardianExamScriptT[] },
  { studentId: string; examId: string }
>`
  query GuardianExamScripts($studentId: String!, $examId: String!) {
    guardianExamScripts(studentId: $studentId, examId: $examId) { subject subjectLabelBn pages { fileId mime } }
  }
`;
