/**
 * Typed GraphQL operations for the bank statement screen (finance adoption S2) over
 * server/src/modules/finance/resolvers/bankStatement.ts. Own module (like finance.ts) so
 * the finance operations file stays small. Field names match the server EXACTLY.
 */
import { gql } from "urql";

export type BankMatchStatusT = "UNMATCHED" | "AUTO" | "MANUAL" | "IGNORED" | "ONLINE";

export interface BankStatementLineT {
  id: string;
  txnDate: string;
  postDate: string | null;
  particulars: string;
  instrumentNo: string;
  debit: number;
  credit: number;
  balance: number;
  matchStatus: BankMatchStatusT;
  matchedPostingIds: string[];
  claimedBy: string | null;
  eximusReceiptNo: string | null;
  note: string | null;
}

export interface BankStatementSummaryT {
  month: string;
  total: number;
  unmatched: number;
  auto: number;
  manual: number;
  ignored: number;
  online: number;
  totalDebit: number;
  totalCredit: number;
}

export interface BankStatementCandidateT {
  id: string;
  date: string;
  kind: string;
  amount: number;
  note: string | null;
  voucherNo: string | null;
}

export interface BankStatementPreviewT {
  filename: string;
  totalRows: number;
  newRows: number;
  duplicateRows: number;
  skippedRows: number;
  fromDate: string | null;
  toDate: string | null;
  openingBalance: number | null;
  totalDebit: number;
  totalCredit: number;
  wouldAutoMatch: number;
}

const LINE_FIELDS = `id txnDate postDate particulars instrumentNo debit credit balance matchStatus matchedPostingIds claimedBy eximusReceiptNo note`;

export const BANK_STATEMENT_LINES_PAGE_QUERY = gql<
  { bankStatementLinesPage: { rows: BankStatementLineT[]; total: number; page: number; pageSize: number } },
  { month?: string | null; status?: string | null; page: number; pageSize: number }
>`
  query BankStatementLinesPage($month: String, $status: String, $page: Int, $pageSize: Int) {
    bankStatementLinesPage(month: $month, status: $status, page: $page, pageSize: $pageSize) {
      rows { ${LINE_FIELDS} }
      total
      page
      pageSize
    }
  }
`;

export const BANK_STATEMENT_SUMMARY_QUERY = gql<{ bankStatementSummary: BankStatementSummaryT }, { month: string }>`
  query BankStatementSummary($month: String!) {
    bankStatementSummary(month: $month) { month total unmatched auto manual ignored online totalDebit totalCredit }
  }
`;

export const BANK_STATEMENT_CANDIDATES_QUERY = gql<
  { bankStatementCandidates: BankStatementCandidateT[] },
  { lineId: string }
>`
  query BankStatementCandidates($lineId: String!) {
    bankStatementCandidates(lineId: $lineId) { id date kind amount note voucherNo }
  }
`;

export const PREVIEW_BANK_STATEMENT_IMPORT = gql<
  { previewBankStatementImport: BankStatementPreviewT },
  { fileBase64: string; filename?: string | null }
>`
  mutation PreviewBankStatementImport($fileBase64: String!, $filename: String) {
    previewBankStatementImport(fileBase64: $fileBase64, filename: $filename) {
      filename totalRows newRows duplicateRows skippedRows fromDate toDate openingBalance totalDebit totalCredit wouldAutoMatch
    }
  }
`;

export const IMPORT_BANK_STATEMENT = gql<
  { importBankStatement: { batchId: string; inserted: number; autoMatched: number; duplicateRows: number; totalRows: number } },
  { fileBase64: string; filename?: string | null }
>`
  mutation ImportBankStatement($fileBase64: String!, $filename: String) {
    importBankStatement(fileBase64: $fileBase64, filename: $filename) { batchId inserted autoMatched duplicateRows totalRows }
  }
`;

export const AUTO_MATCH_BANK_STATEMENT = gql<{ autoMatchBankStatement: number }, { month: string }>`
  mutation AutoMatchBankStatement($month: String!) {
    autoMatchBankStatement(month: $month)
  }
`;

export const SET_BANK_STATEMENT_MATCH = gql<
  { setBankStatementMatch: BankStatementLineT },
  { lineId: string; postingIds: string[] }
>`
  mutation SetBankStatementMatch($lineId: String!, $postingIds: [String!]!) {
    setBankStatementMatch(lineId: $lineId, postingIds: $postingIds) { ${LINE_FIELDS} }
  }
`;

export const UPDATE_BANK_STATEMENT_LINE = gql<
  { updateBankStatementLine: BankStatementLineT },
  { lineId: string; claimedBy?: string | null; eximusReceiptNo?: string | null; note?: string | null }
>`
  mutation UpdateBankStatementLine($lineId: String!, $claimedBy: String, $eximusReceiptNo: String, $note: String) {
    updateBankStatementLine(lineId: $lineId, claimedBy: $claimedBy, eximusReceiptNo: $eximusReceiptNo, note: $note) { ${LINE_FIELDS} }
  }
`;

export const IGNORE_BANK_STATEMENT_LINE = gql<
  { ignoreBankStatementLine: BankStatementLineT },
  { lineId: string; ignored: boolean }
>`
  mutation IgnoreBankStatementLine($lineId: String!, $ignored: Boolean!) {
    ignoreBankStatementLine(lineId: $lineId, ignored: $ignored) { ${LINE_FIELDS} }
  }
`;
