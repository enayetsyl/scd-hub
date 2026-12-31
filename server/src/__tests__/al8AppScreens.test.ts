/**
 * AL-8 — the suggestion screens' pure parts and wiring (the app workspace has no test runner, so this static / pure read
 * lives here, like notificationNavCoverage). docs/prd-academic-loop-2027.md §4.5, §4.6.
 */
import { readFileSync } from "fs";
import path from "path";
import { FEATURE_CATALOGUE } from "@scd/shared";

const APP = path.resolve(__dirname, "../../../app/src");
const read = (p: string) => readFileSync(path.join(APP, p), "utf8");
const { reviewWeekDueDay } = require("../../../app/src/lib/asWeek") as { reviewWeekDueDay: (d?: Date) => string };
const { notificationTarget } = require("../../../app/src/lib/notificationNav") as {
  notificationTarget: (kind: string, refs: Record<string, string | null>, role: string | null) => { tab: string; screen: string; params?: Record<string, unknown> } | null;
};

const { firstTaughtSection, taughtSubject } = require("../../../app/src/lib/taughtPair") as {
  taughtSubject: (sectionId: string, subjects: string[], slots: unknown[]) => string | null;
  firstTaughtSection: (sections: { id: string }[], subjectsOf: () => string[], slots: unknown[]) => string | null;
};
const defaultFor = (action: string): { office: boolean } => {
  const [f, a] = action.split(":");
  return (FEATURE_CATALOGUE as unknown as Record<string, { actions: Record<string, { office: boolean }> }>)[f].actions[a];
};

describe("the week the screen opens on", () => {
  it("Monday to Thursday → the Sunday after this Thursday; Friday to Sunday → the coming week's", () => {
    expect(reviewWeekDueDay(new Date(2027, 0, 11))).toBe("2027-01-17"); // Mon
    expect(reviewWeekDueDay(new Date(2027, 0, 13))).toBe("2027-01-17"); // Wed (the draft day)
    expect(reviewWeekDueDay(new Date(2027, 0, 14))).toBe("2027-01-17"); // Thu
    expect(reviewWeekDueDay(new Date(2027, 0, 15))).toBe("2027-01-24"); // Fri
    expect(reviewWeekDueDay(new Date(2027, 0, 17))).toBe("2027-01-24"); // Sun
  });
});

describe("the first page and the lesson's homework button", () => {
  it("a guardian's Today is registered before the data assistant, which View as always adds (D-#1570)", () => {
    const tabs = read("navigation/AppTabs.tsx");
    const at = (n: string) => tabs.indexOf(`<Drawer.Screen name="${n}"`);
    expect(at("HomeTab")).toBeGreaterThan(0);
    expect(at("GuardianHomeTab")).toBeGreaterThan(at("HomeTab"));
    expect(at("GuardianHomeTab")).toBeLessThan(at("ContentTab"));
    expect(at("GuardianHomeTab")).toBeLessThan(at("DataAssistantTab"));
  });
  it("switch ON → the declare form for that lesson; OFF (or no declare right) → the 2026 sheet screen", () => {
    const link = read("components/HomeworkFromLessonLink.tsx");
    expect(link).toContain('const declares = loopOn && can("homework:view") && can("homework:declare");');
    expect(link).toMatch(/declares\s*\? nav\.navigate\("HomeworkTab", \{\s*screen: "DeclareHomework"/);
    expect(link).toMatch(/: nav\.navigate\("MasteryTab", \{\s*screen: "MasteryNewPaper"/);
  });
  it("the declare form draws nothing until the lesson's শাখা is picked", () => {
    const form = read("screens/homework/DeclareHomeworkScreen.tsx");
    expect(form.indexOf("if (!lessonPicked &&")).toBeGreaterThan(0);
    expect(form.indexOf("if (!lessonPicked &&")).toBeLessThan(form.indexOf("if (!hasSection) {"));
  });
  it("a build and a swap are saved on the server's due day, not the typed one", () => {
    const week = read("screens/mastery/AssignmentWeekReviewScreen.tsx");
    expect(week).toContain("suggest({ sectionId, dueDate: weekDue,");
    expect(week).toContain("acceptSwap({ sectionId, dueDate: weekDue,");
  });
  it("the teacher-built page opens on the same week: the review's day, else the hand-in Sunday with the switch on", () => {
    expect(read("screens/mastery/AssignmentWeekReviewScreen.tsx")).toContain("subject: s.subject, dueDate: weekDue })");
    expect(read("screens/mastery/MasteryAssignmentScreen.tsx")).toContain("loop?.academicLoop2027On === true ? reviewWeekDueDay() : comingThursday()");
  });
});

describe("the three notices open the right screen", () => {
  const refs = { sectionId: "S1", subject: "MATH", masteryAssignmentId: "A1" };
  it("a draft-ready notice and a comment open the draft by id", () => {
    for (const kind of ["AS_DRAFT_READY", "AS_COMMENT"]) {
      expect(notificationTarget(kind, refs, "TEACHER")).toEqual({ tab: "MasteryTab", screen: "AssignmentDraftReview", params: { assignmentId: "A1" } });
    }
  });
  it("the swap card opens the শাখা's week (a drop-subject teacher's id is another subject's draft)", () => {
    expect(notificationTarget("AS_SWAP_SUGGESTED", refs, "TEACHER")).toEqual({ tab: "MasteryTab", screen: "AssignmentWeekReview", params: { sectionId: "S1" } });
  });
  it("the swap card carries the week's date so the right week opens", () => {
    expect(notificationTarget("AS_SWAP_SUGGESTED", { ...refs, date: "2027-01-14" }, "TEACHER")?.params).toEqual({ sectionId: "S1", dueDate: "2027-01-14" });
  });
  it("a notice with no refs still lands on a screen", () => {
    expect(notificationTarget("AS_DRAFT_READY", {}, "TEACHER")?.screen).toBe("MasteryWork");
  });
});

describe("the screens are wired and gated", () => {
  it("the three routes are registered and typed", () => {
    const tabs = read("navigation/AppTabs.tsx");
    const types = read("navigation/types.ts");
    for (const r of ["AssignmentWeekReview", "AssignmentDraftReview", "AssignmentOfficeWeeks"]) {
      expect(tabs).toContain(`name="${r}"`);
      expect(types).toContain(`${r}:`);
    }
  });
  it("the entry buttons show only with the release switch on (§3.6)", () => {
    const home = read("screens/mastery/MasteryWorkHomeScreen.tsx");
    expect(home).toMatch(/loopOn && active && \(can\("assignment:suggest"\) \|\| can\("assignment:view_all"\)\)/);
  });
  it("the Office has its own menu entry, after অ্যাসাইনমেন্ট, only with the release switch on", () => {
    const drawer = read("navigation/DrawerContent.tsx");
    expect(drawer).toMatch(
      /route: "AssignmentTab", labelKey: "tabAssignment"[^\n]*\n(\s*\/\/[^\n]*\n)*\s*\{ route: "MasteryTab", labelKey: "al8OfficeButton", icon: "📑", screen: "AssignmentOfficeWeeks", perms: \["assignment:view_all"\], needsLoop2027: true \}/,
    );
    expect(drawer).toContain("(!leaf.needsLoop2027 || loopOn) &&");
    expect(drawer).toContain("academicLoop2027On === true");
  });
  it("the Office's default actions open the menu entry, the list and a draft — without mastery:enter_results", () => {
    for (const a of ["assignment:view_all", "mastery:view"]) expect(defaultFor(a).office).toBe(true);
    expect(defaultFor("mastery:enter_results").office).toBe(false);
  });
  it("the work page starts on a section × subject the caller teaches", () => {
    const sections = [{ id: "A" }, { id: "B" }];
    const subjects = () => ["BAN", "MATH"];
    const slots = [
      { groupType: "subjectgroup", groupId: "A", subject: "BAN" },
      { groupType: "section", groupId: "B", subject: "MATH" },
    ];
    expect(firstTaughtSection(sections, subjects, slots)).toBe("B");
    expect(taughtSubject("B", subjects(), slots)).toBe("MATH");
    expect(taughtSubject("A", subjects(), slots)).toBeNull();
    expect(firstTaughtSection(sections, subjects, [])).toBeNull();
    const home = read("screens/mastery/MasteryWorkHomeScreen.tsx");
    expect(home).toContain("firstTaughtSection(");
    expect(home).toContain("pause: !active || routineQ.fetching");
  });
  it("the comment box needs assignment:comment; the rebuild asks first", () => {
    expect(read("screens/mastery/AssignmentDraftReviewScreen.tsx")).toContain('can("assignment:comment")');
    expect(read("screens/mastery/AssignmentWeekReviewScreen.tsx")).toContain("STR.al8RebuildTitle");
  });
  it("a swap whose dropped draft was edited is confirmed with the loss spelled out", () => {
    const week = read("screens/mastery/AssignmentWeekReviewScreen.tsx");
    expect(week).toContain("al8SwapEditedMsg");
    expect(week).toContain("confirmEdited");
  });
  it("AC-R1: with the switch OFF the sheet's bank picker is not drawn and the Today card runs no query", () => {
    const sheet = read("screens/mastery/MasteryAssignmentSheetScreen.tsx");
    expect(sheet).toContain("editable && loopOn ? <AssignmentBankPicker");
    expect(sheet).toContain("academicLoop2027On === true");
    const card = read("components/AssignmentNewsTodayCard.tsx");
    expect(card).toContain("pause: !loopOn");
    expect(card).toContain("kinds: KINDS"); // the kind filter runs on the server, not on the newest 50
  });
  it("the controls follow the server's mayEdit / mayFinalise, not a client permission guess", () => {
    const draft = read("screens/mastery/AssignmentDraftReviewScreen.tsx");
    expect(draft).toContain("loaded?.mayEdit === true");
    expect(draft).toContain("loaded?.mayFinalise === true");
    expect(read("screens/mastery/MasteryAssignmentSheetScreen.tsx")).toContain("?.mayEdit === true");
  });
  it("a comment's date is shown in Dhaka time", () => {
    expect(read("screens/mastery/AssignmentDraftReviewScreen.tsx")).toContain("isoDateTimeLabel(c.createdAt)");
  });
  it("Bangla wording: বদলি শিক্ষক / শ্রেণি শিক্ষক / প্রধান শিক্ষক / শিক্ষার্থী in the al8 strings", () => {
    const labels = read("lib/labels.ts");
    const al8 = labels.split(/\r?\n/).filter((l) => l.startsWith("  al8") && !l.startsWith("  al8LoadTitle"));
    const bad = al8.filter((l) => /সহকারী শিক্ষক|ক্লাস শিক্ষক|অধ্যক্ষ|শিশু/.test(l));
    expect(bad).toEqual([]);
  });
});
