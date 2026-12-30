/** Exam UX job E: Results tab counting, filters, positions, verbal-per-class, publish checklist. Fake data only. */
export {};
/* eslint-disable @typescript-eslint/no-explicit-any */
const lib = require("../../../app/src/lib/examResults") as any;

const cell = (component: string, value: number | null, absent = false) => ({ component, value, absent });
const row = (paperId: string, subject: string, cells: any[], letter = "A", obtained?: number, full = 100) => ({
  paperId, subject, cells, obtained: obtained ?? cells.reduce((n: number, c: any) => n + (c.value ?? 0), 0),
  fullMarks: full, percent: ((obtained ?? cells.reduce((n: number, c: any) => n + (c.value ?? 0), 0)) / full) * 100, point: letter === "F" ? 0 : 4, letter, highest: null,
});
const stu = (id: string, classId: string, rows: any[], over: any = {}) => {
  const failed = rows.filter((r) => r.letter === "F").map((r) => r.subject);
  return {
    studentId: "id-" + id, schoolId: id, name: "Student " + id, nameBn: "শিক্ষার্থী " + id, classId, sectionName: "মূল",
    rows,
    totals: { totalObtained: rows.reduce((n, r) => n + r.obtained, 0), totalFullMarks: rows.reduce((n, r) => n + r.fullMarks, 0), gpa: failed.length ? 0 : 4, letter: failed.length ? "F" : "A", failedBySubject: failed.length > 0, failedSubjects: failed },
    quran: null, ...over,
  };
};

const A = stu("A1", "c3", [row("p1", "BAN", [cell("FINAL", 90)], "A_PLUS", 90), row("p2", "ARABIC", [cell("FINAL", 20)], "F", 20)]);
const B = stu("A2", "c3", [row("p1", "BAN", [cell("FINAL", 30)], "F", 30), row("p2", "ARABIC", [cell("FINAL", 80)], "A_PLUS", 80)]);
const C = stu("A3", "c3", [row("p1", "BAN", [cell("FINAL", 70)], "A", 70), row("p2", "ARABIC", [cell("FINAL", null)], "F", 0)]);
const D = stu("A4", "c3", [row("p1", "BAN", [cell("FINAL", 70)], "A", 70), row("p2", "ARABIC", [cell("FINAL", 60)], "A_MINUS", 60)]);
const open = new Set<string>(["p2"]);
const views = lib.viewsOf([A, B, C, D], open);
const byId = (id: string) => views.find((v: any) => v.s.schoolId === id);

describe("viewOf / viewsOf", () => {
  test("complete, missing and failed", () => {
    expect(byId("A3").complete).toBe(false);
    expect(byId("A3").missingParts).toBe(1);
    expect(byId("A1").complete).toBe(true);
    expect(byId("A1").failed).toBe(true);
    expect(byId("A4").passed).toBe(true);
  });
  test("an incomplete student is never counted as failed even with a zero F row", () => {
    expect(byId("A3").failed).toBe(false);
    expect(byId("A3").passed).toBe(false);
  });
  test("failed in general subjects leaves out Quran and Arabic", () => {
    expect(byId("A1").failedGeneral).toBe(false); // only Arabic F
    expect(byId("A2").failedGeneral).toBe(true); // Bangla F
    expect(lib.isGeneralSubject("ISLAM")).toBe(true);
    expect(lib.isGeneralSubject("QURAN")).toBe(false);
  });
  test("may still change = a marked subject on an open paper", () => {
    expect(byId("A1").notFinal).toBe(true);
    expect(lib.viewOf(A, new Set()).notFinal).toBe(false);
  });
  test("positions: highest total first, ties share, incomplete has none", () => {
    expect(byId("A3").position).toBeNull();
    expect(byId("A4").position).toBe(1); // 130 highest
    expect(byId("A1").position).toBe(2); // 110, A2 also 110 -> shares 2
    expect(byId("A2").position).toBe(2);
  });
  test("absent counts as marked", () => {
    const s = stu("Z", "c3", [row("p1", "BAN", [cell("FINAL", 0, true)], "F", 0)]);
    expect(lib.viewOf(s, new Set()).complete).toBe(true);
    expect(lib.isRowAbsent(s.rows[0])).toBe(true);
  });
});

describe("filters and search", () => {
  const q = (o: any = {}) => ({ classId: null, filter: "all", search: "", ...o });
  test("each filter", () => {
    const ids = (f: string) => lib.applyQuery(views, q({ filter: f })).map((v: any) => v.s.schoolId).sort();
    expect(ids("missing")).toEqual(["A3"]);
    expect(ids("failed")).toEqual(["A1", "A2"]);
    expect(ids("general")).toEqual(["A2"]);
    expect(ids("passed")).toEqual(["A4"]);
    expect(ids("complete")).toEqual(["A1", "A2", "A4"]);
    expect(ids("notfinal")).toEqual(["A1", "A2", "A4"]);
  });
  test("search by name, Bangla name and ID; combines with class", () => {
    expect(lib.applyQuery(views, q({ search: "student a2" })).length).toBe(1);
    expect(lib.applyQuery(views, q({ search: "শিক্ষার্থী A4" })).length).toBe(1);
    expect(lib.applyQuery(views, q({ search: "a3" })).length).toBe(1);
    expect(lib.applyQuery(views, q({ classId: "other" })).length).toBe(0);
  });
});

describe("summaries", () => {
  test("class summary and tiles", () => {
    const s = lib.classSummary(views);
    expect(s).toMatchObject({ students: 4, complete: 3, passed: 1, failed: 2 });
    expect(s.fBySubject).toEqual({ ARABIC: 1, BAN: 1 });
    const t = lib.tilesOf(views);
    expect(t.marksMissing).toBe(1);
    expect(t.letters.F).toBe(2);
  });
  test("still to be marked, in class order", () => {
    const papers = [{ paperId: "p2", classId: "c3", subject: "ARABIC" }, { paperId: "p1", classId: "c3", subject: "BAN" }];
    const out = lib.stillToMark(views, papers, [{ classId: "c3", level: 3 }]);
    expect(out).toEqual([{ paperId: "p2", classId: "c3", subject: "ARABIC", students: 1 }]);
  });
  test("subject stats", () => {
    const st = lib.subjectStats(views, "ARABIC");
    expect(st).toMatchObject({ students: 4, marked: 3, notMarked: 1, highest: 80, fCount: 1 });
  });
  test("sorting by total puts waiting students last; by subject puts not marked last", () => {
    expect(lib.sortByTotal(views).map((v: any) => v.s.schoolId)[3]).toBe("A3");
    expect(lib.sortBySubject(views, "ARABIC").map((v: any) => v.s.schoolId)).toEqual(["A2", "A4", "A1", "A3"]);
  });
});

describe("verbal parts (Nursery)", () => {
  test("written + verbal split and waiting verbal", () => {
    const r = row("p9", "ARABIC", [cell("FINAL", 30), cell("ORAL", null)], "F", 30, 50);
    expect(lib.partsOf(r)).toEqual({ written: 30, verbal: null, hasVerbal: true });
    expect(lib.isRowMissing(r)).toBe(true);
    expect(lib.partsOf(row("p9", "BAN", [cell("FINAL", 80)])).hasVerbal).toBe(false);
  });
  test("verbal in / waiting per class; classes without verbal are left out", () => {
    const out = lib.verbalByClass([
      { classId: "n", level: -1, verbalExpected: 20, verbalIn: 12 },
      { classId: "c1", level: 1, verbalExpected: 0, verbalIn: 0 },
    ]);
    expect(out).toEqual([{ classId: "n", expected: 20, in: 12, waiting: 8 }]);
  });
});

describe("publish checklist", () => {
  const brow = (o: any) => ({ paperId: "p", tabulated: false, readyToTabulate: false, openDifferences: 0, nextRound: null, rounds: [], batches: [], ...o });
  const papers = (n: number, locked: number) => Array.from({ length: n }, (_, i) => ({ paperId: "p" + i, tabulated: i < locked }));
  const base = { marksMissing: 0, board: [] as any[], classes: [] as any[], sent: false, published: false };
  test("counts what is left", () => {
    const c = lib.checklistOf({
      ...base, marksMissing: 3, papers: papers(4, 1),
      board: [brow({ paperId: "p1", readyToTabulate: true, openDifferences: 2, batches: [{ left: "CHECK" }, { left: "RECEIVE" }, { left: null }] }), brow({ paperId: "p0", tabulated: true, readyToTabulate: true })],
    });
    const get = (k: string) => c.items.find((i: any) => i.key === k);
    expect(get("marks")).toMatchObject({ ok: false, left: 3 });
    expect(get("mismatch").left).toBe(2);
    expect(get("back").left).toBe(1);
    expect(get("locked")).toMatchObject({ ok: false, left: 3 });
    expect(c.readyPaperIds).toEqual(["p1"]);
    expect(c.canSend).toBe(false);
  });
  test("send for approval needs every paper locked; approve needs it sent", () => {
    const all = lib.checklistOf({ ...base, papers: papers(3, 3) });
    expect(all.canSend).toBe(true);
    expect(all.canApprove).toBe(false);
    const sent = lib.checklistOf({ ...base, papers: papers(3, 3), sent: true });
    expect(sent.canSend).toBe(false);
    expect(sent.canApprove).toBe(true);
    expect(lib.checklistOf({ ...base, papers: papers(3, 3), sent: true, published: true }).canApprove).toBe(false);
    expect(lib.checklistOf({ ...base, papers: [] }).canSend).toBe(false);
  });
  test("a paper re-opened after sending: approve is off until it is locked again", () => {
    expect(lib.checklistOf({ ...base, papers: papers(3, 2), sent: true }).canApprove).toBe(false);
  });
  describe("corrections: the buttons follow the server's own rights", () => {
    const { callerHasPermission } = require("@scd/shared");
    const canOf = (role: string, grantedPermissions: string[] = []) => (p: string) =>
      callerHasPermission({ role, additionalTemplates: [], grantedPermissions, revokedPermissions: [] }, p);
    const at = (can: any, sent: boolean, published: boolean, papersLocked = 3) => lib.correctionsOf({ can, sent, published, papersLocked });
    test("Principal: send back once sent, unpublish only when published, re-open only when not published", () => {
      const p = canOf("PRINCIPAL");
      expect(at(p, false, false)).toEqual({ sendBack: false, unpublish: false, reopen: "yes", any: true });
      expect(at(p, true, false)).toEqual({ sendBack: true, unpublish: false, reopen: "yes", any: true });
      expect(at(p, false, true)).toEqual({ sendBack: true, unpublish: true, reopen: "blocked", any: true });
      expect(at(p, false, false, 0).any).toBe(false);
    });
    test("Office: re-open only; teacher and supervisor: nothing", () => {
      expect(at(canOf("OFFICE"), true, true)).toEqual({ sendBack: false, unpublish: false, reopen: "blocked", any: true });
      for (const c of [canOf("TEACHER"), canOf("TEACHER", ["exam_results:supervise"])]) expect(at(c, true, true).any).toBe(false);
    });
    test("wiring: a reason is required, every action asks first, buttons are off while one runs, the exam row is re-read", () => {
      const fs = require("fs"), path = require("path");
      const read = (f: string) => fs.readFileSync(path.resolve(__dirname, "../../../app/src/screens/exams", f), "utf8");
      const ui = read("checking/ResultCorrections.tsx");
      expect(ui.match(/disabled=\{busy \|\|[^}]*!reason\.trim\(\)\}/g)).toHaveLength(2);
      expect(ui.match(/onPress=\{(?:on\w+|\(\) => toggle[^}]*)\} (?:loading=\{busy\} )?disabled=\{busy/g)).toHaveLength(5);
      expect(ui.indexOf("await confirmAction(")).toBeLessThan(ui.indexOf("await action()"));
      expect(ui.match(/=> (?:sendBack|unpublish|reopen)\(\{/g)).toHaveLength(3); // only inside run()
      expect(read("ExamCheckingScreen.tsx")).toContain('onExamChanged={() => refetchExams({ requestPolicy: "network-only" })}');
    });
  });
  test("lockPapers runs one at a time and reports each paper, refusals included", async () => {
    const order: string[] = [];
    const out = await lib.lockPapers(["a", "b", "c"], async (id: string) => {
      order.push(id);
      if (id === "b") return { ok: false, message: "2 marks missing" };
      if (id === "c") throw new Error("network");
      return { ok: true };
    });
    expect(order).toEqual(["a", "b", "c"]);
    expect(out).toEqual([{ paperId: "a", ok: true }, { paperId: "b", ok: false, message: "2 marks missing" }, { paperId: "c", ok: false, message: "network" }]);
  });
});
