/**
 * Trip message templates (picnic planner) — guardian messages filled from the trip detail.
 * Bangla placeholders: {তারিখ} {ভ্রমণ} {স্থান} {রওনা} {ফেরা}; English: {date} {trip} {place} {depart} {return}.
 * titleKey is a STR key (the title is a label in both tables).
 */
import type { STR } from "../../lib/labels";

export interface TripMessageTemplate {
  key: string;
  titleKey: keyof typeof STR;
  textBn: string;
  textEn: string;
}

export const TRIP_MESSAGE_TEMPLATES: TripMessageTemplate[] = [
  {
    key: "invite",
    titleKey: "tripEMsgInvite",
    textBn: "আসসালামু আলাইকুম। {তারিখ} আমাদের {ভ্রমণ}, যাওয়া হবে {স্থান}। সকাল {রওনা}-এ স্কুল থেকে রওনা, ফেরা {ফেরা}-এর মধ্যে ইনশাআল্লাহ। কোন সন্তান যাবে, অ্যাপের পপ-আপে প্রতিটি সন্তানের জন্য আলাদা করে জানিয়ে দিন। উত্তর না পেলে আসন রাখা যাবে না। মাআসসালামাহ।",
    textEn: "Assalamu alaikum. Our {trip} is on {date}, at {place}. We leave school at {depart} and expect to be back by {return}, in sha Allah. Please tell us in the app pop-up which of your children will come — one answer for each child. We cannot keep a seat without an answer. Ma'assalamah.",
  },
  {
    key: "reminder",
    titleKey: "tripEMsgReminder",
    textBn: "আসসালামু আলাইকুম। মনে করিয়ে দিচ্ছি: {তারিখ} {ভ্রমণ}। সন্তানকে সকাল {রওনা}-এর আগেই স্কুলে পৌঁছে দিন — দেরি হলে গাড়ি অপেক্ষা করতে পারবে না। সাথে দিন: পানির বোতল, হালকা গরম কাপড়, দরকারি ওষুধ (থাকলে শিক্ষককে জানাবেন)। মাআসসালামাহ।",
    textEn: "Assalamu alaikum. A reminder: {trip} is on {date}. Please bring your child to school before {depart} — the vehicle cannot wait for latecomers. Send a water bottle, a light warm cloth and any medicine (tell the teacher). Ma'assalamah.",
  },
  {
    key: "depart",
    titleKey: "tripEMsgDepart",
    textBn: "আসসালামু আলাইকুম। আলহামদুলিল্লাহ, সবাইকে গুনে আমরা {স্থান}-এর পথে রওনা হয়েছি। পৌঁছে জানাব ইনশাআল্লাহ। মাআসসালামাহ।",
    textEn: "Assalamu alaikum. Alhamdulillah, we counted everyone and have set off for {place}. We will tell you when we arrive, in sha Allah. Ma'assalamah.",
  },
  {
    key: "arrived",
    titleKey: "tripEMsgArrived",
    textBn: "আসসালামু আলাইকুম। আলহামদুলিল্লাহ, আমরা নিরাপদে {স্থান} পৌঁছেছি। সবাই ভালো আছে। মাআসসালামাহ।",
    textEn: "Assalamu alaikum. Alhamdulillah, we have reached {place} safely. Everyone is well. Ma'assalamah.",
  },
  {
    key: "return",
    titleKey: "tripEMsgReturn",
    textBn: "আসসালামু আলাইকুম। আলহামদুলিল্লাহ, সবাইকে গুনে আমরা ফেরার পথে রওনা হয়েছি। স্কুলে পৌঁছাতে আনুমানিক {ফেরা} হবে ইনশাআল্লাহ — সন্তানকে নিতে সময়মতো স্কুলে আসুন। মাআসসালামাহ।",
    textEn: "Assalamu alaikum. Alhamdulillah, we counted everyone and are on the way back. We expect to reach school around {return}, in sha Allah — please come on time to pick up your child. Ma'assalamah.",
  },
  {
    key: "back",
    titleKey: "tripEMsgBack",
    textBn: "আসসালামু আলাইকুম। আলহামদুলিল্লাহ, আমরা সবাই নিরাপদে স্কুলে ফিরেছি। যাঁরা এখনো সন্তানকে নেননি, অনুগ্রহ করে এখনই স্কুলে আসুন। মাআসসালামাহ।",
    textEn: "Assalamu alaikum. Alhamdulillah, we are all back at school safely. If you have not yet taken your child, please come to school now. Ma'assalamah.",
  },
];

export interface TripMessageValues {
  tripName: string;
  /** Already formatted (see formatTripDate). */
  date: string;
  place: string;
  /** Already formatted (see formatTripTime), e.g. "সকাল ৭:৩০". */
  departAt: string;
  returnAt: string;
}

/**
 * Fill a template. The Bangla texts write "সকাল {রওনা}" — the time value already carries its own
 * word (সকাল / দুপুর / বিকাল), so that pair is replaced as a whole and nothing is said twice.
 */
export function fillTripMessage(text: string, v: TripMessageValues): string {
  return text
    .replace(/সকাল \{রওনা\}/g, v.departAt)
    .replace(/\{ভ্রমণ\}/g, v.tripName)
    .replace(/\{তারিখ\}/g, v.date)
    .replace(/\{স্থান\}/g, v.place)
    .replace(/\{রওনা\}/g, v.departAt)
    .replace(/\{ফেরা\}/g, v.returnAt)
    .replace(/\{trip\}/g, v.tripName)
    .replace(/\{date\}/g, v.date)
    .replace(/\{place\}/g, v.place)
    .replace(/\{depart\}/g, v.departAt)
    .replace(/\{return\}/g, v.returnAt);
}

const BN_DIGITS = ["০", "১", "২", "৩", "৪", "৫", "৬", "৭", "৮", "৯"];
const toBn = (s: string): string => s.replace(/[0-9]/g, (d) => BN_DIGITS[Number(d)]);
const MONTHS_BN = ["জানুয়ারি", "ফেব্রুয়ারি", "মার্চ", "এপ্রিল", "মে", "জুন", "জুলাই", "আগস্ট", "সেপ্টেম্বর", "অক্টোবর", "নভেম্বর", "ডিসেম্বর"];
const DAYS_BN = ["রবিবার", "সোমবার", "মঙ্গলবার", "বুধবার", "বৃহস্পতিবার", "শুক্রবার", "শনিবার"];
const MONTHS_EN = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const DAYS_EN = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/** "2026-12-13" -> "১৩ ডিসেম্বর (রবিবার)" / "13 December (Sunday)". Returns the input when it is not a date. */
export function formatTripDate(dateKey: string, lang: "bn" | "en"): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateKey);
  if (!m) return dateKey;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  if (Number.isNaN(d.getTime())) return dateKey;
  const day = String(d.getUTCDate());
  return lang === "bn"
    ? `${toBn(day)} ${MONTHS_BN[d.getUTCMonth()]} (${DAYS_BN[d.getUTCDay()]})`
    : `${day} ${MONTHS_EN[d.getUTCMonth()]} (${DAYS_EN[d.getUTCDay()]})`;
}

/** "07:30" -> "সকাল ৭:৩০" / "7:30 am". Returns "—" for an empty time. */
export function formatTripTime(hhmm: string | null | undefined, lang: "bn" | "en"): string {
  const m = /^(\d{2}):(\d{2})$/.exec(hhmm ?? "");
  if (!m) return hhmm || "—";
  const h = Number(m[1]);
  const h12 = h % 12 === 0 ? 12 : h % 12;
  const mm = m[2];
  if (lang === "en") return `${h12}:${mm} ${h < 12 ? "am" : "pm"}`;
  const period = h < 4 ? "রাত" : h < 12 ? "সকাল" : h < 16 ? "দুপুর" : h < 18 ? "বিকাল" : h < 20 ? "সন্ধ্যা" : "রাত";
  return `${period} ${toBn(`${h12}:${mm}`)}`;
}
