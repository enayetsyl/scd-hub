/**
 * A homework sentence that names question-bank numbers, with the questions themselves written in from the
 * SAME session plan's bank. Pure.
 *
 * All or nothing per text, and strict: an answer, marking point or teacher note must never reach a
 * guardian. Anything not recognised with certainty → the text is treated as before (bank tasks removed)
 * and `needsPick` tells the teacher (never the guardian) to choose the task.
 *
 * REVIEWED guardian questions stored beside the plan (`ContentArtifact.guardianQuestions`) are used first.
 */
import { createHash } from "crypto";
import { BANK, guardianHomeworkText, LIKE_THE_BANK, WRITTEN_OUT } from "./planHomework";

export interface PlanBank {
  heading?: unknown;
  items?: unknown;
}

export interface PlanHomework {
  text: string | null;
  /** A bank task was left out and the teacher has to write it. Teacher-only: never part of `text`. */
  needsPick: boolean;
}

const BN_DIGITS = "০১২৩৪৫৬৭৮৯";
const toInt = (s: string): number => Number(s.replace(/[০-৯]/g, (d) => String(BN_DIGITS.indexOf(d))));
const nfc = (s: string): string => s.normalize("NFC");
const re = (source: string, flags = "g"): RegExp =>
  new RegExp(nfc(source).replace(/\u09AF\u09BC/g, "(?:\u09AF\u09BC|\u09DF)").replace(/\u09A1\u09BC/g, "(?:\u09A1\u09BC|\u09DC)"), flags);

const NAME = "প্রশ্ন\\s*-?\\s*ভা[নণ]্ডার";
const BANK_HEADING = re(`${NAME}|Practice bank`, "i");

const NUM = "[0-9০-৯]+(?![0-9০-৯]|\\s*(?:টি|টা|মিনিট|বার|দিন))";
const SEP = "(?:\\s*(?:নম্বর|নং))?\\s*(?:[–—\\-,]|থেকে|ও(?![\\u0980-\\u09FF])|এবং|আর(?![\\u0980-\\u09FF]))\\s*";
const LIST = `${NUM}(?:${SEP}${NUM})*`;
const ADJECTIVE = "(?:নতুন|সংক্ষিপ্ত|বিস্তৃত|বর্ণনামূলক|কুইক|ছোটো|ছোট)";
const TAIL =
  "(?:\\s*(?:নম্বর|নং)(ের|গুলোর|গুলো)?)?" +
  `(?:((?:\\s*${ADJECTIVE})*)\\s*(প্রশ্নগুলোর|প্রশ্নগুলোতে|প্রশ্নগুলো|প্রশ্নটির|প্রশ্নটি|প্রশ্নের|প্রশ্নে|প্রশ্ন)(?![\\u0980-\\u09FF]))?`;
/** Name, what stands before the numbers ([1]), the numbers ([2]), "নম্বর" and "প্রশ্ন…". */
const REFERENCE = `${NAME}(?:ের|ে)?(?:\\s*থেকে)?((?:\\s*\\([^()0-9০-৯]*\\))?(?:\\s*(?:বাকি|অবশিষ্ট))?)\\s*(${LIST})${TAIL}`;
/** Words before the numbers that are a condition of the task: they must not vanish with the name. */
const CONDITION = re("থাকলে|হলে|শুধু|যদি|বাকি|অবশিষ্ট", "");
/** "আর ১৯ নম্বর …": one more reference to the same bank, without its name. */
const FOLLOW_ON = `()(?<=(?<![\\u0980-\\u09FF])(?:আর|ও|এবং|তারপর)\\s+(?:${ADJECTIVE}\\s+)?)(${LIST})(?=\\s*(?:নম্বর|নং))${TAIL}`;
/** A bank of another session or lesson: its numbers are not this plan's. */
const OTHER_PLAN = re("(?:আগের|গত|গতকালের|অন্য|পূর্বের|পরের|(?<!(?:এই|আজকের) )(?:পাঠের|পিরিয়ডের|অধ্যায়ের|দিনের|সেশনের|ক্লাসের)|[0-9০-৯]+(?:-এর)?)(?:\\s*\\([^()]*\\))?\\s*$", "");
/** Words that say a number belongs to something else than the bank: a sheet, a page, an exercise, the book. */
const OTHER_SOURCE = re("শিট|অনুশীলনী|Exercise|Question|পৃষ্ঠা|পৃ\\.|ছাপা|পাতা|Unit|Lesson|ক্রম|বইয়ের|Q(?=[0-9])|(?<![A-Za-z])[A-H](?![A-Za-z])", "gi");
const NUMBER_FOLLOWS = /^(?:ের|-?এর|-?র)?[\s\-–]*[0-9০-৯]/;

/**
 * Whose number starts at `at`: "numbered" = the nearest such word has its own number right after it (this
 * one, or one earlier in its list), "bare" = the word has none, so it is not certain; "none" = no such word.
 */
function sourceOf(text: string, at: number): "numbered" | "bare" | "none" {
  const clause = text.slice(0, at + 1).split(/[।;]/).pop()!;
  const word = [...clause.matchAll(OTHER_SOURCE)].pop();
  if (!word || clause.length - word.index > 30) return "none";
  return NUMBER_FOLLOWS.test(clause.slice(word.index + word[0].length)) ? "numbered" : "bare";
}

/** A number joined to the replaced words ("১৪ ও নিচের…"): a bank number that was not inserted. */
const LOOSE_NUMBER = re(
  "[0-9০-৯]\\s*(?:(?:নম্বর|নং)\\s*)?(?:,|ও|এবং|আর|থেকে|[–—\\-])\\s*নিচের|(?:প্রশ্নগুলো|প্রশ্নটি)(?:র|তে)?\\s*(?:,|ও|এবং|আর|থেকে)\\s*[0-9০-৯]+(?![0-9০-৯]|\\s*(?:টি|টা|মিনিট|বার|দিন|বাক্য|লাইন))",
  "",
);

/** After the numbers were replaced, these would still be numbers of questions. */
const STRAY = re(
  "[0-9০-৯]+\\s*(?:নম্বর|নং)|[0-9০-৯]+\\s*[–—\\-]\\s*[0-9০-৯]+(?![0-9০-৯]|\\s*(?:টি|টা|মিনিট|বার|দিন|বাক্য|লাইন))|(?<![\\u0980-\\u09FF])(?:আর|ও|এবং)\\s+[0-9০-৯]+(?![0-9০-৯]|\\s*(?:টি|টা|মিনিট|বার|দিন|বাক্য|লাইন))",
);

// --- One bank line → the question alone, or null. ------------------------------------------------

const ITEM_NUMBER = /^\s*([0-9০-৯]{1,3})\s*[.)।]\s+/;
/** "উত্তর:", "উত্তর-সংকেত:", "(সম্ভাব্য উত্তর):", "Answer:" — with the bracket or dash that leads into it. */
const MARKER = re(
  "\\s*(?:[—–]\\s*)?[(\\[]?\\s*(?:(?:সঠিক|সম্ভাব্য|নমুনা|আদর্শ)\\s+)?(?:উত্তর(?:ের\\s*(?:পয়েন্ট|সংকেত)|[-\\s]?(?:বাক্য|সংকেত|সূত্র|পয়েন্ট))?|(?<![A-Za-z,]\\s*)(?:Answers?|Ans))\\s*\\)?\\s*[:ঃ]",
  "gi",
);
/** "প্রশ্ন? — উত্তর": the first dash after a finished sentence (a bracket of "/" choices may stand between). */
const ANSWER_DASH = /(?<=[।?!.]["'’”]?(?:\s*\([^()]*\/[^()]*\))?)\s+—\s+/;
/** Two option labels at least: "ক) … খ) …", "(ক) …", "A) …". */
const OPTIONS = /^(?:\(?ক\)[\s\S]*খ\)|\(?[Aa]\)[\s\S]*[Bb]\))/;
/** What may stand after the first "?" of a question without being its answer. */
const AFTER_QUESTION = [
  re("^(?:\\([^()=✓]* / [^()=✓]*\\)|\\(\\s*শব্দ-?\\s*বাক্স\\s*[:ঃ][^()]*\\))[।.]?$", ""),
  /_{2,}|-{3,}/,
  /^\(?Answer (?:in|with)\b[^.?!]*[.:]?\)?$/,
  /^Fill in\s*:/,
  re("^[^।?!]*লেখো[।.]?$", ""),
];
/** A type label of the teacher's ("ঠিক না ভুল (জ্ঞান-যাচাই):"): it tells the child nothing. */
const LABEL = re("\\s*[(\\[]\\s*(?:জ্ঞান-যাচাই|অনুধাবন|প্রয়োগ)\\s*[)\\]]");

/** Is there text after the first "?" that could be the answer? */
function mayHoldAnswer(head: string): boolean {
  const at = head.indexOf("?");
  const rest = at < 0 ? "" : head.slice(at + 1).trim();
  if (!rest) return false;
  // "True or false? …" and a dialogue are themselves the question.
  if (/^True or false\?/i.test(head) || (/^[A-Z][a-z]+\s*:/.test(head) && /^[A-Z][a-z]+\s*:/.test(rest))) return false;
  const options = rest.replace(/^[—–:]\s*/, "");
  if (OPTIONS.test(options) && !options.includes("—")) return false;
  return !AFTER_QUESTION.some((form) => form.test(rest));
}

/** A "(a / b)" choice whose right word already stands in the question ("Two windows: window or windows?"). */
function answersItself(head: string, answer: string): boolean {
  const word = answer.replace(/^[\s:—–]+|[\s.।)\]]+$/g, "").toLowerCase();
  if (word.length < 4 || !/\([^()]* \/ [^()]*\)/.test(head)) return false;
  const stem = ` ${head.replace(/\([^()]* \/ [^()]*\)/g, " ").toLowerCase().split(/[\s.,:;?!।'"‘’“”]+/).join(" ")} `;
  return stem.includes(` ${word} `);
}
/** Brackets that hold no answer: an option letter, a tag, choices, the word box, a length. */
const HARMLESS_BRACKETS = [
  re("(?<=^|\\s)\\(?(?:[ক-ঙ]|[a-eA-E]|[0-9০-৯]{1,2})\\)"),
  re("[(\\[]\\s*(?:টিক|সত্য\\s*/\\s*মিথ্যা|শূন্যস্থান|মিল|এক বাক্যে|সংক্ষিপ্ত|বর্ণনামূলক|বিস্তৃত)\\s*[)\\]]"),
  re("\\(\\s*(?:সা|আ|রা|রহ)\\.\\s*\\)"),
  re("\\(\\s*শব্দ-?\\s*বাক্স\\s*[:ঃ][^()]*\\)"),
  re("\\[[^\\[\\]:=✓]*,[^\\[\\]:=✓]*,[^\\[\\]:=✓]*\\]"),
  re("\\([^():=✓]* / [^():=✓]*\\)"),
  re("\\([^():;=✓]{0,20}বাক্যে?\\)"),
];
/** Marking, teacher's words, example answers, or a question that needs what is not printed here. */
const NOT_FOR_GUARDIAN = re(
  "উত্তর\\s*[—–=\\-]|(?<!(?:full|right)\\s)\\bAnswer\\b(?!\\s+(?:in|the|these|this|each|with))|[✓✔☑→*|]|=(?!\\s*(?:\\?|_|…|-{2,}))|শিক্ষক|নোট|নম্বর|নং(?![\\u0980-\\u09FF])|\\bmarks?\\b|যেমন|e\\.g\\.|গ্রহণযোগ্য|সংকেত|পয়েন্ট\\s*[:ঃ]|ঠিক হলে|বলবেন|দেবেন|ধরবেন|করবেন|উপরের|ওপরের|—\\s*(?:কাজ\\s*[:ঃ]|শিশুর নিজের)|তালিকা\\s*[0-9০-৯]|\\babove\\b|short text|(?<![\\u0980-\\u09FF])উ\\s*[:ঃ]|সমাধান|সঠিক\\s*[:ঃ]|\\bAns\\b|মূল কথা|মূল্যায়ন",
  "i",
);

export function bankQuestion(line: string): string | null {
  const body = nfc(line).replace(ITEM_NUMBER, "").replace(LABEL, "").replace(/^\s*[:ঃ]/, "").trim();
  const markers = [...body.matchAll(MARKER)];
  let head: string;
  let answer: string;
  if (markers.length === 1) {
    head = body.slice(0, markers[0].index);
    answer = body.slice(markers[0].index + markers[0][0].length);
    // A finished sentence and a dash before the marker: what follows the dash may be the answer itself.
    for (const dash of head.matchAll(new RegExp(ANSWER_DASH, "g"))) {
      if (!OPTIONS.test(head.slice(dash.index + dash[0].length))) return null;
    }
  } else if (markers.length === 0) {
    const dash = ANSWER_DASH.exec(body);
    if (!dash) return null;
    answer = body.slice(dash.index + dash[0].length);
    // A second dash or a question after the dash: where the answer starts is not certain.
    if (!answer.trim() || answer.includes("—") || answer.trim().endsWith("?")) return null;
    head = body.slice(0, dash.index);
  } else {
    return null;
  }
  head = head.replace(/[\s—–:ঃ\-]+$/, "").trim();
  if (head.length < 5 || NOT_FOR_GUARDIAN.test(head) || BANK.test(head) || mayHoldAnswer(head) || answersItself(head, answer)) return null;
  const bare = HARMLESS_BRACKETS.reduce((s, b) => s.replace(b, " "), head);
  return /[()[\]{}]/.test(bare) ? null : head;
}

/** Reviewed guardian wording of bank questions, by bank number; `lineHash` = the bank line it was written for. */
export interface GuardianQuestions {
  /** "TEACHER" = the teacher has to choose the task, whatever else could be written. */
  status: "READY" | "TEACHER";
  /** `planSourceHash` of the homework and banks a TEACHER ruling was made on; after a correction it no longer holds. */
  sourceHash?: string;
  questions?: Record<string, { text: string; lineHash: string }>;
}

export const bankLineHash = (line: string): string => createHash("sha256").update(nfc(line)).digest("hex").slice(0, 16);

export const planSourceHash = (homework: string, banks: readonly PlanBank[]): string =>
  bankLineHash(JSON.stringify([homework.trim(), banks.map((b) => [b.heading, b.items])]));

/** The reviewed text for a number, only while its bank line is still the one it was written for. */
const reviewedQuestion = (reviewed: GuardianQuestions, n: number, line: string): string | null => {
  const q = reviewed.questions?.[String(n)];
  return q && q.lineHash === bankLineHash(line) && q.text.trim() ? q.text.trim() : null;
};

/** Every numbered line of the plan's question banks, by its number. */
function bankLines(banks: readonly PlanBank[]): Map<number, string[]> {
  const out = new Map<number, string[]>();
  for (const b of banks) {
    if (typeof b?.heading !== "string" || !BANK_HEADING.test(nfc(b.heading)) || !Array.isArray(b.items)) continue;
    for (const item of b.items) {
      const n = typeof item === "string" ? ITEM_NUMBER.exec(item)?.[1] : undefined;
      if (n) out.set(toInt(n), [...(out.get(toInt(n)) ?? []), item as string]);
    }
  }
  return out;
}

/** "১১–১৩ ও ১৯" → [11, 12, 13, 19]; null for a backwards or very long range. */
function numbersOf(list: string): number[] | null {
  const tokens = list.replace(/নম্বর|নং/g, " ").match(/[0-9০-৯]+|থেকে|এবং|আর|ও|[–—\-,]/g) ?? [];
  const out: number[] = [];
  for (let i = 0; i < tokens.length; i += 2) {
    const n = toInt(tokens[i]);
    if (/^(?:থেকে|[–—-])$/.test(tokens[i - 1] ?? "")) {
      const from = out[out.length - 1];
      if (n <= from || n - from > 30) return null;
      for (let k = from + 1; k <= n; k++) out.push(k);
    } else {
      out.push(n);
    }
  }
  return out;
}

const ORDINALS = ["প্রথম", "দ্বিতীয়", "তৃতীয়"];

/** The words that stand where "প্রশ্নভান্ডারের … নম্বর" stood. */
function pointer(list: string, count: number, numberEnd = "", adjectives = "", noun = ""): string {
  const one = count === 1;
  const end = noun ? /(?:র|ের)$/.test(noun) ? "র" : /(?:ে|তে)$/.test(noun) ? "তে" : "" : /র$/.test(numberEnd) ? "র" : "";
  const word = one ? "প্রশ্নটি" : "প্রশ্নগুলো";
  return `নিচের ${list}${adjectives.trim() ? `${adjectives.trim()} ` : ""}${word}${end}`;
}

/** The text with its bank numbers replaced and the questions listed below it; null = not surely safe. */
function withQuestions(text: string, banks: readonly PlanBank[], questionOf: (n: number, line: string) => string | null): string | null {
  const source = nfc(text);
  const refs = [...source.matchAll(re(REFERENCE))];
  const first = refs[0];
  if (!first) return null;
  for (const m of source.matchAll(re(FOLLOW_ON))) {
    const inside = refs.some((r) => m.index >= r.index && m.index < r.index + r[0].length);
    if (inside || m.index < first.index) continue;
    const whose = sourceOf(source, m.index);
    if (whose === "bare") return null;
    if (whose === "none") refs.push(m);
  }
  refs.sort((a, b) => a.index - b.index);
  if (refs.length > ORDINALS.length) return null;

  const lines = bankLines(banks);
  const lists: string[][] = [];
  let out = "";
  let last = 0;
  let firstPointer = 0;
  for (const [i, m] of refs.entries()) {
    if (OTHER_PLAN.test(source.slice(0, m.index)) && new RegExp(`^${NAME}`).test(m[0])) return null;
    if (CONDITION.test(m[1])) return null;
    const numbers = numbersOf(m[2]);
    if (!numbers) return null;
    const questions: string[] = [];
    for (const n of numbers) {
      const found = lines.get(n);
      const q = found?.length === 1 ? questionOf(n, found[0]) : null;
      if (!q) return null;
      questions.push(q);
    }
    lists.push(questions);
    const label = refs.length > 1 ? `${ORDINALS[i]} তালিকার ` : "";
    if (i === 0) firstPointer = out.length + m.index - last;
    out += source.slice(last, m.index) + pointer(label, numbers.length, m[3], m[4], m[5]);
    last = m.index + m[0].length;
  }
  out += source.slice(last);
  if (BANK.test(out) || LOOSE_NUMBER.test(out)) return null;
  for (const s of out.matchAll(re(STRAY.source))) {
    // A "নম্বর" anywhere has to be explained; a bare range or "ও ৫" only after the first replaced reference.
    if (!/নম্বর|নং/.test(s[0]) && s.index <= firstPointer) continue;
    if (sourceOf(out, s.index + s[0].search(/[0-9০-৯]/)) !== "numbered") return null;
  }

  const cleaned = guardianHomeworkText(out);
  if (!cleaned) return null;
  const blocks = lists.map(
    (qs, i) => `${lists.length > 1 ? `${ORDINALS[i]} তালিকা` : "প্রশ্ন"}:\n${qs.map((q) => `• ${q}`).join("\n")}`,
  );
  return [cleaned, ...blocks].join("\n");
}

/** A lesson plan's homework as it may be shown to a guardian, and whether the teacher must add a bank task. */
export function planHomeworkText(
  text: string | null | undefined,
  banks: readonly PlanBank[] | null | undefined,
  reviewed?: GuardianQuestions | null,
): PlanHomework {
  const plain = guardianHomeworkText(text);
  if (!text?.trim()) return { text: plain, needsPick: false };
  const list = Array.isArray(banks) ? banks : [];
  if (reviewed?.status === "TEACHER" && reviewed.sourceHash === planSourceHash(text, list)) return { text: plain, needsPick: true };
  // A mention that only gives an example, or whose words are written out, takes no task with it.
  const rest = nfc(text)
    .replace(/\s*\([^()]*\)/g, (b) => (BANK.test(b) && /মতো\s*\)$/.test(b) ? "" : b))
    .replace(LIKE_THE_BANK, "")
    .replace(WRITTEN_OUT, "$1");
  if (!BANK.test(rest)) return { text: plain, needsPick: false };
  // Reviewed texts when they cover every number of the sentence, else the questions cut from the bank lines.
  const full =
    (reviewed && withQuestions(rest, list, (n, line) => reviewedQuestion(reviewed, n, line))) ||
    withQuestions(rest, list, (_, line) => bankQuestion(line));
  return full ? { text: full, needsPick: false } : { text: plain, needsPick: true };
}
