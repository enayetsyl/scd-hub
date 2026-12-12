/**
 * Typed GraphQL operations for "অনলাইন পেমেন্ট — ব্যাংকে এসেছে কি?" (finance adoption S3) over
 * server/src/modules/finance/resolvers/onlineSettlement.ts. Field names match the server EXACTLY.
 */
import { gql } from "urql";

export type OnlineStateT = "PENDING" | "SETTLED" | "SETTLED_MANUAL" | "BEFORE_STATEMENTS";

export interface OnlineReceiptT {
  postingId: string;
  date: string;
  schoolId: string | null;
  studentName: string | null;
  head: string;
  amount: number;
  voucherNo: string | null;
  state: OnlineStateT;
  bankDate: string | null;
  bankLineId: string | null;
  batchFee: number;
  batchSize: number;
  note: string | null;
  ageDays: number | null;
}

export interface OnlineTotalsT {
  pendingCount: number;
  pendingTotal: number;
  oldestPendingDate: string | null;
  oldestPendingAgeDays: number | null;
  settledCount: number;
  settledTotal: number;
  manualCount: number;
  beforeStatementsCount: number;
  beforeStatementsTotal: number;
}

export interface OnlineAmbiguousT {
  lineId: string;
  bankDate: string;
  credit: number;
  reason: string;
  candidateCount: number;
  candidateTotal: number;
}

export const ONLINE_RECEIPTS_PAGE_QUERY = gql<
  { onlineReceiptsPage: { rows: OnlineReceiptT[]; total: number; page: number; pageSize: number } },
  { month?: string | null; state?: string | null; page: number; pageSize: number }
>`
  query OnlineReceiptsPage($month: String, $state: String, $page: Int, $pageSize: Int) {
    onlineReceiptsPage(month: $month, state: $state, page: $page, pageSize: $pageSize) {
      rows { postingId date schoolId studentName head amount voucherNo state bankDate bankLineId batchFee batchSize note ageDays }
      total
      page
      pageSize
    }
  }
`;

export const ONLINE_SETTLEMENT_TOTALS_QUERY = gql<{ onlineSettlementTotals: OnlineTotalsT }, { month?: string | null }>`
  query OnlineSettlementTotals($month: String) {
    onlineSettlementTotals(month: $month) {
      pendingCount pendingTotal oldestPendingDate oldestPendingAgeDays settledCount settledTotal manualCount beforeStatementsCount beforeStatementsTotal
    }
  }
`;

export const ONLINE_SETTLEMENT_AMBIGUOUS_QUERY = gql<{ onlineSettlementAmbiguous: OnlineAmbiguousT[] }, Record<string, never>>`
  query OnlineSettlementAmbiguous {
    onlineSettlementAmbiguous { lineId bankDate credit reason candidateCount candidateTotal }
  }
`;

export const AUTO_SETTLE_ONLINE_PAYMENTS = gql<
  { autoSettleOnlinePayments: { settled: number; receiptsSettled: number; ambiguous: number } },
  Record<string, never>
>`
  mutation AutoSettleOnlinePayments {
    autoSettleOnlinePayments { settled receiptsSettled ambiguous }
  }
`;

export const SETTLE_ONLINE_RECEIPT_MANUAL = gql<{ settleOnlineReceiptManual: boolean }, { postingId: string; note: string }>`
  mutation SettleOnlineReceiptManual($postingId: String!, $note: String!) {
    settleOnlineReceiptManual(postingId: $postingId, note: $note)
  }
`;

export const UNSETTLE_ONLINE_RECEIPT = gql<{ unsettleOnlineReceipt: number }, { postingId: string; note?: string | null }>`
  mutation UnsettleOnlineReceipt($postingId: String!, $note: String) {
    unsettleOnlineReceipt(postingId: $postingId, note: $note)
  }
`;

export const SETTLE_ONLINE_RECEIPTS_TO_LINE = gql<{ settleOnlineReceiptsToLine: boolean }, { lineId: string; postingIds: string[] }>`
  mutation SettleOnlineReceiptsToLine($lineId: String!, $postingIds: [String!]!) {
    settleOnlineReceiptsToLine(lineId: $lineId, postingIds: $postingIds)
  }
`;

export const SETTLE_ONLINE_MONTH_MANUAL = gql<{ settleOnlineMonthManual: number }, { month: string; note: string }>`
  mutation SettleOnlineMonthManual($month: String!, $note: String!) {
    settleOnlineMonthManual(month: $month, note: $note)
  }
`;

export interface OnlineMonthBatchT {
  batchId: string;
  month: string;
  note: string;
  settledAt: string;
  count: number;
}

export const ONLINE_MONTH_SETTLE_BATCHES_QUERY = gql<{ onlineMonthSettleBatches: OnlineMonthBatchT[] }, { month: string | null }>`
  query OnlineMonthSettleBatches($month: String) {
    onlineMonthSettleBatches(month: $month) {
      batchId
      month
      note
      settledAt
      count
    }
  }
`;

export const UNDO_ONLINE_MONTH_SETTLE = gql<{ undoOnlineMonthSettle: number }, { batchId: string }>`
  mutation UndoOnlineMonthSettle($batchId: String!) {
    undoOnlineMonthSettle(batchId: $batchId)
  }
`;
