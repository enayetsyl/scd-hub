#!/usr/bin/env node
// Render a booklet page (e.g. nursery-booklet.html) to an A4 PDF and report any sheet whose
// content runs past the page.
//   node docs/annual-assignment-2026/render-booklet.cjs <booklet.html> <out.pdf> [font dir]
// Needs Playwright with Chromium. The booklet loads the Arabic font from Google Fonts, so run it online.
// Bangla font (owner, 2 Dec 2026): the books' own Tiro Bangla. Give the folder that holds TiroBangla_cb.ttf and
// TiroSign.ttf (the print engine keeps them in <engine>/build/node_modules/signfont/; a copy is in
// Downloads/Winter Task 2026/_fonts/) as the 3rd argument or in env FONT_DIR. TiroSign prints a Bangla sign that
// stands without a base letter bare, not on a dotted circle (book rule R-10). Without the folder the Google copy is used
// and lone signs print on a dotted circle.
// Keep the PDF out of the repo; it can always be rebuilt from the HTML.
const fs = require("fs");
const path = require("path");
const os = require("os");
const { chromium } = require("playwright");

(async () => {
  const [src, out, fontArg] = process.argv.slice(2);
  if (!src || !out) {
    console.error("usage: node render-booklet.cjs <booklet.html> <out.pdf> [font dir]");
    process.exit(2);
  }
  const fontDir = fontArg || process.env.FONT_DIR || "";
  const url = (f) => "file:///" + path.resolve(fontDir, f).replace(/\\/g, "/");
  const fontCss = fontDir
    ? `<style>@font-face{font-family:"TiroBn";src:url("${url("TiroBangla_cb.ttf")}");font-weight:400}@font-face{font-family:"TiroSign";src:url("${url("TiroSign.ttf")}");font-weight:400}</style>`
    : "";
  // The .html is a page body (the artifact host adds the document skeleton); wrap it here.
  const body = fs.readFileSync(src, "utf8");
  const tmp = path.join(os.tmpdir(), `booklet-${process.pid}.html`);
  fs.writeFileSync(tmp, '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' + fontCss + "</head><body>" + body + "</body></html>");
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1000, height: 1200 } });
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    if (fontDir) await page.addInitScript(() => { window.SIGNFONT = true; });
    await page.goto("file://" + tmp, { waitUntil: "networkidle" });
    await page.evaluate(() => document.fonts.ready);
    if (fontDir) {
      const ok = await page.evaluate(async () => {
        await Promise.all([document.fonts.load('12px "TiroBn"', "অ"), document.fonts.load('12px "TiroSign"', "")]);
        return document.fonts.check('12px "TiroBn"', "অ") && document.fonts.check('12px "TiroSign"', "");
      });
      if (!ok) { console.error("Tiro fonts did not load from " + fontDir); process.exit(1); }
    }
    await page.emulateMedia({ media: "print" });
    const sheets = await page.$$eval(".page", (x) => x.length);
    const overflow = await page.$$eval(".pc", (els) => els.map((e, i) => ({ sheet: i + 1, px: e.scrollHeight - e.clientHeight })).filter((x) => x.px > 1));
    const lone = await page.evaluate(() => window.__lone || []);
    await page.pdf({ path: out, format: "A4", printBackground: true, preferCSSPageSize: true });
    console.log(`sheets: ${sheets}  script errors: ${errors.length ? errors.join("; ") : "none"}`);
    console.log(`bare-sign fixes (${lone.length}):` + (lone.length ? "\n  " + lone.join("\n  ") : " none"));
    console.log(overflow.length ? `OVERFLOW (content cut off): ${JSON.stringify(overflow)}` : "every sheet fits on A4");
    console.log(`wrote ${out}`);
    if (errors.length || overflow.length) process.exitCode = 1;
  } finally {
    await browser.close();
    try { fs.unlinkSync(tmp); } catch {}
  }
})();
