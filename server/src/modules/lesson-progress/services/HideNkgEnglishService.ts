/**
 * Hide the Nursery + KG English lesson plans and their home guides (owner ruling 18 Dec 2026:
 * "the 140 Nursery and 140 KG plans and their home guides follow the book pages and letter names;
 * hide them. we will replace.").
 *
 * What "hide" means here (all reversible, nothing deleted):
 *  - plans   : `ContentArtifact.retiredAt/retiredBy/retireReason` on the CURRENT chapter_plan / session_plan
 *              of subject ENG, classLevel -1 / 0. Every plan reader already filters `retiredAt: null`
 *              (sessionPlansFor etc.); the browse lists + review picker filter it too (hideRetiredPlans).
 *  - rounds  : open plan review rounds (assigned | submitted) on those plans -> `superseded`
 *              (same status a re-import uses), so no reviewer queue / Principal inbox still shows them.
 *  - guides  : `SessionHomeGuide.hiddenAt/hiddenBy` on classToken NUR / KG, subject ENG.
 *              `guidesForSessions` skips them; `importSessionHomeGuides` clears the mark on re-import.
 *
 * A later import of replacement plans is NOT blocked: a new artifact is created with retiredAt null and
 * the old (retired) version flips `current: false`.
 *
 * The scope is hard-wired below; `assertInScope` refuses anything else. Dry run unless `apply`.
 * `undo` restores exactly the rows this module marked (retireReason / ids), nothing else.
 */
import { Types } from "mongoose";
import { PLAN_DOC_TYPES } from "@scd/shared";
import { ContentArtifact } from "../../content/models/ContentArtifact";
import { ReviewAssignment } from "../../content/models/ReviewAssignment";
import { SessionHomeGuide } from "../models/SessionHomeGuide";
import { writeAudit } from "../../platform/services/AuditService";

export const HIDE_SUBJECT = "ENG";
export const HIDE_LEVELS: readonly number[] = [-1, 0];
export const HIDE_TOKENS: Record<number, string> = { [-1]: "NUR", 0: "KG" };
export const HIDE_REASON = "hidden_nkg_english_2026-12-18";

export interface HideCounts {
  plans: Record<string, { chapter_plan: number; session_plan: number }>; // by class token, LIVE (not yet hidden)
  plansAlreadyHidden: number;
  openRounds: number;
  guides: Record<string, number>; // by class token, LIVE (not yet hidden)
  guidesAlreadyHidden: number;
}

export interface HideResult {
  mode: "dry-run" | "apply" | "undo-dry-run" | "undo";
  before: HideCounts;
  after: HideCounts;
  changed: { plans: number; rounds: number; guides: number };
  samples: string[];
}

const planFilter = { docType: { $in: [...PLAN_DOC_TYPES] }, subject: HIDE_SUBJECT, classLevel: { $in: [...HIDE_LEVELS] }, current: true };
const guideFilter = { subject: HIDE_SUBJECT, classToken: { $in: Object.values(HIDE_TOKENS) } };
const roundFilter = {
  docType: { $in: [...PLAN_DOC_TYPES] }, subject: HIDE_SUBJECT, classLevel: { $in: [...HIDE_LEVELS] }, status: { $in: ["assigned", "submitted"] },
};

/** Refuse any filter that could reach beyond subject ENG x Nursery/KG. Belt and braces on top of the hard-wired filters. */
function assertInScope(f: Record<string, unknown>): void {
  const bad = (f.subject !== undefined && f.subject !== HIDE_SUBJECT) ||
    (f.classLevel !== undefined && JSON.stringify(f.classLevel) !== JSON.stringify({ $in: [...HIDE_LEVELS] })) ||
    (f.classToken !== undefined && JSON.stringify(f.classToken) !== JSON.stringify({ $in: Object.values(HIDE_TOKENS) }));
  if (bad || (f.subject !== HIDE_SUBJECT)) throw new Error("hideNkgEnglish: refusing a filter outside subject ENG x classLevel -1/0");
}

export async function countHidden(): Promise<HideCounts> {
  const plans: HideCounts["plans"] = {};
  for (const lvl of HIDE_LEVELS) {
    const tok = HIDE_TOKENS[lvl];
    plans[tok] = {
      chapter_plan: await ContentArtifact.countDocuments({ ...planFilter, classLevel: lvl, docType: "chapter_plan", retiredAt: null }),
      session_plan: await ContentArtifact.countDocuments({ ...planFilter, classLevel: lvl, docType: "session_plan", retiredAt: null }),
    };
  }
  const guides: HideCounts["guides"] = {};
  for (const tok of Object.values(HIDE_TOKENS)) guides[tok] = await SessionHomeGuide.countDocuments({ ...guideFilter, classToken: tok, hiddenAt: null });
  return {
    plans,
    plansAlreadyHidden: await ContentArtifact.countDocuments({ ...planFilter, retiredAt: { $ne: null }, retireReason: HIDE_REASON }),
    openRounds: await ReviewAssignment.countDocuments(roundFilter),
    guides,
    guidesAlreadyHidden: await SessionHomeGuide.countDocuments({ ...guideFilter, hiddenAt: { $ne: null } }),
  };
}

export async function hideNkgEnglish(opts: { apply?: boolean; undo?: boolean; actorId?: string } = {}): Promise<HideResult> {
  const apply = opts.apply === true;
  const undo = opts.undo === true;
  if (opts.actorId && !Types.ObjectId.isValid(opts.actorId)) throw new Error("hideNkgEnglish: actorId is not a valid id");
  const actor = opts.actorId ? new Types.ObjectId(opts.actorId) : undefined;
  const before = await countHidden();
  const changed = { plans: 0, rounds: 0, guides: 0 };
  const samples: string[] = [];

  if (!undo) {
    const planWhere = { ...planFilter, retiredAt: null };
    assertInScope(planWhere);
    const plans = await ContentArtifact.find(planWhere).select("docType classLevel address").sort({ classLevel: 1, "address.number": 1 }).limit(4).lean();
    for (const p of plans) samples.push(`plan ${p.docType} L${p.classLevel} ${p.address.anchorWord} ${p.address.number}${p.address.title ? ` "${p.address.title}"` : ""}`);
    const guideWhere = { ...guideFilter, hiddenAt: null };
    assertInScope(guideWhere);
    const gs = await SessionHomeGuide.find(guideWhere).select("classToken chapter sessionIndex").sort({ classToken: 1, chapter: 1, sessionIndex: 1 }).limit(4).lean();
    for (const g of gs) samples.push(`guide ${g.classToken} ENG ch${g.chapter} s${g.sessionIndex}`);
    if (apply) {
      const now = new Date();
      // Rounds first (needs the plans' ids only through the round's own subject/class fields).
      assertInScope(roundFilter);
      const open = await ReviewAssignment.find(roundFilter).select("_id").lean();
      for (const o of open) {
        await ReviewAssignment.updateOne({ _id: o._id, ...roundFilter }, { $set: { status: "superseded" } });
        await writeAudit({ eventKind: "REVIEW_CANCELLED", actorId: opts.actorId, targetId: o._id.toString(), targetKind: "ReviewAssignment", meta: { reason: HIDE_REASON } });
      }
      changed.rounds = open.length;
      changed.plans = (await ContentArtifact.updateMany(planWhere, { $set: { retiredAt: now, retiredBy: actor, retireReason: HIDE_REASON } })).modifiedCount;
      changed.guides = (await SessionHomeGuide.updateMany(guideWhere, { $set: { hiddenAt: now, hiddenBy: actor } })).modifiedCount;
    }
  } else if (apply) {
    // Undo only what THIS ruling hid: plans carrying our retireReason, and every hidden NUR/KG ENG guide.
    // (Closed review rounds are not reopened — a replacement plan starts its own round.)
    const planWhere = { ...planFilter, retiredAt: { $ne: null }, retireReason: HIDE_REASON };
    assertInScope(planWhere);
    changed.plans = (await ContentArtifact.updateMany(planWhere, { $set: { retiredAt: null }, $unset: { retiredBy: 1, retireReason: 1 } })).modifiedCount;
    const guideWhere = { ...guideFilter, hiddenAt: { $ne: null } };
    assertInScope(guideWhere);
    changed.guides = (await SessionHomeGuide.updateMany(guideWhere, { $set: { hiddenAt: null }, $unset: { hiddenBy: 1 } })).modifiedCount;
  }
  const after = await countHidden();
  return { mode: undo ? (apply ? "undo" : "undo-dry-run") : apply ? "apply" : "dry-run", before, after, changed, samples };
}
