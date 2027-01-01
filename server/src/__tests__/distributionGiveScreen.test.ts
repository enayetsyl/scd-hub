/**
 * Distribution app screens (home, giving) — source checks: buttons behind `can(...)` and the
 * server's canWrite, the list kept on the phone before it is sent, one lock, one key, no
 * automatic sending.
 */
import { readFileSync } from "fs";
import path from "path";

const read = (name: string) =>
  readFileSync(path.join(__dirname, "../../../app/src/screens/distribution", `Distribution${name}Screen.tsx`), "utf8");

const home = read("Home");
const give = read("Give");
const between = (from: string, to: string) => give.slice(give.indexOf(from), give.indexOf(to));

describe("home", () => {
  test("each button and the totals sit behind their permission", () => {
    expect(home).toContain('const canGive = can("distribution:give");');
    expect(home).toMatch(/canGive \? \(\s*<Button title=\{STR\.dstBtnGive\}/);
    expect(home).toMatch(/can\("distribution:view"\) \? \(\s*<>\s*<Button title=\{STR\.dstBtnAccount\}/);
    expect(home).toMatch(/can\("distribution:manage"\) \? \(/);
    expect(home).toContain('can("distribution:view_all") && sections.length > 0');
  });

  test("reads again when the page gets the focus", () => {
    expect(home).toContain("useFocusEffect(");
    expect(home).toContain('refetch({ requestPolicy: "network-only" })');
  });

  test("a list not sent yet shows on its section's card and a tap opens the giving page", () => {
    const load = home.slice(home.indexOf("const [pendings"), home.indexOf("const card ="));
    expect(load).toContain("useFocusEffect(");
    expect(load).toContain("if (!canGive || !userId");
    expect(load).toContain("getItem(pendingKey(userId, sectionId, key))");
    const card = home.slice(home.indexOf("const card ="), home.indexOf("return (\n    <Screen"));
    expect(card).toMatch(
      /pendings\.filter\(\(p\) => p\.sectionId === s\.sectionId\)[\s\S]*?<Pressable[^\n]*navigate\("DistributionGive", params\)[\s\S]*?STR\.dstPending\b/,
    );
  });

  test("says when there is no plan or no section", () => {
    expect(home).toContain("STR.dstNoPlan");
    expect(home).toContain("STR.dstNoSection");
  });
});

describe("giving", () => {
  test("ticking, saving and sending again need distribution:give and canWrite", () => {
    expect(give).toContain('const canGive = can("distribution:give") && view?.canWrite === true;');
    expect(give).toContain("{canGive && open.length > 0 ? (");
    expect(give).toMatch(/canGive \? <Button title=\{STR\.dstPendingSend\}/);
  });

  test("confirm, then keep the list, then send", () => {
    const save = between("const save = async", "const drop = async");
    const at = ["await confirmAction(", "keeper.keyFor(", "await setItem(", "await send(pending)"].map((s) => save.indexOf(s));
    expect(at.every((i) => i > 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
  });

  test("Cancel on the confirm sheet stops everything: nothing is kept and nothing is sent", () => {
    const save = between("const save = async", "const drop = async");
    expect(save).toMatch(/const yes = await confirmAction\(\{(?:(?!\n    \}\);)[\s\S])*\n    \}\);\n    if \(!yes\) return;\n/);
    expect(between("const drop = async", "const chooseBook")).toMatch(/if \(!\(await confirmAction\([^\n]*\)\)\) return;/);
  });

  test("a kept list goes again with its own key, only when a person taps", () => {
    expect(give).toContain("clientKey: pending.clientKey");
    expect(give).toContain("run(() => send(p))");
    expect(give.match(/send\(p\)|send\(pending\)/g)).toHaveLength(2);
    const load = between("useEffect(() => {\n    if (!userId", "const held =");
    expect(load).toContain("decodePending(");
    expect(load).not.toContain("send(");
  });

  test("no connection or a refused login keeps the list; any other refusal removes it", () => {
    const send = between("const send = async", "const save = async");
    const failed = send.slice(send.indexOf("if (res.error) {"), send.indexOf("const result ="));
    expect(failed).toMatch(/if \(isUncertain\(res\.error\)\) \{[^}]*STR\.dstNotSent, "danger"\);\s*\} else if \(isForbidden\(res\.error\)\) \{[^}]*\} else \{\s*await forget\(pending\);/);
    expect(failed.match(/forget\(/g)).toHaveLength(1);
  });

  test("a refused child is always told, also when others were saved, and the warning does not scroll away", () => {
    const send = between("const send = async", "const save = async");
    expect(send).toMatch(/if \(refused > 0\) toast\.show\(STR\.dstGiveConflict[^\n]*\n\s*else if \(saved > 0\) toast\.show\(STR\.dstGiveSaved/);
    expect(give.indexOf("{conflictCount > 0 ? (")).toBeGreaterThan(give.indexOf("</ScrollView>"));
    expect(give.match(/conflictCount > 0/g)).toHaveLength(1);
  });

  test("the confirm sheet names who gets nothing and who gets less; 'everyone' only when neither", () => {
    const save = between("const save = async", "const drop = async");
    expect(save).toContain("partPicks(open, itemKey, picks)");
    expect(save).toMatch(/summary\.leftOut\.length \? STR\.dstGiveConfirmLeft/);
    expect(save).toMatch(/part\.length \? STR\.dstGiveConfirmPart\b/);
    expect(save).toContain('message: told.length ? told.join("\\n") : STR.dstGiveConfirmAll,');
  });

  test("a kept list goes to its own section and is not overwritten from a second window", () => {
    expect(give).toContain("give({ sectionId: pending.sectionId,");
    expect(between("const save = async", "const drop = async")).toMatch(/const other = await readKept\(itemKey\);[\s\S]*return;[\s\S]*await setItem\(/);
    expect(between("const forget = async", "const send = async")).toContain("kept?.clientKey === pending.clientKey");
  });

  test("one lock, and no second list for an item while one is waiting", () => {
    expect(give.match(/makeSubmitLock\(\)/g)).toHaveLength(1);
    expect(give).toContain("disabled={summary.count === 0 || held || pendings === null ||");
  });

  test("the ticks start again when the numbers change", () => {
    expect(give).toContain("draft?.signature === signature ? draft.picks : startPicks(children, itemKey)");
  });

  test("asks before discarding a kept list", () => {
    expect(between("const drop = async", "const chooseBook")).toContain("STR.dstPendingDropAsk");
  });

  test("reads again after a save and when the page gets the focus", () => {
    expect(give).toContain("useFocusEffect(");
    expect(between("const send = async", "const save = async")).toMatch(/reload\(\);\s*\};\s*$/);
  });
});

test("children who have left are only opened, never offered for giving", () => {
  const list = give.slice(give.indexOf("{leftChildren.length > 0 ? ("), give.indexOf("</ScrollView>"));
  expect(list).toContain("STR.dstChildLeft");
  expect(list).toContain("onPress={() => openChild(c)}");
  expect(give.match(/leftChildren/g)).toHaveLength(4);
});

// A restored web page mounts home under the giving page: skipping that first focus left old numbers.
test("the first focus is skipped only by a page that opened focused", () => {
  for (const source of [home, give, read("Missing")]) {
    expect(source).toContain("const firstFocus = useRef(navigation.isFocused());");
  }
});

// The header lane is about 130 px at 360 px: the long title was cut there.
test("the home header uses the short name and the page shows the full one", () => {
  const tabs = readFileSync(path.join(__dirname, "../../../app/src/navigation/AppTabs.tsx"), "utf8");
  expect(tabs).toContain("component={DistributionHomeScreen} options={{ title: STR.dstNav }}");
  expect(home).toContain("<H2>{STR.dstHomeTitle}</H2>");
});

test("every text of these two pages is shown", () => {
  const both = home + give;
  const keys = [
    "dstYear", "dstTeacher", "dstTeacherNone", "dstChildren", "dstGivenOf", "dstChildrenMissing", "dstAllGiven",
    "dstWaitReceive", "dstWaitReturn", "dstBtnGive", "dstBtnAccount", "dstBtnMissing", "dstBtnSetup", "dstSchoolTotals",
    "dstPlanned", "dstGiven", "dstLeft", "dstPickItem", "dstItemLeft", "dstGiveHintAll", "dstGiveHintRest", "dstGets",
    "dstGetsNone", "dstMinus", "dstPlus", "dstHasAll", "dstPickAll", "dstPickNone", "dstGiveSave",
    "dstGiveConfirmTitle", "dstGiveConfirmLeft", "dstGiveConfirmAll", "dstGiveConfirmYes", "dstGiveSaved",
    "dstGiveConflict", "dstPending", "dstPendingSend", "dstPendingDrop", "dstPendingDropAsk", "dstNotSent",
    "dstArabicBook", "dstArabicNone", "dstNoChildren",
  ];
  expect(keys.filter((k) => !new RegExp(`STR\\.${k}\\b`).test(both))).toEqual([]);
});
