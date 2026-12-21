/** exam_results:supervise is READ-ONLY: held alone it can never run an action mutation (owner Q3, 20 Dec 2026). */
import { readdirSync, readFileSync } from "fs";
import path from "path";
import { callerHasPermission } from "@scd/shared";

const dir = path.resolve(__dirname, "../modules/exams/resolvers");
const files = readdirSync(dir).filter((f) => f.endsWith(".ts"));

describe("exam_results:supervise is read-only", () => {
  test("no mutation in any exam resolver names it in its gate", () => {
    let mutations = 0;
    for (const f of files) {
      const src = readFileSync(path.join(dir, f), "utf8");
      const parts = src.split(/builder\.(?=mutationField\(|queryField\()/);
      for (const part of parts.slice(1)) {
        if (!part.startsWith("mutationField(")) continue;
        mutations++;
        expect({ file: f, mentionsSupervise: part.slice(0, part.search(/\n\);\n|$/)).includes("supervise") }).toEqual({ file: f, mentionsSupervise: false });
      }
    }
    expect(mutations).toBeGreaterThan(20);
  });

  test("the only gates that accept it are the two board reads", () => {
    const board = readFileSync(path.join(dir, "examScriptBoard.ts"), "utf8");
    const parts = board.split(/builder\.(?=mutationField\(|queryField\()/).slice(1);
    const withSupervise = parts.filter((p) => p.includes("exam_results:supervise")).map((p) => p.slice(0, p.indexOf(",")));
    expect(withSupervise.sort()).toEqual(['queryField("examScriptBoard"', 'queryField("examScriptsByTeacher"']);
  });

  test("the Exam centre read (examCentreDay) is the only other query that names it, and its mutation does not", () => {
    const src = readFileSync(path.join(dir, "examCentre.ts"), "utf8");
    const parts = src.split(/builder\.(?=mutationField\(|queryField\()/).slice(1);
    const withSupervise = parts.filter((p) => p.includes("exam_results:supervise")).map((p) => p.slice(0, p.indexOf(",")));
    expect(withSupervise).toEqual(['queryField("examCentreDay"']);
  });

  test("a supervisor holds none of the action permissions", () => {
    const sup = { role: "TEACHER" as const, grantedPermissions: ["exam_results:supervise"] as never };
    for (const p of ["exam_results:assign", "exam_results:settings", "exam_results:edit_all", "exam_results:reopen", "exam_results:submit", "exam_results:publish", "exam_results:comment"]) {
      expect(callerHasPermission(sup, p as never)).toBe(p === "exam_results:submit"); // submit is a default Teacher action, not a supervise gift
    }
    expect(callerHasPermission(sup, "exam_results:supervise" as never)).toBe(true);
  });
});
