/**
 * Phonics Course (staff) — queries & mutations (step 2 APP only).
 * Server resolver: server/src/modules/staff-course/resolvers/staffCourse.ts
 */
import { gql } from "urql";

export const STAFF_COURSE_CHAPTERS_QUERY = gql`
  query StaffCourseChapters {
    staffCourseChapters {
      key
      order
      titleEn
      titleBn
      brief
      briefBn
      readAt
      quizScore
      quizTotal
    }
  }
`;

export const STAFF_COURSE_CHAPTER_QUERY = gql`
  query StaffCourseChapter($key: String!) {
    staffCourseChapter(key: $key) {
      key
      order
      titleEn
      titleBn
      brief
      briefBn
      sections {
        heading
        blocks {
          p
          list
          check
          tableHead
          tableRows {
            cells
          }
        }
      }
      watch {
        label
        code
        youtubeUrl
        driveUrl
        from
        to
        notice
      }
      quiz {
        q
        options
      }
      openQuestions
      readAt
      quizScore
      quizTotal
    }
  }
`;

export const MARK_STAFF_COURSE_CHAPTER_READ = gql`
  mutation MarkStaffCourseChapterRead($key: String!) {
    markStaffCourseChapterRead(key: $key)
  }
`;

export const SUBMIT_STAFF_COURSE_QUIZ = gql`
  mutation SubmitStaffCourseQuiz($key: String!, $answers: [Int!]!) {
    submitStaffCourseQuiz(key: $key, answers: $answers) {
      score
      total
      results {
        correct
        answer
        why
      }
    }
  }
`;

export const SAVE_STAFF_COURSE_NOTE = gql`
  mutation SaveStaffCourseNote($key: String!, $text: String!) {
    saveStaffCourseNote(key: $key, text: $text)
  }
`;

export type StaffCourseChapterListItem = {
  key: string;
  order: number;
  titleEn: string;
  titleBn: string;
  brief: string[];
  briefBn: string[];
  readAt: string | null;
  quizScore: number | null;
  quizTotal: number | null;
};

export type StaffCourseWatchItem = {
  label: string;
  code: string;
  youtubeUrl: string;
  driveUrl: string;
  from: string;
  to: string;
  notice: string | null;
};

export type StaffCourseTableRow = {
  cells: string[];
};

export type StaffCourseBlock = {
  p: string | null;
  list: string[] | null;
  check: string[] | null;
  tableHead: string[] | null;
  tableRows: StaffCourseTableRow[] | null;
};

export type StaffCourseSection = {
  heading: string;
  blocks: StaffCourseBlock[];
};

export type StaffCourseQuizQuestion = {
  q: string;
  options: string[];
};

export type StaffCourseChapter = {
  key: string;
  order: number;
  titleEn: string;
  titleBn: string;
  brief: string[];
  briefBn: string[];
  sections: StaffCourseSection[];
  watch: StaffCourseWatchItem[];
  quiz: StaffCourseQuizQuestion[];
  openQuestions: string[];
  readAt: string | null;
  quizScore: number | null;
  quizTotal: number | null;
};

export type StaffCourseQuizResultItem = {
  correct: boolean;
  answer: number;
  why: string;
};

export type StaffCourseQuizResult = {
  score: number;
  total: number;
  results: StaffCourseQuizResultItem[];
};

export type StaffCourseChapterData = {
  staffCourseChapter: StaffCourseChapter | null;
};

export type StaffCourseChaptersData = {
  staffCourseChapters: StaffCourseChapterListItem[];
};

export type MarkStaffCourseChapterReadData = {
  markStaffCourseChapterRead: boolean;
};

export type SubmitStaffCourseQuizData = {
  submitStaffCourseQuiz: StaffCourseQuizResult;
};

export type SaveStaffCourseNoteData = {
  saveStaffCourseNote: boolean;
};
