type Cell = { itemKey: string; planned: number; given: number; missing: number };
type Child = { studentId: string; name: string; cells: Cell[] };
type GiveRow = { studentId: string; qty: number; givenBefore: number };
type Pending = { v: 1; sectionId: string; itemKey: string; rows: GiveRow[]; clientKey: string };

function parseCount(text: string, max: number): number | null {
  const trimmed = text.trim();
  if (trimmed === "") return null;
  let value = 0;
  for (const ch of trimmed) {
    const code = ch.charCodeAt(0);
    if (code >= 0x30 && code <= 0x39) {
      value = value * 10 + (code - 0x30);
    } else if (code >= 0x09e6 && code <= 0x09ef) {
      value = value * 10 + (code - 0x09e6);
    } else {
      return null;
    }
    if (value > max) return null;
  }
  return value;
}

const MAX_PRICE = 100000;

/** null = the price is left for later; undefined = not a whole number of Taka. */
function parsePrice(text: string): number | null | undefined {
  return text.trim() === "" ? null : parseCount(text, MAX_PRICE) ?? undefined;
}

function cellFor(child: Child, itemKey: string): Cell {
  const cell = child.cells.find((c) => c.itemKey === itemKey);
  if (cell) return { ...cell };
  return { itemKey, planned: 0, given: 0, missing: 0 };
}

function openChildren(children: Child[], itemKey: string): Child[] {
  return children.filter((child) => cellFor(child, itemKey).missing > 0);
}

/** False when nobody here is to get this item and nobody has it: then it is not offered. */
function usedInSection(children: Child[], itemKey: string): boolean {
  if (children.length === 0) return true;
  return children.some((child) => {
    const { planned, given } = cellFor(child, itemKey);
    return planned > 0 || given > 0;
  });
}

type Line = { needed: number; taken: number; waiting: number; given: number; returned: number; returnWaiting: number; left: number };

/** An account line with nothing on it: the section neither needs the item nor has ever had it. */
function isIdleLine(l: Line): boolean {
  return [l.needed, l.taken, l.waiting, l.given, l.returned, l.returnWaiting, l.left].every((n) => n === 0);
}

function isFirstRound(children: Child[], itemKey: string): boolean {
  return children.every((child) => cellFor(child, itemKey).given === 0);
}

function startPicks(children: Child[], itemKey: string): Record<string, number> {
  const first = isFirstRound(children, itemKey);
  const picks: Record<string, number> = {};
  for (const child of children) {
    const cell = cellFor(child, itemKey);
    picks[child.studentId] = first ? cell.missing : 0;
  }
  return picks;
}

function togglePick(
  picks: Record<string, number>,
  child: Child,
  itemKey: string
): Record<string, number> {
  const cell = cellFor(child, itemKey);
  const current = picks[child.studentId] ?? 0;
  const next = current > 0 ? 0 : cell.missing;
  return { ...picks, [child.studentId]: next };
}

function changePick(
  picks: Record<string, number>,
  child: Child,
  itemKey: string,
  delta: number
): Record<string, number> {
  const cell = cellFor(child, itemKey);
  const current = picks[child.studentId] ?? 0;
  const next = Math.max(0, Math.min(cell.missing, current + delta));
  return { ...picks, [child.studentId]: next };
}

function buildRows(
  children: Child[],
  itemKey: string,
  picks: Record<string, number>
): GiveRow[] {
  const rows: GiveRow[] = [];
  for (const child of children) {
    const cell = cellFor(child, itemKey);
    const qty = picks[child.studentId] ?? 0;
    if (qty > 0) {
      rows.push({ studentId: child.studentId, qty, givenBefore: cell.given });
    }
  }
  return rows;
}

function pickSummary(
  children: Child[],
  itemKey: string,
  picks: Record<string, number>
): { count: number; qty: number; leftOut: string[] } {
  let count = 0;
  let qty = 0;
  const leftOut: string[] = [];
  for (const child of children) {
    const cell = cellFor(child, itemKey);
    const pick = picks[child.studentId] ?? 0;
    if (pick > 0) {
      count += 1;
      qty += pick;
    } else if (cell.missing > 0) {
      leftOut.push(child.name);
    }
  }
  return { count, qty, leftOut };
}

/** Children who get some of what they still miss, but not all of it. */
function partPicks(
  children: Child[],
  itemKey: string,
  picks: Record<string, number>
): { name: string; qty: number; missing: number }[] {
  return children.flatMap((child) => {
    const { missing } = cellFor(child, itemKey);
    const qty = picks[child.studentId] ?? 0;
    return qty > 0 && qty < missing ? [{ name: child.name, qty, missing }] : [];
  });
}

function pendingKey(
  userId: string,
  sectionId: string,
  itemKey: string
): string {
  return `dst_pending_${userId}_${sectionId}_${itemKey}`;
}

/**
 * Rows are kept as [studentId, qty, givenBefore]: expo-secure-store advises at most 2048 bytes
 * a value, and with the field names a class of about 28 already passed it. This way 50 fit.
 */
function encodePending(p: Pending): string {
  return JSON.stringify({ ...p, rows: p.rows.map((r) => [r.studentId, r.qty, r.givenBefore]) });
}

function decodePending(raw: string | null): Pending | null {
  if (raw === null) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (
    typeof parsed !== "object" ||
    parsed === null ||
    Array.isArray(parsed)
  ) {
    return null;
  }
  const p = parsed as Record<string, unknown>;
  if (p.v !== 1) return null;
  if (typeof p.sectionId !== "string" || p.sectionId === "") return null;
  if (typeof p.itemKey !== "string" || p.itemKey === "") return null;
  if (typeof p.clientKey !== "string" || p.clientKey === "") return null;
  if (!Array.isArray(p.rows) || p.rows.length === 0) return null;
  const rows = p.rows.map((row: unknown) =>
    Array.isArray(row) ? { studentId: row[0], qty: row[1], givenBefore: row[2] } : row,
  );
  for (const row of rows) {
    if (
      typeof row !== "object" ||
      row === null ||
      Array.isArray(row)
    ) {
      return null;
    }
    const r = row as Record<string, unknown>;
    if (typeof r.studentId !== "string" || r.studentId === "") return null;
    if (typeof r.qty !== "number" || !Number.isInteger(r.qty) || r.qty < 1) return null;
    if (typeof r.givenBefore !== "number" || !Number.isInteger(r.givenBefore) || r.givenBefore < 0) return null;
  }
  return { ...p, rows } as Pending;
}

export {
  parseCount,
  parsePrice,
  cellFor,
  openChildren,
  usedInSection,
  isIdleLine,
  isFirstRound,
  startPicks,
  togglePick,
  changePick,
  buildRows,
  pickSummary,
  partPicks,
  pendingKey,
  encodePending,
  decodePending,
};
export type { Cell, Child, GiveRow, Pending };