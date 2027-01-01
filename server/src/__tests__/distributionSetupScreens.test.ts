/**
 * Distribution setup screens — source checks: every write sits behind distribution:manage, saves
 * are locked, only changed numbers are sent, and the page reads again after a save and on focus.
 */
import { readFileSync } from "fs";
import path from "path";

const read = (name: string) =>
  readFileSync(path.join(__dirname, "../../../app/src/screens/distribution", `Distribution${name}Screen.tsx`), "utf8");

const setup = read("Setup");
const section = read("SetupSection");

describe("plan and numbers", () => {
  test("item changes need distribution:manage; no plan says so", () => {
    expect(setup).toContain('const canManage = can("distribution:manage");');
    expect(setup).toContain("{!canManage ? null : editing?.key === item.key ? (");
    expect(setup).toMatch(/\{canManage \? \(\s*<Card>\s*<H2>\{STR\.dstSetItemNew\}/);
    expect(setup).toContain("{STR.dstNoPlan}");
  });

  test("a rename keeps on/off, a toggle keeps the name, taking off asks first", () => {
    expect(setup).toContain("send({ itemKey: item.key, nameBn: name.trim(), active: item.active })");
    expect(setup).toContain("send({ itemKey: item.key, nameBn: item.nameBn, active: !item.active })");
    expect(setup).toContain("STR.dstSetItemOffAsk");
  });

  test("one lock, read again on focus, a section opens its page", () => {
    expect(setup.match(/makeSubmitLock\(\)/g)).toHaveLength(1);
    expect(setup).toContain("useFocusEffect(reload);");
    expect(setup).toContain('navigation.navigate("DistributionSetupSection", { sectionId: s.sectionId, title })');
  });
});

describe("one section", () => {
  test("everything is behind distribution:manage", () => {
    expect(section).toContain('!can("distribution:manage") ? (');
  });

  test("each section has its own page state", () => {
    expect(section).toContain("<SectionSettings key={route.params.sectionId}");
  });

  test("only the changed numbers are sent", () => {
    expect(section).toContain("for (const item of changed) {");
    expect(section).toContain("parseCount(text, MAX_QTY) !== serverOf(i.key)");
  });

  test("teacher and exception can go back to the default with null", () => {
    expect(section).toContain("save(null)");
    expect(section).toContain("itemKey: cell.itemKey, qty: null");
  });

  test("one lock, read again after a save and on focus", () => {
    expect(section.match(/makeSubmitLock\(\)/g)).toHaveLength(1);
    expect(section).toContain("useFocusEffect(reload);");
    expect(section).toContain("if (!error?.networkError) reload();");
  });
});
