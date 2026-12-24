/**
 * Phonics sound buttons and chants (owner 24 Dec 2026). Staff only, by per-person grant of `phonics:view`;
 * never a guardian, whatever they were granted.
 */
import { Types } from "mongoose";
import { callerHasPermission, type Permission } from "@scd/shared";
import type { AppContext, AuthPayload } from "../../../context";
import { ForbiddenError } from "../../../middleware/authz";
import { PhonicsSound } from "../models/PhonicsSound";
import { PhonicsChant } from "../models/PhonicsChant";
import { PHONICS_SOUNDS } from "../constants";

const PHONICS_VIEW: Permission = "phonics:view";
const FORBIDDEN_BN = "ফোনিক্স সাউন্ড শোনার অনুমতি নেই";

export const PHONICS_MIME = "audio/mpeg";

export interface PhonicsSoundDTO {
  key: string;
  group: number;
  order: number;
  label: string;
  word: string;
  fileId: string;
  mime: string;
}

function requirePhonicsView(auth: AuthPayload | null | undefined): void {
  if (!auth || !auth.userId) throw new ForbiddenError("Unauthenticated");
  if (auth.role === "GUARDIAN" || !callerHasPermission(auth, PHONICS_VIEW)) throw new ForbiddenError(FORBIDDEN_BN);
}

/** All loaded sounds in teaching order (at most 42, so no paging). */
export async function listPhonicsSounds(auth: AuthPayload): Promise<PhonicsSoundDTO[]> {
  requirePhonicsView(auth);
  const rows = await PhonicsSound.find({}).sort({ order: 1 }).lean();
  return rows.map((r) => ({
    key: r.key,
    group: r.group,
    order: r.order,
    label: r.label,
    word: r.word,
    fileId: r.fileId.toString(),
    mime: PHONICS_MIME,
  }));
}

export interface PhonicsChantDTO {
  key: string;
  group: number;
  order: number;
  label: string;
  word: string;
  lines: string[];
  /** Null until the chant is recorded. */
  fileId: string | null;
}

/** All chants in teaching order (at most one per sound). */
export async function listPhonicsChants(auth: AuthPayload): Promise<PhonicsChantDTO[]> {
  requirePhonicsView(auth);
  const rows = new Map((await PhonicsChant.find({}).lean()).map((r) => [r.key, r]));
  return PHONICS_SOUNDS.flatMap((s) => {
    const r = rows.get(s.key);
    return r ? [{ ...s, lines: r.lines, fileId: r.fileId?.toString() ?? null }] : [];
  });
}

/** GET /files/:id gate for `phonics_sound`. A file no sound or chant points at (replaced) is refused. */
export async function assertPhonicsFileReadAccess(ctx: AppContext, fileId: string): Promise<void> {
  requirePhonicsView(ctx.auth);
  const by = { fileId: new Types.ObjectId(fileId) };
  if (!(await PhonicsSound.exists(by)) && !(await PhonicsChant.exists(by))) throw new ForbiddenError(FORBIDDEN_BN);
}
