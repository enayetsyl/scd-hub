// Generate _build/content_nur.py from the FINAL docs/annual-assignment-2026/nursery-booklet.html (owner 29 Nov 2026).
// The booklet's own DAYS literal is evaluated with TEXT helpers (app markup tokens {box} {tick} **bold**), so the
// app text matches the print exactly. usage: node gen-content-nur.cjs <nursery-booklet.html> <out content_nur.py>
const fs = require("fs"), vm = require("vm");
const [, , SRC, OUT] = process.argv;
const html = fs.readFileSync(SRC, "utf8");
const a = html.indexOf("const DAYS = ["), b = html.indexOf("\n];", a) + 3;
const PIC = { "🏠": "ঘর", "🐪": "উট", "🐓": "মোরগ", "🐘": "হাতি", "🍌": "কলা", "🍍": "আনারস", "🐫": "উট", "⏰": "ঘড়ি", "🚢": "জাহাজ", "⛵": "নৌকা",
  "🪜": "মই", "🍎🍌": "ফল", "📖": "বই", "🛖": "ঘর", "🖊️": "কলম", "🐈": "বিড়াল", "☕": "কাপ", "🦓": "জেব্রা", "🐇": "খরগোশ", "🍅": "টমেটো",
  "🚆": "ট্রেন", "🦁": "সিংহ", "🚗": "গাড়ি", "🐎": "ঘোড়া", "🐺": "নেকড়ে", "👨": "মানুষ", "👁️": "চোখ", "🍇": "আঙুর", "🗡️": "তরবারি",
  "🐦": "পাখি", "🔒": "তালা", "⭐": "তারা", "🧑‍🎓": "ছাত্র", "☀️": "সূর্য", "🕋": "কাবা", "✋": "হাত", "🥭": "আম", "🌸": "ফুল", "⚽": "বল",
  "🍃": "পাতা", "🍎": "আপেল", "🐟": "মাছ", "🎈": "বেলুন", "🌼": "ফুল", "🐤": "ছানা", "🦌": "হরিণ", "🔑": "চাবি", "🍊": "কমলা", "☂️": "ছাতা" };
const name = (em) => { if (PIC[em]) return PIC[em]; throw new Error("no name for picture " + em); };
const strip = (s) => String(s).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
const ctx = {
  bn: (n) => String(n).replace(/\d/g, (x) => "০১২৩৪৫৬৭৮৯"[x]),
  A: (s) => s, cb: "{tick}",
  tick: (t) => `{tick} ${t}`,
  box: (s = "") => (s ? s : "{box}"),
  boxes: (n) => Array(n).fill("{box}").join(" "),
  seq: (str) => str.split(" ").map((x) => (x === "_" ? "{box}" : x)).join(" ") + " · ",
  grid: (n) => Array(n).fill("{box}").join(" "),
  jumble: (lb, letters, n) => `${lb} ${letters} → ${Array(n).fill("{box}").join(" ")} · `,
  pic: (em, cap, opt) => `[ছবি: ${em.startsWith("CNT:") ? em.slice(4) : name(em)}]${opt ? " " + strip(opt) : ""}`,
  pics: (...p) => p.join(" · "),
  cnt: (em, n) => `CNT:${ctx.bn(n)}টি ${name(em)}`,
  cl: (em, n) => `[ছবি: ${ctx.bn(n)}টি ${name(em)}]`,
  match: (L, R) => "দাগ টেনে মেলাও — বাম: " + L.map(strip).join(" · ") + " | ডান: " + R.map(strip).join(" · "),
  say: (items) => items,
  T: (no, ins, body = "", end = "") => ({ no, ins, body, end }),
  DAYS: null,
};
vm.createContext(ctx);
vm.runInContext(html.slice(a, b).replace("const DAYS", "DAYS"), ctx);
const days = ctx.DAYS;
const weekNo = (n) => (n <= 6 ? 1 : n <= 12 ? 2 : n <= 18 ? 3 : 4);
const weekLbl = (n) => (n <= 6 ? "সপ্তাহ ১" : n <= 12 ? "সপ্তাহ ২" : n <= 18 ? "সপ্তাহ ৩" : "শেষ দিন") + " · রিভিশন";
const py = (s) => JSON.stringify(s);   // JSON strings are valid Python string literals
const clean = (s) => strip(String(s).replace(/<span class="wr[^"]*">/g, " ").replace(/<span class="arr">=<\/span>/g, " = "))
  .replace(/(\s*·\s*)+/g, " · ").replace(/^\s*·\s*|\s*·\s*$/g, "").trim();
const out = [];
out.push(`# -*- coding: utf-8 -*-
"""নার্সারির বার্ষিক এসাইনমেন্ট — FINAL text (owner, 29 Nov 2026; title, cover heading and fonts 2 Dec 2026).
GENERATED from docs/annual-assignment-2026/nursery-booklet.html (repo) by gen-content-nur.cjs — do not hand-edit;
change the booklet HTML and regenerate. The 13 Nov v1 (শীতের ছুটির খাতা) is kept as content_nur_v1_2026-11-13.py.
Pictures: the app text names each picture ([ছবি: …]); the print uses the book's own pictures."""
from common import *  # noqa
BASE, PAGES, SHEET = "NUR_Annual_Assignment_v2", "NUR_v2_pages", "NUR_v2_contact_sheet.png"
TITLE = "নার্সারির বার্ষিক এসাইনমেন্ট"
APP_TITLE = TITLE
SUBTITLE = "১২ ডিসেম্বর ২০২৬ – ২ জানুয়ারি ২০২৭ · প্রতিদিন একটি পাতা"
CLASS_LINE = "শ্রেণি: নার্সারি"
NOTE_TITLE = "এসাইনমেন্টটি যেভাবে করাবেন"
NOTE_LINES = [
    "শিক্ষার্থীর নাম: ____________________   আইডি: __________",
    "এই খাতায় ছুটির ১৯ দিনের কাজ আছে — প্রতিদিন একটি পাতা, মোট প্রায় ৩০ মিনিট: ছবি দেখে বলি (৫ মিনিট), আজকের কাজ (১৫ মিনিট), ভাবনার কোণ (৭ মিনিট), আজকের ভালো কাজ (৩ মিনিট)।",
    "শুক্রবার ছুটি — সেদিন কোনো পাতা নেই।",
    "প্রতিটি পাতা শেষ হলে নিচের ঘরে সই করুন।",
    "খাতাটি রবিবার, ৩ জানুয়ারি ২০২৭ শ্রেণিশিক্ষকের কাছে জমা দিন। পুরো খাতা শেষ করলে উপহার আছে, ইন শা আল্লাহ।",
]
COVER_FOOT = ""
QURAN = "কুরআন রিভিশন (৫ মিনিট): সূরা ফাতিহা, ইখলাস, ফালাক্ব, নাস  {tick} পড়েছি"
DAYS = [`);
for (const d of days) {
  const [weekday, dm] = d.date.split(", ");
  const year = /জানুয়ারি/.test(dm) ? "২০২৭" : "২০২৬";
  const [subject, ...rest] = d.subj.split(" · ");
  const task = [];
  for (const t of d.tasks) {
    task.push(["bigq", `**${t.no}** ${clean(t.ins)}`]);
    const body = clean([t.body, t.end].filter(Boolean).join("   "));
    if (body) task.push(["qi", body]);
  }
  const think = d.s3.draw ? `${d.s3.t} (বলো বা আঁকো — পাতার ঘরে আঁকো)` : `${d.s3.t}  {tick} ${d.s3.tick || "বলেছি"}`;
  out.push(`    dict(n=${d.n}, n_bn=${py(ctx.bn(d.n))}, week=${weekNo(d.n)}, week_label=${py(weekLbl(d.n))}, weekday=${py(weekday)}, date=${py(dm + " " + year)}, lang="bn",
         subject=${py(subject)}, task_title=${py(rest.join(" · ") || subject)}, read_title="ছবি দেখে বলি", quran=QURAN,
         read=${py(clean(d.s1) + "  {tick} বলেছি")},
         task=[${task.map(([k, v]) => `(${py(k)}, ${py(v)})`).join(",\n               ")}],
         think=${py(clean(think))}, deed=${py(clean(d.s4) + "  {tick} করেছি")}, praise=""),`);
}
out.push(`]
TICK_TITLE = "বছরের রিভিশন যাচাই · নার্সারি"
TICK_SUB = "খাতা জমা পড়লে শ্রেণিশিক্ষক পূরণ করবেন। প্রতিটি দক্ষতায়: পেরেছে / আরও অনুশীলন।"
TICK_SKILLS = [`);
const CK = html.slice(html.indexOf("const CHECK = ["), html.indexOf("\n];", html.indexOf("const CHECK = [")) + 3);
const CHECK = vm.runInNewContext(CK.replace("const CHECK =", "(").replace(/\];\s*$/, "])"));
const pre = { "বাংলা": "B", "English": "E", "গণিত": "M", "আরবি": "A", "কুরআন": "Q" };
for (const [sec, rows] of CHECK) out.push(`    (${py(sec)}, [${rows.map((r, i) => `(${py(pre[sec] + (i + 1))}, ${py(r)})`).join(", ")}]),`);
out.push(`]
TICK_FOOT = ["দিন শেষ হয়েছে: ____ / ১৯", "মন্তব্য: ______________________________", "শ্রেণিশিক্ষকের সই: ____________   তারিখ: __________"]
`);
fs.writeFileSync(OUT, out.join("\n"));
console.log("days", days.length, "tasks", days.reduce((c, d) => c + d.tasks.length, 0));
