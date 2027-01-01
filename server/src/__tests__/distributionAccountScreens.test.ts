/**
 * Distribution app screens (account, missing, child) — source checks: every button sits behind
 * `can(...)` and the server's flag, saves are locked and keyed, lists are paged.
 */
import { readFileSync } from "fs";
import path from "path";

const read = (name: string) =>
  readFileSync(path.join(__dirname, "../../../app/src/screens/distribution", `Distribution${name}Screen.tsx`), "utf8");

const account = read("Handover");
const missing = read("Missing");
const child = read("Child");

describe("account with the office", () => {
  test("waiting counts come first, then the account, the forms and the history", () => {
    const at = ["waiting.map(", "lines.map((line)", '<SendForm kind="OUT"', '<SendForm kind="BACK"', "STR.dstHistory}"]
      .map((s) => account.indexOf(s));
    expect(at.every((i) => i > 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
  });

  test("handing over needs hand_over; sending back needs receive and canWrite", () => {
    expect(account).toContain('const canHandOver = can("distribution:hand_over");');
    expect(account).toMatch(/\{canHandOver \? \(\s*<SendForm kind="OUT"/);
    expect(account).toContain('const canReturn = can("distribution:receive");');
    expect(account).toContain("const canSendBack = canReturn && section.data?.distributionSection?.canWrite === true;");
    expect(account).toMatch(/\{canSendBack \? \(\s*<SendForm kind="BACK"/);
  });

  test("confirm and cancel need the server's flag and the permission", () => {
    expect(account).toMatch(
      /row\.canConfirm && can\(row\.kind === "OUT" \? "distribution:receive" : "distribution:hand_over"\)/,
    );
    expect(account).toContain('row.canCancel && (can("distribution:hand_over") || can("distribution:receive"))');
  });

  test("the forms are filled with needed, left and the sent number", () => {
    expect(account).toContain('(kind === "OUT" ? line?.needed : line?.left)');
    expect(account).toContain("typed[key] ?? String(sent)");
  });

  test("one lock for all saves, a kept key for each create, a confirm before a differing count or a cancel", () => {
    expect(account.match(/makeSubmitLock\(\)/g)).toHaveLength(1);
    expect(account).toContain("keeper.keyFor(form)");
    expect(account).toContain("keeper.saved()");
    expect(account).toContain("STR.dstRecvDiffAsk");
    expect(account.match(/await confirmAction\(/g)).toHaveLength(2);
    for (const call of ["confirmCount", "cancelIt(reason.trim())", "save(counts)"]) {
      expect(account).toMatch(new RegExp(`run\\((\\(\\) => )?${call.replace(/[().]/g, "\\$&")}\\)`));
    }
  });

  test("the history is paged", () => {
    expect(account).toContain("<Pager ");
    expect(account).toContain("usePageState(sectionId)");
  });
});

describe("who still misses what", () => {
  test("filters by section and item, paged, a row opens the child", () => {
    expect(missing).toContain("sectionId: sectionId || null, itemKey: itemKey || null, page, pageSize: PAGE_SIZE");
    expect(missing).toContain("usePageState(`${sectionId}|${itemKey}`)");
    expect(missing).toContain("<Pager ");
    expect(missing).toContain('navigation.navigate("DistributionChild", { studentId: r.studentId, title: r.name })');
  });

  test("reads again when coming back from a child", () => {
    expect(missing).toContain("useFocusEffect(");
  });
});

describe("child's record", () => {
  test("the correction form needs distribution:correct and canWrite", () => {
    expect(child).toContain('{can("distribution:correct") && child.canWrite ? (');
  });

  test("sends the total seen when the item was chosen, once, with a kept key", () => {
    expect(child).toContain("setPicked({ itemKey: c.itemKey, before: c.given });");
    expect(child).toContain("givenBefore: picked.before");
    expect(child).toContain("makeSubmitLock()");
    expect(child).toContain("keeper.keyFor(form)");
  });

  test("keeps the form when there is no connection", () => {
    expect(child).toContain("if (!res.error.networkError) {");
  });
});
