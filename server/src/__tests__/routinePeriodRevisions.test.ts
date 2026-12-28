/**
 * Period times that depend on the date: PeriodGrid.revisions + periodsOn, the slot views and the
 * schedule window chosen by date. DB-free (models mocked), fake data only.
 */
const CURRENT_2027 = "year-2027";
const windows = [
  { academicYearId: "year-2026", fromDate: new Date(2026, 0, 1), toDate: new Date(2026, 11, 31), season: "regular", dayStartMinutes: 450 },
  { academicYearId: CURRENT_2027, fromDate: new Date(2027, 0, 3), toDate: new Date(2027, 11, 31), season: "regular", dayStartMinutes: 420 },
];
jest.mock("../modules/foundation/services/currentYear", () => ({
  currentYearFilter: async () => ({ academicYearId: CURRENT_2027 }),
}));
jest.mock("../modules/routine/models/ScheduleWindow", () => ({
  ScheduleWindow: { find: () => ({ sort: () => ({ lean: async () => windows }) }) },
}));

const period = (number: number, durationMin: number) => ({ number, durationMin, isBreak: false, track: "general" as const, nameBn: "p" });
const eight = [1, 2, 3, 4, 5, 6, 7, 8].map((n) => period(n, 40));
const nine = [1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => period(n, 35));
const jan3 = new Date("2027-01-03"); // stored the way a date-only input is
const gridBase = { audienceKey: "class_1_5", season: "regular", classLevels: [1], periods: eight };
let grid: Record<string, unknown> = gridBase;
jest.mock("../modules/routine/models/PeriodGrid", () => ({
  PeriodGrid: { find: () => ({ lean: async () => [grid] }) },
}));
const named = (rows: unknown[]) => ({ select: () => ({ lean: async () => rows }) });
jest.mock("../modules/foundation/models/User", () => ({ User: { find: () => named([]) } }));
jest.mock("../modules/foundation/models/Class", () => ({ Class: { find: () => named([]) } }));
jest.mock("../modules/foundation/models/Section", () => ({ Section: { find: () => named([]) } }));
jest.mock("../modules/routine/models/SubjectGroup", () => ({ SubjectGroup: { find: () => named([]) } }));

import { periodsOn } from "../modules/routine/periods";
import { enrichRoutineSlots, enrichRoutineSlotsByDate } from "../modules/routine/slotView";
import { dayStartMinutesOn } from "../modules/routine/dayStart";

beforeEach(() => {
  grid = gridBase;
});

describe("periodsOn", () => {
  const later = [period(1, 30)];
  const revised = {
    periods: eight,
    revisions: [
      { effectiveFrom: new Date(2027, 2, 1), periods: later },
      { effectiveFrom: jan3, periods: nine },
    ],
  };

  test("a record without a revisions field, or with none, keeps its periods", () => {
    expect(periodsOn({ periods: eight }, new Date(2027, 5, 1))).toBe(eight);
    expect(periodsOn({ periods: eight, revisions: [] }, new Date(2027, 5, 1))).toBe(eight);
  });

  test("the day before, the day itself and after", () => {
    expect(periodsOn(revised, new Date("2027-01-02T23:00:00+06:00"))).toBe(eight);
    expect(periodsOn(revised, new Date(2027, 0, 3))).toBe(nine);
    expect(periodsOn(revised, new Date(2027, 1, 1))).toBe(nine);
  });

  test("two revisions: the newest one in force wins, in either order", () => {
    const reversed = { periods: eight, revisions: [...revised.revisions].reverse() };
    for (const g of [revised, reversed]) {
      expect(periodsOn(g, new Date(2027, 1, 28))).toBe(nine);
      expect(periodsOn(g, new Date(2027, 2, 1))).toBe(later);
    }
  });
});

describe("slot times", () => {
  const slot = (periodNumber: number) => ({ groupType: "section", periodNumber });

  test("period 9 gets a time from 3 January, not before", async () => {
    grid = { ...gridBase, revisions: [{ effectiveFrom: jan3, periods: nine }] };
    const [before] = await enrichRoutineSlots([slot(9)], new Date(2026, 11, 31));
    const [after] = await enrichRoutineSlots([slot(9)], new Date(2027, 0, 3));
    expect(before.startTime).toBeNull();
    expect([after.startTime, after.endTime]).toEqual(["11:40", "12:15"]);
  });

  test("one call for several dates gives each date its own times", async () => {
    grid = { ...gridBase, revisions: [{ effectiveFrom: jan3, periods: nine }] };
    const [[before], [after]] = await enrichRoutineSlotsByDate([slot(2)], [new Date(2026, 11, 31), new Date(2027, 0, 3)]);
    expect(before.startTime).toBe("08:10");
    expect(after.startTime).toBe("07:35");
  });

  test("a grid without revisions gives the same times on any date", async () => {
    const [[a], [b]] = await enrichRoutineSlotsByDate([slot(2)], [new Date(2026, 5, 1), new Date(2026, 11, 31)]);
    expect([a.startTime, a.endTime]).toEqual(["08:10", "08:50"]);
    expect([b.startTime, b.endTime]).toEqual(["08:10", "08:50"]);
  });
});

describe("day start after the year change", () => {
  test("a 2026 date keeps its 07:30 start while 2027 is current", async () => {
    expect(await dayStartMinutesOn(new Date(2026, 10, 20))).toBe(450);
    expect(await dayStartMinutesOn(new Date(2027, 0, 3))).toBe(420);
  });

  test("a date no window covers falls back to the current year's earliest window", async () => {
    expect(await dayStartMinutesOn(new Date(2027, 0, 1))).toBe(420);
  });
});
