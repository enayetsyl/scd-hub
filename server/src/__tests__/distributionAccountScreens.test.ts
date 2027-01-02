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
    const at = ["waiting.map(", "lines.filter((line) => !isIdleLine(line)).map(", '<SendForm kind="OUT"', '<SendForm kind="BACK"', "STR.dstHistory}"]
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

  test("a switched-off item is marked and can only be sent back", () => {
    expect(account).toContain('return item.active ? item.nameBn : STR.dstItemOff.replace("{item}", item.nameBn);');
    expect(account).toMatch(/i\.active \|\| \(kind === "BACK" && \(defaultOf\(i\.key\) > 0/);
    expect(account).toContain("label={itemName(items, item.key)}");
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
    expect(account.match(/keeper\.saved\(\)/g)).toHaveLength(1);
    expect(account).toContain("STR.dstRecvDiffAsk");
    expect(account.match(/await confirmAction\(/g)).toHaveLength(2);
    for (const call of ["confirmCount", "cancelIt(reason.trim())", "save(counts)"]) {
      expect(account).toMatch(new RegExp(`run\\((\\(\\) => )?${call.replace(/[().]/g, "\\$&")}\\)`));
    }
  });

  test("no clear answer: both forms say so, read the account again and keep what was typed with its key", () => {
    const form = account.slice(account.indexOf("function SendForm("), account.indexOf("function HandoverCard("));
    const failed = form.slice(form.indexOf("if (res.error) {"), form.indexOf("close();\n    toast.show("));
    expect(failed).toContain("const uncertain = isUncertain(res.error);");
    expect(failed).toContain("if (uncertain) setUnsure(true);");
    // A failed read leaves no items: saving then would be another send, with another key.
    expect(form).toContain("disabled={stale || items.length === 0}");
    expect(failed).toContain("toast.show(uncertain ? STR.dstSendUnsure : friendlyError(res.error)");
    expect(failed).toContain("if (uncertain) reload();");
    expect(failed).not.toMatch(/close\(\)|keeper\.saved/);
    expect(form).toContain('{unsure ? <Notice tone="warn" message={STR.dstSendUnsure} /> : null}');
    // A failed read unmounts the forms, so nothing of the draft may live in them.
    expect(form).not.toMatch(/useState|useRef/);
    const page = account.slice(account.indexOf("function SectionAccount("), account.indexOf("<QueryGate"));
    expect(page.match(/= useSendDraft\(\);/g)).toHaveLength(2);
    expect(account).toContain("<SectionAccount key={route.params.sectionId}");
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

  test("a switched-off item the child has can be corrected too", () => {
    expect(child).toMatch(/\{fixable\.map\(\(c\) => \(\s*<Chip/);
    // An item the child has is never filtered out; who hands out keeps every item.
    expect(child).toContain("cells.filter((c) => c.planned > 0 || c.given > 0 || usedInSection(mates, c.itemKey))");
    expect(child).toContain('const fixable = can("distribution:hand_over") ? cells : shown;');
  });

  test("a switched-off item is marked on the child's page", () => {
    expect(child).toContain('return item.active ? item.nameBn : STR.dstItemOff.replace("{item}", item.nameBn);');
  });

  test("says when the child has left the school", () => {
    expect(child).toContain('{child.active ? null : <Badge text={STR.dstChildLeft} tone="warn" />}');
  });

  test("keeps the form when there is no connection", () => {
    expect(child).toContain("if (!res.error.networkError) {");
  });
});
