/** GraphQL for the Checks tab of খাতা দেখা ও নম্বর (exam UX job D). */
import { gql } from "urql";
import type { MismatchRow } from "../lib/examChecksTab";

export const EXAM_CHECK_DIFFERENCES_FOR_EXAM_QUERY = gql<{ examCheckDifferencesForExam: MismatchRow[] }, { examId: string }>`
  query ExamCheckDifferencesForExam($examId: String!) {
    examCheckDifferencesForExam(examId: $examId) {
      paperId classId className classLevel subject
      difference {
        studentId schoolId name key label maxMarks firstMark standingMark agreeRounds dismissed
        checks { round mark byName }
        firstByName decidedMark decidedAt decidedByName keptAbsent open
      }
    }
  }
`;
