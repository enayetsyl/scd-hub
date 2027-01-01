/** STUB (chunk B0). Chunk S2 writes giving and corrections. */
import type { AppContext } from "../../../context";
import type { DistributionGiveResult } from "../types";

export interface GiveDistributionInput {
  sectionId: string;
  itemKey: string;
  rows: { studentId: string; qty: number; givenBefore: number }[];
  clientKey: string;
}
export interface CorrectDistributionInput {
  studentId: string;
  itemKey: string;
  newTotal: number;
  givenBefore: number;
  reasonBn: string;
  clientKey: string;
}
export interface ArabicBookInput { studentId: string; book?: string | null }

export async function giveDistribution(_ctx: AppContext, _input: GiveDistributionInput): Promise<DistributionGiveResult> {
  throw new Error("not built");
}
export async function correctDistribution(_ctx: AppContext, _input: CorrectDistributionInput): Promise<boolean> {
  throw new Error("not built");
}
export async function setDistributionArabicBook(_ctx: AppContext, _input: ArabicBookInput): Promise<boolean> {
  throw new Error("not built");
}
