/**
 * ReviewPaceService — "how far behind am I on lesson plans, and what pace finishes by the target?"
 * (owner 17 Dec 2026, .claude/plans/review-pace-reminder.md).
 *
 * LESSON PLANS only: `plansLeft` is the sum of the hub's PLAN rows (the same number the hub shows).
 * The target is the earliest batch targetDate among the reviewer's open plan tasks. The pace is the
 * plans this reviewer finished per SCHOOL day over the last 10 school days (projectFinish, items not
 * minutes; fewer than 3 school days = no pace). Today counts as a working day in `schoolDaysLeft`.
 *
 * `computePace` and `paceLineBn` are pure; `reviewPaceForUser` is the loader. Operational plane only.
 */
import { Types } from "mongoose";
import type { AuthPayload } from "../../../context";
import { bnNum } from "../../../lib/bnNum";
import { User } from "../../foundation/models/User";
import { ReviewTask } from "../models/ReviewTask";
import { dueDayBn } from "./ReviewBacklogService";
import { reviewHubForUser, type ReviewHubRow } from "./ReviewHubService";
import { addDaysKey, batchPlanDaily, buildSchoolDayFn, dhakaDateKey, projectFinish, type SchoolDayFn } from "./ReviewProgressService";

export type PaceStatus = "DONE" | "NO_TARGET" | "PASSED" | "NO_PACE" | "ON_TRACK" | "BEHIND";

export interface ReviewPace {
  plansLeft: number;
  targetKey: string | null;
  /** School days from today to the target, both inclusive. */
  schoolDaysLeft: number;
  /** Plans finished per school day (recent); null = no pace yet. */
  pacePerDay: number | null;
  neededPerDay: number | null;
  /** The school day the plans run out at the current pace (only when it is on or before the target). */
  projectedFinishKey: string | null;
  /** Plans that stay left at the target at the current pace; null without a pace. */
  shortfall: number | null;
  status: PaceStatus;
}

/** Pure: the maths. `daily` = plans finished per Dhaka day. */
export function computePace(input: {
  plansLeft: number;
  today: string;
  targetKey: string | null;
  daily: ReadonlyMap<string, number>;
  windowStartKey: string | null;
  isSchoolDay: SchoolDayFn;
}): ReviewPace {
  const { plansLeft, today, targetKey, isSchoolDay } = input;
  const none = { schoolDaysLeft: 0, pacePerDay: null, neededPerDay: null, projectedFinishKey: null, shortfall: null };
  if (plansLeft <= 0) return { plansLeft: 0, targetKey, ...none, status: "DONE" };
  if (!targetKey) return { plansLeft, targetKey, ...none, status: "NO_TARGET" };
  if (targetKey < today) return { plansLeft, targetKey, ...none, status: "PASSED" };

  const schoolDays: string[] = [];
  for (let k = today; k <= targetKey; k = addDaysKey(k, 1)) if (isSchoolDay(k)) schoolDays.push(k);
  const schoolDaysLeft = schoolDays.length;
  const neededPerDay = Math.ceil(plansLeft / Math.max(1, schoolDaysLeft));

  const pace = projectFinish({
    dailyMin: input.daily,
    remainingMin: plansLeft,
    today,
    targetKey,
    isSchoolDay,
    windowStartKey: input.windowStartKey,
  }).pacePerDay;
  if (pace === null) return { plansLeft, targetKey, schoolDaysLeft, pacePerDay: null, neededPerDay, projectedFinishKey: null, shortfall: null, status: "NO_PACE" };

  const shortfall = Math.max(0, plansLeft - Math.floor(pace * schoolDaysLeft));
  const nDays = Math.ceil(plansLeft / pace);
  const projectedFinishKey = shortfall === 0 ? schoolDays[Math.max(0, nDays - 1)] ?? null : null;
  return { plansLeft, targetKey, schoolDaysLeft, pacePerDay: pace, neededPerDay, projectedFinishKey, shortfall, status: shortfall > 0 ? "BEHIND" : "ON_TRACK" };
}

/** Pure: the short Bangla line; null when there is nothing to say (no plans left, or no target). */
export function paceLineBn(p: ReviewPace): string | null {
  if (p.plansLeft <= 0 || !p.targetKey) return null;
  const target = dueDayBn(p.targetKey);
  const left = bnNum(p.plansLeft);
  switch (p.status) {
    case "PASSED":
      return `লক্ষ্যের তারিখ (${target}) পেরিয়ে গেছে। বাকি ${left}টি পাঠ পরিকল্পনা — আজই শেষ করুন।`;
    case "NO_PACE":
      return `লক্ষ্য ${target}। বাকি ${left}টি পাঠ পরিকল্পনা। প্রতিদিন ${bnNum(p.neededPerDay ?? 0)}টি করে করলে সময়মতো শেষ হবে।`;
    case "ON_TRACK":
      return `লক্ষ্য ${target}। বাকি ${left}টি পাঠ পরিকল্পনা। এই গতিতে চললে ${dueDayBn(p.projectedFinishKey ?? p.targetKey)}ের মধ্যে শেষ হবে — চালিয়ে যান।`;
    case "BEHIND": {
      const pace = bnNum(Math.max(1, Math.round(p.pacePerDay ?? 0)));
      return `লক্ষ্য ${target}। আপনার বাকি ${left}টি পাঠ পরিকল্পনা। এখনকার গতিতে (দিনে ${pace}টি) ${target}ের মধ্যে ${bnNum(p.shortfall ?? 0)}টি বাকি থেকে যাবে। সময়মতো শেষ করতে প্রতিদিন ${bnNum(p.neededPerDay ?? 0)}টি করে করুন।`;
    }
    default:
      return null;
  }
}

/** Per-run memo so a loop over many reviewers reads each (program, batch) once. */
export type PaceCache = Map<string, Promise<unknown>>;

export interface PaceOptions {
  /** The person's hub rows, when the caller already read them (the daily reminder). */
  hubRows?: ReviewHubRow[];
  cache?: PaceCache;
}

async function authOf(userId: string): Promise<AuthPayload | null> {
  const u = await User.findById(userId).select("role additionalTemplates grantedPermissions revokedPermissions").lean();
  if (!u) return null;
  return {
    userId,
    role: u.role,
    additionalTemplates: u.additionalTemplates ?? [],
    grantedPermissions: u.grantedPermissions ?? [],
    revokedPermissions: u.revokedPermissions ?? [],
  } as AuthPayload;
}

async function planRowsOf(userId: string): Promise<ReviewHubRow[]> {
  const auth = await authOf(userId);
  if (!auth) return [];
  return (await reviewHubForUser(auth, { skipSchoolWide: true })).rows;
}

/** Lesson plans this person still has to review: the hub's PLAN rows, nothing else. */
export async function reviewPlansLeft(userId: string): Promise<number> {
  return (await planRowsOf(userId)).filter((r) => r.kind === "PLAN").reduce((n, r) => n + r.left, 0);
}

function memo<T>(cache: PaceCache | undefined, key: string, load: () => Promise<T>): Promise<T> {
  if (!cache) return load();
  let p = cache.get(key) as Promise<T> | undefined;
  if (!p) {
    p = load();
    cache.set(key, p);
  }
  return p;
}

export async function reviewPaceForUser(userId: string, now: Date = new Date(), opts: PaceOptions = {}): Promise<ReviewPace> {
  const rows = opts.hubRows ?? (await planRowsOf(userId));
  const plansLeft = rows.filter((r) => r.kind === "PLAN").reduce((n, r) => n + r.left, 0);
  const today = dhakaDateKey(now);
  if (plansLeft <= 0) return computePace({ plansLeft: 0, today, targetKey: null, daily: new Map(), windowStartKey: null, isSchoolDay: () => false });

  // The batches this person's open plan tasks belong to; the earliest target rules.
  const tasks = (await ReviewTask.find({ reviewerId: new Types.ObjectId(userId), kind: "PLAN_CHAPTER", status: { $in: ["OPEN", "SUBMITTED"] } })
    .select("programId batch")
    .lean()) as unknown as Array<{ programId: Types.ObjectId; batch: number }>;
  const pairs = [...new Map(tasks.map((t) => [`${t.programId.toString()}|${t.batch}`, { programId: t.programId.toString(), batch: t.batch }])).values()];
  const found = await Promise.all(
    pairs.map(async (p) => {
      const b = await memo(opts.cache, `daily:${p.programId}|${p.batch}`, () => batchPlanDaily(p.programId, p.batch));
      return { targetDate: b.targetDate, windowStartKey: b.windowStartKey, daily: b.byReviewer.get(userId) ?? new Map<string, number>() };
    }),
  );

  const targets = found.map((f) => f.targetDate).filter((k): k is string => !!k).sort();
  const targetKey = targets[0] ?? null;
  const daily = new Map<string, number>();
  for (const f of found) for (const [k, n] of f.daily) daily.set(k, (daily.get(k) ?? 0) + n);
  const starts = found.map((f) => f.windowStartKey).filter((k): k is string => !!k).sort();

  const to = targetKey && targetKey > today ? targetKey : addDaysKey(today, 1);
  const isSchoolDay = await memo(opts.cache, `days:${today}|${to}`, () => buildSchoolDayFn(addDaysKey(today, -70), to));
  return computePace({ plansLeft, today, targetKey, daily, windowStartKey: starts[0] ?? null, isSchoolDay });
}
