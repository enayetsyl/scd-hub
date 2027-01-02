/**
 * Book prices (বইয়ের দাম): the GraphQL surface. Reads need distribution:view, changes distribution:manage;
 * which years and classes a reader reaches is decided in the service.
 */
import { builder } from "../../../schema";
import { pageRef } from "../../../pageRef";
import {
  copyDistributionPrices, deleteDistributionPrice, distributionPriceHistoryPage, distributionPriceHome,
  distributionPricesPage, moveDistributionPrice, saveDistributionPrice,
  type PriceChangeRow, type PriceClass, type PriceHome, type PriceItem, type PriceNextYear, type PriceRow, type PriceYear,
} from "../services/DistributionPriceService";

const YearRef = builder.objectRef<PriceYear>("DistributionPriceYear");
YearRef.implement({
  fields: (t) => ({ id: t.exposeString("id"), label: t.exposeString("label"), current: t.exposeBoolean("current") }),
});

const ClassRef = builder.objectRef<PriceClass>("DistributionPriceClass");
ClassRef.implement({
  fields: (t) => ({
    classLevel: t.exposeInt("classLevel"),
    total: t.exposeInt("total"),
    missingCount: t.exposeInt("missingCount"),
    rowCount: t.exposeInt("rowCount"),
  }),
});

const ItemRef = builder.objectRef<PriceItem>("DistributionPriceItem");
ItemRef.implement({
  fields: (t) => ({
    key: t.exposeString("key"),
    nameBn: t.exposeString("nameBn"),
    countByDefault: t.exposeBoolean("countByDefault"),
  }),
});

const NextYearRef = builder.objectRef<PriceNextYear>("DistributionPriceNextYear");
NextYearRef.implement({
  fields: (t) => ({ id: t.exposeString("id"), label: t.exposeString("label"), hasPrices: t.exposeBoolean("hasPrices") }),
});

const HomeRef = builder.objectRef<PriceHome>("DistributionPriceHome");
HomeRef.implement({
  fields: (t) => ({
    yearId: t.exposeString("yearId"),
    yearLabel: t.exposeString("yearLabel"),
    years: t.field({ type: [YearRef], resolve: (p) => p.years }),
    classes: t.field({ type: [ClassRef], resolve: (p) => p.classes }),
    items: t.field({ type: [ItemRef], resolve: (p) => p.items }),
    nextYear: t.field({ type: NextYearRef, nullable: true, resolve: (p) => p.nextYear }),
  }),
});

const RowRef = builder.objectRef<PriceRow>("DistributionPriceRow");
RowRef.implement({
  fields: (t) => ({
    id: t.exposeString("id"),
    classLevel: t.exposeInt("classLevel"),
    nameBn: t.exposeString("nameBn"),
    price: t.int({ nullable: true, resolve: (p) => p.price }),
    itemKey: t.string({ nullable: true, resolve: (p) => p.itemKey }),
    itemNameBn: t.string({ nullable: true, resolve: (p) => p.itemNameBn }),
    countForChild: t.exposeBoolean("countForChild"),
    order: t.exposeInt("order"),
    active: t.exposeBoolean("active"),
    used: t.exposeBoolean("used"),
    version: t.exposeInt("version"),
  }),
});

const ChangeRef = builder.objectRef<PriceChangeRow>("DistributionPriceChange");
ChangeRef.implement({
  fields: (t) => ({
    id: t.exposeString("id"),
    at: t.exposeString("at"),
    byName: t.exposeString("byName"),
    what: t.stringList({ resolve: (p) => p.what }),
    priceFrom: t.int({ nullable: true, resolve: (p) => p.priceFrom }),
    priceTo: t.int({ nullable: true, resolve: (p) => p.priceTo }),
    nameFrom: t.string({ nullable: true, resolve: (p) => p.nameFrom }),
    nameTo: t.string({ nullable: true, resolve: (p) => p.nameTo }),
  }),
});

const PricePageRef = pageRef("DistributionPricePage", RowRef);
const HistoryPageRef = pageRef("DistributionPriceHistoryPage", ChangeRef);

builder.queryField("distributionPriceHome", (t) =>
  t.field({
    type: HomeRef,
    nullable: true,
    description: "Years, class totals and linkable items of the price list; null when there is no year. Requires distribution:view.",
    authScopes: { hasPermission: "distribution:view" },
    args: { academicYearId: t.arg.string({ required: false }) },
    resolve: (_r, args, ctx) => distributionPriceHome(ctx, args.academicYearId),
  }),
);

builder.queryField("distributionPricesPage", (t) =>
  t.field({
    type: PricePageRef,
    authScopes: { hasPermission: "distribution:view" },
    args: {
      academicYearId: t.arg.string({ required: true }),
      classLevel: t.arg.int({ required: true }),
      page: t.arg.int({ required: false }),
      pageSize: t.arg.int({ required: false }),
    },
    resolve: (_r, args, ctx) => distributionPricesPage(ctx, args),
  }),
);

builder.queryField("distributionPriceHistoryPage", (t) =>
  t.field({
    type: HistoryPageRef,
    authScopes: { hasPermission: "distribution:view" },
    args: {
      priceId: t.arg.string({ required: true }),
      page: t.arg.int({ required: false }),
      pageSize: t.arg.int({ required: false }),
    },
    resolve: (_r, args, ctx) => distributionPriceHistoryPage(ctx, args),
  }),
);

builder.mutationField("saveDistributionPrice", (t) =>
  t.field({
    type: "Boolean",
    authScopes: { hasPermission: "distribution:manage" },
    args: {
      id: t.arg.string({ required: false }),
      academicYearId: t.arg.string({ required: true }),
      classLevel: t.arg.int({ required: true }),
      nameBn: t.arg.string({ required: true }),
      price: t.arg.int({ required: false }),
      itemKey: t.arg.string({ required: false }),
      countForChild: t.arg.boolean({ required: false }),
      active: t.arg.boolean({ required: true }),
      version: t.arg.int({ required: false }),
    },
    resolve: (_r, args, ctx) => saveDistributionPrice(ctx, args),
  }),
);

builder.mutationField("moveDistributionPrice", (t) =>
  t.field({
    type: "Boolean",
    authScopes: { hasPermission: "distribution:manage" },
    args: { id: t.arg.string({ required: true }), up: t.arg.boolean({ required: true }) },
    resolve: (_r, args, ctx) => moveDistributionPrice(ctx, args),
  }),
);

builder.mutationField("deleteDistributionPrice", (t) =>
  t.field({
    type: "Boolean",
    authScopes: { hasPermission: "distribution:manage" },
    args: { id: t.arg.string({ required: true }) },
    resolve: (_r, args, ctx) => deleteDistributionPrice(ctx, args),
  }),
);

builder.mutationField("copyDistributionPrices", (t) =>
  t.field({
    type: "String",
    description: "Copies a year's prices into the next year and returns its id.",
    authScopes: { hasPermission: "distribution:manage" },
    args: { fromYearId: t.arg.string({ required: true }) },
    resolve: (_r, args, ctx) => copyDistributionPrices(ctx, args),
  }),
);
