/**
 * Load SCD Phonics staff course chapters from JSON files.
 *
 * Usage:
 *   npx tsx server/scripts/load-staff-course.ts --dir <folder> [--apply]
 *
 * The folder must contain:
 *   ch01.json ... chNN.json  — one per chapter
 *   briefs-bn.json           — Bangla titles and briefs: { "1": { titleBn, briefBn[] }, ... }
 *
 * Each chNN.json format:
 * {
 *   "chapter": 1,
 *   "title": "Chapter Title",
 *   "brief": ["Brief line 1", "Brief line 2"],
 *   "sections": [
 *     {
 *       "heading": "Section heading",
 *       "blocks": [
 *         { "p": "Paragraph text" },
 *         { "list": ["Bullet 1", "Bullet 2"] },
 *         { "check": ["Checklist item 1"] },
 *         { "tableHead": ["Col 1", "Col 2"], "tableRows": [["R1C1", "R1C2"], ["R2C1", "R2C2"]] }
 *       ]
 *     }
 *   ],
 *   "quiz": [
 *     { "q": "Question?", "options": ["A", "B", "C", "D"], "answer": 0, "why": "Explanation" }
 *   ],
 *   "openQuestions": ["Open question 1"],
 *   "watch": [
 *     { "label": "Video label", "code": "V01", "driveUrl": "https://drive.google.com/...", "from": "0:00", "to": "5:30", "notice": "Optional notice" }
 *   ]
 * }
 *
 * Dry run by default (prints what would be inserted/updated). Use --apply to upsert.
 */

import * as path from "path";
import * as fs from "fs";
import * as dotenv from "dotenv";
dotenv.config({ path: path.resolve(__dirname, "../../.env") });

import { connectDb, disconnectDb } from "../src/db";
import { StaffCourseChapter } from "../src/modules/staff-course/models/StaffCourseChapter";

interface ChapterFile {
  chapter: number;
  title: string;
  brief: string[];
  sections: Array<{
    heading: string;
    blocks: Array<{
      p?: string;
      list?: string[];
      check?: string[];
      tableHead?: string[];
      tableRows?: string[][];
    }>;
  }>;
  quiz: Array<{
    q: string;
    options: string[];
    answer: number;
    why: string;
  }>;
  openQuestions: string[];
  watch: Array<{
    label: string;
    code: string;
    youtubeUrl?: string;
    driveUrl: string;
    from: string;
    to: string;
    notice?: string;
  }>;
}

interface BriefsBn {
  [chapterNum: string]: {
    titleBn: string;
    briefBn: string[];
  };
}

function parseArgs(): { dir: string; apply: boolean } {
  const args = process.argv.slice(2);
  const dirIdx = args.indexOf("--dir");
  if (dirIdx === -1 || dirIdx + 1 >= args.length) {
    console.error("Usage: npx tsx server/scripts/load-staff-course.ts --dir <folder> [--apply]");
    process.exit(1);
  }
  return { dir: args[dirIdx + 1], apply: args.includes("--apply") };
}

async function main(): Promise<void> {
  const { dir, apply } = parseArgs();

  if (!fs.existsSync(dir)) {
    console.error(`Directory not found: ${dir}`);
    process.exit(1);
  }

  await connectDb();

  // Read briefs-bn.json
  const briefsPath = path.join(dir, "briefs-bn.json");
  if (!fs.existsSync(briefsPath)) {
    console.error(`briefs-bn.json not found in ${dir}`);
    await disconnectDb();
    process.exit(1);
  }
  const briefsBn: BriefsBn = JSON.parse(fs.readFileSync(briefsPath, "utf8"));

  // Find all chNN.json files
  const files = fs.readdirSync(dir).filter((f) => /^ch\d+\.json$/.test(f)).sort();
  if (files.length === 0) {
    console.error(`No chNN.json files found in ${dir}`);
    await disconnectDb();
    process.exit(1);
  }

  console.log(`${apply ? "Applying" : "Dry run"} — ${files.length} chapter file(s) found`);

  for (const file of files) {
    const filePath = path.join(dir, file);
    const raw = JSON.parse(fs.readFileSync(filePath, "utf8")) as ChapterFile;

    const chapterNum = raw.chapter;
    const key = `ch${String(chapterNum).padStart(2, "0")}`;
    const bn = briefsBn[String(chapterNum)];
    if (!bn) {
      console.warn(`  ${key}: no Bangla brief found in briefs-bn.json, skipping`);
      continue;
    }

    const doc = {
      course: "PHONICS" as const,
      key,
      order: chapterNum,
      titleEn: raw.title,
      titleBn: bn.titleBn,
      brief: raw.brief,
      briefBn: bn.briefBn,
      sections: raw.sections,
      watch: raw.watch,
      quiz: raw.quiz,
      openQuestions: raw.openQuestions,
    };

    if (apply) {
      const result = await StaffCourseChapter.findOneAndUpdate(
        { course: "PHONICS", key },
        { $set: doc },
        { upsert: true, new: true },
      );
      console.log(`  ${key}: ${result ? "upserted" : "unchanged"} (order ${chapterNum})`);
    } else {
      console.log(`  ${key}: would upsert (order ${chapterNum}, titleEn="${raw.title}", titleBn="${bn.titleBn}")`);
    }
  }

  await disconnectDb();
  console.log(apply ? "Done." : "Dry run complete. Re-run with --apply to write.");
}

main().catch(async (err) => {
  console.error(err);
  await disconnectDb();
  process.exit(1);
});