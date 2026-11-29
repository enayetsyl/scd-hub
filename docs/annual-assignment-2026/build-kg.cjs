// Build docs/annual-assignment-2026/kg-booklet.html from the KG draft in review-plan.html (KDAYS) using
// nursery-booklet.html as the layout template (same CSS, helpers, cover, page builder, teacher page).
// usage: node build-kg.cjs <docs dir>     → writes <docs dir>/kg-booklet.html and prints a per-day summary.
const fs = require("fs"), path = require("path"), vm = require("vm");
const DIR = process.argv[2];
const plan = fs.readFileSync(path.join(DIR, "review-plan.html"), "utf8").split("\n");
const nur = fs.readFileSync(path.join(DIR, "nursery-booklet.html"), "utf8");

// 1. evaluate KDAYS with booklet markup for the shorthand helpers
const start = plan.findIndex((l) => l.startsWith("const KDAYS = ["));
let end = start; while (!plan[end].startsWith("];")) end++;
const src = plan.slice(start, end + 1).join("\n").replace("const KDAYS", "KDAYS");
const ctx = {
  B: '<span class="c"></span>', Bn: (n) => '<span class="c"></span>'.repeat(n), L: '<span class="wl"></span>',
  A: (s) => `<span class="ar">${s}</span>`,
  P: (em, cap, opt) => `<span class="pic"><span class="em">${em}</span>${opt ? `<span class="opt">${opt}</span>` : ""}${cap ? `<small>${cap}</small>` : ""}</span>`,
  PICS: (...p) => `<div class="pics">${p.join("")}</div>`,
  CNT: (em, n) => `<span class="pic"><span class="cnt">${Array(n).fill(`<span>${em}</span>`).join("")}</span><span class="c"></span></span>`,
  MATCH: (L, R) => `<div class="match">${L.map((l, i) => `<span>${l}</span><span class="mid"><span class="d1"></span><span class="d2"></span></span><span class="r">${R[i]}</span>`).join("")}</div>`,
  SAME: "same", OWN: "owner", MINE: "mine", NEW: "new", KDAYS: null,
};
vm.createContext(ctx); vm.runInContext(src, ctx);
const KDAYS = ctx.KDAYS;

// 2. rows → booklet day objects (১ = ছবি দেখে বলি, ২.x = tasks, ৩ = ভাবনার কোণ, ৪ = ভালো কাজ)
const days = KDAYS.map((d) => {
  const out = { n: d.n, date: d.date, subj: d.subj, s1: "", tasks: [], s3: { t: "", draw: false, tick: "বলেছি" }, s4: "" };
  for (const r of d.rows) {
    const [sec, , text] = r;
    if (sec === "১") out.s1 = text.replace(/\s*<span class="tk">.*$/, "").replace(/\s*বলেছি\s*$/, "");
    else if (sec === "৩") { out.s3.draw = /আঁকো/.test(text); out.s3.t = text.replace(/\s*<span class="c"><\/span>\s*\S+\s*$/, ""); }
    else if (sec === "৪") out.s4 = text;
    else {
      // split "instruction: items" at the first colon that is outside any tag
      let i = -1, depth = 0;
      for (let k = 0; k < text.length; k++) { const ch = text[k]; if (ch === "<") depth++; else if (ch === ">") depth--; else if ((ch === ":" || ch === "：") && depth === 0) { i = k; break; } }
      const ins = i >= 0 ? text.slice(0, i).trim() + "।" : text;
      const body = i >= 0 ? `<div class="kb">${text.slice(i + 1).trim().replace(/ · /g, '<span class="sep"></span>')}</div>` : "";
      out.tasks.push({ no: sec, ins: ins.replace(/।।$/, "।").replace(/\?।$/, "?"), body, end: "" });
    }
  }
  return out;
});

// 3. splice into the Nursery template
let html = nur;
const ds = html.indexOf("const DAYS = ["), de = html.indexOf("\n];", ds) + 3;
html = html.slice(0, ds) + "const DAYS = " + JSON.stringify(days, null, 1) + ";" + html.slice(de);
html = html.replace("<title>নার্সারি বার্ষিক খাতা</title>", "<title>কেজি বার্ষিক খাতা</title>")
  .replace(/<h1>নার্সারি · বার্ষিক বন্ধের এসাইনমেন্ট ২০২৬<\/h1>\s*<p>[\s\S]*?<\/p>/, "<h1>কেজি · বার্ষিক বন্ধের এসাইনমেন্ট ২০২৬ (খসড়া)</h1>\n  <p>খসড়া খাতার ছাপার রূপ: প্রচ্ছদ, ১৯ দিনের পাতা আর শিক্ষকের যাচাই-তালিকা, A4 মাপে। ছবির কাজে এখানে নমুনা ছবি; ছাপার সময় বইয়ের পাতার ছবি বসবে।</p>")
  .replace(/শ্রেণি: নার্সারি/g, "শ্রেণি: কেজি").replace("বছরের রিভিশন যাচাই · নার্সারি", "বছরের রিভিশন যাচাই · কেজি");
const cs = html.indexOf("const CHECK = ["), ce = html.indexOf("\n];", cs) + 3;
const CHECK = [
  ["বাংলা", ["বর্ণ, কারচিহ্ন ও যুক্তবর্ণ দিয়ে শব্দ লেখা", "বিপরীত শব্দ ও এলোমেলো শব্দ সাজানো", "শূন্যস্থান ও বাক্য লেখা", "ফুল, ফল, দিন ও মাসের নাম"]],
  ["English", ["Capital and small letters; missing letters", "Words from the book; a / an", "Days of the week; short sentences", "Speaking from the oral list"]],
  ["গণিত", ["১–১০০ বাংলা ও ইংরেজিতে লেখা", "আগের, পরের ও মাঝের সংখ্যা; ছোট-বড়", "ছোট সংখ্যার যোগ-বিয়োগ", "নামতা ১–৫"]],
  ["আরবি", ["হরফ তারতিবে ও আগে-পরে", "হরফ দিয়ে শব্দ; ছবি দেখে প্রথম হরফ", "বইয়ের শব্দ পড়া ও লেখা"]],
  ["কুরআন", ["সূরা ফাতিহা, ইখলাস, ফালাক্ব, নাস ঠিক আছে"]],
];
html = html.slice(0, cs) + "const CHECK = " + JSON.stringify(CHECK) + ";" + html.slice(ce);
// writing line + item spacing for KG (words and short sentences)
html = html.replace("</style>", `.wl{display:inline-block;width:28mm;border-bottom:.35mm solid #555;height:6mm;margin:0 1.2mm;vertical-align:bottom}
.kb{line-height:2.05;font-size:12.5pt}.kb .match{row-gap:.7mm;line-height:1.25;grid-template-columns:auto 22mm auto}.kb .match .r{font-size:12.5pt;padding:0 3mm}.kb .pic{padding:.8mm 1.5mm;min-width:17mm}.kb .pic .em{font-size:17pt}.kb .pics{gap:2mm;line-height:1.3}.kb .match{row-gap:.3mm}.kb .match .pic{padding:.2mm 1mm;min-width:12mm;gap:0}.kb .match .pic .em{font-size:13pt}.kb .match .r{line-height:1.15}.kb .sep{display:inline-block;width:5mm}.kb .c{vertical-align:middle;margin:0 .6mm}
</style>`);
fs.writeFileSync(path.join(DIR, "kg-booklet.html"), html);
for (const d of days) console.log(`দিন ${d.n} · ${d.subj} · tasks ${d.tasks.map((t) => t.no).join(",")} · s3 ${d.s3.draw ? "draw" : "say"}`);
