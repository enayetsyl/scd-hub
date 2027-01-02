# Giving out books and supplies (বই-খাতা ও উপকরণ বিতরণ)

Decision: D-#1755. Server module `server/src/modules/distribution/`, app screens
`app/src/screens/distribution/`, permission feature `distribution`.

## Why
The paper sheet needed two signatures and could not show who still misses what. The app record
replaces the paper; there is no paper fallback and no child signature.

## Flow
1. The office (`manage`) keeps one plan per school year: items, a number per section, exceptions per
   child (0 = not for this child) and, where needed, a responsible teacher.
2. The office (`hand_over`) hands a list of items to the teacher of a section.
3. The teacher (`receive`) counts and confirms. Her number counts; a difference is shown to the office.
4. The teacher (`give`) records what each child got. Later rounds show only who still misses something.
5. A wrong number is put right with a correction and a reason (`correct`). Nothing is edited or deleted.
6. What is left goes back to the office, which confirms the count.

## Rules
- **planned** (child, item) = the child's exception, else the number of the child's current section,
  else 0. An inactive item counts nowhere. **missing** = max(0, planned − given).
- Entry and running total are written in one atomic update of one document.
- Own section = the chosen responsible teacher or the class teacher. `view_all` and `edit_all`
  widen this. Being a subject teacher of the section gives nothing.
- Section account: **left** = taken − given − returned − return waiting (red when negative);
  **needed** = max(0, missing of the current children − max(0, left) − waiting).
- The server never stops a teacher because the office account does not match; it shows the difference.
- A switched-off item is never handed out. Its account line stays while the stock is not 0, it can be
  sent back, and what a child has of it can be corrected.
- A child who has left the school misses nothing. While their total is not 0 they are listed under
  the section for correction only.
- The confirm sheet names the children left out and those who get only a part. Children who were not
  saved are reported, not hidden behind "saved".
- Nobody confirms their own sending. Only an unconfirmed sending can be cancelled.
- "View as" cannot write: the record names the real person.
- The same save sent twice counts once (client key). An unsent list stays on the phone, shows on the
  Home card and is kept when the login is refused. A hand-over or return with no clear answer keeps
  its key while the form is open.
- Guardians see nothing in this version.

## Book prices (D-#1757)
One list per school year and class: name, price, optional link to an item of the plan, tick, order, on/off.
- **Price** is whole Taka. Empty means "not decided yet" and is never treated as 0; the class total then
  says how many prices are missing.
- **Class total** is the plain sum of the active rows. A row "খাতা ৫টি" is the price of all 5.
- **Hand-over:** every linked item, ticked or not, saves the price row and the price of that moment with the
  entry (empty stays empty). Later price changes never touch it. Entries from before have neither field.
- **Child amount:** items whose row is ticked ("শিশুর হিসাবে ধরা হবে"). Given = saved price × number; still to get =
  missing × today's price; what has no price is counted under "দাম বাকি". The tick is preset for the eight
  built-in সহায়ক items and for items named "সহায়ক বই…". The tick as it is now decides, also for what was given.
- **Corrections:** more = today's price; fewer = the newest pieces go back at their own saved price.
- **Section amount** = the sum over the section's current children, only with `view_all`.
- Information only: nothing is posted to fees or finance.
- **Who:** see = `view` (own classes, current year) or `view_all`; change = `manage`. Guardians see nothing.
- Each change is saved with who, when, old and new price in the same write. A used row cannot be
  deleted or moved to another item; switch it off and add a new one.
- **Next year** starts with a copy, by a button. It is refused when that year has any price.

## Data
`DistributionPlan`, `DistributionSectionPlan`, `DistributionChildRecord`, `DistributionHandover`, `DistributionPrice`.
All new collections; no migration.

## First fill and release
`server/scripts/fill-distribution-2027.ts` (dry run, `APPLY=1`, read back, `UNDO`; see the top of the
file). The list of new school IDs is kept outside the repo. Order: server, then the app update, then
the fill script.

**Off switch:** turn off `distribution:view` for teachers and office in Access control. The menu
entry goes without a deploy and the data stays.

## Help guides
`server/assets/help/guides/distribution-give.json` and `distribution-office.json`.
