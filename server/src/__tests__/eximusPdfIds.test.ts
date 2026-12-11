/** Finance adoption S1 — PDF text → `--ids` sidecar (tiny made-up text, no real names/ids). */
import { extractPdfIds, toSidecarCsv } from "../modules/finance/eximusPdfIds";
import { parseSidecar } from "../modules/finance/eximusImportPlan";

const TEXT = [
  "Ledger: Cash                                   Page 1",
  "Date         Voucher     Particulars                                   Deposit    Withdrawal",
  "02-01-2026   000123      Tuition FeeFees received from Syn One, ID: 0042      2,500.00",
  "02-01-2026   000124      Rent                                                            3,000.00",
  "03-01-2026   V-77        Fees received from Syn, Two, ID: 7",
  "03-01-2026   000125      Admission FeeFees received from Syn Three,",
  "                         ID: 0099                                             900.00",
  "04-01-2026   000123      Tuition FeeFees received from Syn One, ID: 0042      100.00",
].join("\n");

test("voucher, school id (leading zeros kept) and name come out of the layout text; repeats collapse", () => {
  const { rows, noVoucher } = extractPdfIds(TEXT);
  expect(noVoucher).toBe(0);
  expect(rows).toEqual([
    { voucherNo: "000123", schoolId: "0042", name: "Syn One" },
    { voucherNo: "V-77", schoolId: "7", name: "Syn, Two" },
    { voucherNo: "000125", schoolId: "0099", name: "Syn Three" },
  ]);
});

test("the CSV round-trips through the importer's sidecar reader", () => {
  const csv = toSidecarCsv(extractPdfIds(TEXT).rows);
  expect(csv.split("\n")[1]).toBe('V-77,7,"Syn, Two"');
  const { map } = parseSidecar(csv);
  expect(map.get("000123")).toEqual({ schoolId: "0042", name: "Syn One" });
  expect(map.get("000125")?.schoolId).toBe("0099");
});

test("a narration with no voucher number nearby is counted, not guessed", () => {
  expect(extractPdfIds("Fees received from Syn Four, ID: 5")).toEqual({ rows: [], noVoucher: 1 });
});
