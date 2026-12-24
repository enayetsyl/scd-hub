/**
 * Load the 42 recordings from a folder (`NN-key.mp3`) into Drive + StoredFile + PhonicsSound.
 * Dry run unless `apply`. Idempotent: the same bytes (sha256) are skipped, changed bytes make a new
 * StoredFile and repoint the sound. Nothing is deleted.
 */
import { createHash } from "crypto";
import { promises as fs } from "fs";
import path from "path";
import { Types } from "mongoose";
import { StoredFile } from "../../platform/models/StoredFile";
import { downloadFromDrive, uploadToDrive } from "../../platform/services/DriveStore";
import { PhonicsSound } from "../models/PhonicsSound";
import { PHONICS_SOUNDS, phonicsFileName } from "../constants";
import { PHONICS_MIME } from "./PhonicsService";

export type PhonicsLoadAction = "new" | "replace" | "relabel" | "same";

export interface PhonicsLoadRow {
  key: string;
  file: string;
  bytes: number;
  action: PhonicsLoadAction;
}

export class PhonicsLoadError extends Error {
  constructor(msg: string) {
    super(msg);
    this.name = "PhonicsLoadError";
  }
}

export const sha256 = (data: Buffer): string => createHash("sha256").update(data).digest("hex");

/** One recording into Drive + StoredFile. */
export async function storePhonicsClip(name: string, data: Buffer, actor: Types.ObjectId): Promise<Types.ObjectId> {
  const driveFileId = await uploadToDrive({
    name,
    mime: PHONICS_MIME,
    data,
    year: String(new Date().getFullYear()),
    subfolder: "phonics",
  });
  const stored = await StoredFile.create({
    kind: "phonics_sound",
    mime: PHONICS_MIME,
    sizeBytes: data.byteLength,
    originalName: name,
    driveFileId,
    uploadedBy: actor,
  });
  return stored._id;
}

export async function loadPhonicsSounds(input: { dir: string; apply: boolean; actorId: string }): Promise<PhonicsLoadRow[]> {
  // Read all 42 before writing anything, so a half-filled folder changes nothing.
  const clips: Array<{ file: string; data: Buffer }> = [];
  const missing: string[] = [];
  for (const def of PHONICS_SOUNDS) {
    const file = phonicsFileName(def);
    try {
      const data = await fs.readFile(path.join(input.dir, file));
      if (data.byteLength === 0) missing.push(`${file} (empty)`);
      else clips.push({ file, data });
    } catch {
      missing.push(file);
    }
  }
  if (missing.length > 0) throw new PhonicsLoadError(`missing recordings in ${input.dir}: ${missing.join(", ")}`);

  const rows: PhonicsLoadRow[] = [];
  const actor = new Types.ObjectId(input.actorId);
  for (const [i, def] of PHONICS_SOUNDS.entries()) {
    const { file, data } = clips[i];
    const hash = sha256(data);
    const have = await PhonicsSound.findOne({ key: def.key }).lean();
    const sameText = !!have && have.group === def.group && have.order === def.order && have.label === def.label && have.word === def.word;
    const action: PhonicsLoadAction = !have ? "new" : have.sha256 !== hash ? "replace" : !sameText ? "relabel" : "same";
    rows.push({ key: def.key, file, bytes: data.byteLength, action });
    if (!input.apply || action === "same") continue;

    let fileId = have?.fileId;
    if (action !== "relabel") fileId = await storePhonicsClip(file, data, actor);
    await PhonicsSound.updateOne(
      { key: def.key },
      { $set: { group: def.group, order: def.order, label: def.label, word: def.word, fileId, sha256: hash, updatedAt: new Date(), updatedBy: actor } },
      { upsert: true },
    );
  }
  return rows;
}

/** Read every sound back from the database and storage and compare the bytes with the folder. */
export async function verifyPhonicsSounds(dir: string): Promise<string[]> {
  const problems: string[] = [];
  for (const def of PHONICS_SOUNDS) {
    const file = phonicsFileName(def);
    const row = await PhonicsSound.findOne({ key: def.key }).lean();
    if (!row) {
      problems.push(`${def.key}: not in the database`);
      continue;
    }
    const stored = await StoredFile.findById(row.fileId).lean();
    if (!stored) {
      problems.push(`${def.key}: stored file missing`);
      continue;
    }
    const [local, remote] = await Promise.all([fs.readFile(path.join(dir, file)), downloadFromDrive(stored.driveFileId)]);
    if (sha256(local) !== sha256(remote)) problems.push(`${def.key}: stored bytes differ from ${file}`);
  }
  return problems;
}
