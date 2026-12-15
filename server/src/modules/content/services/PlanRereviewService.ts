/**
 * PlanRereviewService — "you already reviewed an earlier version of this plan".
 *
 * A re-import closes the reviewer's old round and opens a NEW round on the new version
 * (ContentService.importEnvelope + ReviewService), so the plan shows as "বাকি" again and the
 * teacher thinks the earlier work was lost. This module finds, for plan rounds, the reviewer's own
 * LATEST earlier round WITH a verdict on the same plan thread, and names the plan sections that
 * differ between that round's version and the current one.
 *
 * Read-only. Identity plane (a reviewer's userId + feedback), behind the ADR-005 firewall.
 * Batched: one ReviewAssignment query per reviewer for a whole list (index reviewerId+status),
 * never one per row.
 */
import { Types } from "mongoose";
import { PLAN_DOC_TYPES, REVIEW_VERDICTS } from "@scd/shared";
import { ReviewAssignment } from "../models/ReviewAssignment";
import { ContentArtifact } from "../models/ContentArtifact";

/** What we need of a current plan round to look for its earlier twin. */
export interface RereviewProbe {
  id: string;
  reviewerId: string;
  artifactId: string;
  docType: string;
  subject: string;
  classLevel: number;
  anchorWord: string;
  addressNumber: string;
  sessionIndex?: number | null;
  assignedAt: Date;
}

export interface EarlierRound {
  /** The earlier round's id. */
  roundId: string;
  /** The version (artifact) that earlier round was on. */
  artifactId: string;
  verdict: string;
  submittedAt: Date | null;
  feedback: string | null;
}

interface RawEarlier {
  _id: Types.ObjectId;
  reviewerId: Types.ObjectId;
  artifactId: Types.ObjectId;
  docType: string;
  subject: string;
  classLevel: number;
  anchorWord: string;
  addressNumber: string;
  sessionIndex?: number | null;
  assignedAt: Date;
  verdict?: string | null;
  feedback?: string | null;
  submittedAt?: Date | null;
}

const threadKey = (r: {
  reviewerId: { toString(): string };
  docType: string;
  subject: string;
  classLevel: number;
  anchorWord: string;
  addressNumber: string;
  sessionIndex?: number | null;
}): string =>
  [r.reviewerId.toString(), r.docType, r.subject, r.classLevel, r.anchorWord, r.addressNumber, r.sessionIndex ?? ""].join("|");

const stamp = (r: { submittedAt?: Date | null; assignedAt: Date }): number => (r.submittedAt ?? r.assignedAt).getTime();

/**
 * For each probe (a plan round), the same reviewer's latest OLDER round with a verdict on the same
 * thread (docType, subject, classLevel, anchorWord, addressNumber, sessionIndex) and a DIFFERENT
 * version. Status may be `submitted` or `superseded` (a superseded round keeps its verdict).
 * Question rounds are never probed (the docType gate) — they have their own thread key (qid).
 * Returns a map keyed by the probe's id; probes with no earlier round are absent.
 */
export async function earlierVerdictRounds(probes: readonly RereviewProbe[]): Promise<Map<string, EarlierRound>> {
  const out = new Map<string, EarlierRound>();
  const plans = probes.filter((p) => (PLAN_DOC_TYPES as readonly string[]).includes(p.docType));
  if (plans.length === 0) return out;

  const byReviewer = new Map<string, RereviewProbe[]>();
  for (const p of plans) byReviewer.set(p.reviewerId, [...(byReviewer.get(p.reviewerId) ?? []), p]);

  for (const [reviewerId, rows] of byReviewer) {
    if (!Types.ObjectId.isValid(reviewerId)) continue;
    const candidates = (await ReviewAssignment.find({
      reviewerId: new Types.ObjectId(reviewerId),
      docType: { $in: [...new Set(rows.map((r) => r.docType))] },
      status: { $in: ["submitted", "superseded"] },
      verdict: { $in: [...REVIEW_VERDICTS] },
      subject: { $in: [...new Set(rows.map((r) => r.subject))] },
      classLevel: { $in: [...new Set(rows.map((r) => r.classLevel))] },
      addressNumber: { $in: [...new Set(rows.map((r) => r.addressNumber))] },
    })
      .select("reviewerId artifactId docType subject classLevel anchorWord addressNumber sessionIndex assignedAt verdict feedback submittedAt")
      .lean()) as unknown as RawEarlier[];
    if (candidates.length === 0) continue;

    const byThread = new Map<string, RawEarlier[]>();
    for (const c of candidates) byThread.set(threadKey(c), [...(byThread.get(threadKey(c)) ?? []), c]);

    for (const p of rows) {
      const pool = byThread.get(threadKey({ ...p, reviewerId })) ?? [];
      let best: RawEarlier | null = null;
      for (const c of pool) {
        if (c._id.toString() === p.id) continue;
        const older = c.assignedAt.getTime() < p.assignedAt.getTime() ||
          (c.assignedAt.getTime() === p.assignedAt.getTime() && c._id.toString() < p.id);
        if (!older) continue;
        if (!best || stamp(c) > stamp(best) || (stamp(c) === stamp(best) && c._id.toString() > best._id.toString())) best = c;
      }
      // The LATEST earlier verdict round decides. If it is on the SAME version as this round (the
      // same version re-assigned), the teacher already reviewed exactly this text: no notice.
      if (best && best.artifactId.toString() !== p.artifactId) {
        out.set(p.id, {
          roundId: best._id.toString(),
          artifactId: best.artifactId.toString(),
          verdict: best.verdict as string,
          submittedAt: best.submittedAt ?? null,
          feedback: best.feedback ?? null,
        });
      }
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// What changed between two versions
// ---------------------------------------------------------------------------

/** Plain Bangla section names, the headings the teacher sees on the plan page (render_plan.py). */
const SPINE_SECTIONS: Record<string, string> = {
  objective: "শিখন-উদ্দেশ্য",
  must_cover: "আবশ্যিক বিষয়",
  bloom: "ব্লুম-স্তর",
  exit_check: "Exit-Check",
  islamic_alignment: "ইসলামি দিক",
  revision: "পুনরালোচনা",
  homework: "বাড়ির কাজ",
};

const SESSION_SECTIONS: Record<string, string> = {
  session_form: "পিরিয়ডের ক্রম ও সংখ্যা",
  period_index: "পিরিয়ডের ক্রম ও সংখ্যা",
  period_of: "পিরিয়ডের ক্রম ও সংখ্যা",
  session_title: "শিরোনাম",
  summary: "এক নজরে ও শিক্ষকের প্রস্তুতি",
  session_header: "এই পিরিয়ডে",
  lesson_flow: "পাঠ-প্রবাহ (ধাপ ও সময়)",
  flex_zone: "মুক্ত-অঞ্চল",
  replacement_section: "ইসলামি দিক (এই পিরিয়ডের বদলি লেখা)",
  flow_card: "এক নজরে পুরো ক্লাস",
};

const CHAPTER_SECTIONS: Record<string, string> = {
  period_count: "পিরিয়ডের সংখ্যা",
  summary: "এক নজরে ও শিক্ষকের প্রস্তুতি",
  session_map: "কোন পিরিয়ডে কী",
  overview_card: "অধ্যায় এক নজরে",
};

export const OTHER_SECTION = "অন্যান্য অংশ";
export const MAX_CHANGED_SECTIONS = 6;

export interface PlanSectionDiff {
  /** False when either version has no readable plan body — nothing can be said about changes. */
  comparable: boolean;
  /** Comparable and every field is the same. */
  identical: boolean;
  /** At most MAX_CHANGED_SECTIONS names, in plan order. */
  sections: string[];
  /** How many further changed sections were left out of `sections`. */
  moreCount: number;
}

/** JSON with sorted object keys, so equal content compares equal whatever the key order. */
export function canonicalJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(",")}]`;
  if (v && typeof v === "object") {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(v === undefined ? null : v);
}

function planBody(envelope: unknown, docType: string): Record<string, unknown> | null {
  const payload = (envelope as { payload?: Record<string, unknown> } | null | undefined)?.payload;
  const body = payload?.[docType];
  return body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : null;
}

/**
 * The plan sections that differ between two envelopes of the same plan type (session_plan |
 * chapter_plan). Compared field by field at the top of the plan body (canonical JSON per field);
 * `spine` is compared one level down because it holds the seven named sections of the page.
 * Several keys that read as one section collapse to one name; an unknown key is "অন্যান্য অংশ".
 */
export function diffPlanSections(before: unknown, after: unknown, docType: string): PlanSectionDiff {
  const a = planBody(before, docType);
  const b = planBody(after, docType);
  if (!a || !b) return { comparable: false, identical: false, sections: [], moreCount: 0 };

  const names = docType === "chapter_plan" ? CHAPTER_SECTIONS : SESSION_SECTIONS;
  const changed: string[] = [];
  const add = (n: string): void => {
    if (!changed.includes(n)) changed.push(n);
  };
  const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])];
  // Plan-page order: known sections in table order first, spine sections in the middle, unknowns last.
  const order = Object.keys(names);
  keys.sort((x, y) => (order.indexOf(x) === -1 ? 999 : order.indexOf(x)) - (order.indexOf(y) === -1 ? 999 : order.indexOf(y)));

  let other = false;
  for (const k of keys) {
    if (k === "spine") {
      const sa = (a.spine ?? {}) as Record<string, unknown>;
      const sb = (b.spine ?? {}) as Record<string, unknown>;
      if (canonicalJson(sa) === canonicalJson(sb)) continue;
      const sk = [...new Set([...Object.keys(sa), ...Object.keys(sb)])];
      const sorder = Object.keys(SPINE_SECTIONS);
      sk.sort((x, y) => (sorder.indexOf(x) === -1 ? 999 : sorder.indexOf(x)) - (sorder.indexOf(y) === -1 ? 999 : sorder.indexOf(y)));
      for (const s of sk) {
        if (canonicalJson(sa[s]) === canonicalJson(sb[s])) continue;
        if (SPINE_SECTIONS[s]) add(SPINE_SECTIONS[s]);
        else other = true;
      }
      continue;
    }
    if (canonicalJson(a[k]) === canonicalJson(b[k])) continue;
    if (names[k]) add(names[k]);
    else other = true;
  }
  if (other) add(OTHER_SECTION);
  return {
    comparable: true,
    identical: changed.length === 0,
    sections: changed.slice(0, MAX_CHANGED_SECTIONS),
    moreCount: Math.max(0, changed.length - MAX_CHANGED_SECTIONS),
  };
}

/** Diff two stored artifacts by id (one batched read). */
export async function diffArtifactsById(earlierId: string, currentId: string, docType: string): Promise<PlanSectionDiff> {
  const ids = [earlierId, currentId].filter((i) => Types.ObjectId.isValid(i)).map((i) => new Types.ObjectId(i));
  const docs = (await ContentArtifact.find({ _id: { $in: ids } })
    .select(`envelopeJson.payload.${docType}`)
    .lean()) as unknown as Array<{ _id: Types.ObjectId; envelopeJson?: unknown }>;
  const by = new Map(docs.map((d) => [d._id.toString(), d.envelopeJson]));
  return diffPlanSections(by.get(earlierId), by.get(currentId), docType);
}

export const EARLIER_FEEDBACK_MAX = 200;

/** A short, single-purpose excerpt of the earlier feedback for the notice. */
export function shortFeedback(s: string | null | undefined): string | null {
  const t = (s ?? "").replace(/\s+/g, " ").trim();
  if (t === "") return null;
  return t.length > EARLIER_FEEDBACK_MAX ? `${t.slice(0, EARLIER_FEEDBACK_MAX - 1)}…` : t;
}

export interface PlanEarlierReview {
  verdict: string;
  submittedAt: string | null;
  feedback: string | null;
  comparable: boolean;
  identical: boolean;
  sections: string[];
  moreCount: number;
}

/**
 * The notice data for ONE round the caller owns, or null (not theirs / not a plan / no earlier
 * verdict). The caller must be the round's reviewer — this never shows another person's verdict.
 */
export async function planEarlierReviewFor(assignmentId: string, callerId: string): Promise<PlanEarlierReview | null> {
  if (!Types.ObjectId.isValid(assignmentId)) return null;
  const cur = (await ReviewAssignment.findById(assignmentId)
    .select("reviewerId artifactId docType subject classLevel anchorWord addressNumber sessionIndex assignedAt")
    .lean()) as unknown as RawEarlier | null;
  if (!cur || cur.reviewerId.toString() !== callerId) return null;
  const earlier = (
    await earlierVerdictRounds([
      {
        id: cur._id.toString(),
        reviewerId: callerId,
        artifactId: cur.artifactId.toString(),
        docType: cur.docType,
        subject: cur.subject,
        classLevel: cur.classLevel,
        anchorWord: cur.anchorWord,
        addressNumber: cur.addressNumber,
        sessionIndex: cur.sessionIndex ?? null,
        assignedAt: cur.assignedAt,
      },
    ])
  ).get(cur._id.toString());
  if (!earlier) return null;
  const diff = await diffArtifactsById(earlier.artifactId, cur.artifactId.toString(), cur.docType);
  return {
    verdict: earlier.verdict,
    submittedAt: earlier.submittedAt ? earlier.submittedAt.toISOString() : null,
    feedback: shortFeedback(earlier.feedback),
    comparable: diff.comparable,
    identical: diff.identical,
    sections: diff.sections,
    moreCount: diff.moreCount,
  };
}
