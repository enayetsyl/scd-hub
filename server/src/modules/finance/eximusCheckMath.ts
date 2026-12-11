/**
 * eximusCheckMath — PURE matching + day-figure math for the Eximus parallel check (finance
 * adoption S6). No DB, no clock — unit-tested directly. The service loads the rows and the app's
 * postings and hands them here; nothing in this file writes anything.
 *
 * Item match: each Eximus row ↔ one app ledger EFFECT (a posting fee line / income / expense /
 * transfer side / Qard-IOU side) of the same ledger with the same signed amount, a date within
 * ±1 day, a compatible head and a compatible student id. A pair is only made when it is
 * unambiguous: a group of candidates that are NOT all interchangeable is listed as ambiguous and
 * never guessed.
 */

export const AMOUNT_EPS = 0.005;
export const round2 = (n: number): number => Math.round(n * 100) / 100;
const sameAmount = (a: number, b: number): boolean => Math.abs(a - b) < AMOUNT_EPS;

/** One Eximus row as a comparable item (signed: + deposit, − withdrawal). */
export interface EximusItem {
  rowNo: number;
  dateKey: string;
  delta: number;
  /** Head key (FEE:TUITION, EXP:RENT, XFER, QARD …); null = the head has no rule (matches any head). */
  key: string | null;
  studentSchoolId: string | null;
  voucherNo: string;
  particulars: string;
  /** `sourceKey(branch, dateKey, voucherNo, lineNo)` — identifies an already-imported row. */
  srcKey: string | null;
}

/** One app ledger effect as a comparable item. */
export interface AppItem {
  /** posting / entry id + effect index (unique). */
  id: string;
  refId: string;
  refKind: "POSTING" | "QARD_IOU";
  dateKey: string;
  delta: number;
  key: string;
  studentSchoolId: string | null;
  /** Set when the app row IS an Eximus import for THIS ledger (same key as the Eximus row's srcKey). */
  srcKey: string | null;
  label: string;
}

export interface MatchedPair {
  eximus: EximusItem;
  app: AppItem;
  how: "IMPORTED" | "SAME_DAY" | "NEXT_DAY";
}

export interface AmbiguousGroup {
  eximus: EximusItem[];
  app: AppItem[];
}

export interface PossibleTypo {
  eximus: EximusItem;
  app: AppItem;
}

export interface MatchResult {
  matched: MatchedPair[];
  eximusOnly: EximusItem[];
  appOnly: AppItem[];
  ambiguous: AmbiguousGroup[];
  possibleTypos: PossibleTypo[];
}

const dayNo = (k: string): number => Math.round(new Date(`${k}T00:00:00Z`).getTime() / 86_400_000);

function keyCompat(e: EximusItem, a: AppItem): boolean {
  return e.key === null || e.key === a.key;
}
function studentCompat(e: EximusItem, a: AppItem): boolean {
  return !e.studentSchoolId || !a.studentSchoolId || e.studentSchoolId === a.studentSchoolId;
}

class UnionFind {
  private p: number[];
  constructor(n: number) {
    this.p = Array.from({ length: n }, (_, i) => i);
  }
  find(x: number): number {
    while (this.p[x] !== x) {
      this.p[x] = this.p[this.p[x]];
      x = this.p[x];
    }
    return x;
  }
  union(a: number, b: number): void {
    this.p[this.find(a)] = this.find(b);
  }
}

/**
 * Match Eximus items to app items. `eximus` / `app` should already be limited to the comparison
 * universe (the window ±1 day); the caller filters the unmatched lists to the window afterwards.
 */
export function matchItems(eximus: readonly EximusItem[], app: readonly AppItem[]): MatchResult {
  const matched: MatchedPair[] = [];
  const ambiguous: AmbiguousGroup[] = [];
  const usedE = new Set<number>();
  const usedA = new Set<number>();

  // 1) rows already imported from Eximus (same voucher/line key) are matched by identity.
  const appBySrc = new Map<string, number[]>();
  app.forEach((a, i) => {
    if (a.srcKey) appBySrc.set(a.srcKey, [...(appBySrc.get(a.srcKey) ?? []), i]);
  });
  eximus.forEach((e, ei) => {
    if (!e.srcKey) return;
    const list = (appBySrc.get(e.srcKey) ?? []).filter((i) => !usedA.has(i));
    if (list.length === 0) return;
    usedE.add(ei);
    usedA.add(list[0]);
    matched.push({ eximus: e, app: app[list[0]], how: "IMPORTED" });
  });

  // 2) field match: same day first, then ±1 day for what is left.
  for (const tol of [0, 1]) {
    const eIdx = eximus.map((_, i) => i).filter((i) => !usedE.has(i));
    const aIdx = app.map((_, i) => i).filter((i) => !usedA.has(i));
    if (!eIdx.length || !aIdx.length) break;
    const n = eIdx.length;
    const uf = new UnionFind(n + aIdx.length);
    const edge = new Set<string>();
    for (let x = 0; x < n; x++) {
      const e = eximus[eIdx[x]];
      for (let y = 0; y < aIdx.length; y++) {
        const a = app[aIdx[y]];
        if (!sameAmount(e.delta, a.delta)) continue;
        if (Math.abs(dayNo(e.dateKey) - dayNo(a.dateKey)) > tol) continue;
        if (!keyCompat(e, a) || !studentCompat(e, a)) continue;
        uf.union(x, n + y);
        edge.add(`${x}|${y}`);
      }
    }
    const groups = new Map<number, { es: number[]; as: number[] }>();
    for (let x = 0; x < n; x++) {
      const g = groups.get(uf.find(x)) ?? { es: [], as: [] };
      g.es.push(x);
      groups.set(uf.find(x), g);
    }
    for (let y = 0; y < aIdx.length; y++) {
      const g = groups.get(uf.find(n + y));
      if (g) g.as.push(y);
    }
    for (const g of groups.values()) {
      if (!g.es.length || !g.as.length) continue;
      const complete = g.es.every((x) => g.as.every((y) => edge.has(`${x}|${y}`)));
      if (!complete) {
        // not interchangeable → never guess; both sides leave the pool and are listed
        ambiguous.push({ eximus: g.es.map((x) => eximus[eIdx[x]]), app: g.as.map((y) => app[aIdx[y]]) });
        g.es.forEach((x) => usedE.add(eIdx[x]));
        g.as.forEach((y) => usedA.add(aIdx[y]));
        continue;
      }
      const es = [...g.es].sort((p, q) => eximus[eIdx[p]].rowNo - eximus[eIdx[q]].rowNo);
      const as = [...g.as].sort((p, q) => app[aIdx[p]].dateKey.localeCompare(app[aIdx[q]].dateKey) || app[aIdx[p]].id.localeCompare(app[aIdx[q]].id));
      const m = Math.min(es.length, as.length);
      for (let k = 0; k < m; k++) {
        const e = eximus[eIdx[es[k]]];
        const a = app[aIdx[as[k]]];
        usedE.add(eIdx[es[k]]);
        usedA.add(aIdx[as[k]]);
        matched.push({ eximus: e, app: a, how: e.dateKey === a.dateKey ? "SAME_DAY" : "NEXT_DAY" });
      }
    }
  }

  const eximusOnly = eximus.filter((_, i) => !usedE.has(i));
  const appOnly = app.filter((_, i) => !usedA.has(i));
  return { matched, eximusOnly, appOnly, ambiguous, possibleTypos: findPossibleTypos(eximusOnly, appOnly) };
}

/** Same day (±1), compatible head + student, same direction, different amount — and ONE candidate each way. */
function findPossibleTypos(eximusOnly: readonly EximusItem[], appOnly: readonly AppItem[]): PossibleTypo[] {
  const cand = (e: EximusItem, a: AppItem): boolean =>
    Math.sign(e.delta) === Math.sign(a.delta) &&
    !sameAmount(e.delta, a.delta) &&
    Math.abs(dayNo(e.dateKey) - dayNo(a.dateKey)) <= 1 &&
    keyCompat(e, a) &&
    e.key !== null &&
    studentCompat(e, a);
  const out: PossibleTypo[] = [];
  for (const e of eximusOnly) {
    const as = appOnly.filter((a) => cand(e, a));
    if (as.length !== 1) continue;
    if (eximusOnly.filter((e2) => cand(e2, as[0])).length !== 1) continue;
    out.push({ eximus: e, app: as[0] });
  }
  return out;
}

// --- Day figures ------------------------------------------------------------

export interface EximusDayInput {
  dateKey: string;
  /** Selected-branch rows' Σ(deposit − withdrawal) that day (excluded rows included). */
  branchNet: number;
  excludedNet: number;
  otherBranchesNet: number;
  /** The file's running balance after the day's last row (carried forward on quiet days). */
  closing: number;
  rows: number;
}

export interface DayFigure {
  dateKey: string;
  eximusNet: number; // comparable: branchNet − excludedNet
  excludedNet: number;
  otherBranchesNet: number;
  eximusClosing: number; // raw (all branches)
  /** Σ excluded + Σ other-branch up to and including this day: the part of eximusClosing the app never holds. */
  knownDifference: number;
  appNet: number;
  appClosing: number;
  /** appNet − eximusNet (zero = the day agrees). */
  netDifference: number;
  /** appClosing − (eximusClosing − knownDifference). */
  closingDifference: number;
  eximusRows: number;
  appRows: number;
  /** The day has anything in either system. */
  active: boolean;
  differs: boolean;
}

/** Build the per-day Eximus input for every calendar day in [fromKey, toKey]. */
export function eximusDays(
  rows: ReadonlyArray<{ dateKey: string; branchNet: number; excluded: boolean; other: boolean; balance: number }>,
  openingBalance: number,
  fromKey: string,
  toKey: string,
): Array<EximusDayInput & { cumExcluded: number; cumOther: number }> {
  const byDay = new Map<string, EximusDayInput>();
  const blank = (k: string): EximusDayInput => ({ dateKey: k, branchNet: 0, excludedNet: 0, otherBranchesNet: 0, closing: 0, rows: 0 });
  // cumulative known differences + last balance up to each day
  const sorted = [...rows].sort((a, b) => a.dateKey.localeCompare(b.dateKey)); // stable: file order within a day
  let cumExcluded = 0;
  let cumOther = 0;
  let balance = openingBalance;
  const cumAtEnd = new Map<string, { cumExcluded: number; cumOther: number; balance: number }>();
  for (const r of sorted) {
    const d = byDay.get(r.dateKey) ?? blank(r.dateKey);
    d.rows += 1;
    if (r.other) {
      d.otherBranchesNet = round2(d.otherBranchesNet + r.branchNet);
      cumOther = round2(cumOther + r.branchNet);
    } else {
      d.branchNet = round2(d.branchNet + r.branchNet);
      if (r.excluded) {
        d.excludedNet = round2(d.excludedNet + r.branchNet);
        cumExcluded = round2(cumExcluded + r.branchNet);
      }
    }
    balance = r.balance;
    byDay.set(r.dateKey, d);
    cumAtEnd.set(r.dateKey, { cumExcluded, cumOther, balance });
  }
  const out: Array<EximusDayInput & { cumExcluded: number; cumOther: number }> = [];
  let last = { cumExcluded: 0, cumOther: 0, balance: openingBalance };
  // carry the state in from before the window
  for (const [k, v] of [...cumAtEnd].sort((a, b) => a[0].localeCompare(b[0]))) if (k < fromKey) last = v;
  for (let t = dayNo(fromKey); t <= dayNo(toKey); t++) {
    const k = new Date(t * 86_400_000).toISOString().slice(0, 10);
    const d = byDay.get(k) ?? blank(k);
    const at = cumAtEnd.get(k);
    if (at) last = at;
    out.push({ ...d, closing: last.balance, cumExcluded: last.cumExcluded, cumOther: last.cumOther });
  }
  return out;
}

/** Combine the Eximus day input with the app's net + closing into the day figure. */
export function dayFigure(
  e: EximusDayInput & { cumExcluded: number; cumOther: number },
  appNet: number,
  appClosing: number,
  appRows: number,
): DayFigure {
  const eximusNet = round2(e.branchNet - e.excludedNet);
  const knownDifference = round2(e.cumExcluded + e.cumOther);
  const netDifference = round2(appNet - eximusNet);
  const closingDifference = round2(appClosing - (e.closing - knownDifference));
  return {
    dateKey: e.dateKey,
    eximusNet,
    excludedNet: e.excludedNet,
    otherBranchesNet: e.otherBranchesNet,
    eximusClosing: round2(e.closing),
    knownDifference,
    appNet: round2(appNet),
    appClosing: round2(appClosing),
    netDifference,
    closingDifference,
    eximusRows: e.rows,
    appRows,
    active: e.rows > 0 || appRows > 0,
    differs: Math.abs(netDifference) >= AMOUNT_EPS,
  };
}
