#!/usr/bin/env node
/**
 * Load a trip (picnic) plan from a JSON file — trip day mode (picnic planner).
 * The plan has real children's names: keep the JSON OUT of the repo. Format: scripts/importTrip.example.json.
 *
 *   npx tsx scripts/importTrip.ts <plan.json>            (dry run: counts + every name it could not match)
 *   APPLY=1 npx tsx scripts/importTrip.ts <plan.json>    (writes)
 *
 * A trip with the same nameBn + dateKey is REPLACED: its groups, people and head counts are rebuilt.
 * Leaders, helpers, supervisors and STAFF people are matched to users by exact name. Run it where the
 * server's .env points at the right database. The import is recorded as the Principal (first active
 * PRINCIPAL user), or the user id in IMPORT_AS.
 */
import "dotenv/config";
import { promises as fs } from "fs";
import { connectDb, disconnectDb, mongoose } from "../src/db";
import { User } from "../src/modules/foundation/models/User";
import { importTrip, validateTripImport } from "../src/modules/trips/services/TripService";

async function main(): Promise<void> {
  const file = process.argv[2];
  if (!file) {
    console.error("usage: [APPLY=1] npx tsx scripts/importTrip.ts <plan.json>");
    process.exit(2);
  }
  const checked = validateTripImport(JSON.parse(await fs.readFile(file, "utf8")));
  if (!checked.ok) {
    console.error("invalid plan:\n  " + checked.errors.join("\n  "));
    process.exit(1);
  }
  const apply = process.env.APPLY === "1";
  await connectDb();
  console.log(`database: ${mongoose.connection.name}  mode: ${apply ? "APPLY" : "dry run"}`);
  let actorId = process.env.IMPORT_AS ?? "";
  if (!actorId) {
    const p = await User.findOne({ role: "PRINCIPAL", active: { $ne: false } }).sort({ _id: 1 }).select("_id").lean();
    actorId = p?._id.toString() ?? "";
  }
  const report = await importTrip(checked.payload, { apply, actorId: actorId || undefined });
  console.log(JSON.stringify(report, null, 2));
  await disconnectDb();
}

main().catch(async (e) => {
  console.error(e);
  await disconnectDb().catch(() => undefined);
  process.exit(1);
});
