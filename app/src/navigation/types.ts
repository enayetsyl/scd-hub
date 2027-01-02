/** React Navigation param lists. One native-stack per tab; tabs gated by role. */
import type { NavigatorScreenParams } from "@react-navigation/native";

/** D-#336: a declared/issued item carried into DeclareHomework's edit mode —
 *  everything the form prefills from (all serializable; no refetch needed). */
export type HwEditItemParam = {
  itemId: string;
  hwId: string;
  subject: string;
  status: string;
  description: string | null;
  topTags: string[];
  timeDecl: number;
  qCount: number | null;
  poolRef: string | null;
  revItem: boolean;
  attachmentIds: string[];
  /** AL-5: the item's HW paper and its free lines (the picker's edit-mode load). */
  /** The paper's Mongo id (the print request) and its code (every mastery read / write). */
  paperId?: string | null;
  paperCode?: string | null;
  freeLines?: { kind: string; textBn: string; estMinutes: number }[];
};

/** Staff landing dashboard (UX-4, D-#265) — registered FIRST so staff land here. */
export type HomeStackParamList = {
  Today: undefined;
  /** Student support profile (docs/prd-child-support-profile.md §9; D-#1546). Never first. */
  SupportHome: undefined;
  SupportCard: { studentId: string; via: string; full?: boolean };
  SupportReportForm: { studentId: string; reportId?: string; source?: string };
  MySupportReports: undefined;
  SupportQueue: undefined;
  SupportReview: { reportId: string };
  SupportBatch: undefined;
  SafeguardingReferrals: undefined;
  /** D-#710: the claim queue for a teacher the Principal added to the 10:30 digest
   *  (teachers have no Admin tab). Registered AFTER Today, so Today stays initial. */
  WorkClaimQueue: undefined;
  /** MC-3 (D-#752): a subject teacher writes one child's meeting comment. `queue` = the
   *  same group's due children in order, for "Save & next". Never first in the stack. */
  MeetingSubjectNote: { meetingId: string; studentId: string; subject: string; queue?: string[] };
  /** MC-3: the class teacher writes a child's summary from every subject comment. */
  MeetingSummaryWrite: { meetingId: string; studentId: string; studentName: string };
  /** D-#850: the comment-writing guideline (static). Opened from both write screens and
   *  the daily reminder popup; never first in the stack. */
  MeetingCommentGuide: undefined;
  /** D-#855: আমার বার্তা — the pop-ups this person received (90 days). Never first. */
  MyPopups: undefined;
};

/** Which panel the Student Profile opens on (SP-3, prd-student-profile §8.1). */
export type StudentProfilePanelKey = "attendance" | "homework" | "assignment" | "classTest" | "lessons" | "comments";

/**
 * Student Profile route params. The screen is registered in EVERY stack that can
 * drill into a child (roster, attendance, homework, assignment, class test), so the
 * params live here once and each ParamList references this type — a second copy would
 * be a second contract.
 */
export type StudentProfileParams = {
  studentId: string;
  /** Shown until the header read lands; the profile re-labels itself from the server. */
  studentName?: string;
  /** Which tab to open (defaults to the Dashboard; "comments" opens Complaints) —
   *  lets an entry point land the teacher on the plane they were already looking at. */
  initialPanel?: StudentProfilePanelKey;
};

/** Teacher-first Class Notes entry (UX-8, D-#266) — own periods, zero selection. */
export type ClassNotesStackParamList = {
  /** `date` (YYYY-MM-DD) opens the day a deep link is about — a cover notification
   *  lands on the cover's date. Optional: this is the stack's initial route, so it
   *  also mounts with no params and then shows today. */
  MyClassNotes: { date?: string } | undefined;
  /** The archive: every note the caller may see, filtered + paginated. */
  AllClassNotes: undefined;
  /** LP-2 (D-#824): lesson-plan progress — the Office overview / a teacher's own শাখা. */
  LessonProgress: undefined;
  /** LP-2: one শাখা × subject's sessions in book order. Never the stack's first screen (it needs params). */
  LessonTracker: { sectionId: string; subject: string; title?: string };
  /** D-#1758: a tracker absentee's profile. Never the stack's first screen (it needs params). */
  StudentProfile: StudentProfileParams;
  /** AL-11 (D-#1675): the Office's term target dates (lesson_progress:set_targets). */
  SyllabusTargets: undefined;
};

export type ContentStackParamList = {
  ContentTree: undefined;
  PlanView: { artifactId: string };
};

export type QuestionsStackParamList = {
  /** addToSetId present → "add to this draft set" mode (rows call addQuestionToSet
   *  instead of the basket); absent → normal browse-into-basket. */
  QuestionBank: { addToSetId?: string } | undefined;
  QuestionPreview: { id: string };
  Basket: undefined;
  SectionPicker: undefined;
};

export type SetsStackParamList = {
  SetList: undefined;
  SetDetail: { setId: string };
  AssembleSet: { setId: string; setType: string };
  SectionPicker: undefined;
};

export type TrackersStackParamList = {
  TrackerList: undefined;
  OpenTracker: undefined;
  TrackerEntry: { trackerId: string };
  TrackerSummary: { trackerId: string };
  WaLink: { studentName: string; setTitle: string };
  SectionPicker: undefined;
};

export type ReviewStackParamList = {
  ReviewHome: undefined;
  ReviewSubmit: {
    assignmentId: string;
    artifactId: string;
    /** Prefill when re-opening an already-decided round (R4 resubmit). */
    initialVerdict?: string | null;
    initialFeedback?: string | null;
    roundStatus?: string;
    /** Opened from the ordered path: after a verdict, open the next item of the path. */
    fromPath?: boolean;
  };
  ReviewThread: { artifactId: string };
  AssignReviews: undefined;
  PlanReviewBoard: undefined;
  // --- Question review & publish loop (QR-4, D-#508). Registered AFTER ReviewHome so a
  // param-taking screen never becomes the stack's initial route.
  QuestionReviewQueue:
    | {
        /** The chapter filter the ordered path / hub row opens the queue with (QR-11 axes). */
        subject?: string | null;
        classLevel?: number | null;
        chapter?: number | null;
        /** The book, when the subject x class has several. */
        anchorWord?: string | null;
        undecided?: boolean;
        fromPath?: boolean;
      }
    | undefined;
  AssignQuestions: undefined;
  PublishQuestions: undefined;
  QuestionReviewThread: { artifactId: string };
  // --- Reviewer progress (QR-5, D-#537). Same rule: both AFTER ReviewHome.
  QuestionReviewProgress: undefined;
  QuestionReviewerRounds: {
    reviewerId: string;
    reviewerName: string | null;
    /** Which counter was tapped — the tab the screen opens on. */
    bucket: string;
    /** Carried through from the progress screen's filters so the drill-down agrees
     *  with the number that was tapped. */
    classLevel: number | null;
    subject: string | null;
  };
  // --- Review supervision (RS-4). Both AFTER ReviewHome (the Reviewer page takes params).
  // --- Reviewer hub (H-1). AFTER ReviewHome (no params, but the same initial-route rule).
  ReviewHub: undefined;
  /** One chapter of the ordered path: its plan, sessions and questions (.claude/plans/review-next-chunk.md). */
  ReviewChapter: { bookKey: string; chapterKey: string };
  /** The Principal's "আরও কাজ দিন" settings + ladders. */
  ReviewSelfServe: { programId: string };
  ReviewSupervision: undefined;
  /** "বই অনুযায়ী পর্যালোচনা": per-book chapter coverage (review rotation, owner 2 Dec 2026). */
  ReviewCoverage: undefined;
  /** Review daily statistics: today vs yesterday, the day-by-day list, a reviewer picker for view_all. */
  ReviewStats: undefined;
  ReviewSupervisionReviewer: { programId: string; batch: number; reviewerId: string; reviewerName: string | null };
};

export type HomeworkStackParamList = {
  StudentProfile: StudentProfileParams;
  /** `date` = the day to show: the homework just edited. */
  HomeworkHome: { date?: string } | undefined;
  /** `date` carries Homework home's calendar pick downstream (UX-5 R-Context). */
  /** `fromLesson` = opened from a class note: that শাখা and subject are picked. `at` makes every press a fresh form. */
  /** `loadQuestions` = opened from the "already exists" notice: the lesson's questions are fetched on arrival. */
  DeclareHomework: { date?: string; editItem?: HwEditItemParam; loadQuestions?: boolean; fromLesson?: { sectionId: string; subject: string; at: number } } | undefined;
  HomeworkReconcile: { date?: string } | undefined;
  /** RP-2 (D-#355): the roster-pass workspace replacing Records + Checking. */
  HomeworkWorkspace: undefined;
  /** AL-5: a homework with only free lines — the "হয়নি" ticks (no sheet, no marks). */
  HomeworkMarksGrid: { hwItemId: string };
  HomeworkRollups: undefined;
  SectionPicker: undefined;
};

export type AssignmentStackParamList = {
  StudentProfile: StudentProfileParams;
  AssignmentHome: undefined;
  AssignmentSchedule: undefined;
  /** AS-T7 (D-#643): the last-period handout board (office + last-period teacher). */
  AssignmentHandout: undefined;
  /** `weekNumber` is the CONTINUOUS term-anchored index (the server key). `month` +
   *  `weekOfMonth` carry the human label the Assignments home shows ("July · Week 4")
   *  so a detail screen never prints a different week number for the same week — both
   *  are optional so an entry point without the expected-week payload still renders. */
  DeliverAssignment: {
    academicYearId: string;
    entryId: string;
    weekNumber: number;
    month?: number;
    weekOfMonth?: number;
    sectionId: string;
    classId: string;
    classLevel: number;
    subject: string;
    deliveryDate: string;
    dueDate: string;
  };
  /** RP-4 (D-#356): the section's roster-pass workspace (all open items, week×subject). */
  /** Params are OPTIONAL (D-#385): arriving from a week-grid cell pins that
   *  section; arriving from the nav falls back to the shared section selection
   *  and shows the class chips, like the homework workspace. */
  AssignmentWorkspace: { sectionId: string; classId: string } | undefined;
  AssignmentReconcile: {
    academicYearId: string;
    sectionId: string;
    classId: string;
    weekNumber: number;
    month?: number;
    weekOfMonth?: number;
  };
  AssignmentChase: undefined;
  /** D-#1106 — the 09:30 unmarked list reopened; `dateKey` omitted = the newest day. */
  MarkEscalationList: { dateKey?: string } | undefined;
  AssignmentRollups: { academicYearId: string };
  /** AG-3 (D-#479): weekly gift winners + 4-week streaks, with the handover tick. */
  AssignmentGift: { academicYearId: string };
};

export type RoutineStackParamList = {
  RoutineHome: undefined;
  MyRoutine: undefined;
  RoutineVersions: undefined;
  RoutineVersionDetail: { id: string };
  RoutineMaster: undefined;
  /** D-#674 — the DATE's class × period board: who actually takes each meeting. */
  LiveClassBoard: undefined;
  GroupRoutine: { groupType: string; groupId: string; title: string };
  RoutineEditor: { groupType: string; groupId: string; title: string };
  CoverManage: { groupType: string; groupId: string; title: string };
  DailyNote: { groupType: string; groupId: string; title: string; date?: string };
  ClassNoteReport: { date?: string } | undefined;
  ClassNotesAdmin: undefined;
  BellSchedule: undefined;
  /** D-#50 holiday exceptions — the admin face the mutation never had. */
  Holidays: undefined;
  /** D-#1655 academic pause windows (Office/Principal). */
  AcademicPauses: undefined;
  SectionPicker: undefined;
  /** D-#327: a teacher's own class-load detail (shared screen, self-scoped). */
  TeacherClassLoadDetail: { teacherId: string; teacherName?: string; month?: string };
};

/** Print queue (PQ-3/PQ-4, D-#281) — role-aware: teachers see their own requests,
 *  the Office works the queue. */
/** Work board (WB-1..WB-3, D-#701). `WorkBoard` without params = the caller's own board;
 *  with `userId` = someone else's (the load grid's drill-down, tasks:assign). */
export type WorkBoardStackParamList = {
  WorkBoard: { userId?: string; name?: string; dateKey?: string } | undefined;
  TaskDetail: { taskId: string };
  TaskForm: { taskId?: string; assigneeUserId?: string; template?: boolean; dueKey?: string } | undefined;
  /** VT-2 (D-#960): speak tasks → review the draft cards → save. work_board:voice. */
  VoiceTask: undefined;
  AssignedByMe: undefined;
  LoadGrid: undefined;
  TaskTemplates: undefined;
};

export type PrintStackParamList = {
  PrintHome: undefined;
  NewPrintRequest: { setId?: string; contentArtifactId?: string; title?: string } | undefined;
  /** D-#362 — already-printed documents, one row each, with a reprint action. */
  PrintHistory: undefined;
  /** D-#744 — generate a Nursery/KG worksheet (assignment / class test / final). */
  WorksheetGenerate: undefined;
  /** D-#746 — the book picture bank (tag / hide / reserve: roster:manage). */
  PictureBank: undefined;
  /** D-#745 — how each মানবন্টন row is generated + presets (roster:manage). */
  WorksheetPlan: undefined;
};

export type AttendanceStackParamList = {
  StudentProfile: StudentProfileParams;
  AttendanceHome: undefined;
  /** An attendance UNIT (D-#278): a Quran group (Class 1–5) or a Nursery/KG section.
   *  `amend` (D-#292): Principal/Office write path — any unit, today or a past day. */
  MarkAttendance: { unitType: string; unitId: string; title: string; dateKey: string; amend?: boolean };
  /** D-#292: Principal/Office mark/amend any class for any (past) day. */
  AttendanceAdmin: undefined;
  TeacherAttendanceImport: undefined;
  AttendanceReport: { date?: string; sectionId?: string } | undefined;
  /** D-#318: the teacher's own sections' attendance detail (counts + absentees). */
  SectionAttendance: undefined;
  AssignMarker: undefined;
  SectionPicker: undefined;
};

/** Guardian portal (GP-2). The class-notes history moved to its own sidebar tab (D-#750). */
export type GuardianHomeStackParamList = {
  GuardianHome: undefined;
  ChildAttendance: undefined;
  ChildFees: undefined;
  ChildLeave: undefined;
  ChildComments: undefined;
  /** D-#1634: the published parents'-meeting result (figures + final comment); the pop-up's OPEN_SCREEN target. */
  /** `studentId`: open that child (a notification for a one-child guardian); optional because this stack is entered without it too. */
  ChildMeetingResults: { studentId?: string } | undefined;
  ChildRevision: undefined;
  /** M-6 (D-#812): the child's learning progress per subject, in plain words. */
  ChildMastery: undefined;
  /** D-#855: আমার বার্তা — the pop-ups this guardian received (90 days). Never first. */
  MyPopups: undefined;
  /** LP-4 (D-#828): the classes the child missed while a lesson-plan session was taught. */
  /** GH-4: `studentId` = the notice's own child (optional only: this stack's param-less entry stays valid). */
  ChildMissedLessons: { studentId?: string; dateKey?: string } | undefined;
  /** Published results (owner 23 Dec 2026). `studentId`/`examId`: the result notice opens that child and exam. */
  ChildResults: { studentId?: string; examId?: string } | undefined;
};
export type GuardianHomeworkStackParamList = {
  // Optional deep-link params (D-#452 weekly digest): preselect the child and
  // preset the date range. OPTIONAL ONLY — this is the stack's first screen,
  // and a required param in slot 1 crashes the tab (the MR-5b rule).
  ChildHomework: { studentId?: string; from?: string; to?: string } | undefined;
};
export type GuardianRoutineStackParamList = {
  ChildRoutine: undefined;
};
export type GuardianAssignmentsStackParamList = {
  ChildAssignments: undefined;
};
/** D-#732 — the guardian's Class Test tab (upcoming tests + published results). */
export type GuardianClassTestStackParamList = {
  ChildClassTests: undefined;
};
/** D-#870 — class books. ClassBooks stays first: the stack's initial route takes no params. */
/** prd-help-centre (D-#968). HelpHome stays first: the initial route takes no required params. */
export type HelpStackParamList = {
  /** `screenKey` = opened from a screen's header ? with several guides for it. */
  HelpHome: { screenKey?: string } | undefined;
  HelpGuide: { guideId: string };
};
/** D-#1030–#1033 — exam paper bank. ExamPapersHome stays first: the initial route takes no params. */
export type ExamPapersStackParamList = {
  ExamPapersHome: undefined;
  ExamPaperDraft: { paperId: string };
  ReferencePapers: undefined;
  ReferencePaperReader: { paperId: string; title: string; pageCount: number; pageAspect: number; sourceFileId: string | null };
};
export type ClassBooksStackParamList = {
  ClassBooks: undefined;
  ClassBookReader: { bookId: string; title: string; pageCount: number; pageAspect: number };
  /** PB-1/PB-2 (D-#1661): the printed book PDFs by chapter (teachers) and the Office upload screen. */
  BookPdfShelf: undefined;
  BookPdfReader: { pdfId: string; title: string; fromPage: number; toPage: number; pageAspect: number };
  BookPdfAdmin: undefined;
};
/** D-#1620 — winter-task booklet review. WinterBooklets stays first: the initial route takes no params. */
export type WinterTaskStackParamList = {
  WinterBooklets: undefined;
  WinterBooklet: { bookletId: string; title: string };
};
/** Trip day mode (picnic planner). Trips stays first: the initial route takes no params. */
export type TripStackParamList = {
  Trips: undefined;
  Trip: { tripId: string; title: string };
  TripProgram: { tripId: string; title: string };
  TripEdit: { tripId?: string };
  TripPlanner: { tripId: string; title: string };
  TripRsvp: { tripId: string; title: string };
  TripBoard: { tripId: string; title: string };
  TripPrint: { tripId: string; title: string };
  TripMessages: { tripId: string; title: string };
};
/** The read-only student list. StudentListHome stays first: the initial route takes no params. */
export type StudentListStackParamList = {
  StudentListHome: undefined;
  StudentProfile: StudentProfileParams;
};

/** Giving out books and supplies. DistributionHome stays first: the initial route takes no params. */
export type DistributionStackParamList = {
  DistributionHome: undefined;
  DistributionGive: { sectionId: string; title: string };
  DistributionHandover: { sectionId: string; title: string };
  DistributionMissing: { sectionId?: string; title?: string } | undefined;
  DistributionChild: { studentId: string; title: string };
  DistributionSetup: undefined;
  DistributionSetupSection: { sectionId: string; title: string };
  DistributionPrices: undefined;
};
/** The school's games — used in lessons as well as on trips. */
export type GamesStackParamList = {
  Games: undefined;
};
/** SB-1 (D-#980) — the storybook shelf. StoryShelf stays first: the initial route takes no params. */
/** AS-1 (D-#988) — activity sheets. ActivityBanks stays first: the initial route takes no params. */
export type ActivityStackParamList = {
  ActivityBanks: undefined;
  /** D-#1011: which guardians see activity sheets. */
  ActivityGuardianAccess: undefined;
  ActivityBank: { bankId: string; title: string };
  ActivityCorner: undefined;
  ActivityDesk: undefined;
  /** AS-3: the guardian stack starts here (no params). */
  ActivityChoose: undefined;
  ActivityChildSheets: undefined;
  ActivityBatch: undefined;
  ActivityHandOut: undefined;
  ActivityStickers: undefined;
};

export type StorybooksStackParamList = {
  StoryShelf: undefined;
  StorySeries: { seriesId: string; title: string };
  StoryBook: { titleId: string; title: string };
  StoryManage: undefined;
  /** SB-2: the desk — lend / take back by copy code. */
  StoryDesk: undefined;
  /** SB-4: a guardian's "my child's books" (the selected child). */
  StoryChildBooks: undefined;
  /** D-#1011: which guardians see the shelf. */
  StoryGuardianAccess: undefined;
};
/** D-#873 — Quran oral exam. QuranExamHome stays first: the initial route takes no params. */
export type QuranExamStackParamList = {
  QuranExamHome: undefined;
  MyQuranExam: undefined;
  QuranExamDay: { examId: string; dateKey: string };
  QuranExamSitting: { id: string };
  QuranExamResults: { examId: string };
  QuranExamMonitor: { examId: string };
  QuranExamPaper: { examId: string; level: string };
};
/** D-#1080 — Nursery & KG oral exam (viva). VivaHome stays first: the initial route takes no params. */
/** AI-6 (D-#1096) — the AI teacher assistant. AiAssistHome stays first: the initial route takes no params. */
export type AiAssistStackParamList = {
  AiAssistHome: undefined;
  AiAssistNew: undefined;
  AiAssistChat: { sessionId: string };
};

/** Data assistant (docs/prd-data-assistant-mcp.md §11): the data chat + (DA-4) Claude, apps, log. */
export type DataAssistantStackParamList = {
  DataAssistantHome: undefined;
  DataChat: { sessionId: string };
  /** DA-4, the Principal (data_assistant:audit): the tool-call log and every connection. */
  DataAssistantLog: undefined;
  DataConnections: undefined;
};

/** AI Workspace (docs/prd-ai-workspace.md). AiWorkspaceHome stays first: the initial route takes no params. */
export type AiWorkspaceStackParamList = {
  AiWorkspaceHome: undefined;
  AiProjectNew: undefined;
  AiProject: { projectId: string };
  AiProjectFileText: { fileId: string };
  /** W-2: one project chat; canEdit = the caller may send (editor / owner). */
  AiProjectChat: { sessionId: string; canEdit: boolean };
  /** W-3 drafts. AiDraftNew with a messageId = "save as draft" from a chat answer. */
  AiDraft: { draftId: string };
  AiDraftNew: { projectId: string; messageId?: string };
  /** W-4 batch jobs. */
  AiJob: { jobId: string };
  AiJobNew: { projectId: string };
};

export type VivaStackParamList = {
  VivaHome: undefined;
  VivaSheet: { paperId: string };
  VivaPaper: { paperId: string };
  VivaExaminers: { paperId: string };
  VivaResults: { paperId: string };
};
/** D-#750 — the guardian's Class Notes tab (the lesson history, once a Home sub-screen). */
export type GuardianClassNotesStackParamList = {
  ChildClassNotes: undefined;
};

/** Library (LB-4, D-#81–#84). */
export type LibraryStackParamList = {
  LibraryHome: undefined;
  TitleDetail: { titleId: string };
  LibraryDesk: undefined;
  CatalogManage: undefined;
  LibraryAdmin: undefined;
};

/** Messaging (M-5; M-6/M-7 app pass, prd-messaging §5/§6). */
export type ChatStackParamList = {
  ChatHome: undefined;
  ChatThread: { conversationId: string; title: string };
  NewChat: undefined;
  GroupManage: { conversationId?: string };
  // M-6 app pass: Principal oversight browser + read-only thread; notice composer.
  ChatOversight: undefined;
  ChatOversightThread: { conversationId: string; title: string };
  GuardianNotice: undefined;
};

/** HR / staff module (PR-1: leave + self-service; later PRs add payroll /
 *  performance / offboarding screens to this same stack). */
export type HrStackParamList = {
  HrHome: undefined;
  MyLeave: undefined;
  MyRecord: undefined;
  /** D-#903 — own issued letters; the letter notification and pop-up open it. */
  MyLetters: undefined;
  LeaveCover: { leaveApplicationId: string; title: string; manage: boolean };
  LeaveAdmin: undefined;
  /** Cross-leave needs-cover inbox (PXG-2, D-#268). */
  NeedsCoverInbox: undefined;
  // PR-2: payroll
  PayrollHome: undefined;
  PreparePayroll: undefined;
  PayrollRunDetail: { runId: string; monthKey: string; status: string };
  PaymentExport: { runId: string; monthKey: string };
  StaffPay: undefined;
  Advances: undefined;
  // PR-3: performance / conduct / development
  PerformanceHome: undefined;
  StaffPerformance: { staffProfileId: string; name: string };
  StaffObservations: { staffProfileId: string; name: string };
  StaffAppraisals: { staffProfileId: string; name: string };
  StaffConduct: { staffProfileId: string; name: string };
  StaffCpd: { staffProfileId: string; name: string };
  /** D-#893 "নম্বর জমায় ভুল": none = own notes; staffProfileId = one file; all = the school. */
  MarkCorrections: { staffProfileId?: string; name?: string; all?: boolean } | undefined;
  // Staff mistake record (D-#936–#939).
  MyMistakes: undefined;
  /** D-#1020: dateKey (YYYY-MM-DD) opens that day's list — the daily report's tap. */
  MistakeReview: { dateKey?: string } | undefined;
  StaffMistakeSummary: undefined;
  PersonMistakes: { staffUserId: string; name?: string };
  StaffMistakeSettings: undefined;
  GrievanceInbox: undefined;
  // SH-8: the school-wide HR numbers (payroll:manage). Param-free, so its
  // position in this stack is safe either way.
  HrPolicy: undefined;
  // PR-4: offboarding
  OffboardingHome: undefined;
  OffboardingCase: { caseId: string; name: string };
  // D-#1654: the staff list moved here from the Admin hub (কর্মী তালিকা). It and the screens it
  // opens are registered in BOTH stacks (the Admin ones stay for old deep links). None is first.
  StaffList: undefined;
  StaffForm: { staff?: import("../graphql/operations").StaffT } | undefined;
  StaffHub: { staff: import("../graphql/operations").StaffT };
  StaffJoin: undefined;
  IssueLetter: { staff: import("../graphql/operations").StaffT; kind: string };
  ConfirmEmployment: { staff: import("../graphql/operations").StaffT };
  StaffPayEdit: { staff: import("../graphql/operations").StaffT };
};

/** Vocabulary tracker (VC-5) — staff stack (tracker:read tab). */
export type VocabStackParamList = {
  VocabHome: undefined;
  VocabWordBank: undefined;
  VocabTests: undefined;
  BuildVocabTest: undefined;
  VocabMarkGrid: { testId: string; title: string };
  VocabReport: { testId: string; title: string };
  VocabStudentReport: { studentId: string; studentName: string; program?: string };
  VocabClassReport: undefined;
  VocabMessages: { testId: string; title: string };
  VocabAssignment: undefined;
};

/** Class Test tracker (CT-5) — staff stack (tracker:read || roster:manage tab). */
/** Exams (EX-1..EX-9, docs/prd-exams.md). `ExamHome` takes NO params and MUST stay the
 *  first screen registered in the stack — a param-requiring screen in that position
 *  becomes the initial route and crashes the tab on mount, which neither tsc nor the
 *  web export catches. */
export type ExamsStackParamList = {
  ExamHome: undefined;
  ExamMarkGrid: { paperId: string; title?: string };
  ExamRecheck: { paperId: string; title?: string };
  ExamCustody: { examId: string; paperId?: string; title?: string };
  ExamReportCard: { examId: string; studentId: string; title?: string };
  /** Published results of every class, for any staff member with exam_results:view. No params (sidebar and pop-up target). */
  ExamStudentResults: undefined;
  ExamSeatPlan: { examId?: string; title?: string } | undefined;
  ExamScriptScan: { examId: string; title?: string };
  /** D-#1720: no params from the sidebar — the screen opens on the current exam. */
  ExamPaperDuties: { examId?: string; academicYearId?: string; title?: string } | undefined;
  /** MK-2: Office gives scripts out; the optional examId comes from the exam hub. */
  ExamScriptBatches: { examId?: string; paperId?: string; round?: number; title?: string } | undefined;
  /** MK-5: the Office board of every paper's script-check state. */
  ExamScriptBoard: { examId?: string; paperId?: string; title?: string } | undefined;
  /** Exam UX job A: the "খাতা দেখা ও নম্বর" area — five tabs over one exam. Every param optional. */
  ExamChecking: { tab?: "overview" | "scripts" | "checks" | "results" | "setup"; examId?: string; paperId?: string } | undefined;
  /** Exam centre ("পরীক্ষা কেন্দ্র"): the exam-day area — today / question papers / collect scripts / setup. Every param optional. */
  ExamCentre: { tab?: "today" | "papers" | "collect" | "setup"; examId?: string; dateKey?: string } | undefined;
  /** Setup tab: who counts the scripts teachers hand back (setExamScriptReceiver). */
  ExamScriptReceiver: { examId: string };
  /** Setup tab: the exam's grade scale (read-only table). */
  ExamGradeScale: { examId: string };
  MyExamScriptBatches: undefined;
  ExamScriptGroupGive: { examId?: string } | undefined;
  /** MK-3: per-question marking of one accepted batch. */
  ExamScriptMarking: { batchId: string };
  /** MK-4: tick / cross check of one accepted round-2/3 batch. */
  ExamScriptCheck: { batchId: string };
  /** MK-4: Office decides the ✗ differences of one paper. */
  ExamCheckDifferences: { paperId: string; title?: string };
};

export type ClassTestStackParamList = {
  StudentProfile: StudentProfileParams;
  ClassTestHome: undefined;
  RequestClassTest: undefined;
  /** Owner ask 2026-07-20: office-produced question papers — teacher list/form + office queue. */
  MyCtQuestions: undefined;
  CtQuestionRequest: undefined;
  CtQuestionQueue: undefined;
  ClassTestResults: { testId: string; title: string };
  ClassTestResultsView: { testId: string; title: string };
  ClassTestPublish: { testId: string; title: string };
  ClassTestDashboard: undefined;
  ClassTestReports: undefined;
  ClassTestClassSubject: { sectionId: string; classId: string; subject: string; title: string };
  ClassTestStudentProfile: { studentId: string; studentName: string };
  /** Student progress board + improvement actions (SP-1..SP-4, D-#734..#738). The board
   *  and the day list are param-free — the drawer deep-links them. */
  StudentProgress: undefined;
  StudentProgressStudent: { studentId: string; name: string };
  NewImprovementAction:
    | { scope?: "STUDENT" | "CLASS"; sectionId?: string; studentId?: string; studentName?: string; subject?: string }
    | undefined;
  ImprovementAction: { id: string };
  ImprovementDayTasks: undefined;
  /** Answer-script archive (AR-1..AR-4, D-#443–#447) — physical storage of
   *  class-test scripts. Lives in this stack because its audience is exactly
   *  this tab's (teachers tracker:*, Office roster:manage). */
  ArchiveHome: undefined;
  ArchiveFileBundle: { testId?: string; ctId?: string };
  ArchiveBundle: { bundleId: string };
  ArchiveBox: { boxId: string };
  /** CS-2 (D-#716): the Office's scan & tag screen for one test's scripts. */
  CtScriptUpload: { testId: string; title?: string };
  /** CT-RC: the unusual-mark % thresholds (class_test:publish edits; never first). */
  ClassTestRecheckRules: undefined;
};

/** Student Comments + Parents-Meeting (CM-6) — staff stack
 *  (tracker:read || roster:manage tab). */
export type CommentsStackParamList = {
  CommentsHome: undefined;
  SectionComments: undefined;
  CommentReview: undefined;
  /** D-#886: sent comments the family has not confirmed reading. */
  CommentUnread: undefined;
  CommentEntry: { sectionId: string; studentId: string; studentName: string; commentId?: string };
  MeetingsList: undefined;
  MeetingAdmin: { meetingId: string; instanceLabel: string };
  MeetingComparison: { meetingId: string; studentId: string; studentName: string };
  /** MC-4 (D-#752..#756): the meeting's comment collection — progress, skip, remind. */
  MeetingComments: { meetingId: string; instanceLabel: string };
  MeetingFinalQueue: { meetingId: string; instanceLabel: string };
  MeetingFinal: { meetingId: string; studentId: string; studentName: string };
  /** The meeting-day brief. `studentIds` = every child of the family slot (sibling tabs). */
  MeetingBrief: { meetingId: string; studentIds: string[]; studentId?: string };
};

/** Classroom Observation (CO app surfaces over CO-1..CO-7) — staff stack
 *  (observation:read || observation:upload || observation:manage tab). */
export type ObservationStackParamList = {
  ObservationHome: undefined;
  UploadObservation: undefined;
  MyObservations: undefined;
  AllObservations: { state?: string; published?: boolean; withheld?: boolean } | undefined;
  ObservationReviewQueue: undefined;
  /** CO-11 (D-#363) — the observer's own completed reviews. */
  MyReviewHistory: undefined;
  /** CO-14 (D-#426) — build a review rota from a written instruction. */
  ObservationRota: undefined;
  /** `mode: "edit"` = Principal/Office editing a REVIEWED, unpublished review: the form
   *  opens prefilled from the server and saves via editClassroomObservationReview. */
  ReviewObservation: { observationId: string; form: string; title: string; mode?: "edit" };
  ObservationDetail: { observationId: string; title?: string };
  CompareObservations: { recordingId: string; title?: string };
  ObservationTrend: undefined;
  ObservationDueList: undefined;
  ReviewerEffectiveness: undefined;
  ObservationConfig: undefined;
};

/** Free Mixing Observation (D-#341) — its own staff tab (owner ruling: separate
 *  from the Classroom Observation hub). One role-routed entry screen. */
export type FreeMixingStackParamList = {
  FreeMixingHome: undefined;
};

/** Phonics sound buttons (owner 24 Dec 2026). */
export type PhonicsStackParamList = {
  PhonicsSounds: undefined;
};

/** Teaching Notes (TN-1) — the (class × subject) pedagogy library: library home
 *  (upload entry inside, P/O only), note viewer + comments, upload UI.
 *  `TeachingNotesHome` MUST stay first — the stack's initial route takes no
 *  params, and a param-requiring screen in that slot crashes the tab at runtime. */
/**
 * Exam syllabus (SY-4..SY-6). SyllabusHome is param-less and MUST stay first in
 * its stack — the first registered screen is the initial route, and a
 * param-requiring screen there crashes the tab at runtime.
 */
export type SyllabusStackParamList = {
  SyllabusHome: undefined;
  /** A syllabus is addressed by CLASS or by LEVEL, never both (D-#688): pass
   *  `classId`, or `track`+`level` for Quran/Arabic from class one up. */
  SyllabusDetail: {
    examId: string;
    classId?: string;
    track?: string;
    level?: string;
    subject: string;
    title?: string;
  };
  SyllabusEntry: undefined;
  SyllabusExams: undefined;
  SyllabusEditor: {
    examId: string;
    classId?: string;
    track?: string;
    level?: string;
    subject: string;
    title?: string;
  };
  SyllabusApprovals: undefined;
  SyllabusClassNote: { examId: string; classId: string; title?: string };
  /** D-#883: the exam routine, read beside the syllabus. */
  ExamRoutine: undefined;
  ExamRoutineEdit: { examId: string };
  /** D-#1660: the Office exam duty roster and a teacher's own duties. */
  ExamDutyRoster: undefined;
  MyExamDuty: undefined;
};

export type GuardianSyllabusStackParamList = {
  ChildSyllabus: undefined;
  ChildExamRoutine: undefined;
};

/** Scholarship practice papers (SC-0..SC-4, docs/prd-scholarship-practice.md).
 *  ScholarshipHome MUST stay first — the first registered screen is the stack's
 *  initial route, and every other screen here requires params (the RN trap that
 *  neither tsc nor `expo export` catches). */
export type ScholarshipStackParamList = {
  ScholarshipHome: undefined;
  ScholarshipDeclare: { sectionId: string; classLevel: number };
  ScholarshipMarks: { paperId: string; title?: string };
  ScholarshipStudent: { sectionId: string; classLevel: number; studentId: string; name?: string };
  ScholarshipClass: { sectionId: string; classLevel: number; subject?: string };
  /** `classLevel` is OPTIONAL: the drawer leaf deep-links here with NO params, so a
   *  required one made the screen throw on mount (D-#671). The screen falls back to the
   *  caller's own accessible classes. */
  ScholarshipTopics: { classLevel?: number } | undefined;
  ScholarshipCandidates: { sectionId: string };
};
/** Phonics Course (staff) — step 2 APP only. StaffCourseHome is FIRST and param-free. */
export type StaffCourseStackParamList = {
  StaffCourseHome: undefined;
  /** `key` is the chapter key (e.g. "ch1"). Never first — param-requiring screen. */
  StaffCourseChapter: { key: string };
};
/** Mastery tracker (M-0, docs/prd-mastery.md). MasteryHome is FIRST and param-free. */
export type MasteryStackParamList = {
  MasteryHome: undefined;
  MasteryCatalogue: { classToken: string; subject: string };
  MasteryMarks: { classToken: string; subject: string };
  MasteryImport: undefined;
  MasteryTags: undefined;
  MasteryPolicy: undefined;
  /** M-2: param-free — the drawer leaf; the screen picks its own section and subject. */
  MasteryWork: undefined;
  /** PR-C: `classTestId` pre-picks the class test the CT sheet will own (opened from the class test). */
  MasteryNewPaper: { sectionId: string; subject: string; classLevel: number; classTestId?: string; date?: string; /** PR-K: opened from the class-note link — load the lesson draft on arrival. */ fromLesson?: boolean; /** AL-6b: open on the in-class work source. */ source?: "CW" };
  /** PR-D: extra homework for weak children of one শাখা × subject. */
  MasteryExtraHomework: { sectionId: string; subject: string };
  MasteryEntry: { paperId: string };
  /** AL-5: the tick-wrong grid for the whole শাখা (one homework sheet). */
  /** `paperId` is the paper CODE ("MP-…"). A homework with only free lines has no paper: it opens by `hwItemId`. */
  HomeworkMarksGrid: { paperId?: string; hwItemId?: string };
  /** M-3: diagnosis views + quality report (all param-requiring — never register one first). */
  MasteryHeatmap: { sectionId: string; subject: string };
  MasteryStudent: { studentId: string; subject: string };
  MasteryOutcomeTrail: { studentId: string; loCode: string };
  MasteryQuality: { sectionId: string; subject: string };
  /** M-4: the weekly tailored assignment and one student's Part B. */
  MasteryAssignment: { sectionId: string; subject: string; dueDate?: string };
  MasteryAssignmentSheet: { assignmentId: string; studentId: string; subject: string };
  /** AL-8: the weekly-assignment suggestion screens (all param-requiring or optional — never first). `dueDate` defaults to this week's Thursday. */
  AssignmentWeekReview: { sectionId: string; dueDate?: string };
  /** `assignmentId` alone is enough (a notification carries only it); the rest is a convenience. */
  AssignmentDraftReview: { assignmentId: string; sectionId?: string; subject?: string };
  AssignmentOfficeWeeks: { dueDate?: string } | undefined;
  /** M-5: the whole school's actions (param-free, drawer), a section's record, one action. */
  MasteryLeader: undefined;
  MasteryActions: { sectionId: string; subject: string };
  MasteryAction: { actionId: string };
  // Objective-tree review (OT-2, prd-objective-tree §7). Never first: MasteryHome stays the initial route.
  MasteryReviews: undefined;
  MasteryReview: { reviewId: string };
  MasteryReviewRow: { reviewId: string; code: string };
  MasteryReviewLock: { reviewId: string };
  /** OT-4: question-bank coverage of one class × subject (params optional — the screen offers the pairs). */
  MasteryBankCoverage: { classToken?: string; subject?: string } | undefined;
};
export type TeachingNotesStackParamList = {
  TeachingNotesHome: undefined;
  TeachingNoteDoc: { noteId: string; title?: string };
  /** All optional: "new version" prefills the identity, a cold open prefills nothing. */
  TeachingNoteUpload: {
    classLevel?: number;
    subject?: string;
    kind?: string;
    seq?: number;
    title?: string;
  };
  /** The Principal's cross-subject outstanding-suggestions list (TN-2). */
  TeachingNoteOpenComments: undefined;
};

/** Saturday Qur'an-Hifz Revision (SR app surfaces over SR-1..SR-4) — staff stack
 *  (tracker:read || roster:manage tab; GUARDIAN excluded). */
export type RevisionStackParamList = {
  RevisionHome: undefined;
  GroupRevisionGrid: { groupId: string; code: string; nameBn: string; date: string };
  StudentRevisionHistory: { studentId: string; studentName: string };
  DeliverRevision: { groupId: string; code: string; nameBn: string; date: string };
  RevisionDashboard: { groupId?: string; code?: string; nameBn?: string; date?: string } | undefined;
  // SR-6 (D-#1170–#1173)
  RevisionTarget: { date: string };
  RevisionListeners: undefined;
  RevisionListening: { date: string };
  ListenStudent: { studentId: string; date: string };
  RevisionRelease: { date: string };
};

/** Finance / Accounting (FIN-6B app surfaces over FIN-1..FIN-6A) — staff stack
 *  (finance:manage = Principal/Office only). */
export type FinanceStackParamList = {
  FinanceHome: undefined;
  DailyEntry: undefined;
  StudentFeePlan: undefined;
  DailySnapshot: { date?: string } | undefined;
  FeesZakat: undefined;
  QardIou: undefined;
  Reconciliation: undefined;
  EximusCheck: undefined;
  FinanceSalary: undefined;
  BankStatement: undefined;
  OnlinePayments: undefined;
  FeeProjection: undefined;
  Budget: undefined;
  FinanceDashboard: undefined;
  UndoRequests: undefined;
  MyRequests: undefined;
  PastDated: undefined;
};

export type AdminStackParamList = {
  StudentProfile: StudentProfileParams;
  AdminHome: undefined;
  /** Owner 2026-11-20: one sidebar row per hub section; AdminHome (all sections) stays the initial route. */
  AdminPeople: undefined;
  AdminClasses: undefined;
  AdminYear: undefined;
  AdminWatch: undefined;
  Import: undefined;
  UserList: undefined;
  ScopeGrant: undefined;
  SupervisoryGrant: undefined;
  Roster: undefined;
  Staff: undefined;
  /** Create (no param) or edit (the row) an HR staff record — D-#526. */
  StaffForm: { staff?: import("../graphql/operations").StaffT } | undefined;
  // Staff hub (SH-6, docs/prd-staff-hub.md). All FOUR take params or are create-only,
  // so none of them may be registered first in this stack — a param-taking initial
  // route crashes the whole tab, and neither tsc nor expo export catches it.
  StaffHub: { staff: import("../graphql/operations").StaffT };
  StaffJoin: undefined;
  IssueLetter: { staff: import("../graphql/operations").StaffT; kind: string };
  ConfirmEmployment: { staff: import("../graphql/operations").StaffT };
  StaffPayEdit: { staff: import("../graphql/operations").StaffT };
  AssignClassTeacher: undefined;
  AssignSubjectTeacher: undefined;
  GroupMembers: undefined;
  AcademicYear: undefined;
  SectionConfig: undefined;
  YearChange: undefined;
  GuardianCredentials: undefined;
  MessageTemplates: undefined;
  MessageTemplateEdit: { key: string; labelBn: string };
  // Access Control (AC-2): per-user permission editor (access:manage / Principal).
  AccessControlUsers: undefined;
  AccessControlEdit: { userId: string; name: string; role: string };
  // Owner ask 2026-07-20: the Principal's audit-log viewer (audit:read).
  AuditLog: undefined;
  // AL-1 (D-#645): one person's complete timeline. Params are OPTIONAL — the
  // screen opens on its own picker — so it is safe wherever it is registered,
  // but it is still not registered first (the StaffHub note above).
  PersonActivity: { personId?: string } | undefined;
  WorkClaimQueue: undefined;
  // GE-1/GE-3 (D-#464/#465): the guardian-engagement report, same audit:read gate.
  GuardianEngagement: undefined;
  SystemHealth: undefined;
  // D-#967: the Gemini key + model (system_health:ai_key, LOCKED).
  AiSettings: undefined;
  // AI-3 (D-#1093): versioned AI rules (ai_assist:edit_rules / read_rules).
  AiRules: undefined;
  AiRule: { key: "comment_standard" | "ct_comment_standard" | "assistant_rules" };
  AiRuleEdit: { key: "comment_standard" | "ct_comment_standard" | "assistant_rules"; fromId?: string };
  // D-#1179: the AI request & reply log (ai_assist:read_ai_log, LOCKED).
  AiExchanges: undefined;
  AiExchange: { id: string };
  // AI-4 (D-#1131): students' Bangla names (students:edit).
  StudentBanglaNames: undefined;
  // D-#290: who didn't submit reconciliation (Principal/Office).
  ReconciliationReport: { date?: string } | undefined;
  // D-#300: per subject × class homework lifecycle report (Principal/Office).
  HwLifecycleReport: undefined;
  // AR-2: attendance ranking, students + staff (attendance:manage).
  AttendanceRanking: undefined;
  SectionPicker: undefined;
};

// Support-book production (SB-2..SB-4). Its OWN stack, not four cards in the Admin
// hub: the Admin tab is registered on the role TEMPLATE (content:import / user:manage),
// which a granted illustrator or reviewer does not hold — mounting them there made
// the screens unreachable for exactly the people they were built for (D-#405 hands
// `book:*` out per user; the `myPermissions` / `can()` gate is the fix). Every screen
// here is param-free, so the stack's initial route is safe whichever one is first.
/** Book lifecycle (docs/prd-book-lifecycle.md §8): S1 list (param-free initial route) → book → version /
 *  round (S4+S7) / feedback triage (S5) / draft (S11); rule sets (S13). */
export type BookLcStackParamList = {
  BookLcList: undefined;
  BookLcImport: undefined;
  BookLcRuleSets: undefined;
  BookLcBook: { bookId: string };
  BookLcVersion: { versionId: string };
  BookLcRound: { roundId: string };
  BookLcFeedback: { bookId: string };
  BookLcDraft: { draftId: string };
  BookLcRelease: { bookId: string };
  BookLcBundle: { bookId: string };
  BookLcAiEdit: { bookId: string; jobId?: string };
};

/** Book lifecycle — teachers (§8 S8/S9): আমার বই (param-free initial route) and ভুল জানান. */
export type BookLcTeacherStackParamList = {
  BookLcMyBooks: undefined;
  BookLcReport: { bookId: string; titleBn: string };
};

export type SupportBookStackParamList = {
  BookImport: undefined;
  BookPolicy: undefined;
  BookImageQueue: undefined;
  BookReview: undefined;
  BookEscalationInbox: undefined;
  BookAssemble: undefined;
};

// D-#309: the Principal/Office Reports hub — a launcher plus the four
// pending-work reports (each a filtered slice of the reconciliation read).
// The attendance/class-note report screens are ALSO registered here (D-#311)
// so the hub opens them IN-STACK and back returns to the hub, not to the
// host tab's home. Param shapes mirror their home stacks exactly.
export type ReportsStackParamList = {
  ReportsHome: undefined;
  HwDeclarePending: undefined;
  HwIssuePending: undefined;
  AsDeclarePending: undefined;
  AsDeliverPending: undefined;
  AsPrintPending: undefined;
  AttendanceReport: { date?: string; sectionId?: string } | undefined;
  ClassNoteReport: { date?: string } | undefined;
  /** ClassNoteReport's drill-down target — must exist wherever it is mounted. */
  DailyNote: { groupType: string; groupId: string; title: string; date?: string };
  /** D-#327: teacher class-load oversight + its per-teacher drill-down. */
  TeacherClassLoad: undefined;
  TeacherClassLoadDetail: { teacherId: string; teacherName?: string; month?: string };
  /** D-#329: assignment load (planned vs given, by subject & teacher). */
  AssignmentLoadReport: undefined;
  /** Owner ask 2026-07-20: the two admin-hub reports join the Reports hub
   *  (ALSO registered on the Admin stack — deep links target that copy). */
  ReconciliationReport: { date?: string } | undefined;
  HwLifecycleReport: undefined;
  /** D-#340: the Principal/Office class-test report (range + filters + state chips). */
  ClassTestReport: undefined;
  /** MR-5b: the monthly-report release console + one child's revision.
   *  BOTH take params, so neither may be registered FIRST in this stack — a
   *  param-requiring screen in the initial slot crashes the tab on mount. */
  MonthlyReportConsole: { sectionId?: string; periodKey?: string } | undefined;
  MonthlyReportDetail: { reportId: string; studentName?: string };
  /** What still has to be finished before a month's reports are complete. */
  MonthlyPendingWork: { periodKey?: string } | undefined;
  /** D-#453: the weekly unsubmitted-homework report (the guardian digest's staff twin). */
  HwWeeklyUnsubmitted: { weekStart?: string } | undefined;
  /** D-#861: the reports that sat elsewhere, also mounted here (same params as their module copy). */
  AttendanceRanking: undefined;
  WorkClaimQueue: undefined;
  LoadGrid: undefined;
  LiveClassBoard: undefined;
  ClassTestDashboard: undefined;
  StudentProgress: undefined;
  StudentProgressStudent: { studentId: string; name: string };
  RevisionDashboard: { groupId?: string; code?: string; nameBn?: string; date?: string } | undefined;
  LessonProgress: undefined;
  /** GH-3 (D-#1522): the Office homework-honesty queue. */
  HomeworkIntegrity: undefined;
  /** AL-13: the loop-health page + the January readiness list. */
  LoopHealth: undefined;
  QuestionReviewProgress: undefined;
  ReviewerEffectiveness: undefined;
  TeachingNoteOpenComments: undefined;
  FinanceDashboard: undefined;
  DailySnapshot: { date?: string } | undefined;
  GuardianEngagement: undefined;
  MarksDrivers: undefined;
  // AI-7 (D-#1140): AI spend + comment-check quality (reports:ai_usage).
  AiUsageReport: undefined;
  /** SB-6 — storybook reports (series / books / readers). */
  StorybookReport: undefined;
  /** AS-5 — activity-sheet reports (skills / banks / children). */
  ActivityReport: undefined;
  /** D-#1050–#1055 — the daily school report; `date` opens that day (the 18:00 notification, the Today card). */
  DailyReport: { date?: string } | undefined;
  DailyReportShare: undefined;
  DailyReportSettings: undefined;
  /** OT-4 (prd-objective-tree §8.2): question-bank coverage — the screen picks the class × subject. */
  MasteryBankCoverage: { classToken?: string; subject?: string } | undefined;
};

/** Pop-up notices (D-#852): the sender's list (first, no params), composer, report. */
export type PopupStackParamList = {
  PopupNoticeList: undefined;
  /** No id = a new notice; a draft id edits it; a sent id opens live-edit. */
  PopupCompose: { id?: string };
  PopupReport: { id: string };
  /** D-#882: who tapped "দেখেছি" on the built-in Quran exam pop-up. */
  QuranExamSeen: { examId: string };
};

export type TabParamList = {
  HomeTab: NavigatorScreenParams<HomeStackParamList>;
  ContentTab: NavigatorScreenParams<ContentStackParamList>;
  QuestionsTab: NavigatorScreenParams<QuestionsStackParamList>;
  SetsTab: NavigatorScreenParams<SetsStackParamList>;
  TrackersTab: NavigatorScreenParams<TrackersStackParamList>;
  HomeworkTab: NavigatorScreenParams<HomeworkStackParamList>;
  AssignmentTab: NavigatorScreenParams<AssignmentStackParamList>;
  ReviewTab: NavigatorScreenParams<ReviewStackParamList>;
  RoutineTab: NavigatorScreenParams<RoutineStackParamList>;
  AttendanceTab: NavigatorScreenParams<AttendanceStackParamList>;
  /** PQ-4 (D-#281) — the one print queue. */
  PrintTab: NavigatorScreenParams<PrintStackParamList>;
  /** Giving out books and supplies (distribution:view). */
  DistributionTab: NavigatorScreenParams<DistributionStackParamList>;
  StudentListTab: NavigatorScreenParams<StudentListStackParamList>;
  /** WB-1 (D-#701) — the unified work board. */
  WorkBoardTab: NavigatorScreenParams<WorkBoardStackParamList>;
  ClassNotesTab: NavigatorScreenParams<ClassNotesStackParamList>;
  LibraryTab: NavigatorScreenParams<LibraryStackParamList>;
  ChatTab: NavigatorScreenParams<ChatStackParamList>;
  /** D-#852 — pop-up notices (Office / Principal). */
  PopupNoticesTab: NavigatorScreenParams<PopupStackParamList>;
  VocabTab: NavigatorScreenParams<VocabStackParamList>;
  ClassTestTab: NavigatorScreenParams<ClassTestStackParamList>;
  /** Exams / report cards / script custody (EX-1..EX-9, D-#375–#382). */
  ExamsTab: NavigatorScreenParams<ExamsStackParamList>;
  CommentsTab: NavigatorScreenParams<CommentsStackParamList>;
  ObservationTab: NavigatorScreenParams<ObservationStackParamList>;
  FreeMixingTab: NavigatorScreenParams<FreeMixingStackParamList>;
  PhonicsTab: NavigatorScreenParams<PhonicsStackParamList>;
  TeachingNotesTab: NavigatorScreenParams<TeachingNotesStackParamList>;
  SyllabusTab: NavigatorScreenParams<SyllabusStackParamList>;
  ScholarshipTab: NavigatorScreenParams<ScholarshipStackParamList>;
  /** Phonics Course (staff) — step 2 APP only. */
  StaffCourseTab: NavigatorScreenParams<StaffCourseStackParamList>;
  MasteryTab: NavigatorScreenParams<MasteryStackParamList>;
  GuardianSyllabusTab: NavigatorScreenParams<GuardianSyllabusStackParamList>;
  RevisionTab: NavigatorScreenParams<RevisionStackParamList>;
  FinanceTab: NavigatorScreenParams<FinanceStackParamList>;
  HrTab: NavigatorScreenParams<HrStackParamList>;
  ReportsTab: NavigatorScreenParams<ReportsStackParamList>;
  SupportBookTab: NavigatorScreenParams<SupportBookStackParamList>;
  /** Book lifecycle (D-#1590): বই ও সংস্করণ. */
  BookLcTab: NavigatorScreenParams<BookLcStackParamList>;
  /** Book lifecycle for teachers (teacher_view / report). */
  BookLcTeacherTab: NavigatorScreenParams<BookLcTeacherStackParamList>;
  AdminTab: NavigatorScreenParams<AdminStackParamList>;
  GuardianHomeTab: NavigatorScreenParams<GuardianHomeStackParamList>;
  GuardianHomeworkTab: NavigatorScreenParams<GuardianHomeworkStackParamList>;
  GuardianRoutineTab: NavigatorScreenParams<GuardianRoutineStackParamList>;
  GuardianAssignmentsTab: NavigatorScreenParams<GuardianAssignmentsStackParamList>;
  GuardianClassTestTab: NavigatorScreenParams<GuardianClassTestStackParamList>;
  GuardianClassNotesTab: NavigatorScreenParams<GuardianClassNotesStackParamList>;
  /** D-#870 — class books: the staff shelf and the guardian's (same stack, two routes so
   *  each sidebar lists it once in its own place). */
  ClassBooksTab: NavigatorScreenParams<ClassBooksStackParamList>;
  /** D-#1620 — winter-task booklet review (winter_task:review | manage). */
  WinterTaskTab: NavigatorScreenParams<WinterTaskStackParamList>;
  /** Trip day mode (picnic planner) (trip:view). */
  TripTab: NavigatorScreenParams<TripStackParamList>;
  /** The game list, its own page (trip:view; main admin only for now). */
  GamesTab: NavigatorScreenParams<GamesStackParamList>;
  /** D-#1030–#1033 — exam paper bank: draft papers + item review, and Mohammadpur's papers. */
  ExamPapersTab: NavigatorScreenParams<ExamPapersStackParamList>;
  GuardianBooksTab: NavigatorScreenParams<ClassBooksStackParamList>;
  /** SB-1 — storybooks: staff (library:view) and guardians share one stack. */
  StorybooksTab: NavigatorScreenParams<StorybooksStackParamList>;
  GuardianStoriesTab: NavigatorScreenParams<StorybooksStackParamList>;
  ActivityTab: NavigatorScreenParams<ActivityStackParamList>;
  GuardianActivityTab: NavigatorScreenParams<ActivityStackParamList>;
  HelpTab: NavigatorScreenParams<HelpStackParamList>;
  /** D-#873 — Quran oral exam (Office plan + examiners' marks). */
  QuranExamTab: NavigatorScreenParams<QuranExamStackParamList>;
  VivaTab: NavigatorScreenParams<VivaStackParamList>;
  AiAssistTab: NavigatorScreenParams<AiAssistStackParamList>;
  AiWorkspaceTab: NavigatorScreenParams<AiWorkspaceStackParamList>;
  DataAssistantTab: NavigatorScreenParams<DataAssistantStackParamList>;
};
