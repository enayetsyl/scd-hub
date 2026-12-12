/**
 * eximusPdfIds — PURE helper (finance adoption S1): from the text of an Eximus ledger PDF
 * (`pdftotext -layout file.pdf -`) pull `voucherNo,schoolId,name` for every
 * "Fees received from <name>, ID: <id>" voucher. The result is the `--ids` sidecar the CSV import
 * uses to link fee rows to students. Ids and voucher numbers are kept as TEXT (leading zeros stay).
 *
 * Layout text puts the voucher number in a column BEFORE the narration on the same line; when the
 * narration wraps, the voucher is on a line just above. A date (dd-mm-yyyy) or an amount (has , or .)
 * is never taken for a voucher number.
 */
const NARRATION = /Fees received from\s+(.+?)\s*,\s*ID\s*:\s*([A-Za-z0-9][A-Za-z0-9\-\/]*)/i;
const NARRATION_START = /Fees received from/i;
const VOUCHER_TOKEN = /^[A-Za-z]{0,6}[-\/]?\d[\dA-Za-z\-\/]*$/;
const DATE_TOKEN = /^\d{1,2}[-/.]\d{1,2}[-/.]\d{2,4}$/;

function voucherIn(text: string): string | null {
  const toks = text.split(/\s+/).filter(Boolean);
  for (let i = toks.length - 1; i >= 0; i--) {
    const t = toks[i];
    if (DATE_TOKEN.test(t) || /[.,]/.test(t)) continue;
    if (VOUCHER_TOKEN.test(t)) return t;
  }
  return null;
}

export interface PdfIdRow {
  voucherNo: string;
  schoolId: string;
  name: string;
}

export function extractPdfIds(text: string): { rows: PdfIdRow[]; noVoucher: number } {
  const lines = text.replace(/\r/g, "").split("\n");
  const rows: PdfIdRow[] = [];
  const seen = new Set<string>();
  let noVoucher = 0;
  for (let i = 0; i < lines.length; i++) {
    if (!NARRATION_START.test(lines[i])) continue;
    // a narration may wrap its "ID: …" onto the next line
    let narr = lines[i];
    if (!NARRATION.test(narr) && i + 1 < lines.length) narr = `${lines[i].trimEnd()} ${lines[i + 1].trim()}`;
    const m = NARRATION.exec(narr);
    if (!m) continue;
    const before = lines[i].slice(0, lines[i].search(NARRATION_START));
    let voucher = voucherIn(before);
    for (let back = 1; voucher === null && back <= 2 && i - back >= 0; back++) voucher = voucherIn(lines[i - back]);
    if (!voucher) {
      noVoucher++;
      continue;
    }
    const key = `${voucher}|${m[2]}`;
    if (seen.has(key)) continue;
    seen.add(key);
    rows.push({ voucherNo: voucher, schoolId: m[2], name: m[1].replace(/\s+/g, " ").trim() });
  }
  return { rows, noVoucher };
}

/** `voucherNo,schoolId,name` lines (name quoted when it holds a comma or quote). */
export function toSidecarCsv(rows: readonly PdfIdRow[]): string {
  const q = (v: string) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  return rows.map((r) => [r.voucherNo, r.schoolId, r.name].map(q).join(",")).join("\n") + (rows.length ? "\n" : "");
}
