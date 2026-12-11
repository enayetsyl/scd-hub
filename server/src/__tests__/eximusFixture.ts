/** Synthetic Eximus export for the S1 tests — invented names/ids/amounts only. Mirrors the real
 *  quirks: BOM-less here, opening row with literal words in the amount cells, glued head+text,
 *  non-breaking space, a footer "Total / Closing Balance" row. */
export const SYN_CSV = [
  '"01-01-2026","Opening Balance","Voucher","Branch","Deposit","Withdrawal","10,000.00"',
  '"02-01-2026","Tuition FeeFees received","V-1001","Sylhet Branch","2,500.00","","12,500.00"',
  '"02-01-2026","RentOffice, ground floor","V-1002","Sylhet Branch","","3,000.00","9,500.00"',
  '"03-01-2026","Mystery HeadSomething","V-1003","Sylhet Branch","100.00","","9,600.00"',
  '"03-01-2026","Tuition Fee","V-1004","Other Branch","500.00","","10,100.00"',
  '"04-01-2026","Transfer Out to Bank (Syl)Deposit","V-1005","Sylhet Branch","","1,000.00","9,100.00"',
  '"04-01-2026","Tuition Fee","V-1001","Sylhet Branch","50.00","","9,150.00"',
  '"05-01-2026","Transfer Out to IOU (Syl)advance","V-1006","Sylhet Branch","","150.00","9,000.00"',
  '"06-01-2026","Transfer In from Bank (Syl)","V-1007","Sylhet Branch","400.00","","9,400.00"',
  '"07-01-2026","Zakat","V-1008","Sylhet Branch","70.00","","9,470.00"',
  '"08-01-2026","Exam Fee","V-1009","Sylhet Branch","30.00","","9,500.00"',
  '"08-12-2026","Total / Closing Balance","","","3,650.00","4,150.00","9,500.00"',
].join("\n");
