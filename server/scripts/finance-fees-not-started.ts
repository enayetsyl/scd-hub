/**
 * Switch "fees not started" (ফি এখনো শুরু হয়নি) ON for students by school ID, inactive ones included.
 * DRY-RUN by default (writes nothing); APPLY=1 writes, and only with CONFIRM_DB=<the databaseName printed>.
 *
 *   npx tsx server/scripts/finance-fees-not-started.ts <schoolId> [<schoolId> ...]
 *   APPLY=1 CONFIRM_DB=<databaseName> ACTOR_USER_ID=<a Principal's User _id> npx tsx server/scripts/finance-fees-not-started.ts <schoolId> ...
 *
 * Uses MONGODB_URI from env (never printed). Switching off is done on the fee plan screen.
 * Never run against prod without the owner's go-ahead.
 */
import * as path from "path";
import * as dotenv from "dotenv";
dotenv.config({ path: path.resolve(__dirname, "../../.env") });

import mongoose from "mongoose";
import { connectDb, disconnectDb } from "../src/db";
import { User } from "../src/modules/foundation/models/User";
import { feesNotStartedPlan, setFeesNotStarted } from "../src/modules/finance/services/FeesNotStartedService";

async function refuse(message: string): Promise<never> {
  console.error(message);
  await disconnectDb().catch(() => undefined);
  process.exit(2);
}

async function main(): Promise<void> {
  const schoolIds = process.argv.slice(2);
  if (schoolIds.length === 0 || schoolIds.some((s) => s.startsWith("--"))) {
    console.error("usage: finance-fees-not-started.ts <schoolId> [<schoolId> ...]");
    process.exit(2);
  }
  const APPLY = process.env.APPLY === "1";
  const actorId = process.env.ACTOR_USER_ID ?? "";
  if (APPLY && !mongoose.isValidObjectId(actorId)) await refuse("APPLY=1 needs ACTOR_USER_ID=<User _id>");
  await connectDb();
  const dbName = mongoose.connection.db?.databaseName ?? "(unknown)";
  console.log(`databaseName: ${dbName}`);
  if (APPLY && process.env.CONFIRM_DB !== dbName) await refuse(`APPLY=1 refused: set CONFIRM_DB=${dbName} to confirm this is the database you mean to write to.`);
  const user = APPLY ? await User.findById(actorId).select("role active").lean() : null;
  if (APPLY && (!user?.active || user.role !== "PRINCIPAL")) await refuse("APPLY=1 refused: ACTOR_USER_ID is not an active Principal.");
  console.log(APPLY ? "MODE: APPLY (writing)" : "MODE: dry-run (writes nothing)");

  for (const row of await feesNotStartedPlan(schoolIds)) {
    console.log(`${row.schoolId}: ${row.outcome}${row.reason ? ` — ${row.reason}` : ""}`);
    if (APPLY && row.outcome === "READY") {
      await setFeesNotStarted(row.studentId!, true, { userId: actorId, role: user!.role });
      console.log(`${row.schoolId}: switched on`);
    }
  }
  await disconnectDb();
}

main().catch(async (err) => {
  console.error(err instanceof Error ? err.message : err);
  await disconnectDb().catch(() => undefined);
  process.exit(1);
});
