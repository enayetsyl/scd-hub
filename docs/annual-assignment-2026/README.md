# Annual-break assignment 2026 (বার্ষিক বন্ধের এসাইনমেন্ট)

The winter booklets were reworked as a whole-year revision (owner, 26–29 Nov 2026). The written
tasks follow each class's Annual 2026 mark distribution (app: exam syllabus). Book words come
from `server/assets/exam-papers/annual-2026/` and `server/assets/viva/`.

| File | What it is | Status |
|---|---|---|
| `review-plan.html` | Review sheet: Nursery tab (final) + KG tab (draft, by day, with exam coverage) | Nursery FINAL 2026-11-29 · KG awaiting owner review |
| `nursery-booklet.html` | The Nursery booklet as printable A4 sheets: cover, days 1–19, teacher checklist (21 pages) | FINAL text; pictures are emoji stand-ins |
| `render-booklet.cjs` | Renders a booklet page to an A4 PDF and flags any sheet that overflows | tool |

Live copies (claude.ai, owner's account):
- Review sheet, where the owner's decisions are stored: https://claude.ai/artifact/JxVybEoShhTPMGMKfpTotq
  KG decisions save to the page's database, collection `kg` (Nursery round 2 is in `verdicts2`).
- Nursery booklet + PDF: https://claude.ai/artifact/Cj8RJAWYdkXH44L6io7thq

## Rebuild the PDF
```
node docs/annual-assignment-2026/render-booklet.cjs docs/annual-assignment-2026/nursery-booklet.html nursery.pdf
```
It must print `every sheet fits on A4`. Keep the PDF out of the repo; booklet PDFs stay out
(see `server/scripts/attach-winter-booklet-pdfs.ts`).

## Put it in the app
- PDF only: name it `<booklet code>.pdf` and run `attach-winter-booklet-pdfs.ts` on the VM (dry run, then `APPLY=1`).
- Page text in ☰ শীতের ছুটির খাতা: still the old booklet. Replacing it needs the booklet JSON from the
  local `_build/` (owner's PC) and `import-winter-booklets.ts`.

## Rules the owner set (Nursery; KG follows the same shape)
- Each page: ১ ছবি দেখে বলি · ২.১/২.২ writing in the exam's question styles · ২.৩ speaking from the syllabus oral list · ৩ ভাবনার কোণ (say or draw) · ৪ ভালো কাজ; daily Qur'an revision: সূরা ফাতিহা, ইখলাস, ফালাক্ব, নাস.
- Nursery writes letters, হরফ and numbers only (one exception: own name in English, day 19). Words only spoken, from the book. Numbers 1–50.
- Nothing the class was not taught: no কারচিহ্ন, joining letters, Arabic letter forms, patterns, clock.
- The child works from memory; guardians read the instructions and tick, they do not teach.
- No "next class" wording anywhere (the booklet goes home before results). Cover: "শ্রেণি: নার্সারি", name + ID.
- Picture tasks print the book's own pictures, without names under them.
