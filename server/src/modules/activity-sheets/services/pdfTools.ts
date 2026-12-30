/**
 * PDF helpers for activity sheets (AS-1/AS-2) — poppler for reading, pdf-lib for writing.
 * Kept in their own module so tests can stub them.
 *
 *  - `pdfPageTexts`: every page's text (pdftotext, pages split on form feeds) — used to find
 *    which answer page carries which sheet id ("SD-E-001"), and to sanity-check the index.
 *  - `renderPage`: one page as a JPEG (the bank's sample pages, an answer page for a family).
 *  - `buildSheetsPdf`: copy chosen pages out of the bank PDFs and stamp each with its QR +
 *    copy code in the top band (and, for a child's own sheet, the child's name / class / date
 *    in the bottom margin). Latin text only — pdf-lib cannot shape Bangla, so names use the roster's English
 *    spelling.
 *  - `twoUpA5`: an A4 portrait run re-laid as two A5 pages a side on A4 landscape.
 */
import { execFile } from "child_process";
import { promises as fs } from "fs";
import os from "os";
import path from "path";
import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import QRCode from "qrcode";
import { renderPdfPicks } from "../../class-books/services/pdfPages";

const TIMEOUT_MS = 10 * 60 * 1000;

function run(cmd: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout: TIMEOUT_MS, maxBuffer: 64 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) reject(new Error(`${cmd} failed: ${stderr || err.message}`));
      else resolve(String(stdout));
    });
  });
}

/** Every page's text, 1-based (index 0 = page 1). */
export async function pdfPageTexts(pdf: Buffer): Promise<string[]> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "activity-"));
  try {
    const input = path.join(dir, "in.pdf");
    await fs.writeFile(input, pdf);
    const text = await run("pdftotext", ["-layout", "-enc", "UTF-8", input, "-"]);
    const pages = text.split("\f");
    if (pages.length > 0 && pages[pages.length - 1].trim() === "") pages.pop();
    return pages;
  } finally {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}

export async function pdfPageCount(pdf: Buffer): Promise<number> {
  const doc = await PDFDocument.load(pdf, { ignoreEncryption: true, updateMetadata: false });
  return doc.getPageCount();
}

/** One page as a JPEG, long edge `px`. */
export async function renderPage(pdf: Buffer, page: number, px: number): Promise<Buffer> {
  const r = await renderPdfPicks(pdf, () => [page], px);
  const out = r.pages.get(page);
  if (!out) throw new Error(`page ${page} not rendered`);
  return out;
}

export interface StampedPage {
  /** Which loaded source PDF (index into `sources`) and which 1-based page. */
  source: number;
  page: number;
  code: string;
  /** Child's own sheet: name · class · date (Latin). Absent on tray stock. */
  line?: string;
}

export interface CoverPage {
  title: string;
  lines: string[];
}

// Copy QR in the top band, between the Bismillah and the id badge: the box x 354–406, 40–96 pt
// below the page top was checked empty on every page of the banks in use (the bottom right was
// not: it covered Crossword clues and Secret Code writing lines). "TOP" values count down from
// the page top; the child's line stays at the bottom.
const QR_SIZE = 42;
const QR_X = 357;
const QR_TOP = 42;
const QR_MARGIN = 3;
const CODE_SIZE = 8;
const CODE_BASELINE_TOP = 93;
const LINE_Y = 42;

/** A print run: optional cover slips, then the stamped pages, in order. */
export async function buildSheetsPdf(sources: Buffer[], items: Array<StampedPage | { cover: CoverPage }>): Promise<Buffer> {
  const out = await PDFDocument.create();
  const font = await out.embedFont(StandardFonts.Helvetica);
  const bold = await out.embedFont(StandardFonts.HelveticaBold);
  const loaded = await Promise.all(sources.map((b) => PDFDocument.load(b, { ignoreEncryption: true, updateMetadata: false })));
  for (const item of items) {
    if ("cover" in item) {
      const p = out.addPage([595.28, 841.89]);
      p.drawText(item.cover.title, { x: 48, y: 780, size: 20, font: bold });
      let y = 748;
      for (const line of item.cover.lines) {
        if (y < 48) break;
        p.drawText(line, { x: 48, y, size: 11, font });
        y -= 16;
      }
      continue;
    }
    const [copied] = await out.copyPages(loaded[item.source], [item.page - 1]);
    const page = out.addPage(copied);
    const { height } = page.getSize();
    const qr = QRCode.create(item.code, { errorCorrectionLevel: "M" });
    const n = qr.modules.size;
    const cell = QR_SIZE / n;
    const y0 = height - QR_TOP - QR_SIZE;
    page.drawRectangle({ x: QR_X - QR_MARGIN, y: y0 - QR_MARGIN, width: QR_SIZE + 2 * QR_MARGIN, height: QR_SIZE + 2 * QR_MARGIN, color: rgb(1, 1, 1) });
    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n; c++) {
        if (qr.modules.get(r, c)) page.drawRectangle({ x: QR_X + c * cell, y: y0 + (n - 1 - r) * cell, width: cell + 0.05, height: cell + 0.05, color: rgb(0, 0, 0) });
      }
    }
    const codeX = QR_X + (QR_SIZE - bold.widthOfTextAtSize(item.code, CODE_SIZE)) / 2;
    page.drawText(item.code, { x: codeX, y: height - CODE_BASELINE_TOP, size: CODE_SIZE, font: bold });
    if (item.line) page.drawText(item.line.slice(0, 70), { x: 50, y: LINE_Y, size: 10, font: bold });
  }
  return Buffer.from(await out.save());
}

/** Pages of an A4 portrait PDF, two side by side on A4 landscape, in order (vector). */
export async function twoUpA5(pdf: Buffer): Promise<Buffer> {
  const A4_LONG = 841.89;
  const A4_SHORT = 595.28;
  const src = await PDFDocument.load(pdf, { ignoreEncryption: true, updateMetadata: false });
  const out = await PDFDocument.create();
  const pages = src.getPages();
  // A page with nothing on it cannot be embedded; its half stays empty.
  const filled = pages.filter((p) => p.node.Contents());
  const embedded = await out.embedPages(filled);
  const byPage = new Map(filled.map((p, i) => [p, embedded[i]]));
  const half = A4_LONG / 2;
  for (let i = 0; i < pages.length; i += 2) {
    const sheet = out.addPage([A4_LONG, A4_SHORT]);
    pages.slice(i, i + 2).forEach((p, side) => {
      const e = byPage.get(p);
      if (!e) return;
      const scale = Math.min(half / e.width, A4_SHORT / e.height);
      const width = e.width * scale;
      const height = e.height * scale;
      sheet.drawPage(e, { x: side * half + (half - width) / 2, y: (A4_SHORT - height) / 2, width, height });
    });
  }
  return Buffer.from(await out.save());
}
