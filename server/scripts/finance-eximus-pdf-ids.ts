/**
 * Build the Eximus `--ids` sidecar from a ledger PDF's text (finance adoption S1). No database.
 *
 *   pdftotext -layout ledger.pdf ledger.txt
 *   npx tsx server/scripts/finance-eximus-pdf-ids.ts ledger.txt [out.csv]
 *
 * Writes `voucherNo,schoolId,name` lines for every "Fees received from <name>, ID: <id>" voucher
 * (leading zeros kept) to out.csv, or to stdout without one. Feed the file to finance-import-eximus.ts --ids.
 */
import * as fs from "fs";
import { extractPdfIds, toSidecarCsv } from "../src/modules/finance/eximusPdfIds";

const [file, out] = process.argv.slice(2);
if (!file) {
  console.error("usage: finance-eximus-pdf-ids.ts <pdftotext-output.txt> [out.csv]");
  process.exit(2);
}
const { rows, noVoucher } = extractPdfIds(fs.readFileSync(file, "utf8"));
const csv = toSidecarCsv(rows);
if (out) fs.writeFileSync(out, csv);
else process.stdout.write(csv);
console.error(`${rows.length} id lines${out ? ` written to ${out}` : ""}; ${noVoucher} narrations without a voucher number skipped`);
