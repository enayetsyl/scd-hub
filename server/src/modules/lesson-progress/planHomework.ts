/**
 * Class-note auto-fill: what a session plan's header gives the class-note card. Pure.
 */
import { classToken } from "@scd/shared";

const BN_DIGITS = "০১২৩৪৫৬৭৮৯";
const latin = (s: string): string => s.replace(/[০-৯]/g, (d) => String(BN_DIGITS.indexOf(d)));
// য় and ড় can be typed precomposed or as letter + nukta: every pattern matches both, so a text is never
// rewritten just to be searched.
const nfc = (s: string): string => s.normalize("NFC");
const re = (source: string, flags = "g"): RegExp =>
  new RegExp(nfc(source).replace(/\u09AF\u09BC/g, "(?:\u09AF\u09BC|\u09DF)").replace(/\u09A1\u09BC/g, "(?:\u09A1\u09BC|\u09DC)"), flags);

/** The numbers the plans write in words. */
const WORD_MINUTES = new Map(Object.entries({ পনেরো: 15, কুড়ি: 20, পঁচিশ: 25, ত্রিশ: 30, পঁয়ত্রিশ: 35, ছত্রিশ: 36 }).map(([w, n]) => [nfc(w), n]));
/** A number word only as a whole word: "পঁয়ত্রিশ" is not "ত্রিশ". */
const COUNT = `(?:[0-9০-৯]{1,3}|(?<![\\u0980-\\u09FF])(?:${[...WORD_MINUTES.keys()].join("|")}))`;
/** "৩০" or "২৫–৩০". */
const SPAN = `${COUNT}(?:\\s*[–—-]\\s*${COUNT})?`;
/** "প্রায় ২৫ মিনিট — মুখের ৫, …", "খাতায় ও মুখে — প্রায় পনেরো মিনিট:". */
const ABOUT_HEAD = "(?<=^(?:খাতায় ও মুখে — )?)";
/** A time stated at the head of the text without "মোট": "২৫ মিনিটের মতো, তিন ভাগে", "খাতায়, প্রায় ১৮ মিনিট:". */
const HEAD_TIME =
  `(?:(?<=^(?:খাতায়,\\s*)?)(?:প্রায়\\s*)?${SPAN}\\s*মিনিটের মতো|(?<=^খাতায়,\\s*)(?:প্রায়\\s*)?${SPAN}\\s*মিনিট(?=\\s*:)|${ABOUT_HEAD}প্রায়\\s*${SPAN}\\s*মিনিট(?=\\s*[—:]))`;

/** The higher end of "২৫–৩০" / "কুড়ি". */
const higher = (span: string): number =>
  Math.max(...span.split(/\s*[–—-]\s*/).map((n) => WORD_MINUTES.get(nfc(n)) ?? Number(n)));

/** "প্রতি রাতে …" / "প্রতিদিন" after a time in its sentence: that time is per day, not the homework's total. */
const NOT_PER_DAY = "(?![^।?!\\n]{0,40}প্রতি\\s*(?:রাত|দিন))";
/** Where a total without "মোট" may stand when other times are written too: the head of the text. */
const AT_HEAD =
  `^(?:(?:খাতায় ও মুখে —\\s*)?প্রায়\\s*(${SPAN})\\s*মিনিট(?:ের\\s*কাজ|(?=\\s*[—:]))` +
  `|(?:খাতায়,\\s*)?(?:প্রায়\\s*)?(${SPAN})\\s*মিনিটের মতো` +
  `|খাতায়,\\s*(?:প্রায়\\s*)?(${SPAN})\\s*মিনিট(?=\\s*:)` +
  `|খাতায় ও মুখে —\\s*প্রায়\\s*(${SPAN})\\s*মিনিটের\\s*কাজ)`;

/**
 * The homework's total minutes, only when the text clearly states a total; else null. A range gives its higher end.
 *  - "মোট প্রায় ২৪ মিনিট" (one distinct total), else
 *  - a time at the head of the text, if it is the only time or at least the sum of the others, else
 *  - "২৫ মিনিটের কাজ" when it is the only time the text mentions.
 * A per-night / per-day time is never a total.
 */
export function parseHomeworkMinutes(text: string | null | undefined): number | null {
  if (!text) return null;
  const t = latin(nfc(text)).trim();
  const ok = (n: number): number | null => (n >= 1 && n <= 120 ? n : null);
  const perDay = (m: RegExpMatchArray): boolean => !re(`^${NOT_PER_DAY}`, "").test(t.slice(m.index! + m[0].length));
  // "এ সময় মোট ৩০ মিনিটের ভেতরেই ধরা" is a note inside a part, not the total.
  const totals = [...t.matchAll(re(`মোট\\s*(?:প্রায়\\s*)?(${SPAN})\\s*মিনিট(?!ের\\s*ভেতর)`))];
  if (totals.length > 0) {
    const values = new Set(totals.map((m) => higher(m[1])));
    return values.size === 1 && !totals.some(perDay) ? ok([...values][0]) : null;
  }
  // Every time written, without limits ("৪০ মিনিটের বেশি নয়").
  const written = re(`(?:(${SPAN})\\s*)?(?:মিনিট(?!ের\\s*(?:বেশি|ভেতর))|\\bmin(?:ute)?s?\\b)`, "gi");
  const times = [...t.matchAll(written)];
  const head = re(AT_HEAD, "").exec(t);
  if (head) {
    const minutes = higher(head.slice(1).find(Boolean)!);
    // The total cannot be less than the parts. In a numbered list a part's time is the one in its heading (the
    // rest of the part splits that time or is its subject matter); else every other time is a part.
    const [, ...numbered] = t.slice(head[0].length).split(/\([0-9]{1,2}\)/);
    const parts = numbered.length
      ? numbered.flatMap((p) => [...p.split(":")[0].matchAll(written)].slice(0, 1))
      : times.filter((m) => m.index! >= head[0].length);
    const sum = parts.reduce((n, m) => n + (m[1] ? higher(m[1]) : 0), 0);
    return !perDay(head) && minutes >= sum ? ok(minutes) : null;
  }
  if (times.length !== 1) return null;
  const whole = re(`(?<![0-9])(${SPAN})\\s*মিনিটের\\s*কাজ`, "").exec(t);
  return whole && !perDay(whole) ? ok(higher(whole[1])) : null;
}

/** A total-time phrase: "মোট প্রায় ২৪ মিনিট", "প্রায় ২৫ মিনিটের কাজ, তিন ভাগে", with a limit on it in brackets. */
const TOTAL_TIME =
  `(?:(?:মুখের কাজসহ\\s*)?মোট\\s*(?:প্রায়\\s*)?${SPAN}\\s*মিনিট(?:ের মতো)?|প্রায়\\s*${SPAN}\\s*মিনিটের\\s*কাজ(?:,\\s*[^\\s।;:,]+ ভাগে)?|${HEAD_TIME}(?:,\\s*[^\\s।;:,]+ ভাগে)?)` +
  `(?![\\u0980-\\u09FF])${NOT_PER_DAY}(?:\\s*\\([^()]*মিনিটের বেশি নয়\\))?`;
/** A sentence or label of its own, with its stop. */
const TOTAL_ALONE = re(`(?<=^|[।?!]\\s*|[^0-9০-৯]\\.\\s+)${TOTAL_TIME}(?:\\s*[।.;:]\\s*|\\s*$)`);
/** The end of a heading: "পড়া, মোট …", "খাতায় ও মুখে — মোট …"; what follows it stays. */
const TOTAL_IN_HEADING = re(`(?:,| —)\\s*${TOTAL_TIME}(?=\\s*(?:[(।.;:]|$))`);
/** "খাতায়, ৩০ মিনিটের মতো, প্রতিটি …": the heading goes on after the time. */
const TOTAL_MID_HEADING = re(`(?<=^খাতায়),\\s*${HEAD_TIME}(?=\\s*,)`);

/** "প্রায় ২৫ মিনিট — মুখের ৫, …": the split after the dash stays. */
const TOTAL_BEFORE_DASH = re(`^প্রায়\\s*${SPAN}\\s*মিনিট\\s*—\\s*`);

/**
 * The app shows the homework's minutes in their own field, so the text's total-time words are left out;
 * the times of single parts stay. A total the field was not filled from (`minutes` null) stays too.
 */
export function withoutTotalTime(text: string | null, minutes: number | null): string | null {
  if (text === null || minutes === null) return text;
  let changed = false;
  const lines = nfc(text)
    .split("\n")
    .flatMap((line) => {
      // A bank question is kept whole.
      if (line.startsWith("• ")) return line;
      const cut = [TOTAL_ALONE, TOTAL_MID_HEADING, TOTAL_IN_HEADING, TOTAL_BEFORE_DASH].reduce(
        // Only the total the field was filled with is left out.
        (l, pattern) => l.replace(pattern, (phrase) => (higher(latin(re(SPAN, "").exec(phrase)![0])) === minutes ? "" : phrase)),
        line,
      );
      if (cut === line) return line;
      changed = true;
      return cut.trimEnd() || [];
    });
  return changed ? lines.join("\n") || null : text;
}

/**
 * The homework topic for a plan, always a code from `catalog` (the active picker list) or null:
 * the footer tag as written → its number in the catalog's spelling (no tag: the chapter number)
 * → the class-subject's GEN topic.
 */
export function planTopicCode(input: {
  footerTag: string | null;
  chapter: string;
  subject: string;
  classLevel: number;
  catalog: ReadonlySet<string>;
}): string | null {
  const { footerTag, chapter, subject, classLevel, catalog } = input;
  const tag = footerTag ? /TOP-[A-Z0-9-]+/.exec(footerTag)?.[0] ?? null : null;
  if (tag && catalog.has(tag)) return tag;
  const raw = tag ? /-U?([0-9]+)$/.exec(tag)?.[1] : /^[0-9]+$/.exec(latin(chapter))?.[0];
  const token = classToken(classLevel);
  if (raw) {
    const code = `TOP-${subject}-${token}-${String(Number(raw)).padStart(2, "0")}`;
    if (catalog.has(code)) return code;
  }
  const gen = `TOP-${subject}-${token}-GEN`;
  return catalog.has(gen) ? gen : null;
}

// ---------------------------------------------------------------------------
// What may be shown of a LESSON PLAN's text (owner's rule): no notes for the teacher and no question-bank
// numbers. Whole sentences / clauses are removed; no wording is ever written here. The rules are tuned to
// the plans' wording: never run them on a text a teacher saved, which goes to the guardian as typed.
// ---------------------------------------------------------------------------

/** A question number, not a count of something ("৫টি শব্দ", "১০ মিনিট"). */
const Q_NUMBER = "[0-9০-৯]+(?![0-9০-৯]|\\s*(?:টি|টা|মিনিট|বার|দিন))";
/** "প্রশ্নভান্ডার"; "ভান্ডার" alone only when a question number follows (শব্দভান্ডার, "প্রকল্প-৪ ভাণ্ডার" stay). */
const BANK_NAME = `(?:(?:বিজ্ঞান|প্রকল্প\\s*-\\s*[0-9০-৯]+)[\\s-]*ভা[নণ]্ডার(?=(?:ের)?\\s*থেকে)|প্রশ্ন\\s*-?\\s*ভা[নণ]্ডার|(?<![\\u0980-\\u09FF])(?<!শব্দ )ভা[নণ]্ডার(?=(?:ের)?\\s*(?:থেকে\\s*)?${Q_NUMBER}))`;
export const BANK = re(BANK_NAME, "");
const NUMBER = "[0-9০-৯]+(?:\\s*(?:টি|টা))?";
/** The whole mention: name, its number list (with its own commas / ও), "নম্বর", and a bracket after it. */
const BANK_MENTION =
  `${BANK_NAME}(?:ের|ে)?(?:\\s*থেকে)?(?:\\s*(?:বাকি|অবশিষ্ট))?` +
  `(?:\\s*${NUMBER}(?:\\s*(?:[–—\\-,]|ও|এবং|আর|থেকে)\\s*${Q_NUMBER})*)?` +
  `(?:\\s*(?:নম্বর|নং)(?:ের|গুলো(?:র)?)?)?(?:\\s*প্রশ্ন(?:গুলো(?:র)?|ের|টি)?(?![\\u0980-\\u09FF]))?`;
/** The mention and a bracket after it. */
const BANK_PHRASE = `${BANK_MENTION}(?:\\s*\\([^()]*\\))?`;
/** "সময় ডিফল্ট", "সময় ও রাত ডিফল্ট", "শিক্ষক প্রয়োজনে সময় বাড়াতে পারেন". */
const TIME_NOTE = re("(?:সময়|রাত)\\s*:?\\s*ডিফল্ট|ডিফল্ট\\s*সময়|(?:সময়|মিনিট)[^।;]*?(?:ধরে নেওয়া|সাধারণ) হিসাব|শিক্ষক\\s*প্রয়োজনে|সময়\\s*বাড়াতে\\s*পারেন", "");
/** What goes on with a default note in the same sentence ("প্রয়োজনে বদলানো যাবে"). */
const NOTE_TAIL = re("^\\s*(?:তবে\\s*)?(?:শিক্ষক|প্রয়োজনে)", "");
/** The rest of a bank list cut off from its bank clause ("১২, ১৪ নম্বর"). */
const NUMBERS_ONLY = re("^(?:[0-9০-৯\\s,–—\\-]|নম্বর|ও(?![\\u0980-\\u09FF])|এবং)+$", "");
/** A limit on a task ("সব মিলিয়ে আট বাক্যের বেশি নয়"): it goes when no task is left for it to limit. */
const LIMIT = re("বেশি\\s*(?:নয়|না|হবে না)$|^(?:সব মিলিয়ে|সর্বোচ্চ)(?!.*(?:বে|বেন|করো|লেখো|পড়ো)$)", "");
/** A sentence about the removed questions ("এই প্রশ্নগুলো ক্লাসে করা হয়নি"). */
const ABOUT_REMOVED = re("^(?:এই|এ) প্রশ্ন", "");
/** Said under a heading whose task was removed, these are no task of their own. */
const IDLE = re("^অভিভাবক\\s+(?:(?:শুধু|পাশে|শুনে)\\s+)*(?:শুনবেন|(?:✓|টিক) দেবেন)$|বাকি (?:কিছু )?নেই$|^সময়\\s*≈", "");
/** "আর ১৯ নম্বর সংক্ষিপ্ত প্রশ্নের উত্তর …": one more bank number, after other tasks. */
const MORE_BANK_NUMBERS = re("^আর [0-9০-৯]+(?: থেকে [0-9০-৯]+)? নম্বর [^;]*প্রশ্নের উত্তর", "");
/** A line addressed to the guardian, which never stands under a removed task's heading. */
const GUARDIAN_LINE = re("^অভিভাবক(?![\\u0980-\\u09FF])", "");
/** What is left is only a time or a heading, not a task. */
const NOT_A_TASK = re("^(?:(?:মোট|সময়|প্রায়|মিনিট(?:ের কাজ)?|বাড়ির কাজ)|[0-9০-৯\\s:।.,;–—\\-])*$|[:ঃ]$", "");
/** Words that say nothing to do without the bank ("খাতায় … করবে"). */
const FILLER = re(
  "^(?:[0-9০-৯]+(?:টি|টা)?|খাতায়|খাতাতে|বাড়িতে|বাসায়|বাড়ির|কাজ|হিসেবে|হিসাবে|থেকে|নিজে|নিজের|শুধু|সব|সবগুলো|বাকি|বাকিগুলো|সুন্দর|ভালো|ভালোভাবে|পূর্ণ|এক|বাক্যে|" +
    "করবে|করবেন|করো|করুন|করে|লিখবে|লিখবেন|লেখো|লিখে|লিখুন|পড়বে|পড়ো|পড়ে|আনবে|আসবে|নিয়ে|দেবে|দিবে|দেখবে|দেখে|নেবে|" +
    "উত্তর|প্রশ্ন|প্রশ্নের|প্রশ্নগুলো|প্রশ্নগুলোর|সমাধান|অনুশীলন|অভ্যাস|মুখস্থ|মুখে|নম্বর|নম্বরের|নং|এর|গুলো|অঙ্ক|অংক|অঙ্কগুলো|সেগুলো|এগুলো|প্রায়|মিনিট|সময়|মোট)$",
  "",
);
const HAS_VERB = re("(?:বে|বেন|করো|করুন|লেখো|লিখুন|পড়ো|বলো)(?![\\u0980-\\u09FF])", "");
const ENDS_WITH_VERB = re("(?:বে|বেন|করো|করুন|লেখো|লিখুন|পড়ো)$", "");
/** The verb at the end of a bank task, which the task before it may share ("… বাকি শব্দ ও [bank] খাতায় লিখবে"). */
const SHARED_VERB = re("(?:\\s+(?:খাতায়|জোরে|লিখবে|করবে|পড়বে|বলবে|লেখো|করো|পড়ো))+$", "");
/** Words before a bank task that only lead into it ("বাকি না থাকলে", "আজকের … আরও অনুশীলন —"). */
const LEAD_IN = re("(?:না থাকলে|ছিল না|অনুশীলন)$", "");
/** "… বিষয়ের [bank]" */
const TOPIC_OF = re("বিষয়(?:ে|ের|ক)(?![\\u0980-\\u09FF])", "");
/** "দুটি রূপান্তর" in a list that goes on after the bank item is an item of its own. */
const COUNTED = re("^(?:একটি|দুটি|তিনটি|চারটি|পাঁচটি|[0-9০-৯]+টি)\\s", "");
/** More of the bank item: bare question numbers ("আর ১৯ নম্বর …") or a word pointing back at it. */
const GOES_WITH_THE_BANK = re("^(?:(?:আর|ও|এবং)\\s+)?(?:[0-9০-৯][0-9০-৯\\s,–—\\-]*(?:নম্বর|নং)|প্রতিটি|সেগুলো)", "");
const QUOTED = /(?<![A-Za-z0-9\u0980-\u09FF])'[^'\n]*'(?![A-Za-z0-9])/g;
/** "[bank] যে … বা অনুশীলনী ১২-এর ৩, ৪ বাকি আছে": the class exercise is still a task. */
const OR_THE_EXERCISE = re(`${BANK_MENTION}\\s*যে [^;()।]*? বা (?=অনুশীলনী)`);
/** A task that names where it is done from is not part of the bank item ("… ও নিজের My Family পড়বে"). */
const OWN_SOURCE = re("^(?:নিজের|শিটের|বইয়ের|অনুশীলনী|Exercise|দ্রুত-শিট|ঘরের)", "");
/** The guardian's tick closes the homework part, whichever task it followed. */
const TICK = re("^অভিভাবক.*টিক দেবেন$", "");
/** "লেখা (15 মিনিট): …" */
const HEADING = /^(\s*(?:[^:ঃ()]|\([^()]*\)){1,40}?[:ঃ])(?=\s)/;
const JOINER = re(",| — |(?<=\\s)(?:ও|এবং|আর)(?=\\s)", "");
const CONJUNCTION = re("^(?:ও|এবং|আর)$", "");
const TRAILING_TIME = re("\\s*\\(প্রায়[^()]*মিনিট\\)$", "");
/** A bracket after the bank numbers that holds a task of its own: the task stays, without the brackets. */
const FALLBACK = re(`${BANK_MENTION}\\s*\\(([^()]*বাকি থাকলে আগে[^()]*)\\)`);
/** "প্রশ্নভান্ডারের ১–৩ নম্বরের মতো": the example goes, the task it was an example for stays. */
export const LIKE_THE_BANK = re(`${BANK_MENTION}\\s*মতো\\s*[:ঃ]?\\s*`);

/** "[bank] ৫–৯ নম্বর (শব্দ, শব্দ) …": the words are written out, so the task stands without the bank. */
export const WRITTEN_OUT = re(
  `${BANK_MENTION}\\s*((?:শব্দ(?:ের)?\\s*)?)(?=\\((?![^()]*(?:আগে|তারপর|প্রথমে|শুধু|দেখে))[\\u0980-\\u09FF ]+(?:,[\\u0980-\\u09FF ]+)+\\))`,
);
/** "… — ৫টি (…); শিক্ষক … প্রশ্নভান্ডার থেকে ৫টি বেছে নেবেন": the teacher has yet to pick, so there is no task. */
const TO_BE_PICKED = re(`^[^;।]*— [0-9০-৯]+টি \\([^()]*\\);\\s*শিক্ষক[^;।]*${BANK_NAME} থেকে[^;।]*বেছে নেবেন।?$`, "");
/** "(১)", "(২)" … the parts of a numbered list. */
const PART_NUMBER = /\([1-9১-৯]\)\s*/g;

const MASK = "\u0001";
const onlyFiller = (s: string): boolean =>
  s.split(/[\s।.,;:ঃ—–\-()[\]'"‘’“”…]+/).every((w) => !w || FILLER.test(w));

/** Cut at the separators that sit outside brackets; even entries are text, odd entries the separators. */
function splitOutsideBrackets(text: string, separator: RegExp): string[] {
  const out: string[] = [];
  let depth = 0;
  let last = 0;
  const token = new RegExp(`[(\\[]|[)\\]]|${separator.source}`, "g");
  for (let m = token.exec(text); m; m = token.exec(text)) {
    if (m[0] === "(" || m[0] === "[") depth++;
    else if (m[0] === ")" || m[0] === "]") depth = Math.max(0, depth - 1);
    else if (depth === 0) {
      out.push(text.slice(last, m.index), m[0]);
      last = m.index + m[0].length;
    }
  }
  out.push(text.slice(last));
  return out;
}

/** Keep the clauses `drop` does not claim, each with the separator that stood before it. */
function keepClauses(text: string, separator: RegExp, drop: (clause: string) => boolean): string {
  const parts = splitOutsideBrackets(text, separator);
  let out = "";
  for (let i = 0; i < parts.length; i += 2) {
    if (!parts[i].trim() || drop(parts[i].trim())) continue;
    out += out ? parts[i - 1] + parts[i] : parts[i].trimStart();
  }
  return out.trimEnd();
}

/**
 * What is left of a clause that names the bank: by default nothing. A separate task stays: one before
 * the bank part, or one joined on after it by ও / এবং / আর. `tick` is the guardian's tick that followed.
 */
function cutBank(clause: string): { body: string; tick: string } {
  // A bracket that only points at the bank goes; one saying the questions come "থেকে" it marks a bank task.
  const open = clause.replace(/\s*\([^()]*\)/g, (b, at: number) =>
    BANK.test(b) && (!b.includes("থেকে") || HAS_VERB.test(clause.slice(0, at))) ? "" : b,
  );
  if (!BANK.test(open)) return { body: onlyFiller(open) ? "" : open.trim(), tick: "" };

  // Each bank mention is masked first, so the commas and ও of its number list do not split the clause.
  const quotes: string[] = [];
  const safe = open.replace(re(BANK_PHRASE), MASK).replace(QUOTED, (q) => `\u0002${quotes.push(q) - 1}\u0002`);
  const parts = splitOutsideBrackets(safe, JOINER).map((p) => p.replace(/\u0002(\d+)\u0002/g, (_, n) => quotes[Number(n)]));
  const pieces = parts
    .filter((_, i) => i % 2 === 0)
    .map((text, i) => ({ text, sep: i ? parts[2 * i - 1] : "" }));
  const first = pieces.findIndex((p) => p.text.includes(MASK));
  if (first < 0) return { body: "", tick: "" };

  const before = pieces.slice(0, first);
  while (before.length && (!before[before.length - 1].text.trim() || LEAD_IN.test(before[before.length - 1].text.trim()))) before.pop();
  // "বইয়ের বাকি অঙ্ক ও [bank] করবে": the two tasks stand side by side and the verb serves both.
  const sideBySide = before.length === first && CONJUNCTION.test(pieces[first].sep);
  const join = (list: typeof pieces): string => list.map((p, i) => (i ? p.sep : "") + p.text).join("").trim();
  // "… পার্থক্য ও উপাদান বিষয়ে টপিকের [bank]": the words before are the topic of the bank questions.
  if (TOPIC_OF.test(pieces[first].text.split(MASK)[0])) before.length = 0;
  // A label before a dash ("দশমিক ভগ্নাংশ — [bank]") is not a task.
  if (pieces[first].sep.trim() === "—" && !HAS_VERB.test(join(before))) before.length = 0;
  let out = join(before);

  let resumed = false;
  let conjunction = "";
  let tick = "";
  // "[bank] প্রশ্নে বিরামচিহ্ন ও উদ্ধৃতিচিহ্ন": ও after more words joins two words of the bank task, not two tasks.
  const wholeMention = onlyFiller(pieces[first].text.split(MASK)[1].replace(/\([^()]*\)/g, ""));
  const after = pieces.slice(first + 1);
  for (const [i, piece] of after.entries()) {
    const text = piece.text.trim();
    if (CONJUNCTION.test(piece.sep) && (piece.sep !== "ও" || wholeMention || resumed || OWN_SOURCE.test(text))) conjunction = piece.sep;
    if (!text) continue;
    if (text.includes(MASK) || GOES_WITH_THE_BANK.test(text)) {
      conjunction = "";
      continue;
    }
    if (TICK.test(text)) tick = text;
    else if (resumed || (conjunction && !onlyFiller(text)) || (COUNTED.test(text) && CONJUNCTION.test(after[i + 1]?.sep ?? "")) || (out && text.startsWith("খাতায়") && onlyFiller(text.replace(/\([^()]*\)/g, "")))) {
      // The first task after the bank takes the joiner the bank part had.
      const joiner = CONJUNCTION.test(pieces[first].sep) ? pieces[first].sep : conjunction;
      const sep = conjunction && !resumed ? ` ${joiner} ` : piece.sep === "," ? ", " : ` ${piece.sep.trim()} `;
      out += out ? sep + text : text;
      resumed ||= !!conjunction || COUNTED.test(text);
    }
    conjunction = "";
  }
  if (onlyFiller(out)) return { body: "", tick };

  const bankPiece = pieces[first].text.trim();
  if (!resumed && (!HAS_VERB.test(out) || (sideBySide && !HAS_VERB.test(before[before.length - 1].text)))) out += SHARED_VERB.exec(bankPiece.replace(TRAILING_TIME, ""))?.[0] ?? "";
  const time = TRAILING_TIME.exec(bankPiece)?.[0] ?? "";
  if (!out.includes(time.trim())) out += time;
  return { body: tick ? `${out} — ${tick}` : out, tick: "" };
}

/** What the clauses so far leave behind for the ones after them in the same line. */
interface Section {
  /** The heading of a removed task, waiting for a task to stand under. */
  heading: string;
  /** A task is left under the current heading. */
  hasTask: boolean;
  /** A task was removed under the current heading. */
  lost: boolean;
  /** The clause just before was removed. */
  justRemoved: boolean;
}

function cleanSentence(sentence: string, section: Section): { text: string; tick: string } {
  // A bracketed time note goes on its own; the task around it stays.
  const s = sentence.replace(/\s*\([^()]*\)/g, (b) => (TIME_NOTE.test(b) && !BANK.test(b) ? "" : b));
  const parts = splitOutsideBrackets(s, /;/);
  let out = "";
  let tick = "";
  let noted = false;
  for (let i = 0; i < parts.length; i += 2) {
    const heading = HEADING.exec(parts[i])?.[1] ?? "";
    let body = parts[i].slice(heading.length).trim();
    if (!body && !heading) continue;
    if (heading) Object.assign(section, { heading: "", hasTask: false, lost: false });
    if (BANK.test(body)) {
      const cut = cutBank(body);
      body = cut.body;
      if (!body) {
        Object.assign(section, { lost: true, justRemoved: true });
        // "নতুন:" names the removed task only.
        if (heading) section.heading = ENDS_WITH_VERB.test(heading.slice(0, -1).trim()) || heading.trim() === "নতুন:" ? "" : heading.trim();
        if (cut.tick && section.hasTask) {
          if (out) out += ` — ${cut.tick}`;
          else tick = cut.tick;
        }
        continue;
      }
    } else if (
      (section.justRemoved && GOES_WITH_THE_BANK.test(body)) ||
      (section.lost && !section.hasTask && (NUMBERS_ONLY.test(body) || LIMIT.test(body) || IDLE.test(body) || onlyFiller(body))) ||
      (section.lost && MORE_BANK_NUMBERS.test(body)) ||
      (section.justRemoved && ABOUT_REMOVED.test(body))
    ) {
      continue;
    }
    if (TIME_NOTE.test(body)) {
      noted = true;
      body = keepClauses(body, /[,—]| – /, (c) => TIME_NOTE.test(c));
    } else if (noted && NOTE_TAIL.test(body)) {
      continue;
    }
    // "তারপর" has nothing to follow once the task before it is gone.
    if (section.lost && !section.hasTask) body = body.replace(/^তারপর\s+/, "");
    if (!body) continue;
    const label = heading.trim() || (GUARDIAN_LINE.test(body) ? "" : section.heading);
    const clause = label ? `${label} ${body}` : body;
    out += out ? `${parts[i - 1]} ${clause}` : clause;
    Object.assign(section, { heading: "", justRemoved: false });
    if (!LIMIT.test(body)) section.hasTask = true;
  }
  return { text: out, tick };
}

/**
 * A lesson plan's text as it may be shown: teacher notes and question-bank tasks removed. null = no real
 * task is left, the teacher has to write it. A text with neither is returned as it is.
 */
export function guardianHomeworkText(text: string | null | undefined): string | null {
  if (!text?.trim()) return null;
  if (!BANK.test(text) && !TIME_NOTE.test(text)) return text;
  const lines = text.split("\n").map((line) => {
    if (!BANK.test(line) && !TIME_NOTE.test(line)) return line.trimEnd();
    const usable = line
      .trim()
      .replace(TO_BE_PICKED, "")
      .replace(/\s*\([^()]*\)/g, (b) => (BANK.test(b) && /মতো\s*\)$/.test(b) ? "" : b))
      .replace(LIKE_THE_BANK, "")
      .replace(FALLBACK, "$1")
      .replace(WRITTEN_OUT, "$1")
      .replace(OR_THE_EXERCISE, "");
    // A full stop ends a sentence only after a non-digit ("১. খাতায় …" is a list number).
    const parts = splitOutsideBrackets(usable, /[।?!]+(?!\s*;)|(?<![0-9০-৯])\.(?=\s|$)/);
    const section: Section = { heading: "", hasTask: false, lost: false, justRemoved: false };
    let out = "";
    let end = ""; // the stop of the last kept sentence, held back so a tick can join it
    for (let i = 0; i < parts.length; i += 2) {
      // A closing quote or bracket after the full stop belongs to the sentence before it.
      const closer = i > 0 ? (/^[’”'"\])]+(?=\s|$)/.exec(parts[i])?.[0] ?? "") : "";
      const raw = parts[i].slice(closer.length);
      if (closer && end === parts[i - 1]) end += closer;
      const cleaned = cleanSentence(raw, section);
      if (cleaned.tick && out) out += ` — ${cleaned.tick}`;
      if (!cleaned.text) continue;
      // A sentence nothing was taken from stays as written, spaces and all.
      const same = cleaned.text.replace(/\s/g, "") === raw.replace(/\s/g, "");
      out += end + (out ? /^\s*/.exec(raw)![0] : "") + (same ? raw.trim() : cleaned.text);
      end = parts[i + 1] ?? "";
    }
    return (out + end).trimEnd();
  });
  let out = lines.filter(Boolean).join("\n");
  // One part left of a numbered list needs no number; several keep theirs.
  if ((text.match(PART_NUMBER)?.length ?? 0) > 1 && out.match(PART_NUMBER)?.length === 1) out = out.replace(PART_NUMBER, "");
  return out.split("\n").every((l) => NOT_A_TASK.test(l.trim())) ? null : out;
}
