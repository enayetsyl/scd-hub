/** STUB (chunk B0): the signatures of chunk F1, which replaces this file. No imports. */
export type Cell = { itemKey: string; planned: number; given: number; missing: number };
export type Child = { studentId: string; name: string; cells: Cell[] };
export type GiveRow = { studentId: string; qty: number; givenBefore: number };
export type Pending = { v: 1; sectionId: string; itemKey: string; rows: GiveRow[]; clientKey: string };
type Picks = Record<string, number>;

const notBuilt = (): never => {
  throw new Error("not built");
};

export function parseCount(_text: string, _max: number): number | null { return notBuilt(); }
export function cellFor(_child: Child, _itemKey: string): Cell { return notBuilt(); }
export function openChildren(_children: Child[], _itemKey: string): Child[] { return notBuilt(); }
export function isFirstRound(_children: Child[], _itemKey: string): boolean { return notBuilt(); }
export function startPicks(_children: Child[], _itemKey: string): Picks { return notBuilt(); }
export function togglePick(_picks: Picks, _child: Child, _itemKey: string): Picks { return notBuilt(); }
export function changePick(_picks: Picks, _child: Child, _itemKey: string, _delta: number): Picks { return notBuilt(); }
export function buildRows(_children: Child[], _itemKey: string, _picks: Picks): GiveRow[] { return notBuilt(); }
export function pickSummary(_children: Child[], _itemKey: string, _picks: Picks): { count: number; qty: number; leftOut: string[] } { return notBuilt(); }
export function pendingKey(_userId: string, _sectionId: string, _itemKey: string): string { return notBuilt(); }
export function encodePending(_p: Pending): string { return notBuilt(); }
export function decodePending(_raw: string | null): Pending | null { return notBuilt(); }
