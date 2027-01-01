/** STUB (chunk B0). Chunk S3 writes the plan settings. */
import type { AppContext } from "../../../context";
import type { DistributionNumber } from "../types";

export interface SaveItemInput { itemKey?: string | null; nameBn: string; active: boolean }
export interface SetNumbersInput { sectionId: string; lines: DistributionNumber[] }
export interface SetTeacherInput { sectionId: string; teacherId?: string | null }
export interface SetExceptionInput { studentId: string; itemKey: string; qty?: number | null }

export async function saveDistributionItem(_ctx: AppContext, _input: SaveItemInput): Promise<boolean> {
  throw new Error("not built");
}
export async function setDistributionNumbers(_ctx: AppContext, _input: SetNumbersInput): Promise<boolean> {
  throw new Error("not built");
}
export async function setDistributionTeacher(_ctx: AppContext, _input: SetTeacherInput): Promise<boolean> {
  throw new Error("not built");
}
export async function setDistributionException(_ctx: AppContext, _input: SetExceptionInput): Promise<boolean> {
  throw new Error("not built");
}
