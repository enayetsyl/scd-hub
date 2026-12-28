import { ScheduleWindow, type IScheduleWindow } from "./models/ScheduleWindow";
import { currentYearFilter } from "../foundation/services/currentYear";
import { windowFor } from "./schedule";

/** Fallback when no window exists at all (07:00 = 420). */
export const DEFAULT_DAY_START_MINUTES = 420;

/**
 * The regular-season ScheduleWindow in force ON `on` (date-only, inclusive), so a mid-year start-time
 * change (e.g. 07:00 → 07:30 from 15 Nov 2026, owner) takes effect on its own date. Chosen by the date
 * alone, whichever academic year is current, so a 2026 date keeps its 2026 start after the year change.
 * Falls back to the earliest regular window of the current year when no window covers the day.
 */
export async function regularWindowOn(on: Date = new Date()): Promise<IScheduleWindow | null> {
  const wins = (await ScheduleWindow.find({ season: "regular", active: true })
    .sort({ fromDate: 1 })
    .lean()) as unknown as IScheduleWindow[];
  const hit = windowFor(on, wins);
  if (hit) return hit;
  const { academicYearId } = await currentYearFilter();
  return wins.find((w) => !academicYearId || String(w.academicYearId) === String(academicYearId)) ?? null;
}

/** Minutes from midnight at which the school day starts on `on`. */
export async function dayStartMinutesOn(on: Date = new Date()): Promise<number> {
  return (await regularWindowOn(on))?.dayStartMinutes ?? DEFAULT_DAY_START_MINUTES;
}
