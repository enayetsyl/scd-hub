/**
 * Bank statement resolvers (finance adoption S2). Viewing = reconciliation:view; upload,
 * match, claim and ignore = reconciliation:create (the existing finance permissions).
 * Identity/operational plane; no corpus path (ADR-005). Dates cross as ISO strings.
 */
import { builder } from "../../../schema";
import type { AppContext } from "../../../context";
import { ForbiddenError } from "../../../middleware/authz";
import type { FinanceActor } from "../services/FinanceLedgerService";
import type { IBankStatementLine } from "../models/BankStatementLine";
import { refreshOnlineAmbiguousLogged } from "../services/OnlineSettlementService";
import {
  previewStatementImport,
  applyStatementImport,
  autoMatchMonth,
  statementLinesPage,
  statementSummary,
  candidatePostingsForLine,
  setManualMatch,
  setLineNotes,
  setLineIgnored,
  type StatementPreview,
  type StatementImportResult,
  type StatementSummary,
  type PostingCandidateRow,
} from "../services/BankStatementService";
import { pageRef } from "../../../pageRef";
import {
  pendingStatementUploadsPage,
  pendingLineNotes,
  statementRequestLines,
  type PendingBankChange,
  type StatementRequestLines,
} from "../services/BankStatementPendingService";

function actorOf(ctx: AppContext): FinanceActor {
  if (!ctx.auth) throw new ForbiddenError("Unauthenticated");
  return { userId: ctx.auth.userId, role: ctx.auth.role };
}

const LineRef = builder.objectRef<IBankStatementLine>("BankStatementLine");
LineRef.implement({
  description: "One line of the bank's own statement, with its match state (finance adoption S2).",
  fields: (t) => ({
    id: t.id({ resolve: (r) => r._id.toString() }),
    txnDate: t.string({ resolve: (r) => r.txnDate.toISOString() }),
    postDate: t.string({ nullable: true, resolve: (r) => r.postDate?.toISOString() ?? null }),
    particulars: t.exposeString("particulars"),
    instrumentNo: t.exposeString("instrumentNo"),
    debit: t.exposeFloat("debit"),
    credit: t.exposeFloat("credit"),
    balance: t.exposeFloat("balance"),
    matchStatus: t.exposeString("matchStatus"),
    onlineReceiptIds: t.stringList({ resolve: (r) => (r.onlineReceiptIds ?? []).map((i) => i.toString()) }),
    onlineFee: t.float({ resolve: (r) => r.onlineFee ?? 0 }),
    matchedPostingIds: t.stringList({ resolve: (r) => (r.matchedPostingIds ?? []).map((i) => i.toString()) }),
    claimedBy: t.string({ nullable: true, resolve: (r) => r.claimedBy ?? null }),
    eximusReceiptNo: t.string({ nullable: true, resolve: (r) => r.eximusReceiptNo ?? null }),
    note: t.string({ nullable: true, resolve: (r) => r.note ?? null }),
  }),
});

const LinePageRef = pageRef("BankStatementLinePage", LineRef);

const PreviewRef = builder.objectRef<StatementPreview>("BankStatementPreview");
PreviewRef.implement({
  fields: (t) => ({
    filename: t.exposeString("filename"),
    totalRows: t.exposeInt("totalRows"),
    newRows: t.exposeInt("newRows"),
    duplicateRows: t.exposeInt("duplicateRows"),
    skippedRows: t.exposeInt("skippedRows"),
    fromDate: t.string({ nullable: true, resolve: (r) => r.fromDate }),
    toDate: t.string({ nullable: true, resolve: (r) => r.toDate }),
    openingBalance: t.float({ nullable: true, resolve: (r) => r.openingBalance }),
    totalDebit: t.exposeFloat("totalDebit"),
    totalCredit: t.exposeFloat("totalCredit"),
    wouldAutoMatch: t.exposeInt("wouldAutoMatch"),
  }),
});

const ImportRef = builder.objectRef<StatementImportResult>("BankStatementImportResult");
ImportRef.implement({
  fields: (t) => ({
    batchId: t.exposeString("batchId"),
    inserted: t.exposeInt("inserted"),
    autoMatched: t.exposeInt("autoMatched"),
    duplicateRows: t.exposeInt("duplicateRows"),
    totalRows: t.exposeInt("totalRows"),
  }),
});

const SummaryRef = builder.objectRef<StatementSummary>("BankStatementSummary");
SummaryRef.implement({
  fields: (t) => ({
    month: t.exposeString("month"),
    total: t.exposeInt("total"),
    unmatched: t.exposeInt("unmatched"),
    auto: t.exposeInt("auto"),
    manual: t.exposeInt("manual"),
    ignored: t.exposeInt("ignored"),
    online: t.exposeInt("online"),
    totalDebit: t.exposeFloat("totalDebit"),
    totalCredit: t.exposeFloat("totalCredit"),
  }),
});

const CandidateRef = builder.objectRef<PostingCandidateRow>("BankStatementCandidate");
CandidateRef.implement({
  description: "An open BANK posting a statement line could be matched to (signed effect on the bank).",
  fields: (t) => ({
    id: t.exposeID("id"),
    date: t.string({ resolve: (r) => r.date.toISOString() }),
    kind: t.exposeString("kind"),
    amount: t.exposeFloat("amount"),
    note: t.string({ nullable: true, resolve: (r) => r.note }),
    voucherNo: t.string({ nullable: true, resolve: (r) => r.voucherNo }),
  }),
});

const PendingRef = builder.objectRef<PendingBankChange>("BankStatementPendingChange");
PendingRef.implement({
  description: "A statement upload or a line change waiting for the Principal.",
  fields: (t) => ({
    requestId: t.exposeID("requestId"),
    targetId: t.exposeString("targetId"),
    filename: t.string({ nullable: true, resolve: (r) => r.filename }),
    requestedByName: t.string({ nullable: true, resolve: (r) => r.requestedByName }),
    createdAt: t.string({ resolve: (r) => r.createdAt }),
  }),
});
const PendingPageRef = pageRef("BankStatementPendingPage", PendingRef);

const FileLineRef = builder.objectRef<StatementRequestLines["rows"][number]>("BankStatementRequestLine");
FileLineRef.implement({
  fields: (t) => ({
    txnDate: t.string({ resolve: (r) => r.txnDate.toISOString() }),
    particulars: t.exposeString("particulars"),
    instrumentNo: t.exposeString("instrumentNo"),
    debit: t.exposeFloat("debit"),
    credit: t.exposeFloat("credit"),
    balance: t.exposeFloat("balance"),
    isNew: t.exposeBoolean("isNew"),
  }),
});
const WarningRef = builder.objectRef<StatementRequestLines["warnings"][number]>("BankStatementWarning");
WarningRef.implement({
  description: "Something to read before allowing an upload. from/to are line dates (SKIPPED: from = number of rows).",
  fields: (t) => ({
    key: t.exposeString("key"),
    code: t.exposeString("code"),
    from: t.string({ nullable: true, resolve: (r) => r.from }),
    to: t.string({ nullable: true, resolve: (r) => r.to }),
  }),
});
const FileLinesRef = builder.objectRef<StatementRequestLines>("BankStatementRequestLines");
FileLinesRef.implement({
  fields: (t) => ({
    total: t.exposeInt("total"),
    page: t.exposeInt("page"),
    pageSize: t.exposeInt("pageSize"),
    rows: t.field({ type: [FileLineRef], resolve: (r) => r.rows }),
    warnings: t.field({ type: [WarningRef], resolve: (r) => r.warnings }),
  }),
});

// --- Queries (reconciliation:view) ------------------------------------------

builder.queryField("bankStatementPendingUploadsPage", (t) =>
  t.field({
    type: PendingPageRef,
    description: "Statement uploads waiting for the Principal, newest first, paged. Requires reconciliation:view.",
    authScopes: { hasPermission: "reconciliation:view" },
    args: { page: t.arg.int({ required: false }), pageSize: t.arg.int({ required: false }) },
    resolve: (_root, args) => pendingStatementUploadsPage({ page: args.page, pageSize: args.pageSize }),
  }),
);

builder.queryField("bankStatementPendingNotes", (t) =>
  t.field({
    type: [PendingRef],
    description: "Line-detail changes waiting for the Principal, for the lines shown. Requires reconciliation:view.",
    authScopes: { hasPermission: "reconciliation:view" },
    args: { lineIds: t.arg.stringList({ required: true }) },
    resolve: (_root, args) => pendingLineNotes(args.lineIds),
  }),
);

builder.queryField("bankStatementRequestLines", (t) =>
  t.field({
    type: FileLinesRef,
    description: "The lines (new ones first, paged, 50 at most) of the stored file of an upload request, with the warnings as they stand now. PRINCIPAL only.",
    authScopes: { hasPermission: "finance_ledger:reverse" },
    args: { requestId: t.arg.string({ required: true }), page: t.arg.int({ required: false }), pageSize: t.arg.int({ required: false }) },
    resolve: (_root, args, ctx) => statementRequestLines(args.requestId, { page: args.page, pageSize: args.pageSize }, actorOf(ctx)),
  }),
);

builder.queryField("bankStatementLinesPage", (t) =>
  t.field({
    type: LinePageRef,
    description:
      "One page of bank statement lines, unmatched first then newest day first (D-#761). Filters: month (YYYY-MM), " +
      "status (UNMATCHED|AUTO|MANUAL|IGNORED). Requires reconciliation:view.",
    authScopes: { hasPermission: "reconciliation:view" },
    args: {
      month: t.arg.string({ required: false }),
      status: t.arg.string({ required: false }),
      page: t.arg.int({ required: false }),
      pageSize: t.arg.int({ required: false }),
    },
    resolve: (_root, args) => statementLinesPage(args),
  }),
);

builder.queryField("bankStatementSummary", (t) =>
  t.field({
    type: SummaryRef,
    description: "Counts per match status + debit/credit totals for a month. Requires reconciliation:view.",
    authScopes: { hasPermission: "reconciliation:view" },
    args: { month: t.arg.string({ required: true }) },
    resolve: (_root, args) => statementSummary(args.month),
  }),
);

builder.queryField("bankStatementCandidates", (t) =>
  t.field({
    type: [CandidateRef],
    description: "Open BANK postings (±3 days, same direction) a line could be matched to. Requires reconciliation:view.",
    authScopes: { hasPermission: "reconciliation:view" },
    args: { lineId: t.arg.string({ required: true }) },
    resolve: (_root, args) => candidatePostingsForLine(args.lineId),
  }),
);

// --- Mutations (reconciliation:create) --------------------------------------

builder.mutationField("previewBankStatementImport", (t) =>
  t.field({
    type: PreviewRef,
    description: "Dry run of a bank statement upload (.xlsx/.csv, base64): new / duplicate counts. Writes nothing. Requires reconciliation:create.",
    authScopes: { hasPermission: "reconciliation:create" },
    args: { fileBase64: t.arg.string({ required: true }), filename: t.arg.string({ required: false }) },
    resolve: (_root, args) => previewStatementImport(args.fileBase64, args.filename ?? ""),
  }),
);

builder.mutationField("importBankStatement", (t) =>
  t.field({
    type: ImportRef,
    description: "Apply a bank statement upload: new lines inserted (a re-upload never duplicates), then auto-matched. Audited. PRINCIPAL only; others send requestFinanceChange(BANK_STATEMENT_IMPORT). Requires reconciliation:create.",
    authScopes: { hasPermission: "reconciliation:create" },
    args: { fileBase64: t.arg.string({ required: true }), filename: t.arg.string({ required: false }) },
    resolve: async (_root, args, ctx) => {
      const res = await applyStatementImport(args.fileBase64, args.filename ?? "", actorOf(ctx));
      // S3: refresh the "online receipts the matcher would not decide" list once per upload (writes no claim).
      // After the response is built — the upload does not wait for the full matcher; a failure is logged.
      void refreshOnlineAmbiguousLogged("UPLOAD");
      return res;
    },
  }),
);

builder.mutationField("autoMatchBankStatement", (t) =>
  t.field({
    type: "Int",
    description: "Re-run the auto-match over a month's unmatched lines; returns how many were paired. Requires reconciliation:create.",
    authScopes: { hasPermission: "reconciliation:create" },
    args: { month: t.arg.string({ required: true }) },
    resolve: (_root, args, ctx) => autoMatchMonth(args.month, actorOf(ctx)),
  }),
);

builder.mutationField("setBankStatementMatch", (t) =>
  t.field({
    type: LineRef,
    description: "Manually match a line to BANK postings (empty list clears the match). Requires reconciliation:create.",
    authScopes: { hasPermission: "reconciliation:create" },
    args: { lineId: t.arg.string({ required: true }), postingIds: t.arg.stringList({ required: true }) },
    resolve: (_root, args, ctx) => setManualMatch(args.lineId, args.postingIds, actorOf(ctx)),
  }),
);

builder.mutationField("updateBankStatementLine", (t) =>
  t.field({
    type: LineRef,
    description: "Set who a deposit came from, the Eximus receipt no and a note (omit = leave, empty = clear). Changing or clearing a filled claimant or receipt no is the Principal's. Requires reconciliation:create.",
    authScopes: { hasPermission: "reconciliation:create" },
    args: {
      lineId: t.arg.string({ required: true }),
      claimedBy: t.arg.string({ required: false }),
      eximusReceiptNo: t.arg.string({ required: false }),
      note: t.arg.string({ required: false }),
    },
    resolve: (_root, args, ctx) =>
      setLineNotes(args.lineId, { claimedBy: args.claimedBy, eximusReceiptNo: args.eximusReceiptNo, note: args.note }, actorOf(ctx)),
  }),
);

builder.mutationField("ignoreBankStatementLine", (t) =>
  t.field({
    type: LineRef,
    description: "Ignore a line (or bring an ignored one back to unmatched). Requires reconciliation:create.",
    authScopes: { hasPermission: "reconciliation:create" },
    args: { lineId: t.arg.string({ required: true }), ignored: t.arg.boolean({ required: true }) },
    resolve: (_root, args, ctx) => setLineIgnored(args.lineId, args.ignored, actorOf(ctx)),
  }),
);
