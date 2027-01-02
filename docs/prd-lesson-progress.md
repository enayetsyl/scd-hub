# PRD — Lesson-plan progress (`lesson_progress` module · পাঠ পরিকল্পনার অগ্রগতি)

**Status:** LP-1 BUILT 2026-10-22 (branch `feat/lesson-progress-lp1`: `LessonDelivery` + roster snapshot, `lessonPlanForSlot`,
`lessonPlan` on `publishClassNote` / `updateClassNote`, picker on both class-note screens, mark-only correction);
LP-2 BUILT 2026-10-22 (branch `feat/lesson-progress-lp2`: `lesson_progress` catalogue feature, `lessonProgressOverview` /
`myLessonProgress` / `lessonSectionTracker`, drawer ক্লাস নোট → পাঠ পরিকল্পনার অগ্রগতি, overview + tracker screens; a row
needs session plans AND a live routine slot for that শাখা × subject); LP-3 BUILT 2026-10-22 (branch
`feat/lesson-progress-lp3`: `studentLessons` + student-profile পাঠ tab, `MasteryOutcomeTrail.chapterLessons`,
`MasteryAction.lessonGap`; presence reads the attendance units the delivery snapshotted — `attendanceUnits` — because
Quran-group membership is not dated, then falls back to the child's current unit). LP-4 BUILT 2026-10-22 (branch `feat/lesson-progress-lp4`: §7 — catch-up task
+ guardian missed lessons + 13:00 notice, D-#827/#828). Only the dated pacing plan remains open.
**Decision block:** D-#820–#826, reserved against `origin/dev@009ec1fa` (2026-10-22, max D-#813; open PR #1138
holds D-#815/#816, so D-#814–#819 are left free).
**School switch (D-#952, 2026-11-04):** the class note asks the LP-1 question only while "ক্লাস নোটে পাঠ পরিকল্পনার প্রশ্ন"
is on (`LessonProgressConfig` SINGLETON, default OFF — a missing row is off). Off: `lessonPlanForSlot.applies` is false and any
answer sent is ignored (no `LessonDelivery`); existing marks stay readable and LP-2/LP-3 views simply get no new ones.
Switched by `routine:settings` from a card on the পাঠ পরিকল্পনার অগ্রগতি screen. Owner: no daily change this year; on in 2027.

**Owner ask (2026-10-22):** "after finishing each class teacher should mark which class he/she take so that we
the office can monitor progress with plan take corrective action also it should connected to student account so if
later student do bad in a topic we should be able to locate whether he/she was present in that class or not."
Owner rulings in the same conversation (AskUserQuestion):

| Question | Ruling |
|---|---|
| Where does the plan come from? | "Lesson plan, we can connect a tracker or something with it" — the imported session plans ARE the plan. |
| How is presence known? | "use existing attendance and map it with what taught in the same day from lesson plan" — day attendance, no per-period marking. |
| How detailed is "what was taught"? | "which session plan complete on that day" |
| Corrective action | "will decide later" — v1 shows; it does not act. |

## §0 — At a glance / build order

| Slice | What it is | Needs |
|---|---|---|
| LP-1 | The class note asks "which session plan(s) did you finish?" — picker in book order, next session pre-selected; stored as a `LessonDelivery` row with the section's roster that day | session plans imported for the class × subject |
| LP-2 | Tracker: one section × subject in book order (done / in progress / skipped / not yet, date, teacher) + the school-wide overview for the Office (progress, pace, lag behind the parallel শাখা, periods with no plan mark) | LP-1 |
| LP-3 | Student link: a student's lessons per subject with present / absent from the day's attendance, "missed lessons"; mastery shows, for a weak topic's chapter, which sessions the child sat and missed (student trail + extra-class proposal) | LP-1, mastery M-3/M-5 |
| LP-4 | Corrective action = a catch-up TASK on the teacher's work board, recorded per শাখা × subject (D-#827); guardians see the lessons their child missed + a 13:00 notice (D-#828) — §7 | LP-2, LP-3 |
| Later | A date-based term pacing plan | owner |

## §1 — What exists (re-used, not rebuilt)

- **Session plans** — `ContentArtifact` `docType: "session_plan"` (Classes 1–5; BAN / ENG / MATH / SCI / BGS). The
  chapter is `address.number` (anchor word পাঠ / অধ্যায় / Unit / Lesson + title); the session is
  `payload.session_plan.period_index` of `period_of` (a `single_period_standalone` plan is session 1 of 1). A re-import
  makes a new version, so a session's **stable key** is (class level, subject, chapter, session index) — never the
  artifact id alone. Prod: ~531 session plans across 16 class × subject sets (2026-09-30 repair); dev has none.
- **Class note** — one per routine slot × date (`ClassNote`), written by the slot teacher or the cover, prompted at
  12/13/14 h and escalated (D-#52, D-#477). Teachers already open it after every period, so marking rides it — no new
  daily duty, no new prompt.
- **Attendance** — `StudentAttendanceDay`, one row per unit per day, absent-only; Class 1–5 is captured on the Quran
  subject group (D-#278). `studentAttendanceHistory` reads the right unit; leave applications mark an absence as covered.
- **Mastery** — `MasteryOutcome.chapterNumber` / `MasteryChapter.number` use the book's chapter numbers, the same
  numbers the session plans carry; that is the join.

## §2 — LP-1: marking on the class note

1. On a section period whose class level × subject has **at least one current session plan**, the class-note card gets
   a "পাঠ পরিকল্পনা" block (`MyClassNotesScreen`; the admin/cover `DailyNoteScreen` too).
2. The block lists the class × subject's sessions in book order, grouped by chapter: "অধ্যায় ৩ · সেশন ২/৪ · <title>".
   The **next session** for this শাখা (the first in book order not yet finished here) is pre-selected; the teacher can
   pick more than one (two short sessions in one period) or a different one (teaching out of order is allowed — LP-2 shows it).
3. Each picked session is **শেষ হয়েছে** (finished) or **চলমান** (started, continues next class). A session's
   teaching days = every period it was picked on, finished or not (§3 presence uses all of them).
4. If nothing from the plan was taught, the teacher picks a reason instead: রিভিশন / পরীক্ষা বা ক্লাস টেস্ট /
   পরিকল্পনার বাইরে অন্য কাজ (+ optional note). **An answer is required** to publish — sessions or a reason — exactly
   like the homework yes/no (D-#299): silence is not data. **The app enforces it; the server does not** — a phone on
   an older app build publishes without the field and must keep working, so such a note simply has no delivery row
   (the overview counts it as unanswered). A wrong answer that IS sent (unknown or duplicate session, no reason) is
   refused before the note is written.
5. The block pre-fills the "যা পড়ালাম" text with the picked session titles when that text is still empty (guardians
   keep reading the note as today).
6. **Correcting a mark** goes through `updateClassNote` (the author, or `class_note:edit_all`) and does **not**
   re-notify guardians; a re-publish keeps today's re-notify behaviour (D-#336).
7. Periods of a class × subject with no session plans (Nursery, KG, Class 6, Quran, Arabic, Islam, groups) show no
   block and need no answer.

**Stored as `LessonDelivery`** (one row per class note, upserted with it, deleted with it): note, slot, section, class
level, subject, date key, teacher (the publisher — a cover counts as the teacher of that day), `sessions[]` =
{chapter, sessionIndex, sessionOf, artifactId at marking, title snapshot, finished}, `noneReason` + `noneNote`,
and `rosterStudentIds` — the section's active students at marking time. The roster snapshot is what makes the
student link survive a section move (the 2026-10-01 C4/C5 gender split moved students with no history kept).

## §3 — LP-2: tracker and Office overview

**Section tracker** (one শাখা × subject): every session in book order with its state —
- **শেষ** finished (date, teacher; more than one date if it ran over), **চলমান** started not finished,
- **বাদ পড়েছে** skipped (not finished, but a later session is), **বাকি** not yet.
Header: finished / total (%), sessions finished in the last 4 school weeks (pace), projected finish at that pace,
last marked date, and this term's periods with a reason instead of a session (by reason).

**Office overview** (school-wide, `lesson_progress:view_all`): one row per শাখা × subject that has plans — finished /
total, pace, **lag behind the parallel শাখা** of the same class (boys vs girls: "২ সেশন পিছিয়ে"), days since the last
finished session, notes published without a plan answer (pre-launch history, or a non-plan teacher). Sorted with the
largest lag first; filter by class and subject. **No corrective action in v1** (owner: decide later) — the overview is
what the Office reads to decide; acting on it is a later slice.

## §4 — LP-3: the student link

**Presence of one student at one session** — from the session's teaching days (§2.3) × the student's day attendance
(`studentAttendanceHistory`), only for deliveries whose roster snapshot holds the student:
- **উপস্থিত** present on every teaching day; **আংশিক** present on some; **অনুপস্থিত** absent on all (leave-covered
  shown as ছুটিতে); **অজানা** attendance not taken on those days. The record never guesses "present".

**Where it shows**
- Student lessons (staff): per subject, the sessions the child's শাখা was taught with the presence state, and a
  "missed lessons" list first. Reached from the student profile and from the mastery student page.
- Mastery student / outcome trail: for the outcome's chapter — "অধ্যায় ৭ পড়ানো হয়েছে: সেশন ১ (১২ অক্টো, উপস্থিত),
  সেশন ২ (১৩ অক্টো, অনুপস্থিত) …", or "এই অধ্যায় এখনও পড়ানো হয়নি".
- Mastery extra-class proposal (M-5): "দুর্বল ৯ জনের ৪ জন এই অধ্যায়ের অন্তত একটি সেশনে অনুপস্থিত ছিল" with
  the names — missed-the-lesson suggests catch-up rather than re-teach. Information for the approver, not a new rule.

## §5 — Permissions (permission matrix, D-#790)

New feature `lesson_progress` in `shared/permissionCatalogue.ts`:

| Action | Who by default | Gates |
|---|---|---|
| `view` | teacher, office | section tracker + student lessons — row rule for a teacher: the routine gives them that শাখা × subject, or they are its class teacher |
| `view_all` | office (Principal inherits) | overview; any শাখা's tracker and any student's lessons |

Marking needs no new action — it rides `class_note:create` / `class_note:edit` / `class_note:edit_all`. Mastery views
keep their own gates and only add rows.

## §7 — LP-4: corrective action and guardians (owner rulings 2026-10-22)

**Catch-up task (D-#827).** On a শাখা × subject's tracker the Office (`lesson_progress:view_all` + `work_board:assign`)
taps **ক্যাচ-আপ কাজ দিন**. The form is pre-filled: the routine teacher(s) of that শাখা × subject and its class teacher to
pick from, a title, notes naming the skipped sessions and every session three or more children missed (with the count),
due a week out. It becomes an ordinary work-board task (createTask — its gate, audit, TASK_ASSIGNED notice, digests and
done/blocked), and a `LessonCatchup` row ties it to the শাখা × subject with the progress at that moment. The tracker
lists the catch-ups with the task's live state; the overview row shows "ক্যাচ-আপ চলছে N" until the task is DONE. The
tracker also shows, per session, how many children on the roster were absent on a day it was taught ("+" when some
day had no attendance).

**Guardians (D-#828).** A guardian screen **যে পাঠ মিস হয়েছে** (drawer, Today shortcut): every marked class this academic
year where the child was listed absent — date, subject, the session(s) and the teacher's class-note text — newest first,
paged. At **13:00 on school days** a `LESSON_MISSED` notice goes to each linked guardian naming today's subjects/sessions
missed (one per guardian × child × day; only real absences — no attendance, no notice). Tapping it opens the screen.
**GH-4 (D-#1528, `docs/prd-guardian-help.md` §5):** the notice moved to **13:00**; a class marked after 13:00 (or with no attendance yet) goes into the next school day's 13:00 notice, never twice; each missed period on the screen also shows the linked homework and the session's home guide.

## §6 — Acceptance (feeds tests)

1. A section period of a class × subject with plans cannot publish **from the current app** without a session or a
   reason; one without plans publishes as before; an older app build (no field) still publishes.
2. The next session is the first in book order not finished in that শাখা; a later re-import of a plan keeps marks
   (stable key), and the tracker shows the current title.
3. A session picked চলমান on day 1 and শেষ on day 2 has two teaching days; a student absent on day 1 only is আংশিক.
4. A student moved to a new শাখা keeps the sessions their old শাখা was taught while they were on its roster, and does
   not inherit sessions taught in the new শাখা before they joined.
5. Attendance not taken that day → অজানা, never উপস্থিত.
6. A teacher cannot read a শাখা's tracker the routine does not give them (and is not class teacher of) without `view_all`.
7. Correcting a mark via `updateClassNote` re-writes the `LessonDelivery` row and sends no guardian notice; deleting the
   note deletes its row.
8. Overview lag is computed only between শাখা of the same class level and subject.

## §8 — Missed classes (D-#1758, owner approval 2 Jan 2027)

Built on branch `feature/missed-classes`. No new permission, menu item, model or vocab.

**What a row is.** One class period (date × routine slot) the child missed. **Absent** = the whole-day attendance;
**ছুটি** = that absence covered by a recorded leave (a recorded leave on a day marked present means nothing was missed).
Section and Quran/Arabic groups are those of the **absent day**; where there is no enrolment row, that day's delivery
roster snapshot says where the child was. Rows are newest date first, then period, then subject; 10 a page (staff).
Default range: the current academic year to today.

| State | Meaning | Text on the row |
|---|---|---|
| `LESSON` | the class note chose session plan(s) | chapter, session, বিষয়বস্তু, যা শেখার কথা |
| `NO_LESSON` | a class note with no session chosen | teacher asked (a reason given): staff পাঠ বাছাই করা হয়নি + the reason, guardian the reason alone. Not asked (Quran/Arabic group, no plan, no answer stored): no line, only the note text |
| `NO_NOTE` | a live routine period with no class note | ক্লাস নোট এখনো আসেনি |

`NO_NOTE` is **not** shown for: a break; an off day or holiday (on a Quran-only day only Quran-group periods count); an
exam day or exam period of the class; a `CLASS_NOTE_CHASE` pause; a day after today; a period with neither a slot
teacher nor a cover; a period of today that has not ended (the period grid and day start of the child's class, Dhaka time;
unknown times count as not ended). A note that exists is always shown, whatever the day type.

A session taught over two days shows only the absent day; "এই পাঠের অন্য দিন উপস্থিত ছিল" appears when the same
session was taught on another day on which the child was recorded present (unknown is not present).

**Staff views** (`studentMissedClassesPage`)
- Profile **উপস্থিতি** tab: an absent day on the calendar is tappable and lists that day's rows under the calendar;
  tapping again or changing month closes it.
- Profile **পাঠ** tab: **তারিখ অনুযায়ী** (default, every missed class) or **বিষয় অনুযায়ী** (subject chips: that
  subject's missed classes, then the §4 presence list).
- A row shows the teacher (a cover counts). `view_all` and the child's current class teacher see every row; others see
  only the rows of a শাখা they are class teacher of or a subject the routine gives them ("শুধু আপনার বিষয়গুলো দেখানো
  হচ্ছে।"); a caller with no tie to the child is refused. Only a routine slot in force today counts (`liveWindow`).
- `studentLessons` now keeps sessions of two class levels apart for a child who changed class.

**Tracker.** The per-session "N জন অনুপস্থিত" count opens the students behind it (`lessonSessionAbsenteesPage`: name,
dates, ছুটি; 10 a page; `total` equals the count); a name opens the profile's পাঠ tab for a holder of
`student_profile:view` / `view_all`. A chip **শুধু যেসব পাঠ কেউ মিস করেছে** keeps only sessions with an absent child.

**Guardian rows** (`childMissedLessonsPage` with `dateKey` or `allClasses`). The যে পাঠ মিস হয়েছে screen lists every
missed class in all three states (the `NO_LESSON` text as in the table), the group name, the ছুটি and other-day badges, the
class-note text, that day's homework and each session's home guide. **No teacher name or cover** (D-#69). An absent row
on the guardian উপস্থিতি screen opens that day ("কী পড়ানো হয়েছে দেখুন"; "সব দেখুন" returns to all). Called without
the two new arguments, the query answers as before (older app builds). The 13:00 notice (§7) is unchanged.

**School switch.** The class-note lesson question (D-#952) is ON on the live app since 2 Jan 2027, so the guardian's
attendance link, Home tile and menu item show (same switch).

**Objective wording** from the catalogue shows only for a `LOCKED` outcome; the plan's own objective line and the session
title show regardless.

**Acceptance**
1. Absent on a day with two marked lessons → exactly those two rows; a present day's lesson is not listed.
2. A class change between two absent days shows each day's own section and group lessons only.
3. A subject teacher sees only their subject, and `total` counts only that.
4. A guardian payload carries no teacher; another child's guardian is refused.

