/**
 * Bulk Eximus import (finance adoption S1). DRY-RUN by default; APPLY=1 writes.
 *
 *   npx tsx server/scripts/finance-import-eximus.ts <file.csv> --ledger CASH [--branch "Sylhet Branch"] [--ids vouchers.csv] [--from 2026-01-01] [--to 2026-11-30]
 *   APPLY=1 npx tsx server/scripts/finance-import-eximus.ts <file.csv> --ledger CASH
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
import { FinanceImportBatch } from "../src/modules/finance/models/FinanceImportBatch";
import { dryRun, apply } from "../src/modules/finance/services/EximusImportService";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function main(): Promise<void> {
  const file = process.argv[2];
  const ledger = arg("--ledger");
  if (!file || file.startsWith("--") || !ledger) {
    console.error('usage: finance-import-eximus.ts <file.csv> --ledger CASH|BANK|ONLINE|QARD_CONTROL|IOU_CONTROL [--branch "Sylhet Branch"] [--ids vouchers.csv] [--from YYYY-MM-DD] [--to YYYY-MM-DD]');
    process.exit(2);
  }
  const APPLY = process.env.APPLY === "1";
  const actorId = process.env.ACTOR_USER_ID ?? "";
  if (APPLY && !mongoose.isValidObjectId(actorId)) {
    console.error("APPLY=1 needs ACTOR_USER_ID=<User _id>");
    process.exit(2);
  }
  const ids = arg("--ids");
  await connectDb();
  console.log(`databaseName: ${mongoose.connection.db?.databaseName ?? "(unknown)"}`);
  console.log(APPLY ? "MODE: APPLY (writing)" : "MODE: dry-run (no postings written)");
  if (APPLY) await FinancePosting.init();
  await FinanceImportBatch.init();

  const actor = { userId: actorId || new mongoose.Types.ObjectId().toString(), role: "PRINCIPAL" };
  const { batch, report } = await dryRun(
    {
      csvText: fs.readFileSync(file, "utf8"),
      fileName: path.basename(file),
      ledger,
      branch: arg("--branch") ?? null,
      sidecarText: ids ? fs.readFileSync(ids, "utf8") : null,
      from: arg("--from") ?? null,
      to: arg("--to") ?? null,
    },
    actor,
  );
  console.log(JSON.stringify(report, null, 2));
  if (APPLY) {
    const r = await apply(batch._id.toString(), actor);
    console.log(`APPLIED batch ${batch._id}: ${r.written} postings written, opening ${r.openingWritten ? "written" : "not written"}`);
  } else {
    console.log(`(dry-run batch ${batch._id} saved; nothing else written. Re-run with APPLY=1 ACTOR_USER_ID=… to write.)`);
  }
  await disconnectDb();
}

main().catch(async (e) => {
  console.error(e);
  await disconnectDb().catch(() => undefined);
  process.exit(1);
});
