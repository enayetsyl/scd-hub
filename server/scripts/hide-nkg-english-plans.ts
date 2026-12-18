/**
 * Hide the Nursery + KG English session/chapter plans and their home guides (owner ruling 18 Dec 2026).
 * The logic + the scope guard live in src/modules/lesson-progress/services/HideNkgEnglishService.ts.
 *
 * DRY RUN by default: prints counts per class token and a few samples, writes nothing.
 *   APPLY=1 ...  writes (retiredAt on the plans, open plan rounds -> superseded, hiddenAt on the guides)
 *                then reads back and prints the after counts.
 *   UNDO=1 ...   (dry run) / UNDO=1 APPLY=1 restores what this script hid.
 *   BY=<userId>  optional: the Principal's user id, stamped as retiredBy / hiddenBy / audit actor.
 * Scope is hard-wired to subject ENG x classLevel -1 (NUR) / 0 (KG); nothing else is ever touched.
 *
 *   npx tsx server/scripts/hide-nkg-english-plans.ts
 *   APPLY=1 BY=<id> npx tsx server/scripts/hide-nkg-english-plans.ts
 *
 * NOTE: the repo .env points at the LOCAL test copy. Run against production on the VM
 * (/opt/scdhub/prod) so MONGODB_URI resolves to prod.
 */
import { connectDb, disconnectDb } from "../src/db";
import { hideNkgEnglish } from "../src/modules/lesson-progress/services/HideNkgEnglishService";

async function main(): Promise<void> {
  await connectDb();
  const res = await hideNkgEnglish({ apply: process.env.APPLY === "1", undo: process.env.UNDO === "1", actorId: process.env.BY || undefined });
  console.log(`MODE: ${res.mode}`);
  console.log("BEFORE:", JSON.stringify(res.before, null, 2));
  if (res.samples.length) console.log("SAMPLES:\n  " + res.samples.join("\n  "));
  console.log("CHANGED:", JSON.stringify(res.changed));
  console.log("AFTER (read back):", JSON.stringify(res.after, null, 2));
  if (res.mode === "dry-run" || res.mode === "undo-dry-run") console.log("Nothing written. Re-run with APPLY=1 to persist.");
  await disconnectDb();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
