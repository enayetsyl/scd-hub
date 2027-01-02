/**
 * Mastery tracker operations — M-0 catalogue, marks, tags, policy, switch
 * (docs/prd-mastery.md §5.1, D-#775–#787).
 *
 * Every field a screen reads is selected here (the QR-10 rule: an unselected field is
 * `undefined` at runtime while TypeScript still believes in it).
 */
import { gql } from "urql";

/** LP-3 (D-#823/#825) — defined first: the trail query below interpolates it. */
export const STUDENT_LESSON_SESSION_FIELDS = `subject classLevel key chapter anchorWord sessionIndex sessionOf titleBn taughtOn absentOn unknownOn presence onLeave`;

export const MASTERY_COVERAGE_QUERY = gql`
  query MasteryCoverage {
    masteryCoverage {
      classToken
      subject
      draftCount
      lockedCount
      retiredCount
      questionTypeCount
    }
  }
`;

export const MASTERY_CATALOGUE_QUERY = gql`
  query MasteryCatalogue($classToken: String!, $subject: String!, $includeRetired: Boolean) {
    masteryCatalogue(classToken: $classToken, subject: $subject, includeRetired: $includeRetired) {
      classToken
      subject
      draftCount
      lockedCount
      retiredCount
      chapters {
        number
        titleBn
        termNote
        outcomeCount
      }
      outcomes {
        code
        chapterNumber
        strand
        labelBn
        labelEn
        sourceText
        nctbCode
        assess
        questionTypeCodes
        homeTipBn
        order
        status
        level
        parentCode
        tagged
        bookRef {
          exercises
        }
      }
      questionTypes {
        code
        labelBn
        marks
        answerForm
        notes
        active
        history {
          marks
          from
        }
      }
    }
  }
`;

export const IMPORT_MASTERY_CATALOGUE = gql`
  mutation ImportMasteryCatalogue($catalogueJson: String!, $apply: Boolean!, $domainsJson: String) {
    importMasteryCatalogue(catalogueJson: $catalogueJson, apply: $apply, domainsJson: $domainsJson) {
      ok
      applied
      classToken
      subject
      status
      errors
      diff {
        added
        changed {
          code
          fields
        }
        unchanged
        removedDrafts
        retired
        qtAdded
        qtMarksChanged {
          code
          from
          to
        }
        qtLabelChanged
        errors
      }
      tree {
        format
        counts {
          domains
          objectives
          subs
          strands
          tagged
          grouping
        }
        coverage {
          exercisesTotal
          mapped
          unmapped {
            ref
            text
            reason
          }
          note
        }
        flags {
          code
          kind
          text
          ownerRuling
        }
        domainsAdded
        domainsChanged
        domainsUnchanged
        roundAction
        round
        kept
        backToProposed
        removedInRedraft
        lockedChanged
        violations
        noop
      }
    }
  }
`;

/** Level names (D-#923) — read ONLY through useMasteryLevelLabels (app/src/lib). */
export const MASTERY_LEVEL_LABELS_QUERY = gql`
  query MasteryLevelLabels {
    masteryLevelLabels {
      resolved {
        domainBn
        objectiveBn
        subBn
        domainEn
        objectiveEn
        subEn
      }
      ownKeys
    }
  }
`;

export const SAVE_MASTERY_LEVEL_LABELS = gql`
  mutation SaveMasteryLevelLabels(
    $domainBn: String
    $objectiveBn: String
    $subBn: String
    $domainEn: String
    $objectiveEn: String
    $subEn: String
  ) {
    saveMasteryLevelLabels(
      domainBn: $domainBn
      objectiveBn: $objectiveBn
      subBn: $subBn
      domainEn: $domainEn
      objectiveEn: $objectiveEn
      subEn: $subEn
    ) {
      resolved {
        domainBn
        objectiveBn
        subBn
        domainEn
        objectiveEn
        subEn
      }
      ownKeys
    }
  }
`;

export const LOCK_MASTERY_CATALOGUE = gql`
  mutation LockMasteryCatalogue($classToken: String!, $subject: String!) {
    lockMasteryCatalogue(classToken: $classToken, subject: $subject)
  }
`;

export const SAVE_MASTERY_OUTCOME = gql`
  mutation SaveMasteryOutcome($code: String!, $labelBn: String, $homeTipBn: String, $questionTypeCodes: [String!], $assess: String) {
    saveMasteryOutcome(code: $code, labelBn: $labelBn, homeTipBn: $homeTipBn, questionTypeCodes: $questionTypeCodes, assess: $assess) {
      code
      labelBn
      homeTipBn
      questionTypeCodes
      assess
    }
  }
`;

export const RETIRE_MASTERY_OUTCOME = gql`
  mutation RetireMasteryOutcome($code: String!) {
    retireMasteryOutcome(code: $code)
  }
`;

export const SAVE_MASTERY_QUESTION_TYPE = gql`
  mutation SaveMasteryQuestionType(
    $classToken: String!
    $subject: String!
    $code: String!
    $labelBn: String!
    $marks: Float
    $answerForm: String
  ) {
    saveMasteryQuestionType(
      classToken: $classToken
      subject: $subject
      code: $code
      labelBn: $labelBn
      marks: $marks
      answerForm: $answerForm
    ) {
      code
      labelBn
      marks
      answerForm
      active
      history {
        marks
        from
      }
    }
  }
`;

export const MASTERY_TAGS_QUERY = gql`
  query MasteryTags {
    masteryTags {
      code
      labelBn
      appliesTo
      effect
      routeStrand
      routeSeq
      level
      questionTypeCodes
      deductionMarks
      allScopes
      scopes {
        classToken
        subject
      }
      system
      active
      order
    }
  }
`;

export const SAVE_MASTERY_TAG = gql`
  mutation SaveMasteryTag($input: MasteryTagInput!) {
    saveMasteryTag(input: $input) {
      code
      active
    }
  }
`;

const POLICY_FIELDS = `
  weakBelowPct weakGapVsSection minQuestionsForVerdict improvingAtPct masteredAtPct
  masteredDistinctQuestions masteredSeparateWeeks revisionFirstWeeks revisionThenWeeks
  reworkIsWeak workReworkIsLight lightSignalsMakeWeak lightSignalWindowWeeks
  sectionTriggerPct sectionTriggerMinAssessments retestAfterDays rubricWeakAtOrBelow rubricGoodAt
  assignmentTotalMarks assignmentMinutes assignmentPartAOn assignmentPartAMarks assignmentPartBMarks
  assignmentMixWeak assignmentMixImproving assignmentMixRevision
  homeworkDraftQuestionsPerObjective homeworkDraftMaxItems extraHomeworkMaxQuestions extraHomeworkIncludeImproving
`;

export const MASTERY_POLICY_QUERY = gql`
  query MasteryPolicy($classToken: String, $subject: String) {
    masteryPolicy(classToken: $classToken, subject: $subject) {
      scopeKey
      ownKeys
      resolved { ${POLICY_FIELDS} }
    }
  }
`;

export const SAVE_MASTERY_POLICY = gql`
  mutation SaveMasteryPolicy($classToken: String, $subject: String, $values: MasteryPolicyInput!) {
    saveMasteryPolicy(classToken: $classToken, subject: $subject, values: $values) {
      scopeKey
      ownKeys
      resolved { ${POLICY_FIELDS} }
    }
  }
`;

export const MASTERY_ENABLEMENTS_QUERY = gql`
  query MasteryEnablements($academicYearId: String!) {
    masteryEnablements(academicYearId: $academicYearId) {
      classToken
      subject
      enabled
      changedAt
    }
  }
`;

export const SET_MASTERY_ENABLEMENT = gql`
  mutation SetMasteryEnablement($academicYearId: String!, $classToken: String!, $subject: String!, $enabled: Boolean!) {
    setMasteryEnablement(academicYearId: $academicYearId, classToken: $classToken, subject: $subject, enabled: $enabled) {
      classToken
      subject
      enabled
    }
  }
`;

export type MasteryCoverageRow = {
  classToken: string;
  subject: string;
  draftCount: number;
  lockedCount: number;
  retiredCount: number;
  questionTypeCount: number;
};

export type MasteryOutcomeRow = {
  code: string;
  chapterNumber: number | null;
  strand: string | null;
  labelBn: string;
  labelEn: string | null;
  sourceText: string;
  nctbCode: string | null;
  assess: string;
  questionTypeCodes: string[];
  homeTipBn: string | null;
  order: number;
  status: string;
  /** OBJECTIVE | SUB; tagged=false is a grouping parent (Question/Rubric is set on its tagged rows). */
  level: string;
  parentCode: string | null;
  tagged: boolean;
  /** Optional: only the catalogue query asks for it (the "practised in chapters" line). */
  bookRef?: { exercises: string[] } | null;
};

export type MasteryQuestionTypeRow = {
  code: string;
  labelBn: string;
  marks: number | null;
  answerForm: string | null;
  notes: string | null;
  active: boolean;
  history: { marks: number; from: string }[];
};

export type MasteryTagRow = {
  code: string;
  labelBn: string;
  appliesTo: string;
  effect: string;
  routeStrand: string | null;
  routeSeq: number | null;
  level: string | null;
  questionTypeCodes: string[];
  deductionMarks: number | null;
  allScopes: boolean;
  scopes: { classToken: string; subject: string }[];
  system: boolean;
  active: boolean;
  order: number;
};

// ---------------------------------------------------------------------------
// M-2 — work sheets, exceptions-only entry, confirmation
// ---------------------------------------------------------------------------

const PAPER_FIELDS = `
  paperId
  source
  title
  sectionId
  classToken
  subject
  date
  hwItemId
  workNo
  classTestId
  extra
  marksOnly
  locked
  entryState
  totalMarks
  rubricLoCodes
  items {
    itemNo
    origin
    qid
    textBn
    loCodes
    chapterNumber
    questionTypeCode
    marks
    stimulusRef
    partLabel
  }
`;

export const MASTERY_PAPERS_PAGE_QUERY = gql`
  query MasteryPapersPage($sectionId: String!, $subject: String!, $page: Int, $pageSize: Int) {
    masteryPapersPage(sectionId: $sectionId, subject: $subject, page: $page, pageSize: $pageSize) {
      total
      page
      pageSize
      rows { ${PAPER_FIELDS} }
    }
  }
`;

export const MASTERY_PAPER_QUERY = gql`
  query MasteryPaper($paperId: String!) {
    masteryPaper(paperId: $paperId) {
      paper { ${PAPER_FIELDS} }
      classTest { classTestId ctId totalMarks examDate status }
      classTestMismatches { studentId name sheetStatus sheetMarks classTestStatus classTestMarks }
      freeLines { kind textBn estMinutes }
      roster {
        studentId
        name
        rollNumber
        schoolId
        earnedMarks
        availableMarks
        freeLinesNotDone
        defaultStatus
        itemNos
        result {
          status
          workRework
          workTags
          note
          items {
            itemNo
            marks
            rework
            tags
          }
          rubric {
            loCode
            step
          }
        }
      }
    }
  }
`;

/** PR-C (D-#1317): the section's class tests a CT sheet can own (no sheet yet). */
export interface MasteryClassTestOption {
  classTestId: string;
  ctId: string;
  testNumber: number;
  examDate: string;
  totalMarks: number;
  status: string;
}

export const MASTERY_CLASS_TEST_OPTIONS_QUERY = gql`
  query MasteryClassTestOptions($sectionId: String!, $subject: String!) {
    masteryClassTestOptions(sectionId: $sectionId, subject: $subject) {
      classTestId
      ctId
      testNumber
      examDate
      totalMarks
      status
    }
  }
`;

/** PR-C (D-#1319): is mastery on for this test, and which sheet owns its totals. */
export interface MasteryClassTestSheetLink {
  enabled: boolean;
  paperId: string | null;
  entryState: string | null;
  sectionId: string | null;
  classLevel: number | null;
  /** AL-6b (AC-F1): mastery is on here but no question sheet is linked (switch on) — a warning, never a block. */
  noSheetWarning?: boolean;
}

export const MASTERY_CLASS_TEST_SHEET_QUERY = gql`
  query MasteryClassTestSheet($classTestId: String!) {
    masteryClassTestSheet(classTestId: $classTestId) {
      enabled
      paperId
      entryState
      sectionId
      classLevel
      noSheetWarning
    }
  }
`;

export const MASTERY_HOMEWORK_OPTIONS_QUERY = gql`
  query MasteryHomeworkOptions($sectionId: String!, $subject: String!) {
    masteryHomeworkOptions(sectionId: $sectionId, subject: $subject) {
      hwItemId
      hwId
      date
      description
    }
  }
`;

export const MASTERY_BANK_QUESTIONS_QUERY = gql`
  query MasteryBankQuestions($loCodes: [String!], $subject: String, $classLevel: Int) {
    questions(loCodes: $loCodes, subject: $subject, classLevel: $classLevel, reviewStatus: "gold", examPool: "exclude", limit: 50) {
      id
      qid
      loCodes
      questionType
      qtCode
      marks
      payloadJson
    }
  }
`;

export const CREATE_MASTERY_PAPER = gql`
  mutation CreateMasteryPaper(
    $sectionId: String!
    $subject: String!
    $source: String!
    $date: String!
    $title: String
    $hwItemId: String
    $classTestId: String
    $items: [MasteryPaperItemInput!]!
    $rubricLoCodes: [String!]
  ) {
    createMasteryPaper(
      sectionId: $sectionId
      subject: $subject
      source: $source
      date: $date
      title: $title
      hwItemId: $hwItemId
      classTestId: $classTestId
      items: $items
      rubricLoCodes: $rubricLoCodes
    ) {
      paperId
    }
  }
`;

export const DELETE_MASTERY_PAPER = gql`
  mutation DeleteMasteryPaper($paperId: String!) {
    deleteMasteryPaper(paperId: $paperId)
  }
`;

export const SAVE_MASTERY_RESULTS = gql`
  mutation SaveMasteryResults($paperId: String!, $rows: [MasteryResultInput!]!) {
    saveMasteryResults(paperId: $paperId, rows: $rows) {
      saved
      evidenceRows
    }
  }
`;

export const CONFIRM_MASTERY_PAPER = gql`
  mutation ConfirmMasteryPaper($paperId: String!) {
    confirmMasteryPaper(paperId: $paperId) {
      paperId
      students
      evidenceRows
      skipped
      behaviourNotes
    }
  }
`;

export type MasteryPaperItemRow = {
  itemNo: number;
  origin: string;
  qid: string | null;
  textBn: string | null;
  loCodes: string[];
  chapterNumber: number | null;
  questionTypeCode: string;
  marks: number;
  /** ক/খ parts (D-#926): the stem this item hangs under, and its letter on this paper. */
  stimulusRef: string | null;
  partLabel: string | null;
};

export type MasteryPaperRow = {
  paperId: string;
  source: string;
  title: string | null;
  sectionId: string;
  classToken: string;
  subject: string;
  date: string;
  hwItemId: string | null;
  /** The homework's / assignment's own number (HW-… / AS-…), beside the sheet's MP-…. */
  workNo?: string | null;
  /** PR-C: the class test whose totals this sheet writes (null when none). */
  classTestId?: string | null;
  /** PR-D: an extra homework for weak children (per-child items). */
  extra?: boolean;
  /** AL-4 (R20): marks per question, no outcomes — confirming writes no evidence. */
  marksOnly?: boolean;
  /** AL-4: the items are locked (the sheet went to print or was issued). */
  locked?: boolean;
  entryState: string;
  totalMarks: number;
  rubricLoCodes: string[];
  items: MasteryPaperItemRow[];
};

/** PR-C: a student whose class-test mark differs from the sheet total (another flow changed it). */
export type MasteryClassTestMismatch = {
  studentId: string;
  name: string;
  sheetStatus: string;
  sheetMarks: number | null;
  classTestStatus: string | null;
  classTestMarks: number | null;
};

export type MasteryResultRow = {
  status: string | null;
  workRework: boolean;
  workTags: string[];
  note: string | null;
  items: { itemNo: number; marks: number | null; rework: boolean; tags: string[] }[];
  rubric: { loCode: string; step: number }[];
};

export type MasteryRosterEntry = {
  studentId: string;
  name: string;
  rollNumber: string | null;
  /** AL-4: the student ID — the grid's order and label (no roll numbers, D-#1463). */
  schoolId?: string | null;
  /** AL-4: the child's cached total from the last confirm / correction. */
  earnedMarks?: number | null;
  availableMarks?: number | null;
  /** AL-4 (R22): the homework's free lines (0-based) the child did not do. */
  freeLinesNotDone?: number[];
  defaultStatus: string;
  /** AS sheets (M-4): the items this student was given; null ⇒ every item. */
  itemNos: number[] | null;
  result: MasteryResultRow | null;
};

// ---------------------------------------------------------------------------
// M-3 — diagnosis views, quality report, exclusion (docs/prd-mastery.md §5.3 / §6.4)
// ---------------------------------------------------------------------------

const STATE_FIELDS = `
  loCode
  labelBn
  chapterNumber
  strand
  state
  since
  lastEvidenceAt
  evidenceCount
  assessments
  earnedPct
  recentPct
  sectionMeanPct
  reworkCount
  reasons
  nextRevisionAt
  inSchoolPending
  level
  parentCode
  domainCode
  earlierSteps { code labelBn classToken crossClass state noData }
`;

/** OT-3: counts per state over a set of tagged rows (+ share mastered / weak). */
const SUMMARY_FIELDS = `counts { state count } total assessed weak mastered masteredPct weakPct`;

const HEAT_COLUMN_FIELDS = `
  loCode
  labelBn
  chapterNumber
  strand
  assessments
  weak
  verdicts
  weakPct
  triggered
  sectionMeanPct
  actionId
  actionStatus
  cells {
    state
    pct
    inSchoolPending
  }
  level
  parentCode
  parentLabelBn
  domainCode
  childCodes
  weakChildCodes
  masteredPct
`;

/** PR-B (D-#1315): earlier-class codes this section has evidence on (paged; empty ⇒ section hidden). */
export interface MasteryEarlierClassRow {
  code: string;
  labelBn: string;
  classToken: string;
  assessed: number;
  weak: number;
  weakStudents: { studentId: string; name: string; rollNumber: string | null }[];
}

export const MASTERY_EARLIER_CLASS_SUMMARY_QUERY = gql`
  query MasteryEarlierClassSummary($sectionId: String!, $subject: String!, $page: Int, $pageSize: Int) {
    masteryEarlierClassSummary(sectionId: $sectionId, subject: $subject, page: $page, pageSize: $pageSize) {
      total
      page
      pageSize
      rows {
        code
        labelBn
        classToken
        assessed
        weak
        weakStudents { studentId name rollNumber }
      }
    }
  }
`;

export const MASTERY_SECTION_HEATMAP_QUERY = gql`
  query MasterySectionHeatmap($sectionId: String!, $subject: String!) {
    masterySectionHeatmap(sectionId: $sectionId, subject: $subject) {
      sectionId
      sectionName
      className
      subject
      triggerPct
      notYetAssessed
      students {
        studentId
        name
        rollNumber
        weakCount
      }
      outcomes { ${HEAT_COLUMN_FIELDS} }
      isTree
      objectiveColumns { ${HEAT_COLUMN_FIELDS} }
      domainColumns { ${HEAT_COLUMN_FIELDS} }
    }
  }
`;

/** OT-5 (D-#950): was the outcome taught in the child's শাখা, and was the child there? */
export type ObjectiveLessonT = {
  loCode: string;
  /** TAUGHT | MISSED | UNKNOWN | NOT_TAUGHT */
  status: string;
  taughtOn: string[];
  absentOn: string[];
  onLeave: boolean;
  /** AL-10 (R11): missed that class with nothing marked since - read "ক্লাস মিস", not WEAK / not assessed (switch on only). */
  classMissed?: boolean;
};
const OBJECTIVE_LESSON_FIELDS = `loCode status taughtOn absentOn onLeave classMissed`;

export const MASTERY_STUDENT_DIAGNOSIS_QUERY = gql`
  query MasteryStudentDiagnosis($studentId: String!, $subject: String!) {
    masteryStudentDiagnosis(studentId: $studentId, subject: $subject) {
      studentId
      name
      rollNumber
      sectionId
      sectionName
      className
      classToken
      subject
      subjects
      sectionSize
      moreWeakThan
      outcomes { ${STATE_FIELDS} }
      objectiveLessons { ${OBJECTIVE_LESSON_FIELDS} }
      isTree
      objectives { code labelBn chapterNumber strand domainCode tagged state childCodes weakChildCodes summary { ${SUMMARY_FIELDS} } }
      domains { code labelBn objectiveCodes state summary { ${SUMMARY_FIELDS} } }
      baseline { loCode labelBn classToken state lastEvidenceAt }
    }
  }
`;

/** OT-3 — the leader dashboard's school-wide roll-up (approvers). */
export const MASTERY_SCHOOL_ROLLUP_QUERY = gql`
  query MasterySchoolRollup($subject: String) {
    masterySchoolRollup(subject: $subject) {
      subject
      subjects
      classes {
        classToken
        sections
        students
        domains { code labelBn objectiveCodes summary { ${SUMMARY_FIELDS} } }
        objectives { code labelBn domainCode chapterNumber tagged childCodes summary { ${SUMMARY_FIELDS} } }
        rows { code labelBn parentCode summary { ${SUMMARY_FIELDS} } }
      }
    }
  }
`;

export const MASTERY_OUTCOME_TRAIL_QUERY = gql`
  query MasteryOutcomeTrail($studentId: String!, $loCode: String!) {
    masteryOutcomeTrail(studentId: $studentId, loCode: $loCode) {
      studentId
      name
      homeTipBn
      parentLabelBn
      domainLabelBn
      bankGold
      bankSeen
      chapterLessons { ${STUDENT_LESSON_SESSION_FIELDS} }
      objectiveLesson { ${OBJECTIVE_LESSON_FIELDS} }
      outcome { ${STATE_FIELDS} }
      history {
        state
        at
        paperId
      }
      rows {
        paperId
        source
        title
        date
        itemNo
        qid
        questionTypeCode
        earned
        available
        rubricStep
        rework
        workRework
        signal
        routed
        excluded
        excludeReason
        tags {
          code
          labelBn
        }
      }
    }
  }
`;

export const MASTERY_QUALITY_PAPERS_PAGE_QUERY = gql`
  query MasteryQualityPapersPage($sectionId: String!, $subject: String!, $page: Int, $pageSize: Int) {
    masteryQualityPapersPage(sectionId: $sectionId, subject: $subject, page: $page, pageSize: $pageSize) {
      total
      page
      pageSize
      rows {
        students
        meanPct
        flagged
        paper { ${PAPER_FIELDS} }
      }
    }
  }
`;

const EXCLUSION_FIELDS = `
  id
  scope
  paperId
  itemNo
  qid
  reason
  at
  byName
`;

export const MASTERY_PAPER_QUALITY_QUERY = gql`
  query MasteryPaperQuality($paperId: String!) {
    masteryPaperQuality(paperId: $paperId) {
      students
      rosterSize
      meanPct
      flagged
      paper { ${PAPER_FIELDS} }
      items {
        itemNo
        students
        facility
        reworkRate
        meanPct
        discrimination
        topMeanPct
        signals
        exclusion { ${EXCLUSION_FIELDS} }
      }
    }
  }
`;

export const EXCLUDE_MASTERY_ITEM = gql`
  mutation ExcludeMasteryItem($paperId: String!, $itemNo: Int!, $scope: String!, $reason: String!) {
    excludeMasteryItem(paperId: $paperId, itemNo: $itemNo, scope: $scope, reason: $reason) { ${EXCLUSION_FIELDS} }
  }
`;

export const REVOKE_MASTERY_EXCLUSION = gql`
  mutation RevokeMasteryExclusion($exclusionId: String!) {
    revokeMasteryExclusion(exclusionId: $exclusionId)
  }
`;

export type MasteryOutcomeStateRow = {
  loCode: string;
  labelBn: string;
  chapterNumber: number | null;
  strand: string | null;
  state: string;
  since: string | null;
  lastEvidenceAt: string | null;
  evidenceCount: number;
  assessments: number;
  earnedPct: number | null;
  recentPct: number | null;
  sectionMeanPct: number | null;
  reworkCount: number;
  reasons: string[];
  nextRevisionAt: string | null;
  /** AL-6b (§3.8): IMPROVING only because the good work was at home — "ক্লাসে যাচাই বাকি". */
  inSchoolPending?: boolean;
  /** OT-3: OBJECTIVE | SUB (a flat row: OBJECTIVE, no parent, no domain). */
  level: string;
  parentCode: string | null;
  domainCode: string | null;
  /** WEAK rows only: each prerequisite with this student's state (D-#927). */
  earlierSteps: MasteryEarlierStep[];
};

export type MasteryEarlierStep = {
  code: string;
  labelBn: string;
  classToken: string;
  crossClass: boolean;
  state: string | null;
  /** Earlier class, no evidence ⇒ "আগের শ্রেণির তথ্য নেই". */
  noData: boolean;
};

export type MasteryStateSummary = {
  counts: { state: string; count: number }[];
  total: number;
  assessed: number;
  weak: number;
  mastered: number;
  masteredPct: number | null;
  weakPct: number | null;
};

export type MasteryRollupObjective = {
  code: string;
  labelBn: string;
  chapterNumber: number | null;
  strand: string | null;
  domainCode: string | null;
  tagged: boolean;
  state: string;
  childCodes: string[];
  weakChildCodes: string[];
  summary: MasteryStateSummary;
};

export type MasteryDomainRollup = {
  code: string | null;
  labelBn: string | null;
  objectiveCodes: string[];
  state: string;
  summary: MasteryStateSummary;
};

export type MasteryHeatColumn = {
  loCode: string;
  labelBn: string;
  chapterNumber: number | null;
  strand: string | null;
  assessments: number;
  weak: number;
  verdicts: number;
  weakPct: number | null;
  triggered: boolean;
  sectionMeanPct: number | null;
  actionId: string | null;
  actionStatus: string | null;
  cells: { state: string; pct: number | null; inSchoolPending?: boolean }[];
  /** OT-3: TAGGED | OBJECTIVE | DOMAIN */
  level: string;
  parentCode: string | null;
  parentLabelBn: string | null;
  domainCode: string | null;
  childCodes: string[];
  weakChildCodes: string[];
  masteredPct: number | null;
};

export type MasterySchoolRollupData = {
  subject: string;
  subjects: string[];
  classes: {
    classToken: string;
    sections: number;
    students: number;
    domains: { code: string | null; labelBn: string | null; objectiveCodes: string[]; summary: MasteryStateSummary }[];
    objectives: { code: string; labelBn: string; domainCode: string | null; chapterNumber: number | null; tagged: boolean; childCodes: string[]; summary: MasteryStateSummary }[];
    rows: { code: string; labelBn: string; parentCode: string | null; summary: MasteryStateSummary }[];
  }[];
};

export type MasteryHeatmap = {
  sectionId: string;
  sectionName: string;
  className: string;
  subject: string;
  triggerPct: number;
  notYetAssessed: number;
  students: { studentId: string; name: string; rollNumber: string | null; weakCount: number }[];
  outcomes: MasteryHeatColumn[];
  isTree: boolean;
  objectiveColumns: MasteryHeatColumn[];
  domainColumns: MasteryHeatColumn[];
};

export type MasteryStudentDiagnosisData = {
  studentId: string;
  name: string;
  rollNumber: string | null;
  sectionId: string;
  sectionName: string;
  className: string;
  classToken: string;
  subject: string;
  subjects: string[];
  sectionSize: number;
  moreWeakThan: number;
  outcomes: MasteryOutcomeStateRow[];
  isTree: boolean;
  objectives: MasteryRollupObjective[];
  domains: MasteryDomainRollup[];
  /** OT-5: per outcome, taught / missed / not taught in class. */
  objectiveLessons: ObjectiveLessonT[];
  /** PR-K: "ভিত্তি যাচাই" rows (earlier-class objectives with evidence); empty ⇒ hidden. */
  baseline: { loCode: string; labelBn: string; classToken: string; state: string; lastEvidenceAt: string | null }[];
};

/** LP-3 (D-#823/#825): one session plan as taught to one child, with presence from day attendance. */
export type StudentLessonSessionT = {
  subject: string;
  classLevel?: number | null;
  key: string;
  chapter: string;
  anchorWord: string;
  sessionIndex: number;
  sessionOf: number;
  titleBn: string;
  taughtOn: string[];
  absentOn: string[];
  unknownOn: string[];
  /** PRESENT | PARTIAL | ABSENT | UNKNOWN */
  presence: string;
  onLeave: boolean;
};

export type MasteryTrailData = {
  studentId: string;
  name: string;
  homeTipBn: string | null;
  /** OT-3: the objective a sub-objective belongs to, and the domain. */
  parentLabelBn: string | null;
  domainLabelBn: string | null;
  bankGold: number;
  bankSeen: number;
  /** LP-3: the outcome's chapter as taught in class (empty = not marked yet). */
  chapterLessons: StudentLessonSessionT[];
  /** OT-5: the outcome's own code as taught in class. */
  objectiveLesson: ObjectiveLessonT | null;
  outcome: MasteryOutcomeStateRow;
  history: { state: string; at: string; paperId: string | null }[];
  rows: {
    paperId: string;
    source: string;
    title: string | null;
    date: string;
    itemNo: number | null;
    qid: string | null;
    questionTypeCode: string | null;
    earned: number;
    available: number;
    rubricStep: number | null;
    rework: boolean;
    workRework: boolean;
    signal: string;
    routed: boolean;
    excluded: boolean;
    excludeReason: string | null;
    tags: { code: string; labelBn: string }[];
  }[];
};

export type MasteryExclusionRow = {
  id: string;
  scope: string;
  paperId: string;
  itemNo: number;
  qid: string | null;
  reason: string;
  at: string;
  byName: string;
};

export type MasteryQualityPaperRow = { students: number; meanPct: number | null; flagged: number; paper: MasteryPaperRow };

export type MasteryPaperQualityData = {
  students: number;
  rosterSize: number;
  meanPct: number | null;
  flagged: number;
  paper: MasteryPaperRow;
  items: {
    itemNo: number;
    students: number;
    facility: number | null;
    reworkRate: number | null;
    meanPct: number | null;
    discrimination: number | null;
    topMeanPct: number | null;
    signals: string[];
    exclusion: MasteryExclusionRow | null;
  }[];
};

// ---------------------------------------------------------------------------
// M-4 — the weekly tailored assignment (docs/prd-mastery.md §5.4 / §6.1)
// ---------------------------------------------------------------------------

const LAYOUT_FIELDS = `
  totalMarks
  minutes
  partAOn
  partAMarks
  partALoCodes
  partBMarks
  mixWeak
  mixImproving
  mixRevision
  questionTypeCodes
`;

const AS_QUESTION_FIELDS = `
  origin
  artifactId
  qid
  textBn
  loCode
  labelBn
  chapterNumber
  questionTypeCode
  marks
  band
  reasonBn
  repeat
`;

const ASSIGNMENT_FIELDS = `
  id
  sectionId
  subject
  classToken
  dueDate
  week
  rememberLayout
  status
  paperId
  asItemId
  countedMinutes
  dayLabel
  dayLabelEn
  mayEdit
  mayFinalise
  suggestion {
    builtBy
    at
    noLessonMarks
    chapters
    excludedHw
    excludedWindow
    excludedSeen
    edited
    needsReviewCount
  }
  layout { ${LAYOUT_FIELDS} }
  partA { ${AS_QUESTION_FIELDS} }
  sheets {
    studentId
    name
    rollNumber
    status
    marks
    items {
      loCode
      labelBn
      band
    }
    warnings {
      code
      loCode
      labelBn
    }
  }
`;

const SHEET_FIELDS = `
  assignmentId
  assignmentStatus
  studentId
  name
  rollNumber
  status
  marks
  targetMarks
  items { ${AS_QUESTION_FIELDS} }
  warnings {
    code
    loCode
    labelBn
  }
  outcomeChoices {
    loCode
    labelBn
    questionTypeCodes
  }
  typeChoices {
    code
    labelBn
    marks
  }
  mayEdit
`;

export const MASTERY_ASSIGNMENT_QUERY = gql`
  query MasteryAssignment($sectionId: String!, $subject: String!, $dueDate: String!) {
    masteryAssignment(sectionId: $sectionId, subject: $subject, dueDate: $dueDate) {
      week
      startingLayout { ${LAYOUT_FIELDS} }
      assignment { ${ASSIGNMENT_FIELDS} }
    }
  }
`;

export const MASTERY_ASSIGNMENT_SHEET_QUERY = gql`
  query MasteryAssignmentSheet($assignmentId: String!, $studentId: String!) {
    masteryAssignmentSheet(assignmentId: $assignmentId, studentId: $studentId) { ${SHEET_FIELDS} }
  }
`;

export const MASTERY_ASSIGNMENT_TRACKER_ITEMS_QUERY = gql`
  query MasteryAssignmentTrackerItems($sectionId: String!, $subject: String!) {
    masteryAssignmentTrackerItems(sectionId: $sectionId, subject: $subject) {
      asItemId
      asId
      dueDate
      description
    }
  }
`;

export const BUILD_MASTERY_ASSIGNMENT = gql`
  mutation BuildMasteryAssignment(
    $sectionId: String!
    $subject: String!
    $dueDate: String!
    $layout: MasteryAssignmentLayoutInput!
    $rememberLayout: Boolean!
    $asItemId: String
  ) {
    buildMasteryAssignment(
      sectionId: $sectionId
      subject: $subject
      dueDate: $dueDate
      layout: $layout
      rememberLayout: $rememberLayout
      asItemId: $asItemId
    ) { ${ASSIGNMENT_FIELDS} }
  }
`;

export const EDIT_MASTERY_ASSIGNMENT_SHEET = gql`
  mutation EditMasteryAssignmentSheet(
    $assignmentId: String!
    $studentId: String!
    $op: String!
    $index: Int
    $loCode: String
    $questionTypeCode: String
    $textBn: String
    $qid: String
  ) {
    editMasteryAssignmentSheet(
      assignmentId: $assignmentId
      studentId: $studentId
      op: $op
      index: $index
      loCode: $loCode
      questionTypeCode: $questionTypeCode
      textBn: $textBn
      qid: $qid
    ) { ${SHEET_FIELDS} }
  }
`;

export const APPROVE_MASTERY_ASSIGNMENT_SHEETS = gql`
  mutation ApproveMasteryAssignmentSheets($assignmentId: String!) {
    approveMasteryAssignmentSheets(assignmentId: $assignmentId) { ${ASSIGNMENT_FIELDS} }
  }
`;

export const SEND_MASTERY_ASSIGNMENT = gql`
  mutation SendMasteryAssignment($assignmentId: String!) {
    sendMasteryAssignment(assignmentId: $assignmentId) { ${ASSIGNMENT_FIELDS} }
  }
`;

export const DELETE_MASTERY_ASSIGNMENT = gql`
  mutation DeleteMasteryAssignment($assignmentId: String!) {
    deleteMasteryAssignment(assignmentId: $assignmentId)
  }
`;

export type MasteryAssignmentLayout = {
  totalMarks: number;
  minutes: number;
  partAOn: boolean;
  partAMarks: number;
  partALoCodes: string[];
  partBMarks: number;
  mixWeak: number;
  mixImproving: number;
  mixRevision: number;
  questionTypeCodes: string[];
};

export type MasteryAssignmentQuestionRow = {
  origin: string;
  artifactId: string | null;
  qid: string | null;
  textBn: string | null;
  loCode: string;
  labelBn: string;
  chapterNumber: number | null;
  questionTypeCode: string;
  marks: number;
  band: string;
  /** AL-7: why the engine picked it; null on a 2026 / teacher-written item. */
  reasonBn?: string | null;
  /** AL-7: a question the শাখা had before, outside the window — shown "আবার". */
  repeat?: boolean | null;
};

export type MasteryAssignmentWarningRow = { code: string; loCode: string | null; labelBn: string | null };

export type MasteryAssignmentData = {
  id: string;
  sectionId: string;
  subject: string;
  classToken: string;
  dueDate: string;
  week: string;
  rememberLayout: boolean;
  status: string;
  paperId: string | null;
  asItemId: string | null;
  /** AL-6b: counted minutes + the Bangla day label, set at finalise with the release switch on. */
  countedMinutes?: number | null;
  dayLabel?: string | null;
  dayLabelEn?: string | null;
  /** AL-8: set by assignmentForReview only (null on a mutation result) — the controls show when true. */
  mayEdit?: boolean | null;
  mayFinalise?: boolean | null;
  /** AL-7: the engine's audit of a draft it built. */
  suggestion?: {
    builtBy: string;
    at: string;
    noLessonMarks: boolean;
    chapters: number[];
    excludedHw: number;
    excludedWindow: number;
    excludedSeen: number;
    edited: boolean;
    needsReviewCount: number;
  } | null;
  layout: MasteryAssignmentLayout;
  partA: MasteryAssignmentQuestionRow[];
  sheets: {
    studentId: string;
    name: string;
    rollNumber: string | null;
    status: string;
    marks: number;
    items: { loCode: string; labelBn: string; band: string }[];
    warnings: MasteryAssignmentWarningRow[];
  }[];
};

export type MasteryAssignmentSheetData = {
  assignmentId: string;
  assignmentStatus: string;
  studentId: string;
  name: string;
  rollNumber: string | null;
  status: string;
  marks: number;
  targetMarks: number;
  items: MasteryAssignmentQuestionRow[];
  warnings: MasteryAssignmentWarningRow[];
  outcomeChoices: { loCode: string; labelBn: string; questionTypeCodes: string[] }[];
  typeChoices: { code: string; labelBn: string; marks: number }[];
  /** AL-8: false = a read-only reader of the week. */
  mayEdit?: boolean | null;
};

// ---------------------------------------------------------------------------
// M-4b — the guardian's view of the weekly assignment (mock G3, D-#783 / #810)
// ---------------------------------------------------------------------------

export const CHILD_MASTERY_ASSIGNMENTS = gql`
  query ChildMasteryAssignments($studentId: String!, $limit: Int) {
    childMasteryAssignments(studentId: $studentId, limit: $limit) {
      id
      subject
      dueDate
      minutes
      totalMarks
      partA {
        n
        textBn
        marks
      }
      partB {
        n
        textBn
        marks
      }
      result {
        earned
        available
        levelWordBn
        note
        notMarked
        rows {
          labelBn
          earned
          available
          again
        }
      }
    }
  }
`;

export type ChildMasteryQuestion = { n: number; textBn: string; marks: number };
export type ChildMasteryAssignment = {
  id: string;
  subject: string;
  dueDate: string;
  minutes: number;
  totalMarks: number;
  partA: ChildMasteryQuestion[];
  partB: ChildMasteryQuestion[];
  result: {
    earned: number;
    available: number;
    /** OT-3: the level the rows are named at (the objective word, D-#923). */
    levelWordBn: string;
    note: string | null;
    notMarked: boolean;
    rows: { labelBn: string; earned: number; available: number; again: boolean }[];
  } | null;
};

// ---------------------------------------------------------------------------
// M-5 — actions: trigger → extra class → re-test → close (docs/prd-mastery.md §5.5)
// ---------------------------------------------------------------------------

const NUMBERS = `
  weakPct
  meanPct
`;

const ACTION_FIELDS = `
  id
  sectionId
  sectionName
  className
  subject
  loCode
  labelBn
  kind
  status
  retestPaperId
  retestConfirmed
  suggestedOutcome
  outcome
  canApprove
  canWork
  objectiveCode
  objectiveLabelBn
  isSub
  weakChildren { code labelBn weak verdicts weakPct triggered }
  lessonGap {
    taught
    weakCount
    missedNames
  }
  trigger {
    at
    weakPct
    weak
    verdicts
    assessments
  }
  plan {
    date
    slotKind
    periodNumber
    teacherName
    attendees
    retestDate
    note
  }
  students {
    studentId
    name
    rollNumber
    stateNow
    weakAtTrigger
    inPlan
    present
    recentPct
    retestPct
  }
  before { ${NUMBERS} }
  after { ${NUMBERS} }
  now { ${NUMBERS} }
  events {
    at
    kind
    byName
    note
  }
`;

export const MASTERY_ACTION_QUERY = gql`
  query MasteryAction($actionId: String!) {
    masteryAction(actionId: $actionId) { ${ACTION_FIELDS} }
  }
`;

export const MASTERY_ACTIONS_PAGE_QUERY = gql`
  query MasteryActionsPage($filter: String!, $sectionId: String, $subject: String, $page: Int, $pageSize: Int) {
    masteryActionsPage(filter: $filter, sectionId: $sectionId, subject: $subject, page: $page, pageSize: $pageSize) {
      total
      page
      pageSize
      rows {
        id
        sectionId
        sectionName
        className
        subject
        loCode
        labelBn
        objectiveLabelBn
        kind
        status
        weakPct
        weak
        verdicts
        assessments
        planDate
        retestDate
        outcome
        createdAt
      }
    }
  }
`;

export const MASTERY_ACTION_COUNTS_QUERY = gql`
  query MasteryActionCounts {
    masteryActionCounts {
      proposed
      running
      retestThisWeek
      closed30
    }
  }
`;

export const DECIDE_MASTERY_ACTION = gql`
  mutation DecideMasteryAction(
    $actionId: String!
    $decision: String!
    $date: String
    $slotKind: String
    $periodNumber: Int
    $attendees: String
    $retestDate: String
    $note: String
  ) {
    decideMasteryAction(
      actionId: $actionId
      decision: $decision
      date: $date
      slotKind: $slotKind
      periodNumber: $periodNumber
      attendees: $attendees
      retestDate: $retestDate
      note: $note
    ) { ${ACTION_FIELDS} }
  }
`;

export const RECORD_MASTERY_EXTRA_CLASS = gql`
  mutation RecordMasteryExtraClass($actionId: String!, $attendance: [MasteryAttendanceInput!]!) {
    recordMasteryExtraClass(actionId: $actionId, attendance: $attendance) { ${ACTION_FIELDS} }
  }
`;

export const BUILD_MASTERY_RETEST = gql`
  mutation BuildMasteryRetest($actionId: String!) {
    buildMasteryRetest(actionId: $actionId) { ${ACTION_FIELDS} }
  }
`;

export const CLOSE_MASTERY_ACTION = gql`
  mutation CloseMasteryAction($actionId: String!, $outcome: String!, $note: String) {
    closeMasteryAction(actionId: $actionId, outcome: $outcome, note: $note) { ${ACTION_FIELDS} }
  }
`;

type Numbers = { weakPct: number | null; meanPct: number | null };

export type MasteryActionData = {
  id: string;
  sectionId: string;
  sectionName: string;
  className: string;
  subject: string;
  loCode: string;
  labelBn: string;
  kind: string;
  status: string;
  retestPaperId: string | null;
  retestConfirmed: boolean;
  suggestedOutcome: string | null;
  outcome: string | null;
  canApprove: boolean;
  canWork: boolean;
  /** OT-3 (§8.1): the objective the outcome belongs to, and its weak children in the শাখা now. */
  objectiveCode: string;
  objectiveLabelBn: string;
  isSub: boolean;
  weakChildren: { code: string; labelBn: string; weak: number; verdicts: number; weakPct: number | null; triggered: boolean }[];
  /** LP-3 (D-#825): the weak students who missed a class of this outcome's chapter. */
  lessonGap: { taught: boolean; weakCount: number; missedNames: string[] };
  trigger: { at: string; weakPct: number; weak: number; verdicts: number; assessments: number };
  plan: {
    date: string | null;
    slotKind: string | null;
    periodNumber: number | null;
    teacherName: string | null;
    attendees: string;
    retestDate: string | null;
    note: string | null;
  } | null;
  students: {
    studentId: string;
    name: string;
    rollNumber: string | null;
    stateNow: string;
    weakAtTrigger: boolean;
    inPlan: boolean;
    present: boolean | null;
    recentPct: number | null;
    retestPct: number | null;
  }[];
  before: Numbers | null;
  after: Numbers | null;
  now: Numbers;
  events: { at: string; kind: string; byName: string | null; note: string | null }[];
};

export type MasteryActionRow = {
  id: string;
  sectionId: string;
  sectionName: string;
  className: string;
  subject: string;
  loCode: string;
  labelBn: string;
  /** OT-3: a sub-objective's objective label. */
  objectiveLabelBn: string | null;
  kind: string;
  status: string;
  weakPct: number;
  weak: number;
  verdicts: number;
  assessments: number;
  planDate: string | null;
  retestDate: string | null;
  outcome: string | null;
  createdAt: string;
};

// ---------------------------------------------------------------------------
// M-6 — the guardian's progress view (mocks G1 / G2 / G4, D-#783 / #812)
// ---------------------------------------------------------------------------

export const CHILD_MASTERY_PROGRESS = gql`
  query ChildMasteryProgress($studentId: String!) {
    childMasteryProgress(studentId: $studentId) {
      subject
      levelWordBn
      assignmentsSent
      counts {
        attention
        improving
        good
        unknown
        classMissed
      }
      attention {
        labelBn
        homeTipBn
      }
      classMissed {
        labelBn
        homeTipBn
      }
      improving {
        labelBn
      }
      schoolDid {
        date
        kind
        labelBn
        status
        present
        retestPct
      }
    }
  }
`;

/** AL-10: the guardian's "এই সপ্তাহ" card - this week's confirmed marks + level word and plain topic lines. */
export const CHILD_WEEK_SUMMARY = gql`
  query ChildWeekSummary($studentId: String!) {
    childWeekSummary(studentId: $studentId) {
      weekKey
      subjects {
        subject
        earned
        available
        pct
        levelBn
        attentionBn
        improvingBn
        practiseBn
        classMissedBn
      }
    }
  }
`;

export type ChildWeekSubjectRow = {
  subject: string;
  earned: number;
  available: number;
  pct: number;
  levelBn: string;
  attentionBn: string[];
  improvingBn: string[];
  practiseBn: string[];
  classMissedBn: string[];
};

export type ChildMasteryProgressRow = {
  subject: string;
  /** The level the counts are at (the objective word from পলিসি, D-#923 / #925). */
  levelWordBn: string;
  assignmentsSent: number;
  counts: { attention: number; improving: number; good: number; unknown: number; classMissed: number };
  attention: { labelBn: string; homeTipBn: string | null }[];
  /** AL-10: topics the child missed in class with nothing marked since ("ক্লাস মিস"). */
  classMissed: { labelBn: string; homeTipBn: string | null }[];
  improving: { labelBn: string }[];
  schoolDid: { date: string; kind: string; labelBn: string; status: string; present: boolean | null; retestPct: number | null }[];
};

// ---------------------------------------------------------------------------
// PR-D (D-#1321–#1326): homework from the lesson taught + extra homework for weak children
// ---------------------------------------------------------------------------

export interface MasteryHomeworkDraftItem {
  origin: "BANK" | "TEACHER";
  artifactId: string | null;
  qid: string | null;
  textBn: string | null;
  loCode: string;
  questionTypeCode: string;
  marks: number;
  fromBook: boolean;
  /** R23 (AL-3): re-offered because no unused question was left ("আবার"). */
  repeat?: boolean;
}

export interface MasteryHomeworkDraft {
  reason: string | null;
  items: MasteryHomeworkDraftItem[];
  rubricCodes: string[];
  gaps: string[];
  leftOut: string[];
  hwItemId: string | null;
}

export const MASTERY_HOMEWORK_DRAFT_QUERY = gql`
  query MasteryHomeworkDraft($sectionId: String!, $subject: String!, $dateKey: String!) {
    masteryHomeworkDraft(sectionId: $sectionId, subject: $subject, dateKey: $dateKey) {
      reason
      items { origin artifactId qid textBn loCode questionTypeCode marks fromBook repeat }
      rubricCodes
      gaps
      leftOut
      hwItemId
    }
  }
`;

export interface MasteryExtraHomeworkStudent {
  studentId: string;
  name: string;
  rollNumber: string | null;
  cause: string | null;
  items: { artifactId: string; qid: string; textBn: string | null; loCode: string; labelBn: string; questionTypeCode: string; marks: number; reasonBn: string }[];
}

export const MASTERY_EXTRA_HOMEWORK_PREVIEW_QUERY = gql`
  query MasteryExtraHomeworkPreview($sectionId: String!, $subject: String!) {
    masteryExtraHomeworkPreview(sectionId: $sectionId, subject: $subject) {
      studentId
      name
      rollNumber
      cause
      items { artifactId qid textBn loCode labelBn questionTypeCode marks reasonBn }
    }
  }
`;

export const CREATE_MASTERY_EXTRA_HOMEWORK = gql`
  mutation CreateMasteryExtraHomework($sectionId: String!, $subject: String!, $date: String!, $sheets: [MasteryExtraHomeworkSheetInput!]!) {
    createMasteryExtraHomework(sectionId: $sectionId, subject: $subject, date: $date, sheets: $sheets) {
      paperId
    }
  }
`;

export const MASTERY_SECTION_SWITCH_QUERY = gql`
  query MasterySectionSwitch($sectionId: String!, $subject: String!) {
    masterySectionSwitch(sectionId: $sectionId, subject: $subject) {
      enabled
      classLevel
    }
  }
`;

// ---------------------------------------------------------------------------
// AL-5 — the 2027 homework screens (docs/prd-academic-loop-2027.md §5 B)
// ---------------------------------------------------------------------------

/** The school's release switch (§3.6) and the rate behind the running minutes (R26). While the switch is off the
 *  homework screens look exactly as they did in 2026. mastery:view; a caller without it reads as "off". */
export const MASTERY_LOOP_POLICY_QUERY = gql`
  query MasteryLoopPolicy {
    masteryPolicy {
      resolved { academicLoop2027On minutesPerMark }
    }
  }
`;

export type MasteryLoopPolicy = { academicLoop2027On: boolean; minutesPerMark: number };

/** AL-6b: the school-wide "সাপ্তাহিক চক্র" keys (§3.5, the S keys without the two integrity ones — those are AL-12). */
export const MASTERY_CYCLE_KEYS = [
  "academicLoop2027On", "weeklyAssignmentHoursCap", "perDayHours", "subjectsPerWeekMin", "subjectsPerWeekMax",
  "minutesPerMark", "asDraftLeadDays", "asDraftHour", "hwMarkDeadlineDays", "asMarkDeadlineDow",
  "termBehindAlertWeeks", "lateMarksMistakeFromTerm", "guardianSummaryDow", "guardianSummaryHour",
] as const;
export const MASTERY_CYCLE_QUERY = gql`
  query MasteryCyclePolicy {
    masteryPolicy {
      resolved { ${MASTERY_CYCLE_KEYS.join(" ")} }
    }
  }
`;

/** The free-line done / not-done grid of one homework (R22): which children have a record, and the lines not done. */
export const HOMEWORK_FREE_LINE_GRID_QUERY = gql`
  query HomeworkFreeLineGrid($hwItemId: String!) {
    homeworkFreeLineGrid(hwItemId: $hwItemId) {
      hwItemId
      hwId
      freeLines { kind textBn estMinutes }
      rows { recordId studentId name schoolId state notDone }
    }
  }
`;

export type HomeworkFreeLineGridRow = { recordId: string; studentId: string; name: string; schoolId: string | null; state: string; notDone: number[] };

export const SAVE_HOMEWORK_FREE_LINE_TICKS = gql`
  mutation SaveHomeworkFreeLineTicks($hwItemId: String!, $rows: [HomeworkFreeLineTickInput!]!) {
    saveHomeworkFreeLineTicks(hwItemId: $hwItemId, rows: $rows)
  }
`;

/** AL-5: the questions the picker may swap in or add — the homework draft's own exclusions already applied
 *  (window, seen, homework share), unused first, an older repeat last. Empty while the release switch is off. */
export const MASTERY_HOMEWORK_CANDIDATES_QUERY = gql`
  query MasteryHomeworkCandidates($sectionId: String!, $subject: String!, $dateKey: String!, $loCodes: [String!]!) {
    masteryHomeworkCandidates(sectionId: $sectionId, subject: $subject, dateKey: $dateKey, loCodes: $loCodes) {
      qid
      textBn
      loCode
      marks
      repeat
    }
  }
`;

// ---------------------------------------------------------------------------
// AL-8 — the weekly-assignment suggestion screens (docs/prd-academic-loop-2027.md §4.5, §4.6)
// ---------------------------------------------------------------------------

export const ASSIGNMENT_SUGGESTION_WEEK_QUERY = gql`
  query AssignmentSuggestionWeek($sectionId: String!, $dueDate: String!) {
    assignmentSuggestionWeek(sectionId: $sectionId, dueDate: $dueDate) {
      week
      dueDate
      deliveryDate
      weekNumber
      hasWeek
      suspended
      canAcceptSwap
      subjects {
        subject
        subjectBn
        teacherId
        teacherName
        state
        assignmentId
        builtBy
        edited
        needsReviewCount
        minutes
        doOnDay
        noLessonMarks
        inRotation
        chapterChoices { chapterNumber objectives }
      }
      swapCard { dropSubject dropSubjectBn addSubject addSubjectBn addWeakPct addWeakRows dropWeakRows }
      dayPlan { FRI SAT overBy dayCap }
    }
  }
`;

export const ASSIGNMENT_LOAD_QUERY = gql`
  query AssignmentLoad($sectionId: String!, $dueDate: String!) {
    assignmentLoad(sectionId: $sectionId, dueDate: $dueDate) {
      week
      dayCap
      thursdayHomework { subject minutes description }
      children {
        studentId
        name
        schoolId
        fri
        sat
        extraFri
        extraSat
        overFri
        overSat
        warn
        subjects { subject fri sat }
      }
    }
  }
`;

export const SUGGEST_ASSIGNMENT = gql`
  mutation SuggestAssignment($sectionId: String!, $dueDate: String!, $subject: String, $rebuild: Boolean) {
    suggestAssignment(sectionId: $sectionId, dueDate: $dueDate, subject: $subject, rebuild: $rebuild) {
      manualSubjects
      items { subject state noLessonMarks needsReviewCount assignment { id } }
    }
  }
`;

export const ACCEPT_ASSIGNMENT_SWAP = gql`
  mutation AcceptAssignmentSwap($sectionId: String!, $dueDate: String!, $dropSubject: String!, $addSubject: String!, $confirmEdited: Boolean) {
    acceptAssignmentSwap(sectionId: $sectionId, dueDate: $dueDate, dropSubject: $dropSubject, addSubject: $addSubject, confirmEdited: $confirmEdited) {
      subject
      state
    }
  }
`;

export const ASSIGNMENT_FOR_REVIEW_QUERY = gql`
  query AssignmentForReview($assignmentId: String!) {
    assignmentForReview(assignmentId: $assignmentId) { ${ASSIGNMENT_FIELDS} }
  }
`;

export const EDIT_MASTERY_ASSIGNMENT_PART_A = gql`
  mutation EditMasteryAssignmentPartA($assignmentId: String!, $op: String!, $index: Int, $qid: String) {
    editMasteryAssignmentPartA(assignmentId: $assignmentId, op: $op, index: $index, qid: $qid) { ${ASSIGNMENT_FIELDS} }
  }
`;

export const ASSIGNMENT_OFFICE_WEEKS_PAGE_QUERY = gql`
  query AssignmentOfficeWeeksPage($dueDate: String!, $page: Int, $pageSize: Int) {
    assignmentOfficeWeeksPage(dueDate: $dueDate, page: $page, pageSize: $pageSize) {
      total
      page
      pageSize
      rows {
        assignmentId
        sectionId
        sectionLabelBn
        subject
        subjectBn
        status
        builtBy
        edited
        needsReviewCount
        minutes
        commentCount
        dueDate
      }
    }
  }
`;

export const ASSIGNMENT_COMMENTS_QUERY = gql`
  query AssignmentComments($assignmentId: String!) {
    assignmentComments(assignmentId: $assignmentId) { id authorName textBn createdAt }
  }
`;

export const ADD_ASSIGNMENT_COMMENT = gql`
  mutation AddAssignmentComment($assignmentId: String!, $text: String!) {
    addAssignmentComment(assignmentId: $assignmentId, text: $text) { id authorName textBn createdAt }
  }
`;

export type AssignmentWeekSubject = {
  subject: string;
  subjectBn: string;
  teacherId: string | null;
  teacherName: string | null;
  state: "NONE" | "DRAFT" | "SENT" | "MANUAL" | "NIL" | "DELIVERED";
  assignmentId: string | null;
  builtBy: string | null;
  edited: boolean;
  needsReviewCount: number;
  minutes: number | null;
  doOnDay: "FRI" | "SAT" | "BOTH" | null;
  noLessonMarks: boolean;
  inRotation: boolean;
  chapterChoices: { chapterNumber: number; objectives: number }[];
};

export type AssignmentSwapCard = {
  dropSubject: string;
  dropSubjectBn: string;
  addSubject: string;
  addSubjectBn: string;
  addWeakPct: number;
  addWeakRows: number;
  dropWeakRows: number;
};

export type AssignmentSuggestionWeek = {
  week: string;
  dueDate: string;
  deliveryDate: string | null;
  weekNumber: number | null;
  hasWeek: boolean;
  suspended: boolean;
  canAcceptSwap: boolean;
  subjects: AssignmentWeekSubject[];
  swapCard: AssignmentSwapCard | null;
  dayPlan: { FRI: number; SAT: number; overBy: number; dayCap: number };
};

export type AssignmentChildLoad = {
  studentId: string;
  name: string;
  schoolId: string | null;
  fri: number;
  sat: number;
  extraFri: number;
  extraSat: number;
  overFri: boolean;
  overSat: boolean;
  warn: boolean;
  subjects: { subject: string; fri: number; sat: number }[];
};

export type AssignmentLoad = {
  week: string;
  dayCap: number;
  thursdayHomework: { subject: string; minutes: number; description: string | null }[];
  children: AssignmentChildLoad[];
};

export type AssignmentOfficeWeekRow = {
  assignmentId: string;
  sectionId: string;
  sectionLabelBn: string;
  subject: string;
  subjectBn: string;
  status: string;
  builtBy: string | null;
  edited: boolean;
  needsReviewCount: number;
  minutes: number | null;
  commentCount: number;
  dueDate: string;
};

export type AssignmentCommentRow = { id: string; authorName: string; textBn: string; createdAt: string };

export const ASSIGNMENT_ADD_CANDIDATES_QUERY = gql`
  query AssignmentAddCandidates($assignmentId: String!, $studentId: String, $filter: String) {
    assignmentAddCandidates(assignmentId: $assignmentId, studentId: $studentId, filter: $filter) {
      qid
      textBn
      loCode
      labelBn
      questionTypeCode
      marks
      repeat
    }
  }
`;

export type AssignmentAddCandidate = {
  qid: string;
  textBn: string | null;
  loCode: string;
  labelBn: string;
  questionTypeCode: string;
  marks: number;
  repeat: boolean;
};
