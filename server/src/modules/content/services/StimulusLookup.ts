import { ContentArtifact } from "../models/ContentArtifact";

/** The passage (stimulus) a question is built on — shown above the question in review. */
export interface QuestionPassage {
  title: string | null;
  text: string | null;
  /** True when the passage has pictures (an image set): only its text can be shown or printed. */
  hasPictures?: boolean;
}

/** Why a passage question cannot stand as it is: nothing to be found, or pictures (with or without text) that are not shown. */
export type PassageProblem = "MISSING" | "PICTURES";

function nonEmpty(v: unknown): string | null {
  return typeof v === "string" && v.trim() !== "" ? v : null;
}

/**
 * Resolve the passages for a page of question payloads with ONE batched query.
 * A payload without `stimulus_ref`, or whose passage is not found, simply has no entry.
 */
export async function loadPassages(payloads: Array<Record<string, unknown>>): Promise<Map<string, QuestionPassage>> {
  const refs = [...new Set(payloads.map((p) => nonEmpty(p.stimulus_ref)).filter((r): r is string => r != null))];
  const out = new Map<string, QuestionPassage>();
  if (refs.length === 0) return out;
  const arts = (await ContentArtifact.find({
    docType: "stimulus",
    current: true,
    "envelopeJson.payload.stimulus_id": { $in: refs },
  })
    .select({ "envelopeJson.payload": 1 })
    .lean()) as unknown as { envelopeJson?: { payload?: Record<string, unknown> } }[];
  for (const a of arts) {
    const p = a.envelopeJson?.payload ?? {};
    const id = nonEmpty(p.stimulus_id);
    if (id) out.set(id, { title: nonEmpty(p.title), text: nonEmpty(p.content), ...(Array.isArray(p.media) && p.media.length > 0 ? { hasPictures: true } : {}) });
  }
  return out;
}

/** The passage for one question payload (both null when it has none). */
export function passageFor(payload: Record<string, unknown>, passages: Map<string, QuestionPassage>): QuestionPassage {
  const ref = nonEmpty(payload.stimulus_ref);
  return (ref ? passages.get(ref) : undefined) ?? { title: null, text: null };
}

/** What is wrong with a question's passage; null when it has none or it can be shown whole. */
export function passageProblemOf(payload: Record<string, unknown>, passages: Map<string, QuestionPassage>): PassageProblem | null {
  if (!nonEmpty(payload.stimulus_ref)) return null;
  const p = passageFor(payload, passages);
  if (p.hasPictures) return "PICTURES";
  return p.text ? null : "MISSING";
}
