#!/usr/bin/env node
/**
 * Load or change phonics chants. The file is a JSON list, `[{ "key": "s", "lines": ["...", "..."] }]`;
 * only the chants in it are touched. Recordings (`NN-key.mp3`) are optional and NOT committed.
 *
 *   npx tsx scripts/load-phonics-chants.ts <chants.json> [recordings dir]            (dry run)
 *   APPLY=1 npx tsx scripts/load-phonics-chants.ts <chants.json> [recordings dir]    (writes)
 *
 * The change is recorded as the first active PRINCIPAL user, or the user id in ATTACH_AS.
 */
import "dotenv/config";
import { promises as fs } from "fs";
import { connectDb, disconnectDb, mongoose } from "../src/db";
import { User } from "../src/modules/foundation/models/User";
import { loadPhonicsChants } from "../src/modules/phonics/services/loadPhonicsChants";

async function main(): Promise<void> {
  const [file, audioDir] = process.argv.slice(2);
  if (!file) {
    console.error("usage: [APPLY=1] npx tsx scripts/load-phonics-chants.ts <chants.json> [recordings dir]");
    process.exit(2);
  }
  const apply = process.env.APPLY === "1";
  const chants: unknown = JSON.parse(await fs.readFile(file, "utf8"));
  await connectDb();
  console.log(`database: ${mongoose.connection.name}  mode: ${apply ? "APPLY" : "dry run"}`);
  let actor = process.env.ATTACH_AS ?? "";
  if (!actor) {
    const p = await User.findOne({ role: "PRINCIPAL", active: { $ne: false } }).sort({ _id: 1 }).select("_id").lean();
    if (!p) throw new Error("no PRINCIPAL user found; set ATTACH_AS=<userId>");
    actor = p._id.toString();
  }
  for (const r of await loadPhonicsChants({ chants, audioDir, apply, actorId: actor })) {
    console.log(`${r.key}: words ${r.words}, recording ${r.audio}${r.oldRecording ? "  ! the words changed, the recording is the old one" : ""}`);
  }
  console.log(apply ? "Written." : "Dry run complete. Re-run with APPLY=1 to write.");
  await disconnectDb();
}

main().catch(async (e) => {
  console.error(e);
  await disconnectDb().catch(() => undefined);
  process.exit(1);
});
