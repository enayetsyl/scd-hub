/** STUB (chunk B0). Chunk S1 writes the reads. */
import type { AppContext } from "../../../context";
import type { Page } from "../../../lib/paging";
import type {
  DistributionAccount, DistributionChild, DistributionMissingRow, DistributionOverview, DistributionSectionView,
} from "../types";

export interface DistributionMissingArgs {
  sectionId?: string | null;
  itemKey?: string | null;
  page?: number | null;
  pageSize?: number | null;
}

export async function distributionOverview(_ctx: AppContext): Promise<DistributionOverview | null> {
  throw new Error("not built");
}
export async function distributionSection(_ctx: AppContext, _sectionId: string): Promise<DistributionSectionView> {
  throw new Error("not built");
}
export async function distributionAccount(_ctx: AppContext, _sectionId: string): Promise<DistributionAccount> {
  throw new Error("not built");
}
export async function distributionMissingPage(_ctx: AppContext, _args: DistributionMissingArgs): Promise<Page<DistributionMissingRow>> {
  throw new Error("not built");
}
export async function distributionChild(_ctx: AppContext, _studentId: string): Promise<DistributionChild> {
  throw new Error("not built");
}
