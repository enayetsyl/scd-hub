import { ContentArtifact } from "../models/ContentArtifact";

/** The passage (stimulus) a question is built on — shown above the question in review. */
export interface QuestionPassage {
  title: string | null;
  text: string | null;
}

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
    if (id) out.set(id, { title: nonEmpty(p.title), text: nonEmpty(p.content) });
  }
  return out;
}

/** The passage for one question payload (both null when it has none). */
export function passageFor(payload: Record<string, unknown>, passages: Map<string, QuestionPassage>): QuestionPassage {
  const ref = nonEmpty(payload.stimulus_ref);
  return (ref ? passages.get(ref) : undefined) ?? { title: null, text: null };
}
