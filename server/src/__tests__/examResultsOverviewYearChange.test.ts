/** The Results tab after the year change: everybody is still in the class they sat the exam in. Fake data only. */
const OLD = "00000000000000000000c004";
const NEW = "00000000000000000000c105";
const KID = "00000000000000000000aa01";
const mockStudent = { _id: KID, schoolId: "1001", name: "Kid", nameBn: null, classId: NEW, sectionId: "sec-new", active: true };

jest.mock("../modules/exams/models/Exam", () => ({ Exam: { findById: async () => ({ _id: "ex", failRule: "ANY_SUBJECT_F" }) } }));
jest.mock("../modules/exams/models/ExamPaper", () => ({
  ExamPaper: {
    find: async () => [
      { _id: "p1", classId: "00000000000000000000c004", subject: "BAN", components: [{ component: "FINAL", maxMarks: 100 }], tabulatedAt: new Date() },
    ],
  },
}));
jest.mock("../modules/exams/models/ExamMark", () => ({
  ExamMark: { find: async () => [{ studentId: "00000000000000000000aa01", paperId: "p1", component: "FINAL", value: 90, status: "PRESENT" }] },
}));
jest.mock("../modules/foundation/models/Student", () => ({
  Student: {
    find: async (q: { $or: [{ classId: { $in: unknown[] } }, { _id: { $in: unknown[] } }] }) =>
      q.$or[0].classId.$in.map(String).includes(mockStudent.classId) || q.$or[1]._id.$in.map(String).includes(mockStudent._id) ? [mockStudent] : [],
  },
}));
jest.mock("../modules/foundation/models/Section", () => ({ Section: { find: async () => [{ _id: "sec-new", nameBn: "নতুন শাখা" }] } }));
jest.mock("../modules/foundation/models/Class", () => ({
  Class: { find: async () => [{ _id: "00000000000000000000c004", nameBn: "চতুর্থ শ্রেণি", level: 4 }] },
}));
jest.mock("../modules/exams/services/ExamMarkService", () => ({ componentValueOf: (m: { value: number }) => m.value }));
jest.mock("../modules/quran-exam/services/QuranExamService", () => ({ quranExamResults: async () => [] }));

import { buildResultsOverview } from "../modules/exams/services/ExamResultsOverviewService";

test("the old class keeps its student, marks and count; next year's section is not shown", async () => {
  const ov = await buildResultsOverview("0000000000000000000000d1");
  expect(ov.classes).toMatchObject([{ classId: OLD, students: 1 }]);
  expect(ov.students).toMatchObject([{ studentId: KID, classId: OLD, sectionName: null }]);
  expect(ov.students[0].rows[0]).toMatchObject({ subject: "BAN", obtained: 90, letter: "A_PLUS" });
});
