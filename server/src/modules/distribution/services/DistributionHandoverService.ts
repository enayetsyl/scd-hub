/** STUB (chunk B0). Chunk S2 writes the hand-overs. */
import type { AppContext } from "../../../context";
import type { Page } from "../../../lib/paging";
import type { DistributionHandoverRow, DistributionNumber } from "../types";

export interface HandoversPageArgs { sectionId?: string | null; page?: number | null; pageSize?: number | null }
export interface SendHandoverInput { sectionId: string; lines: DistributionNumber[]; noteBn?: string | null; clientKey: string }
export interface ConfirmHandoverInput { handoverId: string; lines: DistributionNumber[] }
export interface CancelHandoverInput { handoverId: string; reasonBn: string }

export async function distributionHandoversPage(_ctx: AppContext, _args: HandoversPageArgs): Promise<Page<DistributionHandoverRow>> {
  throw new Error("not built");
}
export async function handOverDistribution(_ctx: AppContext, _input: SendHandoverInput): Promise<DistributionHandoverRow> {
  throw new Error("not built");
}
export async function returnDistribution(_ctx: AppContext, _input: SendHandoverInput): Promise<DistributionHandoverRow> {
  throw new Error("not built");
}
export async function receiveDistribution(_ctx: AppContext, _input: ConfirmHandoverInput): Promise<DistributionHandoverRow> {
  throw new Error("not built");
}
export async function acceptDistributionReturn(_ctx: AppContext, _input: ConfirmHandoverInput): Promise<DistributionHandoverRow> {
  throw new Error("not built");
}
export async function cancelDistributionHandover(_ctx: AppContext, _input: CancelHandoverInput): Promise<DistributionHandoverRow> {
  throw new Error("not built");
}
