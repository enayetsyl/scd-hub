/** Exam UX job E: the examResultsOverview helpers and the gate (Principal / Office only). Fake data only. */
import { quranOf, verbalCounts } from "../modules/exams/services/ExamResultsOverviewService";
import { assertResultsOverviewReader } from "../modules/exams/resolvers/examResultsOverview";
import { DEFAULT_GRADE_SCALE } from "@scd/shared";
import type { GradeBandLike } from "../modules/exams/reportCardMath";

const scale = [...DEFAULT_GRADE_SCALE] as unknown as GradeBandLike[];
const ctx = (role: string, ...granted: string[]) => ({ auth: { userId: "u", role, grantedPermissions: granted } }) as never;

describe("quranOf (Quran exam column, Class 1–5)", () => {
  test("no sittings → no column value", () => {
    expect(quranOf(undefined, scale)).toBeNull();
    expect(quranOf({ mark: null, fullMarks: 50, absent: false, sittings: 0 }, scale)).toBeNull();
  });
  test("done: mark and letter on the exam's scale", () => {
    expect(quranOf({ mark: 45, fullMarks: 50, absent: false, sittings: 1 }, scale)).toMatchObject({ mark: 45, letter: "A_PLUS", waiting: false });
    expect(quranOf({ mark: 10, fullMarks: 50, absent: false, sittings: 1 }, scale)).toMatchObject({ letter: "F" });
  });
  test("a sitting still to come is waiting; an absent child is absent, not waiting", () => {
    expect(quranOf({ mark: null, fullMarks: 50, absent: false, sittings: 2 }, scale)).toMatchObject({ mark: null, letter: null, waiting: true });
    expect(quranOf({ mark: null, fullMarks: 50, absent: true, sittings: 1 }, scale)).toMatchObject({ absent: true, waiting: false });
  });
});

describe("verbalCounts (verbal marks in / waiting)", () => {
  test("counts a value or an absence as in; only the roster counts", () => {
    const r = verbalCounts(["a", "b", "c"], [
      { studentId: "a", status: "PRESENT", rawMark: 8 },
      { studentId: "b", status: "ABSENT" },
      { studentId: "c", status: "PRESENT", rawMark: null },
      { studentId: "zz", status: "PRESENT", rawMark: 9 },
    ]);
    expect(r).toEqual({ expected: 3, in: 2 });
  });
  test("a resolved figure wins", () => {
    expect(verbalCounts(["a"], [{ studentId: "a", status: "PRESENT", rawMark: null, resolvedStatus: "PRESENT", resolvedRawMark: 5 }])).toEqual({ expected: 1, in: 1 });
  });
});

describe("gate", () => {
  test("Principal and Office may read", () => {
    expect(() => assertResultsOverviewReader(ctx("PRINCIPAL"))).not.toThrow();
    expect(() => assertResultsOverviewReader(ctx("OFFICE"))).not.toThrow();
  });
  test("a plain teacher, and a teacher granted only supervise / view / enter marks, may not", () => {
    expect(() => assertResultsOverviewReader(ctx("TEACHER"))).toThrow();
    for (const p of ["exam_results:view", "exam_results:supervise", "exam_results:enter_marks"]) {
      expect(() => assertResultsOverviewReader(ctx("TEACHER", p))).toThrow();
    }
  });
  test("no login → refused", () => {
    expect(() => assertResultsOverviewReader({ auth: null } as never)).toThrow();
  });
});
