/**
 * Class-note auto-fill from the picked session plan(s). Pure — the server tests require it.
 */

/** The declare form's own default when no time is stated. */
export const DEFAULT_HW_MINUTES = "20";

export interface PlanFillSession {
  finished: boolean;
  objectiveBn?: string | null;
  homeworkBn?: string | null;
  homeworkMinutes?: number | null;
  homeworkNeedsPick?: boolean | null;
  topicCode?: string | null;
}

export interface PlanFill {
  taught: string;
  homework: string;
  /** null = some homework states no clear total. */
  minutes: number | null;
  topics: string[];
}

/** Why the teacher has to write (part of) the homework, over the finished picked sessions. */
export function planHomeworkHints(sessions: readonly PlanFillSession[]): { pick: boolean; none: boolean } {
  const done = sessions.filter((s) => s.finished);
  return { pick: done.some((s) => s.homeworkNeedsPick), none: done.some((s) => !s.homeworkBn && !s.homeworkNeedsPick) };
}

export interface NoteForm {
  taught: string;
  hwMode: "DECLARE" | "NIL" | null;
  topics: string[];
  hwDesc: string;
  timeDecl: string;
  qCount: string;
}

export type NoteField = keyof NoteForm;

const HOMEWORK_PARTS: readonly NoteField[] = ["topics", "hwDesc", "timeDecl", "qCount"];

/** Record a teacher's edit. Editing any part of the homework also settles the yes/no answer. */
export function touch(touched: Set<NoteField>, field: NoteField): void {
  touched.add(field);
  if (HOMEWORK_PARTS.includes(field)) touched.add("hwMode");
}

/** Objectives come from every picked session; homework only from the finished ones. */
export function planFill(sessions: readonly PlanFillSession[]): PlanFill {
  const withHw = sessions.filter((s) => s.finished && s.homeworkBn);
  const minutes = withHw.map((s) => s.homeworkMinutes);
  return {
    taught: sessions.map((s) => s.objectiveBn).filter(Boolean).join("\n"),
    homework: withHw.map((s) => s.homeworkBn).join("\n"),
    minutes: minutes.length > 0 && minutes.every((m) => m != null) ? minutes.reduce<number>((a, m) => a + (m as number), 0) : null,
    topics: [...new Set(withHw.map((s) => s.topicCode).filter((c): c is string => !!c))],
  };
}

/**
 * The form after the picked sessions change: only fields the teacher has not touched follow the plan
 * (and go back to blank when the plan no longer gives them). The homework block moves as one: once the
 * teacher has edited any part of it, later picks leave all of it alone ("bring again" re-fills).
 * `homeworkToo` false = the day already has its homework answer (or it is not known yet).
 */
export function applyPlanFill(form: NoteForm, fill: PlanFill, touched: ReadonlySet<NoteField>, homeworkToo: boolean): NoteForm {
  const next: NoteForm = { ...form };
  if (!touched.has("taught")) next.taught = fill.taught;
  // Every homework edit also marks `hwMode` (see `touch`).
  if (!homeworkToo || touched.has("hwMode")) return next;
  next.hwMode = fill.homework ? "DECLARE" : null;
  next.hwDesc = fill.homework;
  next.timeDecl = fill.minutes != null ? String(fill.minutes) : DEFAULT_HW_MINUTES;
  next.topics = fill.topics;
  return next;
}

/** "Bring from the plan again": replaces what the plan has a value for, never blanks the rest. */
export function refillFromPlan(form: NoteForm, fill: PlanFill): NoteForm {
  const next: NoteForm = { ...form };
  if (fill.taught) next.taught = fill.taught;
  if (!fill.homework) return next;
  next.hwMode = "DECLARE";
  next.hwDesc = fill.homework;
  next.timeDecl = fill.minutes != null ? String(fill.minutes) : DEFAULT_HW_MINUTES;
  if (fill.topics.length > 0) next.topics = fill.topics;
  // The old count belonged to the text just replaced.
  next.qCount = "";
  return next;
}

/** The fields "bring from the plan again" replaces (only these stop being the teacher's own). */
export function refilledFields(fill: PlanFill): NoteField[] {
  const fields: NoteField[] = fill.taught ? ["taught"] : [];
  if (fill.homework) fields.push("hwMode", "hwDesc", "timeDecl", "qCount", ...(fill.topics.length > 0 ? (["topics"] as const) : []));
  return fields;
}

/** Would "bring again" replace something the teacher typed or picked? */
export function refillReplacesTyped(form: NoteForm, fill: PlanFill, touched: ReadonlySet<NoteField>): boolean {
  const next = refillFromPlan(form, fill);
  return (["taught", "hwMode", "hwDesc", "timeDecl", "qCount", "topics"] as const).some(
    (f) => touched.has(f) && String(form[f]).trim() !== "" && String(next[f]) !== String(form[f]),
  );
}

/** The day's already-declared homework item for this শাখা and subject. */
export interface DayHomework {
  topTags?: string[] | null;
  description?: string | null;
  qCount?: number | null;
  timeDecl?: number | null;
}

/**
 * The day already has its homework answer (an item, else a "no homework" declaration): every homework
 * field the teacher has not touched takes it, so a second period never writes over the first.
 */
export function seedFromDay(form: NoteForm, touched: ReadonlySet<NoteField>, item: DayHomework | null, nil: boolean): NoteForm {
  const next: NoteForm = { ...form };
  if (!item) {
    if (nil && !touched.has("hwMode")) next.hwMode = "NIL";
    return next;
  }
  if (!touched.has("hwMode")) next.hwMode = "DECLARE";
  if (!touched.has("topics")) next.topics = item.topTags ?? [];
  if (!touched.has("hwDesc")) next.hwDesc = item.description ?? "";
  if (!touched.has("timeDecl")) next.timeDecl = item.timeDecl != null ? String(item.timeDecl) : DEFAULT_HW_MINUTES;
  if (!touched.has("qCount")) next.qCount = item.qCount != null ? String(item.qCount) : "";
  return next;
}

/** The declared text that sending `description` would write over; null = nothing is replaced. */
export function replacedHomework(item: DayHomework | null, description: string | null | undefined): string | null {
  const old = item?.description?.trim();
  return old && description != null && description.trim() !== old ? old : null;
}

const words = (s: string): string[] => s.normalize("NFC").split(/[\s।?!;,.:()"'“”‘’—–-]+/).filter(Boolean);

/** R3: are at least half of the plan homework's words still in the text, in the plan's order? */
export function keepsPlanText(planText: string | null | undefined, text: string): boolean {
  const plan = words(planText ?? "");
  const now = words(text);
  if (plan.length === 0) return false;
  // Longest common subsequence of words, one row at a time.
  let row = new Array<number>(now.length + 1).fill(0);
  for (const w of plan) {
    const next = [0];
    for (let j = 0; j < now.length; j++) next.push(w === now[j] ? row[j] + 1 : Math.max(row[j + 1], next[j]));
    row = next;
  }
  return row[now.length] * 2 >= plan.length;
}

/**
 * Should the class note send the homework's files? Omitted = the item keeps what it has. A card never
 * shows the declared item's own files, so an untouched picker must not overwrite them (or a list it
 * could not read).
 */
export function sendsHomeworkFiles(filesTouched: boolean, itemsRead: boolean, item: { attachmentIds?: string[] | null } | null): boolean {
  return filesTouched || (itemsRead && !item?.attachmentIds?.length);
}

const nfc = (s: string): string => s.normalize("NFC");
/** "আপনি …" speaks to the reader of the plan — the teacher — whoever else the sentence names. */
const YOU = new RegExp(nfc("আপনি|আপনার|আপনাকে"));
/** A polite instruction: a word ending in "-বেন" (দেবেন, দেখবেন, নেবেন, করবেন …). */
const POLITE_VERB = new RegExp(nfc("[\\u0980-\\u09FF](?:বেন)(?![\\u0980-\\u09FF])"));
/** "খাতা দেখে নিন", "জমা নিন": the plain imperative a plan uses for the teacher's own checking. */
const CHECK_WORK = new RegExp(nfc("দেখে\\s*নিন|জমা\\s*নিন|খাতা.*দেখুন"));
/** "শিক্ষক" as the subject (not "শিক্ষককে", "শিক্ষকের"): the line is the teacher's, guardian named or not. */
const TEACHER_SUBJECT = new RegExp(nfc("(?<![\\u0980-\\u09FF])শিক্ষক(?![\\u0980-\\u09FF])"));
/** A sentence about the guardian ("অভিভাবক … দেবেন") is meant for them; "অভিভাবককে …" is still to the teacher. */
const TO_GUARDIAN = new RegExp(nfc("অভিভাবক(?!(?:দের)?(?:কে| জানা))"));
/** Other grown-ups at home as the doer. A whole word only: "মাকে", "বাবার", "বাড়ির একজনকে" are not the doer. */
const NOT_BN = "(?![\\u0980-\\u09FF])";
const KIN = "(?:মা|বাবা|দাদা|দাদি|দাদী|নানা(?!\\s+(?:রকম|ধরন|রং|রঙ))|নানি|নানী)";
const HOME_DOER = new RegExp(
  nfc(
    [
      `(?<![\\u0980-\\u09FF-])(?:${KIN}(?:(?:\\s*-\\s*|\\s+(?:বা|ও)\\s+)${KIN})*(?!-|\\s+(?:বা|ও)\\s)|তিনি|তাঁরা)${NOT_BN}`,
      `(?:বাড়ির|একজন)\\s+বড়ো?${NOT_BN}`,
      `বাড়ির\\s+(?:একজন|কেউ)${NOT_BN}(?!\\s+বড়)`,
      `(?<![\\u0980-\\u09FF])বড়ো?(?:\\s+কেউ|রা)${NOT_BN}`,
      // "বড় টিক দেবেন": a bare "বড়" opening the sentence is the grown-up, unless it says how big to write.
      `^(?:\\([^)]*\\)\\s*)?বড়ো?${NOT_BN}(?!\\s+(?:করে|অক্ষর|হরফ|হাতে|ঘর))`,
      `কাজ(?:টি)?\\s+বড়ো?\\s+করবেন`,
    ].join("|"),
  ),
);
/** "আপনি শুধু পাশে বসে দেখবেন": homework is done at home, so this "আপনি" is the guardian. */
const SIT_BESIDE = new RegExp(nfc("পাশে\\s*বসে"));

/** R1: the homework sentences that address the teacher — marked for removal, never removed. */
export function teacherLines(text: string): string[] {
  const sentences = text.replace(/\.\s+/g, ".\n").match(/[^।?!;\n]+[।?!;]?/g) ?? [];
  return sentences
    .map((s) => s.trim())
    .filter((s) => {
      const n = nfc(s);
      if (TEACHER_SUBJECT.test(n)) return true;
      if (SIT_BESIDE.test(n)) return false;
      return YOU.test(n) || ((POLITE_VERB.test(n) || CHECK_WORK.test(n)) && !TO_GUARDIAN.test(n) && !HOME_DOER.test(n));
    });
}
