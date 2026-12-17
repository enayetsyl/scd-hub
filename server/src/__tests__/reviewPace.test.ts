/**
 * Review pace reminder (.claude/plans/review-pace-reminder.md): the pure maths (computePace) and the Bangla
 * line (paceLineBn). DB-free. 2026-12-17 is a Thursday; Friday / Saturday are not school days, so the
 * fake calendar below is Sun-Thu.
 */
import { computePace, paceLineBn } from "../modules/review-program/services/ReviewPaceService";

jest.mock("../modules/review-program/services/ReviewHubService", () => ({ reviewHubForUser: jest.fn() }));
jest.mock("../modules/foundation/models/User", () => ({ User: {} }));
jest.mock("../modules/review-program/models/ReviewTask", () => ({ ReviewTask: {} }));
jest.mock("../modules/review-program/services/ReviewProgressService", () => {
  const actual = jest.requireActual("../modules/review-program/services/ReviewProgressService");
  return { ...actual, batchPlanDaily: jest.fn() };
});

const isSchoolDay = (k: string): boolean => {
  const d = new Date(`${k}T00:00:00Z`).getUTCDay();
  return d !== 5 && d !== 6;
};
const TODAY = "2026-12-17"; // Thursday
const TARGET = "2026-12-24"; // Thursday: Thu 17, Sun 20, Mon 21, Tue 22, Wed 23, Thu 24 = 6 school days
const base = { today: TODAY, targetKey: TARGET, windowStartKey: null, isSchoolDay };

/** `n` plans on each of the last `days` school days before today. */
function steady(n: number, days: number): Map<string, number> {
  const m = new Map<string, number>();
  let k = TODAY;
  let got = 0;
  while (got < days) {
    k = new Date(new Date(`${k}T00:00:00Z`).getTime() - 86_400_000).toISOString().slice(0, 10);
    if (!isSchoolDay(k)) continue;
    m.set(k, n);
    got += 1;
  }
  return m;
}

describe("computePace", () => {
  it("counts school days today..target (weekend skipped) and the needed pace", () => {
    const p = computePace({ ...base, plansLeft: 35, daily: new Map() });
    expect(p.schoolDaysLeft).toBe(6);
    expect(p.neededPerDay).toBe(6); // ceil(35 / 6)
    expect(p.status).toBe("NO_PACE");
    expect(p.pacePerDay).toBeNull();
    expect(p.shortfall).toBeNull();
  });

  it("is behind when the recent pace cannot clear the plans: shortfall = left - floor(pace x days)", () => {
    const p = computePace({ ...base, plansLeft: 35, daily: steady(2, 10) });
    expect(p.pacePerDay).toBe(2);
    expect(p.shortfall).toBe(23); // 35 - 2 x 6
    expect(p.status).toBe("BEHIND");
    expect(p.projectedFinishKey).toBeNull();
  });

  it("is on track when pace x days covers the plans; the finish is the Nth school day from today", () => {
    const p = computePace({ ...base, plansLeft: 10, daily: steady(3, 10) });
    expect(p.shortfall).toBe(0);
    expect(p.status).toBe("ON_TRACK");
    expect(p.projectedFinishKey).toBe("2026-12-22"); // ceil(10/3) = 4th school day: 17, 20, 21, 22
  });

  it("fewer than 3 completed school days is no pace", () => {
    const p = computePace({ ...base, plansLeft: 10, daily: steady(5, 10), windowStartKey: "2026-12-16" });
    expect(p.status).toBe("NO_PACE");
  });

  it("target passed, no target, and nothing left", () => {
    expect(computePace({ ...base, plansLeft: 4, daily: new Map(), targetKey: "2026-12-15" }).status).toBe("PASSED");
    expect(computePace({ ...base, plansLeft: 4, daily: new Map(), targetKey: null }).status).toBe("NO_TARGET");
    expect(computePace({ ...base, plansLeft: 0, daily: new Map() }).status).toBe("DONE");
  });

  it("the target day itself still counts as one day; a weekend-only stretch never divides by zero", () => {
    expect(computePace({ ...base, plansLeft: 5, daily: new Map(), targetKey: TODAY }).neededPerDay).toBe(5);
    const fri = computePace({ ...base, today: "2026-12-18", plansLeft: 5, daily: new Map(), targetKey: "2026-12-19" });
    expect(fri.schoolDaysLeft).toBe(0);
    expect(fri.neededPerDay).toBe(5);
  });
});

describe("paceLineBn", () => {
  it("behind", () => {
    const line = paceLineBn(computePace({ ...base, plansLeft: 35, daily: steady(2, 10) }));
    expect(line).toBe("লক্ষ্য ২৪ ডিসেম্বর। আপনার বাকি ৩৫টি পাঠ পরিকল্পনা। এখনকার গতিতে (দিনে ২টি) ২৪ ডিসেম্বরের মধ্যে ২৩টি বাকি থেকে যাবে। সময়মতো শেষ করতে প্রতিদিন ৬টি করে করুন।");
  });
  it("on track", () => {
    const line = paceLineBn(computePace({ ...base, plansLeft: 10, daily: steady(3, 10) }));
    expect(line).toBe("লক্ষ্য ২৪ ডিসেম্বর। বাকি ১০টি পাঠ পরিকল্পনা। এই গতিতে চললে ২২ ডিসেম্বরের মধ্যে শেষ হবে — চালিয়ে যান।");
  });
  it("no pace yet", () => {
    expect(paceLineBn(computePace({ ...base, plansLeft: 10, daily: new Map() }))).toBe("লক্ষ্য ২৪ ডিসেম্বর। বাকি ১০টি পাঠ পরিকল্পনা। প্রতিদিন ২টি করে করলে সময়মতো শেষ হবে।");
  });
  it("target passed", () => {
    expect(paceLineBn(computePace({ ...base, plansLeft: 4, daily: new Map(), targetKey: "2026-12-15" }))).toBe("লক্ষ্যের তারিখ (১৫ ডিসেম্বর) পেরিয়ে গেছে। বাকি ৪টি পাঠ পরিকল্পনা — আজই শেষ করুন।");
  });
  it("nothing left or no target gives no line", () => {
    expect(paceLineBn(computePace({ ...base, plansLeft: 0, daily: new Map() }))).toBeNull();
    expect(paceLineBn(computePace({ ...base, plansLeft: 3, daily: new Map(), targetKey: null }))).toBeNull();
  });
});
