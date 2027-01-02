// =============================================================================
// PERMISSION CATALOGUE — every feature × every action (PM, D-#790–#801)
// =============================================================================
// THE registry of what a staff member can do, one `feature:action` permission per
// thing a person does on screen. `PERMISSIONS` / `ROLE_PERMISSIONS` in vocab.ts are
// derived from it, the Access-control role editor renders it, and the verifier
// (§C.PM) checks it. A new feature adds ALL its actions here (D-#799) — see
// docs/prd-permission-matrix.md §9 and docs/permission-catalogue/.
//
// Generated once from docs/permission-catalogue/README.md (2026-10-20); from now on
// THIS file is the source and the docs are kept in step with it.
//
// Per action:
//   teacher / office — the TEACHER / OFFICE template default. PRINCIPAL holds every
//                      action implicitly (never listed); GUARDIAN holds none of these.
//   flags            — LOCKED (reserved, Principal-only, never switchable),
//                      PRINCIPAL_DEFAULT (rode the PRINCIPAL role; switchable, default off),
//                      ESCALATION (mints logins/roles/scope; locked off until its target
//                      guard ships), SELF (everyone for themselves; not switchable).
//   designation      — the action means "may do this WHEN designated" (PRD §5.2); a holder
//                      of the feature's view_all/edit_all (or `waiver`) passes without it.

export const FEATURE_GROUPS = ["teaching_and_trackers","assessment_and_exams","students_and_families","attendance_and_routine","staff_and_hr","finance","content_and_books","communication","school_operations","reports","admin_and_access"] as const;
export type FeatureGroup = (typeof FEATURE_GROUPS)[number];

export const FEATURE_GROUP_LABELS: Record<FeatureGroup, string> = {
  teaching_and_trackers: "Teaching & trackers",
  assessment_and_exams: "Assessment & exams",
  students_and_families: "Students & families",
  attendance_and_routine: "Attendance & routine",
  staff_and_hr: "Staff & HR",
  finance: "Finance",
  content_and_books: "Content & books",
  communication: "Communication",
  school_operations: "School operations",
  reports: "Reports",
  admin_and_access: "Admin & access",
};

export type CatalogueFlag = "LOCKED" | "PRINCIPAL_DEFAULT" | "ESCALATION" | "SELF";

export interface CatalogueAction {
  /** English name (the editor's second line). */
  en: string;
  /** Bangla name (the editor's first line; owner vocabulary). */
  bn: string;
  /** One line: what the switch lets the holder do. */
  desc: string;
  teacher: boolean;
  office: boolean;
  flags: readonly CatalogueFlag[];
  designation?: string;
  waiver?: string;
}

export interface CatalogueFeature {
  group: FeatureGroup;
  en: string;
  bn: string;
  actions: Record<string, CatalogueAction>;
}

export const FEATURE_CATALOGUE = {
  homework: {
    group: "teaching_and_trackers",
    en: "Homework",
    bn: "বাড়ির কাজ",
    actions: {
      view: { en: "View homework", bn: "বাড়ির কাজ দেখা", desc: "Workspace, day tally, records, roll-ups, own lifecycle card", teacher: true, office: false, flags: [] },
      view_all: { en: "View every section's homework", bn: "সব শাখার বাড়ির কাজ দেখা", desc: "Any section without a grant; class-wide numbers", teacher: false, office: true, flags: [] },
      declare: { en: "Declare homework", bn: "বাড়ির কাজ ঘোষণা করা", desc: "Declare, fix or delete own item before confirm; question file; \"no homework today\"", teacher: true, office: false, flags: [] },
      issue: { en: "Give to an absent student later", bn: "অনুপস্থিত শিক্ষার্থীকে পরে দেওয়া", desc: "ABSENT_REDELIVER → GIVEN; issue one item outside the day confirm", teacher: true, office: false, flags: [] },
      mark_submitted: { en: "Take submission", bn: "জমা নেওয়া", desc: "Submit pass, mark submitted, chase / re-chase, open collection", teacher: true, office: false, flags: [] },
      check: { en: "Check homework", bn: "বাড়ির কাজ যাচাই করা", desc: "Result, one-tap outcome, checked-answer file", teacher: true, office: false, flags: [] },
      return: { en: "Return checked homework", bn: "খাতা ফেরত দেওয়া", desc: "Return pass (CHECKED/RESUBMIT → RETURNED)", teacher: true, office: false, flags: [] },
      confirm_day: { en: "Confirm the homework day", bn: "দিনের বাড়ির কাজ চূড়ান্ত করা", desc: "Reconcile against 120 min, trim (trim) an item, confirm and issue the day", teacher: true, office: false, flags: [], designation: "class_teacher/homework_confirmer/homework_supervisor" },
      undo: { en: "Undo my own step", bn: "নিজের ধাপ ফিরিয়ে নেওয়া", desc: "Undo own last step, same Dhaka day", teacher: true, office: false, flags: [] },
      undo_any: { en: "Undo anyone's step", bn: "যেকোনো ধাপ ফিরিয়ে নেওয়া", desc: "Undo another teacher's step or an earlier day's", teacher: false, office: true, flags: [] },
      edit_all: { en: "Work in any section", bn: "যেকোনো শাখার বাড়ির কাজে কাজ করা", desc: "Declare/submit/check/return outside own grants", teacher: false, office: false, flags: ["PRINCIPAL_DEFAULT"] },
      delete: { en: "Delete never-issued homework", bn: "না-দেওয়া বাড়ির কাজ মুছে ফেলা", desc: "List never-issued items school-wide and remove one, even on a closed day", teacher: false, office: true, flags: [] },
    },
  },
  assignment: {
    group: "teaching_and_trackers",
    en: "Weekly assignment",
    bn: "সাপ্তাহিক অ্যাসাইনমেন্ট",
    actions: {
      view: { en: "View assignments", bn: "অ্যাসাইনমেন্ট দেখা", desc: "Workspace, records, counts, weekly grid, handout board, own cards and prompts", teacher: true, office: false, flags: [] },
      view_all: { en: "View every section's assignments", bn: "সব শাখার অ্যাসাইনমেন্ট দেখা", desc: "Any section without a grant; whole-school summary", teacher: false, office: true, flags: [] },
      declare: { en: "Deliver assignment", bn: "অ্যাসাইনমেন্ট দেওয়া", desc: "Deliver the week's item, fix/delete own draft, \"no assignment this week\"", teacher: true, office: false, flags: [] },
      edit_all: { en: "Work on others' assignments", bn: "অন্যের অ্যাসাইনমেন্ট সংশোধন", desc: "Edit/delete another teacher's cell; act outside own grants", teacher: false, office: false, flags: ["PRINCIPAL_DEFAULT"] },
      issue: { en: "Give to an absent student later", bn: "অনুপস্থিত শিক্ষার্থীকে পরে দেওয়া", desc: "ABSENT_REDELIVER → GIVEN", teacher: true, office: false, flags: [] },
      mark_submitted: { en: "Take submission", bn: "জমা নেওয়া", desc: "Submit pass, mark submitted, chase", teacher: true, office: false, flags: [] },
      check: { en: "Check assignment", bn: "অ্যাসাইনমেন্ট যাচাই করা", desc: "Result, marks, feedback, one-tap outcome", teacher: true, office: false, flags: [] },
      resubmit: { en: "Ask to redo", bn: "আবার জমা দিতে বলা", desc: "CHECKED → RESUBMIT plus a new record", teacher: true, office: false, flags: [] },
      return: { en: "Return checked assignment", bn: "অ্যাসাইনমেন্ট ফেরত দেওয়া", desc: "Return pass", teacher: true, office: false, flags: [] },
      confirm_week: { en: "Confirm the assignment week", bn: "সপ্তাহের অ্যাসাইনমেন্ট চূড়ান্ত করা", desc: "Reconcile against 360 min, trim (trim) minutes, confirm", teacher: true, office: true, flags: [], designation: "class_teacher", waiver: "assignment:settings" },
      // 2027 academic loop (docs/prd-academic-loop-2027.md §4 + §6, D-#1668), declared ahead of AL-7 / AL-8.
      suggest: { en: "Get an assignment suggestion", bn: "অ্যাসাইনমেন্টের প্রস্তাব নেওয়া", desc: "Open the automatic weekly draft; ask for a suggestion or rebuild it; swap, add or remove questions inside the rules (own শাখা × subject, or today's substitute)", teacher: true, office: true, flags: [] },
      accept_swap: { en: "Accept a subject swap", bn: "বিষয় বদলের প্রস্তাব গ্রহণ", desc: "Accept or ignore the week's subject-swap card", teacher: true, office: true, flags: [], designation: "class_teacher" },
      finalise_on_leave: { en: "Finalise for a teacher on leave", bn: "ছুটিতে থাকা শিক্ষকের অ্যাসাইনমেন্ট চূড়ান্ত করা", desc: "Finalise the system's draft when the subject teacher is on approved leave that Wednesday/Thursday (the day's substitute can already)", teacher: false, office: true, flags: [] },
      comment: { en: "Comment on an assignment", bn: "অ্যাসাইনমেন্টে মন্তব্য", desc: "View any draft or finalised week and comment; the subject teacher is told", teacher: false, office: true, flags: [] },
      undo: { en: "Undo my own step", bn: "নিজের ধাপ ফিরিয়ে নেওয়া", desc: "Undo own same-day step", teacher: true, office: false, flags: [] },
      undo_any: { en: "Undo anyone's step", bn: "যেকোনো ধাপ ফিরিয়ে নেওয়া", desc: "Admin revert, any actor, any day", teacher: false, office: true, flags: [] },
      remind: { en: "Guardian chase ladder", bn: "অভিভাবককে রিমাইন্ডার", desc: "Chase list, ladder step, outcome, history, bulk sweep", teacher: false, office: true, flags: [] },
      settings: { en: "Rotation schedule", bn: "রোটেশন সূচি ঠিক করা", desc: "Term anchor, cadence, rotation cells; read schedule / grid / handout board", teacher: false, office: true, flags: [] },
    },
  },
  assignment_gift: {
    group: "teaching_and_trackers",
    en: "Weekly gift",
    bn: "সাপ্তাহিক উপহার",
    actions: {
      view: { en: "View gift report", bn: "উপহারের তালিকা দেখা", desc: "Weekly winners and streaks for a section in scope", teacher: true, office: true, flags: [] },
      view_all: { en: "Whole-school gift report", bn: "সব শাখার উপহারের তালিকা দেখা", desc: "Report with no section", teacher: false, office: true, flags: [] },
      issue: { en: "Mark gift given", bn: "উপহার দেওয়া হয়েছে চিহ্নিত করা", desc: "Tick a handover, undo a mis-tick", teacher: true, office: true, flags: [], designation: "class_teacher" },
    },
  },
  // GH-3 (D-#1522, docs/prd-guardian-help.md section 4): the homework-honesty flag. AL-12 (D-#1676, owner R16):
  // teachers investigate too — `view` / `record` are on for teachers, ROW-SCOPED in the service to the class
  // teacher of the শাখা or the teacher of that subject there; `view_all` (every case) stays Office/Principal.
  homework_integrity: {
    group: "teaching_and_trackers",
    en: "Homework honesty check",
    bn: "হোমওয়ার্ক যাচাই",
    actions: {
      view: { en: "See homework check cases", bn: "হোমওয়ার্ক যাচাইয়ের কেস দেখা", desc: "The cases of your own শাখা (class teacher) or your own subject there (subject teacher): homework marks 20+ points above class-test marks on an objective, with the items behind it; add notes", teacher: true, office: true, flags: [] },
      record: { en: "Record the outcome", bn: "যাচাইয়ের ফলাফল লেখা", desc: "Close a case you can see with what was found (guardian did it / child did it / unclear) and a note", teacher: true, office: true, flags: [] },
      // 2027 academic loop (docs/prd-academic-loop-2027.md §3.4 + §6, D-#1676).
      view_all: { en: "All homework check cases", bn: "সব যাচাইয়ের কেস দেখা", desc: "Every case school-wide", teacher: false, office: true, flags: [] },
      settings: { en: "Homework check settings", bn: "হোমওয়ার্ক যাচাইয়ের সেটিং", desc: "The gap in points that opens a case and the cases in a term that make a child recurring", teacher: false, office: false, flags: ["LOCKED"] },
    },
  },
  // Mark-submission guard (D-#889–#893, docs/prd-mark-submission-guard.md).
  mark_submission: {
    group: "teaching_and_trackers",
    en: "Mark submission",
    bn: "জমার হিসাব",
    actions: {
      alerts: { en: "Unmarked & correction alerts", bn: "জমার হিসাব বাকি ও ভুলের খবর পাওয়া", desc: "09:30 list of unmarked assignments; a same-day correction by a teacher", teacher: false, office: true, flags: [] },
      view_notes: { en: "Everyone's correction notes", bn: "সবার জমার হিসাবের ভুল দেখা", desc: "The নম্বর জমায় ভুল notes in any staff file", teacher: false, office: true, flags: [] },
      view_own: { en: "My reminders & notes", bn: "আমার জমার রিমাইন্ডার ও ভুল", desc: "Own Sunday reminders and own correction notes", teacher: true, office: true, flags: ["SELF"] },
    },
  },
  work_claim: {
    group: "teaching_and_trackers",
    en: "Guardian \"done at home\" claims",
    bn: "অভিভাবকের জানানো",
    actions: {
      view_all: { en: "See the claim queue", bn: "সব অভিভাবকের জানানো দেখা", desc: "School-wide unresolved queue; digest recipient list", teacher: true, office: true, flags: [], designation: "digest_recipient", waiver: "admin_dashboard:view" },
      reject: { en: "Reject a claim", bn: "জানানো নাকচ করা", desc: "Close a claim with a reason the family sees", teacher: true, office: false, flags: [] },
      remind: { en: "Remind the teacher", bn: "শিক্ষককে রিমাইন্ডার পাঠানো", desc: "Re-send the teacher's notification, once a day", teacher: true, office: true, flags: [], designation: "digest_recipient", waiver: "admin_dashboard:view" },
      settings: { en: "Choose digest recipients", bn: "দৈনিক সারসংক্ষেপ কারা পাবেন ঠিক করা", desc: "Replace the 10:30 digest's extra recipients", teacher: false, office: false, flags: ["PRINCIPAL_DEFAULT"] },
      view_own: { en: "My claims", bn: "আমার কাজের জানানো", desc: "Claims on my own work; never refuses (D-#535)", teacher: true, office: true, flags: ["SELF"] },
    },
  },
  set_tracker: {
    group: "teaching_and_trackers",
    en: "Set tracker (legacy)",
    bn: "সেট ট্র্যাকার",
    actions: {
      view: { en: "View tracker sessions", bn: "ট্র্যাকার দেখা", desc: "Session list, a record, summary", teacher: true, office: false, flags: [] },
      view_all: { en: "Any section's sessions", bn: "সব শাখার ট্র্যাকার দেখা", desc: "Read without a grant", teacher: false, office: true, flags: [] },
      enter_results: { en: "Run a tracker session", bn: "ট্র্যাকার চালানো ও এন্ট্রি", desc: "Open, record entries, close", teacher: true, office: false, flags: [] },
      remind: { en: "Build a wa.me nudge", bn: "অভিভাবককে wa.me রিমাইন্ডার", desc: "wa.me link for a non-submitter", teacher: true, office: true, flags: [] },
      edit_all: { en: "Run any section's tracker", bn: "যেকোনো শাখার ট্র্যাকার চালানো", desc: "Act outside own grants", teacher: false, office: false, flags: ["PRINCIPAL_DEFAULT"] },
    },
  },
  class_note: {
    group: "teaching_and_trackers",
    en: "Class notes",
    bn: "ক্লাস নোট",
    actions: {
      view: { en: "See class notes", bn: "ক্লাস নোট দেখা", desc: "A section's notes (row-scoped), own archive, filters, attachments", teacher: true, office: true, flags: [] },
      create: { en: "Write my class note", bn: "নিজের ক্লাসের নোট লেখা", desc: "Publish the note for a period you teach or cover; prompts; upload", teacher: true, office: true, flags: [], designation: "slot_teacher_or_cover" },
      edit: { en: "Correct my class note", bn: "নিজের ক্লাস নোট সংশোধন", desc: "Edit a note you published", teacher: true, office: true, flags: [] },
      view_all: { en: "All teachers' notes", bn: "সব শিক্ষকের ক্লাস নোট দেখা", desc: "Admin list, submission report, school-wide archive", teacher: false, office: true, flags: [] },
      edit_all: { en: "Write/correct any note", bn: "যেকোনো ক্লাস নোট লেখা/সংশোধন", desc: "Publish on any slot; edit any note", teacher: false, office: true, flags: [] },
      delete: { en: "Delete a class note", bn: "ক্লাস নোট মুছে ফেলা", desc: "Remove a note", teacher: false, office: true, flags: [] },
    },
  },
  lesson_progress: {
    group: "teaching_and_trackers",
    en: "Lesson-plan progress",
    bn: "পাঠ পরিকল্পনার অগ্রগতি",
    actions: {
      view: { en: "See lesson-plan progress", bn: "পাঠ পরিকল্পনার অগ্রগতি দেখা", desc: "A শাখা × subject's sessions taught (the routine gives it to you, or you are its class teacher), a student's lessons and presence (LP-2/LP-3, D-#826)", teacher: true, office: true, flags: [] },
      view_all: { en: "Any শাখা + the overview", bn: "সব শাখার অগ্রগতি ও সারসংক্ষেপ", desc: "The school-wide overview (progress, pace, lag behind the parallel শাখা), any শাখা's tracker and any student's lessons", teacher: false, office: true, flags: [] },
      // 2027 academic loop (docs/prd-academic-loop-2027.md §3.3 + §6, D-#1675), declared ahead of AL-11.
      set_targets: { en: "Set term target dates", bn: "মেয়াদের লক্ষ্য তারিখ ঠিক করা", desc: "Save or clear the half-yearly and annual end session and date per class × subject", teacher: false, office: true, flags: [] },
    },
  },
  saturday_revision: {
    group: "teaching_and_trackers",
    en: "Saturday revision (Hifz)",
    bn: "শনিবারের রিভিশন",
    actions: {
      view: { en: "See my groups' revision", bn: "নিজের গ্রুপের রিভিশন দেখা", desc: "Group grid, history, heatmap, coverage, trend, dashboards", teacher: true, office: true, flags: [], designation: "group_lead" },
      view_all: { en: "See all groups", bn: "সব গ্রুপের রিভিশন দেখা", desc: "Unscoped reads; Saturday completeness status", teacher: false, office: true, flags: [] },
      enter_results: { en: "Record revision results", bn: "রিভিশনের ফল লেখা", desc: "Record or edit a Saturday entry — for a group you lead, or a student you are the listener of (D-#1172)", teacher: true, office: true, flags: [], designation: "group_lead/assigned_listener" },
      set_target: { en: "Declare the weekly target", bn: "সাপ্তাহিক রিভিশন লক্ষ্য ঘোষণা", desc: "Set a Hifz level's ranges for a Saturday — the same for every student of the level (D-#1170)", teacher: true, office: true, flags: [], designation: "group_lead", waiver: "saturday_revision:edit_all" },
      assign_listeners: { en: "Assign listeners", bn: "শ্রোতা বরাদ্দ", desc: "Give each Hifz student to the teacher who hears their revision; holds every Saturday until changed (D-#1171)", teacher: false, office: true, flags: [] },
      release: { en: "Release to guardians", bn: "মন্তব্য রিলিজ", desc: "Send every recorded entry of a Saturday to the families at once (D-#1173)", teacher: false, office: true, flags: [] },
      edit_all: { en: "Any group", bn: "যেকোনো গ্রুপের রিভিশন লেখা ও পাঠানো", desc: "Write/send outside own groups", teacher: false, office: true, flags: [] },
      correct: { en: "Correct a sent entry", bn: "পাঠানো রিভিশন সংশোধন", desc: "Change an entry the family already received; they get a correction and the old author a mistake entry (D-#1002)", teacher: true, office: true, flags: [], designation: "group_lead" },
      send: { en: "Send to guardians", bn: "অভিভাবককে রিভিশন পাঠানো", desc: "Send one entry or a group's Saturday (seals it, runs escalation)", teacher: true, office: true, flags: [], designation: "group_lead" },
      remind: { en: "Remind teachers", bn: "বাকি থাকা শিক্ষককে রিমাইন্ডার", desc: "wa.me nudge per teacher of an un-entered group", teacher: false, office: true, flags: [] },
      settings: { en: "Absence escalation limit", bn: "টানা অনুপস্থিতির সীমা ঠিক করা", desc: "Read/set the threshold", teacher: false, office: true, flags: [] },
    },
  },
  vocab_test: {
    group: "teaching_and_trackers",
    en: "Vocabulary test",
    bn: "ভোকাবুলারি টেস্ট",
    actions: {
      view: { en: "See vocab tests & reports", bn: "ভোকাবুলারি টেস্ট ও রিপোর্ট দেখা", desc: "Word bank, tests, results, dashboards, own tester duties", teacher: true, office: false, flags: [] },
      edit: { en: "Edit the word bank", bn: "শব্দভাণ্ডার সংশোধন", desc: "Add, edit, deactivate words for a class level you teach", teacher: true, office: false, flags: [] },
      create: { en: "Build a test", bn: "টেস্ট তৈরি", desc: "Create/update a test, lay positions", teacher: true, office: false, flags: [], designation: "vocab_tester" },
      enter_results: { en: "Mark a test", bn: "টেস্টের ফল লেখা", desc: "Present/absent and mistakes per student", teacher: true, office: false, flags: [], designation: "vocab_tester" },
      edit_all: { en: "Run any section's vocab", bn: "যেকোনো শাখার ভোকাবুলারি চালানো", desc: "Bypass tester/class-level scope", teacher: false, office: false, flags: ["PRINCIPAL_DEFAULT"] },
      assign: { en: "Assign weekly tester", bn: "সাপ্তাহিক টেস্টের দায়িত্ব বরাদ্দ", desc: "Set a tester; history", teacher: false, office: true, flags: [] },
      send: { en: "Send results to guardians", bn: "অভিভাবককে ফল পাঠানো", desc: "Per-test / cumulative guardian messages", teacher: true, office: true, flags: [] },
    },
  },
  class_test: {
    group: "assessment_and_exams",
    en: "Class test",
    bn: "ক্লাস টেস্ট",
    actions: {
      view: { en: "View class tests & marks", bn: "ক্লাস টেস্ট ও নম্বর দেখা", desc: "Tests, roster, marks, report status, analysis, own lists", teacher: true, office: false, flags: [] },
      view_all: { en: "All class tests", bn: "সব ক্লাস টেস্ট দেখা", desc: "Dashboard, school-wide overdue counts, any test unscoped", teacher: false, office: true, flags: [] },
      create: { en: "Request a class test", bn: "ক্লাস টেস্টের প্রিন্ট অনুরোধ", desc: "File a test and its paper into the print queue; number suggestion", teacher: true, office: false, flags: [] },
      register: { en: "Register a test held without printing", bn: "প্রিন্ট ছাড়া ক্লাস টেস্ট নথিভুক্ত করা", desc: "Create an official test directly", teacher: true, office: true, flags: [] },
      edit: { en: "Correct my test's details", bn: "নিজের পরীক্ষার তথ্য সংশোধন", desc: "Total, pass mark, date of own test", teacher: true, office: false, flags: [] },
      edit_all: { en: "Act on any test", bn: "যেকোনো ক্লাস টেস্টে কাজ করা", desc: "Edit any test; register unscoped / on behalf (D-#366); outside own grants", teacher: false, office: true, flags: [] },
      delete: { en: "Retire / restore a test", bn: "ক্লাস টেস্ট বাতিল ও ফিরিয়ে আনা", desc: "Retire a PRINTED test with a reason; restore", teacher: false, office: true, flags: [] },
      enter_results: { en: "Enter marks & submit", bn: "নম্বর এন্ট্রি ও অনুমোদনের জন্য পাঠানো", desc: "Enter/edit marks, submit, recall", teacher: true, office: false, flags: [] },
      publish: { en: "Approve & publish results", bn: "ফলাফল অনুমোদন করে প্রকাশ / ফেরত পাঠানো", desc: "Release to guardians (test or student); send back with a reason", teacher: false, office: true, flags: [] },
      revoke: { en: "Withdraw published results", bn: "প্রকাশিত ফলাফল ফিরিয়ে নেওয়া", desc: "Unpublish a test or one student", teacher: false, office: true, flags: [] },
      remind: { en: "Chase overdue results", bn: "দেরি হওয়া ফলাফলের জন্য রিমাইন্ডার", desc: "Overdue chase list with wa.me", teacher: false, office: true, flags: [] },
      settings: { en: "Result-entry targets", bn: "নম্বর এন্ট্রির লক্ষ্য ঠিক করা", desc: "Set/change/switch off a teacher's backlog target", teacher: false, office: false, flags: ["PRINCIPAL_DEFAULT"] },
    },
  },
  class_test_question: {
    group: "assessment_and_exams",
    en: "Class-test paper requests",
    bn: "ক্লাস টেস্টের প্রশ্নপত্র অনুরোধ",
    actions: {
      create: { en: "Request a question paper", bn: "অফিসের কাছে প্রশ্নপত্র চাওয়া", desc: "File/edit/cancel own request, review the draft, send to print", teacher: true, office: false, flags: [] },
      prepare: { en: "Prepare papers", bn: "প্রশ্নপত্র তৈরি করে শিক্ষকের কাছে পাঠানো", desc: "Whole queue; upload a draft to the requester", teacher: false, office: true, flags: [] },
      delete: { en: "Delete a request", bn: "প্রশ্নপত্র অনুরোধ মুছে ফেলা", desc: "Soft-delete a request", teacher: false, office: true, flags: [] },
    },
  },
  class_test_script: {
    group: "assessment_and_exams",
    en: "Answer scripts (scan & return)",
    bn: "খাতা স্ক্যান ও ফেরত",
    actions: {
      view: { en: "See script stage", bn: "খাতার অবস্থা দেখা", desc: "One test's script stage; open a tagged scan", teacher: true, office: true, flags: [] },
      scan: { en: "Receive, scan & tag", bn: "খাতা গ্রহণ, স্ক্যান ও শিক্ষার্থী অনুযায়ী যুক্ত করা", desc: "Desk: receive/undo, pages, missing, waive; acts on any test's scripts; exam papers: scan and hold back", teacher: false, office: true, flags: [] },
      publish: { en: "Publish scans to guardians", bn: "খাতার ছবি অভিভাবকদের কাছে প্রকাশ", desc: "Release or withdraw scans", teacher: false, office: true, flags: [] },
      hand_back: { en: "Hand scripts back", bn: "খাতা শিক্ষকের হাতে ফেরত দেওয়া", desc: "Office gives papers back for return in class", teacher: false, office: true, flags: [] },
      return: { en: "Mark returned to students", bn: "শিক্ষার্থীদের খাতা ফেরত দেওয়া হয়েছে", desc: "Own script tasks; mark returned (own test; `scan` holders any)", teacher: true, office: false, flags: [] },
    },
  },
  question_sets: {
    group: "assessment_and_exams",
    en: "Question sets",
    bn: "প্রশ্ন সেট",
    actions: {
      view: { en: "View sets", bn: "প্রশ্ন সেট দেখা", desc: "Sets, recent sets, where a question was used", teacher: true, office: false, flags: [] },
      view_all: { en: "Any section's sets", bn: "সব শাখার প্রশ্ন সেট দেখা", desc: "Read without a grant", teacher: false, office: true, flags: [] },
      create: { en: "Build sets", bn: "প্রশ্ন সেট তৈরি করা", desc: "Create, add/remove questions, rename, finalise", teacher: true, office: false, flags: [] },
      export: { en: "Set PDF", bn: "সেটের পিডিএফ নামানো", desc: "Student copy or answer key (Office: print-queued sets via printing)", teacher: true, office: false, flags: [] },
      edit_all: { en: "Build in any section", bn: "যেকোনো শাখার সেট তৈরি", desc: "Act outside own grants", teacher: false, office: false, flags: ["PRINCIPAL_DEFAULT"] },
    },
  },
  mastery: {
    group: "assessment_and_exams",
    en: "Learning mastery",
    bn: "শিখন-দক্ষতা",
    actions: {
      view: { en: "View catalogue, marks, tags, policy", bn: "শিখনফল তালিকা, নম্বর, ট্যাগ ও পলিসি দেখা", desc: "Read the outcome catalogue, question-type marks, tags, policy and the switch (later: diagnosis views, row-scoped for teachers)", teacher: true, office: true, flags: [] },
      settings: { en: "Manage the catalogue & policy", bn: "শিখনফল তালিকা ও পলিসি ঠিক করা", desc: "Import (preview/apply) and lock a catalogue, edit outcomes, question-type marks, tags, policy, the year × class × subject switch", teacher: false, office: false, flags: [] },
      delete: { en: "Retire an outcome", bn: "শিখনফল অবসরে দেওয়া", desc: "LOCKED → RETIRED; a draft is removed", teacher: false, office: false, flags: [] },
      enter_results: { en: "Enter per-question results", bn: "প্রশ্নভিত্তিক নম্বর তোলা", desc: "Exceptions-only entry, re-work, tags, rubric (M-2), routine-held class × subject", teacher: true, office: false, flags: [] },
      create: { en: "Build homework sheets & assignments", bn: "বাড়ির কাজ ও অ্যাসাইনমেন্ট তৈরি", desc: "Work sheets, the weekly tailored assignment and its layout (M-2/M-4), routine-held class × subject", teacher: true, office: false, flags: [] },
      approve: { en: "Approve extra classes", bn: "অতিরিক্ত ক্লাস অনুমোদন", desc: "Approve a section-trigger proposal, pick slot/teacher, close the action (M-5). Selected Office staff by per-person grant (D-#786)", teacher: false, office: false, flags: [] },
      edit_all: { en: "Work in any শাখা", bn: "যেকোনো শাখার শিখন-দক্ষতার কাজ", desc: "Build sheets, enter and read results for a class × subject the routine does not give you (M-2)", teacher: false, office: false, flags: ["PRINCIPAL_DEFAULT"] },
      // Objective tree (prd-objective-tree §9, D-#924): the assigned reviewer of a drafted list.
      // Per-person grant (Mahzabin); assigning a round and locking stay on `settings`.
      review: { en: "Review the objective list", bn: "শিখনফল তালিকা পর্যালোচনা", desc: "Review an assigned draft: accept, edit, split, merge, reject, add, comment, submit", teacher: false, office: false, flags: [] },
    },
  },
  exam_syllabus: {
    group: "assessment_and_exams",
    en: "Exam syllabus",
    bn: "পরীক্ষার সিলেবাস",
    actions: {
      view: { en: "View syllabus", bn: "সিলেবাস দেখা", desc: "Published syllabuses, exam list, class PDF", teacher: true, office: true, flags: [] },
      view_all: { en: "Syllabus board & drafts", bn: "সব শ্রেণির সিলেবাস বোর্ড ও খসড়া দেখা", desc: "Coverage board, level board, unpublished rows", teacher: false, office: true, flags: [] },
      settings: { en: "Set up exams", bn: "পরীক্ষা তৈরি ও তারিখ ঠিক করা", desc: "Create an exam, edit name and dates", teacher: false, office: true, flags: [] },
      edit: { en: "Write syllabus", bn: "সিলেবাস লেখা ও অনুমোদনে পাঠানো", desc: "Write/edit, class footer, approver, submit, reassign, send back at PRINCIPAL_REVIEW", teacher: false, office: true, flags: [] },
      publish: { en: "Publish syllabus", bn: "সিলেবাস প্রকাশ করা", desc: "PRINCIPAL_REVIEW → PUBLISHED; approve when the routine names nobody", teacher: false, office: false, flags: ["PRINCIPAL_DEFAULT"] },
    },
  },
  // Exam routine (D-#883): the date-by-date routine, read in the syllabus section.
  exam_routine: {
    group: "assessment_and_exams",
    en: "Exam routine",
    bn: "পরীক্ষার রুটিন",
    actions: {
      view: { en: "View the exam routine", bn: "পরীক্ষার রুটিন দেখা", desc: "Every class's published routine and the Quran exam days", teacher: true, office: true, flags: [] },
      manage: { en: "Write the exam routine", bn: "পরীক্ষার রুটিন তৈরি ও সম্পাদনা", desc: "Dates, subjects, oral/written and times per class; drafts before publishing", teacher: false, office: true, flags: [] },
      publish: { en: "Publish the exam routine", bn: "পরীক্ষার রুটিন প্রকাশ করা", desc: "Teachers and guardians see the routine", teacher: false, office: true, flags: [] },
    },
  },
  // Exam cycle EX-1..EX-9 (docs/prd-exams.md, D-#375–#382; ported onto dev 2026-11-11):
  // papers, duties, checker marks, independent recheck, tabulation, report cards and the
  // submit → approve → publish loop. Creating the exam row itself stays exam_syllabus:settings.
  exam_results: {
    group: "assessment_and_exams",
    en: "Exam marks & report cards",
    bn: "পরীক্ষার নম্বর ও রিপোর্ট কার্ড",
    actions: {
      view: { en: "View exam marks & report cards", bn: "পরীক্ষার নম্বর ও রিপোর্ট কার্ড দেখা", desc: "Exam workspace, papers, duties, marks, report cards and their PDF", teacher: true, office: true, flags: [] },
      settings: { en: "Set up exam papers", bn: "বিষয়পত্রের অংশ ও পূর্ণমান ঠিক করা", desc: "Per-paper CT/Adab/Final split, script full marks, exam stage", teacher: false, office: true, flags: [] },
      assign: { en: "Assign exam duties", bn: "পরীক্ষার দায়িত্ব বণ্টন", desc: "Put an invigilator, checker, rechecker or tabulator on a paper; remove one", teacher: false, office: true, flags: [] },
      supervise: { en: "Watch exam checking", bn: "খাতা দেখা ও নম্বর তদারকি দেখা", desc: "Read-only খাতা দেখা ও নম্বর area: who holds which scripts, days held, late bundles, checks and mismatches — no give out, remind, take back or decide", teacher: false, office: false, flags: [] },
      enter_marks: { en: "Mark an assigned paper", bn: "দায়িত্বপ্রাপ্ত বিষয়পত্রে নম্বর দেওয়া", desc: "Checker marks and CT pull, independent recheck, settle a difference, tabulate — only on a paper the person is on duty for", teacher: true, office: false, flags: [] },
      edit_all: { en: "Work on any paper", bn: "যেকোনো বিষয়পত্রের নম্বরে কাজ করা", desc: "Enter, recheck, settle or tabulate marks on a paper without a duty", teacher: false, office: true, flags: [] },
      reopen: { en: "Re-open a tabulated paper", bn: "সংকলিত বিষয়পত্র আবার খোলা", desc: "Unlock a tabulated paper with a reason", teacher: false, office: true, flags: [] },
      comment: { en: "Write the school comment", bn: "রিপোর্ট কার্ডে স্কুলের মন্তব্য লেখা", desc: "The Comment from School line on a student's card", teacher: false, office: true, flags: [] },
      submit: { en: "Send results for approval", bn: "ফলাফল অনুমোদনে পাঠানো", desc: "Submit the card set once every paper is tabulated", teacher: true, office: true, flags: [] },
      publish: { en: "Approve & publish results", bn: "ফলাফল অনুমোদন ও প্রকাশ", desc: "Approve and publish, send back with a reason, unpublish; show scanned papers to guardians, stop showing, hold one", teacher: false, office: false, flags: [] },
    },
  },
  // The two-signature script custody chain (EX-6..EX-8, D-#382).
  exam_custody: {
    group: "assessment_and_exams",
    en: "Exam script custody",
    bn: "খাতা ও প্রশ্নের হস্তান্তর",
    actions: {
      view: { en: "View the custody chain", bn: "খাতা ও প্রশ্নের হস্তান্তর দেখা", desc: "Handover log, per-paper balance, exceptions", teacher: true, office: true, flags: [] },
      hand_over: { en: "Record a handover", bn: "খাতা বা প্রশ্ন হস্তান্তর নথিভুক্ত করা", desc: "Record what was handed to whom with a count; cancel own unacknowledged handover", teacher: true, office: true, flags: [] },
      acknowledge: { en: "Acknowledge a handover", bn: "হস্তান্তর গ্রহণ স্বীকার করা", desc: "Confirm or dispute the count of a handover addressed to me", teacher: true, office: true, flags: [] },
      papers_out: { en: "Record question papers handed out", bn: "পরীক্ষা কক্ষে প্রশ্নপত্র বিতরণ লেখা", desc: "Exam centre: how many question papers were handed out in a room and when — the room's own invigilator, or the Office for any room", teacher: true, office: true, flags: [] },
    },
  },
  // Exam paper bank (D-#1030–#1034, docs/prd-exam-paper-bank.md): another branch's past papers to
  // read, and this branch's draft papers reviewed item by item by an assigned reviewer.
  exam_papers: {
    group: "assessment_and_exams",
    en: "Exam paper bank",
    bn: "প্রশ্নপত্র ভান্ডার",
    actions: {
      view_reference: { en: "Read other branches' papers", bn: "মোহাম্মদপুরের প্রশ্নপত্র দেখা", desc: "Mohammadpur half-yearly and annual papers, page by page, and the original file", teacher: false, office: true, flags: [] },
      manage_reference: { en: "Upload other branches' papers", bn: "মোহাম্মদপুরের প্রশ্নপত্র আপলোড ও সম্পাদনা", desc: "Upload a paper (PDF + original file), fix its class/subject/term, delete", teacher: false, office: true, flags: [] },
      view: { en: "See draft papers", bn: "খসড়া প্রশ্নপত্র দেখা", desc: "Every draft paper, its review progress and every suggestion (read only)", teacher: false, office: true, flags: [] },
      manage: { en: "Manage draft papers", bn: "খসড়া প্রশ্নপত্র পরিচালনা", desc: "Import drafts, assign the reviewer, accept or reject suggestions, mark a paper final", teacher: false, office: false, flags: ["PRINCIPAL_DEFAULT"] },
      review: { en: "Review a paper given to me", bn: "আমাকে দেওয়া প্রশ্নপত্র রিভিউ করা", desc: "Confirm each item matches the syllabus; suggest an edit, a deletion or a new question", teacher: true, office: true, flags: ["SELF"] },
    },
  },
  // Review supervision (RS-1, .claude/plans/review-supervision.md): the owner (and, by a per-person
  // grant, the deputy) watch the teacher review program and move work between reviewers.
  review_program: {
    group: "content_and_books",
    en: "Review supervision",
    bn: "পর্যালোচনা তদারকি",
    actions: {
      supervise: { en: "Watch the review program", bn: "পর্যালোচনা তদারকি দেখা", desc: "Batches, per-reviewer progress and the task list (read only)", teacher: false, office: false, flags: ["PRINCIPAL_DEFAULT"] },
      manage: { en: "Manage the review program", bn: "পর্যালোচনা কাজ সরানো ও যোগ করা", desc: "Create a program, adopt open rounds into tasks, move/cancel/add a task, change a due date", teacher: false, office: false, flags: ["PRINCIPAL_DEFAULT"] },
    },
  },
  // Review daily statistics (owner 22 Nov 2026, D-#1680): per-day counts of first review verdicts.
  review_stats: {
    group: "content_and_books",
    en: "Review statistics",
    bn: "পর্যালোচনার হিসাব",
    actions: {
      view_own: { en: "My review statistics", bn: "আমার পর্যালোচনার হিসাব", desc: "My own chapter plans, session plans and questions reviewed each day, with the change from the day before; the 8:30 pm notice", teacher: true, office: false, flags: [] },
      view_all: { en: "Everyone's review statistics", bn: "সবার পর্যালোচনার হিসাব", desc: "The same day-by-day numbers for the whole team or for any one reviewer", teacher: false, office: true, flags: [] },
    },
  },
  scholarship_practice: {
    group: "assessment_and_exams",
    en: "Scholarship practice",
    bn: "বৃত্তি অনুশীলন",
    actions: {
      view: { en: "Results & weak topics", bn: "অনুশীলনের ফল ও দুর্বলতা দেখা", desc: "Papers, analysis, topics, candidates, Excel export", teacher: true, office: true, flags: [] },
      create: { en: "Declare a practice paper", bn: "অনুশীলন প্রশ্নপত্র ঘোষণা করা", desc: "Declare a paper and items; live item check", teacher: true, office: true, flags: [] },
      enter_results: { en: "Enter marks", bn: "নম্বর তোলা", desc: "Per-item marks and absent status", teacher: true, office: true, flags: [] },
      settings: { en: "Topic catalogue", bn: "টপিক তালিকা ঠিক করা", desc: "Add or edit topics", teacher: true, office: true, flags: [] },
      delete: { en: "Retire a topic", bn: "টপিক বাদ দেওয়া", desc: "Retire a topic", teacher: false, office: true, flags: [] },
      select_candidates: { en: "Choose exam candidates", bn: "বৃত্তি পরীক্ষার্থী বাছাই করা", desc: "Enter or withdraw a child", teacher: false, office: true, flags: [] },
      edit_all: { en: "Work on every section", bn: "যেকোনো শাখার অনুশীলন সামলানো", desc: "Skip the routine class × subject check", teacher: false, office: true, flags: [] },
    },
  },
  // Quran oral exam (D-#873, docs/prd-quran-exam.md).
  quran_exam: {
    group: "assessment_and_exams",
    en: "Quran exam",
    bn: "কুরআন পরীক্ষা",
    actions: {
      view: { en: "Exam schedule & progress", bn: "কুরআন পরীক্ষার সূচি ও অগ্রগতি দেখা", desc: "Every sitting, examiner and mark; pending marks by examiner", teacher: false, office: true, flags: [] },
      manage: { en: "Plan sittings & examiners", bn: "কুরআন পরীক্ষার সূচি ও পরীক্ষক ঠিক করা", desc: "Papers, sittings, move a student, add or remove an examiner, make-up", teacher: false, office: true, flags: [] },
      publish: { en: "Publish the schedule", bn: "কুরআন পরীক্ষার সূচি প্রকাশ করা", desc: "Teachers and guardians see the sittings; guardian pop-ups start", teacher: false, office: true, flags: [] },
      examine: { en: "Examine own students", bn: "নিজের শিক্ষার্থীর পরীক্ষা নেওয়া ও নম্বর দেওয়া", desc: "Own sittings only: present/absent and marks", teacher: true, office: false, flags: ["SELF"] },
      edit_all: { en: "Enter any mark", bn: "যেকোনো শিক্ষার্থীর নম্বর দেওয়া ও ঠিক করা", desc: "Enter or correct marks on any sitting", teacher: false, office: true, flags: [] },
      lock: { en: "Lock marks", bn: "কুরআন পরীক্ষার নম্বর লক করা", desc: "Lock or unlock all marks of the exam", teacher: false, office: true, flags: [] },
      remind: { en: "Remind examiners", bn: "পরীক্ষককে নম্বরের রিমাইন্ডার পাঠানো", desc: "Pending-marks reminder as a staff pop-up", teacher: false, office: true, flags: [] },
    },
  },
  // Nursery & KG oral exam (viva) — one paper per ORAL routine slot (D-#1080, docs/prd-viva.md).
  viva: {
    group: "assessment_and_exams",
    en: "Oral exam (viva)",
    bn: "মৌখিক পরীক্ষা",
    actions: {
      view: { en: "Oral exam progress & marks", bn: "মৌখিক পরীক্ষার অগ্রগতি ও নম্বর দেখা", desc: "Every oral paper, examiner and mark; live progress; results", teacher: false, office: true, flags: [] },
      manage: { en: "Oral papers & examiners", bn: "মৌখিক প্রশ্নপত্র ও পরীক্ষক ঠিক করা", desc: "Questions and marks of each oral paper; who examines which child", teacher: false, office: true, flags: [] },
      examine: { en: "Examine own children", bn: "নিজের ভাগের শিশুর মৌখিক নম্বর দেওয়া", desc: "Own children only: tap marks per question, mark absent", teacher: true, office: false, flags: ["SELF"] },
      edit_all: { en: "Enter any oral mark", bn: "যেকোনো শিশুর মৌখিক নম্বর দেওয়া ও ঠিক করা", desc: "Enter or correct any child's oral marks", teacher: false, office: true, flags: [] },
      lock: { en: "Lock oral marks", bn: "মৌখিক নম্বর লক করা", desc: "Lock or unlock one oral paper's marks", teacher: false, office: true, flags: [] },
    },
  },
  students: {
    group: "students_and_families",
    en: "Students",
    bn: "শিক্ষার্থী",
    actions: {
      view_all: { en: "Whole-school student list", bn: "সব শিক্ষার্থীর তালিকা দেখা", desc: "Student directory (class, section, groups, guardian phones)", teacher: false, office: true, flags: [] },
      directory: { en: "See the student list", bn: "শিক্ষার্থী তালিকা দেখা (সব শ্রেণি)", desc: "Basic facts of every active student (name, ID, class, section, boy/girl, class teacher, Quran and Arabic group); no phone, guardian, fee or marks; read only", teacher: true, office: true, flags: [] },
      create: { en: "Add a student", bn: "নতুন শিক্ষার্থী যোগ করা", desc: "Add to a class/section", teacher: false, office: true, flags: [] },
      edit: { en: "Edit student details", bn: "শিক্ষার্থীর তথ্য ঠিক করা", desc: "Set/clear roll number; set the Bangla name (AI-4)", teacher: false, office: true, flags: [] },
    },
  },
  guardians: {
    group: "students_and_families",
    en: "Guardians",
    bn: "অভিভাবক",
    actions: {
      view_all: { en: "See all guardians", bn: "সব অভিভাবকের তালিকা দেখা", desc: "Guardian directory", teacher: false, office: true, flags: [] },
      create: { en: "Add a guardian", bn: "নতুন অভিভাবক যোগ করা", desc: "Create a guardian account", teacher: false, office: true, flags: [] },
      link: { en: "Link/unlink a child", bn: "শিক্ষার্থীর সাথে অভিভাবক যুক্ত/বিচ্ছিন্ন করা", desc: "Add/deactivate a guardian↔student link", teacher: false, office: true, flags: [] },
      reset_password: { en: "Guardian logins", bn: "অভিভাবকের লগইন তৈরি ও পাসওয়ার্ড রিসেট", desc: "Provision or reset a family's phone login", teacher: false, office: true, flags: [] },
    },
  },
  student_profile: {
    group: "students_and_families",
    en: "Student profile",
    bn: "শিক্ষার্থী প্রোফাইল",
    actions: {
      view: { en: "Open a profile", bn: "শিক্ষার্থীর প্রোফাইল দেখা", desc: "Header, homework, assignment, class test, attendance, comments panels; whole picture", teacher: true, office: true, flags: [] },
      view_all: { en: "Any student's profile", bn: "সব শিক্ষার্থীর প্রোফাইল দেখা", desc: "Profile with no row limit", teacher: false, office: true, flags: [] },
      export: { en: "Profile PDF", bn: "প্রোফাইল PDF ডাউনলোড", desc: "Print the profile sheet", teacher: true, office: true, flags: [] },
    },
  },
  // Student support profile (docs/prd-child-support-profile.md §8.1, D-#1547/#1548). Office can
  // never hold view/report: every resolver also refuses an OFFICE or GUARDIAN caller whatever is
  // stored (a role check that protects a target — ROLE_CHECK_BASELINE). view_all/approve/process/
  // manage are LOCKED (owner O-1/O-5 made structural).
  support_profile: {
    group: "students_and_families",
    en: "Student support profile",
    bn: "শিক্ষার্থী সহায়তা প্রোফাইল",
    actions: {
      view: { en: "View a support profile", bn: "সহায়তা প্রোফাইল দেখা", desc: "The card and the full profile of a child the holder teaches now (class teacher, teaching, Quran/Arabic, cover on the cover day)", teacher: true, office: false, flags: [] },
      report: { en: "Write a support report", bn: "সহায়তা রিপোর্ট লেখা", desc: "Write, save, edit and withdraw own reports on a child the holder teaches now; answer the comment prompt; raise a safeguarding concern", teacher: true, office: false, flags: [] },
      view_all: { en: "Any child's support profile", bn: "সব সহায়তা প্রোফাইল দেখা", desc: "Any child's profile, history, reports and readers list", teacher: false, office: false, flags: ["LOCKED"] },
      approve: { en: "Approve reports, publish profiles", bn: "রিপোর্ট অনুমোদন ও প্রোফাইল প্রকাশ", desc: "The review queue; approve / edit / return / not used (also directly on a waiting report); publish or discard versions", teacher: false, office: false, flags: ["LOCKED"] },
      process: { en: "Run batches, packs and results", bn: "ব্যাচ চালানো, প্যাক নামানো ও ফলাফল আপলোড", desc: "Make a batch, download the de-identified analysis pack, upload and apply a result, run the evaluation pack, set the mode", teacher: false, office: false, flags: ["LOCKED"] },
      manage: { en: "Open/close profiles and settings", bn: "প্রোফাইল খোলা/বন্ধ ও নিয়ম", desc: "Open, close, reopen profiles; switch the feature on; review dates, strategies, goals", teacher: false, office: false, flags: ["LOCKED"] },
    },
  },
  // Safeguarding referral (§16.5, D-#1564): the smallest possible route out of the support profile.
  safeguarding: {
    group: "students_and_families",
    en: "Safeguarding",
    bn: "শিশু সুরক্ষা",
    actions: {
      receive: { en: "Receive safeguarding referrals", bn: "শিশু সুরক্ষা বিষয় গ্রহণ", desc: "Read referrals, mark seen, add one note, mark handled outside the app", teacher: false, office: false, flags: ["LOCKED"] },
    },
  },
  student_comments: {
    group: "students_and_families",
    en: "Daily comments",
    bn: "দৈনিক মন্তব্য",
    actions: {
      create: { en: "Write a daily comment", bn: "দৈনিক মন্তব্য লেখা", desc: "Comment on any student; edit own undelivered; own list", teacher: true, office: false, flags: [] },
      view: { en: "See a section's comments", bn: "শাখার মন্তব্য দেখা", desc: "section list, a student's timeline, within read scope", teacher: true, office: true, flags: [] },
      view_all: { en: "Every section's comments", bn: "সব শাখার মন্তব্য দেখা", desc: "Unscoped read", teacher: false, office: true, flags: [] },
      review: { en: "Review before sending", bn: "পাঠানোর আগে মন্তব্য পর্যালোচনা", desc: "Inbox + badge, edit any undelivered, remove files, discard", teacher: false, office: true, flags: [] },
      send: { en: "Send to the guardian", bn: "অভিভাবকের কাছে পাঠানো", desc: "Deliver (seal, wa.me, notification)", teacher: false, office: true, flags: [] },
      read_status: { en: "See if the family read it", bn: "অভিভাবক পড়েছেন কি না দেখা", desc: "\"পড়েছি\" status on each sent comment; the not-read-yet list with the family phone (D-#886)", teacher: false, office: true, flags: [] },
    },
  },
  parents_meeting: {
    group: "students_and_families",
    en: "Parents' meeting",
    bn: "অভিভাবক সভা",
    actions: {
      view: { en: "See meetings", bn: "অভিভাবক সভা দেখা", desc: "Meetings, slots, attendance totals, comment progress, any note screen", teacher: false, office: true, flags: [] },
      create: { en: "Set up a meeting", bn: "সভা তৈরি ও সময়সূচি সাজানো", desc: "Create, generate slots, reorder, On-Call, breaks", teacher: false, office: true, flags: [] },
      send: { en: "Send the timetable", bn: "পরিবারকে সময়সূচি পাঠানো", desc: "Dispatch per-family timing notices", teacher: false, office: true, flags: [] },
      mark_attendance: { en: "Mark meeting attendance", bn: "সভায় উপস্থিতি দেওয়া", desc: "Present/absent + remark per slot", teacher: false, office: true, flags: [] },
      assign: { en: "Run comment collection", bn: "মন্তব্য সংগ্রহ চালানো", desc: "Open collection, rebuild roster, skip a subject, remind a teacher", teacher: false, office: true, flags: [] },
      review: { en: "Write the final comment", bn: "চূড়ান্ত মন্তব্য লেখা", desc: "Final word per child; final queue", teacher: false, office: true, flags: [] },
      write_notes: { en: "Write my meeting notes", bn: "সভার মন্তব্য লেখা (শিক্ষক)", desc: "Subject note; class teacher summary; Today cards", teacher: true, office: false, flags: [], designation: "row_teacher/class_teacher" },
      view_brief: { en: "Brief & comparison", bn: "সভার সারসংক্ষেপ ও তুলনা দেখা", desc: "Per-child brief + PDF, timeline, comparison", teacher: true, office: true, flags: [], designation: "class_teacher", waiver: "parents_meeting:view" },
      approve_change: { en: "Approve a time change", bn: "সময় পরিবর্তনের অনুরোধ অনুমোদন", desc: "Approve (swap two families) or decline a guardian's slot-change request", teacher: false, office: false, flags: ["PRINCIPAL_DEFAULT"] },
    },
  },
  monthly_report: {
    group: "students_and_families",
    en: "Monthly progress report",
    bn: "মাসিক অগ্রগতি রিপোর্ট",
    actions: {
      view: { en: "See monthly reports", bn: "মাসিক রিপোর্ট দেখা", desc: "A section's reports and PDF in scope (narrowed to own subjects)", teacher: true, office: true, flags: [] },
      view_all: { en: "Whole school's month", bn: "সব শাখার মাসিক অবস্থা দেখা", desc: "Any section; roll-ups; pending work; chase messages; fee block", teacher: false, office: true, flags: [] },
      create: { en: "Build reports & drafts", bn: "রিপোর্ট তৈরি ও খসড়া মন্তব্য", desc: "Compute a section's month; draft the guardian paragraph", teacher: false, office: true, flags: [] },
      export: { en: "Export / import comment work", bn: "মন্তব্যের ফাইল নামানো ও ফেরত দেওয়া", desc: "Comment-writing file; paste the envelope back", teacher: false, office: true, flags: [] },
      review: { en: "Approve the paragraph", bn: "মন্তব্য অনুমোদন", desc: "Accept or edit the guardian paragraph", teacher: true, office: true, flags: [], designation: "class_teacher/whole_section_supervisor" },
      release: { en: "Release to the family", bn: "পরিবারের কাছে প্রকাশ", desc: "Release one or a batch", teacher: false, office: true, flags: [] },
      override: { en: "Override a block", bn: "বাধা উপেক্ষা করে প্রকাশ", desc: "Release a coverage-blocked or hard-locked report with a reason", teacher: false, office: false, flags: ["PRINCIPAL_DEFAULT"] },
      revoke: { en: "Withdraw a released report", bn: "প্রকাশিত রিপোর্ট প্রত্যাহার", desc: "Revoke one report or a bulk batch", teacher: false, office: false, flags: ["PRINCIPAL_DEFAULT"] },
      settings: { en: "Report thresholds", bn: "রিপোর্টের সীমা ও নিয়ম", desc: "Change thresholds, coverage gate, calendar, fee/class-best display", teacher: false, office: false, flags: ["PRINCIPAL_DEFAULT"] },
    },
  },
  improvement_plan: {
    group: "students_and_families",
    en: "Student progress & improvement",
    bn: "শিক্ষার্থীর অগ্রগতি ও উন্নতির কাজ",
    actions: {
      view_all: { en: "Progress board", bn: "শিক্ষার্থীর অগ্রগতি বোর্ড দেখা", desc: "School tiles, section board, one student, actions, day tasks, a leave's tasks", teacher: false, office: true, flags: [] },
      create: { en: "Start an action", bn: "নতুন উন্নতির কাজ শুরু", desc: "Create for a student or a section; prefill", teacher: false, office: true, flags: [] },
      edit: { en: "Stop or extend", bn: "উন্নতির কাজ বন্ধ / বাড়ানো", desc: "Stop with a reason; extend", teacher: false, office: true, flags: [] },
      assign: { en: "Assign a day's task", bn: "দিনের কাজ বরাদ্দ", desc: "Who does the teacher task on a leave day", teacher: false, office: true, flags: [] },
      edit_all: { en: "Mark for a teacher", bn: "শিক্ষকের পক্ষে চিহ্ন দেওয়া", desc: "Tick/untick a teacher task for a past day with a reason", teacher: false, office: true, flags: [] },
      tick: { en: "Tick my task", bn: "নিজের কাজ সম্পন্ন চিহ্নিত", desc: "Own/cover task today; own tasks list", teacher: true, office: true, flags: ["SELF"] },
    },
  },
  attendance: {
    group: "attendance_and_routine",
    en: "Student attendance",
    bn: "শিক্ষার্থীর উপস্থিতি",
    actions: {
      mark: { en: "Take attendance", bn: "উপস্থিতি নেওয়া (দায়িত্ব পেলে)", desc: "Mark today's absentees for a unit you mark today", teacher: true, office: false, flags: [], designation: "marker_of_the_day" },
      view: { en: "My section's attendance", bn: "নিজের শাখার উপস্থিতি দেখা", desc: "Day, absentees, history, without-leave, leave list, own brief", teacher: true, office: true, flags: [], designation: "class_teacher" },
      view_all: { en: "Whole-school attendance", bn: "সব শাখার উপস্থিতি ও প্রতিবেদন দেখা", desc: "Absentee report, unmarked, rankings, class presence", teacher: false, office: true, flags: [] },
      edit: { en: "Fix a past day", bn: "আগের দিনের উপস্থিতি সংশোধন", desc: "Mark/amend any unit on any date", teacher: false, office: true, flags: [] },
      assign: { en: "Assign attendance duty", bn: "উপস্থিতির দায়িত্ব বরাদ্দ", desc: "Override the marker for a date range; revoke", teacher: false, office: true, flags: [] },
      record_leave: { en: "Record a student's leave", bn: "শিক্ষার্থীর ছুটির আবেদন লেখা", desc: "Record on the guardian's behalf", teacher: false, office: true, flags: [] },
      remind: { en: "Remind guardian", bn: "অনুপস্থিতির জন্য অভিভাবককে রিমাইন্ডার", desc: "wa.me chase link", teacher: false, office: true, flags: [] },
    },
  },
  staff_attendance: {
    group: "attendance_and_routine",
    en: "Staff attendance",
    bn: "শিক্ষক-কর্মীর উপস্থিতি",
    actions: {
      upload: { en: "Upload the Excel", bn: "শিক্ষক-কর্মীদের উপস্থিতির এক্সেল আপলোড", desc: "Preview and commit; past uploads", teacher: false, office: true, flags: [] },
      view_all: { en: "All staff attendance", bn: "সব শিক্ষক-কর্মীর উপস্থিতি দেখা", desc: "Day roster, summary, ranking; staff hub tab + lateness preview", teacher: false, office: true, flags: [] },
      view_own: { en: "My attendance", bn: "আমার উপস্থিতি", desc: "Own biometric days", teacher: true, office: true, flags: ["SELF"] },
    },
  },
  routine: {
    group: "attendance_and_routine",
    en: "Routine & calendar",
    bn: "রুটিন ও ক্যালেন্ডার",
    actions: {
      view: { en: "See the routine", bn: "রুটিন দেখা", desc: "Routines, groups, rooms, grids, holidays, covers, bell, own load, free/busy", teacher: true, office: true, flags: [] },
      view_all: { en: "Board, master grid, all loads", bn: "আজকের ক্লাস বোর্ড, সম্পূর্ণ গ্রিড ও সব শিক্ষকের লোড দেখা", desc: "Live board, master grid, every teacher's load", teacher: false, office: true, flags: [] },
      edit: { en: "Build the routine", bn: "রুটিন তৈরি ও পরিবর্তন", desc: "Create/update/retire slots; reassign a subject's routine teacher", teacher: false, office: true, flags: [] },
      edit_calendar: { en: "Holidays & windows", bn: "ছুটির দিন ও সময়সূচি ঠিক করা", desc: "Holiday exceptions; schedule windows", teacher: false, office: true, flags: [] },
      settings: { en: "Rooms, periods, groups, bell", bn: "রুম, পিরিয়ড, গ্রুপ ও ঘণ্টার দায়িত্ব ঠিক করা", desc: "Rooms, period grids, subject groups and members, bell duty; the class note lesson-plan question switch (D-#952)", teacher: false, office: true, flags: [] },
    },
  },
  cover: {
    group: "attendance_and_routine",
    en: "Cover classes",
    bn: "বদলি ক্লাস",
    actions: {
      view_all: { en: "Uncovered classes", bn: "কভার লাগবে এমন ক্লাস দেখা", desc: "Needs-cover inbox; any leave's cover slots", teacher: false, office: true, flags: [] },
      approve: { en: "Approve leave cover", bn: "বদলি শিক্ষক ঠিক করা", desc: "Approve/reject/direct-assign leave cover (mints a 1-day proxy); propose on another's leave", teacher: false, office: true, flags: [] },
      assign: { en: "Assign a slot cover", bn: "কভার শিক্ষক বরাদ্দ", desc: "Assign or cancel a routine slot cover", teacher: false, office: true, flags: [] },
      assign_proxy: { en: "Grant a proxy (cover) scope", bn: "বদলি শিক্ষককে (প্রক্সি) দায়িত্ব দেওয়া", desc: "Assign/extend/revoke a proxy write ScopeGrant; list them", teacher: false, office: false, flags: ["ESCALATION"] },
      propose: { en: "Propose my cover", bn: "নিজের ছুটিতে বদলি প্রস্তাব", desc: "Propose a cover teacher on own leave; own leave's slots", teacher: true, office: true, flags: ["SELF"] },
    },
  },
  staff_records: {
    group: "staff_and_hr",
    en: "Staff records",
    bn: "কর্মীর তথ্য",
    actions: {
      view: { en: "See staff records", bn: "কর্মীদের তথ্য দেখা", desc: "Staff list and hub profile (without NID, bank and salary)", teacher: false, office: true, flags: [] },
      view_sensitive: { en: "See NID and bank details", bn: "কর্মীর এনআইডি ও ব্যাংকের তথ্য দেখা", desc: "NID and bank-account fields on the staff record (field gate)", teacher: false, office: true, flags: [] },
      create: { en: "Add staff", bn: "নতুন কর্মী যোগ করা", desc: "Create a record (pay excluded)", teacher: false, office: true, flags: [] },
      edit: { en: "Edit a record", bn: "কর্মীর তথ্য সংশোধন", desc: "Bio, contact, bank account", teacher: false, office: true, flags: [] },
      confirm: { en: "Confirm employment", bn: "চাকরি স্থায়ী করা", desc: "Confirm a probationer; settle held leave debt; preview", teacher: false, office: true, flags: [] },
    },
  },
  hr_policy: {
    group: "staff_and_hr",
    en: "HR policy",
    bn: "এইচআর নিয়মকানুন",
    actions: {
      view: { en: "View HR policy", bn: "নিয়মকানুন দেখা", desc: "Leave pool, probation, lateness rule, signatory, school bank", teacher: false, office: true, flags: [] },
      settings: { en: "Edit HR policy", bn: "নিয়মকানুন বদলানো", desc: "Change those switches", teacher: false, office: true, flags: [] },
    },
  },
  leave: {
    group: "staff_and_hr",
    en: "Staff leave",
    bn: "কর্মীর ছুটি",
    actions: {
      view_all: { en: "Everyone's leave", bn: "সবার ছুটি দেখা", desc: "Lists, balances, pool, probation debt", teacher: false, office: true, flags: [] },
      approve: { en: "Approve / reject leave", bn: "ছুটি মঞ্জুর বা নামঞ্জুর করা", desc: "Decide; cancel another person's leave; pending badge", teacher: false, office: true, flags: [] },
      create: { en: "Record leave for someone", bn: "অন্যের হয়ে ছুটি লেখা", desc: "Apply on another staff member's behalf", teacher: false, office: true, flags: [] },
      settings: { en: "Leave allowance", bn: "ছুটির বরাদ্দ ঠিক করা", desc: "Per-year entitlement and carry-over", teacher: false, office: true, flags: [] },
      apply: { en: "Apply for my leave", bn: "নিজের ছুটির আবেদন", desc: "Apply, cancel own, own leave and balances", teacher: true, office: true, flags: ["SELF"] },
    },
  },
  appraisal: {
    group: "staff_and_hr",
    en: "Appraisal & CPD",
    bn: "কাজের মূল্যায়ন ও প্রশিক্ষণ",
    actions: {
      view_all: { en: "View appraisals", bn: "সবার মূল্যায়ন দেখা", desc: "Everyone's observations, appraisals, CPD log", teacher: false, office: true, flags: [] },
      observe: { en: "Observe any staff", bn: "যেকোনো শিক্ষকের কাজ পর্যবেক্ষণ লেখা", desc: "Submit an observation on anyone (supervisor scope path stays)", teacher: false, office: true, flags: [] },
      prepare: { en: "Prepare appraisal", bn: "মূল্যায়ন তৈরি করা", desc: "Draft goals and needs", teacher: false, office: true, flags: [] },
      sign_off: { en: "Sign off appraisal", bn: "মূল্যায়নে চূড়ান্ত সই", desc: "Set outcome and lock", teacher: false, office: false, flags: ["LOCKED"] },
      log_cpd: { en: "Log training", bn: "প্রশিক্ষণের তথ্য লেখা", desc: "Add a CPD entry", teacher: false, office: true, flags: [] },
      view_own: { en: "My appraisals", bn: "আমার মূল্যায়ন", desc: "Own appraisals, CPD, observations I wrote", teacher: true, office: true, flags: ["SELF"] },
    },
  },
  conduct: {
    group: "staff_and_hr",
    en: "Conduct",
    bn: "শৃঙ্খলা",
    actions: {
      view_all: { en: "Conduct records", bn: "শৃঙ্খলার রেকর্ড দেখা", desc: "Anyone's conduct ladder (confidential)", teacher: false, office: true, flags: [] },
      create: { en: "Raise a step", bn: "সতর্কতার ধাপ লেখা", desc: "Draft a verbal/written/final/termination step", teacher: false, office: true, flags: [] },
      record_hearing: { en: "Record hearing", bn: "শুনানির কথা লেখা", desc: "The person's response before finalising", teacher: false, office: true, flags: [] },
      sign_off: { en: "Finalise a step", bn: "শৃঙ্খলার সিদ্ধান্ত চূড়ান্ত করা", desc: "Finalise; termination sets employmentStatus", teacher: false, office: false, flags: ["LOCKED"] },
      view_own: { en: "My conduct records", bn: "আমার শৃঙ্খলার রেকর্ড", desc: "Own records", teacher: true, office: true, flags: ["SELF"] },
    },
  },
  // Staff mistake record (D-#936–#939, docs/prd-staff-mistakes.md) — lighter than conduct.
  staff_mistakes: {
    group: "staff_and_hr",
    en: "Mistake record",
    bn: "ভুলের রেকর্ড",
    actions: {
      view_all: { en: "Everyone's mistakes", bn: "সবার ভুলের রেকর্ড দেখা", desc: "Any staff member's caught mistakes, the day's list and the running total; gets the 18:00 daily report (D-#1020)", teacher: false, office: false, flags: ["PRINCIPAL_DEFAULT"] },
      review: { en: "Review explanations", bn: "ব্যাখ্যা যাচাই করা", desc: "Accept a reason, count it as a mistake, or move it to the person at fault (Principal by default, D-#1020)", teacher: false, office: false, flags: ["PRINCIPAL_DEFAULT"] },
      meetings: { en: "Warning meetings", bn: "সতর্কবার্তার আলোচনা", desc: "Book the face-to-face talk after a warning and record what was agreed (D-#941)", teacher: false, office: true, flags: [] },
      settings: { en: "Mistake rules", bn: "ভুলের নিয়ম ঠিক করা", desc: "Warning steps, weights, explanation deadline, places on/off (D-#1005)", teacher: false, office: false, flags: ["PRINCIPAL_DEFAULT"] },
      review_principal: { en: "The Principal's mistakes", bn: "প্রধান শিক্ষকের ভুলের রেকর্ড", desc: "See and decide the Principal's own entries and warnings — the Principal decides their own (D-#1000)", teacher: false, office: false, flags: ["PRINCIPAL_DEFAULT"] },
      // D-#1020 (quiet record): OFF by default. Without it a person is never told about their own
      // mistakes — no explain notice, no decision notice, no warning step; entries count at once.
      view_own: { en: "My mistakes (the person is told)", bn: "আমার ভুল ও ব্যাখ্যা (কর্মীকে জানানো হয়)", desc: "See own caught mistakes and give a reason; ON = the person gets the explain notice, decisions and warning steps (D-#1020)", teacher: false, office: false, flags: [] },
    },
  },
  grievance: {
    group: "staff_and_hr",
    en: "Grievances",
    bn: "অভিযোগ",
    actions: {
      view_all: { en: "Grievance inbox", bn: "সব অভিযোগ দেখা", desc: "The inbox", teacher: false, office: true, flags: [] },
      resolve: { en: "Handle a grievance", bn: "অভিযোগের ব্যবস্থা নেওয়া", desc: "Under review / resolved / closed with a note", teacher: false, office: true, flags: [] },
      raise: { en: "Raise a grievance", bn: "অভিযোগ জানানো", desc: "Raise one, read own (never revocable)", teacher: true, office: true, flags: ["SELF"] },
    },
  },
  staff_letters: {
    group: "staff_and_hr",
    en: "Letters & contracts",
    bn: "চিঠি ও চুক্তিপত্র",
    actions: {
      view: { en: "View / print letters", bn: "চিঠি দেখা ও ছাপানো", desc: "Letter list, count, PDF", teacher: false, office: true, flags: [] },
      issue: { en: "Issue a letter", bn: "চিঠি দেওয়া", desc: "Appointment, confirmation, certificate, support contract, increment (also needs payroll:edit); preview before issuing", teacher: false, office: true, flags: [] },
      void: { en: "Void a letter", bn: "চিঠি বাতিল করা", desc: "Mark VOID (kept)", teacher: false, office: true, flags: [] },
      send: { en: "Send a letter", bn: "চিঠি পাঠানো", desc: "Send an issued letter to the staff member's app as a notification and/or pop-up (D-#902)", teacher: false, office: true, flags: [] },
      view_own: { en: "My letters", bn: "আমার চিঠি", desc: "Own issued letters, as PDF (D-#903)", teacher: true, office: true, flags: ["SELF"] },
    },
  },
  offboarding: {
    group: "staff_and_hr",
    en: "Leaving the school",
    bn: "চাকরি ছাড়া",
    actions: {
      view: { en: "View exit cases", bn: "চাকরি ছাড়ার ফাইল দেখা", desc: "Cases, one case, per-staff history", teacher: false, office: true, flags: [] },
      create: { en: "Start exit", bn: "চাকরি ছাড়ার প্রক্রিয়া শুরু", desc: "Open a case", teacher: false, office: true, flags: [] },
      edit: { en: "Work the clearance", bn: "ছাড়পত্র ও বিদায় সাক্ষাৎকার", desc: "Clearance items, exit interview", teacher: false, office: true, flags: [] },
      revoke: { en: "Disable login", bn: "লগইন বন্ধ করা", desc: "Disable the login and revoke all ScopeGrants", teacher: false, office: true, flags: [] },
      issue: { en: "Experience certificate", bn: "অভিজ্ঞতা সনদ দেওয়া", desc: "Service certificate", teacher: false, office: true, flags: [] },
      cancel: { en: "Withdraw exit", bn: "প্রক্রিয়া বাতিল", desc: "Cancel before access is revoked", teacher: false, office: true, flags: [] },
      prepare: { en: "Compute final dues", bn: "শেষ পাওনা হিসাব করা", desc: "Held final settlement", teacher: false, office: true, flags: [] },
      settle: { en: "Release final dues", bn: "শেষ পাওনা ছাড় করা", desc: "Release after clearance; commits advance recovery", teacher: false, office: false, flags: ["LOCKED"] },
    },
  },
  classroom_observation: {
    group: "staff_and_hr",
    en: "Classroom observation",
    bn: "ক্লাসরুম পর্যবেক্ষণ",
    actions: {
      view: { en: "My observations", bn: "নিজের পর্যবেক্ষণ দেখা", desc: "As observer or observed (after publish); trend; respond and rate", teacher: true, office: true, flags: [] },
      view_all: { en: "All observations", bn: "সব পর্যবেক্ষণ দেখা", desc: "Oversight list, any teacher's rows/trend/footage, compare", teacher: false, office: true, flags: [] },
      upload: { en: "Upload a class video", bn: "ক্লাসের ভিডিও আপলোড", desc: "Upload a session; link footage", teacher: false, office: true, flags: [] },
      assign: { en: "Assign an observer", bn: "পর্যবেক্ষক বরাদ্দ", desc: "Assign/reassign, re-review, co-review, cancel/restore", teacher: false, office: true, flags: [] },
      review: { en: "Review as observer", bn: "পর্যবেক্ষক হিসেবে রিভিউ", desc: "Score + comment, reject an unusable video, queue, history", teacher: true, office: false, flags: [], designation: "assigned_observer" },
      edit: { en: "Edit a review", bn: "প্রকাশের আগে রিভিউ সংশোধন", desc: "Change before publishing", teacher: false, office: true, flags: [] },
      publish: { en: "Publish / withhold", bn: "শিক্ষকের কাছে প্রকাশ / স্থগিত", desc: "Publish, withhold, lift the hold; toPublish badge", teacher: false, office: true, flags: [] },
      schedule: { en: "Due list & review rota", bn: "রিভিউ-প্রয়োজন তালিকা ও রুটিন", desc: "Due list; generate/save/read the rota", teacher: false, office: true, flags: [] },
      view_reports: { en: "Reviewer effectiveness", bn: "রিভিউয়ার কার্যকারিতা ও স্কুলের প্রবণতা", desc: "Effectiveness, school patterns, fairness/usefulness ratings", teacher: false, office: true, flags: [] },
      settings: { en: "Observation settings", bn: "পর্যবেক্ষণ সেটিংস", desc: "Escalation and scheduler cadence", teacher: false, office: true, flags: [] },
      set_quota: { en: "Observer daily target", bn: "পর্যবেক্ষকের দৈনিক লক্ষ্য ঠিক করা", desc: "Set/change/switch off a review quota", teacher: false, office: false, flags: ["PRINCIPAL_DEFAULT"] },
    },
  },
  // SCD Phonics staff study course (owner 5 Dec 2026): the private course built from a purchased
  // training course — only the curriculum team (Mahzabin, Tazkir) gets it, by per-person grant.
  phonics_course: {
    group: "staff_and_hr",
    en: "Phonics study course",
    bn: "ফোনিক্স কোর্স",
    actions: {
      view: { en: "Study the phonics course", bn: "ফোনিক্স কোর্স পড়া", desc: "Read the chapters, watch the linked videos, take the self-checks, write questions and ideas", teacher: false, office: false, flags: [] },
    },
  },
  // Phonics sound buttons (owner 24 Dec 2026): seven named people, by per-person grant.
  phonics: {
    group: "content_and_books",
    en: "Phonics",
    bn: "ফোনিক্স",
    actions: {
      view: { en: "Hear the sounds", bn: "ফোনিক্স সাউন্ড শোনা", desc: "Play the phonics sound buttons", teacher: false, office: false, flags: [] },
    },
  },
  free_mixing_review: {
    group: "staff_and_hr",
    en: "Free-mixing video review",
    bn: "ফ্রি মিক্সিং পর্যবেক্ষণ",
    actions: {
      assign: { en: "Log & assign a video", bn: "ভিডিও যোগ ও রিভিউয়ার বরাদ্দ", desc: "Log a class link, assign a reviewer", teacher: false, office: true, flags: [] },
      review: { en: "Review an assigned video", bn: "বরাদ্দ ভিডিও রিভিউ", desc: "My videos; OK / not-OK with a comment", teacher: true, office: false, flags: [], designation: "assigned_reviewer" },
      view_all: { en: "Video board", bn: "সব ভিডিও রিভিউ দেখা", desc: "Every review with per-teacher counts", teacher: false, office: true, flags: [] },
    },
  },
  payroll: {
    group: "finance",
    en: "Payroll",
    bn: "বেতন",
    actions: {
      view: { en: "View payroll", bn: "বেতনের হিসাব দেখা", desc: "Runs, payslips, pay history, lateness charge", teacher: false, office: true, flags: [] },
      edit: { en: "Set salary", bn: "বেতন ঠিক করা", desc: "Monthly salary and payment method", teacher: false, office: true, flags: [] },
      prepare: { en: "Prepare payroll", bn: "মাসের বেতন তৈরি করা", desc: "Compute/recompute, cancel a prepared run", teacher: false, office: true, flags: [] },
      approve: { en: "Approve & lock payroll", bn: "বেতন অনুমোদন ও লক করা", desc: "Lock a run; commit advance recovery", teacher: false, office: false, flags: ["LOCKED"] },
      reopen: { en: "Reopen a locked run", bn: "লক করা বেতন আবার খোলা", desc: "Unlock a run to correct it: reverses advance recovery, lateness freeze and leaver settlements (D-#904)", teacher: false, office: false, flags: ["LOCKED"] },
      export: { en: "Payment files", bn: "ব্যাংক অ্যাডভাইস ও ফাইল নামানো", desc: "Advice pack, CSV, register XLSX, salary sheet PDF (D-#914)", teacher: false, office: true, flags: [] },
      announce_paid: { en: "Announce salary sent", bn: "বেতন পাঠানোর খবর দেওয়া", desc: "Tell a payment group of a locked run that their salary went out, by notification and/or pop-up (D-#915)", teacher: false, office: true, flags: [] },
      view_own: { en: "My payslips", bn: "আমার বেতনের স্লিপ", desc: "Own payslips (locked runs)", teacher: true, office: true, flags: ["SELF"] },
    },
  },
  salary_advance: {
    group: "finance",
    en: "Salary advances",
    bn: "অগ্রিম বেতন",
    actions: {
      view: { en: "View advances", bn: "অগ্রিম দেখা", desc: "A staff member's advances", teacher: false, office: true, flags: [] },
      issue: { en: "Give an advance", bn: "অগ্রিম দেওয়া", desc: "Issue an advance or loan", teacher: false, office: false, flags: ["LOCKED"] },
      settle: { en: "Settle / write off", bn: "অগ্রিম মিটিয়ে দেওয়া বা মাফ করা", desc: "Early payoff or write-off", teacher: false, office: false, flags: ["LOCKED"] },
    },
  },
  finance_ledger: {
    group: "finance",
    en: "Daily books",
    bn: "হিসাবের খাতা",
    actions: {
      view: { en: "Daily books", bn: "দৈনিক হিসাব দেখা", desc: "Snapshot, month-to-date, balances, fee history, net-pay aggregate", teacher: false, office: true, flags: [] },
      create: { en: "Record income / expense", bn: "আয়-ব্যয় লেখা", desc: "Append a posting", teacher: false, office: true, flags: [] },
      reverse: { en: "Undo an entry (Principal only)", bn: "ভুল এন্ট্রি উল্টানো (শুধু প্রধান শিক্ষক)", desc: "Append a negating posting; only the Principal can, whatever this switch says", teacher: false, office: true, flags: [] },
      request_undo: { en: "Ask to undo an entry", bn: "এন্ট্রি বাতিলের অনুরোধ", desc: "Ask the Principal to undo a daily-book or Qard entry, or take the request back", teacher: false, office: true, flags: [] },
      fee_plan: { en: "Student fee heads and amounts", bn: "শিক্ষার্থীর ফি খাত ও পরিমাণ", desc: "Ask to set a student's fixed fee heads, or to switch fees-not-started on or off; only the Principal's approval makes it count", teacher: false, office: true, flags: [] },
      settings: { en: "Opening balance", bn: "শুরুর ব্যালান্স ঠিক করা", desc: "Effective-dated opening per ledger; a change needs the Principal", teacher: false, office: true, flags: [] },
      remind: { en: "Fee-due reminder", bn: "বকেয়া ফির রিমাইন্ডার", desc: "wa.me + push to the guardian", teacher: false, office: true, flags: [] },
    },
  },
  finance_reports: {
    group: "finance",
    en: "Finance reports",
    bn: "আর্থিক রিপোর্ট",
    actions: {
      view: { en: "Finance reports", bn: "আয়-ব্যয়ের রিপোর্ট দেখা", desc: "Monthly report, year KPIs, YTD statement, trends", teacher: false, office: true, flags: [] },
    },
  },
  // Owner 28 Dec 2026: the year's fees against the expenses. Staff pay is part of it, so both are LOCKED.
  fee_projection: {
    group: "finance",
    en: "Fees and deficit projection",
    bn: "ফি ও ঘাটতির হিসাব",
    actions: {
      view: { en: "See the fee and deficit projection", bn: "ফি ও ঘাটতির হিসাব দেখা", desc: "Fees, expenses and deficit per month and for the year (Principal only)", teacher: false, office: false, flags: ["LOCKED"] },
      complete_month: { en: "Mark a month's expenses complete", bn: "মাসের খরচ সম্পূর্ণ বলা", desc: "Mark a month's expenses complete, or open the month again (Principal only)", teacher: false, office: false, flags: ["LOCKED"] },
    },
  },
  budget: {
    group: "finance",
    en: "Budget",
    bn: "বাজেট",
    actions: {
      view: { en: "View budget", bn: "বাজেট দেখা", desc: "Lines, budget vs actual, surplus/deficit", teacher: false, office: true, flags: [] },
      edit: { en: "Set budget", bn: "বাজেট ঠিক করা", desc: "Upsert a year × head line; changing a line needs the Principal", teacher: false, office: true, flags: [] },
    },
  },
  fee_support: {
    group: "finance",
    en: "Zakat & fee support",
    bn: "যাকাত ও ফি সহায়তা",
    actions: {
      view: { en: "View fee support", bn: "সহায়তার হিসাব দেখা", desc: "Providers; provider statement", teacher: false, office: true, flags: [] },
      edit: { en: "Providers & allocations", bn: "দাতা ও সহায়তা ঠিক করা", desc: "Create a provider; set a student's allocation; changing support needs the Principal", teacher: false, office: true, flags: [] },
      create: { en: "Record provider payment", bn: "দাতার টাকা জমা লেখা", desc: "Record a receipt", teacher: false, office: true, flags: [] },
    },
  },
  qard: {
    group: "finance",
    en: "Qard-hasan / IOU",
    bn: "কর্জে হাসানা",
    actions: {
      view: { en: "Qard register", bn: "কর্জের হিসাব দেখা", desc: "Parties, outstanding, overdue, entries", teacher: false, office: true, flags: [] },
      create: { en: "Record qard movement", bn: "কর্জ দেওয়া বা ফেরত লেখা", desc: "Disbursement, repayment, adjustment", teacher: false, office: true, flags: [] },
      edit: { en: "Add counterparty", bn: "কর্জগ্রহীতা যোগ করা", desc: "Create or set a party", teacher: false, office: true, flags: [] },
    },
  },
  reconciliation: {
    group: "finance",
    en: "Bank reconciliation",
    bn: "হিসাব মেলানো",
    actions: {
      view: { en: "View reconciliations", bn: "মেলানোর ইতিহাস দেখা", desc: "Latest, history, unreconciled days", teacher: false, office: true, flags: [] },
      create: { en: "Reconcile with bank", bn: "ব্যাংকের সাথে হিসাব মেলানো", desc: "Record a reconciliation, match bank lines; marking money reached by hand, ignoring a line or changing a match needs the Principal", teacher: false, office: true, flags: [] },
    },
  },
  lesson_plans: {
    group: "content_and_books",
    en: "Lesson plans",
    bn: "পাঠ পরিকল্পনা",
    actions: {
      view: { en: "View lesson plans", bn: "পাঠ পরিকল্পনা দেখা", desc: "Plan tree, a plan, its PDF", teacher: true, office: false, flags: [] },
      view_all: { en: "Every plan", bn: "সব পাঠ পরিকল্পনা দেখা", desc: "Plans beyond own routine/supervisory scope", teacher: false, office: true, flags: [] },
      import: { en: "Import lesson plans", bn: "পাঠ পরিকল্পনা ইম্পোর্ট করা", desc: "Upload a plan pair or envelope", teacher: false, office: true, flags: [] },
      read_book: { en: "Read the book beside a plan or a question", bn: "পরিকল্পনা ও প্রশ্নের পাশে বই পড়া", desc: "The matching chapter of the school's book on the plan and question-review screens", teacher: true, office: true, flags: [] },
    },
  },
  home_guide: {
    group: "content_and_books",
    en: "Missed-lesson home guides",
    bn: "মিস হওয়া পাঠের বাড়ির গাইড",
    actions: {
      import: { en: "Import home guides", bn: "বাড়ির গাইড ইম্পোর্ট করা", desc: "Load the per-session guardian home guides (steps + classwork items) from a plan pack file", teacher: false, office: false, flags: [] },
    },
  },
  plan_review: {
    group: "content_and_books",
    en: "Plan review",
    bn: "পরিকল্পনা রিভিউ",
    actions: {
      assign: { en: "Assign plan reviewers", bn: "রিভিউয়ার বরাদ্দ করা", desc: "Assign/move/cancel rounds; board, inbox, load; any thread", teacher: false, office: true, flags: [] },
      review: { en: "Review plans", bn: "পরিকল্পনা রিভিউ করা", desc: "Verdict on an assigned plan", teacher: true, office: false, flags: [], designation: "assigned_reviewer" },
      approve: { en: "Sign off plans (gold)", bn: "চূড়ান্ত অনুমোদন (গোল্ড) দেওয়া", desc: "Promote to gold, single or bulk", teacher: false, office: false, flags: [] },
    },
  },
  question_bank: {
    group: "content_and_books",
    en: "Question bank",
    bn: "প্রশ্নব্যাংক",
    actions: {
      view: { en: "View question bank", bn: "প্রশ্নব্যাংক দেখা", desc: "Published questions, stimuli, filters", teacher: true, office: true, flags: [] },
      view_all: { en: "Unpublished questions", bn: "অপ্রকাশিত প্রশ্নসহ সব দেখা", desc: "Draft and reviewed questions", teacher: false, office: true, flags: [] },
      import: { en: "Import question bank", bn: "প্রশ্নব্যাংক ইম্পোর্ট করা", desc: "Upload a Project-04 collection", teacher: false, office: true, flags: [] },
      edit: { en: "Correct questions", bn: "প্রশ্ন ও উত্তর সংশোধন করা", desc: "Text, answer, marks; IMPORTANT on any question", teacher: false, office: true, flags: [] },
      delete: { en: "Retire / restore", bn: "প্রশ্ন বাদ দেওয়া ও ফেরত আনা", desc: "Soft-delete, restore, retired view", teacher: false, office: true, flags: [] },
    },
  },
  // GH-1 (D-#1520/#1521): guardian question hints. The Principal loads the hint files; guardians
  // open them one step at a time under guardian:read_child (the guardian plane, not catalogued).
  question_hint: {
    group: "content_and_books",
    en: "Question hints",
    bn: "প্রশ্নের ইঙ্গিত",
    actions: {
      import: { en: "Load question hints", bn: "প্রশ্নের ইঙ্গিত লোড করা", desc: "Dry-run or load a hint file (3 steps per question); refused when a step contains the answer", teacher: false, office: false, flags: [] },
    },
  },
  question_review: {
    group: "content_and_books",
    en: "Question review & publishing",
    bn: "প্রশ্ন রিভিউ",
    actions: {
      assign: { en: "Assign question reviewers", bn: "প্রশ্ন রিভিউ বরাদ্দ করা", desc: "Assign by question/chapter, move, clear a condition, picker", teacher: false, office: true, flags: [] },
      view_all: { en: "Review progress", bn: "রিভিউয়ের অগ্রগতি দেখা", desc: "Inbox, progress, drill-downs, coverage, slices, any thread", teacher: false, office: true, flags: [] },
      review: { en: "Review questions", bn: "প্রশ্ন রিভিউ করা", desc: "Verdict (single/bulk); IMPORTANT on own rounds; voice notes on own rounds", teacher: true, office: false, flags: [], designation: "assigned_reviewer" },
      publish: { en: "Publish questions", bn: "প্রশ্ন প্রকাশ করা", desc: "Gold: single with override, bulk, publish-all", teacher: false, office: false, flags: [] },
    },
  },
  book_production: {
    group: "content_and_books",
    en: "Book production",
    bn: "বই তৈরি",
    actions: {
      view: { en: "View books", bn: "বই দেখা", desc: "Books, lessons, content, slots, rationale, rounds, comments, builds, files", teacher: false, office: false, flags: [] },
      create: { en: "Create a book", bn: "নতুন বই খোলা", desc: "Create a book (either line)", teacher: false, office: false, flags: [] },
      settings: { en: "Upload policy", bn: "নীতিমালা আপলোড করা", desc: "Activate a governance document version", teacher: false, office: false, flags: [] },
      assign: { en: "Assign book reviewer", bn: "বই রিভিউয়ার বরাদ্দ করা", desc: "Open a review round on a lesson", teacher: false, office: false, flags: [] },
      author: { en: "Submit content", bn: "বইয়ের লেখা জমা দেওয়া", desc: "Upload a patch; resolve own comment fixes", teacher: false, office: false, flags: [] },
      illustrate: { en: "Upload artwork", bn: "বইয়ের ছবি আপলোড করা", desc: "Slot images", teacher: false, office: false, flags: [] },
      review: { en: "Review a book", bn: "বই রিভিউ করা", desc: "Verdict, comment, raise/reply escalation", teacher: false, office: false, flags: [] },
      approve: { en: "Senior review & sign-off", bn: "সিনিয়র রিভিউ ও চূড়ান্ত সাইন-অফ", desc: "Rule on an escalation; sign off a lesson", teacher: false, office: false, flags: [] },
      assemble: { en: "Build and release", bn: "বই বিল্ড ও সংস্করণ প্রকাশ", desc: "Queue a render, export book.json, file an edition", teacher: false, office: false, flags: [] },
      override: { en: "Force a build", bn: "গেট উপেক্ষা করে বিল্ড", desc: "`force` past the assembly gate", teacher: false, office: false, flags: ["PRINCIPAL_DEFAULT"] },
    },
  },
  // Book lifecycle (docs/prd-book-lifecycle.md, BL-1, D-#1596): the school's own books as versions,
  // paper review rounds, feedback, final, print and errata — beside the old lesson-JSON flow. All off
  // for TEACHER and OFFICE at ship; `finalize` (record the paper reviewer's verdict and rulings,
  // direct-fix approve, mark final, announce errata) is LOCKED to the Principal (owner Q1/Q4).
  book_lifecycle: {
    group: "content_and_books",
    en: "Book versions & review",
    bn: "বইয়ের সংস্করণ ও পর্যালোচনা",
    actions: {
      view: { en: "View books and versions", bn: "বই ও সংস্করণ দেখা", desc: "Books, versions, master text and files, rounds, feedback, decisions, rule sets, releases, errata, timeline", teacher: false, office: false, flags: [] },
      manage: { en: "Manage books and versions", bn: "বই ও সংস্করণ সামলানো", desc: "Create/import a book, upload a version, build a paper round and its print packet, mark it sent, upload the returned scans and transcribe her points, tick checked-against-scan, triage feedback, decisions, rule sets, errata drafts, edit drafts and accept one into a draft version", teacher: false, office: false, flags: [] },
      finalize: { en: "Record approval & mark final", bn: "চূড়ান্ত ঘোষণা", desc: "Record the paper reviewer's verdict and rulings, approve a direct-fix version, mark a version final, announce errata", teacher: false, office: false, flags: ["LOCKED"] },
      release: { en: "Print and distribute", bn: "ছাপা ও বিতরণ", desc: "Record a print release and its files, press statuses, tell teachers, publish the Student PDF to class books when the book's switch is on", teacher: false, office: false, flags: [] },
      ai_edit: { en: "AI book edit", bn: "এআই দিয়ে সংশোধন", desc: "Start an AI edit job on a book (spend capped)", teacher: false, office: false, flags: ["PRINCIPAL_DEFAULT"] },
      teacher_view: { en: "My class books & errata", bn: "আমার শ্রেণির বই ও ভুল-সংশোধনী", desc: "For books of the class and subject you teach now: the released Teacher edition, the errata list, acknowledge an erratum", teacher: false, office: false, flags: [] },
      report: { en: "Report a book error", bn: "বইয়ের ভুল জানানো", desc: "Report an error in a book you teach now; see your own reports and their outcome", teacher: false, office: false, flags: [] },
    },
  },
  teaching_notes: {
    group: "content_and_books",
    en: "Notes & guides",
    bn: "নোট ও গাইড",
    actions: {
      view: { en: "Notes for my classes", bn: "আমার শ্রেণির নোট পড়া", desc: "Library for taught pairs, versions, thread, comment", teacher: true, office: true, flags: [] },
      view_all: { en: "Every note", bn: "সব নোট পড়া", desc: "Every class × subject", teacher: false, office: true, flags: [] },
      upload: { en: "Upload a note", bn: "নোট আপলোড", desc: "Upload/replace a version", teacher: false, office: true, flags: [] },
      send: { en: "Send to print", bn: "নোট প্রিন্টে পাঠানো", desc: "File a readable note to the print queue", teacher: true, office: true, flags: [] },
      review: { en: "Manage feedback", bn: "নোটের মন্তব্য সামলানো", desc: "Open list, address/reopen, delete any comment", teacher: false, office: true, flags: [] },
    },
  },
  english_drive: {
    group: "content_and_books",
    en: "English drive",
    bn: "ইংরেজি ড্রাইভ",
    actions: {
      view: { en: "My English classes' drive", bn: "আমার শ্রেণির ইংরেজি ড্রাইভ দেখা", desc: "Docs for my English classes; PDF", teacher: true, office: true, flags: [] },
      view_all: { en: "Whole drive", bn: "পুরো ইংরেজি ড্রাইভ দেখা", desc: "All five class levels", teacher: false, office: true, flags: [] },
      upload: { en: "Upload a document", bn: "ডকুমেন্ট আপলোড", desc: "Upload/replace", teacher: false, office: true, flags: [] },
      send: { en: "Edit & send to print", bn: "এডিট করে প্রিন্টে পাঠানো", desc: "Edit-before-print render; file to queue", teacher: true, office: true, flags: [] },
    },
  },
  worksheets: {
    group: "content_and_books",
    en: "Worksheet generator",
    bn: "প্রশ্ন ও অ্যাসাইনমেন্ট তৈরি",
    actions: {
      create: { en: "Make a worksheet", bn: "প্রশ্ন / অ্যাসাইনমেন্ট তৈরি", desc: "Plan, preview, PDF, picture bank, my worksheets", teacher: true, office: true, flags: [] },
      send: { en: "Send to print", bn: "প্রিন্টে পাঠানো", desc: "Regenerate from the seed; file to queue", teacher: true, office: true, flags: [] },
      edit_all: { en: "Make one for a teacher", bn: "শিক্ষকের পক্ষে তৈরি", desc: "Pick a routine teacher; open any stored paper", teacher: false, office: true, flags: [] },
      edit: { en: "Edit the picture bank", bn: "ছবির ভাণ্ডার সম্পাদনা", desc: "Tag, reserve, hide pictures; see hidden", teacher: false, office: true, flags: [] },
      settings: { en: "Worksheet plan", bn: "প্রশ্ন-পরিকল্পনা", desc: "Save generation plan and presets", teacher: false, office: true, flags: [] },
    },
  },
  class_books: {
    group: "content_and_books",
    en: "Class books",
    bn: "শ্রেণির বই",
    actions: {
      view: { en: "Read class books", bn: "শ্রেণির বই পড়া", desc: "Every class's books, page by page (view only, no download)", teacher: true, office: true, flags: [] },
      manage: { en: "Upload and manage class books", bn: "শ্রেণির বই আপলোড ও সম্পাদনা", desc: "Upload a book PDF (turned into page images), rename, move class, hide, delete", teacher: false, office: true, flags: [] },
    },
  },
  // Winter-holiday booklet review (D-#1620, docs/prd-winter-task.md): a named reviewer suggests edits to the
  // printed booklets' text, the Principal accepts them. Both switches are OFF for every role template —
  // `review` is granted per person, `manage` is the Principal's.
  winter_task: {
    group: "content_and_books",
    en: "Winter task booklets",
    bn: "শীতের ছুটির খাতা",
    actions: {
      review: { en: "Review winter booklets", bn: "শীতের খাতা পর্যালোচনা", desc: "See every winter booklet, suggest text edits and page notes, edit or delete your own open suggestions", teacher: false, office: false, flags: [] },
      manage: { en: "Manage winter booklets", bn: "শীতের খাতার সিদ্ধান্ত", desc: "Accept or reject suggestions, mark a booklet approved, export the accepted text (booklets are imported by script)", teacher: false, office: false, flags: [] },
    },
  },
  // Trip day mode (picnic planner, phase "day") — plan loaded by server script; teachers/staff
  // with trip:view see the whole plan and their part; care-group leaders count heads at
  // checkpoints; supervisor/Principal sees which groups reported and who is missing.
  trip: {
    group: "school_operations",
    en: "Trip & picnic planner",
    bn: "ভ্রমণ ও পিকনিক পরিকল্পনা",
    actions: {
      view: { en: "See trips", bn: "ভ্রমণ ও পিকনিক দেখা", desc: "Every trip's whole plan and my part", teacher: true, office: true, flags: [] },
      count: { en: "Count heads on a trip", bn: "ভ্রমণে গণনা", desc: "Submit the head count for a care group I lead or help", teacher: true, office: true, flags: [] },
      manage: { en: "Manage trips", bn: "ভ্রমণ পরিচালনা", desc: "Count any group, mark a person absent, see everything", teacher: false, office: true, flags: [] },
    },
  },
  // Giving out books and supplies (docs/prd-distribution.md): rows are narrowed to own sections
  // (responsible teacher or class teacher) unless view_all / edit_all.
  distribution: { group: "school_operations", en: "Books & supplies", bn: "বই-খাতা বিতরণ", actions: {
    view:      { en: "See the giving-out list", bn: "বিতরণের তালিকা দেখা", desc: "Own sections: what each child got and still misses", teacher: true, office: true, flags: [] },
    view_all:  { en: "See every section's list", bn: "সব শাখার বিতরণ দেখা", desc: "Every section and the school totals", teacher: false, office: true, flags: [] },
    give:      { en: "Record giving to a child", bn: "শিক্ষার্থীকে দেওয়ার হিসাব লেখা", desc: "Record items given to children; choose a child's Arabic book", teacher: true, office: true, flags: [] },
    correct:   { en: "Correct a given number", bn: "দেওয়ার হিসাবের ভুল ঠিক করা", desc: "Add a correction with a reason; the old entry stays", teacher: true, office: true, flags: [] },
    receive:   { en: "Receive from the office", bn: "অফিস থেকে জিনিস বুঝে নেওয়া", desc: "Confirm the counted number; send what is left back", teacher: true, office: true, flags: [] },
    hand_over: { en: "Hand items to a teacher", bn: "শিক্ষককে জিনিস বুঝিয়ে দেওয়া", desc: "Hand items over for a section; accept what comes back", teacher: false, office: true, flags: [] },
    edit_all:  { en: "Record for any section", bn: "সব শাখার বিতরণ লেখা", desc: "Give, correct and receive outside own sections", teacher: false, office: true, flags: [] },
    manage:    { en: "Set up the plan", bn: "বিতরণের পরিকল্পনা ঠিক করা", desc: "Items, numbers per section, exceptions per child, responsible teacher", teacher: false, office: true, flags: [] },
  } },
  // Activity sheets (AS-1..AS-6, D-#988/#989, docs/prd-activity-sheets.md): the 3,597-sheet bank —
  // trays of pre-printed sheets at the office, guardian-chosen sheets printed with the child's name.
  activity_sheets: {
    group: "content_and_books",
    en: "Activity sheets",
    bn: "অ্যাক্টিভিটি শিট",
    actions: {
      view: { en: "Browse activity sheets", bn: "অ্যাক্টিভিটি শিট দেখা", desc: "Banks, levels, sample sheets, a child's sheets", teacher: true, office: true, flags: [] },
      issue: { en: "Give sheets at the desk", bn: "ডেস্কে শিট দেওয়া", desc: "Register a tray sheet to a child (scan + school ID), print a sheet on the spot, print tray stock, the guardian batch", teacher: false, office: true, flags: [] },
      check: { en: "Hand out and check sheets", bn: "শিট বিতরণ ও জমা নেওয়া", desc: "Hand printed sheets to a section, take returns (result + sticker), stickers owed", teacher: true, office: true, flags: [] },
      manage: { en: "Manage activity banks", bn: "অ্যাক্টিভিটি ব্যাংক যোগ ও সম্পাদনা", desc: "Add a bank (sheet PDF + answer PDF + index CSV), add / replace / retire sheets, levels and skill area", teacher: false, office: true, flags: [] },
      settings: { en: "Activity sheet rules", bn: "অ্যাক্টিভিটি শিটের নিয়ম", desc: "Weekly requests, open sheets, monthly target, restock size, busy-time switch", teacher: false, office: true, flags: [] },
      guardian_access: { en: "Activity sheets for guardians", bn: "অভিভাবকদের জন্য অ্যাক্টিভিটি শিট চালু করা", desc: "Switch activity sheets on for every guardian or for chosen guardians (D-#1011); off = families see nothing", teacher: false, office: false, flags: ["PRINCIPAL_DEFAULT"] },
    },
  },
  chat: {
    group: "communication",
    en: "Staff chat & notices",
    bn: "বার্তা",
    actions: {
      view: { en: "Read messages", bn: "বার্তা পড়া", desc: "Own conversations, messages, mute, mark seen", teacher: true, office: true, flags: [] },
      send: { en: "Send messages", bn: "বার্তা পাঠানো", desc: "Open 1:1, send, forward, react, edit/delete own, attach", teacher: true, office: true, flags: [] },
      create: { en: "Create a group", bn: "নতুন গ্রুপ খোলা", desc: "Create a group conversation", teacher: false, office: true, flags: [] },
      edit: { en: "Manage groups", bn: "গ্রুপের সদস্য ও নিয়ম ঠিক করা", desc: "Members, posting policy, archive, resync", teacher: false, office: true, flags: [] },
      publish: { en: "Post in announcement groups", bn: "ঘোষণা-গ্রুপে লেখা", desc: "Bypass the ANNOUNCEMENT posting lock", teacher: false, office: true, flags: [] },
      send_notice: { en: "Notice to my section's guardians", bn: "নিজের শাখার অভিভাবকদের নোটিশ পাঠানো", desc: "SECTION notice for a section you class-teach", teacher: true, office: true, flags: [], designation: "class_teacher", waiver: "chat:send_notice_all" },
      send_notice_all: { en: "School-wide notice", bn: "পুরো স্কুল বা যেকোনো শাখায় নোটিশ", desc: "SCHOOL scope; any section", teacher: false, office: true, flags: [] },
      view_all: { en: "Oversee all conversations", bn: "সব কথোপকথনের তত্ত্বাবধান", desc: "Read any conversation incl. 1:1; audited open", teacher: false, office: false, flags: ["LOCKED"] },
    },
  },
  popup_notice: {
    group: "communication",
    en: "Pop-up notices",
    bn: "পপ-আপ বার্তা",
    actions: {
      view: { en: "See pop-up notices", bn: "পপ-আপ বার্তা ও রিপোর্ট দেখা", desc: "List, report, who saw / read / answered, audience preview, people search, saved lists", teacher: false, office: true, flags: [] },
      send_staff: { en: "Send pop-ups to staff", bn: "কর্মীদের পপ-আপ পাঠানো", desc: "Compose, edit, send, withdraw, copy, test a notice whose audience includes staff; save staff lists", teacher: false, office: true, flags: [] },
      send_guardian: { en: "Send pop-ups to guardians", bn: "অভিভাবকদের পপ-আপ পাঠানো", desc: "Compose, edit, send, withdraw, copy, test a notice whose audience includes guardians; save family lists", teacher: false, office: true, flags: [] },
      follow_up: { en: "Follow up a pop-up", bn: "বাকিদের আবার দেখানো ও নতুন প্রাপক যোগ", desc: "Show again to everyone not done; add people who match the audience now", teacher: false, office: true, flags: [] },
    },
  },
  message_templates: {
    group: "communication",
    en: "Message templates",
    bn: "বার্তার টেমপ্লেট",
    actions: {
      view: { en: "See templates", bn: "বার্তার টেমপ্লেট দেখা", desc: "List, read, history", teacher: false, office: false, flags: ["LOCKED"] },
      edit: { en: "Edit / reset template", bn: "টেমপ্লেট সম্পাদনা ও আগের অবস্থায় ফেরানো", desc: "Save an override; reset", teacher: false, office: false, flags: ["LOCKED"] },
    },
  },
  notifications: {
    group: "communication",
    en: "My notifications",
    bn: "আমার নোটিফিকেশন",
    actions: {
      view: { en: "My notifications", bn: "আমার নোটিফিকেশন", desc: "Inbox, mark read, web push, push devices", teacher: true, office: true, flags: ["SELF"] },
    },
  },
  library: {
    group: "school_operations",
    en: "Library",
    bn: "লাইব্রেরি",
    actions: {
      view: { en: "Browse & my loans", bn: "বই খোঁজা, নিজের ধার করা বই ও সংরক্ষণ দেখা", desc: "Catalog, policies, librarians, own loans/reservations, self-reserve", teacher: true, office: true, flags: [] },
      lend: { en: "Issue / renew (desk)", bn: "বই ধার দেওয়া ও নবায়ন (ডেস্ক)", desc: "Issue, renew, reserve for others, borrower search, desk lists", teacher: true, office: true, flags: [], designation: "librarian" },
      return: { en: "Take returns / mark lost", bn: "বই ফেরত নেওয়া / হারানো হিসেবে লেখা", desc: "Return a loan; settle as lost", teacher: true, office: true, flags: [], designation: "librarian" },
      remind: { en: "Remind overdue borrowers", bn: "বই ফেরতের রিমাইন্ডার পাঠানো", desc: "Overdue chase list with wa.me", teacher: true, office: true, flags: [], designation: "librarian" },
      edit_all: { en: "Run the desk without a duty", bn: "লাইব্রেরিয়ানের দায়িত্ব ছাড়াই ডেস্ক চালানো", desc: "Waives the librarian designation for lend/return/remind", teacher: false, office: true, flags: [] },
      edit: { en: "Manage the catalog", bn: "ক্যাটালগে বই যোগ ও সংশোধন", desc: "Titles, copies, copy status", teacher: false, office: true, flags: [] },
      settings: { en: "Loan rules", bn: "ধারের নিয়ম ঠিক করা", desc: "Loan days, limits, renewals, hold days", teacher: false, office: true, flags: [] },
      assign: { en: "Assign librarian duty", bn: "লাইব্রেরিয়ানের দায়িত্ব বরাদ্দ", desc: "Give or revoke desk duty", teacher: false, office: true, flags: [] },
      guardian_access: { en: "Storybooks for guardians", bn: "অভিভাবকদের জন্য গল্পের বই চালু করা", desc: "Switch the storybook shelf on for every guardian or for chosen guardians (D-#1011); off = families see nothing", teacher: false, office: false, flags: ["PRINCIPAL_DEFAULT"] },
    },
  },
  printing: {
    group: "school_operations",
    en: "Printing",
    bn: "প্রিন্ট",
    actions: {
      create: { en: "Request printing", bn: "প্রিন্টের অনুরোধ করা", desc: "File, reprint, tag, cancel own requests; own history", teacher: true, office: false, flags: [] },
      view_all: { en: "Print queue", bn: "সব প্রিন্টের তালিকা দেখা", desc: "Queue, badge counts, everyone's history, any request; class-test print queue", teacher: false, office: true, flags: [] },
      process: { en: "Print & deliver", bn: "প্রিন্ট ও বিতরণ সম্পন্ন করা", desc: "Mark printed/delivered; cancel/tag/reprint any job; class-test printed/cancel", teacher: false, office: true, flags: [] },
    },
  },
  archive: {
    group: "school_operations",
    en: "Script archive",
    bn: "খাতার আর্কাইভ",
    actions: {
      view: { en: "Find scripts", bn: "খাতা কোথায় আছে দেখা", desc: "Boxes, bundles, lookup, checkouts, acks, cover PDF, photos", teacher: true, office: true, flags: [] },
      create: { en: "File scripts", bn: "খাতা জমা (ফাইল) করা", desc: "Record N scripts of test X in box Y; photos (desk path follows `approve`)", teacher: true, office: true, flags: [] },
      approve: { en: "Acknowledge filing", bn: "জমা খাতা গ্রহণ নিশ্চিত করা", desc: "Office ack; any-test filing with auto-ack", teacher: false, office: true, flags: [] },
      lend: { en: "Lend / take back", bn: "খাতা ধার দেওয়া ও ফেরত নেওয়া", desc: "Check a bundle out to staff; check it in", teacher: false, office: true, flags: [] },
      void: { en: "Cancel a wrong filing", bn: "ভুল জমা বাতিল করা", desc: "Void (record kept)", teacher: false, office: true, flags: [] },
      delete: { en: "Dispose after retention", bn: "মেয়াদ শেষে খাতা নষ্ট করা", desc: "Retention list; dispose", teacher: false, office: true, flags: [] },
      settings: { en: "Storage boxes", bn: "বাক্স যোগ / সংশোধন / বন্ধ করা", desc: "Register, edit, retire boxes", teacher: false, office: true, flags: [] },
    },
  },
  work_board: {
    group: "school_operations",
    en: "Work board",
    bn: "কাজের বোর্ড",
    actions: {
      view_all: { en: "Others' boards", bn: "সবার কাজের বোর্ড দেখা", desc: "Anyone's board, load grid, all templates, any task", teacher: false, office: true, flags: [] },
      assign: { en: "Assign work to others", bn: "অন্যকে কাজ দেওয়া", desc: "Tasks/recurring tasks for others; edit/move/cancel/reassign any", teacher: false, office: true, flags: [] },
      cover_desk: { en: "Cover the office desk", bn: "অফিসের কাজ নিজের বোর্ডে নেওয়া", desc: "Pull print or leave-approval cards onto own board", teacher: false, office: true, flags: [] },
      use: { en: "My board & tasks", bn: "নিজের কাজ", desc: "Own board, self-tasks, tasks I assigned", teacher: true, office: true, flags: ["SELF"] },
      // D-#961: the 🎤 on the work board. It opens the voice parser only; giving the task to
      // someone else still needs `assign`. Off by default, switched on per person.
      voice: { en: "Assign by voice", bn: "কণ্ঠে কাজ দেওয়া", desc: "Speak one or more tasks, review the draft cards, then save (another person still needs `assign`)", teacher: false, office: false, flags: [] },
    },
  },
  admin_dashboard: {
    group: "school_operations",
    en: "Admin Today dashboard",
    bn: "অ্যাডমিন ড্যাশবোর্ড",
    actions: {
      view: { en: "Admin Today dashboard", bn: "আজকের অ্যাডমিন ড্যাশবোর্ড দেখা", desc: "School-wide day-at-a-glance cards", teacher: false, office: true, flags: [] },
    },
  },
  classes_sections: {
    group: "school_operations",
    en: "Classes & sections",
    bn: "শ্রেণি ও শাখা",
    actions: {
      create: { en: "Open a class", bn: "নতুন শ্রেণি খোলা", desc: "Create a class (+ default section)", teacher: false, office: true, flags: [] },
      merge_split: { en: "Merge / split section", bn: "শাখা একত্র করা / আলাদা করা", desc: "Combine or reverse; active merges", teacher: false, office: true, flags: [] },
      settings: { en: "Academic years", bn: "শিক্ষাবর্ষ যোগ করা", desc: "Add a year (switching the current year is year_change:cut_over, Principal only)", teacher: false, office: true, flags: [] },
    },
  },
  year_change: {
    group: "school_operations",
    en: "Year change",
    bn: "বছর পরিবর্তন",
    actions: {
      view: { en: "See the year change", bn: "বছর পরিবর্তনের পরিকল্পনা দেখা", desc: "Open the year-change dry runs (Principal only)", teacher: false, office: false, flags: ["LOCKED"] },
      prepare: { en: "Prepare the year change", bn: "বছর পরিবর্তনের প্রস্তুতি", desc: "Write next year's classes, sections, planned enrolments, admissions and class teachers (Principal only)", teacher: false, office: false, flags: ["LOCKED"] },
      undo: { en: "Undo the year change", bn: "বছর পরিবর্তন ফিরিয়ে নেওয়া", desc: "Cancel the preparation or reverse the cut-over (Principal only)", teacher: false, office: false, flags: ["LOCKED"] },
      cut_over: { en: "Switch the current academic year", bn: "চালু শিক্ষাবর্ষ বদলানো", desc: "Flip the school's current year at the year-change cut-over (Principal only)", teacher: false, office: false, flags: ["LOCKED"] },
    },
  },
  teaching_assignments: {
    group: "school_operations",
    en: "Teaching assignments",
    bn: "শিক্ষক বরাদ্দ",
    actions: {
      assign_class_teacher: { en: "Assign class teacher", bn: "শ্রেণি শিক্ষক ও সহকারী শিক্ষক বরাদ্দ", desc: "Set/clear a section's class teacher; support teachers; history", teacher: false, office: true, flags: [] },
      assign_homework_checker: { en: "Assign homework confirmers", bn: "বাড়ির কাজ চূড়ান্ত করার দায়িত্ব বরাদ্দ", desc: "Confirm delegate per section; school-wide supervisor flag", teacher: false, office: true, flags: [] },
      assign_subject_teacher: { en: "Assign subject teacher", bn: "বিষয় শিক্ষক বরাদ্দ", desc: "Grant/revoke teaching scope; routine teacher read", teacher: false, office: false, flags: ["ESCALATION"] },
      assign_supervisor: { en: "Assign oversight", bn: "তদারকি (দেখার) দায়িত্ব বরাদ্দ", desc: "Grant/revoke supervisory read scope", teacher: false, office: false, flags: ["ESCALATION"] },
    },
  },
  access_control: {
    group: "admin_and_access",
    en: "Access control",
    bn: "অনুমতি নিয়ন্ত্রণ",
    actions: {
      edit: { en: "Role & per-person permissions", bn: "ভূমিকা ও জনপ্রতি অনুমতি সাজানো", desc: "Roles tab, templates, per-user grant/revoke, effective access", teacher: false, office: false, flags: ["LOCKED"] },
      delegate: { en: "Delegated duties", bn: "বাড়তি দায়িত্ব (ডেলিগেশন) দেওয়া", desc: "Grant/revoke a delegation; list them", teacher: false, office: false, flags: ["LOCKED"] },
    },
  },
  view_as: {
    group: "admin_and_access",
    en: "View as another account",
    bn: "অন্যের অ্যাকাউন্ট দেখা",
    actions: {
      open: { en: "View as another account", bn: "অন্যের অ্যাকাউন্ট তার চোখে দেখা", desc: "Short-lived borrowed session (never the Principal)", teacher: false, office: false, flags: [] },
    },
  },
  staff_logins: {
    group: "admin_and_access",
    en: "Staff logins",
    bn: "কর্মীদের লগইন",
    actions: {
      view: { en: "See staff logins", bn: "কর্মীদের লগইন তালিকা দেখা", desc: "All staff accounts; credential candidates", teacher: false, office: false, flags: [] },
      create: { en: "Create a staff login", bn: "কর্মীর লগইন তৈরি", desc: "Provision from a staff record; email account", teacher: false, office: false, flags: ["ESCALATION"] },
      reset_password: { en: "Reset staff password", bn: "কর্মীর পাসওয়ার্ড রিসেট", desc: "New password, re-activate, clear lockout", teacher: false, office: false, flags: ["ESCALATION"] },
    },
  },
  audit_log: {
    group: "admin_and_access",
    en: "Audit log",
    bn: "অডিট লগ",
    actions: {
      view: { en: "Audit log", bn: "অডিট লগ দেখা", desc: "The school-wide event log", teacher: false, office: false, flags: [] },
      view_activity: { en: "One person's activity", bn: "একজনের কাজের ইতিহাস দেখা", desc: "A person's timeline", teacher: false, office: false, flags: [] },
    },
  },
  system_health: {
    group: "admin_and_access",
    en: "System health",
    bn: "সিস্টেমের অবস্থা",
    actions: {
      view: { en: "System health", bn: "সার্ভার ও স্টোরেজের অবস্থা দেখা", desc: "Storage, disk, egress, ticker, backups", teacher: false, office: false, flags: [] },
      // D-#967: the Gemini key + model every AI feature uses, set in the app instead of .env.
      // LOCKED: a key is a paid credential — Principal only, never delegable.
      // D-#1090 (AI-1): also the DeepSeek key + model and the per-feature AI settings.
      ai_key: { en: "AI keys, models & features", bn: "এআই কী, মডেল ও সুবিধা বদলানো", desc: "Save or clear the Gemini and DeepSeek keys and models, and choose which AI answers each AI feature and whether it is switched on", teacher: false, office: false, flags: ["LOCKED"] },
    },
  },
  // AI Assist (docs/prd-ai-assist.md). AI-3 (D-#1093): the AI rules — teachers read the
  // active standard (their training sheet); only the Principal writes and switches them.
  // AI-5 / AI-6 add the comment checker and the assistant actions here.
  ai_assist: {
    group: "teaching_and_trackers",
    en: "AI assist",
    bn: "এআই সহায়তা",
    actions: {
      read_rules: { en: "Read the AI comment standard", bn: "এআই-এর মন্তব্যের মানদণ্ড পড়া", desc: "The active comment standard and assistant rules (a training sheet)", teacher: true, office: true, flags: [] },
      edit_rules: { en: "Write AI rules", bn: "এআই-এর নিয়ম লেখা ও চালু করা", desc: "Write a new version of an AI rules document, switch one on, or switch a document off", teacher: false, office: false, flags: [] },
      // AI-5 (D-#1095): the comment checker — suggestions only; the writer decides what is saved.
      check_comment: { en: "AI comment check", bn: "এআই দিয়ে মন্তব্য যাচাই", desc: "Check a daily or class-test comment against the active standard before saving", teacher: true, office: true, flags: [] },
      // AI-6 (D-#1096/#1104): the teacher assistant — own conversations only.
      chat: { en: "AI teacher assistant", bn: "এআই সহকারীর সাথে আলাপ", desc: "Ask the AI about a chapter's lesson plan; see only your own conversations", teacher: true, office: true, flags: [] },
      // LOCKED (D-#1104): every teacher's conversations — the Principal, nobody else.
      read_all_chats: { en: "Read every assistant conversation", bn: "সব শিক্ষকের এআই আলাপ পড়া", desc: "Read any teacher's AI assistant conversation (teachers are told this on first use)", teacher: false, office: false, flags: ["LOCKED"] },
      // LOCKED (D-#1179): the de-identified log of every AI request and reply, for improving
      // the instructions / rules / standards — the Principal only; deleting it is manual.
      read_ai_log: { en: "Read the AI request & reply log", bn: "এআই-এর অনুরোধ ও উত্তরের লগ দেখা", desc: "Every comment check and assistant question as sent to the AI (names hidden) and its reply; export", teacher: false, office: false, flags: ["LOCKED"] },
      delete_ai_log: { en: "Delete AI log entries", bn: "এআই-এর লগ মুছে ফেলা", desc: "Delete one AI log entry, or every entry of a month / feature (audited)", teacher: false, office: false, flags: ["LOCKED"] },
    },
  },
  // AI Workspace (docs/prd-ai-workspace.md, W-1). The Principal only at launch (D-#1208): `use`
  // is off for Teacher / Office and is granted later from the matrix without code; `admin`
  // (every project, whoever its members) is LOCKED to the Principal.
  ai_workspace: {
    group: "content_and_books",
    en: "AI workspace",
    bn: "এআই কর্মক্ষেত্র",
    actions: {
      use: { en: "Use the AI workspace", bn: "এআই কর্মক্ষেত্র ব্যবহার", desc: "Create AI projects, add files and instructions, and work in the projects you are a member of", teacher: false, office: false, flags: [] },
      admin: { en: "Manage every AI project", bn: "সব এআই প্রকল্প পরিচালনা", desc: "Open, change or archive any AI project and its members, whoever created it", teacher: false, office: false, flags: ["LOCKED"] },
    },
  },
  // Data assistant (docs/prd-data-assistant-mcp.md, DA-1, D-#1537): read-only answers about the
  // school from curated tools, in the app and over Claude. These switches only open the door —
  // what each tool returns is decided by the screens' own permissions. Office `use` and `connect`
  // are OFF at ship (owner Q1/Q2): the Principal switches `use` on per person later; `audit`
  // (every person's tool-call log and connections) is LOCKED to the Principal.
  data_assistant: {
    group: "admin_and_access",
    en: "Data assistant",
    bn: "তথ্য সহকারী",
    actions: {
      use: { en: "Use the data assistant", bn: "তথ্য সহকারী ব্যবহার", desc: "Ask questions about school data in the app's data chat; answers show only what your own permissions allow", teacher: false, office: false, flags: [] },
      connect: { en: "Connect Claude", bn: "Claude-এর সঙ্গে সংযোগ", desc: "Let an outside chat (Claude) read school data as you, only what your own permissions allow", teacher: false, office: false, flags: [] },
      individual_pay: { en: "See one person's pay (data assistant)", bn: "ব্যক্তির বেতন দেখা (তথ্য সহকারী)", desc: "Let the data assistant show a named person's pay lines (gross, deductions, net). Needs payroll:view as well; monthly totals need only payroll:view (owner 13 Nov)", teacher: false, office: false, flags: [] },
      audit: { en: "Data assistant log & connections", bn: "তথ্য সহকারীর লগ দেখা", desc: "Read every person's data-assistant tool calls and connections, and disconnect anyone", teacher: false, office: false, flags: ["LOCKED"] },
    },
  },
  guardian_engagement: {
    group: "admin_and_access",
    en: "Guardian app usage",
    bn: "অভিভাবকদের অ্যাপ ব্যবহার",
    actions: {
      view: { en: "Guardian app usage", bn: "অভিভাবকদের অ্যাপ ব্যবহারের রিপোর্ট দেখা", desc: "Logins, views, inbox reads per family", teacher: false, office: false, flags: [] },
    },
  },
  my_account: {
    group: "admin_and_access",
    en: "My account",
    bn: "আমার অ্যাকাউন্ট",
    actions: {
      view: { en: "My account", bn: "আমার অ্যাকাউন্ট", desc: "me, my permissions/templates/scopes, my class teacher section, session refresh, end View-as", teacher: true, office: true, flags: ["SELF"] },
    },
  },
  // One switch per Reports-hub leaf (owner 2026-10-25, D-#846): each shows that one report for
  // the WHOLE school, so the Principal can hand a teacher exactly the reports she needs.
  reports: {
    group: "reports",
    en: "Reports",
    bn: "রিপোর্ট",
    actions: {
      hw_declare_pending: { en: "Homework declare pending", bn: "বাড়ির কাজ ঘোষণা বাকি", desc: "Which classes/subjects have not declared homework (whole school)", teacher: false, office: true, flags: [] },
      hw_issue_pending: { en: "Homework issue pending", bn: "বাড়ির কাজ ইস্যু বাকি", desc: "Declared but not confirmed/issued homework (whole school)", teacher: false, office: true, flags: [] },
      hw_lifecycle: { en: "Homework lifecycle report", bn: "বাড়ির কাজ লাইফসাইকেল রিপোর্ট", desc: "Per-teacher submitted, checked, returned and pending students (whole school)", teacher: false, office: true, flags: [] },
      hw_weekly_unsubmitted: { en: "Weekly unsubmitted homework", bn: "সাপ্তাহিক বাড়ির কাজ জমা-বাকি রিপোর্ট", desc: "Weekly unsubmitted list with guardian messages and wa.me links (whole school)", teacher: false, office: true, flags: [] },
      as_declare_pending: { en: "Assignment declare pending", bn: "অ্যাসাইনমেন্ট ঘোষণা বাকি", desc: "Rotation cells with no assignment declared (whole school)", teacher: false, office: true, flags: [] },
      as_deliver_pending: { en: "Assignment deliver pending", bn: "অ্যাসাইনমেন্ট ডেলিভারি বাকি", desc: "Declared but not delivered/issued assignments (whole school)", teacher: false, office: true, flags: [] },
      as_print_pending: { en: "Assignment print pending", bn: "অ্যাসাইনমেন্ট প্রিন্ট বাকি", desc: "Assignments still waiting for printing (whole school)", teacher: false, office: true, flags: [] },
      reconciliation: { en: "Reconciliation report", bn: "সমন্বয় রিপোর্ট", desc: "Day/week misses for both trackers in one view (whole school)", teacher: false, office: true, flags: [] },
      assignment_load: { en: "Assignment load", bn: "অ্যাসাইনমেন্ট লোড", desc: "Planned vs given assignment load per class (whole school)", teacher: false, office: true, flags: [] },
      class_note: { en: "Class note submissions", bn: "ক্লাস নোট জমা", desc: "Who has / has not written today's class notes (whole school)", teacher: false, office: true, flags: [] },
      class_test: { en: "Class-test report", bn: "ক্লাস টেস্ট রিপোর্ট", desc: "Class-test status: taken, results entered, published (whole school)", teacher: false, office: true, flags: [] },
      attendance: { en: "Absentee report", bn: "অনুপস্থিতির প্রতিবেদন", desc: "Absentees, unmarked sections, absent without application (whole school)", teacher: false, office: true, flags: [] },
      class_load: { en: "Teacher class load", bn: "শিক্ষকের ক্লাস লোড", desc: "Periods per teacher for a month (whole school)", teacher: false, office: true, flags: [] },
      // Owner 2026-10-26 (D-#861): every report that sat elsewhere (Admin hub, module homes) joins
      // the hub with its own switch; the module's own read keeps its old door too.
      attendance_ranking: { en: "Attendance ranking", bn: "উপস্থিতির ক্রম", desc: "Students and staff ranked by present % of the marked days (whole school)", teacher: false, office: true, flags: [] },
      guardian_claims: { en: "Guardian reports — unresolved", bn: "অভিভাবকের জানানো — অনিষ্পন্ন", desc: "Every open guardian \"done at home\" claim, longest waiting first (whole school; reminding stays work_claim:remind)", teacher: false, office: true, flags: [] },
      workload: { en: "Workload", bn: "কাজের চাপ", desc: "Every staff member's open tasks by day (whole staff)", teacher: false, office: true, flags: [] },
      live_classes: { en: "Today's class board", bn: "আজকের ক্লাস বোর্ড", desc: "Which class is running where, now (whole school)", teacher: false, office: true, flags: [] },
      class_test_dashboard: { en: "Class-test dashboard", bn: "ক্লাস টেস্ট ড্যাশবোর্ড", desc: "Every class test's stage, scripts and late results (whole school)", teacher: false, office: true, flags: [] },
      student_progress: { en: "Student progress", bn: "শিক্ষার্থীর অগ্রগতি", desc: "School overview, section boards and one student's progress (whole school)", teacher: false, office: true, flags: [] },
      revision_dashboard: { en: "Revision dashboard", bn: "রিভিশন ড্যাশবোর্ড", desc: "Saturday revision completeness, levels and trends (whole school)", teacher: false, office: true, flags: [] },
      lesson_progress: { en: "Lesson-plan progress", bn: "পাঠ পরিকল্পনার অগ্রগতি", desc: "How far each section is through its lesson plans (whole school)", teacher: false, office: true, flags: [] },
      review_progress: { en: "Reviewer progress", bn: "পর্যালোচনার অগ্রগতি", desc: "Question reviewers: what each was given and how they ruled (whole school)", teacher: false, office: true, flags: [] },
      reviewer_effectiveness: { en: "Reviewer effectiveness", bn: "রিভিউয়ার কার্যকারিতা", desc: "Classroom-observation reviewers' effectiveness (whole school)", teacher: false, office: true, flags: [] },
      teaching_note_comments: { en: "Outstanding suggestions", bn: "বাকি পরামর্শ", desc: "Teaching-note suggestions still open (whole library)", teacher: false, office: true, flags: [] },
      finance_dashboard: { en: "Finance dashboard", bn: "অর্থ ড্যাশবোর্ড", desc: "Year KPIs, YTD income statement, trends (whole school)", teacher: false, office: true, flags: [] },
      daily_snapshot: { en: "Daily snapshot", bn: "দৈনিক স্ন্যাপশট", desc: "One day's income, expense and cash position (whole school)", teacher: false, office: true, flags: [] },
      guardian_engagement: { en: "Guardian engagement", bn: "অভিভাবকদের ব্যবহার", desc: "Which families use the app and which screens nobody opens (names families — Principal by default)", teacher: false, office: false, flags: [] },
      // D-#905: the 23-Sep "What moves the marks" study, live. Principal by default — the
      // scatter carries one (unnamed) dot per child.
      marks_drivers: { en: "What moves the marks", bn: "নম্বর কীসে বাড়ে", desc: "Homework, assignments and attendance against class-test results, live over a rolling window (whole school)", teacher: false, office: false, flags: [] },
      // AI-7 (D-#1140): AI spend and comment-check quality per person — names staff and money, so Principal only.
      ai_usage: { en: "AI usage & comment quality", bn: "এআই ব্যবহার ও মন্তব্যের মান", desc: "AI spend by person, feature and model, the monthly budget, and each writer's comment-check results (whole school)", teacher: false, office: false, flags: [] },
      // Objective tree OT-4 (prd-objective-tree §8.2, mock 5): gold questions per tagged row; the
      // gaps become the brief for the next question batch. Principal + Office by default (owner
      // 2026-11-04); the module doors mastery:settings / mastery:review open it too.
      bank_coverage: { en: "Question-bank coverage", bn: "প্রশ্ন-ব্যাংক কভারেজ", desc: "Gold questions per tagged objective row of a class × subject, the empty rows, and the gaps as a brief for the next question batch (whole school)", teacher: false, office: true, flags: [] },
      // Storybook shelf SB-6 (D-#980, docs/prd-storybook-reading.md): one switch per tab of the
      // গল্পের বই রিপোর্ট screen. Office on by default — it runs the shelf.
      storybook_series: { en: "Storybooks by series", bn: "সিরিজ অনুযায়ী গল্পের বই", desc: "Reads, readers, read rate and waiting children per storybook series over a window", teacher: false, office: true, flags: [] },
      storybook_books: { en: "Storybooks by book", bn: "বই অনুযায়ী গল্পের বই", desc: "Reads and waiting per book, books to print a second copy of, books never borrowed", teacher: false, office: true, flags: [] },
      storybook_readers: { en: "Storybook readers", bn: "গল্পের বইয়ের পাঠক", desc: "Each child's reading and favourite type, children who stopped, preference by class and section (names children)", teacher: false, office: true, flags: [] },
      // Activity sheets AS-5: one switch per tab of the অ্যাক্টিভিটি শিট রিপোর্ট.
      activity_skills: { en: "Activity sheets by skill", bn: "দক্ষতা অনুযায়ী অ্যাক্টিভিটি শিট", desc: "Sheets done per skill area and level over a window", teacher: false, office: true, flags: [] },
      activity_sheets: { en: "Activity sheets by bank and sheet", bn: "ব্যাংক ও শিট অনুযায়ী", desc: "Popularity and completion per bank / level; sheets often returned incomplete", teacher: false, office: true, flags: [] },
      activity_students: { en: "Activity sheet students", bn: "শিক্ষার্থী অনুযায়ী অ্যাক্টিভিটি শিট", desc: "Each child's sheets, skill spread and level; sheets not returned (names children)", teacher: false, office: true, flags: [] },
      // Daily school report (D-#1050–#1055, docs/prd-daily-report.md): one switch per PART of
      // the 18:00 report, so the Principal can hand someone the whole report or only some parts.
      // Principal only by default (owner 2026-11-06); the share sheet grants them per person.
      daily_attendance: { en: "Daily report — attendance", bn: "দৈনিক প্রতিবেদন — উপস্থিতি", desc: "The attendance part of the daily report: present/absent, unmarked units (whole school)", teacher: false, office: false, flags: [] },
      daily_staff: { en: "Daily report — staff", bn: "দৈনিক প্রতিবেদন — কর্মী", desc: "Staff present/late/absent/on leave and unfilled cover (whole staff)", teacher: false, office: false, flags: [] },
      daily_teaching: { en: "Daily report — class notes", bn: "দৈনিক প্রতিবেদন — ক্লাস নোট", desc: "Class notes written and missing, observations (whole school)", teacher: false, office: false, flags: [] },
      daily_homework: { en: "Daily report — homework", bn: "দৈনিক প্রতিবেদন — বাড়ির কাজ", desc: "Homework declared, issued and missed per class (whole school)", teacher: false, office: false, flags: [] },
      daily_assignment: { en: "Daily report — assignments", bn: "দৈনিক প্রতিবেদন — অ্যাসাইনমেন্ট", desc: "Assignments declared, printed and handed out (whole school)", teacher: false, office: false, flags: [] },
      daily_class_test: { en: "Daily report — class tests", bn: "দৈনিক প্রতিবেদন — ক্লাস টেস্ট", desc: "Class tests taken, published and late (whole school)", teacher: false, office: false, flags: [] },
      daily_mistakes: { en: "Daily report — staff mistakes", bn: "দৈনিক প্রতিবেদন — কর্মীর ভুল", desc: "New staff-mistake entries by tier; the Principal's own entries are never shown to others (D-#1000)", teacher: false, office: false, flags: [] },
      daily_work_board: { en: "Daily report — work board", bn: "দৈনিক প্রতিবেদন — কাজের বোর্ড", desc: "Tasks due today done or still open, older overdue tasks (whole staff)", teacher: false, office: false, flags: [] },
      daily_office: { en: "Daily report — office desk", bn: "দৈনিক প্রতিবেদন — অফিস ডেস্ক", desc: "Print queue, comments waiting for review (whole school)", teacher: false, office: false, flags: [] },
      daily_guardians: { en: "Daily report — guardians", bn: "দৈনিক প্রতিবেদন — অভিভাবক", desc: "Families active today and guardian claims left waiting", teacher: false, office: false, flags: [] },
      daily_finance: { en: "Daily report — finance", bn: "দৈনিক প্রতিবেদন — অর্থ", desc: "Today's income, expense and closing balance (whole school)", teacher: false, office: false, flags: [] },
      daily_system: { en: "Daily report — system", bn: "দৈনিক প্রতিবেদন — সিস্টেম", desc: "Backups and the reminder clock", teacher: false, office: false, flags: [] },
      daily_share: { en: "Share the daily report", bn: "দৈনিক প্রতিবেদন শেয়ার করা", desc: "Give or remove parts of the daily report for one person, with an optional end date", teacher: false, office: false, flags: ["PRINCIPAL_DEFAULT"] },
      daily_settings: { en: "Daily report settings", bn: "দৈনিক প্রতিবেদনের সেটিংস", desc: "Send time and which parts count in the headline", teacher: false, office: false, flags: ["PRINCIPAL_DEFAULT"] },
      // 2027 academic loop (docs/prd-academic-loop-2027.md §6, D-#1678), declared ahead of AL-13.
      loop_health: { en: "Loop health", bn: "শিক্ষাচক্রের অবস্থা", desc: "The academic-loop health page and the 2027 readiness list", teacher: false, office: true, flags: [] },
    },
  },
} as const satisfies Record<string, CatalogueFeature>;

export type FeatureKey = keyof typeof FEATURE_CATALOGUE;
type Cat = typeof FEATURE_CATALOGUE;
/** Every catalogued permission, `feature:action`. */
export type CataloguePermission = {
  [F in FeatureKey]: `${F}:${keyof Cat[F]["actions"] & string}`;
}[FeatureKey];

/** The catalogued permissions in catalogue order. */
export const CATALOGUE_PERMISSIONS: readonly CataloguePermission[] = (Object.keys(FEATURE_CATALOGUE) as FeatureKey[]).flatMap(
  (f) => Object.keys(FEATURE_CATALOGUE[f].actions).map((a) => `${f}:${a}` as CataloguePermission),
);

/** Look up one action's definition. */
export function catalogueAction(perm: CataloguePermission): CatalogueAction {
  const [f, a] = perm.split(":") as [FeatureKey, string];
  return (FEATURE_CATALOGUE[f].actions as Record<string, CatalogueAction>)[a];
}

/** Old (pre-PM) permission → the catalogue actions it covered (docs/permission-catalogue/
 *  legacy-expansion.md table 1). `any` applies wherever the old permission is held;
 *  `adminTemplate` only when the holder also acts as PRINCIPAL or OFFICE (it covered that
 *  part only together with an isAdminStaff check). Used to expand per-user grants/revokes
 *  still stored under old names (read-time, D-#795) and by the ship-day equality check. */
export const LEGACY_PERMISSION_EXPANSION: Record<string, { any: readonly CataloguePermission[]; adminTemplate?: readonly CataloguePermission[] }> = {
  // Retired catalogue actions (D-#846): they gated only report screens and became one switch
  // per report. Stored role edits / per-person arrays / old app bundles may still name them.
  "homework:view_reports": { any: ["reports:hw_declare_pending","reports:hw_issue_pending","reports:hw_lifecycle","reports:reconciliation"] },
  "assignment:view_reports": { any: ["reports:assignment_load","reports:as_declare_pending","reports:as_deliver_pending","reports:as_print_pending","reports:reconciliation"] },
  "homework:remind": { any: ["reports:hw_weekly_unsubmitted"] },
  "mastery:read": { any: ["mastery:view"] },
  "mastery:enter": { any: ["mastery:enter_results", "mastery:create"] },
  "mastery:manage": { any: ["mastery:settings", "mastery:delete"] },
  "mastery:approve": { any: ["mastery:approve"] },
  "content:read": { any: ["lesson_plans:view"] },
  "content:import": { any: ["lesson_plans:import","question_bank:import"] },
  "content:assign_review": { any: ["plan_review:assign","question_review:assign","question_review:view_all"] },
  "content:review": { any: ["plan_review:review","question_review:review"] },
  "content:promote_gold": { any: ["plan_review:approve","question_review:publish"] },
  "question:read": { any: ["question_bank:view"] },
  "question:select": { any: ["question_sets:create"] },
  "question:manage": { any: ["question_bank:edit","question_bank:delete"] },
  "set:read": { any: ["question_sets:view","question_sets:export"] },
  "set:assemble": { any: ["question_sets:create"] },
  "set:export": { any: [] },
  "tracker:read": { any: ["homework:view","assignment:view","assignment_gift:view","class_test:view","class_test_script:view","set_tracker:view","student_profile:view","student_profile:export","saturday_revision:view","vocab_test:view","monthly_report:view","archive:view"] },
  "tracker:write": { any: ["homework:declare","homework:issue","homework:mark_submitted","homework:check","homework:return","homework:confirm_day","homework:undo","assignment:declare","assignment:issue","assignment:mark_submitted","assignment:check","assignment:resubmit","assignment:return","assignment:undo","work_claim:reject","class_test:view","class_test:create","class_test:register","class_test:edit","class_test:enter_results","class_test_question:create","class_test_script:return","set_tracker:enter_results","saturday_revision:enter_results","saturday_revision:correct","saturday_revision:send","vocab_test:edit","vocab_test:create","vocab_test:enter_results","student_comments:create","parents_meeting:write_notes","printing:create","archive:create","worksheets:create","worksheets:send"] },
  "tracker:export": { any: [] },
  "gift:manage": { any: ["assignment_gift:view","assignment_gift:view_all","assignment_gift:issue"] },
  "homework:void": { any: ["homework:delete"] },
  "routine:read": { any: ["routine:view","class_note:view","class_note:create","class_note:edit","lesson_progress:view"] },
  "routine:manage": { any: ["routine:view_all","routine:edit","routine:edit_calendar","routine:settings","cover:assign","class_note:view_all","class_note:edit_all","class_note:delete","lesson_progress:view_all"] },
  "attendance:mark": { any: ["attendance:mark"] },
  "attendance:manage": { any: ["attendance:view","attendance:view_all","attendance:edit","attendance:assign","attendance:record_leave","attendance:remind","staff_attendance:upload","staff_attendance:view_all"] },
  "library:read": { any: ["library:view"] },
  "library:manage": { any: ["library:lend","library:return","library:remind","library:edit_all","library:edit","library:settings","library:assign"] },
  "chat:read": { any: ["chat:view"] },
  "chat:write": { any: ["chat:send","chat:send_notice"] },
  "chat:manage": { any: ["chat:create","chat:edit","chat:publish","chat:send_notice_all"] },
  "chat:oversee": { any: ["chat:view_all"] },
  "roster:manage": { any: ["students:view_all","students:create","students:edit","classes_sections:create","classes_sections:merge_split","classes_sections:settings","teaching_assignments:assign_class_teacher","teaching_assignments:assign_homework_checker","assignment:settings","reports:assignment_load","assignment:confirm_week","class_test:edit_all","class_test:delete","class_test:publish","class_test:revoke","class_test_question:prepare","class_test_question:delete","class_test_script:view","class_test_script:scan","class_test_script:publish","class_test_script:hand_back","printing:view_all","printing:process","archive:view","archive:create","archive:approve","archive:lend","archive:void","archive:delete","archive:settings","vocab_test:assign","student_comments:review","student_comments:send","parents_meeting:view","parents_meeting:create","parents_meeting:send","parents_meeting:mark_attendance","parents_meeting:assign","parents_meeting:review","parents_meeting:view_brief","improvement_plan:view_all","improvement_plan:create","improvement_plan:edit","improvement_plan:assign","improvement_plan:edit_all","teaching_notes:upload","teaching_notes:review","english_drive:upload","worksheets:create","worksheets:send","worksheets:edit_all","worksheets:edit","worksheets:settings"] },
  "staff:manage": { any: ["staff_records:view","staff_records:create","staff_records:edit","staff_records:confirm","staff_letters:view","staff_letters:issue","staff_letters:void","offboarding:view","offboarding:create","offboarding:edit","offboarding:revoke","offboarding:issue","offboarding:cancel"] },
  "leave:manage": { any: ["leave:view_all","leave:approve","leave:create","leave:settings","cover:view_all","cover:approve"] },
  "payroll:manage": { any: ["payroll:view","payroll:edit","payroll:prepare","payroll:export","salary_advance:view","hr_policy:view","hr_policy:settings","offboarding:prepare"] },
  "payroll:approve": { any: ["payroll:approve","salary_advance:issue","salary_advance:settle","offboarding:settle"] },
  "performance:manage": { any: ["appraisal:view_all","appraisal:observe","appraisal:prepare","appraisal:log_cpd","conduct:view_all","conduct:create","conduct:record_hearing","grievance:view_all","grievance:resolve"] },
  "performance:signoff": { any: ["appraisal:sign_off","conduct:sign_off"] },
  "guardian:link": { any: ["guardians:view_all","guardians:create","guardians:link","guardians:reset_password"] },
  "message:dispatch": { any: ["set_tracker:remind","vocab_test:send"], adminTemplate: ["assignment:remind","class_test:remind","saturday_revision:remind"] },
  "user:manage": { any: ["staff_logins:view","staff_logins:create","staff_logins:reset_password","teaching_assignments:assign_subject_teacher","teaching_assignments:assign_supervisor","cover:assign_proxy"] },
  "user:view_as": { any: ["view_as:open"] },
  "audit:read": { any: ["audit_log:view","audit_log:view_activity","system_health:view","guardian_engagement:view"] },
  "template:manage": { any: ["message_templates:view","message_templates:edit"] },
  "access:manage": { any: ["access_control:edit","access_control:delegate"] },
  "observation:upload": { any: ["classroom_observation:upload","classroom_observation:assign","free_mixing_review:assign"], adminTemplate: ["classroom_observation:view_all"] },
  "observation:review": { any: ["classroom_observation:review","free_mixing_review:review"] },
  "observation:read": { any: ["classroom_observation:view"] },
  "observation:manage": { any: ["classroom_observation:assign","classroom_observation:edit","classroom_observation:publish","classroom_observation:schedule","classroom_observation:settings","classroom_observation:view_reports","free_mixing_review:view_all"] },
  "finance:manage": { any: ["finance_ledger:view","finance_ledger:create","finance_ledger:reverse","finance_ledger:request_undo","finance_ledger:fee_plan","finance_ledger:settings","finance_ledger:remind","finance_reports:view","budget:view","budget:edit","fee_support:view","fee_support:edit","fee_support:create","qard:view","qard:create","qard:edit","reconciliation:view","reconciliation:create"] },
  "report:release": { any: [], adminTemplate: ["monthly_report:view_all","monthly_report:create","monthly_report:export","monthly_report:release"] },
  "book:read": { any: ["book_production:view"] },
  "book:author": { any: ["book_production:author"] },
  "book:illustrate": { any: ["book_production:illustrate"] },
  "book:review": { any: ["book_production:review"] },
  "book:review_senior": { any: ["book_production:approve"] },
  "book:assemble": { any: ["book_production:assemble"] },
  "book:manage": { any: ["book_production:create","book_production:settings","book_production:assign"] },
  "exam:manage": { any: ["exam_syllabus:settings","exam_syllabus:edit"], adminTemplate: ["exam_syllabus:view_all"] },
  "exam:read": { any: ["exam_syllabus:view"] },
  "scholarship:manage": { any: ["scholarship_practice:create","scholarship_practice:enter_results","scholarship_practice:settings"], adminTemplate: ["scholarship_practice:delete","scholarship_practice:select_candidates","scholarship_practice:edit_all"] },
  "scholarship:read": { any: ["scholarship_practice:view"] },
  "tasks:assign": { any: ["work_board:view_all","work_board:assign","work_board:cover_desk"] },
};

/** Delegated duty → the catalogue actions it covers today (D-#592 "a duty covers its whole
 *  tail"). The delegate must ALSO hold each of these to act (D-#484/#794): a delegation
 *  widens WHERE, never WHAT. */
/** Catalogue actions that were retired and replaced (D-#846). They are listed with the legacy
 *  names in vocab.ts so stored data that still names them stays valid; role edits naming one are
 *  translated through LEGACY_PERMISSION_EXPANSION, and `myPermissions` keeps answering it for
 *  app bundles from before the change. */
export const RETIRED_CATALOGUE_ACTIONS = ["homework:view_reports", "assignment:view_reports", "homework:remind"] as const;

export const DELEGATED_ACTION_PERMISSIONS: Record<string, readonly CataloguePermission[]> = {
  declare_homework: ["homework:declare","homework:undo"],
  submit_homework: ["homework:mark_submitted","homework:undo"],
  check_homework: ["homework:check","homework:return","homework:undo"],
  declare_assignment: ["assignment:declare","assignment:issue","assignment:undo"],
  submit_assignment: ["assignment:mark_submitted","assignment:undo"],
  check_assignment: ["assignment:check","assignment:resubmit","assignment:return","assignment:declare","assignment:undo"],
  enter_classtest_result: ["class_test:enter_results"],
  confirm_homework_day: ["homework:confirm_day"],
};
