/**
 * Capture spec — a comment with a pop-up answer (ops area). LOCAL ONLY: it sends a pop-up to
 * teacher@help.test and answers it. Data: fixtures/ops.ts, on a fresh database.
 */
const { PASSWORD, menu, reveal, fill, closePopups } = require("./ops-common.cjs");

exports.run = async (h) => {
  if (h.PROD) throw new Error("ops-popup-comment sends a pop-up; run it locally (see its header)");
  const title = "রুটিন বদল নিয়ে মতামত";
  const PRESET_ANSWER = "উত্তর দিতে হবে";

  const O = (await h.login("office@help.test", PASSWORD)).page;
  await closePopups(h, O);
  await menu(h, O, "পপ-আপ বার্তা", "যোগাযোগ");
  await h.tap(O, "＋ নতুন পপ-আপ বার্তা", 3500);
  await fill(h, O, { placeholder: "নাম বা আইডি লিখুন…" }, "উদাহরণ শ্রেণি শিক্ষক", 2500);
  await h.tap(O, "যোগ করুন", 1500);
  await h.tap(O, "পরের ধাপ →", 2500);
  await fill(h, O, { placeholder: "যেমন: অভিভাবক সমাবেশ — শনিবার সকাল ১০টা" }, title, 300);
  await fill(h, O, { css: "textarea" }, "আগামী সপ্তাহের রুটিনে গণিত বৃহস্পতিবার শেষ পিরিয়ডে রাখা হয়েছে। দেখে মতামত দিন।", 600);
  await h.tap(O, "৩ · আচরণ", 2000);
  for (const [i, label] of ["ঠিক আছে", "বদলাতে হবে"].entries()) {
    await h.tap(O, "＋ বোতাম যোগ করুন", 1000);
    const name = O.getByText(`বোতাম ${"১২"[i]}`, { exact: true }).last().locator("xpath=..").locator("input");
    await name.fill(label);
  }
  // "Answer required": the default notice closes by itself after a few seconds.
  await h.tap(O, PRESET_ANSWER, 1200);
  const help = O.getByText("উত্তরের সঙ্গে মন্তব্য লেখার ঘর", { exact: true }).last();
  await help.locator('xpath=ancestor::div[.//input[@role="switch"]][1]//input[@role="switch"]').click();
  await O.waitForTimeout(800);
  await reveal(O, { text: "＋ বোতাম যোগ করুন" });
  await h.shot(O, "ops-popup-comment", 0, [
    { text: "＋ বোতাম যোগ করুন" },
    { text: "উত্তরের সঙ্গে মন্তব্য লেখার ঘর", last: true },
  ]);
  await h.tap(O, "৫ · পাঠান", 2500);
  await h.tap(O, { text: "পাঠান", last: true }, 2500);
  await h.tap(O, { text: "পাঠান", last: true }, 4000).catch(() => {});

  const T = (await h.login("teacher@help.test", PASSWORD)).page;
  await T.waitForTimeout(3000);
  await h.tap(T, "বদলাতে হবে", 1500);
  await T.locator("textarea").last().fill("বৃহস্পতিবারের শেষ পিরিয়ডে শিশুরা ক্লান্ত থাকে। গণিত সকালে দিলে ভালো হয়।");
  await h.shot(T, "ops-popup-comment", 1, [{ css: "textarea", last: true }, { text: "পাঠান" }]);
  await h.tap(T, "পাঠান", 3500);

  await O.reload();
  await O.waitForTimeout(5000);
  await menu(h, O, "পপ-আপ বার্তা", "যোগাযোগ");
  await h.tap(O, title, 4000);
  await reveal(O, { re: "^মন্তব্য: " });
  await h.shot(O, "ops-popup-comment", 2, [{ text: "প্রত্যেকের অবস্থা" }, { re: "^মন্তব্য: " }]);
};
