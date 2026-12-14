/**
 * GlitchTip #98 (React #185 on the Mastery Review screen). A list-row component must not mount its
 * own urql useQuery on a key its siblings already read: in production urql pushes each mounting
 * query's result to every subscriber's setState synchronously, and dozens of cards in one commit
 * cross React's nested-update limit. The review screen reads the level words ONCE (the screen) and
 * passes them down; `GroupCard` (one per objective) must never call the hook itself.
 */
import { readFileSync } from "fs";
import path from "path";

const SCREEN = path.resolve(__dirname, "../../../app/src/screens/mastery/MasteryReviewScreen.tsx");
// Comments stripped: the explanation next to GroupCard names the hook on purpose.
const src = readFileSync(SCREEN, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

/** Body of a top-level `function Name(` up to the next top-level `function`/`export default function`. */
function bodyOf(name: string): string {
  const start = src.indexOf(`function ${name}(`);
  expect(start).toBeGreaterThan(-1);
  const next = src.slice(start + 1).search(/\n(?:export default )?function /);
  return next === -1 ? src.slice(start) : src.slice(start, start + 1 + next);
}

describe("MasteryReviewScreen query fan-out (GlitchTip #98)", () => {
  it("GroupCard and RowLine do not read level labels themselves", () => {
    expect(bodyOf("GroupCard")).not.toMatch(/useMasteryLevelLabels\(/);
    expect(bodyOf("RowLine")).not.toMatch(/useMasteryLevelLabels\(/);
  });

  it("the screen reads the level words once and hands them to GroupCard", () => {
    expect(src.match(/useMasteryLevelLabels\(/g)?.length).toBe(1);
    expect(src).toMatch(/<GroupCard[^>]*levels=\{levels\}/);
  });
});
