/**
 * Which Quran groups have class on a holiday (ClassOpening). Callers ask only for a
 * day whose day type is HOLIDAY; with no opening row everything answers "none".
 * One query per call — never per group or per child.
 */
import { parseDateKey } from "../../attendance/dates";
import { ClassOpening } from "../models/ClassOpening";

export interface OpenGroup {
  groupId: string;
  startTime: string;
  endTime: string;
}

/** Friday and Saturday never open, whatever the row says. */
const isOpeningWeekday = (dateKey: string): boolean => parseDateKey(dateKey).getDay() <= 4;

/** The openings of a whole window in one query; the returned lookup does no I/O. */
export async function openingsBetween(fromKey: string, toKey: string): Promise<(dateKey: string) => OpenGroup[]> {
  const rows = await ClassOpening.find({ active: true, fromKey: { $lte: toKey }, toKey: { $gte: fromKey } })
    .sort({ startTime: 1 })
    .lean();
  return (dateKey) => {
    if (!isOpeningWeekday(dateKey)) return [];
    const open = new Map<string, OpenGroup>();
    for (const row of rows) {
      if (dateKey < row.fromKey || dateKey > row.toKey || row.exceptKeys?.includes(dateKey)) continue;
      for (const id of row.groupIds ?? []) {
        const groupId = id.toString();
        // Two rows naming one group: the earlier start wins, so it is one block.
        if (!open.has(groupId)) open.set(groupId, { groupId, startTime: row.startTime, endTime: row.endTime });
      }
    }
    return [...open.values()];
  };
}

export async function openGroupsOn(dateKey: string): Promise<OpenGroup[]> {
  if (!isOpeningWeekday(dateKey)) return [];
  return (await openingsBetween(dateKey, dateKey))(dateKey);
}
