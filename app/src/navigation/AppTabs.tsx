/**
 * Authenticated navigation — one native-stack per bottom tab; tabs render only
 * where the role holds the gating permission (PRD §8 RBAC rules):
 *   Content   content:read     (Principal, Teacher)
 *   Questions question:read     (Principal, Teacher)
 *   Sets      set:read          (Principal, Teacher)
 *   Trackers  tracker:read      (Principal, Teacher)
 *   Admin     content:import | user:manage  (Principal, Office)
 */
import React from "react";
import { Text, Pressable, View, Modal, ActivityIndicator, useWindowDimensions } from "react-native";
import { createNativeStackNavigator } from "@react-navigation/native-stack";
import { createDrawerNavigator } from "@react-navigation/drawer";
import { HeaderBackButton } from "@react-navigation/elements";

import type {
  HomeStackParamList,
  ClassNotesStackParamList,
  PrintStackParamList,
  WorkBoardStackParamList,
  ContentStackParamList,
  QuestionsStackParamList,
  SetsStackParamList,
  TrackersStackParamList,
  HomeworkStackParamList,
  AssignmentStackParamList,
  ReviewStackParamList,
  RoutineStackParamList,
  AttendanceStackParamList,
  LibraryStackParamList,
  ChatStackParamList,
  PopupStackParamList,
  VocabStackParamList,
  ClassTestStackParamList,
  ExamsStackParamList,
  CommentsStackParamList,
  ObservationStackParamList,
  FreeMixingStackParamList,
  PhonicsStackParamList,
  TeachingNotesStackParamList,
  SyllabusStackParamList,
  ScholarshipStackParamList,
  StaffCourseStackParamList,
  MasteryStackParamList,
  HelpStackParamList,
  GuardianSyllabusStackParamList,
  RevisionStackParamList,
  FinanceStackParamList,
  HrStackParamList,
  ReportsStackParamList,
  SupportBookStackParamList,
  AdminStackParamList,
  GuardianHomeStackParamList,
  GuardianHomeworkStackParamList,
  GuardianRoutineStackParamList,
  GuardianAssignmentsStackParamList,
  GuardianClassTestStackParamList,
  ClassBooksStackParamList,
  BookLcStackParamList,
  BookLcTeacherStackParamList,
  WinterTaskStackParamList,
  TripStackParamList,
  DistributionStackParamList,
  StudentListStackParamList,
  GamesStackParamList,
  ExamPapersStackParamList,
  StorybooksStackParamList,
  ActivityStackParamList,
  QuranExamStackParamList,
  VivaStackParamList,
  AiAssistStackParamList,
  AiWorkspaceStackParamList,
  DataAssistantStackParamList,
  GuardianClassNotesStackParamList,
  TabParamList,
} from "./types";

import { useNavigation, DrawerActions } from "@react-navigation/native";
import { useQuery } from "urql";
import { useAuth } from "../auth/AuthContext";
import { MY_VIDEO_REVIEWS } from "../graphql/videoReview";
import { TEACHING_NOTE_MY_SCOPE } from "../graphql/teachingNotes";
import { useLanguage } from "../state/LanguageContext";
import { useSidebar, DRAWER_PERMANENT_MIN_WIDTH } from "../state/SidebarContext";
import { useNotifications } from "../state/NotificationContext";
import { STR, bnNum } from "../lib/labels";
import { appVersionLabel } from "../lib/appUpdate";
import { fonts, radius, space, typeScale, useColors } from "../theme";

import LoginScreen from "../screens/auth/LoginScreen";
import TodayScreen from "../screens/home/TodayScreen";
import AdminTodayScreen from "../screens/home/AdminTodayScreen";
import MyClassNotesScreen from "../screens/classnotes/MyClassNotesScreen";
import AllClassNotesScreen from "../screens/classnotes/AllClassNotesScreen";
import LessonProgressScreen from "../screens/lessonprogress/LessonProgressScreen";
import LessonTrackerScreen from "../screens/lessonprogress/LessonTrackerScreen";
import SyllabusTargetsScreen from "../screens/lessonprogress/SyllabusTargetsScreen";
import HomeworkIntegrityScreen from "../screens/trackers/HomeworkIntegrityScreen";
import LoopHealthScreen from "../screens/reports/LoopHealthScreen";
import PrintHomeScreen from "../screens/printing/PrintHomeScreen";
import WorkBoardScreen from "../screens/workboard/WorkBoardScreen";
import TaskDetailScreen from "../screens/workboard/TaskDetailScreen";
import TaskFormScreen from "../screens/workboard/TaskFormScreen";
import VoiceTaskScreen from "../screens/workboard/VoiceTaskScreen";
import AssignedByMeScreen from "../screens/workboard/AssignedByMeScreen";
import LoadGridScreen from "../screens/workboard/LoadGridScreen";
import TaskTemplatesScreen from "../screens/workboard/TaskTemplatesScreen";
import NewPrintRequestScreen from "../screens/printing/NewPrintRequestScreen";
import WorksheetGenerateScreen from "../screens/worksheets/WorksheetGenerateScreen";
import PictureBankScreen from "../screens/worksheets/PictureBankScreen";
import WorksheetPlanScreen from "../screens/worksheets/WorksheetPlanScreen";
import PrintHistoryScreen from "../screens/printing/PrintHistoryScreen";
import ContentTreeScreen from "../screens/content/ContentTreeScreen";
import PlanViewScreen from "../screens/content/PlanViewScreen";
import QuestionBankScreen from "../screens/questions/QuestionBankScreen";
import QuestionPreviewScreen from "../screens/questions/QuestionPreviewScreen";
import BasketScreen from "../screens/questions/BasketScreen";
import SetListScreen from "../screens/sets/SetListScreen";
import SetDetailScreen from "../screens/sets/SetDetailScreen";
import AssembleSetScreen from "../screens/sets/AssembleSetScreen";
import TrackerListScreen from "../screens/trackers/TrackerListScreen";
import OpenTrackerScreen from "../screens/trackers/OpenTrackerScreen";
import TrackerEntryScreen from "../screens/trackers/TrackerEntryScreen";
import TrackerSummaryScreen from "../screens/trackers/TrackerSummaryScreen";
import WaLinkScreen from "../screens/trackers/WaLinkScreen";
import HomeworkHomeScreen from "../screens/homework/HomeworkHomeScreen";
import DeclareHomeworkScreen from "../screens/homework/DeclareHomeworkScreen";
import HomeworkReconcileScreen from "../screens/homework/HomeworkReconcileScreen";
// RP-2 (D-#355): the roster-pass workspace replaces Records + Checking. The two
// retired routes are repointed here for one release, then deleted (PR 3).
import HomeworkWorkspaceScreen from "../screens/homework/HomeworkWorkspaceScreen";
import HomeworkRollupsScreen from "../screens/homework/HomeworkRollupsScreen";
import AssignmentHomeScreen from "../screens/assignment/AssignmentHomeScreen";
import AssignmentHandoutScreen from "../screens/assignment/AssignmentHandoutScreen";
import AssignmentScheduleScreen from "../screens/assignment/AssignmentScheduleScreen";
import DeliverAssignmentScreen from "../screens/assignment/DeliverAssignmentScreen";
// RP-4 (D-#356): the roster-pass workspace replaces Collect + Checking. The two
// retired routes are repointed to a redirect for one release, then deleted (PR 3).
import AssignmentWorkspaceScreen from "../screens/assignment/AssignmentWorkspaceScreen";
import AssignmentReconcileScreen from "../screens/assignment/AssignmentReconcileScreen";
import AssignmentChaseScreen from "../screens/assignment/AssignmentChaseScreen";
import MarkEscalationListScreen from "../screens/assignment/MarkEscalationListScreen";
import AssignmentRollupsScreen from "../screens/assignment/AssignmentRollupsScreen";
import AssignmentGiftScreen from "../screens/assignment/AssignmentGiftScreen";
import ChildAssignmentsScreen from "../screens/guardian/ChildAssignmentsScreen";
import ChildClassTestsScreen from "../screens/guardian/ChildClassTestsScreen";
import ClassBooksScreen from "../screens/classbooks/ClassBooksScreen";
import BookLcListScreen from "../screens/booklifecycle/BookLcListScreen";
import BookLcImportScreen from "../screens/booklifecycle/BookLcImportScreen";
import BookLcBookScreen from "../screens/booklifecycle/BookLcBookScreen";
import BookLcVersionScreen from "../screens/booklifecycle/BookLcVersionScreen";
import BookLcRoundScreen from "../screens/booklifecycle/BookLcRoundScreen";
import BookLcFeedbackScreen from "../screens/booklifecycle/BookLcFeedbackScreen";
import BookLcDraftScreen from "../screens/booklifecycle/BookLcDraftScreen";
import BookLcRuleSetsScreen from "../screens/booklifecycle/BookLcRuleSetsScreen";
import BookLcReleaseScreen from "../screens/booklifecycle/BookLcReleaseScreen";
import BookLcBundleScreen from "../screens/booklifecycle/BookLcBundleScreen";
import BookLcAiEditScreen from "../screens/booklifecycle/BookLcAiEditScreen";
import BookLcMyBooksScreen from "../screens/booklifecycle/BookLcMyBooksScreen";
import BookLcReportScreen from "../screens/booklifecycle/BookLcReportScreen";
import { BL as BLS } from "../screens/booklifecycle/blStrings";
import ExamPapersHomeScreen from "../screens/exampapers/ExamPapersHomeScreen";
import ExamPaperDraftScreen from "../screens/exampapers/ExamPaperDraftScreen";
import ReferencePapersScreen from "../screens/exampapers/ReferencePapersScreen";
import ReferencePaperReaderScreen from "../screens/exampapers/ReferencePaperReaderScreen";
import StoryShelfScreen from "../screens/storybooks/StoryShelfScreen";
import StorySeriesScreen from "../screens/storybooks/StorySeriesScreen";
import StoryBookScreen from "../screens/storybooks/StoryBookScreen";
import StoryManageScreen from "../screens/storybooks/StoryManageScreen";
import StoryDeskScreen from "../screens/storybooks/StoryDeskScreen";
import StoryChildBooksScreen from "../screens/storybooks/StoryChildBooksScreen";
import ActivityBanksScreen from "../screens/activity/ActivityBanksScreen";
import { ActivityGuardianAccessScreen, StoryGuardianAccessScreen } from "../screens/guardian-access/GuardianFeatureAccessScreen";
import { useGuardianFeatures } from "../lib/guardianFeatures";
import ActivityBankScreen from "../screens/activity/ActivityBankScreen";
import ActivityCornerScreen from "../screens/activity/ActivityCornerScreen";
import ActivityDeskScreen from "../screens/activity/ActivityDeskScreen";
import ActivityChooseScreen from "../screens/activity/ActivityChooseScreen";
import ActivityChildSheetsScreen from "../screens/activity/ActivityChildSheetsScreen";
import ActivityBatchScreen from "../screens/activity/ActivityBatchScreen";
import ActivityHandOutScreen from "../screens/activity/ActivityHandOutScreen";
import ActivityStickersScreen from "../screens/activity/ActivityStickersScreen";
import QuranExamHomeScreen from "../screens/quranExam/QuranExamHomeScreen";
import MyQuranExamScreen from "../screens/quranExam/MyQuranExamScreen";
import QuranExamDayScreen from "../screens/quranExam/QuranExamDayScreen";
import QuranExamSittingScreen from "../screens/quranExam/QuranExamSittingScreen";
import QuranExamResultsScreen from "../screens/quranExam/QuranExamResultsScreen";
import QuranExamMonitorScreen from "../screens/quranExam/QuranExamMonitorScreen";
import QuranExamPaperScreen from "../screens/quranExam/QuranExamPaperScreen";
import VivaHomeScreen from "../screens/viva/VivaHomeScreen";
import AiAssistHomeScreen from "../screens/aiAssist/AiAssistHomeScreen";
import AiAssistNewScreen from "../screens/aiAssist/AiAssistNewScreen";
import AiAssistChatScreen from "../screens/aiAssist/AiAssistChatScreen";
import AiWorkspaceHomeScreen from "../screens/aiWorkspace/AiWorkspaceHomeScreen";
import DataAssistantHomeScreen from "../screens/dataAssistant/DataAssistantHomeScreen";
import DataChatScreen from "../screens/dataAssistant/DataChatScreen";
import DataAssistantLogScreen from "../screens/dataAssistant/DataAssistantLogScreen";
import DataConnectionsScreen from "../screens/dataAssistant/DataConnectionsScreen";
import AiProjectNewScreen from "../screens/aiWorkspace/AiProjectNewScreen";
import AiProjectScreen from "../screens/aiWorkspace/AiProjectScreen";
import AiProjectFileTextScreen from "../screens/aiWorkspace/AiProjectFileTextScreen";
import AiProjectChatScreen from "../screens/aiWorkspace/AiProjectChatScreen";
import AiDraftScreen from "../screens/aiWorkspace/AiDraftScreen";
import AiDraftNewScreen from "../screens/aiWorkspace/AiDraftNewScreen";
import AiJobScreen from "../screens/aiWorkspace/AiJobScreen";
import AiJobNewScreen from "../screens/aiWorkspace/AiJobNewScreen";
import VivaSheetScreen from "../screens/viva/VivaSheetScreen";
import VivaPaperScreen from "../screens/viva/VivaPaperScreen";
import VivaExaminersScreen from "../screens/viva/VivaExaminersScreen";
import VivaResultsScreen from "../screens/viva/VivaResultsScreen";
import ClassBookReaderScreen from "../screens/classbooks/ClassBookReaderScreen";
import BookPdfShelfScreen from "../screens/classbooks/BookPdfShelfScreen";
import BookPdfReaderScreen from "../screens/classbooks/BookPdfReaderScreen";
import BookPdfAdminScreen from "../screens/classbooks/BookPdfAdminScreen";
import WinterBookletsScreen from "../screens/winterTask/WinterBookletsScreen";
import WinterBookletScreen from "../screens/winterTask/WinterBookletScreen";
import TripsScreen from "../screens/trips/TripsScreen";
import DistributionHomeScreen from "../screens/distribution/DistributionHomeScreen";
import DistributionGiveScreen from "../screens/distribution/DistributionGiveScreen";
import DistributionHandoverScreen from "../screens/distribution/DistributionHandoverScreen";
import DistributionMissingScreen from "../screens/distribution/DistributionMissingScreen";
import DistributionChildScreen from "../screens/distribution/DistributionChildScreen";
import DistributionSetupScreen from "../screens/distribution/DistributionSetupScreen";
import DistributionSetupSectionScreen from "../screens/distribution/DistributionSetupSectionScreen";
import DistributionPricesScreen from "../screens/distribution/DistributionPricesScreen";
import TripScreen from "../screens/trips/TripScreen";
import TripProgramScreen from "../screens/trips/TripProgramScreen";
import GamesScreen from "../screens/games/GamesScreen";
import TripEditScreen from "../screens/trips/TripEditScreen";
import TripPlannerScreen from "../screens/trips/TripPlannerScreen";
import TripRsvpScreen from "../screens/trips/TripRsvpScreen";
import TripBoardScreen from "../screens/trips/TripBoardScreen";
import TripPrintScreen from "../screens/trips/TripPrintScreen";
import TripMessagesScreen from "../screens/trips/TripMessagesScreen";
import ReviewHomeScreen from "../screens/review/ReviewHomeScreen";
import ReviewHubScreen from "../screens/review/ReviewHubScreen";
import ReviewChapterScreen from "../screens/review/ReviewChapterScreen";
import ReviewSelfServeScreen from "../screens/review/ReviewSelfServeScreen";
import ReviewCoverageScreen from "../screens/review/ReviewCoverageScreen";
import ReviewSubmitScreen from "../screens/review/ReviewSubmitScreen";
import ReviewThreadScreen from "../screens/review/ReviewThreadScreen";
import AssignReviewsScreen from "../screens/review/AssignReviewsScreen";
import PlanReviewBoardScreen from "../screens/review/PlanReviewBoardScreen";
import QuestionReviewQueueScreen from "../screens/review/QuestionReviewQueueScreen";
import AssignQuestionsScreen from "../screens/review/AssignQuestionsScreen";
import PublishQuestionsScreen from "../screens/review/PublishQuestionsScreen";
import QuestionReviewThreadScreen from "../screens/review/QuestionReviewThreadScreen";
import QuestionReviewProgressScreen from "../screens/review/QuestionReviewProgressScreen";
import ReviewSupervisionScreen from "../screens/review/ReviewSupervisionScreen";
import ReviewStatsScreen from "../screens/review/ReviewStatsScreen";
import ReviewSupervisionReviewerScreen from "../screens/review/ReviewSupervisionReviewerScreen";
import QuestionReviewerRoundsScreen from "../screens/review/QuestionReviewerRoundsScreen";
import RoutineHomeScreen from "../screens/routine/RoutineHomeScreen";
import MyRoutineScreen from "../screens/routine/MyRoutineScreen";
import RoutineVersionsScreen from "../screens/routine/RoutineVersionsScreen";
import RoutineVersionDetailScreen from "../screens/routine/RoutineVersionDetailScreen";
import RoutineMasterScreen from "../screens/routine/RoutineMasterScreen";
import LiveClassBoardScreen from "../screens/routine/LiveClassBoardScreen";
import GroupRoutineScreen from "../screens/routine/GroupRoutineScreen";
import RoutineEditorScreen from "../screens/routine/RoutineEditorScreen";
import CoverManageScreen from "../screens/routine/CoverManageScreen";
import DailyNoteScreen from "../screens/routine/DailyNoteScreen";
import ClassNoteReportScreen from "../screens/routine/ClassNoteReportScreen";
import ClassNotesAdminScreen from "../screens/routine/ClassNotesAdminScreen";
import BellScheduleScreen from "../screens/routine/BellScheduleScreen";
import HolidaysScreen from "../screens/routine/HolidaysScreen";
import AcademicPausesScreen from "../screens/routine/AcademicPausesScreen";
import AttendanceHomeScreen from "../screens/attendance/AttendanceHomeScreen";
import MarkAttendanceScreen from "../screens/attendance/MarkAttendanceScreen";
import AttendanceAdminScreen from "../screens/attendance/AttendanceAdminScreen";
import TeacherAttendanceImportScreen from "../screens/attendance/TeacherAttendanceImportScreen";
import AttendanceReportScreen from "../screens/attendance/AttendanceReportScreen";
import SectionAttendanceScreen from "../screens/attendance/SectionAttendanceScreen";
import AssignMarkerScreen from "../screens/attendance/AssignMarkerScreen";
import LibraryHomeScreen from "../screens/library/LibraryHomeScreen";
import TitleDetailScreen from "../screens/library/TitleDetailScreen";
import LibraryDeskScreen from "../screens/library/LibraryDeskScreen";
import CatalogManageScreen from "../screens/library/CatalogManageScreen";
import LibraryAdminScreen from "../screens/library/LibraryAdminScreen";
import ChatHomeScreen from "../screens/chat/ChatHomeScreen";
import ChatThreadScreen from "../screens/chat/ChatThreadScreen";
import NewChatScreen from "../screens/chat/NewChatScreen";
import GroupManageScreen from "../screens/chat/GroupManageScreen";
import ChatOversightScreen from "../screens/chat/ChatOversightScreen";
import ChatOversightThreadScreen from "../screens/chat/ChatOversightThreadScreen";
import GuardianNoticeScreen from "../screens/chat/GuardianNoticeScreen";
import VocabHomeScreen from "../screens/vocab/VocabHomeScreen";
import VocabWordBankScreen from "../screens/vocab/VocabWordBankScreen";
import VocabTestsScreen from "../screens/vocab/VocabTestsScreen";
import BuildVocabTestScreen from "../screens/vocab/BuildVocabTestScreen";
import VocabMarkGridScreen from "../screens/vocab/VocabMarkGridScreen";
import VocabReportScreen from "../screens/vocab/VocabReportScreen";
import VocabStudentReportScreen from "../screens/vocab/VocabStudentReportScreen";
import VocabClassReportScreen from "../screens/vocab/VocabClassReportScreen";
import VocabMessagesScreen from "../screens/vocab/VocabMessagesScreen";
import VocabAssignmentScreen from "../screens/vocab/VocabAssignmentScreen";
import ClassTestHomeScreen from "../screens/classtest/ClassTestHomeScreen";
import RequestClassTestScreen from "../screens/classtest/RequestClassTestScreen";
import ArchiveHomeScreen from "../screens/archive/ArchiveHomeScreen";
import FileBundleScreen from "../screens/archive/FileBundleScreen";
import BundleDetailScreen from "../screens/archive/BundleDetailScreen";
import StorageBoxScreen from "../screens/archive/StorageBoxScreen";
import CtScriptUploadScreen from "../screens/classtest/CtScriptUploadScreen";
import ClassTestRecheckRulesScreen from "../screens/classtest/ClassTestRecheckRulesScreen";
import MyCtQuestionsScreen from "../screens/classtest/MyCtQuestionsScreen";
import CtQuestionRequestScreen from "../screens/classtest/CtQuestionRequestScreen";
import CtQuestionQueueScreen from "../screens/classtest/CtQuestionQueueScreen";
import ExamHomeScreen from "../screens/exams/ExamHomeScreen";
import ExamMarkGridScreen from "../screens/exams/ExamMarkGridScreen";
import ExamRecheckScreen from "../screens/exams/ExamRecheckScreen";
import ExamCustodyScreen from "../screens/exams/ExamCustodyScreen";
import ExamReportCardScreen from "../screens/exams/ExamReportCardScreen";
import ExamStudentResultsScreen from "../screens/exams/ExamStudentResultsScreen";
import ExamSeatPlanScreen from "../screens/exams/ExamSeatPlanScreen";
import ExamPaperDutiesScreen from "../screens/exams/ExamPaperDutiesScreen";
import ExamScriptBatchesScreen from "../screens/exams/ExamScriptBatchesScreen";
import ExamScriptBoardScreen from "../screens/exams/ExamScriptBoardScreen";
import ExamCheckingScreen from "../screens/exams/ExamCheckingScreen";
import ExamCentreScreen from "../screens/exams/ExamCentreScreen";
import ExamScriptReceiverScreen from "../screens/exams/ExamScriptReceiverScreen";
import ExamGradeScaleScreen from "../screens/exams/ExamGradeScaleScreen";
import ExamScriptGroupGiveScreen from "../screens/exams/ExamScriptGroupGiveScreen";
import MyExamScriptBatchesScreen from "../screens/exams/MyExamScriptBatchesScreen";
import ExamScriptMarkingScreen from "../screens/exams/ExamScriptMarkingScreen";
import ExamScriptCheckScreen from "../screens/exams/ExamScriptCheckScreen";
import ExamCheckDifferencesScreen from "../screens/exams/ExamCheckDifferencesScreen";
import ExamScriptScanScreen from "../screens/exams/ExamScriptScanScreen";
import ClassTestResultsScreen from "../screens/classtest/ClassTestResultsScreen";
import ClassTestResultsViewScreen from "../screens/classtest/ClassTestResultsViewScreen";
import ClassTestPublishScreen from "../screens/classtest/ClassTestPublishScreen";
import ClassTestDashboardScreen from "../screens/classtest/ClassTestDashboardScreen";
import ClassTestReportsScreen from "../screens/classtest/ClassTestReportsScreen";
import ClassTestClassSubjectScreen from "../screens/classtest/ClassTestClassSubjectScreen";
import ClassTestStudentProfileScreen from "../screens/classtest/ClassTestStudentProfileScreen";
import StudentProgressScreen from "../screens/progress/StudentProgressScreen";
import StudentProgressStudentScreen from "../screens/progress/StudentProgressStudentScreen";
import NewImprovementActionScreen from "../screens/progress/NewImprovementActionScreen";
import ImprovementActionScreen from "../screens/progress/ImprovementActionScreen";
import ImprovementDayTasksScreen from "../screens/progress/ImprovementDayTasksScreen";
import CommentsHomeScreen from "../screens/comments/CommentsHomeScreen";
import SectionCommentsScreen from "../screens/comments/SectionCommentsScreen";
import CommentReviewScreen from "../screens/comments/CommentReviewScreen";
import CommentUnreadScreen from "../screens/comments/CommentUnreadScreen";
import CommentEntryScreen from "../screens/comments/CommentEntryScreen";
import MeetingsListScreen from "../screens/comments/MeetingsListScreen";
import MeetingAdminScreen from "../screens/comments/MeetingAdminScreen";
import MeetingComparisonScreen from "../screens/comments/MeetingComparisonScreen";
import MeetingCommentsScreen from "../screens/comments/MeetingCommentsScreen";
import MeetingFinalQueueScreen from "../screens/comments/MeetingFinalQueueScreen";
import MeetingFinalScreen from "../screens/comments/MeetingFinalScreen";
import MeetingBriefScreen from "../screens/comments/MeetingBriefScreen";
import MeetingSubjectNoteScreen from "../screens/meetings/MeetingSubjectNoteScreen";
import MeetingSummaryWriteScreen from "../screens/meetings/MeetingSummaryWriteScreen";
import MeetingCommentGuideScreen from "../screens/meetings/MeetingCommentGuideScreen";
import ObservationHomeScreen from "../screens/observation/ObservationHomeScreen";
import MyObservationsScreen from "../screens/observation/MyObservationsScreen";
import AllObservationsScreen from "../screens/observation/AllObservationsScreen";
import UploadObservationScreen from "../screens/observation/UploadObservationScreen";
import FreeMixingHomeScreen from "../screens/freemixing/FreeMixingHomeScreen";
import TeachingNotesHomeScreen from "../screens/teachingnotes/TeachingNotesHomeScreen";
import SyllabusHomeScreen from "../screens/syllabus/SyllabusHomeScreen";
import SyllabusDetailScreen from "../screens/syllabus/SyllabusDetailScreen";
import SyllabusEntryScreen from "../screens/syllabus/SyllabusEntryScreen";
import SyllabusEditorScreen from "../screens/syllabus/SyllabusEditorScreen";
import SyllabusApprovalsScreen from "../screens/syllabus/SyllabusApprovalsScreen";
import SyllabusClassNoteScreen from "../screens/syllabus/SyllabusClassNoteScreen";
import ExamRoutineScreen from "../screens/syllabus/ExamRoutineScreen";
import ExamRoutineEditScreen from "../screens/syllabus/ExamRoutineEditScreen";
import ExamDutyRosterScreen from "../screens/syllabus/ExamDutyRosterScreen";
import MyExamDutyScreen from "../screens/syllabus/MyExamDutyScreen";
import SyllabusExamsScreen from "../screens/syllabus/SyllabusExamsScreen";
import ChildSyllabusScreen from "../screens/guardian/ChildSyllabusScreen";
import ChildExamRoutineScreen from "../screens/guardian/ChildExamRoutineScreen";
import ScholarshipHomeScreen from "../screens/scholarship/ScholarshipHomeScreen";
import ScholarshipDeclareScreen from "../screens/scholarship/ScholarshipDeclareScreen";
import ScholarshipMarksScreen from "../screens/scholarship/ScholarshipMarksScreen";
import ScholarshipStudentScreen from "../screens/scholarship/ScholarshipStudentScreen";
import ScholarshipClassScreen from "../screens/scholarship/ScholarshipClassScreen";
import ScholarshipTopicsScreen from "../screens/scholarship/ScholarshipTopicsScreen";
import ScholarshipCandidatesScreen from "../screens/scholarship/ScholarshipCandidatesScreen";
import PhonicsSoundsScreen from "../screens/phonics/PhonicsSoundsScreen";
import StaffCourseHomeScreen from "../screens/staffcourse/StaffCourseHomeScreen";
import StaffCourseChapterScreen from "../screens/staffcourse/StaffCourseChapterScreen";
import MasteryHomeScreen from "../screens/mastery/MasteryHomeScreen";
import MasteryCatalogueScreen from "../screens/mastery/MasteryCatalogueScreen";
import MasteryMarksScreen from "../screens/mastery/MasteryMarksScreen";
import MasteryImportScreen from "../screens/mastery/MasteryImportScreen";
import MasteryTagsScreen from "../screens/mastery/MasteryTagsScreen";
import MasteryPolicyScreen from "../screens/mastery/MasteryPolicyScreen";
import MasteryWorkHomeScreen from "../screens/mastery/MasteryWorkHomeScreen";
import MasteryNewPaperScreen from "../screens/mastery/MasteryNewPaperScreen";
import MasteryExtraHomeworkScreen from "../screens/mastery/MasteryExtraHomeworkScreen";
import MasteryEntryScreen from "../screens/mastery/MasteryEntryScreen";
import HomeworkMarksGridScreen from "../screens/mastery/HomeworkMarksGridScreen";
import MasteryHeatmapScreen from "../screens/mastery/MasteryHeatmapScreen";
import MasteryStudentScreen from "../screens/mastery/MasteryStudentScreen";
import MasteryOutcomeTrailScreen from "../screens/mastery/MasteryOutcomeTrailScreen";
import MasteryQualityScreen from "../screens/mastery/MasteryQualityScreen";
import MasteryAssignmentScreen from "../screens/mastery/MasteryAssignmentScreen";
import MasteryAssignmentSheetScreen from "../screens/mastery/MasteryAssignmentSheetScreen";
import AssignmentWeekReviewScreen from "../screens/mastery/AssignmentWeekReviewScreen";
import AssignmentDraftReviewScreen from "../screens/mastery/AssignmentDraftReviewScreen";
import AssignmentOfficeWeeksScreen from "../screens/mastery/AssignmentOfficeWeeksScreen";
import MasteryActionsScreen from "../screens/mastery/MasteryActionsScreen";
import MasteryActionScreen from "../screens/mastery/MasteryActionScreen";
import MasteryReviewsScreen from "../screens/mastery/MasteryReviewsScreen";
import MasteryReviewScreen from "../screens/mastery/MasteryReviewScreen";
import MasteryReviewRowScreen from "../screens/mastery/MasteryReviewRowScreen";
import MasteryReviewLockScreen from "../screens/mastery/MasteryReviewLockScreen";
import TeachingNoteDocScreen from "../screens/teachingnotes/TeachingNoteDocScreen";
import TeachingNoteUploadScreen from "../screens/teachingnotes/TeachingNoteUploadScreen";
import TeachingNoteOpenCommentsScreen from "../screens/teachingnotes/TeachingNoteOpenCommentsScreen";
import ObservationReviewQueueScreen from "../screens/observation/ObservationReviewQueueScreen";
import MyReviewHistoryScreen from "../screens/observation/MyReviewHistoryScreen";
import ObservationRotaScreen from "../screens/observation/ObservationRotaScreen";
import ReviewObservationScreen from "../screens/observation/ReviewObservationScreen";
import ObservationDetailScreen from "../screens/observation/ObservationDetailScreen";
import CompareObservationsScreen from "../screens/observation/CompareObservationsScreen";
import ObservationTrendScreen from "../screens/observation/ObservationTrendScreen";
import ObservationDueListScreen from "../screens/observation/ObservationDueListScreen";
import ReviewerEffectivenessScreen from "../screens/observation/ReviewerEffectivenessScreen";
import ObservationConfigScreen from "../screens/observation/ObservationConfigScreen";
import RevisionHomeScreen from "../screens/revision/RevisionHomeScreen";
import GroupRevisionGridScreen from "../screens/revision/GroupRevisionGridScreen";
import StudentRevisionHistoryScreen from "../screens/revision/StudentRevisionHistoryScreen";
import DeliverRevisionScreen from "../screens/revision/DeliverRevisionScreen";
import RevisionDashboardScreen from "../screens/revision/RevisionDashboardScreen";
import RevisionTargetScreen from "../screens/revision/RevisionTargetScreen";
import RevisionListenersScreen from "../screens/revision/RevisionListenersScreen";
import RevisionListeningScreen from "../screens/revision/RevisionListeningScreen";
import ListenStudentScreen from "../screens/revision/ListenStudentScreen";
import RevisionReleaseScreen from "../screens/revision/RevisionReleaseScreen";
import FinanceHomeScreen from "../screens/finance/FinanceHomeScreen";
import DailyEntryScreen from "../screens/finance/DailyEntryScreen";
import StudentFeePlanScreen from "../screens/finance/StudentFeePlanScreen";
import DailySnapshotScreen from "../screens/finance/DailySnapshotScreen";
import FeesZakatScreen from "../screens/finance/FeesZakatScreen";
import QardIouScreen from "../screens/finance/QardIouScreen";
import ReconciliationScreen from "../screens/finance/ReconciliationScreen";
import EximusCheckScreen from "../screens/finance/EximusCheckScreen";
import SalaryLinkScreen from "../screens/finance/SalaryLinkScreen";
import BankStatementScreen from "../screens/finance/BankStatementScreen";
import OnlinePaymentsScreen from "../screens/finance/OnlinePaymentsScreen";
import BudgetScreen from "../screens/finance/BudgetScreen";
import FeeProjectionScreen from "../screens/finance/FeeProjectionScreen";
import FinanceDashboardScreen from "../screens/finance/FinanceDashboardScreen";
import UndoRequestsScreen from "../screens/finance/UndoRequestsScreen";
import MyRequestsScreen from "../screens/finance/MyRequestsScreen";
import PastDatedScreen from "../screens/finance/PastDatedScreen";
import HrHomeScreen from "../screens/hr/HrHomeScreen";
import MyLeaveScreen from "../screens/hr/MyLeaveScreen";
import MyRecordScreen from "../screens/hr/MyRecordScreen";
import MyLettersScreen from "../screens/hr/MyLettersScreen";
import LeaveCoverScreen from "../screens/hr/LeaveCoverScreen";
import LeaveAdminScreen from "../screens/hr/LeaveAdminScreen";
import NeedsCoverInboxScreen from "../screens/hr/NeedsCoverInboxScreen";
import PayrollHomeScreen from "../screens/hr/PayrollHomeScreen";
import HrPolicyScreen from "../screens/hr/HrPolicyScreen";
import PreparePayrollScreen from "../screens/hr/PreparePayrollScreen";
import PayrollRunDetailScreen from "../screens/hr/PayrollRunDetailScreen";
import PaymentExportScreen from "../screens/hr/PaymentExportScreen";
import StaffPayScreen from "../screens/hr/StaffPayScreen";
import AdvancesScreen from "../screens/hr/AdvancesScreen";
import PerformanceHomeScreen from "../screens/hr/PerformanceHomeScreen";
import StaffPerformanceScreen from "../screens/hr/StaffPerformanceScreen";
import StaffObservationsScreen from "../screens/hr/StaffObservationsScreen";
import StaffAppraisalsScreen from "../screens/hr/StaffAppraisalsScreen";
import StaffConductScreen from "../screens/hr/StaffConductScreen";
import StaffCpdScreen from "../screens/hr/StaffCpdScreen";
import MarkCorrectionsScreen from "../screens/hr/MarkCorrectionsScreen";
import MyMistakesScreen from "../screens/hr/MyMistakesScreen";
import MistakeReviewScreen from "../screens/hr/MistakeReviewScreen";
import StaffMistakeSummaryScreen from "../screens/hr/StaffMistakeSummaryScreen";
import PersonMistakesScreen from "../screens/hr/PersonMistakesScreen";
import StaffMistakeSettingsScreen from "../screens/hr/StaffMistakeSettingsScreen";
import GrievanceInboxScreen from "../screens/hr/GrievanceInboxScreen";
import OffboardingHomeScreen from "../screens/hr/OffboardingHomeScreen";
import OffboardingCaseScreen from "../screens/hr/OffboardingCaseScreen";
import SectionPickerScreen from "../screens/common/SectionPickerScreen";
import AdminHomeScreen from "../screens/admin/AdminHomeScreen";
import ImportScreen from "../screens/admin/ImportScreen";
import UserListScreen from "../screens/admin/UserListScreen";
import ScopeGrantScreen from "../screens/admin/ScopeGrantScreen";
import SupervisoryGrantScreen from "../screens/admin/SupervisoryGrantScreen";
import RosterScreen from "../screens/admin/RosterScreen";
import StudentProfileScreen from "../screens/student/StudentProfileScreen";
import StudentListScreen from "../screens/student/StudentListScreen";
import BookImportScreen from "../screens/supportbook/BookImportScreen";
import BookPolicyScreen from "../screens/supportbook/BookPolicyScreen";
import BookImageQueueScreen from "../screens/supportbook/BookImageQueueScreen";
import BookReviewScreen from "../screens/supportbook/BookReviewScreen";
import BookEscalationInboxScreen from "../screens/supportbook/BookEscalationInboxScreen";
import BookAssembleScreen from "../screens/supportbook/BookAssembleScreen";
import StaffListScreen from "../screens/admin/StaffListScreen";
import StaffFormScreen from "../screens/admin/StaffFormScreen";
import StaffHubScreen from "../screens/hr/StaffHubScreen";
import StaffJoinScreen from "../screens/admin/StaffJoinScreen";
import IssueLetterScreen from "../screens/hr/IssueLetterScreen";
import ConfirmEmploymentScreen from "../screens/hr/ConfirmEmploymentScreen";
import StaffPayEditScreen from "../screens/hr/StaffPayEditScreen";
import AssignClassTeacherScreen from "../screens/admin/AssignClassTeacherScreen";
import AssignSubjectTeacherScreen from "../screens/admin/AssignSubjectTeacherScreen";
import GroupMembersScreen from "../screens/admin/GroupMembersScreen";
import AcademicYearScreen from "../screens/admin/AcademicYearScreen";
import SectionConfigScreen from "../screens/admin/SectionConfigScreen";
import GuardianCredentialsScreen from "../screens/admin/GuardianCredentialsScreen";
import YearChangeScreen from "../screens/admin/YearChangeScreen";
import MessageTemplatesScreen from "../screens/admin/MessageTemplatesScreen";
import MessageTemplateEditScreen from "../screens/admin/MessageTemplateEditScreen";
import AccessControlUsersScreen from "../screens/admin/AccessControlUsersScreen";
import AccessControlEditScreen from "../screens/admin/AccessControlEditScreen";
import ReconciliationReportScreen from "../screens/admin/ReconciliationReportScreen";
import AttendanceRankingScreen from "../screens/admin/AttendanceRankingScreen";
import HwLifecycleReportScreen from "../screens/admin/HwLifecycleReportScreen";
import AuditLogScreen from "../screens/admin/AuditLogScreen";
import PersonActivityScreen from "../screens/admin/PersonActivityScreen";
import WorkClaimQueueScreen from "../screens/admin/WorkClaimQueueScreen";
import SupportHomeScreen from "../screens/support/SupportHomeScreen";
import SupportCardScreen from "../screens/support/SupportCardScreen";
import SupportReportFormScreen from "../screens/support/SupportReportFormScreen";
import MySupportReportsScreen from "../screens/support/MySupportReportsScreen";
import SupportQueueScreen from "../screens/support/SupportQueueScreen";
import SupportReviewScreen from "../screens/support/SupportReviewScreen";
import SupportBatchScreen from "../screens/support/SupportBatchScreen";
import SafeguardingReferralsScreen from "../screens/support/SafeguardingReferralsScreen";
import GuardianEngagementScreen from "../screens/admin/GuardianEngagementScreen";
import MarksDriversScreen from "../screens/reports/MarksDriversScreen";
import AiUsageReportScreen from "../screens/reports/AiUsageReportScreen";
import StorybookReportScreen from "../screens/reports/StorybookReportScreen";
import ActivityReportScreen from "../screens/reports/ActivityReportScreen";
import DailyReportScreen from "../screens/reports/DailyReportScreen";
import DailyReportShareScreen from "../screens/reports/DailyReportShareScreen";
import DailyReportSettingsScreen from "../screens/reports/DailyReportSettingsScreen";
import MasteryBankCoverageScreen from "../screens/mastery/MasteryBankCoverageScreen";
import SystemHealthScreen from "../screens/admin/SystemHealthScreen";
import AiSettingsScreen from "../screens/admin/AiSettingsScreen";
import AiRulesScreen from "../screens/admin/AiRulesScreen";
import AiExchangesScreen from "../screens/admin/AiExchangesScreen";
import AiExchangeScreen from "../screens/admin/AiExchangeScreen";
import AiRuleScreen from "../screens/admin/AiRuleScreen";
import AiRuleEditScreen from "../screens/admin/AiRuleEditScreen";
import StudentBanglaNamesScreen from "../screens/admin/StudentBanglaNamesScreen";
import ReportsHomeScreen from "../screens/reports/ReportsHomeScreen";
import PendingReportScreen from "../screens/reports/PendingReportScreen";
import TeacherClassLoadScreen from "../screens/reports/TeacherClassLoadScreen";
import TeacherClassLoadDetailScreen from "../screens/reports/TeacherClassLoadDetailScreen";
import AssignmentLoadReportScreen from "../screens/reports/AssignmentLoadReportScreen";
import ClassTestReportScreen from "../screens/reports/ClassTestReportScreen";
import MonthlyReportConsoleScreen from "../screens/reports/MonthlyReportConsoleScreen";
import MonthlyReportDetailScreen from "../screens/reports/MonthlyReportDetailScreen";
import MonthlyPendingWorkScreen from "../screens/reports/MonthlyPendingWorkScreen";
import HwWeeklyUnsubmittedScreen from "../screens/reports/HwWeeklyUnsubmittedScreen";
import GuardianHomeScreen from "../screens/guardian/GuardianHomeScreen";
import ChildClassNotesScreen from "../screens/guardian/ChildClassNotesScreen";
import ChildAttendanceScreen from "../screens/guardian/ChildAttendanceScreen";
import ChildFeesScreen from "../screens/guardian/ChildFeesScreen";
import ChildLeaveScreen from "../screens/guardian/ChildLeaveScreen";
import ChildCommentsScreen from "../screens/guardian/ChildCommentsScreen";
import ChildMeetingResultsScreen from "../screens/guardian/ChildMeetingResultsScreen";
import ChildRevisionScreen from "../screens/guardian/ChildRevisionScreen";
import ChildMasteryScreen from "../screens/guardian/ChildMasteryScreen";
import MyPopupsScreen from "../screens/popup/MyPopupsScreen";
import PopupNoticeListScreen from "../screens/popup/PopupNoticeListScreen";
import PopupComposeScreen from "../screens/popup/PopupComposeScreen";
import PopupReportScreen from "../screens/popup/PopupReportScreen";
import QuranExamSeenScreen from "../screens/popup/QuranExamSeenScreen";
import ChildMissedLessonsScreen from "../screens/guardian/ChildMissedLessonsScreen";
import ChildResultsScreen from "../screens/guardian/ChildResultsScreen";
import ChildHomeworkScreen from "../screens/guardian/ChildHomeworkScreen";
import ChildRoutineScreen from "../screens/guardian/ChildRoutineScreen";
import { GuardianChildProvider } from "../state/GuardianChildContext";
import DrawerContent from "./DrawerContent";
import { HELP_BUTTON_WIDTH, HelpGuidesProvider, HelpHeaderButton, useScreenGuides } from "../components/HelpHeaderButton";
import { screenKey } from "../lib/helpGuides";
import HelpHomeScreen from "../screens/help/HelpHomeScreen";
import HelpGuideScreen from "../screens/help/HelpGuideScreen";
import { featureActions, REPORT_ACTIONS } from "../lib/navGates";

export { LoginScreen };

/** ☰ hamburger — always shown. On wide/web it collapses/expands the permanent
 *  sidebar (the body reflows into the freed space); on phone it opens the
 *  slide-over overlay. */
function DrawerHamburger({ tintColor }: { tintColor?: string }): React.ReactElement {
  const navigation = useNavigation();
  const { width } = useWindowDimensions();
  const { toggle } = useSidebar();
  const wide = width >= DRAWER_PERMANENT_MIN_WIDTH;
  return (
    <Pressable
      onPress={() => (wide ? toggle() : navigation.dispatch(DrawerActions.openDrawer()))}
      style={{ paddingHorizontal: 12 }}
      hitSlop={12}
      accessibilityLabel={STR.openMenu}
    >
      <Text style={{ fontSize: 22, color: tintColor ?? "#fff" }}>☰</Text>
    </Pressable>
  );
}

/** Shared header-left: the native back button on pushed screens, the ☰ hamburger
 *  on a stack's root (nothing to go back to). Set once in useStackOptions so every
 *  stack gets the drawer toggle without a per-screen edit. */
function HeaderLeft({ canGoBack, tintColor }: { canGoBack?: boolean; tintColor?: string }): React.ReactElement {
  const navigation = useNavigation();
  // On a pushed screen show BOTH back and the ☰ — the hamburger still toggles the
  // permanent sidebar (web) / opens the drawer (phone), which is useful everywhere,
  // not only on a stack's root.
  if (canGoBack) {
    return (
      <View style={{ flexDirection: "row", alignItems: "center" }}>
        <HeaderBackButton tintColor={tintColor} labelVisible={false} onPress={() => navigation.goBack()} />
        <DrawerHamburger tintColor={tintColor} />
      </View>
    );
  }
  return <DrawerHamburger tintColor={tintColor} />;
}

/** The 🔔 + unread badge (N3.1) — rendered in every stack header (staff and
 *  guardian alike); opens the root-level NotificationCenter. The count comes
 *  from the shared NotificationContext poll. */
function HeaderBell(): React.ReactElement {
  const navigation = useNavigation();
  const colors = useColors();
  const { unreadCount } = useNotifications();
  return (
    <Pressable
      // The route lives on the ROOT stack — navigate bubbles up from any tab.
      onPress={() => (navigation as unknown as { navigate: (name: string) => void }).navigate("NotificationCenter")}
      style={{ paddingHorizontal: 8 }}
      hitSlop={12}
      accessibilityLabel={STR.notifications}
    >
      <View>
        <Text style={{ fontSize: 18 }}>🔔</Text>
        {unreadCount > 0 ? (
          <View
            style={{
              position: "absolute",
              top: -4,
              // -8, not -10: the Pressable's 8px padding then absorbs the badge, so a
              // two-digit count cannot bleed past the bell into 👤 or the title.
              right: -8,
              backgroundColor: colors.error,
              borderRadius: 9,
              minWidth: 18,
              height: 18,
              alignItems: "center",
              justifyContent: "center",
              paddingHorizontal: 3,
            }}
          >
            <Text style={{ color: colors.onPrimary, fontSize: 11, fontWeight: "700" }}>
              {unreadCount > 99 ? bnNum("99+") : bnNum(unreadCount)}
            </Text>
          </View>
        ) : null}
      </View>
    </Pressable>
  );
}

/**
 * 👤 account menu (EximusEdu-style top-right dropdown) — consolidates the user's
 * name, the language toggle, "Report a problem" (MON-3), and Logout into one
 * popover, so the header reads like the system everyone knows. The 🔔 bell stays
 * separate (HeaderBell). Built with a transparent Modal — no menu dependency, and
 * it overlays the native header on every platform. Palette is unchanged (D-#258).
 */
function AvatarMenu(): React.ReactElement {
  const [open, setOpen] = React.useState(false);
  const { user, logout, isImpersonating, can } = useAuth();
  const { lang, toggle } = useLanguage();
  const navigation = useNavigation();
  const colors = useColors();
  const name = user?.name ?? "";
  const close = () => setOpen(false);

  const MenuRow = ({
    icon,
    label,
    onPress,
    danger,
  }: {
    icon: string;
    label: string;
    onPress: () => void;
    danger?: boolean;
  }): React.ReactElement => (
    <Pressable
      onPress={() => {
        close();
        onPress();
      }}
      accessibilityRole="button"
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: space(3),
        minHeight: 48,
        paddingVertical: space(2),
        paddingHorizontal: space(4),
      }}
    >
      <Text style={{ fontSize: 18 }}>{icon}</Text>
      <Text style={{ flexShrink: 1, ...typeScale.button, color: danger ? colors.error : colors.textPrimary }}>{label}</Text>
    </Pressable>
  );

  return (
    <>
      <Pressable
        onPress={() => setOpen(true)}
        style={{ paddingHorizontal: space(2) }}
        hitSlop={12}
        accessibilityLabel={STR.accountMenu}
      >
        <Text style={{ fontSize: 20 }}>👤</Text>
      </Pressable>
      <Modal visible={open} transparent animationType="fade" onRequestClose={close}>
        <Pressable style={{ flex: 1 }} onPress={close}>
          <View
            style={{
              position: "absolute",
              top: 56,
              right: space(2),
              minWidth: 220,
              backgroundColor: colors.surface,
              borderRadius: radius.md,
              borderWidth: 1,
              borderColor: colors.border,
              paddingVertical: space(1),
              elevation: 6,
            }}
          >
            {name ? (
              <View
                style={{
                  paddingVertical: space(2),
                  paddingHorizontal: space(4),
                  borderBottomWidth: 1,
                  borderBottomColor: colors.border,
                }}
              >
                <Text style={{ ...typeScale.bodyStrong, color: colors.textPrimary }} numberOfLines={1}>
                  {name}
                </Text>
              </View>
            ) : null}
            {/* VA-1 (D-#638) — open someone else's account view. Offered on the
                `user:view_as` PERMISSION since D-#639, so a per-user AC-1 grant lights the
                row for a non-Principal; gating it on the role here would have left a
                grantee holding the permission with no way to reach the screen (the
                finance:manage lesson, D-#221). `can` reads the caller's own effective
                permissions, so an added TEACHER/OFFICE template cannot conjure it — no
                template carries it. This is display only: the server re-reads the database
                and re-checks the same permission before minting (G3). Hidden while already
                inside a borrowed session, which the server also refuses (G2, no second hop). */}
            {can("view_as:open") && !isImpersonating ? (
              <View style={{ borderBottomWidth: 1, borderBottomColor: colors.border, paddingBottom: space(1) }}>
                <MenuRow
                  icon="👁"
                  label={STR.viewAsMenu}
                  onPress={() => (navigation as unknown as { navigate: (n: string) => void }).navigate("ViewAs")}
                />
              </View>
            ) : null}
            {/* Row shows the language it switches TO (matches the old toggle's intent). */}
            <MenuRow icon="🌐" label={lang === "bn" ? "English" : "বাংলা"} onPress={toggle} />
            {/* TB-1 (D-#1666): link Telegram to report problems by screenshot + voice. Staff only for now. */}
            {user?.role !== "GUARDIAN" ? (
              <MenuRow
                icon="✈️"
                label={STR.tgMenu}
                onPress={() => (navigation as unknown as { navigate: (n: string) => void }).navigate("TelegramLink")}
              />
            ) : null}
            <MenuRow
              icon="🐞"
              label={STR.reportProblem}
              onPress={() => (navigation as unknown as { navigate: (n: string) => void }).navigate("ReportProblem")}
            />
            <View style={{ height: 1, backgroundColor: colors.border, marginVertical: space(1) }} />
            <MenuRow icon="🚪" label={STR.logout} onPress={() => void logout()} danger />
            {/* Support aid for the self-hosted APK flow: "which version are you on?" */}
            <View style={{ paddingVertical: space(1), paddingHorizontal: space(4) }}>
              <Text style={{ ...typeScale.caption, color: colors.textSecondary }}>
                {STR.appVersion}: {appVersionLabel()}
              </Text>
            </View>
          </View>
        </Pressable>
      </Modal>
    </>
  );
}

function HeaderRight({ screenKey }: { screenKey: string }): React.ReactElement {
  const colors = useColors();
  return (
    <View style={{ flexDirection: "row", alignItems: "center" }}>
      {/* prd-help-centre §2.5: only on screens that have a guide for this person. */}
      <HelpHeaderButton screenKey={screenKey} tintColor={colors.onPrimary} />
      <HeaderBell />
      <AvatarMenu />
    </View>
  );
}

/**
 * Header chrome widths (px) reserved on each side of the title.
 *
 * `@react-navigation/elements` caps the title container at
 * `layout.width - ((leftButton ? 72 : 16) + (rightButton ? 72 : 16) + insets)` — a
 * HARD-CODED 72 per side. This app's header is wider than that on BOTH sides: back +
 * ☰ on the left (HeaderLeft), and 🔔 (whose unread badge is absolutely positioned
 * past its own box) + 👤 on the right. Emoji also lay out wider than their nominal
 * font size. So a long Bangla title — e.g. "মাসিক রিপোর্টের বাকি কাজ" — was allowed
 * to grow under the bell instead of ellipsising before it (owner report 2026-08-03).
 *
 * native-stack v6 does not forward `headerTitleContainerStyle`, so the container cap
 * cannot be corrected from options; HeaderTitle below bounds the TEXT instead, which
 * it can do because a child may be narrower than its container.
 */
const HEADER_LEFT_RESERVED = 92;
// 104, not 96: at 96 the measured ellipsis landed EXACTLY on the bell's left edge
// (title.right === bell.x at a 390px viewport) — correct, but reading as if the two
// touch. The extra 8px is the gap.
const HEADER_RIGHT_RESERVED = 104;
/** Never collapse the title to nothing on a very narrow viewport. */
const HEADER_TITLE_MIN = 72;

/**
 * The stack header title: ellipsised inside the space the chrome actually leaves.
 *
 * `maxFontSizeMultiplier` because the reserve above is a WIDTH: on a phone set to a
 * large system font the title grew ~30% wider and ate the whole budget, so titles that
 * fit on a default device ellipsised after three words on the owner's. Chrome caps its
 * scaling (body text does not) — the title stays legible AND stays inside its lane.
 */
function HeaderTitle({
  children,
  tintColor,
  screenKey,
}: {
  children?: string;
  tintColor?: string;
  screenKey: string;
}): React.ReactElement {
  const { width } = useWindowDimensions();
  // The header ? (when this screen has a guide) takes room from the title's lane.
  const helpReserve = useScreenGuides(screenKey).length > 0 ? HELP_BUTTON_WIDTH : 0;
  return (
    <Text
      numberOfLines={1}
      ellipsizeMode="tail"
      maxFontSizeMultiplier={1.2}
      style={{
        color: tintColor,
        fontFamily: fonts.bold,
        fontSize: 18,
        maxWidth: Math.max(HEADER_TITLE_MIN, width - HEADER_LEFT_RESERVED - HEADER_RIGHT_RESERVED - helpReserve),
      }}
    >
      {children}
    </Text>
  );
}

/** Stack header/content styling from the active token set (light + dark). The
 *  shared headerLeft gives every stack root the ☰ drawer toggle and every pushed
 *  screen the native back button (see HeaderLeft) — one place, no per-screen edit. */
function useStackOptions() {
  const colors = useColors();
  // A function of the screen (not a plain object) so the header ? knows which screen it
  // is on: `<Tab>/<Screen>`, the address a help guide's `screens` list uses (D-#968).
  // The tab is the drawer route whose stack this is; it never changes for a stack.
  return ({ route, navigation }: { route: { name: string }; navigation: { getParent: () => unknown } }) => {
    const parent = navigation.getParent() as { getState: () => { index: number; routes: Array<{ name: string }> } } | undefined;
    const state = parent?.getState();
    const key = screenKey(state?.routes[state.index]?.name, route.name);
    return stackOptionsFor(colors, key);
  };
}

function stackOptionsFor(colors: ReturnType<typeof useColors>, key: string) {
  return {
    headerStyle: { backgroundColor: colors.primary },
    headerTintColor: colors.onPrimary,
    headerTitleStyle: { fontFamily: fonts.bold },
    contentStyle: { backgroundColor: colors.bg },
    // D-#470: native-stack draws its OWN back arrow on Android IN ADDITION to a custom
    // headerLeft, so a pushed screen showed "← ← ☰" (owner screenshot, 2026-08-09).
    // Web never rendered the native one, which is why it hid until the OTA carried the
    // current header to Android. HeaderLeft already draws the back arrow it wants.
    headerBackVisible: false,
    headerLeft: (props: { canGoBack?: boolean; tintColor?: string }) => (
      <HeaderLeft canGoBack={props.canGoBack} tintColor={props.tintColor} />
    ),
    headerTitle: (props: { children?: string; tintColor?: string }) => (
      <HeaderTitle tintColor={props.tintColor ?? colors.onPrimary} screenKey={key}>
        {props.children}
      </HeaderTitle>
    ),
    headerRight: () => <HeaderRight screenKey={key} />,
  } as const;
}

// --- Stacks ----------------------------------------------------------------

// Staff landing dashboard (UX-4, D-#265) — registered FIRST in the drawer so a
// staff login opens on Today; guardians keep their own Home (gpToday) unchanged.
const HomeStack = createNativeStackNavigator<HomeStackParamList>();
function HomeNavigator(): React.ReactElement {
  const stackOptions = useStackOptions();
  // D-#316: Principal/Office land on the card dashboard; teachers keep TodayScreen.
  // PM (F-28): the dashboard's own action — template-aware, like the server's gate.
  const { can } = useAuth();
  const adminDash = can("admin_dashboard:view");
  return (
    <HomeStack.Navigator screenOptions={stackOptions}>
      <HomeStack.Screen
        name="Today"
        component={adminDash ? AdminTodayScreen : TodayScreen}
        options={{ title: STR.drawerItemToday }}
      />
      {/* D-#710: where the 10:30 digest lands a TEACHER the Principal added to it.
          Second, never first — Today must stay the initial route. */}
      <HomeStack.Screen name="WorkClaimQueue" component={WorkClaimQueueScreen} options={{ title: STR.wcQueueTitle }} />
      {/* MC-3 (D-#752): opened from the two Today meeting cards. Param-requiring, so
          never first (the RN initial-route trap) — Today stays the initial route. */}
      <HomeStack.Screen name="MeetingSubjectNote" component={MeetingSubjectNoteScreen} options={{ title: STR.mcTodayNotesTitle }} />
      <HomeStack.Screen
        name="MeetingSummaryWrite"
        component={MeetingSummaryWriteScreen}
        options={({ route }) => ({ title: route.params.studentName || STR.mcSummaryCardTitle })}
      />
      {/* D-#850: the comment guideline — from the write screens and the daily reminder. */}
      <HomeStack.Screen name="MeetingCommentGuide" component={MeetingCommentGuideScreen} options={{ title: STR.mcGuideTitle }} />
      <HomeStack.Screen name="MyPopups" component={MyPopupsScreen} options={{ title: STR.ppMineTitle }} />
      {/* Student support profile (D-#1546–#1566): never first — Today stays the initial route. */}
      <HomeStack.Screen name="SupportHome" component={SupportHomeScreen} options={{ title: STR.supTitle }} />
      <HomeStack.Screen name="SupportCard" component={SupportCardScreen} options={{ title: STR.supCardTitle }} />
      <HomeStack.Screen name="SupportReportForm" component={SupportReportFormScreen} options={{ title: STR.supReportTitle }} />
      <HomeStack.Screen name="MySupportReports" component={MySupportReportsScreen} options={{ title: STR.supMyReports }} />
      <HomeStack.Screen name="SupportQueue" component={SupportQueueScreen} options={{ title: STR.supQueueTitle }} />
      <HomeStack.Screen name="SupportReview" component={SupportReviewScreen} options={{ title: STR.supReviewTitle }} />
      <HomeStack.Screen name="SupportBatch" component={SupportBatchScreen} options={{ title: STR.supBatchTitle }} />
      <HomeStack.Screen name="SafeguardingReferrals" component={SafeguardingReferralsScreen} options={{ title: STR.supRefTitle }} />
    </HomeStack.Navigator>
  );
}

// Teacher-first Class Notes (UX-8, D-#266): the routine answers class/subject —
// the caller's own periods only. DailyNote (Routine tab) stays the admin/cover path.
const ClassNotesStack = createNativeStackNavigator<ClassNotesStackParamList>();
function ClassNotesNavigator(): React.ReactElement {
  const stackOptions = useStackOptions();
  return (
    <ClassNotesStack.Navigator screenOptions={stackOptions}>
      <ClassNotesStack.Screen name="MyClassNotes" component={MyClassNotesScreen} options={{ title: STR.drawerItemClassNotes }} />
      <ClassNotesStack.Screen name="AllClassNotes" component={AllClassNotesScreen} options={{ title: STR.cnAllNotesTitle }} />
      <ClassNotesStack.Screen name="LessonProgress" component={LessonProgressScreen} options={{ title: STR.lpNavTitle }} />
      <ClassNotesStack.Screen name="LessonTracker" component={LessonTrackerScreen} options={{ title: STR.lpNavTitle }} />
      <ClassNotesStack.Screen name="StudentProfile" component={StudentProfileScreen} options={{ title: STR.spTitle }} />
      {/* AL-11 (D-#1675): the Office's term target dates. */}
      <ClassNotesStack.Screen name="SyllabusTargets" component={SyllabusTargetsScreen} options={{ title: STR.ltNavTitle }} />
    </ClassNotesStack.Navigator>
  );
}

/** Print queue (PQ-3/PQ-4, D-#281) — teachers file requests (tracker:write), the
 *  Office works the queue (roster:manage). One tab, role-aware inside. */
const PrintStack = createNativeStackNavigator<PrintStackParamList>();
function PrintNavigator(): React.ReactElement {
  const stackOptions = useStackOptions();
  return (
    <PrintStack.Navigator screenOptions={stackOptions}>
      <PrintStack.Screen name="PrintHome" component={PrintHomeScreen} options={{ title: STR.prQueueTitle }} />
      <PrintStack.Screen name="NewPrintRequest" component={NewPrintRequestScreen} options={{ title: STR.prNew }} />
      <PrintStack.Screen name="PrintHistory" component={PrintHistoryScreen} options={{ title: STR.prHistory }} />
      <PrintStack.Screen name="WorksheetGenerate" component={WorksheetGenerateScreen} options={{ title: STR.wsTitle }} />
      <PrintStack.Screen name="PictureBank" component={PictureBankScreen} options={{ title: STR.wsBank }} />
      <PrintStack.Screen name="WorksheetPlan" component={WorksheetPlanScreen} options={{ title: STR.wsPlan }} />
    </PrintStack.Navigator>
  );
}

// Work board (WB-1..WB-3, D-#701): my board + task detail/form for every staff login;
// assigned-by-me, the load grid and someone else's board re-gate on tasks:assign server-side.
const WorkBoardStack = createNativeStackNavigator<WorkBoardStackParamList>();
function WorkBoardNavigator(): React.ReactElement {
  const stackOptions = useStackOptions();
  return (
    <WorkBoardStack.Navigator screenOptions={stackOptions}>
      <WorkBoardStack.Screen name="WorkBoard" component={WorkBoardScreen} options={{ title: STR.wbMyBoard }} />
      <WorkBoardStack.Screen name="TaskDetail" component={TaskDetailScreen} options={{ title: STR.wbTaskDetail }} />
      <WorkBoardStack.Screen name="TaskForm" component={TaskFormScreen} options={{ title: STR.wbNewTask }} />
      <WorkBoardStack.Screen name="VoiceTask" component={VoiceTaskScreen} options={{ title: STR.vtOpen }} />
      <WorkBoardStack.Screen name="AssignedByMe" component={AssignedByMeScreen} options={{ title: STR.wbAssignedByMe }} />
      <WorkBoardStack.Screen name="LoadGrid" component={LoadGridScreen} options={{ title: STR.wbLoad }} />
      <WorkBoardStack.Screen name="TaskTemplates" component={TaskTemplatesScreen} options={{ title: STR.wbTemplates }} />
    </WorkBoardStack.Navigator>
  );
}

const ContentStack = createNativeStackNavigator<ContentStackParamList>();
function ContentNavigator(): React.ReactElement {
  const stackOptions = useStackOptions();
  return (
    <ContentStack.Navigator screenOptions={stackOptions}>
      <ContentStack.Screen name="ContentTree" component={ContentTreeScreen} options={{ title: STR.contentTreeTitle }} />
      <ContentStack.Screen name="PlanView" component={PlanViewScreen} options={{ title: STR.planTitle }} />
    </ContentStack.Navigator>
  );
}

const QuestionsStack = createNativeStackNavigator<QuestionsStackParamList>();
function QuestionsNavigator(): React.ReactElement {
  const stackOptions = useStackOptions();
  return (
    <QuestionsStack.Navigator screenOptions={stackOptions}>
      <QuestionsStack.Screen name="QuestionBank" component={QuestionBankScreen} options={{ title: STR.questionBank }} />
      <QuestionsStack.Screen name="QuestionPreview" component={QuestionPreviewScreen} options={{ title: STR.preview }} />
      <QuestionsStack.Screen name="Basket" component={BasketScreen} options={{ title: STR.basket }} />
      <QuestionsStack.Screen name="SectionPicker" component={SectionPickerScreen} options={{ title: STR.pickSection }} />
    </QuestionsStack.Navigator>
  );
}

const SetsStack = createNativeStackNavigator<SetsStackParamList>();
function SetsNavigator(): React.ReactElement {
  const stackOptions = useStackOptions();
  return (
    <SetsStack.Navigator screenOptions={stackOptions}>
      <SetsStack.Screen name="SetList" component={SetListScreen} options={{ title: STR.setList }} />
      <SetsStack.Screen name="SetDetail" component={SetDetailScreen} options={{ title: STR.setDetail }} />
      <SetsStack.Screen name="AssembleSet" component={AssembleSetScreen} options={{ title: STR.assemble }} />
      <SetsStack.Screen name="SectionPicker" component={SectionPickerScreen} options={{ title: STR.pickSection }} />
    </SetsStack.Navigator>
  );
}

const TrackersStack = createNativeStackNavigator<TrackersStackParamList>();
function TrackersNavigator(): React.ReactElement {
  const stackOptions = useStackOptions();
  return (
    <TrackersStack.Navigator screenOptions={stackOptions}>
      <TrackersStack.Screen name="TrackerList" component={TrackerListScreen} options={{ title: STR.trackerList }} />
      <TrackersStack.Screen name="OpenTracker" component={OpenTrackerScreen} options={{ title: STR.openTracker }} />
      <TrackersStack.Screen name="TrackerEntry" component={TrackerEntryScreen} options={{ title: STR.trackerEntry }} />
      <TrackersStack.Screen name="TrackerSummary" component={TrackerSummaryScreen} options={{ title: STR.trackerSummary }} />
      <TrackersStack.Screen name="WaLink" component={WaLinkScreen} options={{ title: STR.sendReminder }} />
      <TrackersStack.Screen name="SectionPicker" component={SectionPickerScreen} options={{ title: STR.pickSection }} />
    </TrackersStack.Navigator>
  );
}

const HomeworkStack = createNativeStackNavigator<HomeworkStackParamList>();

function HomeworkNavigator(): React.ReactElement {
  const stackOptions = useStackOptions();
  return (
    <HomeworkStack.Navigator screenOptions={stackOptions}>
      <HomeworkStack.Screen name="HomeworkHome" component={HomeworkHomeScreen} options={{ title: STR.tabHomework }} />
      <HomeworkStack.Screen name="DeclareHomework" component={DeclareHomeworkScreen} options={{ title: STR.hwDeclareTitle }} />
      <HomeworkStack.Screen name="HomeworkReconcile" component={HomeworkReconcileScreen} options={{ title: STR.hwReconcileTitle }} />
      <HomeworkStack.Screen name="HomeworkWorkspace" component={HomeworkWorkspaceScreen} options={{ title: STR.hwWorkspaceTitle }} />
      <HomeworkStack.Screen name="HomeworkMarksGrid" component={HomeworkMarksGridScreen} options={{ title: STR.al5GridFreeTitle }} />
      <HomeworkStack.Screen name="HomeworkRollups" component={HomeworkRollupsScreen} options={{ title: STR.hwRollupsTitle }} />
      <HomeworkStack.Screen name="SectionPicker" component={SectionPickerScreen} options={{ title: STR.pickSection }} />
      <HomeworkStack.Screen name="StudentProfile" component={StudentProfileScreen} options={{ title: STR.spTitle }} />
    </HomeworkStack.Navigator>
  );
}

const AssignmentStack = createNativeStackNavigator<AssignmentStackParamList>();

function AssignmentNavigator(): React.ReactElement {
  const stackOptions = useStackOptions();
  return (
    <AssignmentStack.Navigator screenOptions={stackOptions}>
      <AssignmentStack.Screen name="AssignmentHome" component={AssignmentHomeScreen} options={{ title: STR.tabAssignment }} />
      <AssignmentStack.Screen name="AssignmentSchedule" component={AssignmentScheduleScreen} options={{ title: STR.asScheduleTitle }} />
      <AssignmentStack.Screen name="AssignmentHandout" component={AssignmentHandoutScreen} options={{ title: STR.hoBoardTitle }} />
      <AssignmentStack.Screen name="DeliverAssignment" component={DeliverAssignmentScreen} options={{ title: STR.asDeliverTitle }} />
      <AssignmentStack.Screen name="AssignmentWorkspace" component={AssignmentWorkspaceScreen} options={{ title: STR.asWorkspaceTitle }} />
      <AssignmentStack.Screen name="AssignmentReconcile" component={AssignmentReconcileScreen} options={{ title: STR.asReconcileTitle }} />
      <AssignmentStack.Screen name="AssignmentChase" component={AssignmentChaseScreen} options={{ title: STR.asChaseTitle }} />
      <AssignmentStack.Screen name="MarkEscalationList" component={MarkEscalationListScreen} options={{ title: STR.mesTitle }} />
      <AssignmentStack.Screen name="AssignmentRollups" component={AssignmentRollupsScreen} options={{ title: STR.asRollupsTitle }} />
      <AssignmentStack.Screen name="AssignmentGift" component={AssignmentGiftScreen} options={{ title: STR.agTitle }} />
      <AssignmentStack.Screen name="StudentProfile" component={StudentProfileScreen} options={{ title: STR.spTitle }} />
    </AssignmentStack.Navigator>
  );
}

const ReviewStack = createNativeStackNavigator<ReviewStackParamList>();
function ReviewNavigator(): React.ReactElement {
  const stackOptions = useStackOptions();
  return (
    <ReviewStack.Navigator screenOptions={stackOptions}>
      <ReviewStack.Screen name="ReviewHome" component={ReviewHomeScreen} options={{ title: STR.tabReview }} />
      <ReviewStack.Screen name="ReviewSubmit" component={ReviewSubmitScreen} options={{ title: STR.submitReview }} />
      <ReviewStack.Screen name="ReviewThread" component={ReviewThreadScreen} options={{ title: STR.reviewThread }} />
      <ReviewStack.Screen name="AssignReviews" component={AssignReviewsScreen} options={{ title: STR.rvAssignTitle }} />
      <ReviewStack.Screen name="PlanReviewBoard" component={PlanReviewBoardScreen} options={{ title: STR.prbTitle }} />
      {/* Question review & publish (QR-4, D-#508). All after ReviewHome — the first screen
          registered becomes the stack's initial route, and a param-taking screen there
          crashes the whole tab. */}
      <ReviewStack.Screen
        name="QuestionReviewQueue"
        component={QuestionReviewQueueScreen}
        options={{ title: STR.qrQueueTitle }}
      />
      <ReviewStack.Screen
        name="AssignQuestions"
        component={AssignQuestionsScreen}
        options={{ title: STR.qrAssignTitle }}
      />
      <ReviewStack.Screen
        name="PublishQuestions"
        component={PublishQuestionsScreen}
        options={{ title: STR.qrPublishTitle }}
      />
      <ReviewStack.Screen
        name="QuestionReviewThread"
        component={QuestionReviewThreadScreen}
        options={{ title: STR.reviewThread }}
      />
      {/* Reviewer progress (QR-5, D-#537) — also after ReviewHome, same reason. */}
      <ReviewStack.Screen
        name="QuestionReviewProgress"
        component={QuestionReviewProgressScreen}
        options={{ title: STR.qpTitle }}
      />
      <ReviewStack.Screen
        name="QuestionReviewerRounds"
        component={QuestionReviewerRoundsScreen}
        options={{ title: STR.qpTitle }}
      />
      {/* Review supervision (RS-4) - after ReviewHome, same initial-route rule. */}
      <ReviewStack.Screen name="ReviewSupervision" component={ReviewSupervisionScreen} options={{ title: STR.rspHeader }} />
      {/* Reviewer hub (H-1) - after ReviewHome, same initial-route rule. */}
      <ReviewStack.Screen name="ReviewHub" component={ReviewHubScreen} options={{ title: STR.rhTitle }} />
      <ReviewStack.Screen name="ReviewStats" component={ReviewStatsScreen} options={{ title: STR.rvsTitle }} />
      <ReviewStack.Screen name="ReviewChapter" component={ReviewChapterScreen} options={{ title: STR.rpChapterHeader }} />
      <ReviewStack.Screen name="ReviewCoverage" component={ReviewCoverageScreen} options={{ title: STR.rcvHeader }} />
      <ReviewStack.Screen name="ReviewSelfServe" component={ReviewSelfServeScreen} options={{ title: STR.rssHeader }} />
      <ReviewStack.Screen name="ReviewSupervisionReviewer" component={ReviewSupervisionReviewerScreen} options={{ title: STR.rspReviewerHeader }} />
    </ReviewStack.Navigator>
  );
}

const RoutineStack = createNativeStackNavigator<RoutineStackParamList>();
function RoutineNavigator(): React.ReactElement {
  const stackOptions = useStackOptions();
  return (
    <RoutineStack.Navigator screenOptions={stackOptions}>
      <RoutineStack.Screen name="RoutineHome" component={RoutineHomeScreen} options={{ title: STR.routineTitle }} />
      <RoutineStack.Screen name="MyRoutine" component={MyRoutineScreen} options={{ title: STR.myRoutineTitle }} />
      <RoutineStack.Screen name="RoutineVersions" component={RoutineVersionsScreen} options={{ title: STR.rvTitle }} />
      <RoutineStack.Screen name="RoutineVersionDetail" component={RoutineVersionDetailScreen} options={{ title: STR.rvTitle }} />
      <RoutineStack.Screen name="TeacherClassLoadDetail" component={TeacherClassLoadDetailScreen} options={{ title: STR.clMyLoad }} />
      <RoutineStack.Screen name="RoutineMaster" component={RoutineMasterScreen} options={{ title: STR.rtMasterTitle }} />
      <RoutineStack.Screen name="LiveClassBoard" component={LiveClassBoardScreen} options={{ title: STR.lcbBoardTitle }} />
      <RoutineStack.Screen name="GroupRoutine" component={GroupRoutineScreen} options={{ title: STR.groupRoutineTitle }} />
      <RoutineStack.Screen name="RoutineEditor" component={RoutineEditorScreen} options={{ title: STR.editRoutineTitle }} />
      <RoutineStack.Screen name="CoverManage" component={CoverManageScreen} options={{ title: STR.coverManageTitle }} />
      <RoutineStack.Screen name="DailyNote" component={DailyNoteScreen} options={{ title: STR.dailyNoteTitle }} />
      <RoutineStack.Screen name="ClassNoteReport" component={ClassNoteReportScreen} options={{ title: STR.rtNoteReportTitle }} />
      <RoutineStack.Screen name="ClassNotesAdmin" component={ClassNotesAdminScreen} options={{ title: STR.cnClassNotesAdmin }} />
      <RoutineStack.Screen name="BellSchedule" component={BellScheduleScreen} options={{ title: STR.bellScheduleTitle }} />
      <RoutineStack.Screen name="Holidays" component={HolidaysScreen} options={{ title: STR.hxTitle }} />
      <RoutineStack.Screen name="AcademicPauses" component={AcademicPausesScreen} options={{ title: STR.apTitle }} />
      <RoutineStack.Screen name="SectionPicker" component={SectionPickerScreen} options={{ title: STR.pickSection }} />
    </RoutineStack.Navigator>
  );
}

const AttendanceStack = createNativeStackNavigator<AttendanceStackParamList>();
function AttendanceNavigator(): React.ReactElement {
  const stackOptions = useStackOptions();
  return (
    <AttendanceStack.Navigator screenOptions={stackOptions}>
      <AttendanceStack.Screen name="AttendanceHome" component={AttendanceHomeScreen} options={{ title: STR.tabAttendance }} />
      <AttendanceStack.Screen name="MarkAttendance" component={MarkAttendanceScreen} options={{ title: STR.attMarkTitle }} />
      <AttendanceStack.Screen name="AttendanceAdmin" component={AttendanceAdminScreen} options={{ title: STR.attAdminTitle }} />
      <AttendanceStack.Screen name="TeacherAttendanceImport" component={TeacherAttendanceImportScreen} options={{ title: STR.attUploadTitle }} />
      <AttendanceStack.Screen name="AttendanceReport" component={AttendanceReportScreen} options={{ title: STR.attReportTitle }} />
      <AttendanceStack.Screen name="SectionAttendance" component={SectionAttendanceScreen} options={{ title: STR.attMySectionsToday }} />
      <AttendanceStack.Screen name="AssignMarker" component={AssignMarkerScreen} options={{ title: STR.attAssignMarkerTitle }} />
      <AttendanceStack.Screen name="SectionPicker" component={SectionPickerScreen} options={{ title: STR.pickSection }} />
      <AttendanceStack.Screen name="StudentProfile" component={StudentProfileScreen} options={{ title: STR.spTitle }} />
    </AttendanceStack.Navigator>
  );
}

const LibraryStack = createNativeStackNavigator<LibraryStackParamList>();
function LibraryNavigator(): React.ReactElement {
  const stackOptions = useStackOptions();
  return (
    <LibraryStack.Navigator screenOptions={stackOptions}>
      <LibraryStack.Screen name="LibraryHome" component={LibraryHomeScreen} options={{ title: STR.tabLibrary }} />
      <LibraryStack.Screen name="TitleDetail" component={TitleDetailScreen} options={{ title: STR.libTitleDetail }} />
      <LibraryStack.Screen name="LibraryDesk" component={LibraryDeskScreen} options={{ title: STR.libDesk }} />
      <LibraryStack.Screen name="CatalogManage" component={CatalogManageScreen} options={{ title: STR.libCatalogManage }} />
      <LibraryStack.Screen name="LibraryAdmin" component={LibraryAdminScreen} options={{ title: STR.libAdmin }} />
    </LibraryStack.Navigator>
  );
}

const ChatStack = createNativeStackNavigator<ChatStackParamList>();
function ChatNavigator(): React.ReactElement {
  const stackOptions = useStackOptions();
  return (
    <ChatStack.Navigator screenOptions={stackOptions}>
      <ChatStack.Screen name="ChatHome" component={ChatHomeScreen} options={{ title: STR.chatTitle }} />
      <ChatStack.Screen
        name="ChatThread"
        component={ChatThreadScreen}
        options={({ route }) => ({ title: route.params.title || STR.chatThreadTitle })}
      />
      <ChatStack.Screen name="NewChat" component={NewChatScreen} options={{ title: STR.chatNewTitle }} />
      <ChatStack.Screen name="GroupManage" component={GroupManageScreen} options={{ title: STR.chatGroupManageTitle }} />
      <ChatStack.Screen name="ChatOversight" component={ChatOversightScreen} options={{ title: STR.chatOversightTitle }} />
      <ChatStack.Screen
        name="ChatOversightThread"
        component={ChatOversightThreadScreen}
        options={({ route }) => ({ title: route.params.title || STR.chatOversightThreadTitle })}
      />
      <ChatStack.Screen name="GuardianNotice" component={GuardianNoticeScreen} options={{ title: STR.chatNoticeTitle }} />
    </ChatStack.Navigator>
  );
}

const PopupStack = createNativeStackNavigator<PopupStackParamList>();
function PopupNavigator(): React.ReactElement {
  const stackOptions = useStackOptions();
  return (
    <PopupStack.Navigator screenOptions={stackOptions}>
      <PopupStack.Screen name="PopupNoticeList" component={PopupNoticeListScreen} options={{ title: STR.ppTitleNav }} />
      <PopupStack.Screen name="PopupCompose" component={PopupComposeScreen} options={{ title: STR.ppComposeTitle }} />
      <PopupStack.Screen name="PopupReport" component={PopupReportScreen} options={{ title: STR.ppReportTitle }} />
      <PopupStack.Screen name="QuranExamSeen" component={QuranExamSeenScreen} options={{ title: STR.qxSeenTitle }} />
    </PopupStack.Navigator>
  );
}

const VocabStack = createNativeStackNavigator<VocabStackParamList>();
function VocabNavigator(): React.ReactElement {
  const stackOptions = useStackOptions();
  return (
    <VocabStack.Navigator screenOptions={stackOptions}>
      <VocabStack.Screen name="VocabHome" component={VocabHomeScreen} options={{ title: STR.vbHomeTitle }} />
      <VocabStack.Screen name="VocabWordBank" component={VocabWordBankScreen} options={{ title: STR.vbWordBankTitle }} />
      <VocabStack.Screen name="VocabTests" component={VocabTestsScreen} options={{ title: STR.vbTests }} />
      <VocabStack.Screen name="BuildVocabTest" component={BuildVocabTestScreen} options={{ title: STR.vbNewTest }} />
      <VocabStack.Screen
        name="VocabMarkGrid"
        component={VocabMarkGridScreen}
        options={({ route }) => ({ title: route.params.title || STR.vbMarkTitle })}
      />
      <VocabStack.Screen
        name="VocabReport"
        component={VocabReportScreen}
        options={({ route }) => ({ title: route.params.title || STR.vbReportTitle })}
      />
      <VocabStack.Screen
        name="VocabStudentReport"
        component={VocabStudentReportScreen}
        options={({ route }) => ({ title: route.params.studentName || STR.vbStudentReportTitle })}
      />
      <VocabStack.Screen name="VocabClassReport" component={VocabClassReportScreen} options={{ title: STR.vbClassReportTitle }} />
      <VocabStack.Screen
        name="VocabMessages"
        component={VocabMessagesScreen}
        options={({ route }) => ({ title: route.params.title || STR.vbMessages })}
      />
      <VocabStack.Screen name="VocabAssignment" component={VocabAssignmentScreen} options={{ title: STR.vbAssignTitle }} />
    </VocabStack.Navigator>
  );
}

const ExamsStack = createNativeStackNavigator<ExamsStackParamList>();
function ExamsNavigator(): React.ReactElement {
  const stackOptions = useStackOptions();
  return (
    <ExamsStack.Navigator screenOptions={stackOptions}>
      {/* ExamHome takes NO params and MUST stay first — the initial route of a stack
          cannot require params or the tab crashes on mount (RN initial-route trap). */}
      <ExamsStack.Screen name="ExamHome" component={ExamHomeScreen} options={{ title: STR.exHomeTitle }} />
      <ExamsStack.Screen name="ExamStudentResults" component={ExamStudentResultsScreen} options={{ title: STR.srNav }} />
      <ExamsStack.Screen name="ExamChecking" component={ExamCheckingScreen} options={{ title: STR.ecNav }} />
      <ExamsStack.Screen name="ExamCentre" component={ExamCentreScreen} options={{ title: STR.xcNav }} />
      <ExamsStack.Screen name="ExamScriptReceiver" component={ExamScriptReceiverScreen} options={{ title: STR.ecSetReceiver }} />
      <ExamsStack.Screen name="ExamGradeScale" component={ExamGradeScaleScreen} options={{ title: STR.ecSetGrades }} />
      <ExamsStack.Screen name="ExamSeatPlan" component={ExamSeatPlanScreen} options={{ title: STR.espTitle }} />
      <ExamsStack.Screen name="ExamPaperDuties" component={ExamPaperDutiesScreen} options={{ title: STR.epdTitle }} />
      <ExamsStack.Screen name="ExamScriptBatches" component={ExamScriptBatchesScreen} options={{ title: STR.sbtTitle }} />
      <ExamsStack.Screen name="ExamScriptBoard" component={ExamScriptBoardScreen} options={{ title: STR.sbdTitle }} />
      <ExamsStack.Screen name="ExamScriptGroupGive" component={ExamScriptGroupGiveScreen} options={{ title: STR.sbgTitle }} />
      <ExamsStack.Screen name="MyExamScriptBatches" component={MyExamScriptBatchesScreen} options={{ title: STR.sbtMyTitle }} />
      <ExamsStack.Screen name="ExamScriptMarking" component={ExamScriptMarkingScreen} options={{ title: STR.mkTitle }} />
      <ExamsStack.Screen name="ExamScriptCheck" component={ExamScriptCheckScreen} options={{ title: STR.ckTitle }} />
      <ExamsStack.Screen name="ExamCheckDifferences" component={ExamCheckDifferencesScreen} options={{ title: STR.dfTitle }} />
      <ExamsStack.Screen name="ExamScriptScan" component={ExamScriptScanScreen} options={{ title: STR.escTitle }} />
      <ExamsStack.Screen
        name="ExamMarkGrid"
        component={ExamMarkGridScreen}
        options={({ route }) => ({ title: route.params.title || STR.exMarkTitle })}
      />
      <ExamsStack.Screen
        name="ExamRecheck"
        component={ExamRecheckScreen}
        options={({ route }) => ({ title: route.params.title || STR.exRecheckTitle })}
      />
      <ExamsStack.Screen
        name="ExamCustody"
        component={ExamCustodyScreen}
        options={({ route }) => ({ title: route.params.title || STR.exCustodyTitle })}
      />
      <ExamsStack.Screen
        name="ExamReportCard"
        component={ExamReportCardScreen}
        options={({ route }) => ({ title: route.params.title || STR.exReportTitle })}
      />
    </ExamsStack.Navigator>
  );
}

const ClassTestStack = createNativeStackNavigator<ClassTestStackParamList>();
function ClassTestNavigator(): React.ReactElement {
  const stackOptions = useStackOptions();
  return (
    <ClassTestStack.Navigator screenOptions={stackOptions}>
      <ClassTestStack.Screen name="ClassTestHome" component={ClassTestHomeScreen} options={{ title: STR.ctHomeTitle }} />
      <ClassTestStack.Screen name="RequestClassTest" component={RequestClassTestScreen} options={{ title: STR.ctNewRequest }} />
      <ClassTestStack.Screen name="MyCtQuestions" component={MyCtQuestionsScreen} options={{ title: STR.cqMyTitle }} />
      <ClassTestStack.Screen name="CtQuestionRequest" component={CtQuestionRequestScreen} options={{ title: STR.cqFormTitle }} />
      <ClassTestStack.Screen name="CtQuestionQueue" component={CtQuestionQueueScreen} options={{ title: STR.cqQueueTitle }} />
      <ClassTestStack.Screen
        name="ClassTestResults"
        component={ClassTestResultsScreen}
        options={({ route }) => ({ title: route.params.title || STR.ctResultsTitle })}
      />
      <ClassTestStack.Screen
        name="ClassTestResultsView"
        component={ClassTestResultsViewScreen}
        options={({ route }) => ({ title: route.params.title || STR.ctViewResults })}
      />
      <ClassTestStack.Screen
        name="ClassTestPublish"
        component={ClassTestPublishScreen}
        options={({ route }) => ({ title: route.params.title || STR.ctPublishTitle })}
      />
      <ClassTestStack.Screen name="ClassTestDashboard" component={ClassTestDashboardScreen} options={{ title: STR.ctDashboardTitle }} />
      <ClassTestStack.Screen name="ClassTestReports" component={ClassTestReportsScreen} options={{ title: STR.ctReportsTitle }} />
      <ClassTestStack.Screen
        name="ClassTestClassSubject"
        component={ClassTestClassSubjectScreen}
        options={({ route }) => ({ title: route.params.title || STR.ctClassSubjectTitle })}
      />
      <ClassTestStack.Screen
        name="ClassTestStudentProfile"
        component={ClassTestStudentProfileScreen}
        options={({ route }) => ({ title: route.params.studentName || STR.ctStudentProfileTitle })}
      />
      {/* SP-1..SP-4 (D-#734..#738) — student progress board + improvement actions. */}
      <ClassTestStack.Screen name="StudentProgress" component={StudentProgressScreen} options={{ title: STR.impNavTitle }} />
      <ClassTestStack.Screen
        name="StudentProgressStudent"
        component={StudentProgressStudentScreen}
        options={({ route }) => ({ title: route.params.name || STR.impStudentTitle })}
      />
      <ClassTestStack.Screen name="NewImprovementAction" component={NewImprovementActionScreen} options={{ title: STR.impNewTitle }} />
      <ClassTestStack.Screen name="ImprovementAction" component={ImprovementActionScreen} options={{ title: STR.impActionTitle }} />
      <ClassTestStack.Screen name="ImprovementDayTasks" component={ImprovementDayTasksScreen} options={{ title: STR.impDayListTitle }} />
      <ClassTestStack.Screen name="StudentProfile" component={StudentProfileScreen} options={{ title: STR.spTitle }} />
      {/* Answer-script archive (AR-1..AR-4, D-#443–#447) — this stack because its
          audience is exactly this tab's gate (tracker:* teachers + roster:manage). */}
      <ClassTestStack.Screen name="ArchiveHome" component={ArchiveHomeScreen} options={{ title: STR.arHomeTitle }} />
      <ClassTestStack.Screen name="ArchiveFileBundle" component={FileBundleScreen} options={{ title: STR.arFileTitle }} />
      <ClassTestStack.Screen name="ArchiveBundle" component={BundleDetailScreen} options={{ title: STR.arBundleTitle }} />
      <ClassTestStack.Screen name="ArchiveBox" component={StorageBoxScreen} options={{ title: STR.arBoxTitle }} />
      {/* CS-2 (D-#716): scan & tag — needs a testId, so it must never be first here. */}
      <ClassTestStack.Screen
        name="CtScriptUpload"
        component={CtScriptUploadScreen}
        options={({ route }) => ({ title: route.params.title || STR.csUploadTitle })}
      />
      {/* CT-RC: the unusual-mark % thresholds. */}
      <ClassTestStack.Screen name="ClassTestRecheckRules" component={ClassTestRecheckRulesScreen} options={{ title: STR.ctrcRulesTitle }} />
    </ClassTestStack.Navigator>
  );
}

const CommentsStack = createNativeStackNavigator<CommentsStackParamList>();
function CommentsNavigator(): React.ReactElement {
  const stackOptions = useStackOptions();
  return (
    <CommentsStack.Navigator screenOptions={stackOptions}>
      <CommentsStack.Screen name="CommentsHome" component={CommentsHomeScreen} options={{ title: STR.cmHomeTitle }} />
      <CommentsStack.Screen name="SectionComments" component={SectionCommentsScreen} options={{ title: STR.cmDailyComments }} />
      <CommentsStack.Screen name="CommentReview" component={CommentReviewScreen} options={{ title: STR.cmReview }} />
      <CommentsStack.Screen name="CommentUnread" component={CommentUnreadScreen} options={{ title: STR.cmrUnreadTitle }} />
      <CommentsStack.Screen
        name="CommentEntry"
        component={CommentEntryScreen}
        options={({ route }) => ({ title: route.params.studentName || STR.cmEntryTitle })}
      />
      <CommentsStack.Screen name="MeetingsList" component={MeetingsListScreen} options={{ title: STR.cmMeetingsTitle }} />
      <CommentsStack.Screen
        name="MeetingAdmin"
        component={MeetingAdminScreen}
        options={({ route }) => ({ title: route.params.instanceLabel || STR.cmMeetingAdminTitle })}
      />
      <CommentsStack.Screen
        name="MeetingComparison"
        component={MeetingComparisonScreen}
        options={({ route }) => ({ title: route.params.studentName || STR.cmComparisonTitle })}
      />
      {/* MC-4 (D-#752..#756): the meeting's comment chain + the meeting-day brief. */}
      <CommentsStack.Screen
        name="MeetingComments"
        component={MeetingCommentsScreen}
        options={({ route }) => ({ title: `${STR.mcCommentsButton} · ${route.params.instanceLabel}` })}
      />
      <CommentsStack.Screen name="MeetingFinalQueue" component={MeetingFinalQueueScreen} options={{ title: STR.mcFinalQueueTitle }} />
      <CommentsStack.Screen
        name="MeetingFinal"
        component={MeetingFinalScreen}
        options={({ route }) => ({ title: route.params.studentName || STR.mcFinalQueueTitle })}
      />
      <CommentsStack.Screen name="MeetingBrief" component={MeetingBriefScreen} options={{ title: STR.mcBriefTitle }} />
    </CommentsStack.Navigator>
  );
}

const ObservationStack = createNativeStackNavigator<ObservationStackParamList>();
function ObservationNavigator(): React.ReactElement {
  const stackOptions = useStackOptions();
  return (
    <ObservationStack.Navigator screenOptions={stackOptions}>
      <ObservationStack.Screen name="ObservationHome" component={ObservationHomeScreen} options={{ title: STR.obsHomeTitle }} />
      <ObservationStack.Screen name="MyObservations" component={MyObservationsScreen} options={{ title: STR.obsMyObservationsTitle }} />
      <ObservationStack.Screen name="AllObservations" component={AllObservationsScreen} options={{ title: STR.obsAllObservationsTitle }} />
      <ObservationStack.Screen name="UploadObservation" component={UploadObservationScreen} options={{ title: STR.obsUploadTitle }} />
      <ObservationStack.Screen name="ObservationReviewQueue" component={ObservationReviewQueueScreen} options={{ title: STR.obsQueueTitle }} />
      <ObservationStack.Screen name="MyReviewHistory" component={MyReviewHistoryScreen} options={{ title: STR.obsMyReviewsTitle }} />
      <ObservationStack.Screen name="ObservationRota" component={ObservationRotaScreen} options={{ title: STR.obsRotaTitle }} />
      <ObservationStack.Screen
        name="ReviewObservation"
        component={ReviewObservationScreen}
        options={({ route }) => ({ title: route.params.title || STR.obsReviewTitle })}
      />
      <ObservationStack.Screen
        name="ObservationDetail"
        component={ObservationDetailScreen}
        options={({ route }) => ({ title: route.params.title || STR.obsDetailTitle })}
      />
      <ObservationStack.Screen
        name="CompareObservations"
        component={CompareObservationsScreen}
        options={({ route }) => ({ title: route.params.title || STR.obsCompareTitle })}
      />
      <ObservationStack.Screen name="ObservationTrend" component={ObservationTrendScreen} options={{ title: STR.obsTrendTitle }} />
      <ObservationStack.Screen name="ObservationDueList" component={ObservationDueListScreen} options={{ title: STR.obsDueListTitle }} />
      <ObservationStack.Screen name="ReviewerEffectiveness" component={ReviewerEffectivenessScreen} options={{ title: STR.obsReviewerEffTitle }} />
      <ObservationStack.Screen name="ObservationConfig" component={ObservationConfigScreen} options={{ title: STR.obsEscalationTitle }} />
    </ObservationStack.Navigator>
  );
}

const FreeMixingStack = createNativeStackNavigator<FreeMixingStackParamList>();
function FreeMixingNavigator(): React.ReactElement {
  const stackOptions = useStackOptions();
  return (
    <FreeMixingStack.Navigator screenOptions={stackOptions}>
      <FreeMixingStack.Screen name="FreeMixingHome" component={FreeMixingHomeScreen} options={{ title: STR.vrTitle }} />
    </FreeMixingStack.Navigator>
  );
}

const PhonicsStack = createNativeStackNavigator<PhonicsStackParamList>();
function PhonicsNavigator(): React.ReactElement {
  const stackOptions = useStackOptions();
  return (
    <PhonicsStack.Navigator screenOptions={stackOptions}>
      <PhonicsStack.Screen name="PhonicsSounds" component={PhonicsSoundsScreen} options={{ title: STR.phsNav }} />
    </PhonicsStack.Navigator>
  );
}

const SyllabusStack = createNativeStackNavigator<SyllabusStackParamList>();
function SyllabusNavigator(): React.ReactElement {
  const stackOptions = useStackOptions();
  return (
    // SyllabusHome stays FIRST: the first registered screen is the stack's initial
    // route, and a param-requiring screen there crashes the tab at runtime — which
    // neither tsc nor `expo export` catches.
    <SyllabusStack.Navigator screenOptions={stackOptions}>
      <SyllabusStack.Screen
        name="SyllabusHome"
        component={SyllabusHomeScreen}
        options={{ title: STR.syTitle }}
      />
      <SyllabusStack.Screen
        name="SyllabusDetail"
        component={SyllabusDetailScreen}
        options={({ route }) => ({ title: route.params.title || STR.syTitle })}
      />
      <SyllabusStack.Screen
        name="SyllabusEntry"
        component={SyllabusEntryScreen}
        options={{ title: STR.syEntry }}
      />
      <SyllabusStack.Screen
        name="SyllabusEditor"
        component={SyllabusEditorScreen}
        options={({ route }) => ({ title: route.params.title || STR.syEntry })}
      />
      <SyllabusStack.Screen
        name="SyllabusApprovals"
        component={SyllabusApprovalsScreen}
        options={{ title: STR.syApprovals }}
      />
      <SyllabusStack.Screen
        name="SyllabusClassNote"
        component={SyllabusClassNoteScreen}
        options={({ route }) => ({ title: route.params.title || STR.syClassNote })}
      />
      <SyllabusStack.Screen
        name="SyllabusExams"
        component={SyllabusExamsScreen}
        options={{ title: STR.syExamManage }}
      />
      <SyllabusStack.Screen name="ExamRoutine" component={ExamRoutineScreen} options={{ title: STR.exrNav }} />
      <SyllabusStack.Screen name="ExamRoutineEdit" component={ExamRoutineEditScreen} options={{ title: STR.exrEdit }} />
      <SyllabusStack.Screen name="ExamDutyRoster" component={ExamDutyRosterScreen} options={{ title: STR.edNav }} />
      <SyllabusStack.Screen name="MyExamDuty" component={MyExamDutyScreen} options={{ title: STR.edMyNav }} />
    </SyllabusStack.Navigator>
  );
}

const ScholarshipStack = createNativeStackNavigator<ScholarshipStackParamList>();
function ScholarshipNavigator(): React.ReactElement {
  const stackOptions = useStackOptions();
  return (
    // ScholarshipHome stays FIRST: the first registered screen is the stack's initial
    // route, and every other screen here requires params — a param-requiring screen in
    // that position crashes the tab at runtime, which neither tsc nor `expo export`
    // catches (the recorded RN trap).
    <ScholarshipStack.Navigator screenOptions={stackOptions}>
      <ScholarshipStack.Screen
        name="ScholarshipHome"
        component={ScholarshipHomeScreen}
        options={{ title: STR.scTitle }}
      />
      <ScholarshipStack.Screen
        name="ScholarshipDeclare"
        component={ScholarshipDeclareScreen}
        options={{ title: STR.scDeclare }}
      />
      <ScholarshipStack.Screen
        name="ScholarshipMarks"
        component={ScholarshipMarksScreen}
        options={({ route }) => ({ title: route.params.title || STR.scMarks })}
      />
      <ScholarshipStack.Screen
        name="ScholarshipStudent"
        component={ScholarshipStudentScreen}
        options={({ route }) => ({ title: route.params.name || STR.scAnalysis })}
      />
      <ScholarshipStack.Screen
        name="ScholarshipClass"
        component={ScholarshipClassScreen}
        options={{ title: STR.scClassAnalysis }}
      />
      <ScholarshipStack.Screen
        name="ScholarshipCandidates"
        component={ScholarshipCandidatesScreen}
        options={{ title: STR.scCandidates }}
      />
      <ScholarshipStack.Screen
        name="ScholarshipTopics"
        component={ScholarshipTopicsScreen}
        options={{ title: STR.scTopics }}
      />
    </ScholarshipStack.Navigator>
  );
}

const StaffCourseStack = createNativeStackNavigator<StaffCourseStackParamList>();
function StaffCourseNavigator(): React.ReactElement {
  const stackOptions = useStackOptions();
  return (
    // StaffCourseHome stays FIRST — the only param-free screen (the RN initial-route trap).
    <StaffCourseStack.Navigator screenOptions={stackOptions}>
      <StaffCourseStack.Screen name="StaffCourseHome" component={StaffCourseHomeScreen} options={{ title: STR.pcNavTitle }} />
      <StaffCourseStack.Screen
        name="StaffCourseChapter"
        component={StaffCourseChapterScreen}
        options={{ title: STR.pcChapter }}
      />
    </StaffCourseStack.Navigator>
  );
}

const MasteryStack = createNativeStackNavigator<MasteryStackParamList>();
function MasteryNavigator(): React.ReactElement {
  const stackOptions = useStackOptions();
  return (
    // MasteryHome stays FIRST — the only param-free screen (the RN initial-route trap).
    <MasteryStack.Navigator screenOptions={stackOptions}>
      <MasteryStack.Screen name="MasteryHome" component={MasteryHomeScreen} options={{ title: STR.msCatalogueHome }} />
      <MasteryStack.Screen name="MasteryCatalogue" component={MasteryCatalogueScreen} options={{ title: STR.msOutcomes }} />
      <MasteryStack.Screen name="MasteryMarks" component={MasteryMarksScreen} options={{ title: STR.msMarks }} />
      <MasteryStack.Screen name="MasteryImport" component={MasteryImportScreen} options={{ title: STR.msImport }} />
      <MasteryStack.Screen name="MasteryTags" component={MasteryTagsScreen} options={{ title: STR.msTags }} />
      <MasteryStack.Screen name="MasteryPolicy" component={MasteryPolicyScreen} options={{ title: STR.msPolicy }} />
      <MasteryStack.Screen name="MasteryWork" component={MasteryWorkHomeScreen} options={{ title: STR.msWork }} />
      <MasteryStack.Screen name="MasteryNewPaper" component={MasteryNewPaperScreen} options={{ title: STR.msNewSheet }} />
      <MasteryStack.Screen name="MasteryExtraHomework" component={MasteryExtraHomeworkScreen} options={{ title: STR.msExtraTitle }} />
      <MasteryStack.Screen name="MasteryEntry" component={MasteryEntryScreen} options={{ title: STR.msEntry }} />
      <MasteryStack.Screen name="HomeworkMarksGrid" component={HomeworkMarksGridScreen} options={{ title: STR.al5GridTitle }} />
      <MasteryStack.Screen name="MasteryHeatmap" component={MasteryHeatmapScreen} options={{ title: STR.msHeatmap }} />
      <MasteryStack.Screen name="MasteryStudent" component={MasteryStudentScreen} options={{ title: STR.msStudent }} />
      <MasteryStack.Screen name="MasteryOutcomeTrail" component={MasteryOutcomeTrailScreen} options={{ title: STR.msTrail }} />
      <MasteryStack.Screen name="MasteryQuality" component={MasteryQualityScreen} options={{ title: STR.msQuality }} />
      <MasteryStack.Screen name="MasteryAssignment" component={MasteryAssignmentScreen} options={{ title: STR.msAssignment }} />
      <MasteryStack.Screen name="MasteryAssignmentSheet" component={MasteryAssignmentSheetScreen} options={{ title: STR.msAsSheet }} />
      <MasteryStack.Screen name="AssignmentWeekReview" component={AssignmentWeekReviewScreen} options={{ title: STR.al8WeekTitle }} />
      <MasteryStack.Screen name="AssignmentDraftReview" component={AssignmentDraftReviewScreen} options={{ title: STR.al8DraftTitle }} />
      <MasteryStack.Screen name="AssignmentOfficeWeeks" component={AssignmentOfficeWeeksScreen} options={{ title: STR.al8OfficeTitle }} />
      <MasteryStack.Screen name="MasteryLeader" component={MasteryActionsScreen} options={{ title: STR.msLeader }} />
      <MasteryStack.Screen name="MasteryActions" component={MasteryActionsScreen} options={{ title: STR.msActions }} />
      <MasteryStack.Screen name="MasteryAction" component={MasteryActionScreen} options={{ title: STR.msAction }} />
      <MasteryStack.Screen name="MasteryReviews" component={MasteryReviewsScreen} options={{ title: STR.msRvNav }} />
      <MasteryStack.Screen name="MasteryReview" component={MasteryReviewScreen} options={{ title: STR.msRvNav }} />
      <MasteryStack.Screen name="MasteryReviewRow" component={MasteryReviewRowScreen} options={{ title: STR.msRvDetails }} />
      <MasteryStack.Screen name="MasteryReviewLock" component={MasteryReviewLockScreen} options={{ title: STR.msRvLock }} />
      <MasteryStack.Screen name="MasteryBankCoverage" component={MasteryBankCoverageScreen} options={{ title: STR.bcTitle }} />
    </MasteryStack.Navigator>
  );
}

const GuardianSyllabusStack = createNativeStackNavigator<GuardianSyllabusStackParamList>();
function GuardianSyllabusNavigator(): React.ReactElement {
  const stackOptions = useStackOptions();
  return (
    <GuardianSyllabusStack.Navigator screenOptions={stackOptions}>
      <GuardianSyllabusStack.Screen
        name="ChildSyllabus"
        component={ChildSyllabusScreen}
        options={{ title: STR.syTitle }}
      />
      <GuardianSyllabusStack.Screen name="ChildExamRoutine" component={ChildExamRoutineScreen} options={{ title: STR.exrNav }} />
    </GuardianSyllabusStack.Navigator>
  );
}

const TeachingNotesStack = createNativeStackNavigator<TeachingNotesStackParamList>();
function TeachingNotesNavigator(): React.ReactElement {
  const stackOptions = useStackOptions();
  return (
    // TeachingNotesHome stays FIRST: the first registered screen is the stack's
    // initial route, and a param-requiring screen there crashes the tab at runtime.
    <TeachingNotesStack.Navigator screenOptions={stackOptions}>
      <TeachingNotesStack.Screen
        name="TeachingNotesHome"
        component={TeachingNotesHomeScreen}
        options={{ title: STR.tnTitle }}
      />
      <TeachingNotesStack.Screen
        name="TeachingNoteDoc"
        component={TeachingNoteDocScreen}
        options={({ route }) => ({ title: route.params.title || STR.tnTitle })}
      />
      <TeachingNotesStack.Screen
        name="TeachingNoteUpload"
        component={TeachingNoteUploadScreen}
        options={{ title: STR.tnUploadTitle }}
      />
      <TeachingNotesStack.Screen
        name="TeachingNoteOpenComments"
        component={TeachingNoteOpenCommentsScreen}
        options={{ title: STR.tnOpenComments }}
      />
    </TeachingNotesStack.Navigator>
  );
}

const RevisionStack = createNativeStackNavigator<RevisionStackParamList>();
function RevisionNavigator(): React.ReactElement {
  const stackOptions = useStackOptions();
  return (
    <RevisionStack.Navigator screenOptions={stackOptions}>
      <RevisionStack.Screen name="RevisionHome" component={RevisionHomeScreen} options={{ title: STR.revHomeTitle }} />
      <RevisionStack.Screen
        name="GroupRevisionGrid"
        component={GroupRevisionGridScreen}
        options={({ route }) => ({ title: route.params.nameBn || STR.revGridTitle })}
      />
      <RevisionStack.Screen
        name="StudentRevisionHistory"
        component={StudentRevisionHistoryScreen}
        options={({ route }) => ({ title: route.params.studentName || STR.revHistoryTitle })}
      />
      <RevisionStack.Screen
        name="DeliverRevision"
        component={DeliverRevisionScreen}
        options={({ route }) => ({ title: route.params.nameBn || STR.revDeliverTitle })}
      />
      <RevisionStack.Screen name="RevisionDashboard" component={RevisionDashboardScreen} options={{ title: STR.revDashTitle }} />
      <RevisionStack.Screen name="RevisionTarget" component={RevisionTargetScreen} options={{ title: STR.revTargetTitle }} />
      <RevisionStack.Screen name="RevisionListeners" component={RevisionListenersScreen} options={{ title: STR.revListenersTitle }} />
      <RevisionStack.Screen name="RevisionListening" component={RevisionListeningScreen} options={{ title: STR.revListenTitle }} />
      <RevisionStack.Screen name="ListenStudent" component={ListenStudentScreen} options={{ title: STR.revListenTitle }} />
      <RevisionStack.Screen name="RevisionRelease" component={RevisionReleaseScreen} options={{ title: STR.revReleaseTitle }} />
    </RevisionStack.Navigator>
  );
}

const FinanceStack = createNativeStackNavigator<FinanceStackParamList>();
function FinanceNavigator(): React.ReactElement {
  const stackOptions = useStackOptions();
  return (
    <FinanceStack.Navigator screenOptions={stackOptions}>
      <FinanceStack.Screen name="FinanceHome" component={FinanceHomeScreen} options={{ title: STR.finHomeTitle }} />
      <FinanceStack.Screen name="DailyEntry" component={DailyEntryScreen} options={{ title: STR.finDailyEntryShort }} />
      <FinanceStack.Screen name="StudentFeePlan" component={StudentFeePlanScreen} options={{ title: STR.finFeePlanTitle }} />
      <FinanceStack.Screen name="DailySnapshot" component={DailySnapshotScreen} options={{ title: STR.finSnapshotTitle }} />
      <FinanceStack.Screen name="FeesZakat" component={FeesZakatScreen} options={{ title: STR.finFeesZakatTitle }} />
      <FinanceStack.Screen name="QardIou" component={QardIouScreen} options={{ title: STR.finQardIouTitle }} />
      <FinanceStack.Screen name="Reconciliation" component={ReconciliationScreen} options={{ title: STR.finReconTitle }} />
      <FinanceStack.Screen name="EximusCheck" component={EximusCheckScreen} options={{ title: STR.finEximusCheckTitle }} />
      <FinanceStack.Screen name="FinanceSalary" component={SalaryLinkScreen} options={{ title: STR.finSalTitle }} />
      <FinanceStack.Screen name="BankStatement" component={BankStatementScreen} options={{ title: STR.finBankStmtTitle }} />
      <FinanceStack.Screen name="OnlinePayments" component={OnlinePaymentsScreen} options={{ title: STR.finOnlTitle }} />
      <FinanceStack.Screen name="FeeProjection" component={FeeProjectionScreen} options={{ title: STR.finProjTitle }} />
      <FinanceStack.Screen name="Budget" component={BudgetScreen} options={{ title: STR.finBudgetTitle }} />
      <FinanceStack.Screen name="FinanceDashboard" component={FinanceDashboardScreen} options={{ title: STR.finDashboardTitle }} />
      <FinanceStack.Screen name="UndoRequests" component={UndoRequestsScreen} options={{ title: STR.finUndoRequestsTitle }} />
      <FinanceStack.Screen name="MyRequests" component={MyRequestsScreen} options={{ title: STR.finReqTitle }} />
      <FinanceStack.Screen name="PastDated" component={PastDatedScreen} options={{ title: STR.finPastDatedTitle }} />
    </FinanceStack.Navigator>
  );
}

const HrStack = createNativeStackNavigator<HrStackParamList>();
function HrNavigator(): React.ReactElement {
  const stackOptions = useStackOptions();
  return (
    <HrStack.Navigator screenOptions={stackOptions}>
      <HrStack.Screen name="HrHome" component={HrHomeScreen} options={{ title: STR.tabHr }} />
      <HrStack.Screen name="MyLeave" component={MyLeaveScreen} options={{ title: STR.hrMyLeave }} />
      <HrStack.Screen name="MyRecord" component={MyRecordScreen} options={{ title: STR.hrMyRecord }} />
      <HrStack.Screen name="MyLetters" component={MyLettersScreen} options={{ title: STR.hrMyLetters }} />
      <HrStack.Screen
        name="LeaveCover"
        component={LeaveCoverScreen}
        options={({ route }) => ({ title: route.params.title || STR.hrCoverTitle })}
      />
      <HrStack.Screen name="LeaveAdmin" component={LeaveAdminScreen} options={{ title: STR.hrLeaveAdmin }} />
      <HrStack.Screen name="NeedsCoverInbox" component={NeedsCoverInboxScreen} options={{ title: STR.hrNeedsCoverTitle }} />
      <HrStack.Screen name="PayrollHome" component={PayrollHomeScreen} options={{ title: STR.hrPayroll }} />
      <HrStack.Screen name="HrPolicy" component={HrPolicyScreen} options={{ title: STR.stfPolicyTitle }} />
      <HrStack.Screen name="PreparePayroll" component={PreparePayrollScreen} options={{ title: STR.hrPrepareRun }} />
      <HrStack.Screen
        name="PayrollRunDetail"
        component={PayrollRunDetailScreen}
        options={({ route }) => ({ title: route.params.monthKey || STR.hrPayrollRuns })}
      />
      <HrStack.Screen name="PaymentExport" component={PaymentExportScreen} options={{ title: STR.hrPaymentExport }} />
      <HrStack.Screen name="StaffPay" component={StaffPayScreen} options={{ title: STR.hrStaffPay }} />
      <HrStack.Screen name="Advances" component={AdvancesScreen} options={{ title: STR.hrAdvances }} />
      <HrStack.Screen name="PerformanceHome" component={PerformanceHomeScreen} options={{ title: STR.hrPerformance }} />
      <HrStack.Screen
        name="StaffPerformance"
        component={StaffPerformanceScreen}
        options={({ route }) => ({ title: route.params.name || STR.hrStaffPerformance })}
      />
      <HrStack.Screen name="StaffObservations" component={StaffObservationsScreen} options={{ title: STR.hrObservations }} />
      <HrStack.Screen name="StaffAppraisals" component={StaffAppraisalsScreen} options={{ title: STR.hrAppraisals }} />
      <HrStack.Screen name="StaffConduct" component={StaffConductScreen} options={{ title: STR.hrConduct }} />
      <HrStack.Screen name="StaffCpd" component={StaffCpdScreen} options={{ title: STR.hrCpd }} />
      <HrStack.Screen name="MarkCorrections" component={MarkCorrectionsScreen} options={{ title: STR.msgNotesTitle }} />
      <HrStack.Screen name="MyMistakes" component={MyMistakesScreen} options={{ title: STR.smrMyTitle }} />
      <HrStack.Screen name="MistakeReview" component={MistakeReviewScreen} options={{ title: STR.smrReviewTitle }} />
      <HrStack.Screen name="StaffMistakeSummary" component={StaffMistakeSummaryScreen} options={{ title: STR.smsTitle }} />
      <HrStack.Screen name="PersonMistakes" component={PersonMistakesScreen} options={{ title: STR.smpTitle }} />
      <HrStack.Screen name="StaffMistakeSettings" component={StaffMistakeSettingsScreen} options={{ title: STR.smxTitle }} />
      <HrStack.Screen name="GrievanceInbox" component={GrievanceInboxScreen} options={{ title: STR.hrGrievances }} />
      <HrStack.Screen name="OffboardingHome" component={OffboardingHomeScreen} options={{ title: STR.hrOffboarding }} />
      <HrStack.Screen
        name="OffboardingCase"
        component={OffboardingCaseScreen}
        options={({ route }) => ({ title: route.params.name || STR.hrOffboarding })}
      />
      {/* D-#1654: কর্মী তালিকা lives here now; the staff screens it opens are registered beside it. */}
      <HrStack.Screen name="StaffList" component={StaffListScreen} options={{ title: STR.staff }} />
      <HrStack.Screen name="StaffForm" component={StaffFormScreen} options={{ title: STR.staffNew }} />
      <HrStack.Screen name="StaffHub" component={StaffHubScreen} options={{ title: STR.stfTitle }} />
      <HrStack.Screen name="StaffJoin" component={StaffJoinScreen} options={{ title: STR.stfJoinTitle }} />
      <HrStack.Screen name="IssueLetter" component={IssueLetterScreen} options={{ title: STR.stfIssueLetterTitle }} />
      <HrStack.Screen name="ConfirmEmployment" component={ConfirmEmploymentScreen} options={{ title: STR.stfConfirmTitle }} />
      <HrStack.Screen name="StaffPayEdit" component={StaffPayEditScreen} options={{ title: STR.stfSetPay }} />
    </HrStack.Navigator>
  );
}

// D-#309: the Principal/Office Reports hub — launcher + the four pending-work
// reports (each a filtered slice of the reconciliationReport read).
const ReportsStack = createNativeStackNavigator<ReportsStackParamList>();
function ReportsNavigator(): React.ReactElement {
  const stackOptions = useStackOptions();
  return (
    <ReportsStack.Navigator screenOptions={stackOptions}>
      <ReportsStack.Screen name="ReportsHome" component={ReportsHomeScreen} options={{ title: STR.tabReports }} />
      <ReportsStack.Screen name="HwDeclarePending" component={PendingReportScreen} options={{ title: STR.rptHwDeclarePending }} />
      <ReportsStack.Screen name="HwIssuePending" component={PendingReportScreen} options={{ title: STR.rptHwIssuePending }} />
      <ReportsStack.Screen name="AsDeclarePending" component={PendingReportScreen} options={{ title: STR.rptAsDeclarePending }} />
      <ReportsStack.Screen name="AsDeliverPending" component={PendingReportScreen} options={{ title: STR.rptAsDeliverPending }} />
      <ReportsStack.Screen name="AsPrintPending" component={PendingReportScreen} options={{ title: STR.rptAsPrintPending }} />
      {/* D-#311: in-stack mounts of the attendance/class-note reports so the hub's
          back button returns HERE (a cross-tab jump popped to the host tab's home). */}
      <ReportsStack.Screen name="AttendanceReport" component={AttendanceReportScreen} options={{ title: STR.attReportTitle }} />
      <ReportsStack.Screen name="ClassNoteReport" component={ClassNoteReportScreen} options={{ title: STR.rtNoteReportTitle }} />
      <ReportsStack.Screen name="DailyNote" component={DailyNoteScreen} options={{ title: STR.dailyNoteTitle }} />
      <ReportsStack.Screen name="TeacherClassLoad" component={TeacherClassLoadScreen} options={{ title: STR.clTitle }} />
      <ReportsStack.Screen name="TeacherClassLoadDetail" component={TeacherClassLoadDetailScreen} options={{ title: STR.clTitle }} />
      <ReportsStack.Screen name="ReconciliationReport" component={ReconciliationReportScreen} options={{ title: STR.rrTitle }} />
      <ReportsStack.Screen name="HwLifecycleReport" component={HwLifecycleReportScreen} options={{ title: STR.hlrTitle }} />
      <ReportsStack.Screen name="AssignmentLoadReport" component={AssignmentLoadReportScreen} options={{ title: STR.alReportTitle }} />
      {/* D-#340: the class-test oversight report. */}
      <ReportsStack.Screen name="ClassTestReport" component={ClassTestReportScreen} options={{ title: STR.ctReportTitle }} />
      {/* MR-5b. Registered AFTER the param-free screens on purpose: a screen whose
          params are required must never sit in the stack's initial slot. */}
      <ReportsStack.Screen name="MonthlyReportConsole" component={MonthlyReportConsoleScreen} options={{ title: STR.mrConsoleTitle }} />
      <ReportsStack.Screen name="MonthlyReportDetail" component={MonthlyReportDetailScreen} options={{ title: STR.mrConsoleTitle }} />
      <ReportsStack.Screen name="MonthlyPendingWork" component={MonthlyPendingWorkScreen} options={{ title: STR.mpTitle }} />
      {/* D-#453: the weekly unsubmitted-homework report (guardian-digest staff twin). */}
      <ReportsStack.Screen name="HwWeeklyUnsubmitted" component={HwWeeklyUnsubmittedScreen} options={{ title: STR.hwwdTitle }} />
      {/* D-#861: every report that sat elsewhere (Admin hub, module homes) also opens here, each on
          its own reports:* switch. Module drill-downs stay in their module (lib/hasRoute). */}
      <ReportsStack.Screen name="AttendanceRanking" component={AttendanceRankingScreen} options={{ title: STR.arTitle }} />
      <ReportsStack.Screen name="WorkClaimQueue" component={WorkClaimQueueScreen} options={{ title: STR.wcQueueTitle }} />
      <ReportsStack.Screen name="LoadGrid" component={LoadGridScreen} options={{ title: STR.wbLoad }} />
      <ReportsStack.Screen name="LiveClassBoard" component={LiveClassBoardScreen} options={{ title: STR.lcbBoardTitle }} />
      <ReportsStack.Screen name="ClassTestDashboard" component={ClassTestDashboardScreen} options={{ title: STR.ctDashboardTitle }} />
      <ReportsStack.Screen name="StudentProgress" component={StudentProgressScreen} options={{ title: STR.impNavTitle }} />
      <ReportsStack.Screen name="StudentProgressStudent" component={StudentProgressStudentScreen} options={{ title: STR.impNavTitle }} />
      <ReportsStack.Screen name="RevisionDashboard" component={RevisionDashboardScreen} options={{ title: STR.revDashTitle }} />
      <ReportsStack.Screen name="LessonProgress" component={LessonProgressScreen} options={{ title: STR.lpNavTitle }} />
      {/* GH-3 (D-#1522): the Office homework-honesty queue. */}
      <ReportsStack.Screen name="HomeworkIntegrity" component={HomeworkIntegrityScreen} options={{ title: STR.hiNavTitle }} />
      {/* AL-13: the loop-health page + the January readiness list (reports:loop_health). */}
      <ReportsStack.Screen name="LoopHealth" component={LoopHealthScreen} options={{ title: STR.lhTitle }} />
      <ReportsStack.Screen name="QuestionReviewProgress" component={QuestionReviewProgressScreen} options={{ title: STR.qpTitle }} />
      <ReportsStack.Screen name="ReviewerEffectiveness" component={ReviewerEffectivenessScreen} options={{ title: STR.obsReviewerEffTitle }} />
      <ReportsStack.Screen name="TeachingNoteOpenComments" component={TeachingNoteOpenCommentsScreen} options={{ title: STR.tnOpenComments }} />
      <ReportsStack.Screen name="FinanceDashboard" component={FinanceDashboardScreen} options={{ title: STR.finDashboardTitle }} />
      <ReportsStack.Screen name="DailySnapshot" component={DailySnapshotScreen} options={{ title: STR.finSnapshotTitle }} />
      <ReportsStack.Screen name="GuardianEngagement" component={GuardianEngagementScreen} options={{ title: STR.geTitle }} />
      <ReportsStack.Screen name="MarksDrivers" component={MarksDriversScreen} options={{ title: STR.mdTitle }} />
      <ReportsStack.Screen name="AiUsageReport" component={AiUsageReportScreen} options={{ title: STR.aurTitle }} />
      <ReportsStack.Screen name="StorybookReport" component={StorybookReportScreen} options={{ title: STR.stbRepTitle }} />
      <ReportsStack.Screen name="ActivityReport" component={ActivityReportScreen} options={{ title: STR.actRepTitle }} />
      <ReportsStack.Screen name="DailyReport" component={DailyReportScreen} options={{ title: STR.drpTitle }} />
      <ReportsStack.Screen name="DailyReportShare" component={DailyReportShareScreen} options={{ title: STR.drpShareTitle }} />
      <ReportsStack.Screen name="DailyReportSettings" component={DailyReportSettingsScreen} options={{ title: STR.drpSetTitle }} />
      <ReportsStack.Screen name="MasteryBankCoverage" component={MasteryBankCoverageScreen} options={{ title: STR.bcTitle }} />
    </ReportsStack.Navigator>
  );
}

const AdminStack = createNativeStackNavigator<AdminStackParamList>();
function AdminNavigator(): React.ReactElement {
  const stackOptions = useStackOptions();
  return (
    <AdminStack.Navigator screenOptions={stackOptions}>
      <AdminStack.Screen name="AdminHome" component={AdminHomeScreen} options={{ title: STR.admin }} />
      <AdminStack.Screen name="AdminPeople" component={AdminHomeScreen} options={{ title: STR.admGPeople }} />
      <AdminStack.Screen name="AdminClasses" component={AdminHomeScreen} options={{ title: STR.admGClass }} />
      <AdminStack.Screen name="AdminYear" component={AdminHomeScreen} options={{ title: STR.admGYear }} />
      <AdminStack.Screen name="AdminWatch" component={AdminHomeScreen} options={{ title: STR.admGWatch }} />
      <AdminStack.Screen name="Import" component={ImportScreen} options={{ title: STR.importContent }} />
      <AdminStack.Screen name="UserList" component={UserListScreen} options={{ title: STR.users }} />
      <AdminStack.Screen name="ScopeGrant" component={ScopeGrantScreen} options={{ title: STR.scopeGrants }} />
      <AdminStack.Screen name="SupervisoryGrant" component={SupervisoryGrantScreen} options={{ title: STR.sgManage }} />
      <AdminStack.Screen name="Roster" component={RosterScreen} options={{ title: STR.roster }} />
      <AdminStack.Screen name="Staff" component={StaffListScreen} options={{ title: STR.staff }} />
      <AdminStack.Screen name="StaffForm" component={StaffFormScreen} options={{ title: STR.staffNew }} />
      <AdminStack.Screen name="StaffHub" component={StaffHubScreen} options={{ title: STR.stfTitle }} />
      <AdminStack.Screen name="StaffJoin" component={StaffJoinScreen} options={{ title: STR.stfJoinTitle }} />
      <AdminStack.Screen name="IssueLetter" component={IssueLetterScreen} options={{ title: STR.stfIssueLetterTitle }} />
      <AdminStack.Screen name="ConfirmEmployment" component={ConfirmEmploymentScreen} options={{ title: STR.stfConfirmTitle }} />
      <AdminStack.Screen name="StaffPayEdit" component={StaffPayEditScreen} options={{ title: STR.stfSetPay }} />
      <AdminStack.Screen name="AssignClassTeacher" component={AssignClassTeacherScreen} options={{ title: STR.assignClassTeacher }} />
      <AdminStack.Screen name="AssignSubjectTeacher" component={AssignSubjectTeacherScreen} options={{ title: STR.assignSubjectTeacher }} />
      <AdminStack.Screen name="GroupMembers" component={GroupMembersScreen} options={{ title: STR.gmTitle }} />
      <AdminStack.Screen name="AcademicYear" component={AcademicYearScreen} options={{ title: STR.ayManage }} />
      <AdminStack.Screen name="SectionConfig" component={SectionConfigScreen} options={{ title: STR.sectionConfig }} />
      <AdminStack.Screen name="YearChange" component={YearChangeScreen} options={{ title: STR.ycTitle }} />
      <AdminStack.Screen name="GuardianCredentials" component={GuardianCredentialsScreen} options={{ title: STR.guardianCredentials }} />
      <AdminStack.Screen name="MessageTemplates" component={MessageTemplatesScreen} options={{ title: STR.mtTitle }} />
      <AdminStack.Screen
        name="MessageTemplateEdit"
        component={MessageTemplateEditScreen}
        options={({ route }) => ({ title: route.params.labelBn || STR.mtTitle })}
      />
      <AdminStack.Screen name="AccessControlUsers" component={AccessControlUsersScreen} options={{ title: STR.acTitle }} />
      <AdminStack.Screen
        name="AccessControlEdit"
        component={AccessControlEditScreen}
        options={({ route }) => ({ title: route.params.name || STR.acTitle })}
      />
      <AdminStack.Screen name="AuditLog" component={AuditLogScreen} options={{ title: STR.audTitle }} />
      <AdminStack.Screen
        name="PersonActivity"
        component={PersonActivityScreen}
        options={{ title: STR.actTitle }}
      />
      <AdminStack.Screen name="WorkClaimQueue" component={WorkClaimQueueScreen} options={{ title: STR.wcQueueTitle }} />
      <AdminStack.Screen
        name="GuardianEngagement"
        component={GuardianEngagementScreen}
        options={{ title: STR.geTitle }}
      />
      <AdminStack.Screen name="SystemHealth" component={SystemHealthScreen} options={{ title: STR.shTitle }} />
      <AdminStack.Screen name="AiSettings" component={AiSettingsScreen} options={{ title: STR.aiTitle }} />
      <AdminStack.Screen name="AiRules" component={AiRulesScreen} options={{ title: STR.airTitle }} />
      <AdminStack.Screen name="AiExchanges" component={AiExchangesScreen} options={{ title: STR.axlTitle }} />
      <AdminStack.Screen name="AiExchange" component={AiExchangeScreen} options={{ title: STR.axlDetailTitle }} />
      <AdminStack.Screen name="AiRule" component={AiRuleScreen} options={{ title: STR.airTitle }} />
      <AdminStack.Screen name="AiRuleEdit" component={AiRuleEditScreen} options={{ title: STR.airEditTitle }} />
      <AdminStack.Screen name="StudentBanglaNames" component={StudentBanglaNamesScreen} options={{ title: STR.sbnTitle }} />
      <AdminStack.Screen name="ReconciliationReport" component={ReconciliationReportScreen} options={{ title: STR.rrTitle }} />
      <AdminStack.Screen name="HwLifecycleReport" component={HwLifecycleReportScreen} options={{ title: STR.hlrTitle }} />
      <AdminStack.Screen name="AttendanceRanking" component={AttendanceRankingScreen} options={{ title: STR.arTitle }} />
      <AdminStack.Screen name="SectionPicker" component={SectionPickerScreen} options={{ title: STR.pickSection }} />
      <AdminStack.Screen name="StudentProfile" component={StudentProfileScreen} options={{ title: STR.spTitle }} />
    </AdminStack.Navigator>
  );
}

// --- Support-book production (SB-2..SB-4) ------------------------------------
// Its own stack + drawer group. These four screens used to be cards in the Admin
// hub, which put them behind the Admin tab's ROLE-TEMPLATE gate (content:import /
// user:manage) — a gate no granted illustrator or reviewer passes, so the screens
// were unreachable for them. All four are param-free, so the initial slot is safe.
const SupportBookStack = createNativeStackNavigator<SupportBookStackParamList>();
function SupportBookNavigator(): React.ReactElement {
  const stackOptions = useStackOptions();
  return (
    <SupportBookStack.Navigator screenOptions={stackOptions}>
      {/* SB-1 first: a book has to EXIST before any other screen here means anything.
          Param-free, so its position in the initial slot is safe. */}
      <SupportBookStack.Screen name="BookImport" component={BookImportScreen} options={{ title: STR.sbImportTitle }} />
      <SupportBookStack.Screen name="BookPolicy" component={BookPolicyScreen} options={{ title: STR.sbPolicyTitle }} />
      <SupportBookStack.Screen name="BookImageQueue" component={BookImageQueueScreen} options={{ title: STR.sbQueueTitle }} />
      <SupportBookStack.Screen name="BookReview" component={BookReviewScreen} options={{ title: STR.sbReviewTitle }} />
      <SupportBookStack.Screen name="BookEscalationInbox" component={BookEscalationInboxScreen} options={{ title: STR.sbInboxTitle }} />
      <SupportBookStack.Screen name="BookAssemble" component={BookAssembleScreen} options={{ title: STR.sbAssembleTitle }} />
    </SupportBookStack.Navigator>
  );
}

// --- Guardian portal stacks (GP-2, D-#68) ------------------------------------
// Three single-screen stacks; the shared GuardianChildProvider above the tab
// navigator keeps the child switcher's selection scoped across all of them.

const GuardianHomeStack = createNativeStackNavigator<GuardianHomeStackParamList>();
function GuardianHomeNavigator(): React.ReactElement {
  const stackOptions = useStackOptions();
  return (
      <GuardianHomeStack.Navigator screenOptions={stackOptions}>
        <GuardianHomeStack.Screen name="GuardianHome" component={GuardianHomeScreen} options={{ title: STR.gpToday }} />
        <GuardianHomeStack.Screen name="ChildAttendance" component={ChildAttendanceScreen} options={{ title: STR.gpAttendance }} />
        <GuardianHomeStack.Screen name="ChildFees" component={ChildFeesScreen} options={{ title: STR.gpFees }} />
        <GuardianHomeStack.Screen name="ChildLeave" component={ChildLeaveScreen} options={{ title: STR.gpLeave }} />
        <GuardianHomeStack.Screen name="ChildComments" component={ChildCommentsScreen} options={{ title: STR.gpComments }} />
        <GuardianHomeStack.Screen name="ChildMeetingResults" component={ChildMeetingResultsScreen} options={{ title: STR.mgrTitle }} />
        <GuardianHomeStack.Screen name="ChildRevision" component={ChildRevisionScreen} options={{ title: STR.gpRevision }} />
        <GuardianHomeStack.Screen name="ChildMastery" component={ChildMasteryScreen} options={{ title: STR.gpMsProgress }} />
        <GuardianHomeStack.Screen name="MyPopups" component={MyPopupsScreen} options={{ title: STR.ppMineTitle }} />
        <GuardianHomeStack.Screen name="ChildMissedLessons" component={ChildMissedLessonsScreen} options={{ title: STR.gpMissedLessons }} />
        <GuardianHomeStack.Screen name="ChildResults" component={ChildResultsScreen} options={{ title: STR.gpResults }} />
      </GuardianHomeStack.Navigator>
    );
  }

const GuardianHomeworkStack = createNativeStackNavigator<GuardianHomeworkStackParamList>();
function GuardianHomeworkNavigator(): React.ReactElement {
  const stackOptions = useStackOptions();
  return (
    <GuardianHomeworkStack.Navigator screenOptions={stackOptions}>
      <GuardianHomeworkStack.Screen name="ChildHomework" component={ChildHomeworkScreen} options={{ title: STR.tabHomework }} />
    </GuardianHomeworkStack.Navigator>
  );
}

const GuardianRoutineStack = createNativeStackNavigator<GuardianRoutineStackParamList>();
function GuardianRoutineNavigator(): React.ReactElement {
  const stackOptions = useStackOptions();
  return (
    <GuardianRoutineStack.Navigator screenOptions={stackOptions}>
      <GuardianRoutineStack.Screen name="ChildRoutine" component={ChildRoutineScreen} options={{ title: STR.gpWeeklyRoutine }} />
    </GuardianRoutineStack.Navigator>
  );
}

const GuardianAssignmentsStack = createNativeStackNavigator<GuardianAssignmentsStackParamList>();
function GuardianAssignmentsNavigator(): React.ReactElement {
  const stackOptions = useStackOptions();
  return (
    <GuardianAssignmentsStack.Navigator screenOptions={stackOptions}>
      <GuardianAssignmentsStack.Screen name="ChildAssignments" component={ChildAssignmentsScreen} options={{ title: STR.tabAssignment }} />
    </GuardianAssignmentsStack.Navigator>
  );
}

// D-#732 — the guardian's Class Test tab.
const GuardianClassTestStack = createNativeStackNavigator<GuardianClassTestStackParamList>();
function GuardianClassTestNavigator(): React.ReactElement {
  const stackOptions = useStackOptions();
  return (
    <GuardianClassTestStack.Navigator screenOptions={stackOptions}>
      <GuardianClassTestStack.Screen name="ChildClassTests" component={ChildClassTestsScreen} options={{ title: STR.tabClassTest }} />
    </GuardianClassTestStack.Navigator>
  );
}

// D-#750 — the guardian's Class Notes tab (the lesson history, formerly pushed from Today).
const GuardianClassNotesStack = createNativeStackNavigator<GuardianClassNotesStackParamList>();
function GuardianClassNotesNavigator(): React.ReactElement {
  const stackOptions = useStackOptions();
  return (
    <GuardianClassNotesStack.Navigator screenOptions={stackOptions}>
      <GuardianClassNotesStack.Screen name="ChildClassNotes" component={ChildClassNotesScreen} options={{ title: STR.drawerItemClassNotes }} />
    </GuardianClassNotesStack.Navigator>
  );
}

// D-#870 — class books. One stack for both shelves; the screen reads the role.
/** D-#873 — Quran oral exam. QuranExamHome is first (no params) — see the initial-route trap. */
const QuranExamStack = createNativeStackNavigator<QuranExamStackParamList>();
function QuranExamNavigator(): React.ReactElement {
  const stackOptions = useStackOptions();
  return (
    <QuranExamStack.Navigator screenOptions={stackOptions}>
      <QuranExamStack.Screen name="QuranExamHome" component={QuranExamHomeScreen} options={{ title: STR.qxTitle }} />
      <QuranExamStack.Screen name="MyQuranExam" component={MyQuranExamScreen} options={{ title: STR.qxMyDuties }} />
      <QuranExamStack.Screen name="QuranExamDay" component={QuranExamDayScreen} options={{ title: STR.qxTitle }} />
      <QuranExamStack.Screen name="QuranExamSitting" component={QuranExamSittingScreen} options={{ title: STR.qxGiveMarks }} />
      <QuranExamStack.Screen name="QuranExamResults" component={QuranExamResultsScreen} options={{ title: STR.qxResults }} />
      <QuranExamStack.Screen name="QuranExamMonitor" component={QuranExamMonitorScreen} options={{ title: STR.qxMonitor }} />
      <QuranExamStack.Screen name="QuranExamPaper" component={QuranExamPaperScreen} options={{ title: STR.qxEditPaper }} />
    </QuranExamStack.Navigator>
  );
}

/** AI-6 (D-#1096) — the AI teacher assistant. AiAssistHome is first (no params) — see the initial-route trap. */
const AiAssistStack = createNativeStackNavigator<AiAssistStackParamList>();
function AiAssistNavigator(): React.ReactElement {
  const stackOptions = useStackOptions();
  return (
    <AiAssistStack.Navigator screenOptions={stackOptions}>
      <AiAssistStack.Screen name="AiAssistHome" component={AiAssistHomeScreen} options={{ title: STR.aasTitle }} />
      <AiAssistStack.Screen name="AiAssistNew" component={AiAssistNewScreen} options={{ title: STR.aasNewTitle }} />
      <AiAssistStack.Screen name="AiAssistChat" component={AiAssistChatScreen} options={{ title: STR.aasChatTitle }} />
    </AiAssistStack.Navigator>
  );
}

/** Data assistant (docs/prd-data-assistant-mcp.md §11) — the in-app data chat. */
const DataAssistantStack = createNativeStackNavigator<DataAssistantStackParamList>();
function DataAssistantNavigator(): React.ReactElement {
  const stackOptions = useStackOptions();
  return (
    <DataAssistantStack.Navigator screenOptions={stackOptions}>
      <DataAssistantStack.Screen name="DataAssistantHome" component={DataAssistantHomeScreen} options={{ title: STR.daHomeTitle }} />
      <DataAssistantStack.Screen name="DataChat" component={DataChatScreen} options={{ title: STR.daChatTitle }} />
      <DataAssistantStack.Screen name="DataAssistantLog" component={DataAssistantLogScreen} options={{ title: STR.daLogTitle }} />
      <DataAssistantStack.Screen name="DataConnections" component={DataConnectionsScreen} options={{ title: STR.daAllConnTitle }} />
    </DataAssistantStack.Navigator>
  );
}

/** AI Workspace (docs/prd-ai-workspace.md) — projects, files, instructions; chat + drafts + jobs in later slices. */
const AiWorkspaceStack = createNativeStackNavigator<AiWorkspaceStackParamList>();
function AiWorkspaceNavigator(): React.ReactElement {
  const stackOptions = useStackOptions();
  return (
    <AiWorkspaceStack.Navigator screenOptions={stackOptions}>
      <AiWorkspaceStack.Screen name="AiWorkspaceHome" component={AiWorkspaceHomeScreen} options={{ title: STR.awHomeTitle }} />
      <AiWorkspaceStack.Screen name="AiProjectNew" component={AiProjectNewScreen} options={{ title: STR.awNewTitle }} />
      <AiWorkspaceStack.Screen name="AiProject" component={AiProjectScreen} options={{ title: STR.awProjectTitle }} />
      <AiWorkspaceStack.Screen name="AiProjectFileText" component={AiProjectFileTextScreen} options={{ title: STR.awFileTextTitle }} />
      <AiWorkspaceStack.Screen name="AiProjectChat" component={AiProjectChatScreen} options={{ title: STR.awChatTitle }} />
      <AiWorkspaceStack.Screen name="AiDraft" component={AiDraftScreen} options={{ title: STR.awDraftTitle }} />
      <AiWorkspaceStack.Screen name="AiDraftNew" component={AiDraftNewScreen} options={{ title: STR.awNewDraft }} />
      <AiWorkspaceStack.Screen name="AiJob" component={AiJobScreen} options={{ title: STR.awJobTitle }} />
      <AiWorkspaceStack.Screen name="AiJobNew" component={AiJobNewScreen} options={{ title: STR.awNewJob }} />
    </AiWorkspaceStack.Navigator>
  );
}

/** D-#1080 — Nursery & KG oral exam (viva). VivaHome is first (no params) — see the initial-route trap. */
const VivaStack = createNativeStackNavigator<VivaStackParamList>();
function VivaNavigator(): React.ReactElement {
  const stackOptions = useStackOptions();
  return (
    <VivaStack.Navigator screenOptions={stackOptions}>
      <VivaStack.Screen name="VivaHome" component={VivaHomeScreen} options={{ title: STR.vivaTitle }} />
      <VivaStack.Screen name="VivaSheet" component={VivaSheetScreen} options={{ title: STR.vivaSheetTitle }} />
      <VivaStack.Screen name="VivaPaper" component={VivaPaperScreen} options={{ title: STR.vivaPaperTitle }} />
      <VivaStack.Screen name="VivaExaminers" component={VivaExaminersScreen} options={{ title: STR.vivaExaminersTitle }} />
      <VivaStack.Screen name="VivaResults" component={VivaResultsScreen} options={{ title: STR.vivaResultsTitle }} />
    </VivaStack.Navigator>
  );
}

// D-#1030–#1033 — exam paper bank. ExamPapersHome is first: the initial route takes no params.
const ExamPapersStack = createNativeStackNavigator<ExamPapersStackParamList>();
function ExamPapersNavigator(): React.ReactElement {
  const stackOptions = useStackOptions();
  return (
    <ExamPapersStack.Navigator screenOptions={stackOptions}>
      <ExamPapersStack.Screen name="ExamPapersHome" component={ExamPapersHomeScreen} options={{ title: STR.epHomeTitle }} />
      <ExamPapersStack.Screen name="ExamPaperDraft" component={ExamPaperDraftScreen} options={{ title: STR.epHomeTitle }} />
      <ExamPapersStack.Screen name="ReferencePapers" component={ReferencePapersScreen} options={{ title: STR.epRefTitle }} />
      <ExamPapersStack.Screen name="ReferencePaperReader" component={ReferencePaperReaderScreen} options={{ title: STR.epRefTitle }} />
    </ExamPapersStack.Navigator>
  );
}

// Book lifecycle (docs/prd-book-lifecycle.md §8). BookLcList is param-free (initial slot).
const BookLcStack = createNativeStackNavigator<BookLcStackParamList>();
function BookLcNavigator(): React.ReactElement {
  const stackOptions = useStackOptions();
  return (
    <BookLcStack.Navigator screenOptions={stackOptions}>
      <BookLcStack.Screen name="BookLcList" component={BookLcListScreen} options={{ title: BLS.navTitle }} />
      <BookLcStack.Screen name="BookLcImport" component={BookLcImportScreen} options={{ title: BLS.importTitle }} />
      <BookLcStack.Screen name="BookLcRuleSets" component={BookLcRuleSetsScreen} options={{ title: BLS.ruleSets }} />
      <BookLcStack.Screen name="BookLcBook" component={BookLcBookScreen} options={{ title: BLS.navTitle }} />
      <BookLcStack.Screen name="BookLcVersion" component={BookLcVersionScreen} options={{ title: BLS.tabVersions }} />
      <BookLcStack.Screen name="BookLcRound" component={BookLcRoundScreen} options={{ title: BLS.roundTitle }} />
      <BookLcStack.Screen name="BookLcFeedback" component={BookLcFeedbackScreen} options={{ title: BLS.triageTitle }} />
      <BookLcStack.Screen name="BookLcDraft" component={BookLcDraftScreen} options={{ title: BLS.draftTitle }} />
      <BookLcStack.Screen name="BookLcRelease" component={BookLcReleaseScreen} options={{ title: BLS.printTitle }} />
      <BookLcStack.Screen name="BookLcBundle" component={BookLcBundleScreen} options={{ title: BLS.bundleOpen }} />
      <BookLcStack.Screen name="BookLcAiEdit" component={BookLcAiEditScreen} options={{ title: BLS.aiEditTitle }} />
    </BookLcStack.Navigator>
  );
}

// Book lifecycle for teachers (§8 S8/S9): আমার বই is param-free (initial slot).
const BookLcTeacherStack = createNativeStackNavigator<BookLcTeacherStackParamList>();
function BookLcTeacherNavigator(): React.ReactElement {
  const stackOptions = useStackOptions();
  return (
    <BookLcTeacherStack.Navigator screenOptions={stackOptions}>
      <BookLcTeacherStack.Screen name="BookLcMyBooks" component={BookLcMyBooksScreen} options={{ title: BLS.myBooksTitle }} />
      <BookLcTeacherStack.Screen name="BookLcReport" component={BookLcReportScreen} options={{ title: BLS.reportTitle }} />
    </BookLcTeacherStack.Navigator>
  );
}

const ClassBooksStack = createNativeStackNavigator<ClassBooksStackParamList>();
function ClassBooksNavigator(): React.ReactElement {
  const stackOptions = useStackOptions();
  return (
    <ClassBooksStack.Navigator screenOptions={stackOptions}>
      <ClassBooksStack.Screen name="ClassBooks" component={ClassBooksScreen} options={{ title: STR.cbTitle }} />
      <ClassBooksStack.Screen name="ClassBookReader" component={ClassBookReaderScreen} options={{ title: STR.cbTitle }} />
      <ClassBooksStack.Screen name="BookPdfShelf" component={BookPdfShelfScreen} options={{ title: STR.bpdShelfTitle }} />
      <ClassBooksStack.Screen name="BookPdfReader" component={BookPdfReaderScreen} options={{ title: STR.bpdShelfTitle }} />
      <ClassBooksStack.Screen name="BookPdfAdmin" component={BookPdfAdminScreen} options={{ title: STR.bpdAdminTitle }} />
    </ClassBooksStack.Navigator>
  );
}

// D-#1620: winter-task booklet review — the list, then one booklet page by page.
const WinterTaskStack = createNativeStackNavigator<WinterTaskStackParamList>();
function WinterTaskNavigator(): React.ReactElement {
  const stackOptions = useStackOptions();
  return (
    <WinterTaskStack.Navigator screenOptions={stackOptions}>
      <WinterTaskStack.Screen name="WinterBooklets" component={WinterBookletsScreen} options={{ title: STR.wtTitle }} />
      <WinterTaskStack.Screen name="WinterBooklet" component={WinterBookletScreen} options={{ title: STR.wtTitle }} />
    </WinterTaskStack.Navigator>
  );
}

// The read-only student list — the list first (no params).
const StudentListStack = createNativeStackNavigator<StudentListStackParamList>();
function StudentListNavigator(): React.ReactElement {
  const stackOptions = useStackOptions();
  return (
    <StudentListStack.Navigator screenOptions={stackOptions}>
      <StudentListStack.Screen name="StudentListHome" component={StudentListScreen} options={{ title: STR.stlNav }} />
      <StudentListStack.Screen name="StudentProfile" component={StudentProfileScreen} options={{ title: STR.spTitle }} />
    </StudentListStack.Navigator>
  );
}

// Giving out books and supplies — the section list first (no params).
const DistributionStack = createNativeStackNavigator<DistributionStackParamList>();
function DistributionNavigator(): React.ReactElement {
  const stackOptions = useStackOptions();
  return (
    <DistributionStack.Navigator screenOptions={stackOptions}>
      {/* The long titles are cut in the header at 360 px; the two pages show them in the body. */}
      <DistributionStack.Screen name="DistributionHome" component={DistributionHomeScreen} options={{ title: STR.dstNav }} />
      <DistributionStack.Screen name="DistributionGive" component={DistributionGiveScreen} options={({ route }) => ({ title: route.params.title })} />
      <DistributionStack.Screen name="DistributionHandover" component={DistributionHandoverScreen} options={({ route }) => ({ title: route.params.title })} />
      <DistributionStack.Screen name="DistributionMissing" component={DistributionMissingScreen} options={{ title: STR.dstMissingTitle }} />
      <DistributionStack.Screen name="DistributionChild" component={DistributionChildScreen} options={({ route }) => ({ title: route.params.title })} />
      <DistributionStack.Screen name="DistributionPrices" component={DistributionPricesScreen} options={{ title: STR.dstPriceTitle }} />
      <DistributionStack.Screen name="DistributionSetup" component={DistributionSetupScreen} options={{ title: STR.dstNav }} />
      <DistributionStack.Screen name="DistributionSetupSection" component={DistributionSetupSectionScreen} options={({ route }) => ({ title: route.params.title })} />
    </DistributionStack.Navigator>
  );
}

// Trip day mode (picnic planner) — the list, then one trip with four sections, plus the program screen.
const TripStack = createNativeStackNavigator<TripStackParamList>();
function TripNavigator(): React.ReactElement {
  const stackOptions = useStackOptions();
  return (
    <TripStack.Navigator screenOptions={stackOptions}>
      <TripStack.Screen name="Trips" component={TripsScreen} options={{ title: STR.tripTitle }} />
      <TripStack.Screen name="Trip" component={TripScreen} options={({ route }) => ({ title: route.params.title })} />
      <TripStack.Screen name="TripProgram" component={TripProgramScreen} options={({ route }) => ({ title: route.params.title })} />
      <TripStack.Screen name="TripEdit" component={TripEditScreen} options={({ route }) => ({ title: route.params.tripId ? STR.tripPlanEdit : STR.tripPlanNew })} />
      <TripStack.Screen name="TripPlanner" component={TripPlannerScreen} options={({ route }) => ({ title: route.params.title })} />
      <TripStack.Screen name="TripRsvp" component={TripRsvpScreen} options={({ route }) => ({ title: route.params.title })} />
      <TripStack.Screen name="TripBoard" component={TripBoardScreen} options={({ route }) => ({ title: route.params.title })} />
      <TripStack.Screen name="TripPrint" component={TripPrintScreen} options={({ route }) => ({ title: route.params.title })} />
      <TripStack.Screen name="TripMessages" component={TripMessagesScreen} options={({ route }) => ({ title: route.params.title })} />
    </TripStack.Navigator>
  );
}

const GamesStack = createNativeStackNavigator<GamesStackParamList>();
function GamesNavigator(): React.ReactElement {
  const stackOptions = useStackOptions();
  return (
    <GamesStack.Navigator screenOptions={stackOptions}>
      <GamesStack.Screen name="Games" component={GamesScreen} options={{ title: STR.gamesNav }} />
    </GamesStack.Navigator>
  );
}

// SB-1 (D-#980): the storybook shelf — one stack for staff (StorybooksTab) and guardians
// (GuardianStoriesTab). StoryShelf is first: the initial route takes no params.
const StorybooksStack = createNativeStackNavigator<StorybooksStackParamList>();
function StorybooksNavigator(): React.ReactElement {
  const stackOptions = useStackOptions();
  return (
    <StorybooksStack.Navigator screenOptions={stackOptions}>
      <StorybooksStack.Screen name="StoryShelf" component={StoryShelfScreen} options={{ title: STR.stbTitle }} />
      <StorybooksStack.Screen name="StorySeries" component={StorySeriesScreen} options={({ route }) => ({ title: route.params.title })} />
      <StorybooksStack.Screen name="StoryBook" component={StoryBookScreen} options={({ route }) => ({ title: route.params.title })} />
      <StorybooksStack.Screen name="StoryManage" component={StoryManageScreen} options={{ title: STR.stbManage }} />
      <StorybooksStack.Screen name="StoryDesk" component={StoryDeskScreen} options={{ title: STR.stbDeskNav }} />
      <StorybooksStack.Screen name="StoryChildBooks" component={StoryChildBooksScreen} options={{ title: STR.stbMyBooks }} />
      <StorybooksStack.Screen name="StoryGuardianAccess" component={StoryGuardianAccessScreen} options={{ title: STR.gfaTitleStory }} />
    </StorybooksStack.Navigator>
  );
}

// AS-1 (D-#988): activity sheets — banks, and (AS-2..) the activity corner. ActivityBanks is
// first: the initial route takes no params.
const ActivityStack = createNativeStackNavigator<ActivityStackParamList>();
function ActivityNavigator(): React.ReactElement {
  const stackOptions = useStackOptions();
  return (
    <ActivityStack.Navigator screenOptions={stackOptions}>
      <ActivityStack.Screen name="ActivityBanks" component={ActivityBanksScreen} options={{ title: STR.actNav }} />
      <ActivityStack.Screen name="ActivityGuardianAccess" component={ActivityGuardianAccessScreen} options={{ title: STR.gfaTitleActivity }} />
      <ActivityStack.Screen name="ActivityBank" component={ActivityBankScreen} options={({ route }) => ({ title: route.params.title })} />
      <ActivityStack.Screen name="ActivityCorner" component={ActivityCornerScreen} options={{ title: STR.actCorner }} />
      <ActivityStack.Screen name="ActivityDesk" component={ActivityDeskScreen} options={{ title: STR.actDesk }} />
      <ActivityStack.Screen name="ActivityBatch" component={ActivityBatchScreen} options={{ title: STR.actBatchTitle }} />
      <ActivityStack.Screen name="ActivityHandOut" component={ActivityHandOutScreen} options={{ title: STR.actHandOut }} />
      <ActivityStack.Screen name="ActivityStickers" component={ActivityStickersScreen} options={{ title: STR.actStickers }} />
      <ActivityStack.Screen name="ActivityChildSheets" component={ActivityChildSheetsScreen} options={{ title: STR.actMySheets }} />
    </ActivityStack.Navigator>
  );
}

// AS-3 (D-#988): the guardian side — choose first (the initial route takes no params).
function GuardianActivityNavigator(): React.ReactElement {
  const stackOptions = useStackOptions();
  return (
    <ActivityStack.Navigator screenOptions={stackOptions}>
      <ActivityStack.Screen name="ActivityChoose" component={ActivityChooseScreen} options={{ title: STR.actNav }} />
      <ActivityStack.Screen name="ActivityChildSheets" component={ActivityChildSheetsScreen} options={{ title: STR.actMySheets }} />
    </ActivityStack.Navigator>
  );
}

// সাহায্য ও নির্দেশিকা (prd-help-centre, D-#968): every login, staff and guardian. The home
// is registered first; the guide screen needs a param (never an initial route).
const HelpStack = createNativeStackNavigator<HelpStackParamList>();
function HelpNavigator(): React.ReactElement {
  const stackOptions = useStackOptions();
  return (
    <HelpStack.Navigator screenOptions={stackOptions}>
      <HelpStack.Screen name="HelpHome" component={HelpHomeScreen} options={{ title: STR.hcNav }} />
      <HelpStack.Screen name="HelpGuide" component={HelpGuideScreen} options={{ title: STR.hcGuideTitle }} />
    </HelpStack.Navigator>
  );
}

// --- Drawer (D-#258) -------------------------------------------------------

const Drawer = createDrawerNavigator<TabParamList>();

/** mm:ss for the banner countdown; clamps at zero rather than going negative. */
function remainingLabel(msLeft: number): string {
  const total = Math.max(0, Math.floor(msLeft / 1000));
  const mm = Math.floor(total / 60);
  const ss = total % 60;
  return `${mm}:${ss < 10 ? "0" : ""}${ss}`;
}

/**
 * The View-as banner (VA-1, D-#638). Renders nothing in one's own account.
 *
 * It owns the expiry as well as the display: the borrowed token dies on the server after
 * its TTL, and without this the app would sit in a session whose every request had begun
 * to fail. On reaching zero it hands the Principal their own account back — it does NOT
 * log anyone out, which is the failure mode that would cost real work.
 */
function ViewAsBanner(): React.ReactElement | null {
  const { viewAs, returnToSelf } = useAuth();
  const colors = useColors();
  const [now, setNow] = React.useState(() => Date.now());

  React.useEffect(() => {
    if (!viewAs) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [viewAs]);

  const expired = viewAs !== null && viewAs.expiresAt <= now;
  React.useEffect(() => {
    if (expired) void returnToSelf();
  }, [expired, returnToSelf]);

  if (!viewAs) return null;
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: space(2),
        paddingVertical: space(2),
        paddingHorizontal: space(3),
        backgroundColor: colors.warningContainer,
        borderBottomWidth: 1,
        borderBottomColor: colors.warning,
      }}
      accessibilityRole="alert"
    >
      <Text style={{ fontSize: 16 }}>👁</Text>
      <Text style={{ ...typeScale.bodyStrong, color: colors.textPrimary, flex: 1 }} numberOfLines={1}>
        {STR.viewAsBanner} {viewAs.name}
      </Text>
      <Text style={{ flexShrink: 1, ...typeScale.caption, color: colors.textSecondary }}>
        {remainingLabel(viewAs.expiresAt - now)}
      </Text>
      <Pressable
        onPress={() => void returnToSelf()}
        accessibilityRole="button"
        hitSlop={8}
        style={{
          borderWidth: 1,
          borderColor: colors.warning,
          borderRadius: radius.sm,
          paddingHorizontal: space(2),
          paddingVertical: space(1),
        }}
      >
        <Text style={{ ...typeScale.button, color: colors.textPrimary }}>{STR.viewAsReturn}</Text>
      </Pressable>
    </View>
  );
}

export function AppTabs(): React.ReactElement {
  // `isRole` rather than `role ===` for the gates below (D-#467): with a view mode on it
  // answers for the chosen hat, and with none it answers for EVERY template the login
  // holds — so a teacher who also runs the office desk gets the office-only tabs in the
  // "everything" view instead of only what their primary role template carries.
  const { role, can, isRole, logout, viewAs } = useAuth();
  const colors = useColors();
  // Free Mixing Observation tab (D-#341, owner ruling): a TEACHER sees it ONLY
  // when at least one video is assigned to them; Principal/Office always.
  // The pause ALSO carries the permission: a teacher whose `observation:review` was
  // revoked in the access editor (AC-1) would otherwise fire a query the server refuses,
  // and a refused field comes back `null` inside `data` — which used to crash the whole
  // navigator here. Every gate below therefore reads its list with `?.` too.
  const [freeMixQ] = useQuery({
    query: MY_VIDEO_REVIEWS,
    pause: !can("free_mixing_review:review") || can("free_mixing_review:view_all"),
  });
  // Notes & guides tab (TN-1): P/O always; a TEACHER only when the server says
  // they hold at least one (class × subject) pair — the same probe the picker uses.
  const [teachingNotesQ] = useQuery({
    query: TEACHING_NOTE_MY_SCOPE,
    pause: !can("teaching_notes:view") || can("teaching_notes:view_all"),
  });
  // Permanent left sidebar on laptop/desktop web; slide-over (☰) on phone/narrow.
  const { width } = useWindowDimensions();
  const wide = width >= DRAWER_PERMANENT_MIN_WIDTH;
  // Web-only collapse (shared with the content Screen via SidebarProvider): the ☰
  // flips `collapsed`; the drawer width goes 300↔0 and the body reflows to fill.
  const { collapsed } = useSidebar();

  // PM (D-#790–#801): every tab opens on ANY catalogue action of the screens inside it,
  // so a person the Principal switched an action on for can reach it, and one switched
  // off everywhere loses the tab. Every action is re-gated server-side; hiding a tab is a
  // courtesy, not the gate. GUARDIAN holds no catalogue action, so every staff tab below
  // stays false for guardians.
  const any = (...perms: string[]): boolean => perms.some((p) => can(p));
  const canContent = can("lesson_plans:view");
  const canQuestions = can("question_bank:view");
  const canSets = can("question_sets:view");
  const canTrackers = can("set_tracker:view");
  const canHomework = can("homework:view");
  // Assignment tab: teachers the workspace; Office the rotation schedule + follow-up.
  // Not on assignment:remind alone — the hub's own reads need view or settings, so a
  // remind-only holder would open onto a refusal (owner rule 2026-10-25). Every default
  // holder of remind (Principal, Office) also holds settings.
  const canAssignment = any("assignment:view", "assignment:settings");
  const canReview = any(
    "plan_review:assign", "plan_review:review", "plan_review:approve",
    "question_review:assign", "question_review:view_all", "question_review:review", "question_review:publish",
    "review_program:supervise",
    // H-1: the reviewer hub lives in this tab. Every staff login gets the tab (the Today
    // card opens the hub for a syllabus approver or a work-board review card too); the drawer
    // leaves inside it stay gated by their own permissions (DrawerContent).
  ) || (!!role && role !== "GUARDIAN");
  const canRoutine = can("routine:view");
  const canClassNotes = can("class_note:view");
  const canAttendance = any(
    "attendance:mark", "attendance:view", "attendance:view_all", "attendance:edit", "attendance:assign",
    "staff_attendance:upload",
  );
  const canLibrary = can("library:view");
  const canActivity = can("activity_sheets:view");
  // PQ-4: teachers file print requests; Office/Principal work the queue.
  const canPrint = any("printing:create", "printing:view_all", "printing:process");
  const canChat = can("chat:view");
  // Pop-up notices (D-#852): the sender's tab. Recipients need nothing — the pop-up itself
  // and আমার বার্তা live in every login's Today stack.
  const canPopup = any("popup_notice:view", "popup_notice:send_staff", "popup_notice:send_guardian");
  const canVocab = any("vocab_test:view", "vocab_test:assign");
  // Class Test: any class-test, paper, script or print-queue action (TodayScreen uses the same list).
  const canClassTest = any(
    "class_test:view", "class_test:view_all", "class_test:create", "class_test:register",
    "class_test_question:create", "class_test_question:prepare", "class_test_script:view", "printing:view_all",
  );
  const canComments = any(
    "student_comments:create", "student_comments:view", "student_comments:review", "student_comments:read_status",
    "parents_meeting:view", "parents_meeting:write_notes",
  );
  // Exams EX-1..EX-9 (D-#375–#382): marks/recheck/report cards, or the custody chain.
  const canExams = any(...featureActions("exam_results"), ...featureActions("exam_custody"));
  const canObservation = any(...featureActions("classroom_observation"));
  // Free Mixing Observation: the assigner/board always; a reviewer only once something
  // is actually assigned to them (owner ruling 2026-07-20).
  const canFreeMixing =
    any("free_mixing_review:assign", "free_mixing_review:view_all") ||
    (can("free_mixing_review:review") && (freeMixQ.data?.myVideoReviews?.length ?? 0) > 0);
  // Phonics sound buttons (owner 24 Dec 2026): per-person grant.
  const canPhonics = can("phonics:view");
  // Notes & guides (TN-1): school-wide holders always; a teacher only when their
  // (class × subject) pair set is non-empty.
  const canTeachingNotes =
    can("teaching_notes:view_all") ||
    (can("teaching_notes:view") && (teachingNotesQ.data?.teachingNoteMyScope?.length ?? 0) > 0);
  // Saturday Qur'an-Hifz Revision: the guardian read is a card on the guardian Home tab.
  const canRevision = any("saturday_revision:view", "saturday_revision:view_all");
  const canFinance = any(
    ...featureActions("finance_ledger"), ...featureActions("finance_reports"), ...featureActions("budget"),
    ...featureActions("fee_support"), ...featureActions("qard"), ...featureActions("reconciliation"),
    ...featureActions("fee_projection"),
  );
  // HR/staff tab: every logged-in staff member (Principal/Teacher/Office) — leave
  // + self-service is universal; GUARDIAN never sees it. Admin entries inside are
  // permission-gated per slice and re-checked server-side.
  const canHr = !!role && role !== "GUARDIAN";
  // Today dashboard (UX-4): every staff login lands here; each card inside degrades
  // to empty/zero server-side when the caller lacks the underlying permission.
  const canHome = !!role && role !== "GUARDIAN";
  // F-29: the Admin hub opens on ANY of its cards' actions (AdminHomeScreen gates each card).
  const canAdmin = any(
    "lesson_plans:import", "question_bank:import", "staff_logins:view", "students:view_all",
    "classes_sections:merge_split", "classes_sections:settings",
    "teaching_assignments:assign_class_teacher", "teaching_assignments:assign_homework_checker",
    "teaching_assignments:assign_subject_teacher", "teaching_assignments:assign_supervisor",
    "cover:assign_proxy", "staff_records:view", "guardians:reset_password", "guardians:link",
    "message_templates:view", "access_control:edit", "audit_log:view", "audit_log:view_activity",
    "system_health:view", "routine:settings", "routine:edit_calendar",
  ); // D-#861: the ranking, guardian-claims and guardian-usage cards moved to the Reports tab.
  // Support-book production: gated on the caller's EFFECTIVE permissions, never the
  // role template — `book:*` sits only on the PRINCIPAL template and every
  // illustrator/reviewer/assembler reaches it by AC-1 grant (D-#405), so
  // `roleHasPermission` would hide the tab from everyone who actually works the
  // pipeline. Each leaf inside re-checks its own grant (DrawerContent `perms`), and
  // every resolver re-gates server-side — hiding a tab is a courtesy, not the gate.
  const canSupportBook = any(...featureActions("book_production").filter((p) => p !== "book_production:view"));
  // D-#309: the Reports hub — school-wide oversight reads, Principal/Office by
  // ROLE (the reconciliationReport resolver's own gate; OFFICE holds no tracker:read).
  // D-#467: template-aware, so an OFFICE template added to a teacher actually delivers
  // this tab — a bare `role ===` compared only the primary role and silently hid it.
  // Exam syllabus (SY-1..SY-6): every staff role holds exam:read on its template,
  // so no probe query is needed for the tab itself — one less permission-carrying
  // drawer request, which is the shape that white-screened the app in 791e5fe.
  const canSyllabus = any("exam_syllabus:view", "exam_syllabus:edit");
  const canScholarship = any("scholarship_practice:view", "scholarship_practice:create", "scholarship_practice:enter_results");
  // Phonics Course (staff) — step 2 APP only.
  const canStaffCourse = can("phonics_course:view");
  // F-30: the Reports hub opens on any report leaf's action (DrawerContent gates each leaf).
  const canReports = any(...REPORT_ACTIONS);
  // Mastery tracker (M-0): the catalogue/policy admin. Every staff role holds mastery:read;
  // writes are shown per screen to mastery:manage and re-gated server-side.
  const canMastery = any("mastery:view", "mastery:settings", "mastery:enter_results", "mastery:approve", "mastery:review");
  // GP-2 (D-#68): the GUARDIAN role holds ONLY guardian:read_child, so every
  // staff gate above is false for guardians — the guardian tab set is all they see.
  const canGuardian = can("guardian:read_child");
  // D-#1011: the storybook shelf / activity sheets reach a family only when switched on for them.
  const guardianFeatures = useGuardianFeatures();
  // D-#870: class books — staff by action; guardians get their own tab (GuardianBooksTab).
  const canClassBooks = any("class_books:view", "class_books:manage");
  // Book lifecycle (D-#1596): ships Principal-only; `view` opens the list, each screen gates its own actions.
  const canBookLc = any("book_lifecycle:view", "book_lifecycle:manage", "book_lifecycle:finalize", "book_lifecycle:release");
  // Teachers (switched on by the owner): আমার বই + ভুল জানান.
  const canBookLcTeacher = any("book_lifecycle:teacher_view", "book_lifecycle:report");
  // D-#1620: winter-task booklet review — a named reviewer, and the Principal.
  const canWinterTask = any("winter_task:review", "winter_task:manage");
  // Trip day mode (picnic planner) — trip:view for every teacher/office.
  const canTrip = any("trip:view");
  const canDistribution = can("distribution:view");
  const canStudentList = can("students:directory");
  // Games page: the data is open to every trip:view holder, but for now the owner shows
  // the page to the main admin only.
  const canGames = can("trip:view") && isRole("PRINCIPAL");
  // D-#1030–#1033: exam paper bank — every staff member may be given a paper to review
  // (exam_papers:review is SELF), so the stack mounts for any of its actions.
  const canExamPapers = any("exam_papers:review", "exam_papers:view", "exam_papers:manage", "exam_papers:view_reference", "exam_papers:manage_reference");
  const canQuranExam = any("quran_exam:view", "quran_exam:manage", "quran_exam:examine");
  const canViva = any("viva:view", "viva:manage", "viva:examine");
  // AI-6 (D-#1096/#1104): teachers chat; the Principal also reads every conversation.
  const canAiAssist = any("ai_assist:chat", "ai_assist:read_all_chats");
  // AI Workspace (D-#1208): the Principal at launch; ai_workspace:use is granted from the matrix.
  const canAiWorkspace = any("ai_workspace:use", "ai_workspace:admin");
  // Data assistant (D-#1537): the switch holder; during "View as" the Principal may test the chat
  // as a login without the switch (D-#1570) — the server checks the real person.
  const canDataAssistant = any("data_assistant:use", "data_assistant:connect", "data_assistant:audit") || !!viewAs;

  // Defensive (D-#369): a role-less / unrecognised authed session makes EVERY tab
  // gate false, which would mount an empty Drawer.Navigator and hard-crash the app
  // ("Couldn't find any screens for the navigator" — confirmed via GlitchTip
  // 2026-07-28, a guardian whose me.role came back null). Never render an empty
  // drawer: fall back to a recover-by-re-login screen instead of crashing.
  const hasAnyTab =
    canHome || canContent || canQuestions || canSets || canTrackers || canHomework ||
    canAssignment || canReview || canRoutine || canClassNotes || canAttendance || canPrint || canLibrary ||
    canChat || canPopup || canVocab || canClassTest || canComments || canObservation || canFreeMixing ||
    canPhonics || canTeachingNotes || canRevision || canFinance || canHr || canReports ||
    canSupportBook || canBookLc || canBookLcTeacher || canAdmin || canGuardian || canSyllabus || canScholarship || canMastery || canClassBooks || canWinterTask || canTrip || canQuranExam || canViva || canAiAssist || canAiWorkspace || canDataAssistant || canExamPapers || canStaffCourse || canDistribution || canStudentList;
  if (!hasAnyTab) {
    return (
      <View style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: space(6), backgroundColor: colors.bg }}>
        <ActivityIndicator size="large" color={colors.primary} style={{ marginBottom: space(4) }} />
        <Text style={{ ...typeScale.sectionTitle, color: colors.textPrimary, textAlign: "center", marginBottom: space(3) }}>
          {STR.sessionRecoverTitle}
        </Text>
        <Text style={{ ...typeScale.body, color: colors.textSecondary, textAlign: "center", marginBottom: space(5) }}>
          {STR.sessionRecoverBody}
        </Text>
        <Pressable
          onPress={() => void logout()}
          accessibilityRole="button"
          style={{ backgroundColor: colors.primary, paddingVertical: space(3), paddingHorizontal: space(6), borderRadius: radius.md }}
        >
          <Text style={{ ...typeScale.button, color: colors.onPrimary }}>{STR.sessionRecoverAction}</Text>
        </Pressable>
      </View>
    );
  }

  return (
    <GuardianChildProvider enabled={role === "GUARDIAN"}>
      {/* One myHelpGuides read for every header ? (GlitchTip #77). */}
      <HelpGuidesProvider>
      {/* VA-1 (D-#638): while the Principal is inside someone else's account this sits
          above everything and never scrolls away. Nothing is refused during a View-as
          session (the owner's G6 decision), so being unmistakably told whose account you
          are in IS the safeguard. */}
      <ViewAsBanner />
      <Drawer.Navigator
        // The grouped/collapsible sidebar; route names are unchanged so notification
        // deep-links + cross-screen navigation keep working (see DrawerContent).
        drawerContent={(props) => <DrawerContent {...props} />}
        screenOptions={{
          headerShown: false,
          // Permanent push-sidebar on web (the ☰ collapses it to width 0 so the body
          // reflows to full width); slide-over overlay on phone.
          drawerType: wide ? "permanent" : "front",
          drawerStyle: {
            backgroundColor: colors.surface,
            width: wide ? (collapsed ? 0 : 300) : 300,
            borderRightColor: colors.border,
            borderRightWidth: wide && !collapsed ? 1 : 0,
            overflow: "hidden",
          },
          overlayColor: "rgba(0,0,0,0.4)",
          swipeEdgeWidth: 60,
        }}
      >
        {/* Registered FIRST → the drawer's initial route: staff land on Today (UX-4). */}
        {canHome ? <Drawer.Screen name="HomeTab" component={HomeNavigator} /> : null}
        {/* Next → a guardian lands on their Today too, also in "View as", which adds the data assistant (D-#1570). */}
        {canGuardian ? <Drawer.Screen name="GuardianHomeTab" component={GuardianHomeNavigator} /> : null}
        {canContent ? <Drawer.Screen name="ContentTab" component={ContentNavigator} /> : null}
        {canQuestions ? <Drawer.Screen name="QuestionsTab" component={QuestionsNavigator} /> : null}
        {canSets ? <Drawer.Screen name="SetsTab" component={SetsNavigator} /> : null}
        {canTrackers ? <Drawer.Screen name="TrackersTab" component={TrackersNavigator} /> : null}
        {canHomework ? <Drawer.Screen name="HomeworkTab" component={HomeworkNavigator} /> : null}
        {canAssignment ? <Drawer.Screen name="AssignmentTab" component={AssignmentNavigator} /> : null}
        {canReview ? <Drawer.Screen name="ReviewTab" component={ReviewNavigator} /> : null}
        {canRoutine ? <Drawer.Screen name="RoutineTab" component={RoutineNavigator} /> : null}
        {canAttendance ? <Drawer.Screen name="AttendanceTab" component={AttendanceNavigator} /> : null}
        {/* UX-8: same gate as the DailyNote path (routine:read). */}
        {canClassNotes ? <Drawer.Screen name="ClassNotesTab" component={ClassNotesNavigator} /> : null}
        {canPrint ? <Drawer.Screen name="PrintTab" component={PrintNavigator} /> : null}
        {canDistribution ? <Drawer.Screen name="DistributionTab" component={DistributionNavigator} /> : null}
        {canStudentList ? <Drawer.Screen name="StudentListTab" component={StudentListNavigator} /> : null}
        {/* WB-1 (D-#701): every staff login has a board; GUARDIAN never. */}
        {canHome ? <Drawer.Screen name="WorkBoardTab" component={WorkBoardNavigator} /> : null}
        {canLibrary ? <Drawer.Screen name="LibraryTab" component={LibraryNavigator} /> : null}
        {canLibrary ? <Drawer.Screen name="StorybooksTab" component={StorybooksNavigator} /> : null}
        {canActivity ? <Drawer.Screen name="ActivityTab" component={ActivityNavigator} /> : null}
        {canClassBooks ? <Drawer.Screen name="ClassBooksTab" component={ClassBooksNavigator} /> : null}
        {canWinterTask ? <Drawer.Screen name="WinterTaskTab" component={WinterTaskNavigator} /> : null}
        {canTrip ? <Drawer.Screen name="TripTab" component={TripNavigator} /> : null}
        {canGames ? <Drawer.Screen name="GamesTab" component={GamesNavigator} /> : null}
        {canExamPapers ? <Drawer.Screen name="ExamPapersTab" component={ExamPapersNavigator} /> : null}
        {canQuranExam ? <Drawer.Screen name="QuranExamTab" component={QuranExamNavigator} /> : null}
        {canViva ? <Drawer.Screen name="VivaTab" component={VivaNavigator} /> : null}
        {canAiAssist ? <Drawer.Screen name="AiAssistTab" component={AiAssistNavigator} /> : null}
        {canAiWorkspace ? <Drawer.Screen name="AiWorkspaceTab" component={AiWorkspaceNavigator} /> : null}
        {canDataAssistant ? <Drawer.Screen name="DataAssistantTab" component={DataAssistantNavigator} /> : null}
        {canChat ? <Drawer.Screen name="ChatTab" component={ChatNavigator} /> : null}
        {canPopup ? <Drawer.Screen name="PopupNoticesTab" component={PopupNavigator} /> : null}
        {canVocab ? <Drawer.Screen name="VocabTab" component={VocabNavigator} /> : null}
        {canClassTest ? <Drawer.Screen name="ClassTestTab" component={ClassTestNavigator} /> : null}
        {/* Exams (D-#375) — staff who can read exams; the server re-gates every action. */}
        {canExams ? <Drawer.Screen name="ExamsTab" component={ExamsNavigator} /> : null}
        {canComments ? <Drawer.Screen name="CommentsTab" component={CommentsNavigator} /> : null}
        {canObservation ? <Drawer.Screen name="ObservationTab" component={ObservationNavigator} /> : null}
        {/* Free Mixing Observation (D-#341) — P/O always; a teacher only when assigned. */}
        {canFreeMixing ? <Drawer.Screen name="FreeMixingTab" component={FreeMixingNavigator} /> : null}
        {canPhonics ? <Drawer.Screen name="PhonicsTab" component={PhonicsNavigator} /> : null}
        {canTeachingNotes ? <Drawer.Screen name="TeachingNotesTab" component={TeachingNotesNavigator} /> : null}
        {canSyllabus ? <Drawer.Screen name="SyllabusTab" component={SyllabusNavigator} /> : null}
        {canScholarship ? <Drawer.Screen name="ScholarshipTab" component={ScholarshipNavigator} /> : null}
        {canStaffCourse ? <Drawer.Screen name="StaffCourseTab" component={StaffCourseNavigator} /> : null}
        {canMastery ? <Drawer.Screen name="MasteryTab" component={MasteryNavigator} /> : null}
        {canRevision ? <Drawer.Screen name="RevisionTab" component={RevisionNavigator} /> : null}
        {canFinance ? <Drawer.Screen name="FinanceTab" component={FinanceNavigator} /> : null}
        {canHr ? <Drawer.Screen name="HrTab" component={HrNavigator} /> : null}
        {canReports ? <Drawer.Screen name="ReportsTab" component={ReportsNavigator} /> : null}
        {/* SB-2..SB-4 — effective-permission gate, see canSupportBook above. */}
        {/* D-#1611: the old lesson-JSON module stays registered but has no sidebar entry (its
            drawer group is hidden); S1's footer link opens it for book_production holders. */}
        {canSupportBook ? <Drawer.Screen name="SupportBookTab" component={SupportBookNavigator} /> : null}
        {canBookLc ? <Drawer.Screen name="BookLcTab" component={BookLcNavigator} /> : null}
        {canBookLcTeacher ? <Drawer.Screen name="BookLcTeacherTab" component={BookLcTeacherNavigator} /> : null}
        {canAdmin ? <Drawer.Screen name="AdminTab" component={AdminNavigator} /> : null}
        {canGuardian ? <Drawer.Screen name="GuardianHomeworkTab" component={GuardianHomeworkNavigator} /> : null}
        {canGuardian ? <Drawer.Screen name="GuardianRoutineTab" component={GuardianRoutineNavigator} /> : null}
        {canGuardian ? <Drawer.Screen name="GuardianSyllabusTab" component={GuardianSyllabusNavigator} /> : null}
        {canGuardian ? (
          <Drawer.Screen name="GuardianAssignmentsTab" component={GuardianAssignmentsNavigator} />
        ) : null}
        {canGuardian ? <Drawer.Screen name="GuardianClassTestTab" component={GuardianClassTestNavigator} /> : null}
        {canGuardian ? <Drawer.Screen name="GuardianClassNotesTab" component={GuardianClassNotesNavigator} /> : null}
        {canGuardian ? <Drawer.Screen name="GuardianBooksTab" component={ClassBooksNavigator} /> : null}
        {canGuardian && guardianFeatures.has("STORYBOOKS") ? <Drawer.Screen name="GuardianStoriesTab" component={StorybooksNavigator} /> : null}
        {canGuardian && guardianFeatures.has("ACTIVITY_SHEETS") ? <Drawer.Screen name="GuardianActivityTab" component={GuardianActivityNavigator} /> : null}

        {/* Help is for every login; the server decides which guides each person gets. */}
        <Drawer.Screen name="HelpTab" component={HelpNavigator} />
      </Drawer.Navigator>
      </HelpGuidesProvider>
    </GuardianChildProvider>
  );
}
