// Executed verification for the /shared vocab. Run:
//   npx tsx skills/_tools/verify_shared_vocab.mjs docs/import-contract.schema.json
// Proves (a) mirrored enums equal the envelope JSON Schema, (b) RBAC invariants hold.
// Consumes the TypeScript source of truth directly (no build step) via the tsx runner.
import fs from "node:fs";
import * as V from "../../shared/vocab.ts";

const SCHEMA = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
const P = SCHEMA.properties, D = SCHEMA.$defs;

let fails = 0;
const eq = (a, b) => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());
function check(name, cond) { console.log(`  ${cond ? "PASS" : "FAIL"}  ${name}`); if (!cond) fails++; }

console.log("=== A. mirrored enums match the envelope schema ===");
const nonPlanSubj = (SCHEMA.allOf || []).find((b) => JSON.stringify(b.if || {}).includes("question_set"));
check("subject (plans: root enum)", eq(V.CONTENT_PLAN_SUBJECTS, P.subject.enum));
check("subject ARABIC is plan-only (SUBJECTS excludes it; allOf rule bars it from non-plans)", !V.SUBJECTS.includes("ARABIC") && V.CONTENT_PLAN_SUBJECTS.includes("ARABIC") && nonPlanSubj?.then?.properties?.subject?.not?.const === "ARABIC");
check("doc_type",       eq(V.DOC_TYPES,       P.doc_type.enum));
check("curation_tag",   eq(V.CURATION_TAGS,   P.curation_tag.enum));
check("review_status",  eq(V.REVIEW_STATUSES, P.review_status.enum));
check("bloom_level",    eq(V.BLOOM_LEVELS,    D.bloomLevelEN.enum));
check("difficulty",     eq(V.DIFFICULTIES,    P.tags.properties.difficulty.enum));
check("question_type",  eq(V.QUESTION_TYPES,  D.questionPayload.properties.question_type.enum));
check("paper_role",     eq(V.PAPER_ROLES,     P.tags.properties.paper_role.enum));
check("source_project", eq(V.SOURCE_PROJECTS, P.provenance.properties.source_project.enum));
check("anchor_word",    eq(V.ANCHOR_WORDS,    D.addressBlock.properties.anchor_word.enum));
// D-#1642: the root range is the PLAN axis (-1..6); the allOf rule pins question/stimulus/question_set to CLASS_LEVEL_MIN.
const nonPlanRule = (SCHEMA.allOf || []).find((b) => JSON.stringify(b.if || {}).includes("question_set"));
check("class_level min/max (plans: root)", V.CONTENT_PLAN_CLASS_LEVEL_MIN === P.class_level.minimum && V.CLASS_LEVEL_MAX === P.class_level.maximum
  && V.CONTENT_PLAN_CLASS_LEVELS[0] === V.CONTENT_PLAN_CLASS_LEVEL_MIN && V.CONTENT_PLAN_CLASS_LEVELS.at(-1) === V.CLASS_LEVEL_MAX);
check("class_level min (non-plans: allOf rule)", nonPlanRule?.then?.properties?.class_level?.minimum === V.CLASS_LEVEL_MIN);

console.log("=== B. RBAC invariants ===");
const allRolePerms = Object.values(V.ROLE_PERMISSIONS).flat();
check("every granted perm is a declared PERMISSION", allRolePerms.every((p) => V.PERMISSIONS.includes(p)));
check("PERMISSION_BUILD_STATUS covers every PERMISSION", V.PERMISSIONS.every((p) => p in V.PERMISSION_BUILD_STATUS));
check("default-deny: unknown perm on a real role", V.roleHasPermission("TEACHER", "nonsense:perm") === false);
check("default-deny: unknown role", V.roleHasPermission("GHOST", "content:read") === false);
check("PRINCIPAL has user:manage + audit:read", V.roleHasPermission("PRINCIPAL", "user:manage") && V.roleHasPermission("PRINCIPAL", "audit:read"));
check("TEACHER lacks user:manage / audit:read / content:import", !["user:manage","audit:read","content:import"].some((p) => V.roleHasPermission("TEACHER", p)));
check("TEACHER can read content + assemble + write trackers", ["content:read","set:assemble","tracker:write"].every((p) => V.roleHasPermission("TEACHER", p)));
check("OFFICE = roster/staff/leave/payroll/performance/guardian/message/import/assign_review/question(read+manage)/routine/attendance/library/chat/observation/finance/report/gift/homework-void/exam/scholarship/mastery-read/tasks", eq(V.ROLE_PERMISSIONS.OFFICE, ["roster:manage","staff:manage","leave:manage","payroll:manage","performance:manage","guardian:link","message:dispatch","content:import","content:assign_review","question:read","question:manage","routine:read","routine:manage","attendance:manage","library:read","library:manage","chat:read","chat:write","chat:manage","observation:upload","observation:read","observation:manage","finance:manage","report:release","gift:manage","homework:void","exam:manage","exam:read","scholarship:manage","scholarship:read","mastery:read","tasks:assign"]));
// question:manage is the desk's correction power, NOT a teaching one (D-#548): Office and the
// Principal hold it; a TEACHER — reviewer included — must still go through a review verdict.
check("question:manage is Principal + Office only; TEACHER and GUARDIAN never", V.roleHasPermission("PRINCIPAL","question:manage") && V.roleHasPermission("OFFICE","question:manage") && !V.roleHasPermission("TEACHER","question:manage") && !V.roleHasPermission("GUARDIAN","question:manage"));
// Office can open the bank it is allowed to correct, but assembling a set stays a teaching call.
check("OFFICE reads questions but does not select them for sets", V.roleHasPermission("OFFICE","question:read") && !V.roleHasPermission("OFFICE","question:select"));
check("routine: PRINCIPAL+OFFICE manage, TEACHER read-only, GUARDIAN none", V.roleHasPermission("PRINCIPAL","routine:manage") && V.roleHasPermission("OFFICE","routine:manage") && V.roleHasPermission("TEACHER","routine:read") && !V.roleHasPermission("TEACHER","routine:manage") && !V.roleHasPermission("GUARDIAN","routine:read"));
check("TEACHER has content:review (reviewer APPROVE), lacks assign/promote", V.roleHasPermission("TEACHER","content:review") && !["content:assign_review","content:promote_gold"].some((p) => V.roleHasPermission("TEACHER", p)));
check("GUARDIAN only has guardian:read_child", eq(V.permissionsForRole("GUARDIAN"), ["guardian:read_child"]));
check("no role can write audit (audit:write undeclared)", !V.PERMISSIONS.includes("audit:write"));
check("NO pipeline perms remain — every permission is BUILD (chat:oversee flipped at M-6 per D-#111; chat:manage at M-2 per D-#98)", eq(V.PERMISSIONS.filter((p) => V.PERMISSION_BUILD_STATUS[p] !== "build"), []));
// Exams EX-1..EX-9 (D-#375–#382), ported 2026-11-11 onto the permission catalogue (D-#799): the
// July legacy exam:manage/custody/mark/read became exam_results:* and exam_custody:*.
check("exams: Office runs the cycle (settings/assign/edit_all/reopen/comment) but PUBLISH is the Principal's only (D-#1435), TEACHER marks an assigned paper but never manages, GUARDIAN none (D-#375)",
  ["PRINCIPAL","OFFICE"].every((r) => ["exam_results:settings","exam_results:assign","exam_results:edit_all"].every((p) => V.roleHasPermission(r, p)))
  && V.roleHasPermission("PRINCIPAL","exam_results:publish")
  && !V.roleHasPermission("OFFICE","exam_results:publish")
  && V.roleHasPermission("TEACHER","exam_results:enter_marks")
  && !["exam_results:settings","exam_results:assign","exam_results:edit_all","exam_results:reopen","exam_results:comment","exam_results:publish"].some((p) => V.roleHasPermission("TEACHER", p))
  && !V.roleHasPermission("OFFICE","exam_results:enter_marks")
  && V.CATALOGUE_PERMISSIONS.filter((p) => p.startsWith("exam_results:") || p.startsWith("exam_custody:")).every((p) => !V.roleHasPermission("GUARDIAN", p)));

console.log("=== C. label maps total over their enums ===");
const total = (labels, keys) => keys.every((k) => typeof labels[k] === "string" && labels[k].length > 0);
check("SUBJECT_LABELS_BN total",     total(V.SUBJECT_LABELS_BN, V.SUBJECTS));
check("DOC_TYPE_LABELS_BN total",    total(V.DOC_TYPE_LABELS_BN, V.DOC_TYPES));
check("CURATION_TAG_LABELS_BN total",total(V.CURATION_TAG_LABELS_BN, V.CURATION_TAGS));
check("DIFFICULTY_LABELS_BN total",  total(V.DIFFICULTY_LABELS_BN, V.DIFFICULTIES));
check("PAPER_ROLE_LABELS_BN total",  total(V.PAPER_ROLE_LABELS_BN, V.PAPER_ROLES));
check("REVIEW_STATUS_LABELS_BN total",total(V.REVIEW_STATUS_LABELS_BN, V.REVIEW_STATUSES));
check("REVIEW_VERDICT_LABELS_BN total",total(V.REVIEW_VERDICT_LABELS_BN, V.REVIEW_VERDICTS));
check("SET_TYPE_LABELS_BN total",    total(V.SET_TYPE_LABELS_BN, V.SET_TYPES));
check("TRACKER_KIND_LABELS_BN total",total(V.TRACKER_KIND_LABELS_BN, V.TRACKER_KINDS));
check("SET_TYPE_TO_TRACKER total + valid", V.SET_TYPES.every((s) => V.TRACKER_KINDS.includes(V.SET_TYPE_TO_TRACKER[s])));
check("HR_CATEGORY_LABELS_BN total",       total(V.HR_CATEGORY_LABELS_BN, V.HR_CATEGORIES));
check("EMPLOYMENT_TYPE_LABELS_BN total",   total(V.EMPLOYMENT_TYPE_LABELS_BN, V.EMPLOYMENT_TYPES));
check("EMPLOYMENT_STATUS_LABELS_BN total", total(V.EMPLOYMENT_STATUS_LABELS_BN, V.EMPLOYMENT_STATUSES));
check("HW_SUBJECT_LABELS_BN total",        total(V.HW_SUBJECT_LABELS_BN, V.HW_SUBJECTS));
check("HW_SUBJECTS superset of the five NCTB general subjects (content SUBJECTS adds ICT/BAN2/ENG2, D-#1310)",  V.NCTB_GENERAL_SUBJECTS.every((s) => V.HW_SUBJECTS.includes(s)) && V.NCTB_GENERAL_SUBJECTS.every((s) => V.SUBJECTS.includes(s)));
check("2027 content subjects ISLAM ICT BAN2 ENG2 in SUBJECTS; REF19_OPTIONAL_SUBJECTS = ISLAM, ICT (D-#1310/#1311)", ["ISLAM", "ICT", "BAN2", "ENG2"].every((s) => V.SUBJECTS.includes(s)) && eq(V.REF19_OPTIONAL_SUBJECTS, ["ISLAM", "ICT"]));
check("LIFECYCLE_STATE_LABELS_BN total",   total(V.LIFECYCLE_STATE_LABELS_BN, V.LIFECYCLE_STATES));
check("HW_RESULT_LABELS_BN total",         total(V.HW_RESULT_LABELS_BN, V.HW_RESULTS));
check("RECON_STATE_LABELS_BN total",       total(V.RECON_STATE_LABELS_BN, V.RECON_STATES));
check("TRIM_RANK_LABELS_BN total",         total(V.TRIM_RANK_LABELS_BN, V.TRIM_RANKS));
check("HW locked figures (120/120/40/20)", V.HW_DAILY_CEILING_MIN === 120 && V.HW_DAILY_FLOOR_MIN === 120 && V.HW_SUBJECT_BAND_MAX_MIN === 40 && V.HW_DEFAULT_TIME_DECL_MIN === 20);

console.log("=== C.2 English label maps total over their enums (bilingual UI) ===");
check("ROSTER_CLASS_LABELS_EN total",      total(V.ROSTER_CLASS_LABELS_EN, V.ROSTER_CLASS_LEVELS));
check("SUBJECT_LABELS_EN total",           total(V.SUBJECT_LABELS_EN, V.SUBJECTS));
check("DOC_TYPE_LABELS_EN total",          total(V.DOC_TYPE_LABELS_EN, V.DOC_TYPES));
check("CURATION_TAG_LABELS_EN total",      total(V.CURATION_TAG_LABELS_EN, V.CURATION_TAGS));
check("DIFFICULTY_LABELS_EN total",        total(V.DIFFICULTY_LABELS_EN, V.DIFFICULTIES));
check("PAPER_ROLE_LABELS_EN total",        total(V.PAPER_ROLE_LABELS_EN, V.PAPER_ROLES));
check("REVIEW_STATUS_LABELS_EN total",     total(V.REVIEW_STATUS_LABELS_EN, V.REVIEW_STATUSES));
check("REVIEW_VERDICT_LABELS_EN total",    total(V.REVIEW_VERDICT_LABELS_EN, V.REVIEW_VERDICTS));
check("SET_TYPE_LABELS_EN total",          total(V.SET_TYPE_LABELS_EN, V.SET_TYPES));
check("TRACKER_KIND_LABELS_EN total",      total(V.TRACKER_KIND_LABELS_EN, V.TRACKER_KINDS));
check("HR_CATEGORY_LABELS_EN total",       total(V.HR_CATEGORY_LABELS_EN, V.HR_CATEGORIES));
check("EMPLOYMENT_TYPE_LABELS_EN total",   total(V.EMPLOYMENT_TYPE_LABELS_EN, V.EMPLOYMENT_TYPES));
check("EMPLOYMENT_STATUS_LABELS_EN total", total(V.EMPLOYMENT_STATUS_LABELS_EN, V.EMPLOYMENT_STATUSES));
check("HW_SUBJECT_LABELS_EN total",        total(V.HW_SUBJECT_LABELS_EN, V.HW_SUBJECTS));
check("LIFECYCLE_STATE_LABELS_EN total",   total(V.LIFECYCLE_STATE_LABELS_EN, V.LIFECYCLE_STATES));
check("HW_RESULT_LABELS_EN total",         total(V.HW_RESULT_LABELS_EN, V.HW_RESULTS));
check("RECON_STATE_LABELS_EN total",       total(V.RECON_STATE_LABELS_EN, V.RECON_STATES));
check("TRIM_RANK_LABELS_EN total",         total(V.TRIM_RANK_LABELS_EN, V.TRIM_RANKS));

console.log("=== C.3 Routine/timetable label maps + invariants (D-#46–#57) ===");
check("DAY_OF_WEEK_LABELS_BN total",       total(V.DAY_OF_WEEK_LABELS_BN, V.DAYS_OF_WEEK));
check("DAY_OF_WEEK_LABELS_EN total",       total(V.DAY_OF_WEEK_LABELS_EN, V.DAYS_OF_WEEK));
check("DAY_TYPE_LABELS_BN total",          total(V.DAY_TYPE_LABELS_BN, V.DAY_TYPES));
check("DAY_TYPE_LABELS_EN total",          total(V.DAY_TYPE_LABELS_EN, V.DAY_TYPES));
check("PERIOD_TRACK_LABELS_BN total",      total(V.PERIOD_TRACK_LABELS_BN, V.PERIOD_TRACKS));
check("PERIOD_TRACK_LABELS_EN total",      total(V.PERIOD_TRACK_LABELS_EN, V.PERIOD_TRACKS));
check("SEASON_LABELS_BN total",            total(V.SEASON_LABELS_BN, V.SEASONS));
check("SEASON_LABELS_EN total",            total(V.SEASON_LABELS_EN, V.SEASONS));
check("HOLIDAY_TYPE_LABELS_BN total",      total(V.HOLIDAY_TYPE_LABELS_BN, V.HOLIDAY_TYPES));
check("HOLIDAY_TYPE_LABELS_EN total",      total(V.HOLIDAY_TYPE_LABELS_EN, V.HOLIDAY_TYPES));
check("GROUP_GENDER_LABELS_BN total",      total(V.GROUP_GENDER_LABELS_BN, V.GROUP_GENDERS));
check("GROUP_GENDER_LABELS_EN total",      total(V.GROUP_GENDER_LABELS_EN, V.GROUP_GENDERS));
check("ROUTINE_SUBJECT_LABELS_BN total",   total(V.ROUTINE_SUBJECT_LABELS_BN, V.ROUTINE_SUBJECTS));
check("ROUTINE_SUBJECT_LABELS_EN total",   total(V.ROUTINE_SUBJECT_LABELS_EN, V.ROUTINE_SUBJECTS));
check("ROUTINE_SUBJECTS superset of HW_SUBJECTS", V.HW_SUBJECTS.every((s) => V.ROUTINE_SUBJECTS.includes(s)));
check("ROUTINE_SUBJECTS adds QURAN",       V.ROUTINE_SUBJECTS.includes("QURAN") && !V.HW_SUBJECTS.includes("QURAN"));
check("ROUTINE_SUBJECTS_CLASS3_PLUS ⊂ ROUTINE_SUBJECTS", V.ROUTINE_SUBJECTS_CLASS3_PLUS.every((s) => V.ROUTINE_SUBJECTS.includes(s)));
check("Class 6 teaching side (YC-3, D-#1480): roster 6, ICT/BAN2/ENG2 in the homework + routine lists, paper names in C6 only",
  V.ROSTER_CLASS_LEVELS.includes(6) && V.ROSTER_CLASS_LEVEL_MAX === 6 && V.ROSTER_CLASS_LABELS_BN[6] === "ষষ্ঠ শ্রেণি" &&
  V.CLASS6_PLUS_SUBJECTS.every((s) => V.HW_SUBJECTS.includes(s) && V.ROUTINE_SUBJECTS.includes(s)) &&
  V.subjectLabel("BAN2", 6) === "বাংলা দ্বিতীয় পত্র" && V.subjectLabel("BAN", 6) === "বাংলা প্রথম পত্র" &&
  V.subjectLabel("BAN", 3) === "বাংলা" && V.subjectLabel("ENG", 5) === "ইংরেজি" &&
  !V.subjectsForClassLevel(V.ROUTINE_SUBJECTS, 5).includes("ICT") && V.subjectsForClassLevel(V.ROUTINE_SUBJECTS, 6).includes("ENG2"));
check("DAYS_OF_WEEK index-aligned to getDay (7 days, SUN first)", V.DAYS_OF_WEEK.length === 7 && V.DAYS_OF_WEEK[0] === "SUN" && V.DAYS_OF_WEEK[6] === "SAT");

console.log("=== C.4 Attendance label maps + RBAC invariants (D-#63–#67) ===");
check("TEACHER_ATTENDANCE_STATUS_LABELS_BN total", total(V.TEACHER_ATTENDANCE_STATUS_LABELS_BN, V.TEACHER_ATTENDANCE_STATUSES));
check("TEACHER_ATTENDANCE_STATUS_LABELS_EN total", total(V.TEACHER_ATTENDANCE_STATUS_LABELS_EN, V.TEACHER_ATTENDANCE_STATUSES));
check("ATTENDANCE_REMINDER_TIER_LABELS_BN total",  total(V.ATTENDANCE_REMINDER_TIER_LABELS_BN, V.ATTENDANCE_REMINDER_TIERS));
check("ATTENDANCE_REMINDER_TIER_LABELS_EN total",  total(V.ATTENDANCE_REMINDER_TIER_LABELS_EN, V.ATTENDANCE_REMINDER_TIERS));
check("reminder tiers are exactly T1210/T1245/T1400 (D-#65)", eq(V.ATTENDANCE_REMINDER_TIERS, ["T1210","T1245","T1400"]));
check("attendance: PRINCIPAL+OFFICE manage (not mark), TEACHER mark (not manage), GUARDIAN none",
  V.roleHasPermission("PRINCIPAL","attendance:manage") && !V.ROLE_PERMISSIONS.PRINCIPAL.includes("attendance:mark") && // PM: the Principal now holds the catalogue action attendance:mark, still gated by the marker-of-the-day designation (D-#797)
 
  V.roleHasPermission("OFFICE","attendance:manage") && !V.roleHasPermission("OFFICE","attendance:mark") &&
  V.roleHasPermission("TEACHER","attendance:mark") && !V.roleHasPermission("TEACHER","attendance:manage") &&
  !V.roleHasPermission("GUARDIAN","attendance:mark") && !V.roleHasPermission("GUARDIAN","attendance:manage"));

console.log("=== C.5 Notification kinds + own-row posture (D-#72–#75) ===");
check("NOTIFICATION_KIND_LABELS_BN total", total(V.NOTIFICATION_KIND_LABELS_BN, V.NOTIFICATION_KINDS));
check("NOTIFICATION_KIND_LABELS_EN total", total(V.NOTIFICATION_KIND_LABELS_EN, V.NOTIFICATION_KINDS));
// Work board (WB-1, D-#701)
check("TASK_STATUS_LABELS_BN/EN total",     total(V.TASK_STATUS_LABELS_BN, V.TASK_STATUSES) && total(V.TASK_STATUS_LABELS_EN, V.TASK_STATUSES));
check("TASK_PRIORITY_LABELS_BN/EN total",   total(V.TASK_PRIORITY_LABELS_BN, V.TASK_PRIORITIES) && total(V.TASK_PRIORITY_LABELS_EN, V.TASK_PRIORITIES));
check("DAY_SLOT_LABELS_BN/EN total",        total(V.DAY_SLOT_LABELS_BN, V.DAY_SLOTS) && total(V.DAY_SLOT_LABELS_EN, V.DAY_SLOTS));
check("TASK_RECURRENCE_LABELS_BN/EN total", total(V.TASK_RECURRENCE_LABELS_BN, V.TASK_RECURRENCES) && total(V.TASK_RECURRENCE_LABELS_EN, V.TASK_RECURRENCES));
check("WORK_CARD_KIND_LABELS_BN/EN total",  total(V.WORK_CARD_KIND_LABELS_BN, V.WORK_CARD_KINDS) && total(V.WORK_CARD_KIND_LABELS_EN, V.WORK_CARD_KINDS));
check("WEEK_OF_MONTH_LABELS_BN/EN total",   V.WEEKS_OF_MONTH.every((w) => V.WEEK_OF_MONTH_LABELS_BN[w] && V.WEEK_OF_MONTH_LABELS_EN[w]));
check("WORK_LOAD_THRESHOLDS_MIN covers every HR category, amber < red", V.HR_CATEGORIES.every((c) => V.WORK_LOAD_THRESHOLDS_MIN[c] && V.WORK_LOAD_THRESHOLDS_MIN[c].amber < V.WORK_LOAD_THRESHOLDS_MIN[c].red));
check("tasks:assign: PRINCIPAL + OFFICE by template; TEACHER and GUARDIAN never", V.roleHasPermission("PRINCIPAL","tasks:assign") && V.roleHasPermission("OFFICE","tasks:assign") && !V.roleHasPermission("TEACHER","tasks:assign") && !V.roleHasPermission("GUARDIAN","tasks:assign"));
check("FINANCE_CHANGE_KINDS exact (money changes need the Principal, 27 Dec 2026)", eq(V.FINANCE_CHANGE_KINDS, ["POSTING","QARD","QARD_ADJUSTMENT","OPENING_BALANCE","EXIMUS_IMPORT","SALARY_UNLINK","ONLINE_UNSETTLE","ONLINE_MONTH_UNDO","ONLINE_SETTLE","ONLINE_MONTH_SETTLE","BANK_LINE_IGNORE","BANK_MATCH_CHANGE","BUDGET_CHANGE","FEE_SUPPORT_CHANGE","FEE_PLAN_CHANGE","FEES_NOT_STARTED_CHANGE","BANK_STATEMENT_IMPORT","BANK_LINE_NOTES"]));
check("FINANCE_CHANGE_KIND_LABELS total", V.FINANCE_CHANGE_KINDS.every((k) => V.FINANCE_CHANGE_KIND_LABELS_BN[k] && V.FINANCE_CHANGE_KIND_LABELS_EN[k]));
check("kinds are exactly the 8 phase-1 kinds + 2 library kinds + 1 class-test kind + 1 vocab kind + 1 student-comment kind + 6 classroom-observation kinds + 1 finance kind + 2 saturday-revision kinds + 1 homework-chase kind + 1 assignment-chase kind + 3 homework-confirm kinds + 2 print kinds + 2 ct-question kinds + 2 ct-result kinds + 1 upcoming-class-test kind (D-#472) (D-#72/#74/#84/#122; VC-4 += VOCAB_RESULT, D-#154; CM-2 += STUDENT_COMMENT, D-#172; CO-3 += OBSERVATION_*; CO-8 += OBSERVATION_READY_TO_PUBLISH, D-#271; FIN-2B += FINANCE_FEE_DUE, D-#227; SR-2 += SR_ABSENT/SR_DIGEST, D-#244; HW per-chase += HW_CHASE, D-#260; AS-T4 per-chase += ASSIGNMENT_CHASE, D-#88/#94; HW pending-confirm += HW_PENDING_REMINDER/HW_PENDING_ESCALATION; auto-issue += HW_AUTO_ISSUED, D-#314; PQ-5 += PRINT_DELIVERED, D-#281; web-push += PRINT_REQUESTED, D-#296; CT question loop += CT_QUESTION_REVIEW/CT_QUESTION_OFFICE, D-#342; CT-8 submit/approve loop += CT_RESULT_SUBMITTED/CT_RESULT_PUBLISHED; MR-6 += MONTHLY_REPORT; weekly digest += HW_WEEKLY_DIGEST, D-#452; guardian work claim += WORK_CLAIM_FILED/WORK_CLAIM_ESCALATED/WORK_CLAIM_RESOLVED, D-#551..#554; RL-2 += STUDENT_RETURNED, D-#556; 08:00 overdue digest += CLASS_TEST_OVERDUE_DIGEST, D-#603; syllabus publish/sign-off += EXAM_SYLLABUS_PUBLISHED/EXAM_SYLLABUS_AWAITING_PUBLISH, D-#644; resubmission hand-back += HW_RESUBMIT_ISSUED, D-#682; observer assignment += OBSERVATION_ASSIGNED; work board += TASK_ASSIGNED/TASK_DUE_DIGEST/TASK_OVERDUE/TASK_DONE/TASK_BLOCKED, D-#701; observer rejects a video += OBSERVATION_REJECTED; class-test scripts += CT_SCRIPT_PUBLISHED, D-#716; improvement actions += IMPROVEMENT_ACTION_ASSIGNED/IMPROVEMENT_TASKS_PENDING/IMPROVEMENT_GUARDIAN_MISSED, D-#738; meeting comment chain += MEETING_NOTE_REMINDER/MEETING_SUMMARY_REMINDER, D-#756; mastery += MASTERY_PROPOSAL/MASTERY_EXTRA_CLASS/MASTERY_ASSIGNMENT_SENT, D-#812; extra homework += MASTERY_EXTRA_HOMEWORK, D-#1325; mark-submission guard += MARK_SUBMISSION_ESCALATION/MARK_CORRECTION/WORK_MARK_CORRECTED, D-#889–#893; staff letters += STAFF_LETTER_SENT, D-#902; salary sent += SALARY_SENT, D-#915; staff mistake record += STAFF_MISTAKE_EXPLAIN/STAFF_MISTAKE_DECIDED, D-#936–#939; warning ladder += STAFF_MISTAKE_WARNING/STAFF_MISTAKE_STEP/STAFF_MISTAKE_MEETING, D-#940–#942; voice tasks += TASK_GIVEN_SUMMARY, D-#966; storybook hold += LIBRARY_HOLD_READY, D-#982; storybook alerts += STORYBOOK_ISSUED/STORYBOOK_STICKER, D-#984; activity sheet checked += ACTIVITY_SHEET_CHECKED, D-#988; quiet record += STAFF_MISTAKE_DAILY, D-#1020; daily school report += DAILY_REPORT, D-#1050; school notice += SCHOOL_NOTICE, D-#1072; AI budget alert += AI_BUDGET_ALERT, D-#1103; AI workspace batch job += AI_JOB_FINISHED, D-#1250; exam custody + results += EXAM_CUSTODY_HANDOVER/EXAM_CUSTODY_DISPUTED/EXAM_RESULT_SUBMITTED/EXAM_RESULT_PUBLISHED, D-#382; lesson-plan progress += LESSON_MISSED, D-#828; support profile += SUPPORT_PROFILE/SAFEGUARDING, D-#1546/#1564; book lifecycle += BOOK_FEEDBACK_FILED/BOOK_FEEDBACK_ANSWERED/BOOK_ERRATUM/BOOK_RELEASED/BOOK_EDIT_READY, D-#1610; + AS_WEEK_PENDING_REMINDER, D-#1679; + REVIEW_DAILY_STATS, review statistics 22 Nov; + REVIEW_GOLD_CHANGE, RF-2 25 Nov; + EXAM_SEAT_PLAN_PUBLISHED, EF-1 D-#1690; + EXAM_PAPER_REVIEW_SUBMITTED/EXAM_PAPER_BACK_TO_REVIEWER/EXAM_PAPER_FINAL, EF-4 D-#1693; + FINANCE_CHANGE_REQUEST/FINANCE_CHANGE_DECIDED, finance undo 27 Dec; + EXAM_SCRIPT_PUBLISHED, exam papers to guardians)", eq(V.NOTIFICATION_KINDS, ["BELL_REMINDER","ATTENDANCE_REMINDER","CLASS_NOTE_PROMPT","CLASS_NOTE_ESCALATION","CLASS_NOTE_PUBLISHED","HW_PARENT_COMMS","HW_CHASE","HW_RESUBMIT_ISSUED","ASSIGNMENT_CHASE","REVIEW_ASSIGNED","COVER_ASSIGNED","LIBRARY_DUE_SOON","LIBRARY_OVERDUE","LIBRARY_HOLD_READY","STORYBOOK_ISSUED","STORYBOOK_STICKER","ACTIVITY_SHEET_CHECKED","CLASS_TEST_RESULT","CLASS_TEST_UPCOMING","CLASS_TEST_OVERDUE_DIGEST","VOCAB_RESULT","STUDENT_COMMENT","MONTHLY_REPORT","OBSERVATION_RELEASED","OBSERVATION_RESPONSE_REMINDER","OBSERVATION_ESCALATED","OBSERVATION_RESPONDED","OBSERVATION_ASSIGNED","OBSERVATION_READY_TO_PUBLISH","OBSERVATION_REJECTED","FINANCE_FEE_DUE","SR_ABSENT","SR_DIGEST","HW_PENDING_REMINDER","HW_PENDING_ESCALATION","HW_AUTO_ISSUED","CT_QUESTION_REVIEW","CT_QUESTION_OFFICE","CT_RESULT_SUBMITTED","CT_RESULT_PUBLISHED","CT_SCRIPT_PUBLISHED","PRINT_DELIVERED","PRINT_REQUESTED","STAFF_LEAVE_SUBMITTED","HW_WEEKLY_DIGEST","TEACHING_NOTE_PUBLISHED","TEACHING_NOTE_COMMENT","TEACHING_NOTE_COMMENT_ADDRESSED","WORK_CLAIM_FILED","WORK_CLAIM_ESCALATED","WORK_CLAIM_RESOLVED","STUDENT_RETURNED","EXAM_SYLLABUS_PUBLISHED","EXAM_SYLLABUS_AWAITING_PUBLISH","TASK_ASSIGNED","TASK_DUE_DIGEST","TASK_OVERDUE","TASK_DONE","TASK_BLOCKED","IMPROVEMENT_ACTION_ASSIGNED","IMPROVEMENT_TASKS_PENDING","IMPROVEMENT_GUARDIAN_MISSED","MEETING_NOTE_REMINDER","MEETING_SUMMARY_REMINDER","MASTERY_PROPOSAL","MASTERY_EXTRA_CLASS","MASTERY_ASSIGNMENT_SENT","MASTERY_EXTRA_HOMEWORK","MARK_SUBMISSION_ESCALATION","MARK_CORRECTION","WORK_MARK_CORRECTED","STAFF_LETTER_SENT","SALARY_SENT","STAFF_MISTAKE_EXPLAIN","STAFF_MISTAKE_DECIDED","STAFF_MISTAKE_WARNING","STAFF_MISTAKE_STEP","STAFF_MISTAKE_MEETING","TASK_GIVEN_SUMMARY","STAFF_MISTAKE_DAILY","DAILY_REPORT","SCHOOL_NOTICE","AI_BUDGET_ALERT","AI_JOB_FINISHED","EXAM_CUSTODY_HANDOVER","EXAM_CUSTODY_DISPUTED","EXAM_RESULT_SUBMITTED","EXAM_RESULT_PUBLISHED","LESSON_MISSED","SUPPORT_PROFILE","SAFEGUARDING","BOOK_FEEDBACK_FILED","BOOK_FEEDBACK_ANSWERED","BOOK_ERRATUM","BOOK_RELEASED","BOOK_EDIT_READY","AS_DRAFT_READY","AS_SWAP_SUGGESTED","AS_COMMENT","GUARDIAN_WEEKLY_SUMMARY","INTEGRITY_CASE","LESSON_BEHIND","AS_WEEK_PENDING_REMINDER","REVIEW_DAILY_STATS","REVIEW_GOLD_CHANGE","FINANCE_CHANGE_REQUEST","FINANCE_CHANGE_DECIDED","EXAM_SEAT_PLAN_PUBLISHED","EXAM_PAPER_REVIEW_SUBMITTED","EXAM_PAPER_BACK_TO_REVIEWER","EXAM_PAPER_FINAL","EXAM_SEAT_PLAN_COMMENT","EXAM_SCRIPT_PUBLISHED"]));
// 2027 academic loop contract (docs/prd-academic-loop-2027.md §3.5, R22, R32/R35; AL-0).
check("2027 loop NotificationKinds carry BN + EN labels",
  ["AS_DRAFT_READY","AS_SWAP_SUGGESTED","AS_COMMENT","GUARDIAN_WEEKLY_SUMMARY","INTEGRITY_CASE","LESSON_BEHIND"]
    .every((k) => !!V.NOTIFICATION_KIND_LABELS_BN[k] && !!V.NOTIFICATION_KIND_LABELS_EN[k]));
check("academicLoop2027On ships OFF (release switch, D-#1678)", V.MASTERY_POLICY_DEFAULTS.academicLoop2027On === false);
check("loop policy defaults match the rulings (4 wk no-repeat, 6 h week, 3 h day, 1.8 min/mark, 50% bank share, 20 pt gap)",
  V.MASTERY_POLICY_DEFAULTS.assignmentNoRepeatWeeks === 4 && V.MASTERY_POLICY_DEFAULTS.weeklyAssignmentHoursCap === 6
  && V.MASTERY_POLICY_DEFAULTS.perDayHours === 3 && V.MASTERY_POLICY_DEFAULTS.minutesPerMark === 1.8
  && V.MASTERY_POLICY_DEFAULTS.homeworkBankSharePct === 50 && V.MASTERY_POLICY_DEFAULTS.integrityGapPoints === 20
  && V.MASTERY_POLICY_DEFAULTS.masteredNeedsInSchool === true);
check("school-wide policy keys are real policy keys and include the integrity keys",
  V.MASTERY_POLICY_SCHOOL_KEYS.every((k) => k in V.MASTERY_POLICY_DEFAULTS)
  && V.MASTERY_POLICY_INTEGRITY_KEYS.every((k) => V.MASTERY_POLICY_SCHOOL_KEYS.includes(k)));
check("HOMEWORK_FREE_LINE_KIND_LABELS_BN/EN total", total(V.HOMEWORK_FREE_LINE_KIND_LABELS_BN, V.HOMEWORK_FREE_LINE_KINDS) && total(V.HOMEWORK_FREE_LINE_KIND_LABELS_EN, V.HOMEWORK_FREE_LINE_KINDS));
check("level words: 90 খুব ভালো / 70 ভালো / 50 মোটামুটি / below আরও অনুশীলন দরকার",
  V.marksLevelWord(90).bn === "খুব ভালো" && V.marksLevelWord(89.5).bn === "ভালো" && V.marksLevelWord(70).bn === "ভালো"
  && V.marksLevelWord(50).bn === "মোটামুটি" && V.marksLevelWord(49.5).bn === "আরও অনুশীলন দরকার" && V.marksLevelWord(NaN).bn === "আরও অনুশীলন দরকার");
check("homework.weeklyDigest.* template keys registered (title + body + wa — MT registry, D-#131/#452)",
  ["homework.weeklyDigest.title","homework.weeklyDigest.body","homework.weeklyDigest.wa"].every((k) => V.MESSAGE_TEMPLATE_KEYS.includes(k) && V.MESSAGE_TEMPLATE_REGISTRY[k]));
// EX-8/EX-9 exam kinds (D-#382). HANDOVER → the named receiver only; DISPUTED → exam:manage
// holders, because a count mismatch is an Office problem, not the signatories' to settle.
check("exam custody + result NotificationKinds registered with BN and EN labels",
  ["EXAM_CUSTODY_HANDOVER","EXAM_CUSTODY_DISPUTED","EXAM_RESULT_SUBMITTED","EXAM_RESULT_PUBLISHED"]
    .every((k) => V.NOTIFICATION_KINDS.includes(k)
      && !!V.NOTIFICATION_KIND_LABELS_BN[k] && !!V.NOTIFICATION_KIND_LABELS_EN[k]));
check("STAFF_LEAVE_SUBMITTED is a registered NotificationKind (leave submit → approvers, extends §C.5, owner 2026-07-26)", V.NOTIFICATION_KINDS.includes("STAFF_LEAVE_SUBMITTED"));
check("HW_CHASE is a registered NotificationKind (per-chase guardian notify, extends §C.5, D-#260)", V.NOTIFICATION_KINDS.includes("HW_CHASE"));
check("ASSIGNMENT_CHASE is a registered NotificationKind (AS-T4 per-chase guardian notify, extends §C.5, D-#88/#94)", V.NOTIFICATION_KINDS.includes("ASSIGNMENT_CHASE"));
check("homework.chase.* guardian-message template keys registered (title + body — MT registry, D-#131/#260)",
  ["homework.chase.title","homework.chase.body"].every((k) => V.MESSAGE_TEMPLATE_KEYS.includes(k) && V.MESSAGE_TEMPLATE_REGISTRY[k]));
check("homework.resubmitIssued.* template keys registered (title + body — MT registry, D-#682)",
  ["homework.resubmitIssued.title","homework.resubmitIssued.body"].every((k) => V.MESSAGE_TEMPLATE_KEYS.includes(k) && V.MESSAGE_TEMPLATE_REGISTRY[k]));
// D-#684: the first catch-up run sent 123 of these across a backlog reaching back
// to July, and the body said "খাতাটি আজ বাসায় গেছে" — true only for a live spawn.
// The body must DATE the hand-back, so the same sentence is honest whenever it is
// sent. Asserted on the default because that is what every family actually read.
check("the resubmission notice dates the hand-back instead of claiming 'আজ' (D-#684)",
  V.MESSAGE_TEMPLATE_REGISTRY["homework.resubmitIssued.body"].placeholders.includes("handedBack")
  && V.MESSAGE_TEMPLATE_REGISTRY["homework.resubmitIssued.body"].bnDefault.includes("{handedBack}")
  && !V.MESSAGE_TEMPLATE_REGISTRY["homework.resubmitIssued.body"].bnDefault.includes("আজ"));
check("EXAM_SYLLABUS_PUBLISHED + EXAM_SYLLABUS_AWAITING_PUBLISH are registered NotificationKinds (syllabus publish → guardians, sign-off → Principal; extends §C.5, D-#644)",
  V.NOTIFICATION_KINDS.includes("EXAM_SYLLABUS_PUBLISHED") && V.NOTIFICATION_KINDS.includes("EXAM_SYLLABUS_AWAITING_PUBLISH"));
check("syllabus.{published,awaitingPublish}.* template keys registered (title + body each — MT registry, D-#131/#643)",
  ["syllabus.published.title","syllabus.published.body","syllabus.awaitingPublish.title","syllabus.awaitingPublish.body"].every((k) => V.MESSAGE_TEMPLATE_KEYS.includes(k) && V.MESSAGE_TEMPLATE_REGISTRY[k]));
check("exam.resultCorrected.* template keys registered (results published again → guardians; title + body)",
  ["exam.resultCorrected.title","exam.resultCorrected.body"].every((k) => V.MESSAGE_TEMPLATE_KEYS.includes(k) && V.MESSAGE_TEMPLATE_REGISTRY[k]));
check("no notification:* permission added (inbox is own-row, emission server-internal, D-#72)", !V.LEGACY_PERMISSIONS.some((p) => p.startsWith("notification")));

console.log("=== C.6 Library vocab + RBAC invariants (D-#81–#84) ===");
check("BORROWER_TYPE_LABELS_BN total",      total(V.BORROWER_TYPE_LABELS_BN, V.BORROWER_TYPES));
check("BORROWER_TYPE_LABELS_EN total",      total(V.BORROWER_TYPE_LABELS_EN, V.BORROWER_TYPES));
check("COPY_STATUS_LABELS_BN total",        total(V.COPY_STATUS_LABELS_BN, V.COPY_STATUSES));
check("COPY_STATUS_LABELS_EN total",        total(V.COPY_STATUS_LABELS_EN, V.COPY_STATUSES));
check("LOAN_STATUS_LABELS_BN total",        total(V.LOAN_STATUS_LABELS_BN, V.LOAN_STATUSES));
check("LOAN_STATUS_LABELS_EN total",        total(V.LOAN_STATUS_LABELS_EN, V.LOAN_STATUSES));
check("RESERVATION_STATUS_LABELS_BN total", total(V.RESERVATION_STATUS_LABELS_BN, V.RESERVATION_STATUSES));
check("RESERVATION_STATUS_LABELS_EN total", total(V.RESERVATION_STATUS_LABELS_EN, V.RESERVATION_STATUSES));
check("BOOK_LANGUAGE_LABELS_BN total",      total(V.BOOK_LANGUAGE_LABELS_BN, V.BOOK_LANGUAGES));
check("BOOK_LANGUAGE_LABELS_EN total",      total(V.BOOK_LANGUAGE_LABELS_EN, V.BOOK_LANGUAGES));
check("borrower types are exactly STUDENT/STAFF/GUARDIAN (D-#81)", eq(V.BORROWER_TYPES, ["STUDENT","STAFF","GUARDIAN"]));
check("copy statuses exact (D-#82)", eq(V.COPY_STATUSES, ["AVAILABLE","ON_LOAN","ON_HOLD","LOST","DAMAGED","WITHDRAWN"]));
check("loan statuses exact — overdue is COMPUTED, never a stored status (D-#82)", eq(V.LOAN_STATUSES, ["ACTIVE","RETURNED","LOST"]) && !V.LOAN_STATUSES.includes("OVERDUE"));
check("reservation statuses exact (D-#83)", eq(V.RESERVATION_STATUSES, ["QUEUED","READY","FULFILLED","CANCELLED","EXPIRED"]));
check("book languages exact", eq(V.BOOK_LANGUAGES, ["BANGLA","ARABIC","ENGLISH","OTHER"]));
check("library: PRINCIPAL+OFFICE read+manage, TEACHER read-only (desk via LibrarianAssignment), GUARDIAN none",
  V.roleHasPermission("PRINCIPAL","library:read") && V.roleHasPermission("PRINCIPAL","library:manage") &&
  V.roleHasPermission("OFFICE","library:read") && V.roleHasPermission("OFFICE","library:manage") &&
  V.roleHasPermission("TEACHER","library:read") && !V.roleHasPermission("TEACHER","library:manage") &&
  !V.roleHasPermission("GUARDIAN","library:read") && !V.roleHasPermission("GUARDIAN","library:manage"));
check("no librarian role added — roles stay PRINCIPAL/TEACHER/OFFICE/GUARDIAN (D-#17/#81)", eq(V.ROLES, ["PRINCIPAL","TEACHER","OFFICE","GUARDIAN"]));

console.log("=== C.7 Chat/messaging vocab + RBAC invariants (D-#76–#79) ===");
check("CONVERSATION_KIND_LABELS_BN total",  total(V.CONVERSATION_KIND_LABELS_BN, V.CONVERSATION_KINDS));
check("CONVERSATION_KIND_LABELS_EN total",  total(V.CONVERSATION_KIND_LABELS_EN, V.CONVERSATION_KINDS));
check("POSTING_POLICY_LABELS_BN total",     total(V.POSTING_POLICY_LABELS_BN, V.POSTING_POLICIES));
check("POSTING_POLICY_LABELS_EN total",     total(V.POSTING_POLICY_LABELS_EN, V.POSTING_POLICIES));
check("ATTACHMENT_KIND_LABELS_BN total",    total(V.ATTACHMENT_KIND_LABELS_BN, V.ATTACHMENT_KINDS));
check("ATTACHMENT_KIND_LABELS_EN total",    total(V.ATTACHMENT_KIND_LABELS_EN, V.ATTACHMENT_KINDS));
check("NOTICE_SCOPE_LABELS_BN total",       total(V.NOTICE_SCOPE_LABELS_BN, V.NOTICE_SCOPES));
check("NOTICE_SCOPE_LABELS_EN total",       total(V.NOTICE_SCOPE_LABELS_EN, V.NOTICE_SCOPES));
check("conversation kinds exact (D-#76/#78)", eq(V.CONVERSATION_KINDS, ["DIRECT","SECTION","SUBJECT","SCHOOL","CUSTOM"]));
check("posting policies exact (D-#78)",       eq(V.POSTING_POLICIES, ["OPEN","ANNOUNCEMENT"]));
check("attachment kinds exact (D-#79)",       eq(V.ATTACHMENT_KINDS, ["IMAGE","PDF","VIDEO","AUDIO"]));
check("notice scopes exact (D-#79)",          eq(V.NOTICE_SCOPES, ["SCHOOL","SECTION"]));
check("chat: PRINCIPAL/TEACHER/OFFICE read+write; GUARDIAN none (D-#76 — guardians are never participants)",
  ["PRINCIPAL","TEACHER","OFFICE"].every((r) => V.roleHasPermission(r, "chat:read") && V.roleHasPermission(r, "chat:write")) &&
  !V.roleHasPermission("GUARDIAN","chat:read") && !V.roleHasPermission("GUARDIAN","chat:write"));
check("chat:manage = PRINCIPAL+OFFICE only — teachers cannot create groups (D-#78)",
  V.roleHasPermission("PRINCIPAL","chat:manage") && V.roleHasPermission("OFFICE","chat:manage") &&
  !V.roleHasPermission("TEACHER","chat:manage") && !V.roleHasPermission("GUARDIAN","chat:manage"));
check("chat:oversee = PRINCIPAL ONLY (D-#77)",
  V.roleHasPermission("PRINCIPAL","chat:oversee") &&
  !["TEACHER","OFFICE","GUARDIAN"].some((r) => V.roleHasPermission(r, "chat:oversee")));
check("chat:manage AND chat:oversee are both BUILD (M-2 activated manage; M-6 activates oversight, D-#111)",
  V.PERMISSION_BUILD_STATUS["chat:manage"] === "build" && V.PERMISSION_BUILD_STATUS["chat:oversee"] === "build");

console.log("=== C.8 HR staff-leave vocab + RBAC invariants (HR step 2 — prd-hr §3, D-#22/#23) ===");
check("LEAVE_TYPE_LABELS_BN total",        total(V.LEAVE_TYPE_LABELS_BN, V.LEAVE_TYPES));
check("LEAVE_TYPE_LABELS_EN total",        total(V.LEAVE_TYPE_LABELS_EN, V.LEAVE_TYPES));
check("LEAVE_STATUS_LABELS_BN total",      total(V.LEAVE_STATUS_LABELS_BN, V.LEAVE_STATUSES));
check("LEAVE_STATUS_LABELS_EN total",      total(V.LEAVE_STATUS_LABELS_EN, V.LEAVE_STATUSES));
check("COVER_SLOT_STATUS_LABELS_BN total", total(V.COVER_SLOT_STATUS_LABELS_BN, V.COVER_SLOT_STATUSES));
check("COVER_SLOT_STATUS_LABELS_EN total", total(V.COVER_SLOT_STATUS_LABELS_EN, V.COVER_SLOT_STATUSES));
check("leave types exact (prd-hr §3.2)",    eq(V.LEAVE_TYPES, ["casual","sick","bereavement","maternity","hajj","unpaid_lwp"]));
check("leave statuses exact (prd-hr §9)",   eq(V.LEAVE_STATUSES, ["applied","approved","rejected","cancelled"]));
check("cover-slot statuses exact (D-#22)",  eq(V.COVER_SLOT_STATUSES, ["needs_cover","proposed","approved"]));
check("LEAVE_TYPE_RULES total over LEAVE_TYPES", V.LEAVE_TYPES.every((t) => typeof V.LEAVE_TYPE_RULES[t]?.paid === "boolean"));
check("maternity + hajj are UNPAID event-capped (D-#23, §3.2)",
  V.LEAVE_TYPE_RULES.maternity.paid === false && V.LEAVE_TYPE_RULES.maternity.eventCapped === true &&
  V.LEAVE_TYPE_RULES.hajj.paid === false && V.LEAVE_TYPE_RULES.hajj.eventCapped === true);
check("casual/sick/bereavement are paid+balance-tracked+carryover+encashable (§3.2/§3.4)",
  ["casual","sick","bereavement"].every((t) => {
    const r = V.LEAVE_TYPE_RULES[t];
    return r.paid && r.balanceTracked && r.carryover && r.encashable;
  }));
check("unpaid_lwp = no balance, no pay (§3.3 overflow bucket)",
  V.LEAVE_TYPE_RULES.unpaid_lwp.paid === false && V.LEAVE_TYPE_RULES.unpaid_lwp.balanceTracked === false);

console.log("=== C.8b Staff-hub vocab (docs/prd-staff-hub.md, D-#539–#545) ===");
check("STAFF_LETTER_KIND_LABELS_BN total",   total(V.STAFF_LETTER_KIND_LABELS_BN, V.STAFF_LETTER_KINDS));
check("STAFF_LETTER_KIND_LABELS_EN total",   total(V.STAFF_LETTER_KIND_LABELS_EN, V.STAFF_LETTER_KINDS));
check("STAFF_LETTER_STATUS_LABELS_BN total", total(V.STAFF_LETTER_STATUS_LABELS_BN, V.STAFF_LETTER_STATUSES));
check("STAFF_LETTER_STATUS_LABELS_EN total", total(V.STAFF_LETTER_STATUS_LABELS_EN, V.STAFF_LETTER_STATUSES));
check("SALARY_MODE_LABELS_BN total",         total(V.SALARY_MODE_LABELS_BN, V.SALARY_MODES));
check("SALARY_MODE_LABELS_EN total",         total(V.SALARY_MODE_LABELS_EN, V.SALARY_MODES));
check("letter kinds exact (D-#542, +support_contract D-#586, +increment D-#901)",
  eq(V.STAFF_LETTER_KINDS, ["appointment","confirmation","service_certificate","support_contract","increment"]));
check("a letter is issued or void — never 'edited' (D-#542)", eq(V.STAFF_LETTER_STATUSES, ["issued","void"]));
check("salary modes are exactly paid|honorary — the two clauses are exclusive (D-#542)", eq(V.SALARY_MODES, ["paid","honorary"]));
check("POOLED_LEAVE_TYPES ⊂ LEAVE_TYPES and are exactly the balance-tracked ones (D-#539)",
  V.POOLED_LEAVE_TYPES.every((t) => V.LEAVE_TYPES.includes(t)) &&
  eq(V.POOLED_LEAVE_TYPES, V.LEAVE_TYPES.filter((t) => V.LEAVE_TYPE_RULES[t].balanceTracked)));
check("the pool is 20 days — the appointment letter's clause 7 (D-#539)", V.HR_POLICY_DEFAULTS.annualLeaveDays === 20);
check("3 late days per charged day (D-#541)", V.HR_POLICY_DEFAULTS.lateDaysPerCharge === 3);
check("probation runs 6 months here, not the Dhaka branch's 3 (D-#586)", V.HR_POLICY_DEFAULTS.probationMonths === 6);
check("lateness rule ships OFF — prd-hr H4.3 made it opt-in, so no existing payslip changes on deploy (D-#541)",
  V.HR_POLICY_DEFAULTS.latenessRuleEnabled === false);
check("'lateness' is already a declared PAY_DEDUCTION_TYPE — SH-4 wires the existing slot, it adds none",
  V.PAY_DEDUCTION_TYPES.includes("lateness"));
check("no staff-hub permission added — letters ride staff:manage, policy rides payroll:manage (§3)",
  !V.PERMISSIONS.some((p) => p.startsWith("letter") || p.startsWith("staffhub")));
check("leave:manage = PRINCIPAL+OFFICE only — TEACHER self-applies own-row (no perm), GUARDIAN none (prd-hr H2.6/H2.7)",
  V.roleHasPermission("PRINCIPAL","leave:manage") && V.roleHasPermission("OFFICE","leave:manage") &&
  !V.roleHasPermission("TEACHER","leave:manage") && !V.roleHasPermission("GUARDIAN","leave:manage"));

console.log("=== C.9 HR payroll vocab + RBAC invariants (HR step 3 — prd-hr §4, D-#26/#27/#109) ===");
check("PAYMENT_METHOD_LABELS_BN total",       total(V.PAYMENT_METHOD_LABELS_BN, V.PAYMENT_METHODS));
check("PAYMENT_METHOD_LABELS_EN total",       total(V.PAYMENT_METHOD_LABELS_EN, V.PAYMENT_METHODS));
check("PAYROLL_RUN_STATUS_LABELS_BN total",   total(V.PAYROLL_RUN_STATUS_LABELS_BN, V.PAYROLL_RUN_STATUSES));
check("PAYROLL_RUN_STATUS_LABELS_EN total",   total(V.PAYROLL_RUN_STATUS_LABELS_EN, V.PAYROLL_RUN_STATUSES));
check("PAY_DEDUCTION_TYPE_LABELS_BN total",   total(V.PAY_DEDUCTION_TYPE_LABELS_BN, V.PAY_DEDUCTION_TYPES));
check("PAY_DEDUCTION_TYPE_LABELS_EN total",   total(V.PAY_DEDUCTION_TYPE_LABELS_EN, V.PAY_DEDUCTION_TYPES));
check("PAY_ADDITION_TYPE_LABELS_BN total",    total(V.PAY_ADDITION_TYPE_LABELS_BN, V.PAY_ADDITION_TYPES));
check("PAY_ADDITION_TYPE_LABELS_EN total",    total(V.PAY_ADDITION_TYPE_LABELS_EN, V.PAY_ADDITION_TYPES));
check("ADVANCE_STATUS_LABELS_BN total",       total(V.ADVANCE_STATUS_LABELS_BN, V.ADVANCE_STATUSES));
check("ADVANCE_STATUS_LABELS_EN total",       total(V.ADVANCE_STATUS_LABELS_EN, V.ADVANCE_STATUSES));
check("payment methods exact (§4.6)",         eq(V.PAYMENT_METHODS, ["bank","bkash","cash"]));
check("payroll run statuses exact — locked is approved_locked (§4.2)", eq(V.PAYROLL_RUN_STATUSES, ["prepared","approved_locked","cancelled"]));
check("advance statuses exact (§4.5, D-#27)", eq(V.ADVANCE_STATUSES, ["active","settled","written_off"]));
check("unpaid_leave is a deduction type (the only always-on attendance-driven deduction, D-#26)", V.PAY_DEDUCTION_TYPES.includes("unpaid_leave"));
check("leave_encashment is an addition type (§4.4)", V.PAY_ADDITION_TYPES.includes("leave_encashment"));
check("payroll: PRINCIPAL+OFFICE manage; approve PRINCIPAL ONLY (Office cannot approve, H4.2/H4.7/D-#109); TEACHER+GUARDIAN none",
  V.roleHasPermission("PRINCIPAL","payroll:manage") && V.roleHasPermission("OFFICE","payroll:manage") &&
  V.roleHasPermission("PRINCIPAL","payroll:approve") && !V.roleHasPermission("OFFICE","payroll:approve") &&
  !["TEACHER","GUARDIAN"].some((r) => V.roleHasPermission(r, "payroll:manage") || V.roleHasPermission(r, "payroll:approve")));

console.log("=== C.10 HR performance/conduct/development vocab + RBAC invariants (HR step 4 — prd-hr §5, D-#28/#112/#113) ===");
check("CONDUCT_STAGE_LABELS_BN total",          total(V.CONDUCT_STAGE_LABELS_BN, V.CONDUCT_STAGES));
check("CONDUCT_STAGE_LABELS_EN total",          total(V.CONDUCT_STAGE_LABELS_EN, V.CONDUCT_STAGES));
check("CONDUCT_RECORD_STATUS_LABELS_BN total",  total(V.CONDUCT_RECORD_STATUS_LABELS_BN, V.CONDUCT_RECORD_STATUSES));
check("CONDUCT_RECORD_STATUS_LABELS_EN total",  total(V.CONDUCT_RECORD_STATUS_LABELS_EN, V.CONDUCT_RECORD_STATUSES));
check("APPRAISAL_STATUS_LABELS_BN total",       total(V.APPRAISAL_STATUS_LABELS_BN, V.APPRAISAL_STATUSES));
check("APPRAISAL_STATUS_LABELS_EN total",       total(V.APPRAISAL_STATUS_LABELS_EN, V.APPRAISAL_STATUSES));
check("APPRAISAL_OUTCOME_LABELS_BN total",      total(V.APPRAISAL_OUTCOME_LABELS_BN, V.APPRAISAL_OUTCOMES));
check("APPRAISAL_OUTCOME_LABELS_EN total",      total(V.APPRAISAL_OUTCOME_LABELS_EN, V.APPRAISAL_OUTCOMES));
check("GRIEVANCE_STATUS_LABELS_BN total",       total(V.GRIEVANCE_STATUS_LABELS_BN, V.GRIEVANCE_STATUSES));
check("GRIEVANCE_STATUS_LABELS_EN total",       total(V.GRIEVANCE_STATUS_LABELS_EN, V.GRIEVANCE_STATUSES));
check("conduct stages are the ordered ladder verbal→written→final→termination (H5.3)", eq(V.CONDUCT_STAGES, ["verbal","written","final","termination"]) && V.CONDUCT_STAGES[0] === "verbal" && V.CONDUCT_STAGES[3] === "termination");
check("conduct record statuses exact (D-#113)", eq(V.CONDUCT_RECORD_STATUSES, ["draft","hearing_held","finalized","lapsed"]));
check("appraisal statuses exact (H5.1)",        eq(V.APPRAISAL_STATUSES, ["draft","signed_off"]));
check("appraisal outcomes exact (§9)",          eq(V.APPRAISAL_OUTCOMES, ["exceeds","meets","needs_improvement","unsatisfactory"]));
check("grievance statuses exact (H5.4)",        eq(V.GRIEVANCE_STATUSES, ["open","under_review","resolved","closed"]));
check("performance:manage = PRINCIPAL+OFFICE; signoff PRINCIPAL ONLY (Office cannot sign off conduct/appraisal, §2/H5.2/D-#112); TEACHER+GUARDIAN none — a supervisor's observation-write rides the EXISTING supervisory scope, NOT a permission (D-#28)",
  V.roleHasPermission("PRINCIPAL","performance:manage") && V.roleHasPermission("OFFICE","performance:manage") &&
  V.roleHasPermission("PRINCIPAL","performance:signoff") && !V.roleHasPermission("OFFICE","performance:signoff") &&
  !["TEACHER","GUARDIAN"].some((r) => V.roleHasPermission(r, "performance:manage") || V.roleHasPermission(r, "performance:signoff")));

console.log("=== C.11 HR offboarding vocab + RBAC invariants (HR step 5 — prd-hr §6, D-#29/#117) ===");
check("OFFBOARDING_TRIGGER_LABELS_BN total",     total(V.OFFBOARDING_TRIGGER_LABELS_BN, V.OFFBOARDING_TRIGGERS));
check("OFFBOARDING_TRIGGER_LABELS_EN total",     total(V.OFFBOARDING_TRIGGER_LABELS_EN, V.OFFBOARDING_TRIGGERS));
check("OFFBOARDING_STATUS_LABELS_BN total",      total(V.OFFBOARDING_STATUS_LABELS_BN, V.OFFBOARDING_STATUSES));
check("OFFBOARDING_STATUS_LABELS_EN total",      total(V.OFFBOARDING_STATUS_LABELS_EN, V.OFFBOARDING_STATUSES));
check("CLEARANCE_ITEM_STATUS_LABELS_BN total",   total(V.CLEARANCE_ITEM_STATUS_LABELS_BN, V.CLEARANCE_ITEM_STATUSES));
check("CLEARANCE_ITEM_STATUS_LABELS_EN total",   total(V.CLEARANCE_ITEM_STATUS_LABELS_EN, V.CLEARANCE_ITEM_STATUSES));
check("offboarding triggers are exactly the 4 H6.1 triggers", eq(V.OFFBOARDING_TRIGGERS, ["resignation","termination","fixed_term_end","retirement"]));
check("offboarding statuses exact (§6)",         eq(V.OFFBOARDING_STATUSES, ["initiated","access_revoked","completed","cancelled"]));
check("clearance item statuses exact (H6.2)",    eq(V.CLEARANCE_ITEM_STATUSES, ["pending","done","waived"]));
check("EMPLOYMENT_STATUSES gained retired + contract_ended so each H6.1 trigger maps to a status (D-#117)",
  V.EMPLOYMENT_STATUSES.includes("retired") && V.EMPLOYMENT_STATUSES.includes("contract_ended") &&
  ["resigned","terminated"].every((s) => V.EMPLOYMENT_STATUSES.includes(s)));
check("offboarding adds NO new permission — it composes from staff:manage (admin/clearance/access) + payroll:manage (settlement compute) + payroll:approve (settlement release/lock, D-#29/#117)",
  !V.LEGACY_PERMISSIONS.some((p) => p.startsWith("offboard")) &&
  V.roleHasPermission("OFFICE","staff:manage") && V.roleHasPermission("PRINCIPAL","payroll:approve") && !V.roleHasPermission("OFFICE","payroll:approve"));

console.log("=== C.12 Vocabulary-tracker vocab + data-driven program/direction model (VC-1 — prd-vocabulary-tracker §3, D-#104/#105) ===");
check("VOCAB_PROGRAM_LABELS_BN total",   total(V.VOCAB_PROGRAM_LABELS_BN, V.VOCAB_PROGRAMS));
check("VOCAB_PROGRAM_LABELS_EN total",   total(V.VOCAB_PROGRAM_LABELS_EN, V.VOCAB_PROGRAMS));
check("VOCAB_DIRECTION_LABELS_BN total", total(V.VOCAB_DIRECTION_LABELS_BN, V.VOCAB_DIRECTIONS));
check("VOCAB_DIRECTION_LABELS_EN total", total(V.VOCAB_DIRECTION_LABELS_EN, V.VOCAB_DIRECTIONS));
check("vocab programs exact (D-#104/#105)",   eq(V.VOCAB_PROGRAMS, ["ENGLISH", "BANGLA", "ARABIC"]));
check("vocab directions exact (D-#105)",      eq(V.VOCAB_DIRECTIONS, ["DICTATION", "HEADWORD_TO_BANGLA", "BANGLA_TO_HEADWORD"]));
check("VOCAB_PROGRAM_DIRECTIONS total over programs; every listed direction is a real VocabDirection (§3.1)",
  V.VOCAB_PROGRAMS.every((p) => Array.isArray(V.VOCAB_PROGRAM_DIRECTIONS[p]) && V.VOCAB_PROGRAM_DIRECTIONS[p].length > 0 &&
    V.VOCAB_PROGRAM_DIRECTIONS[p].every((d) => V.VOCAB_DIRECTIONS.includes(d))));
check("every program declares DICTATION (the multi-field direction, §3.1)",
  V.VOCAB_PROGRAMS.every((p) => V.VOCAB_PROGRAM_DIRECTIONS[p].includes("DICTATION")));
check("VOCAB_DICTATION_FIELDS total + 1 or 2 fields per program (§3.1)",
  V.VOCAB_PROGRAMS.every((p) => [1, 2].includes(V.VOCAB_DICTATION_FIELDS[p])));
check("ENGLISH+ARABIC dictation = 2 fields, BANGLA = 1 (§3.1)",
  V.VOCAB_DICTATION_FIELDS.ENGLISH === 2 && V.VOCAB_DICTATION_FIELDS.ARABIC === 2 && V.VOCAB_DICTATION_FIELDS.BANGLA === 1);
check("BANGLA omits the reverse meaning direction (DICTATION + HEADWORD_TO_BANGLA only, §3.1)",
  eq(V.VOCAB_PROGRAM_DIRECTIONS.BANGLA, ["DICTATION", "HEADWORD_TO_BANGLA"]));
check("no vocab:* permission — word bank rides tracker:write/tracker:read; weekly assignment rides roster:manage (D-#94/#106 compose, no new perm)",
  !V.LEGACY_PERMISSIONS.some((p) => p.startsWith("vocab")));
// VC-2 — test lifecycle + assignment source (prd-vocabulary-tracker §3.3/§3.5, D-#106)
check("VOCAB_TEST_STATUS_LABELS_BN total",        total(V.VOCAB_TEST_STATUS_LABELS_BN, V.VOCAB_TEST_STATUSES));
check("VOCAB_TEST_STATUS_LABELS_EN total",        total(V.VOCAB_TEST_STATUS_LABELS_EN, V.VOCAB_TEST_STATUSES));
check("vocab test statuses exact (§3.3)",         eq(V.VOCAB_TEST_STATUSES, ["draft", "ready", "marked"]));
check("VOCAB_ASSIGNMENT_SOURCE_LABELS_BN total",  total(V.VOCAB_ASSIGNMENT_SOURCE_LABELS_BN, V.VOCAB_ASSIGNMENT_SOURCES));
check("VOCAB_ASSIGNMENT_SOURCE_LABELS_EN total",  total(V.VOCAB_ASSIGNMENT_SOURCE_LABELS_EN, V.VOCAB_ASSIGNMENT_SOURCES));
check("vocab assignment sources exact (§3.5)",    eq(V.VOCAB_ASSIGNMENT_SOURCES, ["direct", "proxy"]));
// VC-3 — per-(student × test) attendance status (prd-vocabulary-tracker §3.6/§4, D-#142)
check("VOCAB_ATTENDANCE_STATUS_LABELS_BN total",  total(V.VOCAB_ATTENDANCE_STATUS_LABELS_BN, V.VOCAB_ATTENDANCE_STATUSES));
check("VOCAB_ATTENDANCE_STATUS_LABELS_EN total",  total(V.VOCAB_ATTENDANCE_STATUS_LABELS_EN, V.VOCAB_ATTENDANCE_STATUSES));
check("vocab attendance statuses exact (§3.6)",   eq(V.VOCAB_ATTENDANCE_STATUSES, ["PRESENT", "ABSENT"]));
// VC-4 — guardian-message delivery: VOCAB_RESULT notification kind + the vocab.result.* template keys (prd-vocabulary-tracker §8, D-#154)
check("VOCAB_RESULT is a registered NotificationKind (§8, extends §C.5)", V.NOTIFICATION_KINDS.includes("VOCAB_RESULT"));
check("vocab.result.* guardian-message template keys registered (Regular/Perfect/Absent/Cumulative + title, §8 — built on the MT registry, D-#131)",
  ["vocab.result.title","vocab.result.regular.body","vocab.result.perfect.body","vocab.result.absent.body","vocab.result.cumulative.body"].every((k) => V.MESSAGE_TEMPLATE_KEYS.includes(k) && V.MESSAGE_TEMPLATE_REGISTRY[k]));

console.log("=== C.13 Message-template vocab + code-default registry + RBAC invariants (MT-1 — prd-message-templates §3, D-#128–#131) ===");
check("TEMPLATE_LANGUAGE_MODES exact (D-#130)",        eq(V.TEMPLATE_LANGUAGE_MODES, ["BN", "EN", "BOTH"]));
check("TEMPLATE_LANGUAGE_MODE_LABELS_BN total",        total(V.TEMPLATE_LANGUAGE_MODE_LABELS_BN, V.TEMPLATE_LANGUAGE_MODES));
check("TEMPLATE_LANGUAGE_MODE_LABELS_EN total",        total(V.TEMPLATE_LANGUAGE_MODE_LABELS_EN, V.TEMPLATE_LANGUAGE_MODES));
check("MESSAGE_TEMPLATE_KEYS non-empty + unique",      V.MESSAGE_TEMPLATE_KEYS.length > 0 && new Set(V.MESSAGE_TEMPLATE_KEYS).size === V.MESSAGE_TEMPLATE_KEYS.length);
check("MESSAGE_TEMPLATE_REGISTRY total over keys (every key has a code default — D-#128/§3.2)",
  V.MESSAGE_TEMPLATE_KEYS.every((k) => {
    const d = V.MESSAGE_TEMPLATE_REGISTRY[k];
    return d && typeof d.bnDefault === "string" && d.bnDefault.length > 0 &&
      Array.isArray(d.placeholders) && typeof d.group === "string" && d.group.length > 0 &&
      typeof d.labelBn === "string" && d.labelBn.length > 0 &&
      V.TEMPLATE_LANGUAGE_MODES.includes(d.defaultLangMode);
  }));
check("registry has no key outside MESSAGE_TEMPLATE_KEYS",
  Object.keys(V.MESSAGE_TEMPLATE_REGISTRY).every((k) => V.MESSAGE_TEMPLATE_KEYS.includes(k)));
const tplTokens = (s) => (typeof s === "string" ? [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]) : []);
check("every {token} in a default body is a DECLARED placeholder (the edit-time safety net, applied to defaults — D-#129)",
  V.MESSAGE_TEMPLATE_KEYS.every((k) => {
    const d = V.MESSAGE_TEMPLATE_REGISTRY[k];
    const declared = new Set(d.placeholders);
    return [...tplTokens(d.bnDefault), ...tplTokens(d.enDefault)].every((t) => declared.has(t));
  }));
check("empty-EN guard at vocab level: a default langMode of EN/BOTH requires a non-empty enDefault (D-#130)",
  V.MESSAGE_TEMPLATE_KEYS.every((k) => {
    const d = V.MESSAGE_TEMPLATE_REGISTRY[k];
    return d.defaultLangMode === "BN" || (typeof d.enDefault === "string" && d.enDefault.length > 0);
  }));
check("template:manage = PRINCIPAL ONLY (verifier-proven exact-holder set — the payroll:approve/performance:signoff posture, D-#129)",
  V.roleHasPermission("PRINCIPAL", "template:manage") &&
  !["TEACHER", "OFFICE", "GUARDIAN"].some((r) => V.roleHasPermission(r, "template:manage")));
check("template:manage is BUILD (MT-1 active)", V.PERMISSION_BUILD_STATUS["template:manage"] === "build");

console.log("=== C.14 Class-test tracker vocab (CT-1 — prd-tracker-class-test §3.1, D-#119–#122) ===");
check("class-test statuses exact (§3.1)",        eq(V.CLASS_TEST_STATUSES, ["REQUESTED", "PRINTED", "CANCELLED"]));
check("CLASS_TEST_STATUS_LABELS_BN total",       total(V.CLASS_TEST_STATUS_LABELS_BN, V.CLASS_TEST_STATUSES));
check("CLASS_TEST_STATUS_LABELS_EN total",       total(V.CLASS_TEST_STATUS_LABELS_EN, V.CLASS_TEST_STATUSES));
check("class-test sources exact (§3.1)",         eq(V.CLASS_TEST_SOURCES, ["POOL_SET", "UPLOADED_PAPER"]));
check("CLASS_TEST_SOURCE_LABELS_BN total",       total(V.CLASS_TEST_SOURCE_LABELS_BN, V.CLASS_TEST_SOURCES));
check("CLASS_TEST_SOURCE_LABELS_EN total",       total(V.CLASS_TEST_SOURCE_LABELS_EN, V.CLASS_TEST_SOURCES));
check("CLASS_TEST_RESULT is a registered NotificationKind (§3.1/§8, extends §C.5)", V.NOTIFICATION_KINDS.includes("CLASS_TEST_RESULT"));
check("class-test attendance statuses exact (CT-2 §3.3/§4)", eq(V.CLASS_TEST_ATTENDANCE_STATUSES, ["PRESENT", "ABSENT"]));
check("CLASS_TEST_ATTENDANCE_STATUS_LABELS_BN total", total(V.CLASS_TEST_ATTENDANCE_STATUS_LABELS_BN, V.CLASS_TEST_ATTENDANCE_STATUSES));
check("CLASS_TEST_ATTENDANCE_STATUS_LABELS_EN total", total(V.CLASS_TEST_ATTENDANCE_STATUS_LABELS_EN, V.CLASS_TEST_ATTENDANCE_STATUSES));
// Class-test scripts (CS-1..CS-3, docs/prd-ct-scripts.md §4, D-#715–#719; app-native, NO wire twin)
check("CT_SCRIPT_STAGES exact — due → upload → published → with teacher → returned, + waived (D-#715/#719)",
  eq(V.CT_SCRIPT_STAGES, ["DUE","OVERDUE","UPLOAD_PENDING","UPLOAD_IN_PROGRESS","UPLOAD_DONE","PUBLISHED","WITH_TEACHER","RETURN_OVERDUE","RETURNED","WAIVED"]));
check("CT_SCRIPT_STAGE_LABELS_BN total", total(V.CT_SCRIPT_STAGE_LABELS_BN, V.CT_SCRIPT_STAGES));
check("CT_SCRIPT_STAGE_LABELS_EN total", total(V.CT_SCRIPT_STAGE_LABELS_EN, V.CT_SCRIPT_STAGES));
check("CT_SCRIPT_DUE_SCHOOL_DAYS is 1 school day (owner ruling, D-#715)", V.CT_SCRIPT_DUE_SCHOOL_DAYS === 1);
check("CT_SCRIPT_PUBLISHED is a registered NotificationKind (D-#716)", V.NOTIFICATION_KINDS.includes("CT_SCRIPT_PUBLISHED"));
check("no ctscript:* permission declared — composed perms only (D-#715)", !V.PERMISSIONS.some((p) => p.startsWith("ctscript:")));
// CT-3 — guardian-message delivery: CLASS_TEST_RESULT kind (above) + the class_test.result.* template keys (§8, D-#131/#160)
check("class_test.result.* guardian-message template keys registered (Regular/Excellent/Absent + title, §8 — built on the MT registry, D-#131)",
  ["class_test.result.title","class_test.result.regular.body","class_test.result.excellent.body","class_test.result.absent.body"].every((k) => V.MESSAGE_TEMPLATE_KEYS.includes(k) && V.MESSAGE_TEMPLATE_REGISTRY[k]));
// CT-4 — Office → teacher overdue-report chase wa.me template (§6/J6, D-#131/#167)
check("class_test.overdue_chase.wa template key registered (Office overdue-chase, §6 — built on the MT registry, D-#131)",
  V.MESSAGE_TEMPLATE_KEYS.includes("class_test.overdue_chase.wa") && !!V.MESSAGE_TEMPLATE_REGISTRY["class_test.overdue_chase.wa"]);
check("class test composes existing perms — no class-test:* permission (D-#94/#17)",
  !V.LEGACY_PERMISSIONS.some((p) => p.startsWith("class") || p.startsWith("classtest")));

console.log("=== C.15 Student-Comments / Parents-Meeting vocab (CM-1 — prd-comments-meetings §4, D-#114/#115) ===");
check("comment types exact (§3/§4 — the Form's M-column taxonomy)", eq(V.COMMENT_TYPES, ["GENERAL", "ATTENDANCE", "STUDY_HOMEWORK", "BEHAVIOUR", "SERIOUS_MATTER"]));
check("COMMENT_TYPE_LABELS_BN total", total(V.COMMENT_TYPE_LABELS_BN, V.COMMENT_TYPES));
check("COMMENT_TYPE_LABELS_EN total", total(V.COMMENT_TYPE_LABELS_EN, V.COMMENT_TYPES));
check("comment sentiments exact (§3/§4)", eq(V.COMMENT_SENTIMENTS, ["CONCERN", "POSITIVE"]));
check("COMMENT_SENTIMENT_LABELS_BN total", total(V.COMMENT_SENTIMENT_LABELS_BN, V.COMMENT_SENTIMENTS));
check("COMMENT_SENTIMENT_LABELS_EN total", total(V.COMMENT_SENTIMENT_LABELS_EN, V.COMMENT_SENTIMENTS));
check("comments compose existing perms — no comment:*/meeting:* permission (D-#17/#94)",
  !V.PERMISSIONS.some((p) => p.startsWith("comment") || p.startsWith("meeting")));
// CM-2 — daily delivery: STUDENT_COMMENT kind (extends §C.5) + the student_comment.* MT key (D-#131/#172)
check("STUDENT_COMMENT is a registered NotificationKind (CM-2 §6/J-CM1, extends §C.5)", V.NOTIFICATION_KINDS.includes("STUDENT_COMMENT"));
check("student_comment.* guardian-message template keys registered (title + body, §6 — built on the MT registry, D-#131)",
  ["student_comment.notify.title", "student_comment.notify.body"].every((k) => V.MESSAGE_TEMPLATE_KEYS.includes(k) && V.MESSAGE_TEMPLATE_REGISTRY[k]));

console.log("=== C.16 Classroom-observation vocab + the four new permissions (CO-1 — prd-classroom-observation §4/§5, D-#146/#147/#190/#191) ===");
check("OBSERVATION_FORMS exact (§4)",            eq(V.OBSERVATION_FORMS, ["REF11", "QURAN"]));
check("OBSERVATION_FORM_LABELS_BN total",        total(V.OBSERVATION_FORM_LABELS_BN, V.OBSERVATION_FORMS));
check("OBSERVATION_FORM_LABELS_EN total",        total(V.OBSERVATION_FORM_LABELS_EN, V.OBSERVATION_FORMS));
check("OBSERVATION_DOMAINS exact — 5 REF-11 domains (§4)", eq(V.OBSERVATION_DOMAINS, ["D1", "D2", "D3", "D4", "D5"]));
check("OBSERVATION_DOMAIN_LABELS_BN total",      total(V.OBSERVATION_DOMAIN_LABELS_BN, V.OBSERVATION_DOMAINS));
check("OBSERVATION_DOMAIN_LABELS_EN total",      total(V.OBSERVATION_DOMAIN_LABELS_EN, V.OBSERVATION_DOMAINS));
check("OBSERVATION_LEVELS exact 1..4 — no total/average (§4)", eq(V.OBSERVATION_LEVELS, [1, 2, 3, 4]));
check("OBSERVATION_LEVEL_LABELS_BN total",       total(V.OBSERVATION_LEVEL_LABELS_BN, V.OBSERVATION_LEVELS));
check("OBSERVATION_LEVEL_LABELS_EN total",       total(V.OBSERVATION_LEVEL_LABELS_EN, V.OBSERVATION_LEVELS));
check("OBSERVATION_GATES exact (§4)",            eq(V.OBSERVATION_GATES, ["G1", "G2"]));
check("OBSERVATION_GATE_LABELS_BN total",        total(V.OBSERVATION_GATE_LABELS_BN, V.OBSERVATION_GATES));
check("OBSERVATION_GATE_LABELS_EN total",        total(V.OBSERVATION_GATE_LABELS_EN, V.OBSERVATION_GATES));
check("GATE_RESULTS exact (§4)",                 eq(V.GATE_RESULTS, ["PASS", "BREACH"]));
check("GATE_RESULT_LABELS_BN total",             total(V.GATE_RESULT_LABELS_BN, V.GATE_RESULTS));
check("GATE_RESULT_LABELS_EN total",             total(V.GATE_RESULT_LABELS_EN, V.GATE_RESULTS));
check("OBSERVATION_STATES exact — UPLOADED→ASSIGNED→REVIEWED→TEACHER_RESPONDED, SUPERSEDED (§4)",
  eq(V.OBSERVATION_STATES, ["UPLOADED", "ASSIGNED", "REVIEWED", "TEACHER_RESPONDED", "SUPERSEDED"]));
check("OBSERVATION_STATE_LABELS_BN total",       total(V.OBSERVATION_STATE_LABELS_BN, V.OBSERVATION_STATES));
check("OBSERVATION_STATE_LABELS_EN total",       total(V.OBSERVATION_STATE_LABELS_EN, V.OBSERVATION_STATES));
check("GROWTH_PROGRESS exact (§4)",              eq(V.GROWTH_PROGRESS, ["YES", "PARTLY", "NOT_YET"]));
check("GROWTH_PROGRESS_LABELS_BN total",         total(V.GROWTH_PROGRESS_LABELS_BN, V.GROWTH_PROGRESS));
check("GROWTH_PROGRESS_LABELS_EN total",         total(V.GROWTH_PROGRESS_LABELS_EN, V.GROWTH_PROGRESS));
// the four NEW permissions — the sensitive part (the template:manage/performance:* verifier-proven precedent, D-#147/#191)
check("the 4 observation perms are declared + all BUILD (no pipeline residue)",
  ["observation:upload", "observation:review", "observation:read", "observation:manage"].every(
    (p) => V.PERMISSIONS.includes(p) && V.PERMISSION_BUILD_STATUS[p] === "build"));
check("observation:upload = PRINCIPAL+OFFICE only (upload+assign; D-#147)",
  V.roleHasPermission("PRINCIPAL", "observation:upload") && V.roleHasPermission("OFFICE", "observation:upload") &&
  !["TEACHER", "GUARDIAN"].some((r) => V.roleHasPermission(r, "observation:upload")));
check("observation:review = TEACHER ONLY — the assigned senior-teacher observer (resolver gates to observerId; Principal/Office/Guardian never review, D-#147)",
  V.roleHasPermission("TEACHER", "observation:review") &&
  !["PRINCIPAL", "OFFICE", "GUARDIAN"].some((r) => V.roleHasPermission(r, "observation:review")));
check("observation:read = PRINCIPAL+TEACHER+OFFICE (row-scoped in the resolver), GUARDIAN none — staff-internal (§7)",
  ["PRINCIPAL", "TEACHER", "OFFICE"].every((r) => V.roleHasPermission(r, "observation:read")) &&
  !V.roleHasPermission("GUARDIAN", "observation:read"));
check("observation:manage = PRINCIPAL+OFFICE only (designations/config/dashboards, D-#147)",
  V.roleHasPermission("PRINCIPAL", "observation:manage") && V.roleHasPermission("OFFICE", "observation:manage") &&
  !["TEACHER", "GUARDIAN"].some((r) => V.roleHasPermission(r, "observation:manage")));
check("GUARDIAN holds NO observation:* permission (staff-internal, §7)",
  !V.PERMISSIONS.filter((p) => p.startsWith("observation")).some((p) => V.roleHasPermission("GUARDIAN", p)));

console.log("=== C.16b Quran (ClassEcho) form payload enums (CO-5 — prd-classroom-observation §CO-5, D-#56; app-native, NO wire twin D-#46) ===");
// the 8 rating criteria — exact set + label maps TOTAL (BN + EN) with NO extra keys
check("QURAN_REVIEW_CRITERIA exact — the 8 ClassEcho rating items (§CO-5)",
  eq(V.QURAN_REVIEW_CRITERIA, ["SUBJECT_KNOWLEDGE", "ENGAGEMENT_WITH_STUDENTS", "USE_OF_TEACHING_AIDS",
    "INTERACTION_AND_QUESTION_HANDLING", "STUDENT_DISCIPLINE", "TEACHERS_CONTROL_OVER_CLASS",
    "PARTICIPATION_LEVEL_OF_STUDENTS", "COMPLETION_OF_PLANNED_SYLLABUS"]));
check("QURAN_REVIEW_CRITERIA is non-empty (8 items)", V.QURAN_REVIEW_CRITERIA.length === 8);
check("QURAN_REVIEW_CRITERIA_LABELS_BN total",   total(V.QURAN_REVIEW_CRITERIA_LABELS_BN, V.QURAN_REVIEW_CRITERIA));
check("QURAN_REVIEW_CRITERIA_LABELS_EN total",   total(V.QURAN_REVIEW_CRITERIA_LABELS_EN, V.QURAN_REVIEW_CRITERIA));
check("QURAN_REVIEW_CRITERIA labels have NO extra keys (BN + EN exact over the enum)",
  Object.keys(V.QURAN_REVIEW_CRITERIA_LABELS_BN).every((k) => V.QURAN_REVIEW_CRITERIA.includes(k)) &&
  Object.keys(V.QURAN_REVIEW_CRITERIA_LABELS_EN).every((k) => V.QURAN_REVIEW_CRITERIA.includes(k)));
// the 7 yes/no compliance items — exact set + label maps TOTAL (BN + EN) with NO extra keys
check("QURAN_COMPLIANCE_ITEMS exact — the 7 PRD-final yes/no items (§CO-5)",
  eq(V.QURAN_COMPLIANCE_ITEMS, ["CLASS_STARTED_ON_TIME", "CLASS_PERFORMED_AS_TRAINED", "MAINTAINS_DISCIPLINE",
    "STUDENTS_UNDERSTAND_LESSON", "CLASS_IS_INTERACTIVE", "SIGNS_HOMEWORK_DIARY", "CHECKS_HOMEWORK_DIARY"]));
check("QURAN_COMPLIANCE_ITEMS is non-empty (7 items)", V.QURAN_COMPLIANCE_ITEMS.length === 7);
check("QURAN_COMPLIANCE_ITEM_LABELS_BN total",   total(V.QURAN_COMPLIANCE_ITEM_LABELS_BN, V.QURAN_COMPLIANCE_ITEMS));
check("QURAN_COMPLIANCE_ITEM_LABELS_EN total",   total(V.QURAN_COMPLIANCE_ITEM_LABELS_EN, V.QURAN_COMPLIANCE_ITEMS));
check("QURAN_COMPLIANCE_ITEM labels have NO extra keys (BN + EN exact over the enum)",
  Object.keys(V.QURAN_COMPLIANCE_ITEM_LABELS_BN).every((k) => V.QURAN_COMPLIANCE_ITEMS.includes(k)) &&
  Object.keys(V.QURAN_COMPLIANCE_ITEM_LABELS_EN).every((k) => V.QURAN_COMPLIANCE_ITEMS.includes(k)));
check("Quran review scale is 1..5 (no total/average)", V.QURAN_REVIEW_SCORE_MIN === 1 && V.QURAN_REVIEW_SCORE_MAX === 5);

console.log("=== C.16c Review-scheduler support tiers (CO-6 — prd-classroom-observation §CO-6; app-native, NO wire twin D-#46) ===");
check("SUPPORT_TIERS exact — STRONG / DEVELOPING / NEEDS_SUPPORT (§CO-6)",
  eq(V.SUPPORT_TIERS, ["STRONG", "DEVELOPING", "NEEDS_SUPPORT"]));
check("SUPPORT_TIER_LABELS_BN total",            total(V.SUPPORT_TIER_LABELS_BN, V.SUPPORT_TIERS));
check("SUPPORT_TIER_LABELS_EN total",            total(V.SUPPORT_TIER_LABELS_EN, V.SUPPORT_TIERS));
check("SUPPORT_TIER labels have NO extra keys (BN + EN exact over the enum)",
  Object.keys(V.SUPPORT_TIER_LABELS_BN).every((k) => V.SUPPORT_TIERS.includes(k)) &&
  Object.keys(V.SUPPORT_TIER_LABELS_EN).every((k) => V.SUPPORT_TIERS.includes(k)));
check("CO-6 adds NO new permission (reuses observation:read / observation:manage)",
  !V.PERMISSIONS.includes("observation:schedule"));

console.log("=== C.17 Per-user access control: access:manage + RESERVED_PERMISSIONS + ASSIGNABLE_TEMPLATES + permission labels (AC-1 — prd-access-control §7/§8, D-#193/#210–#212) ===");
// access:manage — the per-user editor gate: declared, BUILD, PRINCIPAL-exact-holder (the template:manage/payroll:approve posture)
check("access:manage is declared + BUILD",
  V.PERMISSIONS.includes("access:manage") && V.PERMISSION_BUILD_STATUS["access:manage"] === "build");
check("access:manage = PRINCIPAL ONLY (verifier-proven exact-holder set — Office/Teacher/Guardian never, §7)",
  V.roleHasPermission("PRINCIPAL", "access:manage") &&
  !["TEACHER", "OFFICE", "GUARDIAN"].some((r) => V.roleHasPermission(r, "access:manage")));
// user:view_as — "View as" (VA-1, D-#638) made GRANTABLE by D-#639. The reversal is kept narrow by
// three invariants, all of which must hold together or the grant surface widens silently.
check("user:view_as is declared + BUILD (VA-1, D-#638/#639)",
  V.PERMISSIONS.includes("user:view_as") && V.PERMISSION_BUILD_STATUS["user:view_as"] === "build");
check("user:view_as is on the PRINCIPAL template and NO other role template (only an explicit AC-1 grant reaches a non-Principal, D-#639)",
  V.roleHasPermission("PRINCIPAL", "user:view_as") &&
  !["TEACHER", "OFFICE", "GUARDIAN"].some((r) => V.roleHasPermission(r, "user:view_as")));
check("user:view_as is NOT reserved — reserving it would make the D-#639 grant inert (it is subtracted for every non-Principal login)",
  !V.RESERVED_PERMISSIONS.includes("user:view_as"));
check("no ASSIGNABLE_TEMPLATE carries user:view_as (an added OFFICE/TEACHER hat must not hand over everyone else's account, D-#468/#639)",
  !V.ASSIGNABLE_TEMPLATES.some((r) => V.roleHasPermission(r, "user:view_as")));
// RESERVED_PERMISSIONS — exactly the five, all real perms, none reachable by a non-Principal template (the structural backstop, §5)
check("RESERVED_PERMISSIONS is exactly the five (§5/§8)",
  eq(V.LEGACY_RESERVED_PERMISSIONS, ["payroll:approve", "performance:signoff", "chat:oversee", "template:manage", "access:manage"]));
check("every RESERVED_PERMISSION is a declared PERMISSION",
  V.RESERVED_PERMISSIONS.every((p) => V.PERMISSIONS.includes(p)));
check("no RESERVED_PERMISSION appears in ROLE_PERMISSIONS.TEACHER or .OFFICE (reserved perms reach only PRINCIPAL, §8)",
  !V.RESERVED_PERMISSIONS.some((p) => V.roleHasPermission("TEACHER", p) || V.roleHasPermission("OFFICE", p)));
check("every RESERVED_PERMISSION IS held by PRINCIPAL (reserved = Principal-only, not Principal-never)",
  V.RESERVED_PERMISSIONS.every((p) => V.roleHasPermission("PRINCIPAL", p)));
// ASSIGNABLE_TEMPLATES — the only roles a Principal may add as an additional template (excludes PRINCIPAL + GUARDIAN, §8/J-AC4)
check("ASSIGNABLE_TEMPLATES is exactly TEACHER+OFFICE (excludes PRINCIPAL + GUARDIAN, §8)",
  eq(V.ASSIGNABLE_TEMPLATES, ["TEACHER", "OFFICE"]));
check("every ASSIGNABLE_TEMPLATE is a real Role",
  V.ASSIGNABLE_TEMPLATES.every((r) => V.ROLES.includes(r)));
// effectivePermissions — BYTE-IDENTICAL default: empty arrays ⇒ the old role set exactly, for EVERY role (J-AC5)
check("BYTE-IDENTICAL: effectivePermissions({role}) === permissionsForRole(role) for every role with empty arrays (J-AC5)",
  V.ROLES.every((r) => eq([...V.effectivePermissions({ role: r })], V.permissionsForRole(r))));
// PERMISSION_LABELS_BN/_EN — total over PERMISSIONS, each a non-empty {name, desc} (the AC-2 editor, §7)
const totalLabelObj = (labels, keys) =>
  keys.every((k) => labels[k] && typeof labels[k].name === "string" && labels[k].name.length > 0 &&
    typeof labels[k].desc === "string" && labels[k].desc.length > 0);
check("PERMISSION_LABELS_BN total over PERMISSIONS (name + desc)", totalLabelObj(V.PERMISSION_LABELS_BN, V.PERMISSIONS));
check("PERMISSION_LABELS_EN total over PERMISSIONS (name + desc)", totalLabelObj(V.PERMISSION_LABELS_EN, V.PERMISSIONS));
check("PERMISSION_LABELS have no key outside PERMISSIONS (BN + EN)",
  Object.keys(V.PERMISSION_LABELS_BN).every((k) => V.PERMISSIONS.includes(k)) &&
  Object.keys(V.PERMISSION_LABELS_EN).every((k) => V.PERMISSIONS.includes(k)));

console.log("=== C.17b Delegated scope actions — the EXTENT axis (ACS-1 — prd-access-control-scope §4.1/§11, D-#484–#489) ===");
// The action vocabulary exists and is non-empty; the status map + both label maps are TOTAL over it.
check("DELEGATED_ACTIONS is declared + non-empty (§4.1)",
  Array.isArray(V.DELEGATED_ACTIONS) && V.DELEGATED_ACTIONS.length > 0);
check("DELEGATED_ACTION_BUILD_STATUS covers every DELEGATED_ACTION",
  V.DELEGATED_ACTIONS.every((a) => a in V.DELEGATED_ACTION_BUILD_STATUS));
check("DELEGATED_ACTION_BUILD_STATUS has no key outside DELEGATED_ACTIONS",
  Object.keys(V.DELEGATED_ACTION_BUILD_STATUS).every((k) => V.DELEGATED_ACTIONS.includes(k)));
check("every status is exactly build|pipeline",
  V.DELEGATED_ACTIONS.every((a) => ["build", "pipeline"].includes(V.DELEGATED_ACTION_BUILD_STATUS[a])));
check("DELEGATED_ACTION_LABELS_BN total over DELEGATED_ACTIONS (name + desc)",
  totalLabelObj(V.DELEGATED_ACTION_LABELS_BN, V.DELEGATED_ACTIONS));
check("DELEGATED_ACTION_LABELS_EN total over DELEGATED_ACTIONS (name + desc)",
  totalLabelObj(V.DELEGATED_ACTION_LABELS_EN, V.DELEGATED_ACTIONS));
check("DELEGATED_ACTION_LABELS have no key outside DELEGATED_ACTIONS (BN + EN)",
  Object.keys(V.DELEGATED_ACTION_LABELS_BN).every((k) => V.DELEGATED_ACTIONS.includes(k)) &&
  Object.keys(V.DELEGATED_ACTION_LABELS_EN).every((k) => V.DELEGATED_ACTIONS.includes(k)));
// The two axes must never be confusable: a delegated action is NOT a permission and
// never grants one — the holder needs the Permission too (D-#484).
check("NO DELEGATED_ACTION collides with a PERMISSION string (the two axes stay distinct, §11)",
  !V.DELEGATED_ACTIONS.some((a) => V.PERMISSIONS.includes(a)));
check("NO PERMISSION collides with a DELEGATED_ACTION string (converse)",
  !V.PERMISSIONS.some((p) => V.DELEGATED_ACTIONS.includes(p)));
// isDelegatedActionActive mirrors the status map exactly (the editor's offer filter, D-#486)
check("isDelegatedActionActive === (status === build) for every action",
  V.DELEGATED_ACTIONS.every((a) =>
    V.isDelegatedActionActive(a) === (V.DELEGATED_ACTION_BUILD_STATUS[a] === "build")));
check("NO pipeline delegated actions remain after ACS-3 — every action's gate is tagged (§4.1: flipping one to build tags its call site in the SAME PR)",
  eq(V.DELEGATED_ACTIONS.filter((a) => V.DELEGATED_ACTION_BUILD_STATUS[a] !== "build"), []));
check("the ACS-3 duty action exists — the fold that retires the ad-hoc school-wide booleans (D-#489)",
  V.DELEGATED_ACTIONS.includes("confirm_homework_day"));

console.log("=== C.18 Finance/accounting vocab freeze + finance:manage RBAC (FIN-1 — prd-finance-fin1 §4/§5, D-#221–#223/#247; app-native, NO wire twin REQ §9) ===");
// ledgers — exactly the 5 (REQ §3); CASH/BANK/ONLINE + the 2 control ledgers
check("LEDGER_KINDS exact — the 5 ledgers (§4)", eq(V.LEDGER_KINDS, ["CASH","BANK","ONLINE","QARD_CONTROL","IOU_CONTROL"]));
check("LEDGER_KIND_LABELS_BN total", total(V.LEDGER_KIND_LABELS_BN, V.LEDGER_KINDS));
check("LEDGER_KIND_LABELS_EN total", total(V.LEDGER_KIND_LABELS_EN, V.LEDGER_KINDS));
// payment modes — the 3 finance movement modes, distinct from HR PAYMENT_METHODS
check("FINANCE_PAYMENT_MODES exact — CASH/BANK/ONLINE (§4)", eq(V.FINANCE_PAYMENT_MODES, ["CASH","BANK","ONLINE"]));
check("FINANCE_PAYMENT_MODE_LABELS_BN total", total(V.FINANCE_PAYMENT_MODE_LABELS_BN, V.FINANCE_PAYMENT_MODES));
check("FINANCE_PAYMENT_MODE_LABELS_EN total", total(V.FINANCE_PAYMENT_MODE_LABELS_EN, V.FINANCE_PAYMENT_MODES));
check("FINANCE_PAYMENT_MODES distinct from HR PAYMENT_METHODS (no namespace clash, §4)",
  !eq(V.FINANCE_PAYMENT_MODES, V.PAYMENT_METHODS) && V.PAYMENT_METHODS.includes("bkash") && !V.FINANCE_PAYMENT_MODES.includes("bkash"));
// income heads — the 11 ratified (D-#247)
check("FINANCE_INCOME_HEADS exact — the 11 ratified heads (§4, D-#247)",
  eq(V.FINANCE_INCOME_HEADS, ["ADMISSION_FEE","SESSION_FEE","TUITION_FEE","BOOKS_STATIONERIES","REVISION_FEE","TRANSPORT_FEE","APPLICATION_FORM_PROSPECTUS","SADAKA","SUBSIDY","EXAM_FEE","ID_CARD_FEE","OTHER_FEE","ZAKAT_RECEIVED","OTHER"]));
check("FINANCE_INCOME_HEADS is 14 (11 ratified + EXAM_FEE, ID_CARD_FEE — Eximus import; + ZAKAT_RECEIVED pass-through, 2026-12-11)", V.FINANCE_INCOME_HEADS.length === 14);
check("FINANCE_INCOME_HEAD_LABELS_BN total", total(V.FINANCE_INCOME_HEAD_LABELS_BN, V.FINANCE_INCOME_HEADS));
check("FINANCE_INCOME_HEAD_LABELS_EN total", total(V.FINANCE_INCOME_HEAD_LABELS_EN, V.FINANCE_INCOME_HEADS));
// student-fee heads — the 7 ratified (D-#247)
check("FINANCE_STUDENT_FEE_HEADS exact — the ratified heads (§4, D-#247) + EXAM_FEE",
  eq(V.FINANCE_STUDENT_FEE_HEADS, ["ADMISSION","SESSION","TUITION","BOOKS_STATIONERIES","REVISION","TRANSPORT","APPLICATION_FORM_PROSPECTUS","EXAM_FEE","OTHER"]));
check("FINANCE_STUDENT_FEE_HEADS is 9 (7 ratified + APPLICATION_FORM_PROSPECTUS — Eximus import — + EXAM_FEE)", V.FINANCE_STUDENT_FEE_HEADS.length === 9);
check("FINANCE_STUDENT_FEE_HEAD_LABELS_BN total", total(V.FINANCE_STUDENT_FEE_HEAD_LABELS_BN, V.FINANCE_STUDENT_FEE_HEADS));
check("FINANCE_STUDENT_FEE_HEAD_LABELS_EN total", total(V.FINANCE_STUDENT_FEE_HEAD_LABELS_EN, V.FINANCE_STUDENT_FEE_HEADS));
// ledger-movement heads — the 3, DISJOINT from income (FIN-5 never counts them as revenue)
check("FINANCE_LEDGER_MOVEMENT_HEADS exact — BANK_DEPOSIT/QARD_REPAYMENT/IOU_REPAYMENT (§4)",
  eq(V.FINANCE_LEDGER_MOVEMENT_HEADS, ["BANK_DEPOSIT","BANK_WITHDRAWAL","QARD_REPAYMENT","IOU_REPAYMENT"]));
check("FINANCE_LEDGER_MOVEMENT_HEADS disjoint from FINANCE_INCOME_HEADS (movements are NOT income, §4)",
  !V.FINANCE_LEDGER_MOVEMENT_HEADS.some((h) => V.FINANCE_INCOME_HEADS.includes(h)));
check("FINANCE_LEDGER_MOVEMENT_HEAD_LABELS_BN total", total(V.FINANCE_LEDGER_MOVEMENT_HEAD_LABELS_BN, V.FINANCE_LEDGER_MOVEMENT_HEADS));
check("FINANCE_LEDGER_MOVEMENT_HEAD_LABELS_EN total", total(V.FINANCE_LEDGER_MOVEMENT_HEAD_LABELS_EN, V.FINANCE_LEDGER_MOVEMENT_HEADS));
// expense heads — the 22 ratified (D-#247); SALARY present (HR feed)
check("FINANCE_EXPENSE_HEADS is the 22 ratified heads + ASSETS, ELECTRIC_EQUIPMENT (Eximus import) + ZAKAT_PASSED_ON (pass-through) incl. SALARY (§4, D-#247)",
  V.FINANCE_EXPENSE_HEADS.length === 25 && V.FINANCE_EXPENSE_HEADS.includes("SALARY") && V.FINANCE_EXPENSE_HEADS.includes("OTHER"));
check("FINANCE_PASS_THROUGH_HEADS are one income + one expense head (Zakat, owner ruling 11 Dec)", V.FINANCE_PASS_THROUGH_HEADS.length === 2 && V.FINANCE_INCOME_HEADS.includes("ZAKAT_RECEIVED") && V.FINANCE_EXPENSE_HEADS.includes("ZAKAT_PASSED_ON") && V.isPassThroughHead("ZAKAT_RECEIVED") && !V.isPassThroughHead("SADAKA"));
check("FINANCE_EXPENSE_HEAD_LABELS_BN total", total(V.FINANCE_EXPENSE_HEAD_LABELS_BN, V.FINANCE_EXPENSE_HEADS));
check("FINANCE_EXPENSE_HEAD_LABELS_EN total", total(V.FINANCE_EXPENSE_HEAD_LABELS_EN, V.FINANCE_EXPENSE_HEADS));
// Qard/IOU dir+type enums (frozen now; register is FIN-3)
check("QARD_IOU_DIRECTIONS exact (§4)", eq(V.QARD_IOU_DIRECTIONS, ["NEW_DISBURSEMENT","REPAYMENT_RECEIVED","ADJUSTMENT"]));
check("QARD_IOU_DIRECTION_LABELS_BN total", total(V.QARD_IOU_DIRECTION_LABELS_BN, V.QARD_IOU_DIRECTIONS));
check("QARD_IOU_DIRECTION_LABELS_EN total", total(V.QARD_IOU_DIRECTION_LABELS_EN, V.QARD_IOU_DIRECTIONS));
check("QARD_IOU_TYPES exact (§4)", eq(V.QARD_IOU_TYPES, ["QARD_E_HASANA","IOU"]));
check("QARD_IOU_TYPE_LABELS_BN total", total(V.QARD_IOU_TYPE_LABELS_BN, V.QARD_IOU_TYPES));
check("QARD_IOU_TYPE_LABELS_EN total", total(V.QARD_IOU_TYPE_LABELS_EN, V.QARD_IOU_TYPES));
// finance:manage — declared, BUILD, Principal+Office exact-holder; NOT reserved; TEACHER/GUARDIAN never
check("finance:manage is declared + BUILD (§5)",
  V.PERMISSIONS.includes("finance:manage") && V.PERMISSION_BUILD_STATUS["finance:manage"] === "build");
check("finance:manage = PRINCIPAL+OFFICE only; TEACHER/GUARDIAN never (§5, D-#221)",
  V.roleHasPermission("PRINCIPAL","finance:manage") && V.roleHasPermission("OFFICE","finance:manage") &&
  !["TEACHER","GUARDIAN"].some((r) => V.roleHasPermission(r, "finance:manage")));
check("finance:manage is NOT reserved (Office holds it — it is a delegable books perm, not Principal-only, D-#221)",
  !V.RESERVED_PERMISSIONS.includes("finance:manage"));
check("no finance:approve in FIN-1 (period-lock deferred to the slice that needs it, §5)",
  !V.PERMISSIONS.includes("finance:approve"));
// FIN-2A — posting kinds (additive; prd-finance-fin2 §3.A/§4, D-#224)
check("FINANCE_POSTING_KINDS exact — FEE_COLLECTION/OTHER_INCOME/EXPENSE/TRANSFER (FIN-2A §4)",
  eq(V.FINANCE_POSTING_KINDS, ["FEE_COLLECTION","OTHER_INCOME","EXPENSE","TRANSFER"]));
check("FINANCE_POSTING_KIND_LABELS_BN total", total(V.FINANCE_POSTING_KIND_LABELS_BN, V.FINANCE_POSTING_KINDS));
check("FINANCE_POSTING_KIND_LABELS_EN total", total(V.FINANCE_POSTING_KIND_LABELS_EN, V.FINANCE_POSTING_KINDS));
// FIN-2B — zakat/3rd-party fee-support (coverage types + allocation status + chase, D-#226/#227)
check("FEE_COVERAGE_TYPES exact — FULL/AMOUNT/HALF (FIN-2B §4, D-#226; PERCENT deferred)", eq(V.FEE_COVERAGE_TYPES, ["FULL","AMOUNT","HALF"]));
check("FINANCE_FEE_PAYERS exact — GUARDIAN/FUND, labels total", eq(V.FINANCE_FEE_PAYERS, ["GUARDIAN","FUND"]) && total(V.FINANCE_FEE_PAYER_LABELS_BN, V.FINANCE_FEE_PAYERS) && total(V.FINANCE_FEE_PAYER_LABELS_EN, V.FINANCE_FEE_PAYERS));
check("FEE_COVERAGE_TYPE_LABELS_BN total", total(V.FEE_COVERAGE_TYPE_LABELS_BN, V.FEE_COVERAGE_TYPES));
check("FEE_COVERAGE_TYPE_LABELS_EN total", total(V.FEE_COVERAGE_TYPE_LABELS_EN, V.FEE_COVERAGE_TYPES));
check("FEE_SUPPORT_ALLOCATION_STATUSES exact — ACTIVE/ENDED (FIN-2B §4)", eq(V.FEE_SUPPORT_ALLOCATION_STATUSES, ["ACTIVE","ENDED"]));
check("FEE_SUPPORT_ALLOCATION_STATUS_LABELS_BN total", total(V.FEE_SUPPORT_ALLOCATION_STATUS_LABELS_BN, V.FEE_SUPPORT_ALLOCATION_STATUSES));
check("FEE_SUPPORT_ALLOCATION_STATUS_LABELS_EN total", total(V.FEE_SUPPORT_ALLOCATION_STATUS_LABELS_EN, V.FEE_SUPPORT_ALLOCATION_STATUSES));
check("FINANCE_FEE_DUE is a registered NotificationKind (FIN-2B §6/J-FIN2-7, extends §C.5)", V.NOTIFICATION_KINDS.includes("FINANCE_FEE_DUE"));
check("finance.fee_due.chase.* guardian-message template keys registered (title + body + wa, §6 — MT registry, D-#131)",
  ["finance.fee_due.chase.title","finance.fee_due.chase.body","finance.fee_due.chase.wa"].every((k) => V.MESSAGE_TEMPLATE_KEYS.includes(k) && V.MESSAGE_TEMPLATE_REGISTRY[k]));
// FIN-3 — Qard/IOU party kinds (additive; prd-finance-fin3 §4, D-#232)
check("FINANCE_PARTY_KINDS exact — COMMUNITY/INDIVIDUAL/ORG (FIN-3 §4)", eq(V.FINANCE_PARTY_KINDS, ["COMMUNITY","INDIVIDUAL","ORG"]));
check("FINANCE_PARTY_KIND_LABELS_BN total", total(V.FINANCE_PARTY_KIND_LABELS_BN, V.FINANCE_PARTY_KINDS));
check("FINANCE_PARTY_KIND_LABELS_EN total", total(V.FINANCE_PARTY_KIND_LABELS_EN, V.FINANCE_PARTY_KINDS));
// FIN-4 — reconciliation sources (additive; prd-finance-fin4 §4, D-#235/#236)
check("RECON_SOURCES exact — BANK/EXIMUS (FIN-4 §4)", eq(V.RECON_SOURCES, ["BANK","EXIMUS"]));
check("RECON_SOURCE_LABELS_BN total", total(V.RECON_SOURCE_LABELS_BN, V.RECON_SOURCES));
check("RECON_SOURCE_LABELS_EN total", total(V.RECON_SOURCE_LABELS_EN, V.RECON_SOURCES));
// FIN-5 — budget line kinds (additive; prd-finance-fin5 §4, D-#237)
check("BUDGET_LINE_KINDS exact — EXPENSE/INCOME (FIN-5 §4)", eq(V.BUDGET_LINE_KINDS, ["EXPENSE","INCOME"]));
check("BUDGET_LINE_KIND_LABELS_BN total", total(V.BUDGET_LINE_KIND_LABELS_BN, V.BUDGET_LINE_KINDS));
check("BUDGET_LINE_KIND_LABELS_EN total", total(V.BUDGET_LINE_KIND_LABELS_EN, V.BUDGET_LINE_KINDS));

console.log("=== C.19 Saturday-Revision entry vocab (SR-1 — prd-sr1 §4, D-#241–#243; app-native, NO wire twin) ===");
// revision categories — exactly the 3 Hifz categories (§4)
check("REVISION_CATEGORIES exact — SABAQ/SABQI/MANZIL (§4)", eq(V.REVISION_CATEGORIES, ["SABAQ","SABQI","MANZIL"]));
check("REVISION_CATEGORY_LABELS_BN total", total(V.REVISION_CATEGORY_LABELS_BN, V.REVISION_CATEGORIES));
check("REVISION_CATEGORY_LABELS_EN total", total(V.REVISION_CATEGORY_LABELS_EN, V.REVISION_CATEGORIES));
// mistake categories — the 4 structured tajweed-mistake buckets (§4)
check("REVISION_MISTAKE_CATEGORIES exact — HARF/GHUNNAH/MADD/OTHER (§4)", eq(V.REVISION_MISTAKE_CATEGORIES, ["HARF","GHUNNAH","MADD","OTHER"]));
check("REVISION_MISTAKE_CATEGORY_LABELS_BN total", total(V.REVISION_MISTAKE_CATEGORY_LABELS_BN, V.REVISION_MISTAKE_CATEGORIES));
check("REVISION_MISTAKE_CATEGORY_LABELS_EN total", total(V.REVISION_MISTAKE_CATEGORY_LABELS_EN, V.REVISION_MISTAKE_CATEGORIES));
// SR-5 portion status (D-#835) — exactly the 4 outcomes
check("REVISION_PORTION_STATUSES exact — COMPLETED/PARTIAL/NOT_DONE/FAILED (SR-5)", eq(V.REVISION_PORTION_STATUSES, ["COMPLETED","PARTIAL","NOT_DONE","FAILED"]));
check("REVISION_PORTION_STATUS_LABELS_BN total", total(V.REVISION_PORTION_STATUS_LABELS_BN, V.REVISION_PORTION_STATUSES));
check("REVISION_PORTION_STATUS_LABELS_EN total", total(V.REVISION_PORTION_STATUS_LABELS_EN, V.REVISION_PORTION_STATUSES));
// SR-1 does NOT touch NOTIFICATION_KINDS / MT keys (those are SR-2 — keeps the footprint to the 2 entry enums)
// SR-2 — guardian delivery: SR_ABSENT/SR_DIGEST kinds (extends §C.5) + the sr.{absent,digest}.* MT keys (D-#244/#131)
check("SR_ABSENT + SR_DIGEST are registered NotificationKinds (SR-2 §4, extends §C.5)",
  V.NOTIFICATION_KINDS.includes("SR_ABSENT") && V.NOTIFICATION_KINDS.includes("SR_DIGEST"));
check("sr.absent.* + sr.digest.* guardian-message template keys registered (title + body + wa each — MT registry, D-#131)",
  ["sr.absent.title","sr.absent.body","sr.absent.wa","sr.digest.title","sr.digest.body","sr.digest.wa"].every((k) => V.MESSAGE_TEMPLATE_KEYS.includes(k) && V.MESSAGE_TEMPLATE_REGISTRY[k]));
// SR-3 — the stateless completeness-chase wa.me key (D-#246/#131)
check("sr.completeness_chase.wa template key registered (SR-3 §4 — Office nudge to the group's teacher)",
  V.MESSAGE_TEMPLATE_KEYS.includes("sr.completeness_chase.wa") && !!V.MESSAGE_TEMPLATE_REGISTRY["sr.completeness_chase.wa"]);

console.log("=== AR. Answer-script archive (prd-script-archive §4, D-#443–#447) ===");
check("ARCHIVE_SOURCE_KINDS exact — CLASS_TEST wired, EXAM reserved (D-#443)", eq(V.ARCHIVE_SOURCE_KINDS, ["CLASS_TEST","EXAM"]));
check("SCRIPT_BUNDLE_STATUSES exact — FILED/CHECKED_OUT/DISPOSED/VOID (D-#444)", eq(V.SCRIPT_BUNDLE_STATUSES, ["FILED","CHECKED_OUT","DISPOSED","VOID"]));
check("STORAGE_BOX_STATUSES exact — ACTIVE/RETIRED, never deleted (D-#445)", eq(V.STORAGE_BOX_STATUSES, ["ACTIVE","RETIRED"]));
check("ARCHIVE_SOURCE_KIND_LABELS_BN total",   total(V.ARCHIVE_SOURCE_KIND_LABELS_BN, V.ARCHIVE_SOURCE_KINDS));
check("ARCHIVE_SOURCE_KIND_LABELS_EN total",   total(V.ARCHIVE_SOURCE_KIND_LABELS_EN, V.ARCHIVE_SOURCE_KINDS));
check("SCRIPT_BUNDLE_STATUS_LABELS_BN total",  total(V.SCRIPT_BUNDLE_STATUS_LABELS_BN, V.SCRIPT_BUNDLE_STATUSES));
check("SCRIPT_BUNDLE_STATUS_LABELS_EN total",  total(V.SCRIPT_BUNDLE_STATUS_LABELS_EN, V.SCRIPT_BUNDLE_STATUSES));
check("STORAGE_BOX_STATUS_LABELS_BN total",    total(V.STORAGE_BOX_STATUS_LABELS_BN, V.STORAGE_BOX_STATUSES));
check("STORAGE_BOX_STATUS_LABELS_EN total",    total(V.STORAGE_BOX_STATUS_LABELS_EN, V.STORAGE_BOX_STATUSES));
check("no archive:* permission declared — composed perms only (D-#447)", !V.LEGACY_PERMISSIONS.some((p) => p.startsWith("archive:")));

console.log("=== SY. Exam syllabus (docs/prd-exam-syllabus.md §4, D-#530–#532; APP-NATIVE, NO wire twin) ===");
check("EXAM_TERMS exact — HALF_YEARLY/ANNUAL (§4)", eq(V.EXAM_TERMS, ["HALF_YEARLY","ANNUAL"]));
check("EXAM_TERM_LABELS_BN total", total(V.EXAM_TERM_LABELS_BN, V.EXAM_TERMS));
check("EXAM_TERM_LABELS_EN total", total(V.EXAM_TERM_LABELS_EN, V.EXAM_TERMS));
check("EXAM_COMPONENTS exact — CT/ADAB/FINAL/ORAL (§5.2, D-#531; ORAL owner 18 Dec 2026)", eq(V.EXAM_COMPONENTS, ["CT","ADAB","FINAL","ORAL"]));
check("EXAM_COMPONENT_LABELS_BN total", total(V.EXAM_COMPONENT_LABELS_BN, V.EXAM_COMPONENTS));
check("EXAM_COMPONENT_LABELS_EN total", total(V.EXAM_COMPONENT_LABELS_EN, V.EXAM_COMPONENTS));
check("SYLLABUS_STATUSES exact — DRAFT/TEACHER_REVIEW/PRINCIPAL_REVIEW/PUBLISHED (D-#533)",
  eq(V.SYLLABUS_STATUSES, ["DRAFT","TEACHER_REVIEW","PRINCIPAL_REVIEW","PUBLISHED"]));
check("SYLLABUS_STATUS_LABELS_BN total", total(V.SYLLABUS_STATUS_LABELS_BN, V.SYLLABUS_STATUSES));
check("SYLLABUS_STATUS_LABELS_EN total", total(V.SYLLABUS_STATUS_LABELS_EN, V.SYLLABUS_STATUSES));
check("SYLLABUS_ITEM_TYPES exact — 6 QUESTION_TYPES codes + creative/oral/practical/other (D-#530)",
  eq(V.SYLLABUS_ITEM_TYPES, ["mcq","short_answer","true_false","fill_blank","matching","descriptive","creative","oral","practical","other"]));
check("SYLLABUS_ITEM_TYPE_LABELS_BN total", total(V.SYLLABUS_ITEM_TYPE_LABELS_BN, V.SYLLABUS_ITEM_TYPES));
check("SYLLABUS_ITEM_TYPE_LABELS_EN total", total(V.SYLLABUS_ITEM_TYPE_LABELS_EN, V.SYLLABUS_ITEM_TYPES));
// D-#530 — the load-bearing check: the syllabus enum must NEVER be fused into the
// mirrored, wire-contract QUESTION_TYPES. Section A already pins QUESTION_TYPES to the
// envelope schema; this pins the two apart, so a "tidy-up" that merges them fails here.
check("QUESTION_TYPES is UNCHANGED by SY-1 — still exactly the 6 mirrored codes (D-#530)",
  eq(V.QUESTION_TYPES, ["mcq","short_answer","true_false","fill_blank","matching","descriptive"]));
check("SYLLABUS_ITEM_TYPES is a SUPERSET of QUESTION_TYPES, sharing code strings (D-#530)",
  V.QUESTION_TYPES.every((t) => V.SYLLABUS_ITEM_TYPES.includes(t)) && V.SYLLABUS_ITEM_TYPES.length > V.QUESTION_TYPES.length);
check("SYLLABUS_FULL_MARKS === 100 — one universal guard, every class (D-#532)", V.SYLLABUS_FULL_MARKS === 100);
// D-#533 — the sign-off is routine-derived, NOT a permission. A future exam:approve
// string would let AC-1 hand sign-off to someone who does not teach the subject.
check("no exam:approve / exam:publish permission — sign-off is routine-derived, publish rides the ROLE (D-#533/#397)",
  !V.PERMISSIONS.some((p) => p === "exam:approve" || p === "exam:publish"));
check("exam:manage held by PRINCIPAL + OFFICE only; TEACHER read-only; GUARDIAN none (§4)",
  V.roleHasPermission("PRINCIPAL","exam:manage") && V.roleHasPermission("OFFICE","exam:manage")
  && !V.roleHasPermission("TEACHER","exam:manage") && V.roleHasPermission("TEACHER","exam:read")
  && !V.roleHasPermission("GUARDIAN","exam:read") && !V.roleHasPermission("GUARDIAN","exam:manage"));

// --- Guardian work claim + return-from-leave (GC-1/RL-2, D-#551..#557) ------
// App-native vocabulary: no envelope twin, no import-contract sync (D-#46/#52).
check("WORK_CLAIM_TRACKER_LABELS_BN total", total(V.WORK_CLAIM_TRACKER_LABELS_BN, V.WORK_CLAIM_TRACKERS));
check("WORK_CLAIM_TRACKER_LABELS_EN total", total(V.WORK_CLAIM_TRACKER_LABELS_EN, V.WORK_CLAIM_TRACKERS));
check("WORK_CLAIM_STATUS_LABELS_BN total", total(V.WORK_CLAIM_STATUS_LABELS_BN, V.WORK_CLAIM_STATUSES));
check("WORK_CLAIM_STATUS_LABELS_EN total", total(V.WORK_CLAIM_STATUS_LABELS_EN, V.WORK_CLAIM_STATUSES));
check("WORK_CLAIM_REJECT_REASON_LABELS_BN total", total(V.WORK_CLAIM_REJECT_REASON_LABELS_BN, V.WORK_CLAIM_REJECT_REASONS));
check("WORK_CLAIM_REJECT_REASON_LABELS_EN total", total(V.WORK_CLAIM_REJECT_REASON_LABELS_EN, V.WORK_CLAIM_REJECT_REASONS));
check("ALREADY_RECORDED is history-only: kept in the enum (old rows keep a label), never selectable (D-#742)",
  V.WORK_CLAIM_REJECT_REASONS.includes("ALREADY_RECORDED") &&
  !V.WORK_CLAIM_REJECT_REASONS_SELECTABLE.includes("ALREADY_RECORDED") &&
  V.WORK_CLAIM_REJECT_REASONS_SELECTABLE.every((r) => V.WORK_CLAIM_REJECT_REASONS.includes(r)) &&
  V.WORK_CLAIM_REJECT_REASONS_SELECTABLE.length === V.WORK_CLAIM_REJECT_REASONS.length - 1);
check("work-claim statuses are exactly PENDING/ACCEPTED/REJECTED/EXPIRED (D-#552)",
  eq(V.WORK_CLAIM_STATUSES, ["PENDING", "ACCEPTED", "REJECTED", "EXPIRED"]));
check("a claim is only ever filable against DUE or CHASE — GIVEN is not late yet and ABSENT_REDELIVER means the child never received the work (D-#553)",
  eq(V.WORK_CLAIM_ELIGIBLE_STATES, ["DUE", "CHASE"]));
check("every eligible state is a real LifecycleState (D-#37 mirror)",
  V.WORK_CLAIM_ELIGIBLE_STATES.every((st) => V.LIFECYCLE_STATES.includes(st)));
check("ONE daily escalation digest at 10:30, before the 14:00 same-day floor — owner ruling 2026-10-04, D-#710 (replaces D-#554's 11:30/13:00 rungs)",
  V.WORK_CLAIM_DIGEST_MIN === 630 && V.WORK_CLAIM_DIGEST_MIN < V.WORK_CLAIM_SAME_DAY_MIN &&
  V.WORK_CLAIM_OFFICE_RUNG_MIN === undefined && V.WORK_CLAIM_PRINCIPAL_RUNG_MIN === undefined);
check("one re-claim only, and a 7-school-day window (D-#553)",
  V.WORK_CLAIM_MAX_ATTEMPTS === 2 && V.WORK_CLAIM_WINDOW_SCHOOL_DAYS === 7);
check("NO work-claim permission is added — guardians file under guardian:read_child, teachers resolve under tracker:write, Office reads under tracker:read (D-#551/#554)",
  !V.LEGACY_PERMISSIONS.some((p) => p.startsWith("claim") || p.startsWith("workclaim") || p.startsWith("work_claim")));
check("OFFICE still holds NO tracker permission — the Office nudges and can never resolve a claim (D-#554)",
  !V.ROLE_PERMISSIONS.OFFICE.some((p) => p.startsWith("tracker:")));
check("GUARDIAN gains no new permission for filing a claim (D-#551)",
  eq(V.ROLE_PERMISSIONS.GUARDIAN, ["guardian:read_child"]));

console.log("=== S. scholarship practice papers (SC-0.., D-#656..#665) ===");
// The TEACHER holds scholarship:manage as a BASE permission, so the permission is NOT the
// scope — the routine check lives in the service. This pins the posture, not the scope.
check("scholarship:manage + scholarship:read held by PRINCIPAL, OFFICE and TEACHER (D-#656)",
  ["PRINCIPAL", "OFFICE", "TEACHER"].every((r) =>
    V.roleHasPermission(r, "scholarship:manage") && V.roleHasPermission(r, "scholarship:read")));
check("GUARDIAN holds NO scholarship permission — a released analysis is read under guardian:read_child (SC-5)",
  !V.roleHasPermission("GUARDIAN", "scholarship:manage") && !V.roleHasPermission("GUARDIAN", "scholarship:read"));
// The exam:manage / D-#397 posture: RELEASE rides the PRINCIPAL role inside the resolver, so
// authoring can be delegated to Office or a senior teacher without handing over the release.
check("NO scholarship:publish permission exists — release rides the PRINCIPAL role, not a permission (D-#656)",
  !V.PERMISSIONS.some((p) => p.startsWith("scholarship:") && p !== "scholarship:manage" && p !== "scholarship:read"));
check("paper statuses are exactly DRAFT/DECLARED/SCORED/PUBLISHED",
  eq(V.SCHOLARSHIP_PAPER_STATUSES, ["DRAFT", "DECLARED", "SCORED", "PUBLISHED"]));
check("status labels are total over the statuses (BN)",
  V.SCHOLARSHIP_PAPER_STATUSES.every((s) => (V.SCHOLARSHIP_PAPER_STATUS_LABELS_BN[s] ?? "").length > 0));
check("attendance mirrors the class-test pair exactly — PRESENT/ABSENT (D-#660)",
  eq(V.SCHOLARSHIP_ATTENDANCE_STATUSES, V.CLASS_TEST_ATTENDANCE_STATUSES));
check("topic axes are exactly skill/content, each labelled (D-#665)",
  eq(V.SCHOLARSHIP_TOPIC_AXES, ["skill", "content"]) &&
  V.SCHOLARSHIP_TOPIC_AXES.every((a) => (V.SCHOLARSHIP_TOPIC_AXIS_LABELS_BN[a] ?? "").length > 0));
// SYLLABUS_ITEM_TYPES is app-native; QUESTION_TYPES is MIRRORED to the envelope schema. The
// scholarship item type reuses the former by design (D-#658), so the bank's import contract
// never moves for a reason that has nothing to do with importing. Pins the two apart.
check("scholarship reuses SYLLABUS_ITEM_TYPES and adds NO item-type enum of its own (D-#658)",
  V.SYLLABUS_ITEM_TYPES.includes("mcq") && V.SYLLABUS_ITEM_TYPES.includes("fill_blank") &&
  V.SYLLABUS_ITEM_TYPES.length > V.QUESTION_TYPES.length);
check("the reliability floor is a real positive mark count (D-#662)",
  Number.isInteger(V.SCHOLARSHIP_MIN_MARKS_FOR_VERDICT) && V.SCHOLARSHIP_MIN_MARKS_FOR_VERDICT > 0);
check("the absolute bands are ordered and inside 0..100, and the class-gap flag is negative (D-#663)",
  V.SCHOLARSHIP_BAND_WEAK_BELOW > 0 && V.SCHOLARSHIP_BAND_WEAK_BELOW < V.SCHOLARSHIP_BAND_GOOD_AT_OR_ABOVE &&
  V.SCHOLARSHIP_BAND_GOOD_AT_OR_ABOVE <= 100 && V.SCHOLARSHIP_CLASS_GAP_FLAG < 0);

// --- AG-3 weekly gift: the Office desk reaches the gift WITHOUT a tracker grant (D-#667) ---
check("gift:manage is PRINCIPAL + OFFICE only — TEACHER and GUARDIAN never (they reach the report via tracker:read, section-scoped)",
  V.roleHasPermission("PRINCIPAL","gift:manage") && V.roleHasPermission("OFFICE","gift:manage") &&
  !V.roleHasPermission("TEACHER","gift:manage") && !V.roleHasPermission("GUARDIAN","gift:manage"));
check("gift:manage exists as its OWN permission — the Office must not need tracker:read to hand out a gift (D-#554 stands)",
  V.PERMISSIONS.includes("gift:manage") && !V.ROLE_PERMISSIONS.OFFICE.some((p) => p.startsWith("tracker:")));
check("TEACHER keeps tracker:read — the gift report stays reachable for a class teacher (D-#479)",
  V.roleHasPermission("TEACHER","tracker:read"));

// --- HW-VOID: the desk removes a never-issued homework item WITHOUT a tracker grant (D-#741) ---
check("homework:void is PRINCIPAL + OFFICE only — TEACHER and GUARDIAN never (a teacher deletes her own via tracker:write, day open)",
  V.roleHasPermission("PRINCIPAL","homework:void") && V.roleHasPermission("OFFICE","homework:void") &&
  !V.roleHasPermission("TEACHER","homework:void") && !V.roleHasPermission("GUARDIAN","homework:void"));
check("homework:void exists as its OWN permission and OFFICE still holds no tracker:* (D-#554 stands)",
  V.PERMISSIONS.includes("homework:void") && !V.ROLE_PERMISSIONS.OFFICE.some((p) => p.startsWith("tracker:")));

// --- Mastery tracker (docs/prd-mastery.md, D-#775–#787) ---
check("mastery perms are declared and BUILD",
  ["mastery:read", "mastery:enter", "mastery:manage", "mastery:approve"].every(
    (p) => V.PERMISSIONS.includes(p) && V.PERMISSION_BUILD_STATUS[p] === "build"));
check("mastery:manage is PRINCIPAL only (catalogue, marks, tags, policy, switch)",
  V.roleHasPermission("PRINCIPAL", "mastery:manage") &&
  !["TEACHER", "OFFICE", "GUARDIAN"].some((r) => V.roleHasPermission(r, "mastery:manage")));
check("mastery:approve is on the PRINCIPAL template only — Office holders get it by PER-USER grant, no coordinator role (D-#786)",
  V.roleHasPermission("PRINCIPAL", "mastery:approve") &&
  !["TEACHER", "OFFICE", "GUARDIAN"].some((r) => V.roleHasPermission(r, "mastery:approve")) &&
  !V.RESERVED_PERMISSIONS.includes("mastery:approve") && !V.ROLES.includes("COORDINATOR"));
check("TEACHER holds mastery:read + mastery:enter (routine-scoped in the service); GUARDIAN holds no mastery:*",
  V.roleHasPermission("TEACHER", "mastery:read") && V.roleHasPermission("TEACHER", "mastery:enter") &&
  !V.PERMISSIONS.filter((p) => p.startsWith("mastery:")).some((p) => V.roleHasPermission("GUARDIAN", p)));
check("mastery covers every homework subject (ICT/BAN2/ENG2 included since YC-3), and no Quran (D-#784, D-#1312, D-#1480)",
  eq([...V.MASTERY_SUBJECTS], [...V.HW_SUBJECTS]) && ["ICT", "BAN2", "ENG2"].every((s) => V.MASTERY_SUBJECTS.includes(s)) && !V.MASTERY_SUBJECTS.includes("QURAN"));
check("MASTERY_SUBJECT_LABELS_BN/EN total", total(V.MASTERY_SUBJECT_LABELS_BN, V.MASTERY_SUBJECTS) && total(V.MASTERY_SUBJECT_LABELS_EN, V.MASTERY_SUBJECTS));
check("LO/domain codes accept Class 6 ICT / BAN2 / ENG2, refuse Class 7 (D-#1312)",
  V.MASTERY_LO_CODE_RE.test("LO-C6-BAN2-03-02.1") && V.MASTERY_LO_CODE_RE.test("LO-C6-ICT-01-01") &&
  V.MASTERY_LO_CODE_RE.test("LO-C6-ENG2-02-01") && !V.MASTERY_LO_CODE_RE.test("LO-C7-ICT-01-01") &&
  V.parseMasteryLoCode("LO-C6-BAN2-03-02.1")?.subject === "BAN2" &&
  V.MASTERY_DOMAIN_CODE_RE.test("DOM-ENG2-TENSE") && V.MASTERY_DOMAIN_CODE_RE.test("DOM-ICT-SAFE"));
check("LO code pattern: chapter outcome + skill strand accepted, malformed refused (D-#776)",
  V.MASTERY_LO_CODE_RE.test("LO-C3-MATH-07-03") && V.MASTERY_LO_CODE_RE.test("LO-C1-BAN-SK-HW-01") &&
  V.MASTERY_LO_CODE_RE.test("LO-NUR-ENG-01-01") && !V.MASTERY_LO_CODE_RE.test("LO-C7-MATH-01-01") &&
  !V.MASTERY_LO_CODE_RE.test("LO-C3-QURAN-01-01") && !V.MASTERY_LO_CODE_RE.test("TOP-MATH-C3-01"));
check("LO code pattern: sub-objective `.N` suffix accepted on objective + strand, malformed suffix refused (D-#921)",
  V.MASTERY_LO_CODE_RE.test("LO-C1-MATH-07-03.2") && V.MASTERY_LO_CODE_RE.test("LO-C1-MATH-07-03.12") &&
  V.MASTERY_LO_CODE_RE.test("LO-C1-MATH-SK-COL-01.1") && !V.MASTERY_LO_CODE_RE.test("LO-C1-MATH-07-03.") &&
  !V.MASTERY_LO_CODE_RE.test("LO-C1-MATH-07-03.123") && !V.MASTERY_LO_CODE_RE.test("LO-C1-MATH-07-03.2.1") &&
  V.parseMasteryLoCode("LO-C1-MATH-07-03.2")?.sub === 2 && V.parseMasteryLoCode("LO-C1-MATH-07-03.2")?.seq === 3 &&
  V.parseMasteryLoCode("LO-C1-MATH-07-03.2")?.objectiveCode === "LO-C1-MATH-07-03" && V.parseMasteryLoCode("LO-C1-MATH-07-03")?.sub === null);
check("domain code pattern DOM-<SUBJ>-<SLUG> (D-#921); level labels default ক্ষেত্র / শিখনফল / উপ-শিখনফল (D-#923)",
  V.MASTERY_DOMAIN_CODE_RE.test("DOM-MATH-ADD") && !V.MASTERY_DOMAIN_CODE_RE.test("DOM-QURAN-ADD") && !V.MASTERY_DOMAIN_CODE_RE.test("DOM-MATH-") &&
  V.MASTERY_LEVEL_LABEL_DEFAULTS.domainBn === "ক্ষেত্র" && V.MASTERY_LEVEL_LABEL_DEFAULTS.objectiveBn === "শিখনফল" &&
  V.MASTERY_LEVEL_LABEL_DEFAULTS.subBn === "উপ-শিখনফল");
check("mastery policy defaults: thresholds ordered and inside 0..100 (D-#779/#781)",
  V.MASTERY_POLICY_DEFAULTS.weakBelowPct < V.MASTERY_POLICY_DEFAULTS.improvingAtPct &&
  V.MASTERY_POLICY_DEFAULTS.improvingAtPct <= 100 && V.MASTERY_POLICY_DEFAULTS.sectionTriggerPct === 50 &&
  V.MASTERY_POLICY_DEFAULTS.minQuestionsForVerdict === 2 &&
  V.MASTERY_POLICY_DEFAULTS.assignmentMixWeak + V.MASTERY_POLICY_DEFAULTS.assignmentMixImproving +
    V.MASTERY_POLICY_DEFAULTS.assignmentMixRevision === 100);

// --- Mastery M-1: the bank speaks LO codes (D-#785) — THREE places agree on the pattern ---
{
  const PAYLOAD = JSON.parse(fs.readFileSync(new URL("../../server/import/LOCKED_QuestionPayload_Schema_v1.json", import.meta.url), "utf8"));
  const loSrc = V.MASTERY_LO_CODE_RE.source;
  const topicPat = new RegExp(PAYLOAD.properties.topic_tag.pattern);
  check("payload lo_codes item pattern === vocab MASTERY_LO_CODE_RE",
    PAYLOAD.properties.lo_codes?.items?.pattern === loSrc);
  check("envelope tags.lo_codes item pattern === vocab MASTERY_LO_CODE_RE",
    SCHEMA.properties.tags.properties.lo_codes?.items?.pattern === loSrc);
  check("payload topic_tag accepts BOTH a legacy TOP- code and an LO code (chapter + strand + `.N` sub), refuses malformed",
    topicPat.test("TOP-MATH-C3-05") && topicPat.test("LO-C3-MATH-07-03") && topicPat.test("LO-C1-BAN-SK-HW-01") &&
    topicPat.test("LO-C1-MATH-07-03.2") && !topicPat.test("LO-C1-MATH-07-03.") &&
    !topicPat.test("LO-C3-MATH-7-3") && !topicPat.test("LO-C3-QURAN-01-01"));
  check("one code per question (D-#926): payload lo_codes maxItems 1 AND the envelope question branch caps tags.lo_codes at 1",
    PAYLOAD.properties.lo_codes?.maxItems === 1 &&
    SCHEMA.allOf.some((b) => b.if?.properties?.doc_type?.const === "question" && b.then?.properties?.tags?.properties?.lo_codes?.maxItems === 1));
  check("session plans may carry many codes (prd-objective-tree §8.3): the shared envelope tags.lo_codes has NO maxItems",
    SCHEMA.properties.tags.properties.lo_codes?.maxItems === undefined &&
    !SCHEMA.allOf.some((b) => b.if?.properties?.doc_type?.const === "session_plan" && b.then?.properties?.tags?.properties?.lo_codes?.maxItems !== undefined));
  check("lo_codes stays OPTIONAL in the payload (a legacy question needs none)",
    !PAYLOAD.required.includes("lo_codes"));
}

// --- §C.PM: the permission matrix (D-#790–#801, docs/prd-permission-matrix.md) ---------------
// The D-#94 "compose existing permissions, no new permission" checks above now read the LEGACY
// list only: D-#799 supersedes that posture — a feature registers ALL its actions in the catalogue.
console.log("=== C.PM permission matrix (catalogue, role templates, ship-day equality) ===");
const CAT = V.CATALOGUE_PERMISSIONS;
const act = (p) => V.catalogueAction(p);
const flagged = (flag) => CAT.filter((p) => act(p).flags.includes(flag));
check("catalogue permissions are unique `feature:action` snake_case strings",
  new Set(CAT).size === CAT.length && CAT.every((p) => /^[a-z_]+:[a-z_]+$/.test(p)));
check("every feature sits in a known editor group and has BN + EN names",
  Object.values(V.FEATURE_CATALOGUE).every((f) => V.FEATURE_GROUPS.includes(f.group) && f.bn && f.en && Object.keys(f.actions).length > 0));
check("every action has a BN name, an EN name and a one-line description",
  CAT.every((p) => act(p).bn && act(p).en && act(p).desc));
check("legacy ∩ catalogue is exactly {attendance:mark, payroll:approve, mastery:approve} (same meaning in both)",
  eq(V.LEGACY_PERMISSIONS.filter((p) => CAT.includes(p)), ["attendance:mark", "payroll:approve", "mastery:approve"]));
check("PERMISSIONS = legacy ∪ catalogue, no duplicates",
  new Set(V.PERMISSIONS).size === V.PERMISSIONS.length && V.PERMISSIONS.length === new Set([...V.LEGACY_PERMISSIONS, ...CAT]).size);
check("PERMISSION_LABELS_BN / _EN and PERMISSION_BUILD_STATUS are total over PERMISSIONS",
  V.PERMISSIONS.every((p) => V.PERMISSION_LABELS_BN[p]?.name && V.PERMISSION_LABELS_EN[p]?.name && V.PERMISSION_BUILD_STATUS[p] === "build"));
check("LOCKED actions are exactly the thirty-one reserved catalogue actions (D-#797; +homework_integrity:settings D-#1676; +payroll:reopen D-#904; +system_health:ai_key D-#967; +ai_assist:read_all_chats D-#1104/#1138; +ai_assist:read_ai_log/delete_ai_log D-#1179; +ai_workspace:admin D-#1208; +year_change:cut_over D-#1451; +year_change:view/prepare/undo YC-4; +data_assistant:audit D-#1537; +support_profile:view_all/approve/process/manage, safeguarding:receive D-#1548/#1564; +book_lifecycle:finalize D-#1596; +fee_projection:view/complete_month)",
  eq(flagged("LOCKED"), ["payroll:approve", "payroll:reopen", "salary_advance:issue", "salary_advance:settle", "offboarding:settle",
    "fee_projection:view", "fee_projection:complete_month",
    "appraisal:sign_off", "conduct:sign_off", "chat:view_all", "message_templates:view", "message_templates:edit",
    "access_control:edit", "access_control:delegate", "system_health:ai_key", "ai_assist:read_all_chats", "ai_assist:read_ai_log", "ai_assist:delete_ai_log", "ai_workspace:admin", "year_change:view", "year_change:prepare", "year_change:undo", "year_change:cut_over", "data_assistant:audit", "book_lifecycle:finalize",
    "support_profile:view_all", "support_profile:approve", "support_profile:process", "support_profile:manage", "safeguarding:receive",
    // 2027 academic loop (D-#1676): the integrity thresholds are the Principal's alone.
    "homework_integrity:settings"]));
check("RESERVED_PERMISSIONS = the legacy five ∪ every LOCKED action",
  eq(V.RESERVED_PERMISSIONS, [...new Set([...V.LEGACY_RESERVED_PERMISSIONS, ...flagged("LOCKED")])]));
check("no LOCKED / PRINCIPAL_DEFAULT / ESCALATION action is on by default for TEACHER or OFFICE",
  [...flagged("LOCKED"), ...flagged("PRINCIPAL_DEFAULT"), ...flagged("ESCALATION")].every((p) => !act(p).teacher && !act(p).office));
check("PRINCIPAL holds every catalogue action; GUARDIAN holds none",
  eq(V.CATALOGUE_ROLE_DEFAULTS.PRINCIPAL, CAT) && V.CATALOGUE_ROLE_DEFAULTS.GUARDIAN.length === 0);
check("SELF actions are on for TEACHER and OFFICE and are not switchable",
  flagged("SELF").every((p) => V.CATALOGUE_ROLE_DEFAULTS.TEACHER.includes(p) && V.CATALOGUE_ROLE_DEFAULTS.OFFICE.includes(p) && !V.isSwitchablePermission(p)));
check("EDITABLE_ROLES is exactly TEACHER + OFFICE (D-#791)", eq(V.EDITABLE_ROLES, ["TEACHER", "OFFICE"]));
check("DELEGATED_ACTION_PERMISSIONS covers every delegated action with catalogue actions",
  eq(Object.keys(V.DELEGATED_ACTION_PERMISSIONS), V.DELEGATED_ACTIONS) &&
  Object.values(V.DELEGATED_ACTION_PERMISSIONS).every((l) => l.length > 0 && l.every((p) => CAT.includes(p))));
check("every LEGACY_PERMISSION_EXPANSION key is a legacy permission and every target is catalogued",
  Object.entries(V.LEGACY_PERMISSION_EXPANSION).every(([k, e]) => V.LEGACY_PERMISSIONS.includes(k) &&
    [...e.any, ...(e.adminTemplate ?? [])].every((p) => CAT.includes(p))));

// Ship day changes nobody's access (D-#795): a role's catalogue default = the expansion of its legacy
// permissions ∪ the actions it reached by a ROLE CHECK / designation today (pinned below; changing a
// default beyond the expansion means editing this list on purpose) ∪ SELF.
const ROLE_CHECK_DEFAULTS = {
  TEACHER: ["review_stats:view_own", "assignment:confirm_week", "assignment_gift:issue",
    // 2027 academic loop (docs/prd-academic-loop-2027.md §6, AL-0): declared ahead, row rules land with AL-7.
    "assignment:suggest", "assignment:accept_swap", "work_claim:view_all", "work_claim:remind",
    // AL-12 (D-#1676, owner R16): class + subject teachers investigate homework-check cases (row-scoped).
    "homework_integrity:view", "homework_integrity:record",
    "student_comments:view", "parents_meeting:view_brief", "monthly_report:review", "attendance:view",
    "teaching_notes:view", "teaching_notes:send", "english_drive:view", "english_drive:send",
    "library:lend", "library:return", "library:remind",
    // Class books (D-#870): every teacher reads the class books families read.
    "class_books:view",
    // Activity sheets (D-#988): teachers browse and, as class teachers, hand out / take back.
    "activity_sheets:view", "activity_sheets:check",
    // Exam routine (D-#883): every teacher reads the published routine.
    "exam_routine:view",
    // AI Assist rules (AI-3, D-#1093): every teacher reads the active comment standard.
    "ai_assist:read_rules",
    // AI comment checker (AI-5, D-#1095): every teacher may check a comment before saving.
    "ai_assist:check_comment",
    // AI teacher assistant (AI-6, D-#1096): every teacher may ask about their lesson.
    "ai_assist:chat",
    // Saturday revision SR-6 (D-#1174): a group lead declares the weekly target of their level.
    "saturday_revision:set_target",
    // Exams EX-1..EX-9 (D-#375–#382; the July exam:read/mark/custody for TEACHER): read, mark an
    // assigned paper, send results on, and hand over / acknowledge scripts.
    "exam_results:view", "exam_results:enter_marks", "exam_results:submit",
    "exam_custody:view", "exam_custody:hand_over", "exam_custody:acknowledge",
    // Exam-day area (D-#1732): the room's invigilator records question papers handed out.
    "exam_custody:papers_out",
    // Student support profile (D-#1547/#1548): a current teacher reads the card and writes reports.
    // Narrowed per child by currentSupportReaders (§8.2); Office never holds these.
    "support_profile:view", "support_profile:report",
    // Plan beside the book (PB-1, D-#1653): everyone who can open a plan reads the matching book chapter.
    "lesson_plans:read_book",
    // Trip day mode (picnic planner): every teacher sees the plan and counts heads for a group she leads/helps.
    "trip:view", "trip:count",
    // Giving out books and supplies: own sections only (row rule in distributionScope).
    "distribution:view", "distribution:give", "distribution:correct", "distribution:receive",
    // Student list of every class, basic facts only (owner 2 Jan 2027).
    "students:directory"],
  OFFICE: ["review_stats:view_all", "homework:view_all", "homework:undo_any",
    // 2027 academic loop (docs/prd-academic-loop-2027.md §6, AL-0): declared ahead of AL-7/8/11/12/13.
    "assignment:suggest", "assignment:accept_swap", "assignment:finalise_on_leave", "assignment:comment",
    "homework_integrity:view_all", "lesson_progress:set_targets", "reports:loop_health",
    // Plan beside the book (PB-1, D-#1653): the Office reads the book chapter beside a plan too.
    "lesson_plans:read_book",
    // Trip day mode (picnic planner): the Office sees, counts any group and manages the trip.
    "trip:view", "trip:count", "trip:manage",
    // AI Assist rules (AI-3, D-#1093): the Office reads the active standard too.
    "ai_assist:read_rules",
    // AI comment checker (AI-5, D-#1095): the Office writes comments too.
    "ai_assist:check_comment",
    // AI teacher assistant (AI-6, D-#1096): the Office may use it too.
    "ai_assist:chat",
    // One switch per report (D-#846) — the Office read every report by role before the matrix.
    "reports:hw_declare_pending", "reports:hw_issue_pending", "reports:hw_lifecycle", "reports:hw_weekly_unsubmitted",
    "reports:as_declare_pending", "reports:as_deliver_pending", "reports:as_print_pending", "reports:reconciliation",
    "reports:class_note", "reports:class_test", "reports:attendance", "reports:class_load",
    // D-#861: the reports that sat elsewhere — each mirrors the module read the Office already held.
    "reports:attendance_ranking", "reports:guardian_claims", "reports:workload", "reports:live_classes",
    "reports:class_test_dashboard", "reports:student_progress", "reports:revision_dashboard", "reports:lesson_progress",
    "reports:review_progress", "reports:reviewer_effectiveness", "reports:teaching_note_comments",
    "reports:finance_dashboard", "reports:daily_snapshot",
    // Question-bank coverage (OT-4, D-#947): owner 2026-11-04 — the Office reads it too.
    "reports:bank_coverage",
    // Storybook shelf SB-6 (D-#980): the Office runs the shelf, so it reads its three reports.
    "reports:storybook_series", "reports:storybook_books", "reports:storybook_readers", "reports:activity_skills", "reports:activity_sheets", "reports:activity_students",
    "assignment:view_all", "assignment:undo_any", "work_claim:view_all", "work_claim:remind", "set_tracker:view_all",
    "saturday_revision:view", "saturday_revision:view_all", "saturday_revision:enter_results", "saturday_revision:edit_all",
    "saturday_revision:send", "saturday_revision:correct", "saturday_revision:settings", "class_test:view_all", "class_test:register",
    // Saturday revision SR-6 (D-#1174): the Office declares targets, assigns listeners and releases.
    "saturday_revision:set_target", "saturday_revision:assign_listeners", "saturday_revision:release",
    "question_sets:view_all", "student_profile:view", "student_profile:view_all", "student_profile:export",
    "student_comments:view", "student_comments:view_all", "monthly_report:view", "monthly_report:review",
    "staff_records:view_sensitive", "lesson_plans:view_all", "question_bank:view_all", "teaching_notes:view",
    "teaching_notes:view_all", "teaching_notes:send", "english_drive:view", "english_drive:view_all",
    "english_drive:send", "admin_dashboard:view",
    // Homework-honesty check (GH-3, D-#1522): Office + Principal only; the Office reads the queue and records the outcome.
    "homework_integrity:view", "homework_integrity:record",
    // Pop-up notices (D-#857): owner, 2026-10-26 — "office and principal send"; the Office sends
    // with no approval step, so every action is on for the Office template from day one.
    "popup_notice:view", "popup_notice:send_staff", "popup_notice:send_guardian", "popup_notice:follow_up",
    // Class books (D-#870): the Office uploads and keeps the class book shelf.
    "class_books:view", "class_books:manage", "activity_sheets:view", "activity_sheets:issue", "activity_sheets:check", "activity_sheets:manage", "activity_sheets:settings",
    // Quran oral exam (D-#873): the Office plans, publishes, watches and locks it; teachers only examine (SELF).
    "quran_exam:view", "quran_exam:manage", "quran_exam:publish", "quran_exam:edit_all", "quran_exam:lock", "quran_exam:remind",
    // Nursery & KG oral exam (D-#1084): the Office sets papers and examiners, watches and locks; teachers only examine (SELF).
    "viva:view", "viva:manage", "viva:edit_all", "viva:lock",
    // Exam routine (D-#883): the Office writes and publishes it; everyone reads it.
    "exam_routine:view", "exam_routine:manage", "exam_routine:publish",
    // Exam paper bank (D-#1030): owner 2026-11-06 — "office can see" the Mohammadpur papers; the
    // Office keeps that shelf and reads the draft papers (managing drafts is Principal-default).
    "exam_papers:view_reference", "exam_papers:manage_reference", "exam_papers:view",
    // Comment read confirmation (D-#886): the Office sends comments, so it follows up on the unread ones.
    "student_comments:read_status",
    // Mark-submission guard (D-#889–#893): the Office gets the 09:30 list and reads correction notes.
    "mark_submission:alerts", "mark_submission:view_notes",
    // Staff letters sent to the app (D-#902): the Office issues letters, so it sends them.
    "staff_letters:send",
    // Salary-sent notice (D-#915): the Office pays the salaries, so it tells staff the money went out.
    "payroll:announce_paid",
    // Staff mistake record (D-#936–#939): the Office books warning meetings. Reading and reviewing
    // everyone's entries became Principal-only by default (D-#1020, quiet record).
    "staff_mistakes:meetings",
    // Exams EX-1..EX-9 (D-#375–#382; the July exam:manage/custody/read for OFFICE): the Office runs
    // the cycle and is the hub of every custody handover; it does not mark (no enter_marks).
    "exam_results:view", "exam_results:settings", "exam_results:assign", "exam_results:edit_all",
    "exam_results:reopen", "exam_results:comment", "exam_results:submit",
    // D-#1435: exam_results:publish left the Office template — approving and publishing results is the Principal's.
    "exam_custody:view", "exam_custody:hand_over", "exam_custody:acknowledge",
    // Exam-day area (D-#1732): the Office records question papers handed out for any room.
    "exam_custody:papers_out",
    // Giving out books and supplies: the Office sets the plan, hands over and sees every section.
    "distribution:view", "distribution:view_all", "distribution:give", "distribution:correct", "distribution:receive",
    "distribution:hand_over", "distribution:edit_all", "distribution:manage",
    // Student list of every class, basic facts only (owner 2 Jan 2027).
    "students:directory"],
};
for (const role of ["TEACHER", "OFFICE"]) {
  const expanded = new Set();
  for (const l of V.ROLE_PERMISSIONS[role]) for (const x of V.expandLegacyPermission(l, role === "OFFICE")) expanded.add(x);
  check(`ship-day equality: ${role} catalogue default = legacy expansion ∪ pinned role-check actions ∪ SELF`,
    eq(V.CATALOGUE_ROLE_DEFAULTS[role], [...new Set([...expanded, ...ROLE_CHECK_DEFAULTS[role], ...flagged("SELF")])]));
}
// The one deliberate change: the Principal holds every catalogue action, and attendance:mark is also
// a legacy name. Safe — assertMayMarkUnit still admits only the unit's marker of the day (no admin
// bypass), so a Principal marks only if he assigns himself (PRD §4.4).
check("transition: every role's LEGACY names resolve exactly as before the matrix (Principal + attendance:mark only)",
  V.ROLES.every((r) => eq([...V.effectivePermissions({ role: r })].filter((p) => V.LEGACY_PERMISSIONS.includes(p)),
    r === "PRINCIPAL" ? [...V.ROLE_PERMISSIONS[r], "attendance:mark"] : V.ROLE_PERMISSIONS[r].filter((p) => !V.RESERVED_PERMISSIONS.includes(p)))));
{
  const o = { TEACHER: { granted: ["homework:delete", "payroll:approve"], revoked: ["homework:return", "leave:apply"] } };
  const t = V.effectivePermissions({ role: "TEACHER" }, o);
  check("role edit: a TEACHER grant/revoke applies; a LOCKED grant and a SELF revoke are ignored",
    t.has("homework:delete") && !t.has("homework:return") && !t.has("payroll:approve") && t.has("leave:apply"));
  check("role edit: the legacy name tracker:write still answers as before (unswept gates unchanged)",
    t.has("tracker:write"));
  const jerin = V.effectivePermissions({ role: "TEACHER", grantedPermissions: ["homework:return"] }, o);
  check("a per-person grant beats the role revoke (D-#791)", jerin.has("homework:return"));
  const noRead = V.effectivePermissions({ role: "TEACHER", revokedPermissions: ["tracker:read"] });
  check("a legacy per-person revoke expands — and spares actions another held permission covers",
    !noRead.has("tracker:read") && !noRead.has("homework:view") && noRead.has("class_test:view"));
  const office = V.effectivePermissions({ role: "OFFICE", grantedPermissions: ["access_control:edit"] });
  check("a LOCKED action never reaches a non-Principal, even by per-person grant", !office.has("access_control:edit"));
}

console.log("=== C.20 Exams / report-card vocab (EX-1 — prd-exams §4, D-#375–#382; app-native, NO wire twin) ===");
check("EXAM_TERMS exact — HALF_YEARLY/ANNUAL (D-#380 terms stand alone)", eq(V.EXAM_TERMS, ["HALF_YEARLY","ANNUAL"]));
check("EXAM_TERM_LABELS_BN total", total(V.EXAM_TERM_LABELS_BN, V.EXAM_TERMS));
check("EXAM_TERM_LABELS_EN total", total(V.EXAM_TERM_LABELS_EN, V.EXAM_TERMS));
check("EXAM_STATUSES exact — the 7-step lifecycle", eq(V.EXAM_STATUSES, ["PLANNED","IN_PROGRESS","MARKING","TABULATED","APPROVED","PUBLISHED","ARCHIVED"]));
check("EXAM_STATUS_LABELS_BN total", total(V.EXAM_STATUS_LABELS_BN, V.EXAM_STATUSES));
check("EXAM_STATUS_LABELS_EN total", total(V.EXAM_STATUS_LABELS_EN, V.EXAM_STATUSES));
check("EXAM_COMPONENTS exact — CT/ADAB/FINAL/ORAL (§5.2)", eq(V.EXAM_COMPONENTS, ["CT","ADAB","FINAL","ORAL"]));
check("EXAM_COMPONENT_LABELS_BN total", total(V.EXAM_COMPONENT_LABELS_BN, V.EXAM_COMPONENTS));
check("EXAM_COMPONENT_LABELS_EN total", total(V.EXAM_COMPONENT_LABELS_EN, V.EXAM_COMPONENTS));
// ADAB's EN label is the syllabus block's "Adab" (dev wins, SY-1). The report card prints
// "Performance" from its own column header, not from this map.
check("MARK_ENTRY_STATUSES exact — PRESENT/ABSENT (per-COMPONENT, D-#377f)", eq(V.MARK_ENTRY_STATUSES, ["PRESENT","ABSENT"]));
check("MARK_ENTRY_STATUS_LABELS_BN total", total(V.MARK_ENTRY_STATUS_LABELS_BN, V.MARK_ENTRY_STATUSES));
check("MARK_ENTRY_STATUS_LABELS_EN total", total(V.MARK_ENTRY_STATUS_LABELS_EN, V.MARK_ENTRY_STATUSES));
check("GRADE_LETTERS exact + display glyphs total", eq(V.GRADE_LETTERS, ["A_PLUS","A","A_MINUS","B","C","D","F"]) && total(V.GRADE_LETTER_DISPLAY, V.GRADE_LETTERS));
check("DEFAULT_GRADE_SCALE covers every GRADE_LETTER exactly once, points 5/4/3.5/3/2/1/0 (§5.1)",
  eq(V.DEFAULT_GRADE_SCALE.map((r) => r.letter), V.GRADE_LETTERS)
  && eq(V.DEFAULT_GRADE_SCALE.map((r) => r.point), [5,4,3.5,3,2,1,0]));
check("DEFAULT_GRADE_SCALE bands are contiguous and cover 0..100 with no gap/overlap",
  V.DEFAULT_GRADE_SCALE.every((r) => r.minPercent <= r.maxPercent)
  && V.DEFAULT_GRADE_SCALE[0].maxPercent === 100
  && V.DEFAULT_GRADE_SCALE[V.DEFAULT_GRADE_SCALE.length - 1].minPercent === 0
  && V.DEFAULT_GRADE_SCALE.slice(1).every((r, i) => Math.abs(V.DEFAULT_GRADE_SCALE[i].minPercent - r.maxPercent) < 0.011));
check("CT_AGGREGATION_MODES exact — MEAN/BEST_N, BOTH ship (D-#378)", eq(V.CT_AGGREGATION_MODES, ["MEAN","BEST_N"]));
check("CT_AGGREGATION_MODE_LABELS_BN total", total(V.CT_AGGREGATION_MODE_LABELS_BN, V.CT_AGGREGATION_MODES));
check("CT_AGGREGATION_MODE_LABELS_EN total", total(V.CT_AGGREGATION_MODE_LABELS_EN, V.CT_AGGREGATION_MODES));
check("EXAM_DUTY_ROLES exact — the 5 duty rows (NOT ROLES entries, D-#375)", eq(V.EXAM_DUTY_ROLES, ["INVIGILATOR","CHECKER","RECHECKER","TABULATOR","MARK_RECHECKER"]));
check("EXAM_DUTY_ROLE_LABELS_BN total", total(V.EXAM_DUTY_ROLE_LABELS_BN, V.EXAM_DUTY_ROLES));
check("EXAM_DUTY_ROLE_LABELS_EN total", total(V.EXAM_DUTY_ROLE_LABELS_EN, V.EXAM_DUTY_ROLES));
check("no EXAM_DUTY_ROLE leaked into ROLES (the single TEACHER role is never widened)",
  !V.EXAM_DUTY_ROLES.some((d) => V.ROLES.includes(d)));
// D-#377a — nearest-0.5 rounding, THE single implementation both the screen and the PDF call
check("roundToHalf: 43.24→43 · 43.25→43.5 · 43.4→43.5 · 43.74→43.5 · 43.75→44 (half-up on the tie)",
  V.roundToHalf(43.24) === 43 && V.roundToHalf(43.25) === 43.5 && V.roundToHalf(43.4) === 43.5
  && V.roundToHalf(43.74) === 43.5 && V.roundToHalf(43.75) === 44);
check("convertMark scales onto the component max then rounds — 66/80→/90 = 74.5; 84/100→/90 = 75.5; 90/100→/90 = 81",
  V.convertMark(66, 80, 90) === 74.5 && V.convertMark(84, 100, 90) === 75.5 && V.convertMark(90, 100, 90) === 81);
check("convertMark is identity when the paper already matches the component scale", V.convertMark(57, 80, 80) === 57);
check("convertMark refuses a zero/negative paperFullMarks (no silent Infinity)", (() => {
  try { V.convertMark(10, 0, 80); return false; } catch { return true; }
})());
check("EXAM_PAPER_COMPONENT_TOTAL is 100 (the only composition guard, D-#376)", V.EXAM_PAPER_COMPONENT_TOTAL === 100);
// EX-6/EX-7 — the custody chain (D-#382)
// 12 stages cover the PRD's 13 table rows: question papers and blank scripts share
// QUESTION_ISSUE and are told apart by CUSTODY_ITEM_KINDS, not by a separate stage.
check("CUSTODY_STAGES — the 12 stages, in real-world order", eq(V.CUSTODY_STAGES, [
  "QUESTION_ISSUE","QUESTION_RETURN_UNUSED","SCRIPT_RETURN","CHECK_ISSUE","CHECK_RETURN",
  "RECHECK_ISSUE","RECHECK_RETURN","TABULATION_ISSUE","TABULATION_RETURN",
  "MARK_RECHECK_ISSUE","MARK_RECHECK_RETURN","ARCHIVE"]));
check("CUSTODY_STAGE_LABELS_BN total", total(V.CUSTODY_STAGE_LABELS_BN, V.CUSTODY_STAGES));
check("CUSTODY_STAGE_LABELS_EN total", total(V.CUSTODY_STAGE_LABELS_EN, V.CUSTODY_STAGES));
check("every ISSUE stage has a matching RETURN (no one-way leg in the chain)",
  V.CUSTODY_STAGES.filter((s) => s.endsWith("_ISSUE"))
    .every((s) => V.CUSTODY_STAGES.includes(s.replace(/_ISSUE$/, "_RETURN"))
      || s === "QUESTION_ISSUE")); // QUESTION_ISSUE returns via SCRIPT_RETURN + QUESTION_RETURN_UNUSED
check("CUSTODY_ITEM_KINDS exact", eq(V.CUSTODY_ITEM_KINDS, ["QUESTION_PAPER","BLANK_SCRIPT","ANSWER_SCRIPT","MARK_SHEET"]));
check("CUSTODY_ITEM_KIND_LABELS_BN total", total(V.CUSTODY_ITEM_KIND_LABELS_BN, V.CUSTODY_ITEM_KINDS));
check("CUSTODY_ITEM_KIND_LABELS_EN total", total(V.CUSTODY_ITEM_KIND_LABELS_EN, V.CUSTODY_ITEM_KINDS));
check("CUSTODY_EVENT_STATUSES exact — DISPUTED is a terminal state, not an error (D-#382)",
  eq(V.CUSTODY_EVENT_STATUSES, ["PENDING_ACK","ACKNOWLEDGED","DISPUTED","CANCELLED"]));
check("CUSTODY_EVENT_STATUS_LABELS_BN total", total(V.CUSTODY_EVENT_STATUS_LABELS_BN, V.CUSTODY_EVENT_STATUSES));
check("CUSTODY_EVENT_STATUS_LABELS_EN total", total(V.CUSTODY_EVENT_STATUS_LABELS_EN, V.CUSTODY_EVENT_STATUSES));

console.log(`\nRESULT: ${fails === 0 ? "PASS — all checks green" : fails + " FAILED"}`);
process.exit(fails === 0 ? 0 : 1);
