/**
 * missed-classes (D-#1758) — static read of the app screens (the app workspace has no test runner, like
 * al8AppScreens): a guardian never asks for or shows a teacher (D-#69), and the staff lists are paged 10 at a time.
 */
import { readFileSync } from "fs";
import path from "path";
import { print, type DocumentNode } from "graphql";

const APP = path.resolve(__dirname, "../../../app/src");
const read = (p: string) => readFileSync(path.join(APP, p), "utf8");
const { CHILD_MISSED_CLASSES_PAGE_QUERY } = require("../../../app/src/graphql/operations") as {
  CHILD_MISSED_CLASSES_PAGE_QUERY: DocumentNode;
};

describe("missed classes in the app", () => {
  it("the guardian document asks for no teacher", () => {
    const doc = print(CHILD_MISSED_CLASSES_PAGE_QUERY);
    expect(doc).toContain("allClasses: true");
    expect(doc).not.toMatch(/teacher/i);
  });
  it("the guardian screen uses the guardian card, and the card shows a teacher to staff only", () => {
    const screen = read("screens/guardian/ChildMissedLessonsScreen.tsx");
    expect(screen).toContain('audience="guardian"');
    expect(screen).not.toMatch(/teacherName|audience="staff"/);
    expect(read("components/MissedClassCard.tsx")).toContain('audience === "staff" && row.teacherName');
  });
  it("only a class with the teacher's reason gets the no-lesson line; a guardian gets the reason alone", () => {
    expect(print(CHILD_MISSED_CLASSES_PAGE_QUERY)).toContain("noneReason");
    const card = read("components/MissedClassCard.tsx");
    expect(card).toContain('row.state === "NO_LESSON" && row.noneReason ?');
    expect(card).toContain('audience === "staff" ? `${STR.mcNoLesson} · ` : ""');
  });
  it("the staff lists pass pageSize 10", () => {
    const list = read("components/StudentMissedClasses.tsx");
    expect(list).toContain("const MISSED_PAGE_SIZE = 10;");
    expect(list).toContain("page, pageSize: MISSED_PAGE_SIZE }");
    const tracker = read("screens/lessonprogress/LessonTrackerScreen.tsx");
    expect(tracker).toContain("const ABSENTEE_PAGE_SIZE = 10;");
    expect(tracker).toContain("page, pageSize: ABSENTEE_PAGE_SIZE }");
  });
});
