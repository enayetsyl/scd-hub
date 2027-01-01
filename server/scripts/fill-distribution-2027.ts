#!/usr/bin/env node
/**
 * Make the 2027 giving-out plan: items, numbers per section and the new children's exceptions.
 * The list of new school IDs is NOT committed (the repo is public): keep the file outside it.
 *
 *   NEW_IDS=<file.json> npx tsx scripts/fill-distribution-2027.ts          (dry run)
 *   APPLY=1 NEW_IDS=<file.json> npx tsx scripts/fill-distribution-2027.ts  (backs up, writes, reads back)
 *   UNDO=<runId> [APPLY=1] npx tsx scripts/fill-distribution-2027.ts       (only before anything is given)
 *
 * The file is { "newSchoolIds": ["..."] }. The writes are recorded as the Principal (first active
 * PRINCIPAL user), or the user id in ATTACH_AS.
 */
import "dotenv/config";
import { mkdirSync, readFileSync, writeFileSync } from "fs";
import { join } from "path";
import { connectDb, disconnectDb, mongoose } from "../src/db";
import { User } from "../src/modules/foundation/models/User";
import { DistributionPlan } from "../src/modules/distribution/models/DistributionPlan";
import { DistributionSectionPlan } from "../src/modules/distribution/models/DistributionSectionPlan";
import { DistributionChildRecord } from "../src/modules/distribution/models/DistributionChildRecord";
import { DistributionHandover } from "../src/modules/distribution/models/DistributionHandover";
import { fillDistribution2027, undoDistribution2027 } from "../src/modules/distribution/services/fillDistribution2027";

/** Dump the four collections before a write (scripts/backups/ is git-ignored). */
async function backup(): Promise<void> {
  const dir = join(__dirname, "backups");
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `distribution-${mongoose.connection.name}-${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
  const dump: Record<string, unknown> = {};
  for (const m of [DistributionPlan, DistributionSectionPlan, DistributionChildRecord, DistributionHandover]) {
    dump[m.collection.collectionName] = await m.collection.find({}).toArray();
  }
  writeFileSync(file, mongoose.mongo.BSON.EJSON.stringify(dump));
  console.log(`backup written: ${file}`);
}

function readNewIds(): string[] {
  const path = process.env.NEW_IDS;
  if (!path) throw new Error("set NEW_IDS=<file.json> (see the top of this script)");
  const ids = (JSON.parse(readFileSync(path, "utf8")) as { newSchoolIds?: unknown }).newSchoolIds;
  if (!Array.isArray(ids)) throw new Error('the file must be { "newSchoolIds": ["..."] }');
  return ids.map(String);
}

async function main(): Promise<void> {
  const apply = process.env.APPLY === "1";
  const undo = process.env.UNDO;
  const newSchoolIds = undo ? [] : readNewIds();
  await connectDb();
  console.log(`database: ${mongoose.connection.name}  mode: ${undo ? "UNDO " : ""}${apply ? "APPLY" : "dry run"}`);

  if (undo) {
    if (apply) await backup();
    const r = await undoDistribution2027({ runId: undo, apply });
    console.log(`${r.applied ? "deleted" : "would delete"}: plan ${r.plans}, section rows ${r.sections}, child rows ${r.children}`);
    await disconnectDb();
    return;
  }

  let actorId = process.env.ATTACH_AS ?? "";
  if (!actorId) {
    const p = await User.findOne({ role: "PRINCIPAL", active: { $ne: false } }).sort({ _id: 1 }).select("_id").lean();
    if (!p) throw new Error("no PRINCIPAL user found; set ATTACH_AS=<userId>");
    actorId = p._id.toString();
  }
  if (apply) await backup();
  const r = await fillDistribution2027({ newSchoolIds, apply, actorId });

  for (const s of r.sections) {
    console.log(`class ${s.classLevel} ${s.code}: ${s.children} children, class teacher ${s.hasClassTeacher ? "yes" : "NO"}`);
  }
  console.log(`sections: ${r.sections.length}  children: ${r.childCount}  new: ${r.newCount}`);
  console.log(`${Object.entries(r.totals).map(([k, n]) => `${k} ${n}`).join(", ")}  sum ${r.sum}`);

  if (r.status === "exists") console.log(`A plan from run ${r.runId} already exists. Nothing was written.`);
  if (r.status === "applied") console.log(`written, run id: ${r.runId}`);
  if (r.status === "dry") console.log("Dry run complete. Re-run with APPLY=1 to write.");
  else {
    for (const p of r.problems) console.error(p);
    console.log(r.problems.length === 0 ? "read back OK" : `read back differs: ${r.problems.length}`);
    if (r.problems.length > 0) process.exitCode = 1;
  }
  await disconnectDb();
}

main().catch(async (e) => {
  console.error(e instanceof Error ? e.message : e);
  await disconnectDb().catch(() => undefined);
  process.exit(1);
});
