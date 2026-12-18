/**
 * GlitchTip #22 — the assignment workspace asked with sectionId "" (no section picked yet, or an
 * old phone bundle) must answer an empty list, never a CastError (AGENTS.md D-#1657: "" = not given).
 */
import mongoose, { Types } from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";
import { graphql, type ExecutionResult } from "graphql";
import { builder } from "../schema";
import "../registerResolvers";

jest.setTimeout(120_000);
let mongo: MongoMemoryServer;
beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
});
afterAll(async () => {
  await mongoose.disconnect();
  await mongo.stop();
});

const auth = { role: "PRINCIPAL", userId: new Types.ObjectId().toString(), grantedPermissions: [], revokedPermissions: [] };
const run = (source: string, variableValues: Record<string, unknown>) =>
  graphql({ schema: builder.toSchema(), source, variableValues, contextValue: { auth } }) as Promise<ExecutionResult<Record<string, unknown[]>>>;

it.each([
  ["assignmentOpenRecords", `query($s: String!, $c: String!) { assignmentOpenRecords(sectionId: $s, classId: $c, states: ["ASSIGNED"]) { __typename } }`],
  ["assignmentItemTallies", `query($s: String!, $c: String!) { assignmentItemTallies(sectionId: $s, classId: $c) { __typename } }`],
])("%s with an empty section id answers [] without an error", async (field, q) => {
  const r = await run(q, { s: "", c: "" });
  expect(r.errors).toBeUndefined();
  expect(r.data![field]).toEqual([]);
});
