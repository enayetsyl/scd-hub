// Generate _build/content_kg.py (the app text of the KG booklet) from docs/annual-assignment-2026/kg-booklet.html,
// so the app text = the print (owner, 2 Dec 2026). Same output shape as gen-content-nur.cjs.
// usage: node gen-content-kg.cjs <kg-booklet.html> <out content_kg.py>
const fs = require("fs"), vm = require("vm");
const [, , SRC, OUT] = process.argv;
const html = fs.readFileSync(SRC, "utf8");
const a = html.indexOf("const DAYS = ["), b = html.indexOf("\n];", a) + 3;
const bn = (n) => String(n).replace(/\d/g, (x) => "০১২৩৪৫৬৭৮৯"[x]);

// the multiplication tables of day 9, as text (the print draws ten ruled rows per table)
const NAMATA = (...ns) => ns.map((n) => `${bn(n)} এর নামতা: ` + [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((k) => `${bn(n)} × ${bn(k)} = {sblank}`).join(" · ")).join(" | ");
// writing space (print: ruled lines / small cells)
const LINES = (n, cols = 1) => `[লেখার লাইন × ${bn(n)}]`;
const CELLS = (n) => " " + Array(n).fill("{box}").join(" ");
const ctx = { bn, NAMATA, LINES, CELLS, DAYS: null };
vm.createContext(ctx);
vm.runInContext(html.slice(a, b).replace("const DAYS", "DAYS"), ctx);
const days = ctx.DAYS;

const PIC = { "🐪": "উট", "🐘": "হাতি", "🍌": "কলা", "🐓": "মোরগ", "🏠": "ঘর", "🐺": "নেকড়ে", "🐎": "ঘোড়া", "✋": "হাত", "👁️": "চোখ", "☀️": "সূর্য", "🐈": "বিড়াল", "🔒": "তালা", "🐦": "পাখি", "⭐": "তারা", "🕋": "কাবা" };
const name = (em) => { if (PIC[em]) return PIC[em]; throw new Error("no name for picture " + em); };

// top-level <span>/<div>/<small> children of an html fragment: [{ cls, inner }]
function kids(h) {
  const out = [], re = /<(\/?)(span|div|small)([^>]*)>/g;
  let depth = 0, open = null, m;
  while ((m = re.exec(h))) {
    if (!m[1]) { if (depth === 0) open = m; depth++; }
    else { depth--; if (depth === 0) out.push({ cls: (open[3].match(/class="([^"]*)"/) || [])[1] || "", inner: h.slice(open.index + open[0].length, m.index) }); }
  }
  return out;
}
const strip = (s) => String(s).replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();
function pic(inner) {
  const k = kids(inner);
  const em = k.find((x) => x.cls === "em"), opt = k.find((x) => x.cls === "opt");
  return `[ছবি: ${name(strip(em.inner))}]` + (opt ? (/class="wl"/.test(opt.inner) ? " {sblank}" : " " + strip(opt.inner)) : "");
}
function cell(inner) { return /class="pic"/.test(inner) ? kids(inner).filter((x) => x.cls === "pic").map((x) => pic(x.inner)).join(" ") : conv(inner); }
function conv(h) {
  h = h.replace(/<div class="match">((?:(?!<\/div>)[\s\S])*)<\/div>/g, (m, inner) => {
    const k = kids(inner), L = [], R = [];
    for (let i = 0; i < k.length; i += 3) { L.push(cell(k[i].inner)); R.push(cell(k[i + 2].inner)); }
    return " দাগ টেনে মেলাও — বাম: " + L.join(" · ") + " | ডান: " + R.join(" · ") + " ";
  });
  h = h.replace(/<div class="pics">((?:(?!<\/div>)[\s\S])*)<\/div>/g, (m, inner) => " " + kids(inner).filter((x) => x.cls === "pic").map((x) => pic(x.inner)).join(" · ") + " ");
  if (/class="pic"/.test(h)) throw new Error("a picture outside .pics / .match: " + h.slice(0, 120));
  h = h.replace(/<span class="c"><\/span>/g, " {box} ").replace(/<span class="wl"><\/span>/g, " {sblank} ").replace(/<span class="sep"><\/span>/g, " · ");
  h = h.replace(/<span class="tk"><span class="cb"><\/span>\s*([^<]*)<\/span>/g, " {tick} $1 ");
  return strip(h).replace(/(\s*·\s*)+/g, " · ").replace(/^\s*·\s*|\s*·\s*$/g, "").trim();
}

const weekNo = (n) => (n <= 6 ? 1 : n <= 12 ? 2 : n <= 18 ? 3 : 4);
const weekLbl = (n) => (n <= 6 ? "সপ্তাহ ১" : n <= 12 ? "সপ্তাহ ২" : n <= 18 ? "সপ্তাহ ৩" : "শেষ দিন") + " · রিভিশন";
const py = (s) => JSON.stringify(s);
const Q = (html.match(/<span>কুরআন রিভিশন \(৫ মিনিট\): ([^<]*)<\/span>/) || [])[1];
if (!Q) throw new Error("quran line not found in the booklet");
const notes = [...html.match(/<ol class="notes">([\s\S]*?)<\/ol>/)[1].matchAll(/<li>([\s\S]*?)<\/li>/g)].map((m) => strip(m[1]));
const title = (html.match(/<h1>([^<]*)<\/h1>\s*<div style="font-size:16pt/) || [])[1];
const heading = (html.match(/<div class="part"><h3>([^<]*)<\/h3>\s*<ol class="notes">/) || [])[1];
if (!title || !heading) throw new Error("cover title / heading not found");

const out = [];
out.push(`# -*- coding: utf-8 -*-
"""কেজির বার্ষিক এসাইনমেন্ট — text of the KG booklet (owner review 29 Nov 2026; fixes 2 Dec 2026).
GENERATED from docs/annual-assignment-2026/kg-booklet.html (repo) by gen-content-kg.cjs — do not hand-edit;
change the booklet HTML and regenerate. The 13 Nov v1 (শীতের ছুটির খাতা) is kept as content_kg_v1_2026-11-13.py.
Pictures: the app text names each picture ([ছবি: …]); the print uses the book's own pictures (emoji stand-ins until then)."""
from common import *  # noqa
BASE, PAGES, SHEET = "KG_Annual_Assignment_v2", "KG_v2_pages", "KG_v2_contact_sheet.png"
TITLE = ${py(title)}
APP_TITLE = TITLE
SUBTITLE = "১২ ডিসেম্বর ২০২৬ – ২ জানুয়ারি ২০২৭ · প্রতিদিন একটি পাতা"
CLASS_LINE = "শ্রেণি: কেজি"
NOTE_TITLE = ${py(heading)}
NOTE_LINES = [
    "শিক্ষার্থীর নাম: ____________________   আইডি: __________",
${notes.map((n) => "    " + py(n) + ",").join("\n")}
]
COVER_FOOT = ""
QURAN = ${py("কুরআন রিভিশন (৫ মিনিট): " + Q + "  {tick} পড়েছি")}
DAYS = [`);
for (const d of days) {
  const [weekday, dm] = d.date.split(", ");
  const year = /জানুয়ারি/.test(dm) ? "২০২৭" : "২০২৬";
  const [subject, ...rest] = d.subj.split(" · ");
  const task = [];
  for (const t of d.tasks) {
    task.push(["bigq", `**${t.no}** ${conv(t.ins)}`]);
    const body = conv([t.body, t.end].filter(Boolean).join("   "));
    if (body) task.push(["qi", body]);
  }
  const think = d.s3.draw ? `${d.s3.t} (বলো বা আঁকো — পাতার ঘরে আঁকো)` : `${d.s3.t}  {tick} ${d.s3.tick || "বলেছি"}`;
  out.push(`    dict(n=${d.n}, n_bn=${py(bn(d.n))}, week=${weekNo(d.n)}, week_label=${py(weekLbl(d.n))}, weekday=${py(weekday)}, date=${py(dm + " " + year)}, lang="bn",
         subject=${py(subject)}, task_title=${py(rest.join(" · ") || subject)}, read_title="ছবি দেখে বলি", quran=QURAN,
         read=${py(conv(d.s1) + "  {tick} বলেছি")},
         task=[${task.map(([k, v]) => `(${py(k)}, ${py(v)})`).join(",\n               ")}],
         think=${py(conv(think))}, deed=${py(conv(d.s4) + "  {tick} করেছি")}, praise=""),`);
}
out.push(`]
TICK_TITLE = "বছরের রিভিশন যাচাই · কেজি"
TICK_SUB = "খাতা জমা পড়লে শ্রেণিশিক্ষক পূরণ করবেন। প্রতিটি দক্ষতায়: পেরেছে / আরও অনুশীলন।"
TICK_SKILLS = [`);
const CK = html.slice(html.indexOf("const CHECK = ["), html.indexOf("];", html.indexOf("const CHECK = [")) + 2);
const CHECK = vm.runInNewContext(CK.replace("const CHECK =", "(").replace(/;\s*$/, ")"));
const pre = { "বাংলা": "B", "English": "E", "গণিত": "M", "আরবি": "A", "কুরআন": "Q" };
for (const [sec, rows] of CHECK) out.push(`    (${py(sec)}, [${rows.map((r, i) => `(${py(pre[sec] + (i + 1))}, ${py(r)})`).join(", ")}]),`);
out.push(`]
TICK_FOOT = ["দিন শেষ হয়েছে: ____ / ১৯", "মন্তব্য: ______________________________", "শ্রেণিশিক্ষকের সই: ____________   তারিখ: __________"]
`);
fs.writeFileSync(OUT, out.join("\n"));
console.log("days", days.length, "tasks", days.reduce((c, d) => c + d.tasks.length, 0));
