/**
 * Distribution: every change sits behind its own right. Real GraphQL against the built schema, services
 * mocked (the gate is under test, not the work). Each caller may see everything and lacks only that one
 * right, so a gate opened to all who can view fails here. DB-free.
 */
import { graphql } from "graphql";
import type { Permission } from "@scd/shared";

jest.mock("../modules/distribution/services/DistributionGiveService");
jest.mock("../modules/distribution/services/DistributionHandoverService");
jest.mock("../modules/distribution/services/DistributionPlanService");
jest.mock("../modules/distribution/services/DistributionPriceService");

import { builder } from "../schema";
import "../modules/distribution/resolvers/distribution";
import "../modules/distribution/resolvers/distributionPrices";
import * as prices from "../modules/distribution/services/DistributionPriceService";
import * as giving from "../modules/distribution/services/DistributionGiveService";
import * as handovers from "../modules/distribution/services/DistributionHandoverService";
import * as plans from "../modules/distribution/services/DistributionPlanService";

const schema = builder.toSchema();
const services = { ...giving, ...handovers, ...plans, ...prices } as unknown as Record<string, jest.Mock>;
const LINES = `lines: [{ itemKey: "book", qty: 1 }]`;

const CALLS: [string, string[], string][] = [
  ["giveDistribution", ["give"], `(sectionId: "s", itemKey: "book", rows: [{ studentId: "c", qty: 1, givenBefore: 0 }], clientKey: "syn-key-1") { savedCount }`],
  ["setDistributionArabicBook", ["give"], `(studentId: "c", book: "QAIDA")`],
  ["correctDistribution", ["correct"], `(studentId: "c", itemKey: "book", newTotal: 1, givenBefore: 2, reasonBn: "x", clientKey: "syn-key-1")`],
  ["handOverDistribution", ["hand_over"], `(sectionId: "s", ${LINES}, clientKey: "syn-key-1") { id }`],
  ["receiveDistribution", ["receive"], `(handoverId: "h", ${LINES}) { id }`],
  ["returnDistribution", ["receive"], `(sectionId: "s", ${LINES}, clientKey: "syn-key-1") { id }`],
  ["acceptDistributionReturn", ["hand_over"], `(handoverId: "h", ${LINES}) { id }`],
  ["cancelDistributionHandover", ["hand_over", "receive"], `(handoverId: "h", reasonBn: "x") { id }`],
  ["saveDistributionItem", ["manage"], `(nameBn: "x", active: true)`],
  ["setDistributionNumbers", ["manage"], `(sectionId: "s", ${LINES})`],
  ["setDistributionTeacher", ["manage"], `(sectionId: "s")`],
  ["setDistributionException", ["manage"], `(studentId: "c", itemKey: "book", qty: 1)`],
  ["saveDistributionPrice", ["manage"], `(academicYearId: "y", classLevel: 1, nameBn: "x", active: true)`],
  ["moveDistributionPrice", ["manage"], `(id: "p", up: true)`],
  ["deleteDistributionPrice", ["manage"], `(id: "p")`],
  ["copyDistributionPrices", ["manage"], `(fromYearId: "y")`],
];

const call = (name: string, args: string, without: string[]) =>
  graphql({
    schema,
    source: `mutation { ${name}${args} }`,
    contextValue: {
      auth: {
        userId: "u", role: "OFFICE",
        revokedPermissions: without.map((action) => `distribution:${action}` as Permission),
      },
    },
  });

beforeEach(() => jest.clearAllMocks());

test("the list holds every change of this feature", () => {
  const all = Object.keys(schema.getMutationType()!.getFields()).filter((f) => /distribution/i.test(f));
  expect(CALLS.map(([name]) => name).sort()).toEqual(all.sort());
});

test.each(CALLS)("%s needs its own right", async (name, rights, args) => {
  const refused = await call(name, args, rights);
  expect(refused.errors?.[0]?.message).toMatch(/not authorized/i);
  expect(services[name]).not.toHaveBeenCalled();

  await call(name, args, []);
  expect(services[name]).toHaveBeenCalledTimes(1);
});
