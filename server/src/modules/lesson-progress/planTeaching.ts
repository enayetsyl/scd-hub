/**
 * What a session plan says a lesson teaches, as it may be shown outside the teacher's card (missed-classes,
 * D-#1758): the বিষয়বস্তু (must-cover) lines and the learning objective. Pure.
 * multi_period plans carry them in `session_header`; a single_period_standalone plan in its inlined `spine`.
 */
import { guardianHomeworkText } from "./planHomework";

export interface PlanTeaching {
  topicsBn: string[];
  objectiveBn: string | null;
}

export interface TeachingPlanShape {
  session_header?: { must_cover?: unknown; objective?: unknown };
  spine?: { must_cover?: { items?: unknown }; objective?: { text?: unknown } };
}

/** "(Must-Cover 1–2)" pointers and TOP-/LO- codes are for the plan's authors, never shown. */
const POINTER = /\s*[([][^()[\]]*(?:Must[- ]?Cover|\b(?:TOP|LO)-[A-Z0-9])[^()[\]]*[)\]]/gi;
const BARE_CODE = /\s*\b(?:TOP|LO)-[A-Z0-9][A-Z0-9.-]*[A-Z0-9]/g;
const BARE_POINTER = /\bMust[- ]?Cover\s*[0-9০-৯]*(?:\s*[–-]\s*[0-9০-৯]+)?/gi;
/** What a removed code leaves at the start: ": যোগ", "— ভাগফল". */
const LEFTOVER = /^[\s:;,—–-]+/;

function clean(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const text = guardianHomeworkText(v.replace(POINTER, "").replace(BARE_CODE, "").replace(BARE_POINTER, "").replace(LEFTOVER, ""));
  return text?.trim() || null;
}

export function planTeaching(plan: TeachingPlanShape | null | undefined): PlanTeaching {
  const must: unknown[] = Array.isArray(plan?.spine?.must_cover?.items) ? plan!.spine!.must_cover!.items : [plan?.session_header?.must_cover];
  return {
    topicsBn: must.flatMap((m) => clean(m) ?? []),
    objectiveBn: clean(plan?.spine?.objective?.text ?? plan?.session_header?.objective),
  };
}
