#!/usr/bin/env node
/**
 * Load the 42 phonics recordings. Files are named `NN-key.mp3` (e.g. 01-s.mp3, 07-ck.mp3).
 * The recordings are NOT committed (the repo is public): keep the folder outside it.
 *
 *   npx tsx scripts/load-phonics-sounds.ts <dir>            (dry run)
 *   APPLY=1 npx tsx scripts/load-phonics-sounds.ts <dir>    (writes: Drive + StoredFile + PhonicsSound, then reads back)
 *
 * Run it where the server's configuration points at the right database and Drive credentials. The
 * upload is recorded as the Principal (first active PRINCIPAL user), or the user id in ATTACH_AS.
 */
import "dotenv/config";
import { connectDb, disconnectDb, mongoose } from "../src/db";
import { User } from "../src/modules/foundation/models/User";
import { loadPhonicsSounds, verifyPhonicsSounds } from "../src/modules/phonics/services/loadPhonicsSounds";

async function main(): Promise<void> {
  const dir = process.argv[2];
  if (!dir) {
    console.error("usage: [APPLY=1] npx tsx scripts/load-phonics-sounds.ts <dir>");
    process.exit(2);
  }
  const apply = process.env.APPLY === "1";
  await connectDb();
  console.log(`database: ${mongoose.connection.name}  mode: ${apply ? "APPLY" : "dry run"}`);
  let actor = process.env.ATTACH_AS ?? "";
  if (!actor) {
    const p = await User.findOne({ role: "PRINCIPAL", active: { $ne: false } }).sort({ _id: 1 }).select("_id").lean();
    if (!p) throw new Error("no PRINCIPAL user found; set ATTACH_AS=<userId>");
    actor = p._id.toString();
  }
  const rows = await loadPhonicsSounds({ dir, apply, actorId: actor });
  for (const r of rows) console.log(`${r.file}: ${r.bytes} bytes — ${r.action}${apply || r.action === "same" ? "" : " (not written)"}`);
  if (apply) {
    const problems = await verifyPhonicsSounds(dir);
    for (const p of problems) console.error(p);
    console.log(problems.length === 0 ? `read back OK: ${rows.length} sounds` : `read back FAILED: ${problems.length}`);
    if (problems.length > 0) process.exitCode = 1;
  } else {
    console.log("Dry run complete. Re-run with APPLY=1 to write.");
  }
  await disconnectDb();
}

main().catch(async (e) => {
  console.error(e);
  await disconnectDb().catch(() => undefined);
  process.exit(1);
});
