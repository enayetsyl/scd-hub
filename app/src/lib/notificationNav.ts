/**
 * Notification deep-links (N3.2) — kind + refs (+ the viewer's role) → the tab
 * stack screen the row is about. Used by the NotificationCenter row tap; a push
 * tap (N4.2) opens the NotificationCenter first (one hop — the row carries the
 * same link), which keeps the tap handler role-agnostic.
 *
 * Unknown kinds (a future server adds one before the app updates) return null —
 * the row still renders and marks read, it just doesn't navigate.
 */
import type { Role } from "@scd/shared";
import type { NotificationRefsT } from "../graphql/operations";
import { addDaysKey } from "./dates";

export interface NotificationTarget {
  /** A TabParamList key — the root navigate goes App → tab → screen. */
  tab: string;
  screen: string;
  params?: Record<string, unknown>;
}

export function notificationTarget(
  kind: string,
  refs: Partial<NotificationRefsT> | null | undefined,
  role: Role | null,
): NotificationTarget | null {
  const guardian = role === "GUARDIAN";
  switch (kind) {
    case "BELL_REMINDER":
      return { tab: "RoutineTab", screen: "BellSchedule" };
    case "ATTENDANCE_REMINDER":
      return { tab: "AttendanceTab", screen: "AttendanceHome" };
    case "CLASS_NOTE_PROMPT":
      // MyRoutine carries the teacher's day + the notes-to-publish prompt.
      return { tab: "RoutineTab", screen: "MyRoutine" };
    case "COVER_ASSIGNED":
      // My class notes ON THE COVER'S DATE — its `myDay` read overlays both cover
      // kinds (HR leave-cover + routine substitution). MyRoutine lists only the
      // teacher's own recurring slots live today, so a cover never appeared there,
      // and a teacher with no own slots yet saw "No routine slots" (owner report
      // 2026-09-30, a cover for the next day).
      return {
        tab: "ClassNotesTab",
        screen: "MyClassNotes",
        params: refs?.date ? { date: refs.date } : undefined,
      };
    case "CLASS_NOTE_ESCALATION":
      return { tab: "RoutineTab", screen: "RoutineHome" };
    case "CLASS_NOTE_PUBLISHED":
      // Guardians read class notes on the আজ home (N3.3).
      return guardian
        ? { tab: "GuardianHomeTab", screen: "GuardianHome" }
        : { tab: "RoutineTab", screen: "RoutineHome" };
    case "HW_PARENT_COMMS":
      return { tab: "HomeworkTab", screen: "HomeworkHome" };
    case "REVIEW_ASSIGNED": {
      // H-2: the daily backlog reminder + the supervisor's overdue line name their page ("Tab/Screen").
      const [stTab, stScreen] = (refs?.screenTarget ?? "").split("/");
      if (stTab && stScreen) return { tab: stTab, screen: stScreen };
      // OT-2: the objective-list review shares this review-duty kind; its rows carry masteryReviewId.
      if (refs?.masteryReviewId) return { tab: "MasteryTab", screen: "MasteryReview", params: { reviewId: refs.masteryReviewId } };
      // D-#1032: a draft exam paper to review ("list" = several papers in one notice).
      if (refs?.examPaperId)
        return refs.examPaperId === "list"
          ? { tab: "ExamPapersTab", screen: "ExamPapersHome" }
          : { tab: "ExamPapersTab", screen: "ExamPaperDraft", params: { paperId: refs.examPaperId } };
      return refs?.reviewAssignmentId && refs?.artifactId
        ? {
            tab: "ReviewTab",
            screen: "ReviewSubmit",
            params: { assignmentId: refs.reviewAssignmentId, artifactId: refs.artifactId },
          }
        : { tab: "ReviewTab", screen: "ReviewHome" };
    }
    case "LIBRARY_DUE_SOON":
    case "LIBRARY_OVERDUE":
      // Guardians have no Library tab — their child-loans card lives on আজ.
      return guardian
        ? { tab: "GuardianHomeTab", screen: "GuardianHome" }
        : { tab: "LibraryTab", screen: "LibraryHome" };
    // SB-3 (D-#982): a waitlisted storybook is held at the office — the family's storybook shelf.
    case "LIBRARY_HOLD_READY":
      return guardian ? { tab: "GuardianStoriesTab", screen: "StoryShelf" } : { tab: "StorybooksTab", screen: "StoryDesk" };
    // SB-4 (D-#984): a storybook lent / a sticker earned — the child's books.
    case "STORYBOOK_ISSUED":
    case "STORYBOOK_STICKER":
      return guardian ? { tab: "GuardianStoriesTab", screen: "StoryChildBooks" } : { tab: "StorybooksTab", screen: "StoryDesk" };
    // AS-4 (D-#988): an activity sheet came back checked — the child's sheets (answer page there).
    case "ACTIVITY_SHEET_CHECKED":
      return guardian ? { tab: "GuardianActivityTab", screen: "ActivityChildSheets" } : { tab: "ActivityTab", screen: "ActivityDesk" };
    // D-#296: a filed/finished print job lands the operator/teacher on the queue.
    case "PRINT_REQUESTED":
    case "PRINT_DELIVERED":
      return { tab: "PrintTab", screen: "PrintHome" };

    // --- D-#301: the 15 previously unmapped kinds ---------------------------

    // CO-3 observation kinds all carry refs.observationId → the detail screen;
    // without it, fall back to the recipient's natural list.
    case "OBSERVATION_RELEASED":
    case "OBSERVATION_RESPONSE_REMINDER":
      // Teacher-facing: respond to their own observation.
      return refs?.observationId
        ? { tab: "ObservationTab", screen: "ObservationDetail", params: { observationId: refs.observationId } }
        : { tab: "ObservationTab", screen: "MyObservations" };
    // Observer-facing: the row they have just been handed. The detail screen carries
    // the রিভিউ করুন button for the assigned observer, so this lands them ON the work;
    // without the ref, their own queue is the honest fallback — never the hub, which
    // would make them hunt for which row was meant.
    case "OBSERVATION_ASSIGNED":
      return refs?.observationId
        ? { tab: "ObservationTab", screen: "ObservationDetail", params: { observationId: refs.observationId } }
        : { tab: "ObservationTab", screen: "ObservationReviewQueue" };
    case "OBSERVATION_RESPONDED":
    case "OBSERVATION_ESCALATED":
    case "OBSERVATION_READY_TO_PUBLISH":
    case "OBSERVATION_REJECTED":
      // Manager-facing (Principal/Office). A rejection lands on the row, where the
      // reason and the Restore action are.
      return refs?.observationId
        ? { tab: "ObservationTab", screen: "ObservationDetail", params: { observationId: refs.observationId } }
        : { tab: "ObservationTab", screen: "ObservationHome" };

    // Homework daily-confirm ladder: the confirmer reconciles; Office/Principal
    // oversee via the reconciliation report (their surface regardless of tabs).
    case "HW_PENDING_REMINDER":
      return { tab: "HomeworkTab", screen: "HomeworkReconcile", params: refs?.date ? { date: refs.date } : undefined };
    case "HW_PENDING_ESCALATION":
      return { tab: "AdminTab", screen: "ReconciliationReport" };
    // D-#314: the auto-issue notice — land the confirmer on the day's reconcile
    // view (read-only once reconciled) so they can see what the system issued.
    case "HW_AUTO_ISSUED":
      return { tab: "HomeworkTab", screen: "HomeworkReconcile", params: refs?.date ? { date: refs.date } : undefined };

    // D-#342 CT question loop: the teacher lands on their request list; the
    // office lands on the work queue.
    case "CT_QUESTION_REVIEW":
      return { tab: "ClassTestTab", screen: "MyCtQuestions" };
    case "CT_QUESTION_OFFICE":
      return { tab: "ClassTestTab", screen: "CtQuestionQueue" };

    // CT-8 submit/approve loop, both halves on the exam itself rather than on a list
    // the recipient then has to search. Each falls back to its old list screen when
    // the row carries no exam id.
    //   SUBMITTED → the approver (Principal/Office) lands on the exam's RESULTS
    //   screen (D-#637, owner 2026-09-03). It used to open the publish screen, which
    //   offers অনুমোদন / ফেরত with the marks themselves nowhere in sight — the
    //   approver's first act is to READ what the teacher entered, and the results
    //   screen carries "প্রকাশ করুন" straight through to publish once they have.
    //   PUBLISHED → the exam's teacher lands on the read-only results view: the
    //   notice tells them the marks reached guardians, and this is the screen that
    //   shows what was released. NOT the publish screen — nothing is left for them
    //   to do there once it is out.
    case "CT_RESULT_SUBMITTED":
      return refs?.classTestId
        ? {
            tab: "ClassTestTab",
            screen: "ClassTestResults",
            params: { testId: refs.classTestId, title: refs.ctId ?? "" },
          }
        : { tab: "ClassTestTab", screen: "ClassTestDashboard" };
    case "CT_RESULT_PUBLISHED":
      return refs?.classTestId
        ? {
            tab: "ClassTestTab",
            screen: "ClassTestResultsView",
            params: { testId: refs.classTestId, title: refs.ctId ?? "" },
          }
        : { tab: "ClassTestTab", screen: "ClassTestHome" };

    // Guardian chase/result/delivery kinds → the child's screen; the staff
    // fallbacks are defensive (these kinds are guardian-addressed today).
    case "HW_CHASE":
    // D-#682: the resubmission notice lands on the same list. It is the notice
    // that MUST navigate — the whole failure it fixes was a parent who could not
    // find the handed-back script anywhere in the app.
    case "HW_RESUBMIT_ISSUED":
      return guardian
        ? { tab: "GuardianHomeworkTab", screen: "ChildHomework" }
        : { tab: "HomeworkTab", screen: "HomeworkHome" };
    // D-#452: the weekly digest lands the guardian on the child's homework list
    // preset to the digest's week (refs.date = the week's Sunday); staff land on
    // the weekly unsubmitted report.
    case "HW_WEEKLY_DIGEST":
      return guardian
        ? {
            tab: "GuardianHomeworkTab",
            screen: "ChildHomework",
            params: refs?.date
              ? {
                  studentId: refs.studentId ?? undefined,
                  from: refs.date,
                  to: addDaysKey(refs.date, 4), // Sun → Thu
                }
              : refs?.studentId
                ? { studentId: refs.studentId }
                : undefined,
          }
        : { tab: "ReportsTab", screen: "HwWeeklyUnsubmitted" };
    // D-#1679: the class teacher's daily "confirm this week" reminder → that section-week's reconcile page.
    case "AS_WEEK_PENDING_REMINDER":
      return refs?.academicYearId && refs?.sectionId && refs?.classId && refs?.weekNumber
        ? {
            tab: "AssignmentTab",
            screen: "AssignmentReconcile",
            params: {
              academicYearId: refs.academicYearId,
              sectionId: refs.sectionId,
              classId: refs.classId,
              weekNumber: refs.weekNumber,
              // The same "নভেম্বর · সপ্তাহ ৩" label the Assignments home shows, not the internal index.
              ...(refs.month != null && refs.weekOfMonth != null ? { month: refs.month, weekOfMonth: refs.weekOfMonth } : {}),
            },
          }
        : { tab: "AssignmentTab", screen: "AssignmentHome" };
    // Owner 22 Nov 2026: the 20:30 review statistics notice → the day-by-day statistics screen.
    case "REVIEW_DAILY_STATS":
      return { tab: "ReviewTab", screen: "ReviewStats" };
    // RF-2: a gold-change request (Principal) / its decision (reviewer) -> the Review home, where both lists live.
    case "REVIEW_GOLD_CHANGE":
      return { tab: "ReviewTab", screen: "ReviewHome" };
    // EF-4 (D-#1693): the exam paper review loop — the tap opens that paper (the refs carry examPaperId).
    case "EXAM_PAPER_REVIEW_SUBMITTED":
    case "EXAM_PAPER_BACK_TO_REVIEWER":
    case "EXAM_PAPER_FINAL":
      return refs?.examPaperId
        ? { tab: "ExamPapersTab", screen: "ExamPaperDraft", params: { paperId: refs.examPaperId } }
        : { tab: "ExamPapersTab", screen: "ExamPapersHome" };
    // EF-1 (D-#1690): a teacher opens "আমার পরীক্ষার ডিউটি"; a family opens the child's exam routine (room + seat).
    case "EXAM_SEAT_PLAN_PUBLISHED":
      return guardian
        ? { tab: "GuardianSyllabusTab", screen: "ChildExamRoutine" }
        : { tab: "SyllabusTab", screen: "MyExamDuty" };
    // Owner 29 Nov 2026: a check comment on a day's seat plan -> the Principal opens that exam's seat plan.
    case "EXAM_SEAT_PLAN_COMMENT":
      return refs?.examId
        ? { tab: "ExamsTab", screen: "ExamSeatPlan", params: { examId: refs.examId } }
        : { tab: "ExamsTab", screen: "ExamHome" };
    case "ASSIGNMENT_CHASE":
      return guardian
        ? { tab: "GuardianAssignmentsTab", screen: "ChildAssignments" }
        : { tab: "AssignmentTab", screen: "AssignmentHome" };
    case "FINANCE_CHANGE_REQUEST":
      return { tab: "FinanceTab", screen: "UndoRequests" };
    case "FINANCE_CHANGE_DECIDED":
      return { tab: "FinanceTab", screen: "MyRequests" };
    case "FINANCE_FEE_DUE":
      return guardian
        ? { tab: "GuardianHomeTab", screen: "ChildFees" }
        : { tab: "FinanceTab", screen: "FinanceHome" };
    case "CLASS_TEST_RESULT":
    // CS-3 (D-#716): the scanned script opens from the same result card ("খাতা দেখুন").
    case "CT_SCRIPT_PUBLISHED":
      // D-#732: a guardian's results (and their scripts) live on the Class Test tab.
      return guardian
        ? { tab: "GuardianClassTestTab", screen: "ChildClassTests" }
        : { tab: "ClassTestTab", screen: "ClassTestHome" };
    case "CLASS_TEST_OVERDUE_DIGEST":
      // D-#603: the digest carries only counts, so the row MUST land on the
      // dashboard that lists which exams they are. Office/Principal only — a
      // guardian can never receive this kind.
      return { tab: "ClassTestTab", screen: "ClassTestDashboard" };
    // SP-4 (D-#738) improvement actions.
    case "IMPROVEMENT_ACTION_ASSIGNED":
      // The task is ticked from Today on both sides; the card lists it on its first day.
      return guardian ? { tab: "GuardianHomeTab", screen: "GuardianHome" } : { tab: "HomeTab", screen: "Today" };
    case "IMPROVEMENT_TASKS_PENDING":
      // Office/Principal: the list where they mark on the teacher's behalf.
      return { tab: "ClassTestTab", screen: "ImprovementDayTasks" };
    case "IMPROVEMENT_GUARDIAN_MISSED":
      // The class teacher: the student's progress page needs roster:manage, so the row
      // lands on their Today; the notification text names the child and the subject.
      return { tab: "HomeTab", screen: "Today" };
    // MC-2 (D-#756) parents'-meeting comment reminders — both cards live on Today.
    case "MEETING_NOTE_REMINDER":
    case "MEETING_SUMMARY_REMINDER":
      return { tab: "HomeTab", screen: "Today" };
    // Mastery (M-6, D-#812). Staff land on the action; without an id, on the school's list.
    case "MASTERY_PROPOSAL":
      return refs?.masteryActionId
        ? { tab: "MasteryTab", screen: "MasteryAction", params: { actionId: refs.masteryActionId } }
        : { tab: "MasteryTab", screen: "MasteryLeader" };
    case "MASTERY_EXTRA_CLASS":
      // A guardian's notice has no action id (they never see the action): their child's progress.
      return guardian
        ? { tab: "GuardianHomeTab", screen: "ChildMastery" }
        : refs?.masteryActionId
          ? { tab: "MasteryTab", screen: "MasteryAction", params: { actionId: refs.masteryActionId } }
          : { tab: "MasteryTab", screen: "MasteryWork" };
    case "MASTERY_EXTRA_HOMEWORK":
      // PR-D: the guardian's child progress page lists it under "what the school did".
      return guardian ? { tab: "GuardianHomeTab", screen: "ChildMastery" } : { tab: "MasteryTab", screen: "MasteryWork" };
    // AL-8: the weekly-assignment suggestion. The draft-ready notice and a comment open the draft by id; the swap card
    // (to the class teacher, the Office and both subject teachers) opens the শাখা's week, where it is accepted or ignored.
    case "AS_DRAFT_READY":
    case "AS_COMMENT":
      return refs?.masteryAssignmentId
        ? { tab: "MasteryTab", screen: "AssignmentDraftReview", params: { assignmentId: refs.masteryAssignmentId } }
        : refs?.sectionId
          ? { tab: "MasteryTab", screen: "AssignmentWeekReview", params: refs.date ? { sectionId: refs.sectionId, dueDate: refs.date } : { sectionId: refs.sectionId } }
          : { tab: "MasteryTab", screen: "MasteryWork" };
    case "AS_SWAP_SUGGESTED":
      // The week's date rides on the notice, so the screen opens THAT week (a swap card is for one week).
      return refs?.sectionId
        ? { tab: "MasteryTab", screen: "AssignmentWeekReview", params: refs.date ? { sectionId: refs.sectionId, dueDate: refs.date } : { sectionId: refs.sectionId } }
        : { tab: "MasteryTab", screen: "MasteryWork" };
    case "MASTERY_ASSIGNMENT_SENT":
      // Guardian-only: the week's assignment sits on the Assignments tab (M-4b).
      return guardian
        ? { tab: "GuardianAssignmentsTab", screen: "ChildAssignments" }
        : { tab: "MasteryTab", screen: "MasteryWork" };
    // Mark-submission guard (D-#889–#893). The 09:30 list is a pop-up on app open; the
    // row reopens that day's list (D-#1106), which links on to each section's work.
    case "MARK_SUBMISSION_ESCALATION":
      return refs?.date
        ? { tab: "AssignmentTab", screen: "MarkEscalationList", params: { dateKey: refs.date } }
        : { tab: "AssignmentTab", screen: "MarkEscalationList" };
    case "MARK_CORRECTION":
      return { tab: "HrTab", screen: "MarkCorrections", params: { all: true } };
    case "STAFF_MISTAKE_EXPLAIN":
    case "STAFF_MISTAKE_DECIDED":
      // D-#937/#939 — both open the person's own আমার ভুল ও ব্যাখ্যা list.
      return { tab: "HrTab", screen: "MyMistakes" };
    case "STAFF_MISTAKE_WARNING":
    case "STAFF_MISTAKE_MEETING":
      // D-#940/#941 — the person's own list, which shows their warnings and meetings.
      return { tab: "HrTab", screen: "MyMistakes" };
    case "STAFF_MISTAKE_STEP":
      // D-#941 — reviewers / the Principal: who reached which step.
      return { tab: "HrTab", screen: "StaffMistakeSummary" };
    case "STAFF_MISTAKE_DAILY":
      // D-#1020 — the 18:00 report opens that day's list (refs.date).
      return { tab: "HrTab", screen: "MistakeReview", params: refs?.date ? { dateKey: refs.date } : undefined };
    case "STAFF_LETTER_SENT":
      // D-#902 — the letter waits in the staff member's own আমার চিঠি list.
      return { tab: "HrTab", screen: "MyLetters" };
    case "SALARY_SENT":
      // D-#915 — the full breakdown is the staff member's own payslip under আমার রেকর্ড.
      return { tab: "HrTab", screen: "MyRecord" };
    case "WORK_MARK_CORRECTED":
      // Guardian-only; `workClaimTracker` says which list (the WC-6 ref, on the wire).
      if (!guardian) return { tab: "HomeTab", screen: "Today" };
      return refs?.workClaimTracker === "HOMEWORK"
        ? { tab: "GuardianHomeworkTab", screen: "ChildHomework" }
        : { tab: "GuardianAssignmentsTab", screen: "ChildAssignments" };
    // AL-10 (R31): the weekly message for one child lands on that child's home, where the "এই সপ্তাহ" card is.
    case "GUARDIAN_WEEKLY_SUMMARY":
      return guardian
        ? { tab: "GuardianHomeTab", screen: "GuardianHome", params: refs?.studentId ? { studentId: refs.studentId } : undefined }
        : { tab: "HomeTab", screen: "Today" };
    // LP-4 (D-#828): guardian-only — the child's missed-lessons list.
    case "LESSON_MISSED":
      // GH-4: open the notice's own child (refs.studentId), as HW_WEEKLY_DIGEST does.
      return guardian
        ? { tab: "GuardianHomeTab", screen: "ChildMissedLessons", params: refs?.studentId ? { studentId: refs.studentId } : undefined }
        : { tab: "HomeTab", screen: "Today" };
    // AL-11 (R14, D-#1675): the Principal's "behind the term target" notice opens that শাখা × subject's tracker
    // (the session list + the on-track line); with no ids it opens the overview.
    case "LESSON_BEHIND":
      return refs?.sectionId && refs?.subject
        ? { tab: "ClassNotesTab", screen: "LessonTracker", params: { sectionId: refs.sectionId, subject: refs.subject } }
        : { tab: "ClassNotesTab", screen: "LessonProgress" };
    // AL-12 (R16, D-#1676): "a new homework check case" opens that case on the হোমওয়ার্ক যাচাই screen (staff only).
    case "INTEGRITY_CASE":
      return guardian ? null : { tab: "ReportsTab", screen: "HomeworkIntegrity" };
    // Student support profile (D-#1546): staff only; the notice names no child (§9.7).
    case "SUPPORT_PROFILE":
      return guardian ? null : { tab: "HomeTab", screen: "SupportHome" };
    case "SAFEGUARDING":
      return guardian ? null : { tab: "HomeTab", screen: "SafeguardingReferrals" };
    case "VOCAB_RESULT":
      return guardian
        ? { tab: "GuardianHomeTab", screen: "GuardianHome" }
        : { tab: "VocabTab", screen: "VocabHome" };
    case "STUDENT_COMMENT":
      return guardian
        ? { tab: "GuardianHomeTab", screen: "GuardianHome" }
        : { tab: "CommentsTab", screen: "CommentsHome" };
    case "SR_ABSENT":
    case "SR_DIGEST":
      return guardian
        ? { tab: "GuardianHomeTab", screen: "GuardianHome" }
        : { tab: "RevisionTab", screen: "RevisionHome" };

    // --- WC-6: the guardian work-claim loop -------------------------------
    // Every one of these was a dead-end tap: the kinds shipped with GC-1..GC-5
    // and RL-2 and none reached this switch, so a teacher told "a parent says the
    // work is done" tapped it and went nowhere — the one row where acting fast is
    // the whole point of the feature.

    // Teacher-addressed: the filing, the Office nudge and the WC-7 handover all
    // use this kind. আজ carries the claim card, which is where they act.
    case "WORK_CLAIM_FILED":
      return { tab: "HomeTab", screen: "Today" };
    // The 10:30 digest (D-#710) — Office and Principal land on the queue it counts
    // (which OFFICE reaches without any tracker permission), in the Reports tab since
    // D-#861. A TEACHER the Principal added to the digest may have no Reports tab, so
    // the same screen sits in their Home stack.
    case "WORK_CLAIM_ESCALATED":
      return role === "PRINCIPAL" || role === "OFFICE"
        ? { tab: "ReportsTab", screen: "WorkClaimQueue" }
        : { tab: "HomeTab", screen: "WorkClaimQueue" };
    // Guardian-addressed: the answer to what they filed. The tracker decides the
    // list — without it a homework answer would open the assignment tab.
    case "WORK_CLAIM_RESOLVED":
      if (!guardian) return { tab: "ReportsTab", screen: "WorkClaimQueue" };
      return refs?.workClaimTracker === "ASSIGNMENT"
        ? { tab: "GuardianAssignmentsTab", screen: "ChildAssignments" }
        : { tab: "GuardianHomeworkTab", screen: "ChildHomework" };
    // RL-2: the student is back. আজ carries the returning-students card, which
    // names the student and the work to ask for.
    case "STUDENT_RETURNED":
      return { tab: "HomeTab", screen: "Today" };

    // D-#644 — the exam syllabus. A guardian's own screen is their child's class,
    // so it takes no params; staff open the row itself, and SyllabusDetail is
    // addressed by the (exam × class × subject) triple the refs carry. Without all
    // three, fall back to the list rather than navigating to a broken screen.
    case "EXAM_SYLLABUS_PUBLISHED":
      if (guardian) return { tab: "GuardianSyllabusTab", screen: "ChildSyllabus" };
      return refs?.examId && refs?.classId && refs?.subject
        ? {
            tab: "SyllabusTab",
            screen: "SyllabusDetail",
            params: { examId: refs.examId, classId: refs.classId, subject: refs.subject },
          }
        : { tab: "SyllabusTab", screen: "SyllabusHome" };
    // Principal-addressed: the queue of syllabuses waiting on their signature.
    case "EXAM_SYLLABUS_AWAITING_PUBLISH":
      return { tab: "SyllabusTab", screen: "SyllabusApprovals" };
    // Exam custody (EX-8, D-#382): the receiver acknowledges / the Office settles a dispute —
    // both on that exam's custody screen.
    case "EXAM_CUSTODY_HANDOVER":
    case "EXAM_CUSTODY_DISPUTED":
      return refs?.examId
        ? { tab: "ExamsTab", screen: "ExamCustody", params: { examId: refs.examId } }
        : { tab: "ExamsTab", screen: "ExamHome" };
    // EX-9: a card set waiting on approval, or results published — the exam hub.
    case "EXAM_RESULT_SUBMITTED":
      return guardian ? null : { tab: "ExamsTab", screen: "ExamHome" };
    // Results published: a guardian lands on that child's result screen (the notice carries the
    // child and the exam); staff on the exam hub.
    case "EXAM_RESULT_PUBLISHED":
      return guardian
        ? {
            tab: "GuardianHomeTab",
            screen: "ChildResults",
            params: refs?.studentId ? { studentId: refs.studentId, ...(refs.examId ? { examId: refs.examId } : {}) } : undefined,
          }
        : { tab: "ExamsTab", screen: "ExamHome" };

    // The school showed a child's scanned exam papers: the same result screen, which lists them.
    case "EXAM_SCRIPT_PUBLISHED":
      return guardian
        ? {
            tab: "GuardianHomeTab",
            screen: "ChildResults",
            params: refs?.studentId ? { studentId: refs.studentId, ...(refs.examId ? { examId: refs.examId } : {}) } : undefined,
          }
        : { tab: "ExamsTab", screen: "ExamHome" };

    case "STAFF_LEAVE_SUBMITTED":
      // The notification exists to get someone to DECIDE. Without this case it fell to
      // `default: null`, so the row was a dead end — the Principal read "X applied for
      // leave", tapped it, went nowhere, and then walked to ছুটি ব্যবস্থাপনা by hand
      // (D-#582). That screen opens on the আবেদিত filter, which is this application.
      return { tab: "HrTab", screen: "LeaveAdmin" };

    // Work board (WB-1, D-#701): a task row lands ON the task; a digest/overdue
    // notice lands on the board itself.
    case "TASK_ASSIGNED":
    case "TASK_DONE":
    case "TASK_BLOCKED":
      return refs?.taskId
        ? { tab: "WorkBoardTab", screen: "TaskDetail", params: { taskId: refs.taskId } }
        : { tab: "WorkBoardTab", screen: "WorkBoard" };
    case "TASK_DUE_DIGEST":
    case "TASK_OVERDUE":
      return { tab: "WorkBoardTab", screen: "WorkBoard" };
    // D-#966: "tasks you gave" opens আমার দেওয়া কাজ.
    case "TASK_GIVEN_SUMMARY":
      return { tab: "WorkBoardTab", screen: "AssignedByMe" };
    // D-#1052: the 18:00 daily school report opens THAT day's report.
    case "DAILY_REPORT":
      return { tab: "ReportsTab", screen: "DailyReport", params: refs?.date ? { date: refs.date } : undefined };
    // AI-2 (D-#1103): an AI budget alert opens the AI keys & caps screen.
    case "AI_BUDGET_ALERT":
      return { tab: "AdminTab", screen: "AiSettings" };
    // AI Workspace W-4 (D-#1250): a finished batch job opens the workspace (the job is named in the text).
    case "AI_JOB_FINISHED":
      return { tab: "AiWorkspaceTab", screen: "AiWorkspaceHome" };
    // Book lifecycle (D-#1610): a filed report opens the book's triage; the rest open the book.
    case "BOOK_FEEDBACK_FILED":
      return refs?.bookId ? { tab: "BookLcTab", screen: "BookLcFeedback", params: { bookId: refs.bookId } } : { tab: "BookLcTab", screen: "BookLcList" };
    case "BOOK_EDIT_READY":
      return refs?.bookDraftId ? { tab: "BookLcTab", screen: "BookLcDraft", params: { draftId: refs.bookDraftId } } : { tab: "BookLcTab", screen: "BookLcList" };
    // Teacher-facing kinds open আমার বই (errata, release, my reports).
    case "BOOK_FEEDBACK_ANSWERED":
    case "BOOK_ERRATUM":
    case "BOOK_RELEASED":
      return { tab: "BookLcTeacherTab", screen: "BookLcMyBooks" };
    case "SCHOOL_NOTICE": {
      // D-#1072 — the page the school named, "Tab/Screen" like a pop-up's OPEN_SCREEN button.
      // No page = a plain message: the detail screen shows it whole with no button.
      const [tab, screen] = (refs?.screenTarget ?? "").split("/");
      return tab && screen ? { tab, screen, params: refs?.studentId ? { studentId: refs.studentId } : undefined } : null;
    }

    default:
      return null;
  }
}
