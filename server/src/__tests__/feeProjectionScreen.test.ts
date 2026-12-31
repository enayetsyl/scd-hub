/**
 * Fee projection app screen — source checks: the buttons sit behind the right `can(...)`,
 * the save confirms first, and every `finProj` text is shown somewhere.
 */
import { readFileSync } from "fs";
import path from "path";

const read = (file: string) => readFileSync(path.join(__dirname, "../../../app/src", file), "utf8");

const screen = read("screens/finance/FeeProjectionScreen.tsx");
const home = read("screens/finance/FinanceHomeScreen.tsx");
const tabs = read("navigation/AppTabs.tsx");

describe("fee projection screen", () => {
  test("the home button needs fee_projection:view", () => {
    expect(home).toMatch(/can\("fee_projection:view"\) \? \(\s*<Button title=\{STR\.finProjNav\}/);
  });

  test("the Finance tab opens for a fee_projection action", () => {
    expect(tabs).toMatch(/const canFinance = any\([^;]*featureActions\("fee_projection"\)[^;]*\);/);
  });

  test("both month buttons need fee_projection:complete_month", () => {
    expect(screen).toMatch(/can\("fee_projection:complete_month"\) && month\.canComplete \? \(\s*<Button title=\{STR\.finProjMarkComplete\}/);
    expect(screen).toMatch(/can\("fee_projection:complete_month"\) && month\.complete \? \(\s*<Button title=\{STR\.finProjReopen\}/);
  });

  test("the save is a mutation, asked for with a confirm, followed by a fresh read", () => {
    expect(screen).toContain("useMutation(SET_FINANCE_MONTH_COMPLETE)");
    expect(screen).toContain("useConfirm()");
    expect(screen.match(/await confirmAction\(/g)).toHaveLength(2);
    expect(screen).toContain('refetch({ requestPolicy: "network-only" })');
  });

  test("both outcomes of the save go to the toast", () => {
    expect(screen).toContain('if (res.error) return toast.show(friendlyError(res.error), "danger");');
    expect(screen).toContain('toast.show(complete ? STR.finProjSavedComplete : STR.finProjSavedReopen, "ok");');
    expect(screen).not.toMatch(/set(Error|Ok)\(/);
  });

  test("every finProj text is used", () => {
    const keys = [...new Set(read("lib/labels.ts").match(/\bfinProj\w+(?=:)/g))];
    expect(keys.length).toBeGreaterThan(30);
    const used = screen + home + tabs;
    expect(keys.filter((k) => !new RegExp(`STR\\.${k}\\b`).test(used))).toEqual([]);
  });
});
