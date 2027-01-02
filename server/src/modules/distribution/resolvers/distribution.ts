/**
 * Giving out books and supplies: the whole GraphQL surface (docs/prd-distribution.md).
 * First gate = the permission here; second gate (own section or view_all / edit_all) = the services.
 */
import { builder } from "../../../schema";
import { pageRef } from "../../../pageRef";
import {
  distributionAccount, distributionChild, distributionMissingPage, distributionOverview, distributionSection,
} from "../services/DistributionReadService";
import { correctDistribution, giveDistribution, setDistributionArabicBook } from "../services/DistributionGiveService";
import {
  acceptDistributionReturn, cancelDistributionHandover, distributionHandoversPage, handOverDistribution,
  receiveDistribution, returnDistribution,
} from "../services/DistributionHandoverService";
import {
  saveDistributionItem, setDistributionException, setDistributionNumbers, setDistributionTeacher,
} from "../services/DistributionPlanService";
import type {
  DistributionItem,
  DistributionNumber,
  DistributionItemTotal,
  DistributionSectionSummary,
  DistributionOverview,
  DistributionCell,
  DistributionChildRow,
  DistributionLeftChild,
  DistributionSectionView,
  DistributionAccountLine,
  DistributionAccount,
  DistributionMissingRow,
  DistributionEntryRow,
  DistributionChild,
  DistributionHandoverLine,
  DistributionHandoverRow,
  DistributionGiveConflict,
  DistributionGiveResult,
} from "../types";
import { DistributionAmountRef } from "./distributionAmount";

// --- Output types -----------------------------------------------------------

const DistributionItemRef = builder.objectRef<DistributionItem>("DistributionItem");
DistributionItemRef.implement({
  fields: (t) => ({
    key: t.exposeString("key"),
    nameBn: t.exposeString("nameBn"),
    order: t.exposeInt("order"),
    active: t.exposeBoolean("active"),
  }),
});

const DistributionNumberRef = builder.objectRef<DistributionNumber>("DistributionNumber");
DistributionNumberRef.implement({
  fields: (t) => ({
    itemKey: t.exposeString("itemKey"),
    qty: t.exposeInt("qty"),
  }),
});

const DistributionItemTotalRef = builder.objectRef<DistributionItemTotal>("DistributionItemTotal");
DistributionItemTotalRef.implement({
  fields: (t) => ({
    itemKey: t.exposeString("itemKey"),
    planned: t.exposeInt("planned"),
    given: t.exposeInt("given"),
    missing: t.exposeInt("missing"),
  }),
});

const DistributionSectionSummaryRef = builder.objectRef<DistributionSectionSummary>("DistributionSectionSummary");
DistributionSectionSummaryRef.implement({
  fields: (t) => ({
    sectionId: t.exposeString("sectionId"),
    classLevel: t.exposeInt("classLevel"),
    sectionNameBn: t.exposeString("sectionNameBn"),
    teacherId: t.string({ nullable: true, resolve: (p) => p.teacherId }),
    teacherName: t.string({ nullable: true, resolve: (p) => p.teacherName }),
    childCount: t.exposeInt("childCount"),
    totals: t.field({ type: [DistributionItemTotalRef], resolve: (p) => p.totals }),
    planned: t.exposeInt("planned"),
    given: t.exposeInt("given"),
    missing: t.exposeInt("missing"),
    childrenMissing: t.exposeInt("childrenMissing"),
    waitingToReceive: t.exposeInt("waitingToReceive"),
    waitingReturns: t.exposeInt("waitingReturns"),
  }),
});

const DistributionOverviewRef = builder.objectRef<DistributionOverview>("DistributionOverview");
DistributionOverviewRef.implement({
  fields: (t) => ({
    planId: t.exposeString("planId"),
    academicYearId: t.exposeString("academicYearId"),
    yearLabel: t.exposeString("yearLabel"),
    items: t.field({ type: [DistributionItemRef], resolve: (p) => p.items }),
    sections: t.field({ type: [DistributionSectionSummaryRef], resolve: (p) => p.sections }),
    totals: t.field({ type: [DistributionItemTotalRef], resolve: (p) => p.totals }),
  }),
});

const DistributionCellRef = builder.objectRef<DistributionCell>("DistributionCell");
DistributionCellRef.implement({
  fields: (t) => ({
    itemKey: t.exposeString("itemKey"),
    planned: t.exposeInt("planned"),
    given: t.exposeInt("given"),
    missing: t.exposeInt("missing"),
    exception: t.exposeBoolean("exception"),
  }),
});

const DistributionChildRowRef = builder.objectRef<DistributionChildRow>("DistributionChildRow");
DistributionChildRowRef.implement({
  fields: (t) => ({
    studentId: t.exposeString("studentId"),
    schoolId: t.exposeString("schoolId"),
    name: t.exposeString("name"),
    arabicBook: t.string({ nullable: true, resolve: (p) => p.arabicBook }),
    cells: t.field({ type: [DistributionCellRef], resolve: (p) => p.cells }),
  }),
});

const DistributionLeftChildRef = builder.objectRef<DistributionLeftChild>("DistributionLeftChild");
DistributionLeftChildRef.implement({
  fields: (t) => ({
    studentId: t.exposeString("studentId"),
    schoolId: t.exposeString("schoolId"),
    name: t.exposeString("name"),
  }),
});

const DistributionSectionViewRef = builder.objectRef<DistributionSectionView>("DistributionSectionView");
DistributionSectionViewRef.implement({
  fields: (t) => ({
    sectionId: t.exposeString("sectionId"),
    classLevel: t.exposeInt("classLevel"),
    sectionNameBn: t.exposeString("sectionNameBn"),
    teacherId: t.string({ nullable: true, resolve: (p) => p.teacherId }),
    teacherName: t.string({ nullable: true, resolve: (p) => p.teacherName }),
    items: t.field({ type: [DistributionItemRef], resolve: (p) => p.items }),
    numbers: t.field({ type: [DistributionNumberRef], resolve: (p) => p.numbers }),
    children: t.field({ type: [DistributionChildRowRef], resolve: (p) => p.children }),
    leftChildren: t.field({ type: [DistributionLeftChildRef], resolve: (p) => p.leftChildren }),
    canWrite: t.exposeBoolean("canWrite"),
  }),
});

const DistributionAccountLineRef = builder.objectRef<DistributionAccountLine>("DistributionAccountLine");
DistributionAccountLineRef.implement({
  fields: (t) => ({
    itemKey: t.exposeString("itemKey"),
    needed: t.exposeInt("needed"),
    taken: t.exposeInt("taken"),
    waiting: t.exposeInt("waiting"),
    given: t.exposeInt("given"),
    returned: t.exposeInt("returned"),
    returnWaiting: t.exposeInt("returnWaiting"),
    left: t.exposeInt("left"),
  }),
});

const DistributionAccountRef = builder.objectRef<DistributionAccount>("DistributionAccount");
DistributionAccountRef.implement({
  fields: (t) => ({
    sectionId: t.exposeString("sectionId"),
    items: t.field({ type: [DistributionItemRef], resolve: (p) => p.items }),
    lines: t.field({ type: [DistributionAccountLineRef], resolve: (p) => p.lines }),
    amount: t.field({ type: DistributionAmountRef, nullable: true, resolve: (p) => p.amount }),
  }),
});

const DistributionMissingRowRef = builder.objectRef<DistributionMissingRow>("DistributionMissingRow");
DistributionMissingRowRef.implement({
  fields: (t) => ({
    studentId: t.exposeString("studentId"),
    schoolId: t.exposeString("schoolId"),
    name: t.exposeString("name"),
    sectionId: t.exposeString("sectionId"),
    classLevel: t.exposeInt("classLevel"),
    sectionNameBn: t.exposeString("sectionNameBn"),
    itemKey: t.exposeString("itemKey"),
    planned: t.exposeInt("planned"),
    given: t.exposeInt("given"),
    missing: t.exposeInt("missing"),
  }),
});

const DistributionEntryRef = builder.objectRef<DistributionEntryRow>("DistributionEntry");
DistributionEntryRef.implement({
  fields: (t) => ({
    id: t.exposeString("id"),
    itemKey: t.exposeString("itemKey"),
    kind: t.exposeString("kind"),
    qty: t.exposeInt("qty"),
    totalAfter: t.exposeInt("totalAfter"),
    byName: t.exposeString("byName"),
    at: t.exposeString("at"),
    classLevel: t.int({ nullable: true, resolve: (p) => p.classLevel }),
    sectionNameBn: t.string({ nullable: true, resolve: (p) => p.sectionNameBn }),
    arabicBook: t.string({ nullable: true, resolve: (p) => p.arabicBook }),
    reasonBn: t.string({ nullable: true, resolve: (p) => p.reasonBn }),
  }),
});

const DistributionChildRef = builder.objectRef<DistributionChild>("DistributionChild");
DistributionChildRef.implement({
  fields: (t) => ({
    studentId: t.exposeString("studentId"),
    schoolId: t.exposeString("schoolId"),
    name: t.exposeString("name"),
    sectionId: t.exposeString("sectionId"),
    classLevel: t.exposeInt("classLevel"),
    sectionNameBn: t.exposeString("sectionNameBn"),
    arabicBook: t.string({ nullable: true, resolve: (p) => p.arabicBook }),
    items: t.field({ type: [DistributionItemRef], resolve: (p) => p.items }),
    cells: t.field({ type: [DistributionCellRef], resolve: (p) => p.cells }),
    entries: t.field({ type: [DistributionEntryRef], resolve: (p) => p.entries }),
    active: t.exposeBoolean("active"),
    canWrite: t.exposeBoolean("canWrite"),
    amount: t.field({ type: DistributionAmountRef, nullable: true, resolve: (p) => p.amount }),
  }),
});

const DistributionHandoverLineRef = builder.objectRef<DistributionHandoverLine>("DistributionHandoverLine");
DistributionHandoverLineRef.implement({
  fields: (t) => ({
    itemKey: t.exposeString("itemKey"),
    qty: t.exposeInt("qty"),
    confirmedQty: t.int({ nullable: true, resolve: (p) => p.confirmedQty }),
  }),
});

const DistributionHandoverRef = builder.objectRef<DistributionHandoverRow>("DistributionHandover");
DistributionHandoverRef.implement({
  fields: (t) => ({
    id: t.exposeString("id"),
    sectionId: t.exposeString("sectionId"),
    classLevel: t.exposeInt("classLevel"),
    sectionNameBn: t.exposeString("sectionNameBn"),
    kind: t.exposeString("kind"),
    status: t.exposeString("status"),
    lines: t.field({ type: [DistributionHandoverLineRef], resolve: (p) => p.lines }),
    sentByName: t.exposeString("sentByName"),
    sentAt: t.exposeString("sentAt"),
    noteBn: t.string({ nullable: true, resolve: (p) => p.noteBn }),
    confirmedByName: t.string({ nullable: true, resolve: (p) => p.confirmedByName }),
    confirmedAt: t.string({ nullable: true, resolve: (p) => p.confirmedAt }),
    cancelledByName: t.string({ nullable: true, resolve: (p) => p.cancelledByName }),
    cancelledAt: t.string({ nullable: true, resolve: (p) => p.cancelledAt }),
    cancelReasonBn: t.string({ nullable: true, resolve: (p) => p.cancelReasonBn }),
    hasDifference: t.exposeBoolean("hasDifference"),
    canConfirm: t.exposeBoolean("canConfirm"),
    canCancel: t.exposeBoolean("canCancel"),
  }),
});

const DistributionGiveConflictRef = builder.objectRef<DistributionGiveConflict>("DistributionGiveConflict");
DistributionGiveConflictRef.implement({
  fields: (t) => ({
    studentId: t.exposeString("studentId"),
    reason: t.exposeString("reason"),
    givenNow: t.exposeInt("givenNow"),
    planned: t.exposeInt("planned"),
  }),
});

const DistributionGiveResultRef = builder.objectRef<DistributionGiveResult>("DistributionGiveResult");
DistributionGiveResultRef.implement({
  fields: (t) => ({
    savedCount: t.exposeInt("savedCount"),
    alreadyCount: t.exposeInt("alreadyCount"),
    conflicts: t.field({ type: [DistributionGiveConflictRef], resolve: (p) => p.conflicts }),
  }),
});

const DistributionMissingPageRef = pageRef("DistributionMissingPage", DistributionMissingRowRef);
const DistributionHandoverPageRef = pageRef("DistributionHandoverPage", DistributionHandoverRef);

// --- Inputs -----------------------------------------------------------------

const NumberInput = builder.inputType("DistributionNumberInput", {
  fields: (t) => ({
    itemKey: t.string({ required: true }),
    qty: t.int({ required: true }),
  }),
});
const GiveRowInput = builder.inputType("DistributionGiveRowInput", {
  fields: (t) => ({
    studentId: t.string({ required: true }),
    qty: t.int({ required: true }),
    givenBefore: t.int({ required: true }),
  }),
});

// --- Queries (distribution:view) --------------------------------------------

builder.queryField("distributionOverview", (t) =>
  t.field({
    type: DistributionOverviewRef,
    nullable: true,
    description: "The current year's plan with totals; null when there is no plan. Requires distribution:view.",
    authScopes: { hasPermission: "distribution:view" },
    resolve: (_r, _a, ctx) => distributionOverview(ctx),
  }),
);

builder.queryField("distributionSection", (t) =>
  t.field({
    type: DistributionSectionViewRef,
    authScopes: { hasPermission: "distribution:view" },
    args: { sectionId: t.arg.string({ required: true }) },
    resolve: (_r, args, ctx) => distributionSection(ctx, args.sectionId),
  }),
);

builder.queryField("distributionAccount", (t) =>
  t.field({
    type: DistributionAccountRef,
    authScopes: { hasPermission: "distribution:view" },
    args: { sectionId: t.arg.string({ required: true }) },
    resolve: (_r, args, ctx) => distributionAccount(ctx, args.sectionId),
  }),
);

builder.queryField("distributionMissingPage", (t) =>
  t.field({
    type: DistributionMissingPageRef,
    authScopes: { hasPermission: "distribution:view" },
    args: {
      sectionId: t.arg.string({ required: false }),
      itemKey: t.arg.string({ required: false }),
      page: t.arg.int({ required: false }),
      pageSize: t.arg.int({ required: false }),
    },
    resolve: (_r, args, ctx) => distributionMissingPage(ctx, args),
  }),
);

builder.queryField("distributionHandoversPage", (t) =>
  t.field({
    type: DistributionHandoverPageRef,
    authScopes: { hasPermission: "distribution:view" },
    args: {
      sectionId: t.arg.string({ required: false }),
      page: t.arg.int({ required: false }),
      pageSize: t.arg.int({ required: false }),
    },
    resolve: (_r, args, ctx) => distributionHandoversPage(ctx, args),
  }),
);

builder.queryField("distributionChild", (t) =>
  t.field({
    type: DistributionChildRef,
    authScopes: { hasPermission: "distribution:view" },
    args: { studentId: t.arg.string({ required: true }) },
    resolve: (_r, args, ctx) => distributionChild(ctx, args.studentId),
  }),
);

// --- Mutations --------------------------------------------------------------

builder.mutationField("giveDistribution", (t) =>
  t.field({
    type: DistributionGiveResultRef,
    authScopes: { hasPermission: "distribution:give" },
    args: {
      sectionId: t.arg.string({ required: true }),
      itemKey: t.arg.string({ required: true }),
      rows: t.arg({ type: [GiveRowInput], required: true }),
      clientKey: t.arg.string({ required: true }),
    },
    resolve: (_r, args, ctx) => giveDistribution(ctx, args),
  }),
);

builder.mutationField("setDistributionArabicBook", (t) =>
  t.field({
    type: "Boolean",
    authScopes: { hasPermission: "distribution:give" },
    args: { studentId: t.arg.string({ required: true }), book: t.arg.string({ required: false }) },
    resolve: (_r, args, ctx) => setDistributionArabicBook(ctx, args),
  }),
);

builder.mutationField("correctDistribution", (t) =>
  t.field({
    type: "Boolean",
    authScopes: { hasPermission: "distribution:correct" },
    args: {
      studentId: t.arg.string({ required: true }),
      itemKey: t.arg.string({ required: true }),
      newTotal: t.arg.int({ required: true }),
      givenBefore: t.arg.int({ required: true }),
      reasonBn: t.arg.string({ required: true }),
      clientKey: t.arg.string({ required: true }),
    },
    resolve: (_r, args, ctx) => correctDistribution(ctx, args),
  }),
);

builder.mutationField("handOverDistribution", (t) =>
  t.field({
    type: DistributionHandoverRef,
    authScopes: { hasPermission: "distribution:hand_over" },
    args: {
      sectionId: t.arg.string({ required: true }),
      lines: t.arg({ type: [NumberInput], required: true }),
      noteBn: t.arg.string({ required: false }),
      clientKey: t.arg.string({ required: true }),
    },
    resolve: (_r, args, ctx) => handOverDistribution(ctx, args),
  }),
);

builder.mutationField("receiveDistribution", (t) =>
  t.field({
    type: DistributionHandoverRef,
    authScopes: { hasPermission: "distribution:receive" },
    args: { handoverId: t.arg.string({ required: true }), lines: t.arg({ type: [NumberInput], required: true }) },
    resolve: (_r, args, ctx) => receiveDistribution(ctx, args),
  }),
);

builder.mutationField("returnDistribution", (t) =>
  t.field({
    type: DistributionHandoverRef,
    authScopes: { hasPermission: "distribution:receive" },
    args: {
      sectionId: t.arg.string({ required: true }),
      lines: t.arg({ type: [NumberInput], required: true }),
      noteBn: t.arg.string({ required: false }),
      clientKey: t.arg.string({ required: true }),
    },
    resolve: (_r, args, ctx) => returnDistribution(ctx, args),
  }),
);

builder.mutationField("acceptDistributionReturn", (t) =>
  t.field({
    type: DistributionHandoverRef,
    authScopes: { hasPermission: "distribution:hand_over" },
    args: { handoverId: t.arg.string({ required: true }), lines: t.arg({ type: [NumberInput], required: true }) },
    resolve: (_r, args, ctx) => acceptDistributionReturn(ctx, args),
  }),
);

builder.mutationField("cancelDistributionHandover", (t) =>
  t.field({
    type: DistributionHandoverRef,
    authScopes: { hasAnyPermission: ["distribution:hand_over", "distribution:receive"] },
    args: { handoverId: t.arg.string({ required: true }), reasonBn: t.arg.string({ required: true }) },
    resolve: (_r, args, ctx) => cancelDistributionHandover(ctx, args),
  }),
);

builder.mutationField("saveDistributionItem", (t) =>
  t.field({
    type: "Boolean",
    authScopes: { hasPermission: "distribution:manage" },
    args: {
      itemKey: t.arg.string({ required: false }),
      nameBn: t.arg.string({ required: true }),
      active: t.arg.boolean({ required: true }),
    },
    resolve: (_r, args, ctx) => saveDistributionItem(ctx, args),
  }),
);

builder.mutationField("setDistributionNumbers", (t) =>
  t.field({
    type: "Boolean",
    authScopes: { hasPermission: "distribution:manage" },
    args: { sectionId: t.arg.string({ required: true }), lines: t.arg({ type: [NumberInput], required: true }) },
    resolve: (_r, args, ctx) => setDistributionNumbers(ctx, args),
  }),
);

builder.mutationField("setDistributionTeacher", (t) =>
  t.field({
    type: "Boolean",
    authScopes: { hasPermission: "distribution:manage" },
    args: { sectionId: t.arg.string({ required: true }), teacherId: t.arg.string({ required: false }) },
    resolve: (_r, args, ctx) => setDistributionTeacher(ctx, args),
  }),
);

builder.mutationField("setDistributionException", (t) =>
  t.field({
    type: "Boolean",
    authScopes: { hasPermission: "distribution:manage" },
    args: {
      studentId: t.arg.string({ required: true }),
      itemKey: t.arg.string({ required: true }),
      qty: t.arg.int({ required: false }),
    },
    resolve: (_r, args, ctx) => setDistributionException(ctx, args),
  }),
);
