/**
 * Load chants from a JSON file: `[{ "key": "s", "lines": ["...", "..."] }, ...]`, with an optional
 * folder of recordings named like the sounds (`NN-key.mp3`). Dry run unless `apply`.
 *
 * Only the chants in the file are touched, so one chant can be changed alone. A chant with no
 * recording in the folder keeps the one it has. Nothing is deleted.
 */
import { promises as fs } from "fs";
import path from "path";
import { Types } from "mongoose";
import { PhonicsChant } from "../models/PhonicsChant";
import { PHONICS_SOUNDS, phonicsFileName } from "../constants";
import { PhonicsLoadError, sha256, storePhonicsClip } from "./loadPhonicsSounds";

const MAX_LINES = 6;

export interface PhonicsChantInput {
  key: string;
  lines: string[];
}

export interface PhonicsChantLoadRow {
  key: string;
  words: "new" | "changed" | "same";
  audio: "new" | "changed" | "same" | "none";
  /** The words changed but the recording did not: it may no longer match. */
  oldRecording: boolean;
}

/** Check the whole file before anything is written. */
export function parsePhonicsChants(raw: unknown): PhonicsChantInput[] {
  if (!Array.isArray(raw) || raw.length === 0) throw new PhonicsLoadError("the chant file must be a list of chants");
  const seen = new Set<string>();
  return raw.map((item: unknown, i) => {
    const { key, lines } = (item ?? {}) as Partial<PhonicsChantInput>;
    const at = `chant ${i + 1} (${String(key)})`;
    if (!PHONICS_SOUNDS.some((s) => s.key === key)) throw new PhonicsLoadError(`${at}: unknown sound`);
    if (seen.has(key!)) throw new PhonicsLoadError(`${at}: listed twice`);
    seen.add(key!);
    if (!Array.isArray(lines) || lines.length === 0 || lines.length > MAX_LINES || lines.some((l) => typeof l !== "string" || !l.trim())) {
      throw new PhonicsLoadError(`${at}: needs 1 to ${MAX_LINES} lines of text`);
    }
    if (lines.some((l) => /[\u0980-\u09FF]/.test(l))) throw new PhonicsLoadError(`${at}: English sounds are never written in Bangla letters`);
    return { key: key!, lines: lines.map((l) => l.trim()) };
  });
}

export async function loadPhonicsChants(input: {
  chants: unknown;
  audioDir?: string;
  apply: boolean;
  actorId: string;
}): Promise<PhonicsChantLoadRow[]> {
  const chants = parsePhonicsChants(input.chants);
  const inDir = new Set(input.audioDir ? await fs.readdir(input.audioDir) : []);
  const actor = new Types.ObjectId(input.actorId);
  const rows: PhonicsChantLoadRow[] = [];

  for (const { key, lines } of chants) {
    const file = phonicsFileName(PHONICS_SOUNDS.find((s) => s.key === key)!);
    const data = inDir.has(file) ? await fs.readFile(path.join(input.audioDir!, file)) : null;
    if (data && data.byteLength === 0) throw new PhonicsLoadError(`${file} is empty`);
    const hash = data ? sha256(data) : null;
    const have = await PhonicsChant.findOne({ key }).lean();

    const words = !have ? "new" : JSON.stringify(have.lines) === JSON.stringify(lines) ? "same" : "changed";
    const audio = !hash ? "none" : !have?.sha256 ? "new" : have.sha256 === hash ? "same" : "changed";
    const upload = audio === "new" || audio === "changed";
    rows.push({ key, words, audio, oldRecording: words === "changed" && !!have?.fileId && !upload });
    if (!input.apply || (words === "same" && !upload)) continue;

    const clip = upload ? { fileId: await storePhonicsClip(`chant-${file}`, data!, actor), sha256: hash } : {};
    await PhonicsChant.updateOne(
      { key },
      { $set: { lines, ...clip, updatedAt: new Date(), updatedBy: actor } },
      { upsert: true },
    );
  }
  return rows;
}
