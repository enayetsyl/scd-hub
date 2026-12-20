/**
 * Exam UX job E: the Results tab's one-call read (server `examResultsOverview`, Principal / Office only).
 */
import { gql } from "urql";

export interface OverviewCellT {
  component: string;
  value: number | null;
  absent: boolean;
}

export interface OverviewRowT {
  paperId: string;
  subject: string;
  cells: OverviewCellT[];
  obtained: number;
  fullMarks: number;
  percent: number;
  point: number;
  letter: string;
  highest: number | null;
}

export interface OverviewTotalsT {
  totalObtained: number;
  totalFullMarks: number;
  gpa: number;
  letter: string;
  failedBySubject: boolean;
  failedSubjects: string[];
}

export interface OverviewQuranT {
  fullMarks: number;
  mark: number | null;
  absent: boolean;
  letter: string | null;
  waiting: boolean;
}

export interface OverviewStudentT {
  studentId: string;
  schoolId: string;
  name: string;
  nameBn: string | null;
  classId: string;
  sectionName: string | null;
  rows: OverviewRowT[];
  totals: OverviewTotalsT;
  quran: OverviewQuranT | null;
}

export interface OverviewPaperT {
  paperId: string;
  classId: string;
  subject: string;
  tabulated: boolean;
  hasVerbal: boolean;
  verbalExpected: number;
  verbalIn: number;
}

export interface OverviewClassT {
  classId: string;
  nameBn: string;
  level: number;
  students: number;
  verbalExpected: number;
  verbalIn: number;
}

export interface ResultsOverviewT {
  examId: string;
  publishedAt: string | null;
  classes: OverviewClassT[];
  papers: OverviewPaperT[];
  students: OverviewStudentT[];
}

export const EXAM_RESULTS_OVERVIEW_QUERY = gql<{ examResultsOverview: ResultsOverviewT }, { examId: string }>`
  query ExamResultsOverview($examId: String!) {
    examResultsOverview(examId: $examId) {
      examId publishedAt
      classes { classId nameBn level students verbalExpected verbalIn }
      papers { paperId classId subject tabulated hasVerbal verbalExpected verbalIn }
      students {
        studentId schoolId name nameBn classId sectionName
        rows {
          paperId subject obtained fullMarks percent point letter highest
          cells { component value absent }
        }
        totals { totalObtained totalFullMarks gpa letter failedBySubject failedSubjects }
        quran { fullMarks mark absent letter waiting }
      }
    }
  }
`;
