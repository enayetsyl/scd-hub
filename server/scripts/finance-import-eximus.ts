/**
 * Bulk Eximus import (finance adoption S1). DRY-RUN by default (plans in memory — writes NOTHING, not even a
 * batch row); APPLY=1 writes, and only with CONFIRM_DB=<the databaseName printed above>.
 *
 *   npx tsx server/scripts/finance-import-eximus.ts <file.csv> --ledger CASH [--branch "Sylhet Branch"] [--ids vouchers.csv] [--from 2026-01-01] [--to 2026-11-30]
 *   Qard/IOU ledgers: --ledger QARD_CONTROL|IOU_CONTROL [--aliases aliases.csv] [--opening-split split.csv]
 *     aliases.csv = lines `alias,canonical` (the lead's real list — never committed); split.csv = lines `party,amount`.
 *   APPLY=1 CONFIRM_DB=<databaseName> ACTOR_USER_ID=<User _id> npx tsx server/scripts/finance-import-eximus.ts <file.csv> --ledger CASH
 *
 * Uses MONGODB_URI from env (never printed); prints databaseName first — check it before APPLY=1.
 * --ids = lines `voucherNo,schoolId[,name]` (from the PDF voucher list). Re-running the same file writes nothing new. Writes are attributed to ACTOR_USER_ID (a User _id;
 * required with APPLY=1). Never run against prod without the owner's go-ahead.
 */
import * as path from "path";
import * as fs from "fs";
import * as dotenv from "dotenv";
dotenv.config({ path: path.resolve(__dirname, "../../.env") });

import mongoose from "mongoose";
import { connectDb, disconnectDb } from "../src/db";
import { FinancePosting } from "../src/modules/finance/models/FinancePosting";
import { QardIouEntry } from "../src/modules/finance/models/QardIouEntry";
import { FinanceImportBatch } from "../src/modules/finance/models/FinanceImportBatch";
import { User } from "../src/modules/foundation/models/User";
import { dryRun, apply, previewImport } from "../src/modules/finance/services/EximusImportService";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function main(): Promise<void> {
  const file = process.argv[2];
  const ledger = arg("--ledger");
  if (!file || file.startsWith("--") || !ledger) {
    console.error('usage: finance-import-eximus.ts <file.csv> --ledger CASH|BANK|ONLINE|QARD_CONTROL|IOU_CONTROL [--branch "Sylhet Branch"] [--ids vouchers.csv] [--from YYYY-MM-DD] [--to YYYY-MM-DD] [--aliases a.csv] [--opening-split s.csv]');
    process.exit(2);
  }
  const APPLY = process.env.APPLY === "1";
  const actorId = process.env.ACTOR_USER_ID ?? "";
  if (APPLY && !mongoose.isValidObjectId(actorId)) {
    console.error("APPLY=1 needs ACTOR_USER_ID=<User _id>");
    process.exit(2);
  }
  const ids = arg("--ids");
  const aliases = arg("--aliases");
  const split = arg("--opening-split");
  await connectDb();
  const dbName = mongoose.connection.db?.databaseName ?? "(unknown)";
  console.log(`databaseName: ${dbName}`);
  if (APPLY && process.env.CONFIRM_DB !== dbName) {
    console.error(`APPLY=1 refused: set CONFIRM_DB=${dbName} to confirm this is the database you mean to write to.`);
    await disconnectDb().catch(() => undefined);
    process.exit(2);
  }
  console.log(APPLY ? "MODE: APPLY (writing)" : "MODE: dry-run (plans in memory; writes nothing)");

  const input = {
    csvText: fs.readFileSync(file, "utf8"),
    fileName: path.basename(file),
    ledger,
    branch: arg("--branch") ?? null,
    sidecarText: ids ? fs.readFileSync(ids, "utf8") : null,
    from: arg("--from") ?? null,
    to: arg("--to") ?? null,
    aliasText: aliases ? fs.readFileSync(aliases, "utf8") : null,
    openingSplitText: split ? fs.readFileSync(split, "utf8") : null,
  };
  if (!APPLY) {
    console.log(JSON.stringify(await previewImport(input), null, 2));
    console.log("(dry-run only — nothing was written. Re-run with APPLY=1 CONFIRM_DB=… ACTOR_USER_ID=… to write.)");
  } else {
    await FinancePosting.init();
    await QardIouEntry.init();
    await FinanceImportBatch.init();
    // Importing money is the Principal's: the named user must really be an active one.
    const user = await User.findById(actorId).select("role active").lean();
    if (!user?.active || user.role !== "PRINCIPAL") {
      console.error("APPLY=1 refused: ACTOR_USER_ID is not an active Principal.");
      await disconnectDb().catch(() => undefined);
      process.exit(2);
    }
    const actor = { userId: actorId, role: user.role };
    const { batch, report } = await dryRun(input, actor);
    console.log(JSON.stringify(report, null, 2));
    const r = await apply(batch._id.toString(), actor);
    console.log(`APPLIED batch ${batch._id}: ${r.written} postings written, opening ${r.openingWritten ? "written" : "not written"}`);
  }
  await disconnectDb();
}

main().catch(async (e) => {
  console.error(e);
  await disconnectDb().catch(() => undefined);
  process.exit(1);
});
