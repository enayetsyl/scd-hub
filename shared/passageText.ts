/**
 * The body of a passage (stimulus `content`) is plain text: line breaks matter (poems, dialogues), and some passages
 * hold a table written with "|" cells. One splitter so the printed paper and the app show the same thing.
 */
export type PassageSegment =
  | { kind: "text"; text: string }
  | { kind: "table"; rows: string[][]; hasHeader: boolean };

const isRow = (line: string) => /^\s*\|.*\|\s*$/.test(line);
const cellsOf = (line: string) => line.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((c) => c.trim());
const isRule = (cells: string[]) => cells.every((c) => /^:?-+:?$/.test(c));

/** Two or more "| a | b |" lines in a row are a table; everything else is text, its line breaks kept. */
export function splitPassageText(content: string): PassageSegment[] {
  const lines = content.replace(/\r\n?/g, "\n").split("\n");
  const out: PassageSegment[] = [];
  let text: string[] = [];
  const flush = () => {
    if (text.some((l) => l.trim() !== "")) out.push({ kind: "text", text: text.join("\n").replace(/^(\s*\n)+|\s+$/g, "") });
    text = [];
  };
  for (let i = 0; i < lines.length; ) {
    let end = i;
    while (end < lines.length && isRow(lines[end])) end += 1;
    if (end - i < 2) {
      text.push(lines[i]);
      i += 1;
      continue;
    }
    flush();
    const rows = lines.slice(i, end).map(cellsOf);
    out.push({ kind: "table", rows: rows.filter((r) => !isRule(r)), hasHeader: isRule(rows[1]) });
    i = end;
  }
  flush();
  return out;
}

/**
 * What stands above question `i` of a set, in the set's own order (the set PDF and the app's set screens):
 *   { seeNo: null } — the passage itself: this is the first question that uses it
 *   { seeNo: 3 }    — a line back to the passage above question 3: other questions stand in between
 *   null            — nothing: no passage, or it stands directly above in the same run of questions
 */
export function passagePlace(items: readonly { stimulusRef?: string | null }[], i: number): { seeNo: number | null } | null {
  const ref = items[i]?.stimulusRef;
  if (!ref) return null;
  const first = items.findIndex((x) => x.stimulusRef === ref);
  if (first === i) return { seeNo: null };
  return items.slice(first, i).every((x) => x.stimulusRef === ref) ? null : { seeNo: first + 1 };
}
