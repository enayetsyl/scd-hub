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

/** A listed group is capped at GROUP_CAP rows a side; `moreEximus` / `moreApp` count the rows left out of the list. */
export const GROUP_CAP = 20;
export interface AmbiguousGroup {
  eximus: EximusItem[];
  app: AppItem[];
  moreEximus: number;
  moreApp: number;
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

const dayCache = new Map<string, number>();
/** Day number of a YYYY-MM-DD key, worked out once per distinct key. */
const dayNo = (k: string): number => {
  let n = dayCache.get(k);
  if (n === undefined) {
    n = Math.round(new Date(`${k}T00:00:00Z`).getTime() / 86_400_000);
    dayCache.set(k, n);
  }
  return n;
};
const cents = (n: number): number => Math.round(n * 100);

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

const sameItem = (p: { dateKey: string; delta: number; studentSchoolId: string | null; key: string | null }, q: typeof p): boolean =>
  p.dateKey === q.dateKey && sameAmount(p.delta, q.delta) && p.key === q.key && (p.studentSchoolId ?? "") === (q.studentSchoolId ?? "");

/**
 * Settle one connected group: returns the (eximus, app) index pairs, or null when pairing would be a guess.
 *  - equal sizes: pair when a complete pairing over the links exists (nothing is left over, so no item is
 *    chosen over another; a chain E1(D)–A1(D+1), E2(D+1)–A2(D+2) is forced to E1–A1, E2–A2). No complete
 *    pairing → ambiguous.
 *  - unequal sizes: items are left over on the bigger side, so which one is left over is only safe when the
 *    bigger side's items are interchangeable (same date, amount, head and student id). Otherwise ambiguous.
 */
function settleGroup<E extends EximusItem, A extends AppItem>(
  es: number[],
  as: number[],
  adj: number[][],
  eOf: (x: number) => E,
  aOf: (y: number) => A,
): Array<[number, number]> | null {
  const eSorted = [...es].sort((p, q) => eOf(p).dateKey.localeCompare(eOf(q).dateKey) || eOf(p).rowNo - eOf(q).rowNo);
  const dist = (x: number, y: number): number => Math.abs(dayNo(eOf(x).dateKey) - dayNo(aOf(y).dateKey));
  const cand = new Map<number, number[]>(eSorted.map((x) => [x, [...adj[x]].sort((p, q) => dist(x, p) - dist(x, q) || aOf(p).dateKey.localeCompare(aOf(q).dateKey) || aOf(p).id.localeCompare(aOf(q).id))]));
  if (es.length === as.length) {
    // Kuhn's augmenting paths: a complete pairing, preferring the nearest dates
    const owner = new Map<number, number>();
    const tryX = (x: number, seen: Set<number>): boolean => {
      for (const y of cand.get(x) ?? []) {
        if (seen.has(y)) continue;
        seen.add(y);
        const o = owner.get(y);
        if (o === undefined || tryX(o, seen)) {
          owner.set(y, x);
          return true;
        }
      }
      return false;
    };
    for (const x of eSorted) if (!tryX(x, new Set())) return null;
    return [...owner].map(([y, x]) => [x, y] as [number, number]);
  }
  const bigIsE = es.length > as.length;
  const big = bigIsE ? es.map((x) => eOf(x)) : as.map((y) => aOf(y));
  if (!big.every((it) => sameItem(it, big[0]))) return null;
  // interchangeable bigger side → every smaller item links to all of it; pair in date order
  const smaller = bigIsE ? [...as].sort((p, q) => aOf(p).dateKey.localeCompare(aOf(q).dateKey) || aOf(p).id.localeCompare(aOf(q).id)) : eSorted;
  const bigger = bigIsE ? eSorted : [...as].sort((p, q) => aOf(p).dateKey.localeCompare(aOf(q).dateKey) || aOf(p).id.localeCompare(aOf(q).id));
  return smaller.map((s, k) => (bigIsE ? [bigger[k], s] : [s, bigger[k]]) as [number, number]);
}

/**
 * Match Eximus items to app items. `eximus` / `app` should already be limited to the comparison
 * universe (the window ±1 day); the caller filters the unmatched lists to the window afterwards.
 */
export function matchItems(eximus: readonly EximusItem[], app: readonly AppItem[], inWindow?: (dateKey: string) => boolean): MatchResult {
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

  // 2) field match, in two passes over the rows not yet paired. Every link is same ledger + amount, a compatible head +
  //    student id and a date within the pass's reach. Connected components are the groups, settled by `settleGroup`.
  //    Pass 1 (SAME DAY): a group is paired only when nothing is guessed; anything else is left for pass 2, untouched.
  //    Pass 2 (±1 DAY, only the rows pass 1 left over): a group that cannot be settled is listed as ambiguous, never guessed.
  //    Rows still without a partner are eximusOnly / appOnly.
  const settle = (reach: 0 | 1, listAmbiguous: boolean): void => {
    const eIdx = eximus.map((_, i) => i).filter((i) => !usedE.has(i));
    const aIdx = app.map((_, i) => i).filter((i) => !usedA.has(i));
    const n = eIdx.length;
    // app rows bucketed by (amount in cents, day): each Eximus row looks at day−reach … day+reach only
    const bucket = new Map<string, number[]>();
    aIdx.forEach((ai, y) => {
      const key = `${cents(app[ai].delta)}|${dayNo(app[ai].dateKey)}`;
      const l = bucket.get(key);
      if (l) l.push(y);
      else bucket.set(key, [y]);
    });
    const uf = new UnionFind(n + aIdx.length);
    const adj: number[][] = Array.from({ length: n }, () => []);
    for (let x = 0; x < n; x++) {
      const e = eximus[eIdx[x]];
      const day = dayNo(e.dateKey);
      for (let dd = -reach; dd <= reach; dd++) {
        for (const y of bucket.get(`${cents(e.delta)}|${day + dd}`) ?? []) {
          const a = app[aIdx[y]];
          if (!keyCompat(e, a) || !studentCompat(e, a)) continue;
          uf.union(x, n + y);
          adj[x].push(y);
        }
      }
    }
    const groups = new Map<number, { es: number[]; as: number[] }>();
    const grp = (r: number): { es: number[]; as: number[] } => {
      const g = groups.get(r) ?? { es: [], as: [] };
      groups.set(r, g);
      return g;
    };
    for (let x = 0; x < n; x++) if (adj[x].length) grp(uf.find(x)).es.push(x);
    const linkedA = new Set<number>();
    adj.forEach((l) => l.forEach((y) => linkedA.add(y)));
    for (const y of linkedA) grp(uf.find(n + y)).as.push(y);

    for (const g of groups.values()) {
      const pairs = settleGroup(g.es, g.as, adj, (x) => eximus[eIdx[x]], (y) => app[aIdx[y]]);
      if (!pairs) {
        if (!listAmbiguous) continue; // pass 1: leave the group for pass 2
        // never guess; both sides leave the pool and are listed together (capped)
        const gE = g.es.map((x) => eximus[eIdx[x]]);
        const gA = g.as.map((y) => app[aIdx[y]]);
        g.es.forEach((x) => usedE.add(eIdx[x]));
        g.as.forEach((y) => usedA.add(aIdx[y]));
        if (inWindow) {
          // decide BEFORE the cap whether the group touches the window; list the in-window rows first so the cap never hides them
          if (!gE.some((e) => inWindow(e.dateKey)) && !gA.some((a) => inWindow(a.dateKey))) continue;
          const first = <T extends { dateKey: string }>(l: T[]): T[] => [...l.filter((t) => inWindow(t.dateKey)), ...l.filter((t) => !inWindow(t.dateKey))];
          gE.splice(0, gE.length, ...first(gE));
          gA.splice(0, gA.length, ...first(gA));
        }
        ambiguous.push({ eximus: gE.slice(0, GROUP_CAP), app: gA.slice(0, GROUP_CAP), moreEximus: Math.max(0, gE.length - GROUP_CAP), moreApp: Math.max(0, gA.length - GROUP_CAP) });
        continue;
      }
      for (const [x, y] of pairs) {
        const e = eximus[eIdx[x]];
        const a = app[aIdx[y]];
        usedE.add(eIdx[x]);
        usedA.add(aIdx[y]);
        matched.push({ eximus: e, app: a, how: e.dateKey === a.dateKey ? "SAME_DAY" : "NEXT_DAY" });
      }
    }
  };
  settle(0, false);
  settle(1, true);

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
  /** eximusClosing − knownDifference (+ the gap before the period, added by the service): what the app should equal. */
  adjustedClosing: number;
  /** appClosing − adjustedClosing. */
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
    adjustedClosing: round2(e.closing - knownDifference),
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
