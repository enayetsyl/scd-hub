/**
 * Eximus import resolvers (finance adoption S1). Upload a ledger CSV as text, read the dry-run
 * report, then apply it. RBAC reuses FIN-1 permissions: writing = finance_ledger:create (the
 * same action that records a posting), reading batches = finance_ledger:view. No new action.
 * Identity/operational plane; no corpus path (ADR-005).
 */
import mongoose from "mongoose";
import { builder } from "../../../schema";
import { pageRef } from "../../../pageRef";
import type { AppContext } from "../../../context";
import { ForbiddenError } from "../../../middleware/authz";
import type { FinanceActor } from "../services/FinanceLedgerService";
import { dryRun, apply, batchesPage, linkImportedStudents } from "../services/EximusImportService";
import { FinanceImportBatch, type IFinanceImportBatch } from "../models/FinanceImportBatch";
import { callerHasPermission } from "@scd/shared";
import { refreshOnlineAmbiguousLogged } from "../services/OnlineSettlementService";

const isControl = (ledger: string): boolean => ledger === "QARD_CONTROL" || ledger === "IOU_CONTROL";

/** Qard/IOU import (and the parties it creates) additionally needs qard:create (D-#799) on top of finance_ledger:create. */
export function assertQardCreate(ctx: AppContext, ledger: string): void {
  if (!isControl(ledger)) return;
  if (!ctx.auth || !callerHasPermission(ctx.auth, "qard:create")) throw new ForbiddenError("Qard/IOU আমদানির জন্য qard:create অনুমতি লাগে");
}

function actorOf(ctx: AppContext): FinanceActor {
  if (!ctx.auth) throw new ForbiddenError("Unauthenticated");
  return { userId: ctx.auth.userId, role: ctx.auth.role };
}

const CountsRef = builder.objectRef<IFinanceImportBatch["counts"]>("FinanceImportCounts");
CountsRef.implement({
  fields: (t) => ({
    rows: t.exposeInt("rows"),
    new: t.exposeInt("new"),
    duplicate: t.exposeInt("duplicate"),
    unmapped: t.exposeInt("unmapped"),
    skipped: t.exposeInt("skipped"),
    studentNotLinked: t.int({ resolve: (c) => c.studentNotFound }),
    invalid: t.exposeInt("invalid"),
    excluded: t.int({ resolve: (c) => c.excluded ?? 0 }),
  }),
});

const BatchRef = builder.objectRef<IFinanceImportBatch>("FinanceImportBatch");
BatchRef.implement({
  description: "One Eximus import run: who, when, file, ledger, counts and the dry-run report (finance adoption S1).",
  fields: (t) => ({
    id: t.id({ resolve: (b) => b._id.toString() }),
    system: t.exposeString("system"),
    ledger: t.exposeString("ledger"),
    branch: t.exposeString("branch"),
    fileName: t.exposeString("fileName"),
    status: t.exposeString("status"),
    counts: t.field({ type: CountsRef, resolve: (b) => b.counts }),
    reportJson: t.exposeString("reportJson"),
    createdAt: t.string({ resolve: (b) => b.createdAt.toISOString() }),
    appliedAt: t.string({ nullable: true, resolve: (b) => (b.appliedAt ? b.appliedAt.toISOString() : null) }),
    appliedPostings: t.int({ nullable: true, resolve: (b) => b.appliedCounts?.postings ?? null }),
    openingWritten: t.boolean({ nullable: true, resolve: (b) => b.appliedCounts?.opening ?? null }),
  }),
});

builder.mutationField("financeImportEximusDryRun", (t) =>
  t.field({
    type: BatchRef,
    description:
      "Read an Eximus ledger CSV (text) and return a dry-run batch whose reportJson lists new / duplicate / " +
      "unmapped / student-not-found rows, the opening balance and the running-balance check. Writes NO posting. " +
      "Qard/IOU ledgers (QARD_CONTROL / IOU_CONTROL) create QardIouEntry rows with parties resolved from the free text " +
      "(new parties are listed in the report and created only on apply). " +
      "Optional sidecar = lines `voucherNo,schoolId[,name]`; from/to = YYYY-MM-DD window. Requires finance_ledger:create.",
    authScopes: { hasPermission: "finance_ledger:create" },
    args: {
      csv: t.arg.string({ required: true }),
      fileName: t.arg.string({ required: true }),
      ledger: t.arg.string({ required: true }),
      branch: t.arg.string({ required: false }),
      sidecar: t.arg.string({ required: false }),
      aliases: t.arg.string({ required: false, description: "Qard/IOU ledgers: `alias,canonical` lines (party spellings the lead maps to one name)." }),
      openingSplit: t.arg.string({ required: false, description: "Qard/IOU ledgers: `party,amount` lines splitting the 1-Jan opening by person." }),
      from: t.arg.string({ required: false }),
      to: t.arg.string({ required: false }),
    },
    resolve: async (_root, args, ctx) => {
      assertQardCreate(ctx, args.ledger);
      return (await dryRun({ csvText: args.csv, fileName: args.fileName, ledger: args.ledger, branch: args.branch ?? null, sidecarText: args.sidecar ?? null, aliasText: args.aliases ?? null, openingSplitText: args.openingSplit ?? null, from: args.from ?? null, to: args.to ?? null }, actorOf(ctx))).batch;
    },
  }),
);

builder.mutationField("financeImportEximusApply", (t) =>
  t.field({
    type: BatchRef,
    description:
      "Apply a dry-run batch: append the NEW rows as postings (source EXIMUS) + the opening balance when none " +
      "exists for that date. Re-running the same file adds nothing. Requires finance_ledger:create. " +
      "Audited FINANCE_IMPORT_APPLIED.",
    authScopes: { hasPermission: "finance_ledger:create" },
    args: { batchId: t.arg.string({ required: true }) },
    resolve: async (_root, args, ctx) => {
      if (mongoose.isValidObjectId(args.batchId) && args.batchId) {
        const b = await FinanceImportBatch.findById(args.batchId).select("ledger").lean<{ ledger: string } | null>();
        if (b) assertQardCreate(ctx, b.ledger);
      }
      const applied = await apply(args.batchId, actorOf(ctx));
      // S3: new online receipts change what the matcher can decide — refresh the stored list (fire and log).
      if (applied.written > 0) void refreshOnlineAmbiguousLogged("CHANGE");
      return applied.batch;
    },
  }),
);

const BatchPageRef = pageRef("FinanceImportBatchPage", BatchRef);

builder.queryField("financeImportBatchesPage", (t) =>
  t.field({
    type: BatchPageRef,
    description: "One page of Eximus import batches, newest first (D-#761). Requires finance_ledger:view.",
    authScopes: { hasPermission: "finance_ledger:view" },
    args: { page: t.arg.int({ required: false }), pageSize: t.arg.int({ required: false }) },
    resolve: (_root, args) => batchesPage(args),
  }),
);

builder.mutationField("financeLinkImportedStudents", (t) =>
  t.int({
    description:
      "Link imported (EXIMUS) fee postings that have no student yet to their Student by school id — sets studentId " +
      "only where it is null and the id matches; nothing else changes, no reversal. Optional schoolId limits it to " +
      "one student. Returns how many were linked. Requires finance_ledger:create. Audited FINANCE_IMPORT_STUDENTS_LINKED.",
    authScopes: { hasPermission: "finance_ledger:create" },
    args: { schoolId: t.arg.string({ required: false }) },
    resolve: (_root, args, ctx) => linkImportedStudents(args.schoolId ?? null, actorOf(ctx)),
  }),
);
