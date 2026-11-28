/**
 * Exam paper setup + duties operations (EF-2, D-#1691): papers from the routine, the
 * checker/rechecker staff picker, the recheck mode, and the rechecker's "matches" confirm.
 * (ASSIGN_EXAM_DUTY / REVOKE_EXAM_DUTY / EXAM_ASSIGNMENTS_QUERY stay in operations.ts.)
 */
import { gql } from "urql";

export interface ExamPapersSetupResultT {
  created: number;
  kept: number;
  skipped: number;
}

export const SETUP_EXAM_PAPERS_FROM_ROUTINE = gql<
  { setupExamPapersFromRoutine: ExamPapersSetupResultT },
  { examId: string }
>`
  mutation SetupExamPapersFromRoutine($examId: String!) {
    setupExamPapersFromRoutine(examId: $examId) { created kept skipped }
  }
`;

export const SET_EXAM_RECHECK_MODE = gql<
  { setExamRecheckMode: { id: string; recheckMode: string | null } },
  { examId: string; mode: string }
>`
  mutation SetExamRecheckMode($examId: String!, $mode: String!) {
    setExamRecheckMode(examId: $examId, mode: $mode) { id recheckMode }
  }
`;

export const EXAM_DUTY_STAFF_CANDIDATES = gql<{ examDutyStaffCandidates: { userId: string; name: string }[] }>`
  query ExamDutyStaffCandidates { examDutyStaffCandidates { userId name } }
`;

export const EXAM_RECHECK_MODE_FOR_PAPER = gql<{ examRecheckModeForPaper: string }, { paperId: string }>`
  query ExamRecheckModeForPaper($paperId: String!) { examRecheckModeForPaper(paperId: $paperId) }
`;

export const CONFIRM_EXAM_RECHECK_MATCHES = gql<
  { confirmExamRecheckMatches: number },
  { paperId: string; studentIds: string[]; components: string[] }
>`
  mutation ConfirmExamRecheckMatches($paperId: String!, $studentIds: [String!]!, $components: [String!]!) {
    confirmExamRecheckMatches(paperId: $paperId, studentIds: $studentIds, components: $components)
  }
`;
