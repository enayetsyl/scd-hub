#!/usr/bin/env node
// Render a booklet page (e.g. nursery-booklet.html) to an A4 PDF and report any sheet whose
// content runs past the page.
//   node docs/annual-assignment-2026/render-booklet.cjs <booklet.html> <out.pdf>
// Needs Playwright with Chromium. The booklet loads its fonts from Google Fonts, so run it online.
// Keep the PDF out of the repo; it can always be rebuilt from the HTML.
const fs = require("fs");
const path = require("path");
const os = require("os");
const { chromium } = require("playwright");

(async () => {
  const [src, out] = process.argv.slice(2);
  if (!src || !out) {
    console.error("usage: node render-booklet.cjs <booklet.html> <out.pdf>");
    process.exit(2);
  }
  // The .html is a page body (the artifact host adds the document skeleton); wrap it here.
  const body = fs.readFileSync(src, "utf8");
  const tmp = path.join(os.tmpdir(), `booklet-${process.pid}.html`);
  fs.writeFileSync(tmp, '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body>' + body + "</body></html>");
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1000, height: 1200 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("file://" + tmp, { waitUntil: "networkidle" });
  await page.evaluate(() => document.fonts.ready);
  await page.emulateMedia({ media: "print" });
  const sheets = await page.$$eval(".page", (x) => x.length);
  const overflow = await page.$$eval(".pc", (els) => els.map((e, i) => ({ sheet: i + 1, px: e.scrollHeight - e.clientHeight })).filter((x) => x.px > 1));
  await page.pdf({ path: out, format: "A4", printBackground: true, preferCSSPageSize: true });
  await browser.close();
  fs.unlinkSync(tmp);
  console.log(`sheets: ${sheets}  script errors: ${errors.length ? errors.join("; ") : "none"}`);
  console.log(overflow.length ? `OVERFLOW (content cut off): ${JSON.stringify(overflow)}` : "every sheet fits on A4");
  console.log(`wrote ${out}`);
  if (errors.length || overflow.length) process.exit(1);
})();
