/**
 * Typed GraphQL operations — hand-authored TypedDocumentNodes that mirror the
 * server resolvers exactly (server/src/modules/**). urql's generic `gql` gives
 * full type inference at every useQuery/useMutation call site with no codegen
 * step. graphql-codegen (client-preset) is the planned replacement (Slice 4
 * step 8); when it lands these documents/types swap out mechanically.
 *
 * Field selections are kept to what each screen renders. List/detail variants
 * use distinct result types so the TS shape never over-claims selected fields.
 */
import { gql } from "urql";
import type { Role } from "@scd/shared";
import { STUDENT_LESSON_SESSION_FIELDS, type StudentLessonSessionT } from "./mastery";

type NoVars = Record<string, never>;

// ===========================================================================
// Auth + identity
// ===========================================================================

export interface MeUser {
  id: string;
  email: string | null;
  phone: string | null;
  role: Role;
  name: string;
  active: boolean;
  homeworkSupervisor: boolean;
}

/** `myPermissions` rides the SAME round-trip as `me` — it is needed at exactly the
 *  moment `me` is (boot, and again after login), and a second request for it would just
 *  be a second chance to be out of sync. Navigation has historically gated on the role
 *  TEMPLATE; that misses per-user grants (AC-1), which is how everyone but the Principal
 *  reaches the book-production screens (D-#405). */
/** `myTemplates` rides the same round-trip: it is what `isRole` reads, so a login holding
 *  both TEACHER and OFFICE answers true to either and sees both surfaces at once. A bare
 *  `role === "OFFICE"` reads only the primary role and would hide half of that. */
export const ME_QUERY = gql<
  { me: MeUser | null; myPermissions: string[]; myTemplates: string[] },
  NoVars
>`
  query Me {
    me { id email phone role name active homeworkSupervisor }
    myPermissions
    myTemplates
  }
`;

export interface AuthResult {
  token: string;
  userId: string;
  role: Role;
  name: string;
}

/** Re-mint the session on every app open (D-#708) — null = the server signed us out. */
export const REFRESH_SESSION = gql<{ refreshSession: AuthResult | null }, NoVars>`
  mutation RefreshSession {
    refreshSession {
      token
      userId
      role
      name
    }
  }
`;

export const STAFF_LOGIN = gql<
  { staffLogin: AuthResult | null },
  { email: string; password: string }
>`
  mutation StaffLogin($email: String!, $password: String!) {
    staffLogin(email: $email, password: $password) {
      token
      userId
      role
      name
    }
  }
`;

/** Guardian family login (J5.2/D-#59) — the app falls back to this when
 *  staffLogin does not match (guardians log in with the family phone). */
export const GUARDIAN_LOGIN = gql<
  { guardianLogin: AuthResult | null },
  { identifier: string; identifierKind: string; password: string }
>`
  mutation GuardianLogin($identifier: String!, $identifierKind: String!, $password: String!) {
    guardianLogin(identifier: $identifier, identifierKind: $identifierKind, password: $password) {
      token
      userId
      role
      name
    }
  }
`;

// ---------------------------------------------------------------------------
// "View as" — the Principal opens someone else's account view (VA-1, D-#638)
// ---------------------------------------------------------------------------

export interface ImpersonationTargetT {
  id: string;
  kind: "STAFF" | "GUARDIAN";
  name: string;
  role: string;
  /** Staff: their sections. Guardian: one line per child, "<নাম> · <শাখা>". */
  lines: string[];
  eligible: boolean;
  reason: string | null;
}

export const IMPERSONATION_TARGETS = gql<
  { impersonationTargets: ImpersonationTargetT[] },
  { kind: string; search?: string | null }
>`
  query ImpersonationTargets($kind: String!, $search: String) {
    impersonationTargets(kind: $kind, search: $search) {
      id
      kind
      name
      role
      lines
      eligible
      reason
    }
  }
`;

// D-#761: the paged picker ViewAsScreen reads; the query above stays for released bundles.
export const IMPERSONATION_TARGETS_PAGE = gql<
  { impersonationTargetsPage: { rows: ImpersonationTargetT[]; total: number; page: number; pageSize: number } },
  { kind: string; search?: string | null; page: number; pageSize: number }
>`
  query ImpersonationTargetsPage($kind: String!, $search: String, $page: Int, $pageSize: Int) {
    impersonationTargetsPage(kind: $kind, search: $search, page: $page, pageSize: $pageSize) {
      rows {
        id
        kind
        name
        role
        lines
        eligible
        reason
      }
      total
      page
      pageSize
    }
  }
`;

export interface ImpersonationResultT {
  token: string;
  userId: string;
  role: string;
  name: string;
  expiresInSeconds: number;
}

export const START_IMPERSONATION = gql<
  { startImpersonation: ImpersonationResultT },
  { targetId: string; targetKind: string }
>`
  mutation StartImpersonation($targetId: String!, $targetKind: String!) {
    startImpersonation(targetId: $targetId, targetKind: $targetKind) {
      token
      userId
      role
      name
      expiresInSeconds
    }
  }
`;

/** Sent with the BORROWED token — it is what stamps the IMPERSONATION_END audit row. */
export const END_IMPERSONATION = gql<{ endImpersonation: boolean }, Record<string, never>>`
  mutation EndImpersonation {
    endImpersonation
  }
`;

// ===========================================================================
// Foundation: subjects / classes / sections / students / scopes
// ===========================================================================

export interface SubjectT {
  id: string;
  code: string;
  nameBn: string;
}

export const SUBJECTS_QUERY = gql<{ subjects: SubjectT[] }, NoVars>`
  query Subjects {
    subjects { id code nameBn }
  }
`;

export interface SectionT {
  id: string;
  code: string;
  nameBn: string;
  active: boolean;
  classTeacherId?: string | null;
  supportTeacherIds?: string[];
  homeworkConfirmerId?: string | null;
  studentCount?: number;
}

export interface ClassT {
  id: string;
  level: number;
  nameBn: string;
  active: boolean;
  sections: SectionT[];
}

export const CLASSES_QUERY = gql<{ classes: ClassT[] }, { academicYearId: string }>`
  query Classes($academicYearId: String!) {
    classes(academicYearId: $academicYearId) {
      id
      level
      nameBn
      active
      sections { id code nameBn active classTeacherId supportTeacherIds homeworkConfirmerId studentCount }
    }
  }
`;

export interface SectionMergeT {
  id: string;
  classId: string;
  combinedSectionId: string;
  sourceSectionIds: string[];
}

export const ACTIVE_SECTION_MERGES_QUERY = gql<{ activeSectionMerges: SectionMergeT[] }, NoVars>`
  query ActiveSectionMerges {
    activeSectionMerges { id classId combinedSectionId sourceSectionIds }
  }
`;

export const MERGE_SECTIONS = gql<
  { mergeSections: { combinedSectionId: string; movedStudents: number; sourceSectionIds: string[] } },
  { classId: string; combinedNameBn?: string | null }
>`
  mutation MergeSections($classId: String!, $combinedNameBn: String) {
    mergeSections(classId: $classId, combinedNameBn: $combinedNameBn) {
      combinedSectionId
      movedStudents
      sourceSectionIds
    }
  }
`;

export const SPLIT_SECTIONS = gql<
  { splitSections: { restoredSections: number; movedStudents: number } },
  { classId: string }
>`
  mutation SplitSections($classId: String!) {
    splitSections(classId: $classId) {
      restoredSections
      movedStudents
    }
  }
`;

export interface AcademicYearT {
  id: string;
  label: string;
  current: boolean;
}

export const ACADEMIC_YEARS_QUERY = gql<{ academicYears: AcademicYearT[] }, NoVars>`
  query AcademicYears {
    academicYears { id label current }
  }
`;

/** Add a new academic year (roster:manage); makeCurrent rolls the school over. */
export const CREATE_ACADEMIC_YEAR = gql<
  { createAcademicYear: AcademicYearT },
  { label: string; makeCurrent?: boolean | null }
>`
  mutation CreateAcademicYear($label: String!, $makeCurrent: Boolean) {
    createAcademicYear(label: $label, makeCurrent: $makeCurrent) { id label current }
  }
`;

/** Set the active academic year (roster:manage). */
export const SET_CURRENT_ACADEMIC_YEAR = gql<
  { setCurrentAcademicYear: AcademicYearT },
  { academicYearId: string }
>`
  mutation SetCurrentAcademicYear($academicYearId: String!) {
    setCurrentAcademicYear(academicYearId: $academicYearId) { id label current }
  }
`;

export interface RoomT {
  id: string;
  code: string;
  nameBn: string;
}

export const ROOMS_QUERY = gql<{ rooms: RoomT[] }, NoVars>`
  query Rooms {
    rooms { id code nameBn }
  }
`;

export interface GuardianContactT {
  id: string;
  name: string;
  phone: string | null;
  relation: string;
  loginEnabled: boolean;
}

export interface StudentT {
  id: string;
  schoolId: string;
  name: string;
  active: boolean;
}

export const STUDENTS_QUERY = gql<
  { studentsInSection: StudentT[] },
  { sectionId: string }
>`
  query Students($sectionId: String!) {
    studentsInSection(sectionId: $sectionId) {
      id
      schoolId
      name
      active
    }
  }
`;

/** Full roster view — the operational fields + linked guardians (read-only). */
export interface RosterStudentT extends StudentT {
  nameBn: string | null;
  gender: string | null;
  dob: string | null;
  phone: string | null;
  address: string | null;
  bloodGroup: string | null;
  guardians: GuardianContactT[];
}

export const ROSTER_QUERY = gql<
  { studentsInSection: RosterStudentT[] },
  { sectionId: string }
>`
  query Roster($sectionId: String!) {
    studentsInSection(sectionId: $sectionId) {
      id
      schoolId
      name
      nameBn
      gender
      dob
      phone
      address
      bloodGroup
      active
      guardians {
        id
        name
        phone
        relation
        loginEnabled
      }
    }
  }
`;

/** A Quran/Arabic group as the student table shows it. */
export interface DirectoryGroupT {
  id: string;
  code: string;
  level: string;
  gender: string;
  nameBn: string;
}

/** One row of the whole-school student table (roster:manage). */
export interface StudentDirectoryRowT {
  id: string;
  schoolId: string;
  name: string;
  nameBn: string | null;
  classId: string;
  classLevel: number | null;
  classNameBn: string | null;
  sectionId: string;
  sectionCode: string | null;
  sectionNameBn: string | null;
  quranGroup: DirectoryGroupT | null;
  arabicGroup: DirectoryGroupT | null;
  guardians: { relation: string; name: string; phone: string }[];
}

export const STUDENT_DIRECTORY_QUERY = gql<{ studentDirectory: StudentDirectoryRowT[] }, Record<string, never>>`
  query StudentDirectory {
    studentDirectory {
      id
      schoolId
      name
      nameBn
      classId
      classLevel
      classNameBn
      sectionId
      sectionCode
      sectionNameBn
      quranGroup {
        id
        code
        level
        gender
        nameBn
      }
      arabicGroup {
        id
        code
        level
        gender
        nameBn
      }
      guardians {
        relation
        name
        phone
      }
    }
  }
`;

// ===========================================================================
// Staff (read-only HR roster — Principal/Office only, staff:manage)
// ===========================================================================

export interface StaffT {
  id: string;
  schoolId: string;
  name: string;
  nameBn: string | null;
  category: string;
  designation: string | null;
  /** Contracted weekly hours as the letter states them, e.g. "25 (5*5)" (D-#584). */
  weeklyHours: string | null;
  /** The bank's routing number — a BEFTN transfer cannot be instructed without it (D-#683). */
  routingNo: string | null;
  employmentType: string;
  employmentStatus: string;
  joiningDate: string | null;
  /** SH-2 (D-#540): null = still on probation. Written only by confirmStaffEmployment. */
  confirmationDate: string | null;
  monthlySalary: number | null;
  paymentMethod: string | null;
  gender: string | null;
  dob: string | null;
  bloodGroup: string | null;
  maritalStatus: string | null;
  qualification: string | null;
  fatherName: string | null;
  motherName: string | null;
  spouseName: string | null;
  phone: string | null;
  whatsapp: string | null;
  email: string | null;
  presentAddress: string | null;
  permanentAddress: string | null;
  biometricId: string | null;
  nid: string | null;
  bankAccount: string | null;
  bankAccountName: string | null;
  bankName: string | null;
  bankBranch: string | null;
  active: boolean;
}

export interface StaffProfileInputT {
  schoolId?: string; name?: string; nameBn?: string; category?: string; designation?: string;
  weeklyHours?: string;
  routingNo?: string;
  employmentType?: string; employmentStatus?: string; joiningDate?: string; biometricId?: string;
  gender?: string; dob?: string; bloodGroup?: string; maritalStatus?: string; nationality?: string;
  qualification?: string; majoredIn?: string; studiedAt?: string; fatherName?: string;
  motherName?: string; spouseName?: string; phone?: string; whatsapp?: string; email?: string;
  presentAddress?: string; permanentAddress?: string; nid?: string; bankAccount?: string;
  bankAccountName?: string; bankName?: string; bankBranch?: string;
  active?: boolean;
}

export const CREATE_STAFF_PROFILE = gql<
  { createStaffProfile: { id: string; name: string; schoolId: string } },
  { input: StaffProfileInputT }
>`
  mutation CreateStaffProfile($input: StaffProfileInput!) {
    createStaffProfile(input: $input) { id name schoolId }
  }
`;

export const UPDATE_STAFF_PROFILE = gql<
  { updateStaffProfile: { id: string; name: string; schoolId: string } },
  { staffProfileId: string; input: StaffProfileInputT }
>`
  mutation UpdateStaffProfile($staffProfileId: String!, $input: StaffProfileInput!) {
    updateStaffProfile(staffProfileId: $staffProfileId, input: $input) { id name schoolId }
  }
`;

export const RESET_USER_PASSWORD = gql<
  {
    resetUserPassword: {
      identifier: string;
      identifierKind: string;
      password: string;
      name: string;
      contextLabel: string;
    };
  },
  { userId: string }
>`
  mutation ResetUserPassword($userId: String!) {
    resetUserPassword(userId: $userId) {
      identifier
      identifierKind
      password
      name
      contextLabel
    }
  }
`;

export const STAFF_QUERY = gql<{ staff: StaffT[] }, { category?: string | null }>`
  query Staff($category: String) {
    staff(category: $category) {
      id
      schoolId
      name
      nameBn
      category
      designation
      weeklyHours
      routingNo
      employmentType
      employmentStatus
      joiningDate
      confirmationDate
      monthlySalary
      paymentMethod
      gender
      dob
      bloodGroup
      maritalStatus
      qualification
      fatherName
      motherName
      spouseName
      phone
      whatsapp
      email
      presentAddress
      permanentAddress
      biometricId
      nid
      bankAccountName
      bankName
      bankBranch
      bankAccount
      active
    }
  }
`;

export interface ScopeGrantT {
  id: string;
  kind: string;
  active: boolean;
  teacherId: string | null;
  classId: string | null;
  sectionId: string | null;
  subjectId: string | null;
  coveringTeacherId: string | null;
  absentTeacherId: string | null;
  startDate: string | null;
  durationDays: number | null;
  proxyStatus: string | null;
  extent: string | null;
  explicitSet: Array<{ classId: string; subjectId: string }> | null;
  /** delegation-only (ACS-1, D-#484). Absent/null = open-ended. The server enforces it
   *  at REQUEST time and leaves `active` true on a lapsed grant (D-#488), so a reader
   *  that trusts `active` alone would offer a class the server then refuses. */
  expiresAt: string | null;
}

const SCOPE_GRANT_FIELDS = `id kind active teacherId classId sectionId subjectId coveringTeacherId absentTeacherId startDate durationDays proxyStatus extent explicitSet { classId subjectId } expiresAt`;

export const MY_SCOPES_QUERY = gql<{ myScopes: ScopeGrantT[] }, NoVars>`
  query MyScopes {
    myScopes { ${SCOPE_GRANT_FIELDS} }
  }
`;

/** Subject codes the caller may act on in a section's workspace (the mutations' own
 *  gate); null = every subject. Drives the not-my-subject fold's read-only state. */
export const MY_WRITABLE_SUBJECTS_QUERY = gql<
  { myWritableSubjects: string[] | null },
  { sectionId: string; tracker: "HOMEWORK" | "ASSIGNMENT" }
>`
  query MyWritableSubjects($sectionId: String!, $tracker: String!) {
    myWritableSubjects(sectionId: $sectionId, tracker: $tracker)
  }
`;

/** Admin proxy-grant list (user:manage) — extend/revoke without pasting ids. */
export const PROXY_GRANTS_QUERY = gql<{ proxyGrants: ScopeGrantT[] }, { activeOnly?: boolean | null }>`
  query ProxyGrants($activeOnly: Boolean) {
    proxyGrants(activeOnly: $activeOnly) { ${SCOPE_GRANT_FIELDS} }
  }
`;

// D-#761: the paged list ScopeGrantScreen reads (also drops grants whose window has ended).
export const PROXY_GRANTS_PAGE_QUERY = gql<
  { proxyGrantsPage: { rows: ScopeGrantT[]; total: number; page: number; pageSize: number } },
  { activeOnly?: boolean | null; page: number; pageSize: number }
>`
  query ProxyGrantsPage($activeOnly: Boolean, $page: Int, $pageSize: Int) {
    proxyGrantsPage(activeOnly: $activeOnly, page: $page, pageSize: $pageSize) {
      rows { ${SCOPE_GRANT_FIELDS} }
      total
      page
      pageSize
    }
  }
`;

/** Subject-teacher (teaching) grants for a section (user:manage). */
export const TEACHING_GRANTS_QUERY = gql<{ teachingGrants: ScopeGrantT[] }, { sectionId: string }>`
  query TeachingGrants($sectionId: String!) {
    teachingGrants(sectionId: $sectionId) { ${SCOPE_GRANT_FIELDS} }
  }
`;

export const GRANT_TEACHING = gql<
  { grantTeaching: { grantId: string } },
  { teacherId: string; sectionId: string; subjectId: string }
>`
  mutation GrantTeaching($teacherId: String!, $sectionId: String!, $subjectId: String!) {
    grantTeaching(teacherId: $teacherId, sectionId: $sectionId, subjectId: $subjectId) { grantId }
  }
`;

export const REVOKE_TEACHING = gql<{ revokeTeaching: boolean }, { grantId: string }>`
  mutation RevokeTeaching($grantId: String!) {
    revokeTeaching(grantId: $grantId)
  }
`;

/** Supervisory (read-oversight) grants for a teacher (user:manage) — D-#262. */
export const SUPERVISORY_GRANTS_QUERY = gql<{ supervisoryGrants: ScopeGrantT[] }, { teacherId?: string | null }>`
  query SupervisoryGrants($teacherId: String) {
    supervisoryGrants(teacherId: $teacherId) { ${SCOPE_GRANT_FIELDS} }
  }
`;

export const GRANT_SUPERVISORY = gql<
  { grantSupervisory: { grantId: string } },
  {
    teacherId: string;
    extent: string;
    subjectId?: string | null;
    classId?: string | null;
    explicitSet?: Array<{ classId: string; subjectId: string }> | null;
  }
>`
  mutation GrantSupervisory(
    $teacherId: String!
    $extent: String!
    $subjectId: String
    $classId: String
    $explicitSet: [SupervisoryPairInput!]
  ) {
    grantSupervisory(
      teacherId: $teacherId
      extent: $extent
      subjectId: $subjectId
      classId: $classId
      explicitSet: $explicitSet
    ) {
      grantId
    }
  }
`;

export const REVOKE_SUPERVISORY = gql<{ revokeSupervisory: boolean }, { grantId: string }>`
  mutation RevokeSupervisory($grantId: String!) {
    revokeSupervisory(grantId: $grantId)
  }
`;

// ===========================================================================
// Content (J1)
// ===========================================================================

export interface ArtifactAddress {
  anchorWord: string;
  number: string;
  title: string | null;
}

/** Light artifact shape for tree/list rows. */
export interface ArtifactListItem {
  id: string;
  docType: string;
  subject: string;
  classLevel: number;
  address: ArtifactAddress;
  curationTag: string;
  reviewStatus: string;
  current: boolean;
  importedAt: string;
  sessionIndex: number | null;
}

export interface ContentTreeChapter {
  anchorWord: string;
  number: string;
  title: string | null;
  artifacts: ArtifactListItem[];
}

export interface ContentTreeNode {
  subject: string;
  classLevel: number;
  chapters: ContentTreeChapter[];
}

export const CONTENT_TREE_QUERY = gql<
  { contentTree: ContentTreeNode[] },
  { subject?: string | null; classLevel?: number | null; currentOnly?: boolean | null }
>`
  query ContentTree($subject: String, $classLevel: Int, $currentOnly: Boolean) {
    contentTree(subject: $subject, classLevel: $classLevel, currentOnly: $currentOnly) {
      subject
      classLevel
      chapters {
        anchorWord
        number
        title
        artifacts {
          id
          docType
          subject
          classLevel
          address { anchorWord number title }
          curationTag
          reviewStatus
          current
          importedAt
          sessionIndex
        }
      }
    }
  }
`;

/** Lesson Plans, one page of chapters — plans only, every filter applied server-side. */
export const CONTENT_TREE_PAGE_QUERY = gql<
  {
    contentTreePage: {
      nodes: ContentTreeNode[];
      totalChapters: number;
      totalPlans: number;
      page: number;
      pageSize: number;
    };
  },
  {
    subject?: string | null;
    classLevel?: number | null;
    currentOnly?: boolean | null;
    docType?: string | null;
    curationTag?: string | null;
    page?: number | null;
  }
>`
  query ContentTreePage(
    $subject: String
    $classLevel: Int
    $currentOnly: Boolean
    $docType: String
    $curationTag: String
    $page: Int
  ) {
    contentTreePage(
      subject: $subject
      classLevel: $classLevel
      currentOnly: $currentOnly
      docType: $docType
      curationTag: $curationTag
      page: $page
    ) {
      totalChapters
      totalPlans
      page
      pageSize
      nodes {
        subject
        classLevel
        chapters {
          anchorWord
          number
          title
          artifacts {
            id
            docType
            subject
            classLevel
            address { anchorWord number title }
            curationTag
            reviewStatus
            current
            importedAt
            sessionIndex
          }
        }
      }
    }
  }
`;

/** Full artifact incl. renderedMarkdown for the plan view (ADR-006: shown as-is). */
export interface ContentArtifactT extends ArtifactListItem {
  renderedMarkdown: string | null;
  priorVersionId: string | null;
  approvedAt: string | null;
  approvalNote: string | null;
  approvalOverride: boolean | null;
}

export const ARTIFACT_QUERY = gql<{ artifact: ContentArtifactT | null }, { id: string }>`
  query Artifact($id: String!) {
    artifact(id: $id) {
      id
      docType
      subject
      classLevel
      address { anchorWord number title }
      curationTag
      reviewStatus
      renderedMarkdown
      current
      priorVersionId
      importedAt
      approvedAt
      approvalNote
      approvalOverride
    }
  }
`;

// ===========================================================================
// Plan review / approval loop (PR-1/PR-2 — D-#38/#39/#40)
// ===========================================================================

/** One review round (mirrors the server ReviewAssignment GraphQL type). */
export interface ReviewAssignmentT {
  id: string;
  docType: string;
  subject: string;
  classLevel: number;
  anchorWord: string;
  addressNumber: string;
  artifactId: string;
  reviewerId: string;
  assignedBy: string;
  assignedAt: string;
  roundNumber: number;
  status: string;
  verdict: string | null;
  feedback: string | null;
  submittedAt: string | null;
  /** Session plans only (D-#704) — which session of the chapter. */
  sessionIndex?: number | null;
  /** planReviewInbox only (null elsewhere). */
  title?: string | null;
  reviewerName?: string | null;
  artifactReviewStatus?: string | null;
  /** planReviewThread only (VN-1): the clips the caller may see on this round. */
  voiceNotes?: ReviewVoiceNoteT[];
}

/** Fields of a review voice clip (VN-1) — defined here so the thread query below can use it. */
const REVIEW_VOICE_NOTE_FIELDS = `id assignmentId fileId mime seconds spot submitted transcript transcriptStatus createdAt`;

export const REVIEW_ASSIGNMENT_FIELDS = `
  id docType subject classLevel anchorWord addressNumber sessionIndex
  artifactId reviewerId assignedBy assignedAt roundNumber status
  verdict feedback submittedAt
`;

/** Teacher's open review queue. */
export const MY_REVIEW_ASSIGNMENTS = gql<{ myReviewAssignments: ReviewAssignmentT[] }, NoVars>`
  query MyReviewAssignments {
    myReviewAssignments { ${REVIEW_ASSIGNMENT_FIELDS} }
  }
`;

/** Principal/Office inbox — submitted rounds awaiting action. */
export const PLAN_REVIEW_INBOX = gql<{ planReviewInbox: ReviewAssignmentT[] }, NoVars>`
  query PlanReviewInbox {
    planReviewInbox { ${REVIEW_ASSIGNMENT_FIELDS} title reviewerName artifactReviewStatus }
  }
`;

/** Full round history for a plan's address (by any artifact version). */
export const PLAN_REVIEW_THREAD = gql<{ planReviewThread: ReviewAssignmentT[] }, { artifactId: string }>`
  query PlanReviewThread($artifactId: String!) {
    planReviewThread(artifactId: $artifactId) { ${REVIEW_ASSIGNMENT_FIELDS} voiceNotes { ${REVIEW_VOICE_NOTE_FIELDS} } }
  }
`;

/** Teacher options for the reviewer-assignment picker (content:assign_review). */
export interface TeacherOptionT {
  id: string;
  name: string;
  phone: string | null;
}

export const TEACHERS_QUERY = gql<{ teachers: TeacherOptionT[] }, NoVars>`
  query Teachers {
    teachers { id name phone }
  }
`;

export const ASSIGN_PLAN_REVIEW = gql<
  { assignPlanReview: ReviewAssignmentT },
  { artifactId: string; reviewerId: string }
>`
  mutation AssignPlanReview($artifactId: String!, $reviewerId: String!) {
    assignPlanReview(artifactId: $artifactId, reviewerId: $reviewerId) { ${REVIEW_ASSIGNMENT_FIELDS} }
  }
`;

export const SUBMIT_PLAN_REVIEW = gql<
  { submitPlanReview: ReviewAssignmentT },
  { assignmentId: string; verdict: string; feedback?: string | null }
>`
  mutation SubmitPlanReview($assignmentId: String!, $verdict: String!, $feedback: String) {
    submitPlanReview(assignmentId: $assignmentId, verdict: $verdict, feedback: $feedback) { ${REVIEW_ASSIGNMENT_FIELDS} }
  }
`;

/** One voice clip on a review round (VN-1, D-#1658). Audio only. `fileId` plays through GET /files/:id. */
export interface ReviewVoiceNoteT {
  id: string;
  assignmentId: string;
  fileId: string;
  mime: string;
  seconds: number;
  spot: string | null;
  /** False = a private draft (the reviewer's own, before Submit). */
  submitted: boolean;
  /** VN-T1: the automatic transcript; set only when transcriptStatus is DONE. */
  transcript?: string | null;
  /** PENDING | DONE | FAILED | QUOTA | NO_KEY | OFF; null before the clip is sent. */
  transcriptStatus?: string | null;
  createdAt: string;
}

/** The caller's view of a round's clips (the reviewer: drafts included; others: sent ones). */
export const REVIEW_VOICE_NOTES = gql<
  { reviewVoiceNotes: ReviewVoiceNoteT[] },
  { assignmentId: string }
>`
  query ReviewVoiceNotes($assignmentId: String!) {
    reviewVoiceNotes(assignmentId: $assignmentId) { ${REVIEW_VOICE_NOTE_FIELDS} }
  }
`;

export const ADD_REVIEW_VOICE_NOTE = gql<
  { addReviewVoiceNote: ReviewVoiceNoteT },
  { assignmentId: string; audioBase64: string; mimeType: string; seconds: number; spot?: string | null }
>`
  mutation AddReviewVoiceNote($assignmentId: String!, $audioBase64: String!, $mimeType: String!, $seconds: Float!, $spot: String) {
    addReviewVoiceNote(assignmentId: $assignmentId, audioBase64: $audioBase64, mimeType: $mimeType, seconds: $seconds, spot: $spot) { ${REVIEW_VOICE_NOTE_FIELDS} }
  }
`;

export const DELETE_REVIEW_VOICE_NOTE = gql<{ deleteReviewVoiceNote: boolean }, { noteId: string }>`
  mutation DeleteReviewVoiceNote($noteId: String!) {
    deleteReviewVoiceNote(noteId: $noteId)
  }
`;

export const CANCEL_PLAN_REVIEW = gql<
  { cancelPlanReview: ReviewAssignmentT },
  { assignmentId: string }
>`
  mutation CancelPlanReview($assignmentId: String!) {
    cancelPlanReview(assignmentId: $assignmentId) { id status }
  }
`;

export interface ApprovePlanResultT {
  artifactId: string;
  reviewStatus: string;
  override: boolean;
}

export const APPROVE_PLAN = gql<
  { approvePlan: ApprovePlanResultT },
  { artifactId: string; overrideReason?: string | null }
>`
  mutation ApprovePlan($artifactId: String!, $overrideReason: String) {
    approvePlan(artifactId: $artifactId, overrideReason: $overrideReason) {
      artifactId
      reviewStatus
      override
    }
  }
`;

/** Principal sign-off of several reviewer-approved plans (no override path). */
export const APPROVE_PLAN_BULK = gql<
  { approvePlanBulk: { okCount: number; failedCount: number; failures: string[] } },
  { artifactIds: string[] }
>`
  mutation ApprovePlanBulk($artifactIds: [String!]!) {
    approvePlanBulk(artifactIds: $artifactIds) { okCount failedCount failures }
  }
`;

// --- Bulk reviewer-assignment + Principal overview (content:assign_review) ---

export interface AssignablePlanT {
  artifactId: string;
  docType: string;
  subject: string;
  classLevel: number;
  anchorWord: string;
  addressNumber: string;
  title: string | null;
  reviewStatus: string;
  currentReviewerId: string | null;
  currentReviewerName: string | null;
  currentAssignmentId: string | null;
  roundStatus: string | null;
  /** Session plans only — the session within its chapter (D-#704). */
  sessionIndex: number | null;
  /** The open round (null when unassigned). */
  roundNumber: number | null;
  verdict: string | null;
  assignedAt: string | null;
  submittedAt: string | null;
}

/** Current plans + their open-round assignment state, for the multi-select picker. */
export const ASSIGNABLE_PLANS = gql<{ assignablePlans: AssignablePlanT[] }, NoVars>`
  query AssignablePlans {
    assignablePlans {
      artifactId docType subject classLevel anchorWord addressNumber title
      reviewStatus currentReviewerId currentReviewerName currentAssignmentId roundStatus
      sessionIndex roundNumber verdict assignedAt submittedAt
    }
  }
`;

/** One page of the plan-review board, filtered server-side. */
export const ASSIGNABLE_PLANS_PAGE = gql<
  { assignablePlansPage: { rows: AssignablePlanT[]; total: number; page: number; pageSize: number } },
  {
    subject?: string | null;
    classLevel?: number | null;
    docType?: string | null;
    state?: string | null;
    reviewerId?: string | null;
    // D-#761: the assign screen's filters + page size.
    reviewStatus?: string | null;
    unassignedOnly?: boolean | null;
    page?: number | null;
    pageSize?: number | null;
  }
>`
  query AssignablePlansPage(
    $subject: String
    $classLevel: Int
    $docType: String
    $state: String
    $reviewerId: String
    $reviewStatus: String
    $unassignedOnly: Boolean
    $page: Int
    $pageSize: Int
  ) {
    assignablePlansPage(
      subject: $subject
      classLevel: $classLevel
      docType: $docType
      state: $state
      reviewerId: $reviewerId
      reviewStatus: $reviewStatus
      unassignedOnly: $unassignedOnly
      page: $page
      pageSize: $pageSize
    ) {
      total page pageSize
      rows {
        artifactId docType subject classLevel anchorWord addressNumber title
        reviewStatus currentReviewerId currentReviewerName currentAssignmentId roundStatus
        sessionIndex roundNumber verdict assignedAt submittedAt
      }
    }
  }
`;

export interface ReviewerLoadT {
  reviewerId: string;
  reviewerName: string;
  assignedCount: number;
  submittedCount: number;
  openCount: number;
}

/** Per-reviewer open-round counts (Principal overview — who has how many). */
export const REVIEWER_ASSIGNMENT_LOAD = gql<{ reviewerAssignmentLoad: ReviewerLoadT[] }, NoVars>`
  query ReviewerAssignmentLoad {
    reviewerAssignmentLoad { reviewerId reviewerName assignedCount submittedCount openCount }
  }
`;

export interface BulkAssignResultT {
  assignedCount: number;
  failedCount: number;
  failures: string[];
}

/** Assign many plans to one reviewer in one call. */
export const ASSIGN_PLAN_REVIEW_BULK = gql<
  { assignPlanReviewBulk: BulkAssignResultT },
  { artifactIds: string[]; reviewerId: string }
>`
  mutation AssignPlanReviewBulk($artifactIds: [String!]!, $reviewerId: String!) {
    assignPlanReviewBulk(artifactIds: $artifactIds, reviewerId: $reviewerId) {
      assignedCount failedCount failures
    }
  }
`;

// --- Plan-review board: change reviewer + bulk unassign (D-#704) ---

export interface PlanReviewMoveResultT {
  moved: number;
  skippedCount: number;
  skipped: string[];
}

/** Hand open, not-yet-reviewed plan rounds to another reviewer (in place). */
export const MOVE_PLAN_REVIEWS = gql<
  { movePlanReviews: PlanReviewMoveResultT },
  { assignmentIds: string[]; toReviewerId: string }
>`
  mutation MovePlanReviews($assignmentIds: [String!]!, $toReviewerId: String!) {
    movePlanReviews(assignmentIds: $assignmentIds, toReviewerId: $toReviewerId) { moved skippedCount skipped }
  }
`;

export interface PlanReviewCancelResultT {
  cancelled: number;
  failedCount: number;
  failures: string[];
}

/** Unassign several open plan rounds at once. */
export const CANCEL_PLAN_REVIEWS = gql<{ cancelPlanReviews: PlanReviewCancelResultT }, { assignmentIds: string[] }>`
  mutation CancelPlanReviews($assignmentIds: [String!]!) {
    cancelPlanReviews(assignmentIds: $assignmentIds) { cancelled failedCount failures }
  }
`;

// ===========================================================================
// Question review & publish loop (QR-2/QR-4, D-#508)
// ===========================================================================

export interface QuestionReviewRoundT {
  id: string;
  artifactId: string;
  qid: string | null;
  subject: string;
  classLevel: number;
  anchorWord: string;
  addressNumber: string;
  reviewerId: string;
  reviewerName: string | null;
  assignedAt: string;
  roundNumber: number;
  status: string;
  verdict: string | null;
  /** The reviewer's rejection reason — OPTIONAL for questions, so often null. */
  reason: string | null;
  submittedAt: string | null;
  questionText: string | null;
  passageTitle: string | null;
  passageText: string | null;
  questionType: string | null;
  /** PR-G: the school question type (QT-…) the question carries, or null. */
  qtCode: string | null;
  marks: number | null;
  topicTag: string | null;
  payloadJson: string | null;
  artifactReviewStatus: string | null;
  artifactSuperseded: boolean;
  /** Marked important (QR-9, D-#550) — the reviewer toggles it from her queue. */
  important: boolean;
  /** Voice clips — only the thread query asks for them (the queue must not fetch clips per card). */
  voiceNotes?: ReviewVoiceNoteT[];
}

export const QUESTION_ROUND_FIELDS = `
  id artifactId qid subject classLevel anchorWord addressNumber
  reviewerId reviewerName assignedAt roundNumber status
  verdict reason submittedAt
  questionText passageTitle passageText questionType qtCode marks topicTag payloadJson
  artifactReviewStatus artifactSuperseded important
`;

/**
 * The reviewer's own queue: assigned first, then already-decided rounds.
 *
 * PAGINATED. This was an unbounded read, and on prod one reviewer held 2,742
 * assigned rounds — 1.77 MB of payloadJson in a single response and 2,742 rows
 * rendered at once, which froze the screen rather than failing it.
 */
/** The reviewer’s own queue, with the QR-11 filter (D-#559). */
export interface MyReviewsVars {
  limit?: number | null;
  offset?: number | null;
  subject?: string | null;
  classLevel?: number | null;
  chapter?: number | null;
  /** The book, only when a subject x class has several (ISLAM class 1) - from the ordered path. */
  anchorWord?: string | null;
  questionType?: string | null;
  /** PR-G: only questions carrying this school question type (QT-…). */
  qtCode?: string | null;
  search?: string | null;
  important?: boolean | null;
  undecided?: boolean | null;
  /** RF-1: one fold - undecided | approved | changes | final (overrides undecided). */
  bucket?: string | null;
}

// The FILTER args only. Kept separate from paging because the COUNT resolver takes the
// filter and NOT limit/offset — bolting all of them into one string is the exact shape
// that broke the Class-test dashboard in prod on 2026-08-03 (see graphqlDocuments.test).
const MY_REVIEWS_FILTER_DEFS = `$subject: String, $classLevel: Int, $chapter: Int, $anchorWord: String,
  $questionType: String, $qtCode: String, $search: String, $important: Boolean, $undecided: Boolean, $bucket: String`;
const MY_REVIEWS_FILTER_USE = `subject: $subject, classLevel: $classLevel, chapter: $chapter, anchorWord: $anchorWord,
  questionType: $questionType, qtCode: $qtCode, search: $search, important: $important, undecided: $undecided, bucket: $bucket`;

export const MY_QUESTION_REVIEWS = gql<
  { myQuestionReviews: QuestionReviewRoundT[] },
  MyReviewsVars
>`
  query MyQuestionReviews($limit: Int, $offset: Int, ${MY_REVIEWS_FILTER_DEFS}) {
    myQuestionReviews(limit: $limit, offset: $offset, ${MY_REVIEWS_FILTER_USE}) { ${QUESTION_ROUND_FIELDS} }
  }
`;

/** The pager’s denominator. Takes the SAME filter as the list — otherwise the screen says
 *  ৫০ / ২৯৫১ over a filtered list holding twelve rows (D-#559). */
export const MY_QUESTION_REVIEW_COUNT = gql<{ myQuestionReviewCount: number }, MyReviewsVars>`
  query MyQuestionReviewCount(${MY_REVIEWS_FILTER_DEFS}) {
    myQuestionReviewCount(${MY_REVIEWS_FILTER_USE})
  }
`;

/**
 * Release an APPROVE_WITH_CONDITION hold (D-#525). This does NOT publish: it opens a fresh
 * round for the SAME reviewer, who checks the condition was actually met. The mutation has
 * existed server-side since fa2f418 with no caller — QR-5 wires it up, because a verdict the
 * Principal can see but not act on is a dead end.
 */
export const CLEAR_QUESTION_CONDITION = gql<
  { clearQuestionCondition: QuestionReviewRoundT },
  { artifactId: string; note?: string | null }
>`
  mutation ClearQuestionCondition($artifactId: String!, $note: String) {
    clearQuestionCondition(artifactId: $artifactId, note: $note) { ${QUESTION_ROUND_FIELDS} }
  }
`;

// --- Question corrections (QR-8, D-#548) ----------------------------------------------

export interface QuestionEditResultT {
  artifactId: string;
  qid: string | null;
  changedFields: string[];
  wasPublished: boolean;
  retiredAt: string | null;
}

const QUESTION_EDIT_FIELDS = `artifactId qid changedFields wasPublished retiredAt`;

export interface QuestionOptionInputT {
  optionId?: string | null;
  text: string;
  isCorrect: boolean;
}

/**
 * Correct a question's content or answer, in place. Any field omitted is left alone, so the
 * screen sends only what it changed. Subject/class/chapter/type are deliberately not here —
 * they are the question's address, and moving one strands review rounds and assembled sets.
 */
export const UPDATE_QUESTION_CONTENT = gql<
  { updateQuestionContent: QuestionEditResultT },
  {
    artifactId: string;
    questionText?: string | null;
    marks?: number | null;
    options?: QuestionOptionInputT[] | null;
    tfAnswer?: boolean | null;
    blanks?: { blankNo: number; accepted: string[] }[] | null;
    answerAccepted?: string[] | null;
    modelNote?: string | null;
  }
>`
  mutation UpdateQuestionContent(
    $artifactId: String!
    $questionText: String
    $marks: Float
    $options: [QuestionOptionInput!]
    $tfAnswer: Boolean
    $blanks: [QuestionBlankInput!]
    $answerAccepted: [String!]
    $modelNote: String
  ) {
    updateQuestionContent(
      artifactId: $artifactId
      questionText: $questionText
      marks: $marks
      options: $options
      tfAnswer: $tfAnswer
      blanks: $blanks
      answerAccepted: $answerAccepted
      modelNote: $modelNote
    ) { ${QUESTION_EDIT_FIELDS} }
  }
`;

/** Soft delete — the question leaves the bank but assembled sets keep resolving. */
export const RETIRE_QUESTION = gql<
  { retireQuestion: QuestionEditResultT },
  { artifactId: string; reason?: string | null }
>`
  mutation RetireQuestion($artifactId: String!, $reason: String) {
    retireQuestion(artifactId: $artifactId, reason: $reason) { ${QUESTION_EDIT_FIELDS} }
  }
`;

export const RESTORE_QUESTION = gql<
  { restoreQuestion: QuestionEditResultT },
  { artifactId: string }
>`
  mutation RestoreQuestion($artifactId: String!) {
    restoreQuestion(artifactId: $artifactId) { ${QUESTION_EDIT_FIELDS} }
  }
`;

// --- Reviewer progress (QR-5, D-#537) -------------------------------------------------

/** The five buckets the progress screen counts and drills into. */
export const REVIEWER_BUCKETS = [
  "PENDING",
  "APPROVE",
  "APPROVE_WITH_CONDITION",
  "CHANGES_REQUESTED",
  "CANCELLED",
] as const;
export type ReviewerBucketT = (typeof REVIEWER_BUCKETS)[number];

export interface QuestionReviewerProgressT {
  reviewerId: string;
  reviewerName: string | null;
  assigned: number;
  pending: number;
  approved: number;
  approvedWithCondition: number;
  rejected: number;
  cancelled: number;
  decided: number;
}

/** "Who did I give what to, and how did they rule?" — counted by VERDICT, so a decision
 *  keeps counting after the Principal has published the question it was about. */
export const QUESTION_REVIEWER_PROGRESS = gql<
  { questionReviewerProgress: QuestionReviewerProgressT[] },
  { classLevel?: number | null; subject?: string | null; chapter?: number | null }
>`
  query QuestionReviewerProgress($classLevel: Int, $subject: String, $chapter: Int) {
    questionReviewerProgress(classLevel: $classLevel, subject: $subject, chapter: $chapter) {
      reviewerId reviewerName assigned pending
      approved approvedWithCondition rejected cancelled decided
    }
  }
`;

/** How much of a subject has been put into review AT ALL, and how far it got (QR-13, D-#567). */
export interface QuestionCoverageT {
  inBank: number;
  assigned: number;
  notAssigned: number;
  reviewed: number;
  published: number;
}

export const QUESTION_COVERAGE = gql<
  { questionCoverage: QuestionCoverageT },
  { classLevel?: number | null; subject?: string | null; chapter?: number | null }
>`
  query QuestionCoverage($classLevel: Int, $subject: String, $chapter: Int) {
    questionCoverage(classLevel: $classLevel, subject: $subject, chapter: $chapter) {
      inBank assigned notAssigned reviewed published
    }
  }
`;

/** The drill-down behind one counter. PAGINATED — these rows carry payloadJson. */
export const QUESTION_REVIEWER_ROUNDS = gql<
  { questionReviewerRounds: QuestionReviewRoundT[] },
  {
    reviewerId: string;
    bucket: string;
    classLevel?: number | null;
    subject?: string | null;
    limit?: number | null;
    offset?: number | null;
  }
>`
  query QuestionReviewerRounds(
    $reviewerId: String!
    $bucket: String!
    $classLevel: Int
    $subject: String
    $limit: Int
    $offset: Int
  ) {
    questionReviewerRounds(
      reviewerId: $reviewerId
      bucket: $bucket
      classLevel: $classLevel
      subject: $subject
      limit: $limit
      offset: $offset
    ) { ${QUESTION_ROUND_FIELDS} }
  }
`;

/** The drill-down pager's denominator. */
export const QUESTION_REVIEWER_ROUND_COUNT = gql<
  { questionReviewerRoundCount: number },
  { reviewerId: string; bucket: string; classLevel?: number | null; subject?: string | null }
>`
  query QuestionReviewerRoundCount(
    $reviewerId: String!
    $bucket: String!
    $classLevel: Int
    $subject: String
  ) {
    questionReviewerRoundCount(
      reviewerId: $reviewerId
      bucket: $bucket
      classLevel: $classLevel
      subject: $subject
    )
  }
`;

/** Principal lists: verdict=APPROVE is the publish queue, CHANGES_REQUESTED the rejected list. */
/** One verdict across a multi-selection of the reviewer's own rounds (D-#527). The server
 *  refuses APPROVE_WITH_CONDITION here — a condition belongs to ONE question. */
export const SUBMIT_QUESTION_REVIEW_BULK = gql<
  { submitQuestionReviewBulk: { okCount: number; failedCount: number; failures: string[] } },
  { assignmentIds: string[]; verdict: string; reason?: string | null }
>`
  mutation SubmitQuestionReviewBulk($assignmentIds: [String!]!, $verdict: String!, $reason: String) {
    submitQuestionReviewBulk(assignmentIds: $assignmentIds, verdict: $verdict, reason: $reason) {
      okCount failedCount failures
    }
  }
`;
/** The publish inbox. Filterable on the same axes as the assign screen and PAGINATED
 *  (QR-6) — it was an unbounded read of every submitted round in the school. */
export interface InboxFilterT {
  verdict?: string | null;
  subject?: string | null;
  classLevel?: number | null;
  chapter?: number | null;
  questionType?: string | null;
  search?: string | null;
}

export const QUESTION_REVIEW_INBOX = gql<
  { questionReviewInbox: QuestionReviewRoundT[] },
  InboxFilterT & { limit?: number | null; offset?: number | null }
>`
  query QuestionReviewInbox(
    $verdict: String
    $subject: String
    $classLevel: Int
    $chapter: Int
    $questionType: String
    $search: String
    $limit: Int
    $offset: Int
  ) {
    questionReviewInbox(
      verdict: $verdict
      subject: $subject
      classLevel: $classLevel
      chapter: $chapter
      questionType: $questionType
      search: $search
      limit: $limit
      offset: $offset
    ) { ${QUESTION_ROUND_FIELDS} }
  }
`;

/** The pager's denominator — and the number the publish-all confirmation quotes. */
export const QUESTION_REVIEW_INBOX_COUNT = gql<
  { questionReviewInboxCount: number },
  InboxFilterT
>`
  query QuestionReviewInboxCount(
    $verdict: String
    $subject: String
    $classLevel: Int
    $chapter: Int
    $questionType: String
    $search: String
  ) {
    questionReviewInboxCount(
      verdict: $verdict
      subject: $subject
      classLevel: $classLevel
      chapter: $chapter
      questionType: $questionType
      search: $search
    )
  }
`;

/**
 * Publish everything matching the current filter (QR-6). The server takes the SAME filter
 * the list and the count take, so the number in the confirmation is the number that
 * publishes — which matters here more than anywhere else, because nothing demotes a
 * published question. `remaining` is non-zero when the batch hit its per-call ceiling.
 */
export const PUBLISH_QUESTIONS_MATCHING = gql<
  {
    publishQuestionsMatching: {
      okCount: number;
      failedCount: number;
      remaining: number;
      failures: string[];
    };
  },
  InboxFilterT & { verdict: string }
>`
  mutation PublishQuestionsMatching(
    $verdict: String!
    $subject: String
    $classLevel: Int
    $chapter: Int
    $questionType: String
    $search: String
  ) {
    publishQuestionsMatching(
      verdict: $verdict
      subject: $subject
      classLevel: $classLevel
      chapter: $chapter
      questionType: $questionType
      search: $search
    ) { okCount failedCount remaining failures }
  }
`;

export const QUESTION_REVIEW_THREAD = gql<
  { questionReviewThread: QuestionReviewRoundT[] },
  { artifactId: string }
>`
  query QuestionReviewThread($artifactId: String!) {
    questionReviewThread(artifactId: $artifactId) { ${QUESTION_ROUND_FIELDS} voiceNotes { ${REVIEW_VOICE_NOTE_FIELDS} } }
  }
`;

export interface AssignableQuestionT {
  artifactId: string;
  qid: string | null;
  subject: string;
  classLevel: number;
  anchorWord: string;
  addressNumber: string;
  questionText: string | null;
  questionType: string | null;
  marks: number | null;
  topicTag: string | null;
  reviewStatus: string;
  currentReviewerId: string | null;
  currentReviewerName: string | null;
  currentAssignmentId: string | null;
  roundStatus: string | null;
}

export const ASSIGNABLE_QUESTIONS = gql<
  { assignableQuestions: AssignableQuestionT[] },
  { subject?: string | null; classLevel?: number | null; search?: string | null; limit?: number | null }
>`
  query AssignableQuestions($subject: String, $classLevel: Int, $search: String, $limit: Int) {
    assignableQuestions(subject: $subject, classLevel: $classLevel, search: $search, limit: $limit) {
      artifactId qid subject classLevel anchorWord addressNumber
      questionText questionType marks topicTag reviewStatus
      currentReviewerId currentReviewerName currentAssignmentId roundStatus
    }
  }
`;

/** D-#761: the paged picker — every match reachable, `total` is the real count. */
export const ASSIGNABLE_QUESTIONS_PAGE = gql<
  { assignableQuestionsPage: { rows: AssignableQuestionT[]; total: number; page: number; pageSize: number } },
  { subject?: string | null; classLevel?: number | null; search?: string | null; page?: number | null; pageSize?: number | null }
>`
  query AssignableQuestionsPage($subject: String, $classLevel: Int, $search: String, $page: Int, $pageSize: Int) {
    assignableQuestionsPage(subject: $subject, classLevel: $classLevel, search: $search, page: $page, pageSize: $pageSize) {
      total page pageSize
      rows {
        artifactId qid subject classLevel anchorWord addressNumber
        questionText questionType marks topicTag reviewStatus
        currentReviewerId currentReviewerName currentAssignmentId roundStatus
      }
    }
  }
`;

export interface QuestionBulkResultT {
  okCount: number;
  failedCount: number;
  failures: string[];
}

export const ASSIGN_QUESTION_REVIEW_BULK = gql<
  { assignQuestionReviewBulk: QuestionBulkResultT },
  { artifactIds: string[]; reviewerId: string }
>`
  mutation AssignQuestionReviewBulk($artifactIds: [String!]!, $reviewerId: String!) {
    assignQuestionReviewBulk(artifactIds: $artifactIds, reviewerId: $reviewerId) {
      okCount failedCount failures
    }
  }
`;

/** Accept or reject. `reason` is optional even on CHANGES_REQUESTED (Q2.4). */
export const ASSIGN_QUESTION_REVIEW_BY_CHAPTER = gql<
  {
    assignQuestionReviewByChapter: {
      assigned: number;
      skippedPublished: number;
      skippedReviewed: number;
      skippedOpenRound: number;
      total: number;
    };
  },
  { subject: string; classLevel: number; chapters: number[]; reviewerId: string }
>`
  mutation AssignQuestionReviewByChapter(
    $subject: String!
    $classLevel: Int!
    $chapters: [Int!]!
    $reviewerId: String!
  ) {
    assignQuestionReviewByChapter(
      subject: $subject
      classLevel: $classLevel
      chapters: $chapters
      reviewerId: $reviewerId
    ) {
      assigned
      skippedPublished
      skippedReviewed
      skippedOpenRound
      total
    }
  }
`;

/** Move whole chapters from one reviewer to another (QR-15, D-#650). Untouched rounds only. */
export const MOVE_QUESTION_REVIEW_CHAPTER = gql<
  {
    moveQuestionReviewChapter: {
      moved: number;
      skippedDecided: number;
      held: number;
      chapters: number[];
    };
  },
  {
    subject: string;
    classLevel: number;
    chapters: number[];
    fromReviewerId: string;
    toReviewerId: string;
  }
>`
  mutation MoveQuestionReviewChapter(
    $subject: String!
    $classLevel: Int!
    $chapters: [Int!]!
    $fromReviewerId: String!
    $toReviewerId: String!
  ) {
    moveQuestionReviewChapter(
      subject: $subject
      classLevel: $classLevel
      chapters: $chapters
      fromReviewerId: $fromReviewerId
      toReviewerId: $toReviewerId
    ) {
      moved
      skippedDecided
      held
      chapters
    }
  }
`;

export const SUBMIT_QUESTION_REVIEW = gql<
  { submitQuestionReview: QuestionReviewRoundT },
  { assignmentId: string; verdict: string; reason?: string | null }
>`
  mutation SubmitQuestionReview($assignmentId: String!, $verdict: String!, $reason: String) {
    submitQuestionReview(assignmentId: $assignmentId, verdict: $verdict, reason: $reason) {
      ${QUESTION_ROUND_FIELDS}
    }
  }
`;

export interface PublishQuestionResultT {
  artifactId: string;
  reviewStatus: string;
  override: boolean;
}

/** Publish one question. `overrideReason` is REQUIRED to publish a rejected/draft one. */
export const PUBLISH_QUESTION = gql<
  { publishQuestion: PublishQuestionResultT },
  { artifactId: string; overrideReason?: string | null }
>`
  mutation PublishQuestion($artifactId: String!, $overrideReason: String) {
    publishQuestion(artifactId: $artifactId, overrideReason: $overrideReason) {
      artifactId reviewStatus override
    }
  }
`;

export const PUBLISH_QUESTION_BULK = gql<
  { publishQuestionBulk: QuestionBulkResultT },
  { artifactIds: string[] }
>`
  mutation PublishQuestionBulk($artifactIds: [String!]!) {
    publishQuestionBulk(artifactIds: $artifactIds) { okCount failedCount failures }
  }
`;

// ===========================================================================
// Questions (J2)
// ===========================================================================

export interface QuestionListItem {
  id: string;
  subject: string;
  classLevel: number;
  qid: string | null;
  topicTag: string | null;
  questionType: string | null;
  /** Exercise family code (D-#511), e.g. QCAT-SOBDARTH. Null on older imports. */
  category: string | null;
  /** PR-G: the school question type (QT-…) the question carries, or null. */
  qtCode: string | null;
  paperRole: string | null;
  bloomLevel: string | null;
  difficulty: string | null;
  marks: number | null;
  curationTag: string;
  reviewStatus: string;
  /** Marked important (QR-9, D-#550) — shown as a gold tag; everyone sees it. */
  important: boolean;
  /** Held for the exam papers (PR-I, D-#1408) — shown as a badge; everyone sees it. */
  examPool: boolean;
  /** Soft-deleted (D-#548). Only present under the retired lens (D-#558). */
  retired: boolean;
  /** Full payload JSON — list rows read question_text from it. */
  payloadJson: string;
  /** The passage the question is built on; `passageProblem`: MISSING | PICTURES. */
  passageTitle: string | null;
  passageText: string | null;
  passageProblem: string | null;
}

export interface QuestionsVars {
  subject?: string | null;
  classLevel?: number | null;
  topicTags?: string[] | null;
  questionTypes?: string[] | null;
  chapters?: number[] | null;
  category?: string | null;
  /** PR-G: only questions carrying this school question type (QT-…). */
  qtCode?: string | null;
  bloomLevel?: string | null;
  difficulty?: string | null;
  paperRole?: string | null;
  marksMin?: number | null;
  marksMax?: number | null;
  reviewStatus?: string | null;
  /** Narrow to the IMPORTANT questions (QR-9, D-#550), or with false to the normal ones. */
  important?: boolean | null;
  /** Held-for-exams lens (PR-I): "only" = the held ones; omitted = every question. */
  examPool?: string | null;
  /** Show the RETIRED questions instead of the live ones (D-#558) — the way back to restore. */
  retired?: boolean | null;
  /** Free-text over question_text + qid; Bangla digits match Latin qids. */
  search?: string | null;
  limit?: number | null;
  offset?: number | null;
  /** Cursor: id of the previous page's last item (ux-audit F16). */
  after?: string | null;
}

export const QUESTIONS_QUERY = gql<{ questions: QuestionListItem[] }, QuestionsVars>`
  query Questions(
    $subject: String
    $classLevel: Int
    $topicTags: [String!]
    $questionTypes: [String!]
    $chapters: [Int!]
    $category: String
    $qtCode: String
    $bloomLevel: String
    $difficulty: String
    $paperRole: String
    $marksMin: Float
    $marksMax: Float
    $reviewStatus: String
    $important: Boolean
    $examPool: String
    $retired: Boolean
    $search: String
    $limit: Int
    $offset: Int
    $after: String
  ) {
    questions(
      subject: $subject
      classLevel: $classLevel
      topicTags: $topicTags
      questionTypes: $questionTypes
      chapters: $chapters
      category: $category
      qtCode: $qtCode
      bloomLevel: $bloomLevel
      difficulty: $difficulty
      paperRole: $paperRole
      marksMin: $marksMin
      marksMax: $marksMax
      reviewStatus: $reviewStatus
      important: $important
      examPool: $examPool
      retired: $retired
      search: $search
      limit: $limit
      offset: $offset
      after: $after
    ) {
      id
      subject
      classLevel
      qid
      topicTag
      questionType
      category
      qtCode
      paperRole
      bloomLevel
      difficulty
      marks
      curationTag
      reviewStatus
      important
      examPool
      retired
      payloadJson
      passageTitle
      passageText
      passageProblem
    }
  }
`;

export const QUESTION_TOPIC_TAGS_QUERY = gql<
  { questionTopicTags: string[] },
  { subject?: string | null; classLevel?: number | null }
>`
  query QuestionTopicTags($subject: String, $classLevel: Int) {
    questionTopicTags(subject: $subject, classLevel: $classLevel)
  }
`;

export const QUESTION_CHAPTERS_QUERY = gql<
  { questionChapters: number[] },
  { subject?: string | null; classLevel?: number | null }
>`
  query QuestionChapters($subject: String, $classLevel: Int) {
    questionChapters(subject: $subject, classLevel: $classLevel)
  }
`;

export const QUESTION_CATEGORIES_QUERY = gql<
  { questionCategories: string[] },
  { subject?: string | null; classLevel?: number | null }
>`
  query QuestionCategories($subject: String, $classLevel: Int) {
    questionCategories(subject: $subject, classLevel: $classLevel)
  }
`;

export interface QuestionDetail extends QuestionListItem {
  docType: string;
  topicTag: string | null;
  current: boolean;
  importedAt: string;
}

export const QUESTION_QUERY = gql<{ question: QuestionDetail | null }, { id: string }>`
  query Question($id: String!) {
    question(id: $id) {
      id
      docType
      subject
      classLevel
      payloadJson
      passageTitle
      passageText
      passageProblem
      qid
      topicTag
      questionType
      paperRole
      bloomLevel
      difficulty
      marks
      curationTag
      reviewStatus
      important
      examPool
      retired
      current
      importedAt
    }
  }
`;

// ===========================================================================
// Assessment sets (J3)
// ===========================================================================

export interface BasketItemT {
  artifactId: string;
  qid: string;
  marks: number;
  /** Full question payload JSON — present on the single-set detail query only. */
  payloadJson?: string | null;
  /** The passage — single-set detail query only. */
  stimulusRef?: string | null;
  passageTitle?: string | null;
  passageText?: string | null;
  /** MISSING | PICTURES */
  passageProblem?: string | null;
}

export interface AssessmentSetT {
  id: string;
  setType: string;
  name: string | null;
  sectionId: string;
  classId: string;
  subjectId: string | null;
  status: string;
  basketItems: BasketItemT[];
  totalMarks: number | null;
  durationMinutes: number | null;
  /** Exam-time basis behind `durationMinutes` (QT-2, D-#607). */
  examMinutes: number | null;
  dueDate: string | null;
  createdBy: string;
  assembledBy: string | null;
  assembledAt: string | null;
  createdAt: string;
}

export const CREATE_SET = gql<
  { createSet: AssessmentSetT },
  { setType: string; sectionId: string; classId: string; subjectId?: string | null; name?: string | null }
>`
  mutation CreateSet($setType: String!, $sectionId: String!, $classId: String!, $subjectId: String, $name: String) {
    createSet(setType: $setType, sectionId: $sectionId, classId: $classId, subjectId: $subjectId, name: $name) {
      id
      setType
      name
      sectionId
      classId
      subjectId
      status
      basketItems { artifactId qid marks }
      totalMarks
      durationMinutes
      examMinutes
      dueDate
      createdBy
      assembledBy
      assembledAt
      createdAt
    }
  }
`;

/** One-step transactional create (ux-audit F6/F10): create + attach in order +
 *  assemble in a single mutation. Returns the full AssessmentSet so the urql
 *  document cache invalidates set-list queries. */
export const CREATE_SET_WITH_QUESTIONS = gql<
  { createSetWithQuestions: AssessmentSetT },
  {
    setType: string;
    sectionId: string;
    classId: string;
    subjectId?: string | null;
    name?: string | null;
    artifactIds: string[];
    dueDate?: string | null;
    durationMinutes?: number | null;
  }
>`
  mutation CreateSetWithQuestions(
    $setType: String!
    $sectionId: String!
    $classId: String!
    $subjectId: String
    $name: String
    $artifactIds: [String!]!
    $dueDate: String
    $durationMinutes: Int
  ) {
    createSetWithQuestions(
      setType: $setType
      sectionId: $sectionId
      classId: $classId
      subjectId: $subjectId
      name: $name
      artifactIds: $artifactIds
      dueDate: $dueDate
      durationMinutes: $durationMinutes
    ) {
      id
      setType
      name
      sectionId
      classId
      subjectId
      status
      basketItems { artifactId qid marks }
      totalMarks
      durationMinutes
      examMinutes
      dueDate
      createdBy
      assembledBy
      assembledAt
      createdAt
    }
  }
`;

export const ADD_QUESTION_TO_SET = gql<
  { addQuestionToSet: AssessmentSetT },
  { setId: string; artifactId: string }
>`
  mutation AddQuestionToSet($setId: String!, $artifactId: String!) {
    addQuestionToSet(setId: $setId, artifactId: $artifactId) {
      id
      setType
      name
      sectionId
      classId
      subjectId
      status
      basketItems { artifactId qid marks }
      totalMarks
      durationMinutes
      examMinutes
      dueDate
      createdBy
      assembledBy
      assembledAt
      createdAt
    }
  }
`;

export const RENAME_SET = gql<
  { renameSet: AssessmentSetT },
  { setId: string; name: string }
>`
  mutation RenameSet($setId: String!, $name: String!) {
    renameSet(setId: $setId, name: $name) {
      id
      setType
      name
      sectionId
      classId
      subjectId
      status
      basketItems { artifactId qid marks }
      totalMarks
      durationMinutes
      examMinutes
      dueDate
      createdBy
      assembledBy
      assembledAt
      createdAt
    }
  }
`;

export const REMOVE_QUESTION_FROM_SET = gql<
  { removeQuestionFromSet: AssessmentSetT },
  { setId: string; artifactId: string }
>`
  mutation RemoveQuestionFromSet($setId: String!, $artifactId: String!) {
    removeQuestionFromSet(setId: $setId, artifactId: $artifactId) {
      id
      setType
      name
      sectionId
      classId
      subjectId
      status
      basketItems { artifactId qid marks payloadJson }
      totalMarks
      durationMinutes
      examMinutes
      dueDate
      createdBy
      assembledBy
      assembledAt
      createdAt
    }
  }
`;

export interface AssembleResultT {
  setId: string;
  status: string;
  itemCount: number;
  totalMarks: number;
  assembledAt: string;
}

export const ASSEMBLE_SET = gql<
  { assembleSet: AssembleResultT },
  { setId: string; durationMinutes?: number | null; dueDate?: string | null }
>`
  mutation AssembleSet($setId: String!, $durationMinutes: Int, $dueDate: String) {
    assembleSet(setId: $setId, durationMinutes: $durationMinutes, dueDate: $dueDate) {
      setId
      status
      itemCount
      totalMarks
      assembledAt
    }
  }
`;

export const ASSESSMENT_SET_QUERY = gql<{ assessmentSet: AssessmentSetT | null }, { id: string }>`
  query AssessmentSet($id: String!) {
    assessmentSet(id: $id) {
      id
      setType
      name
      sectionId
      classId
      subjectId
      status
      basketItems { artifactId qid marks payloadJson stimulusRef passageTitle passageText passageProblem }
      totalMarks
      durationMinutes
      examMinutes
      dueDate
      createdBy
      assembledBy
      assembledAt
      createdAt
    }
  }
`;

export const ASSESSMENT_SETS_QUERY = gql<
  { assessmentSets: AssessmentSetT[] },
  { sectionId: string; classId: string; status?: string | null }
>`
  query AssessmentSets($sectionId: String!, $classId: String!, $status: String) {
    assessmentSets(sectionId: $sectionId, classId: $classId, status: $status) {
      id
      setType
      name
      sectionId
      classId
      subjectId
      status
      basketItems { artifactId qid marks }
      totalMarks
      durationMinutes
      examMinutes
      dueDate
      createdBy
      assembledBy
      assembledAt
      createdAt
    }
  }
`;

// D-#761: the section's sets, one page at a time (newest first; setType filters server-side).
export const ASSESSMENT_SETS_PAGE_QUERY = gql<
  { assessmentSetsPage: { rows: AssessmentSetT[]; total: number; page: number; pageSize: number } },
  {
    sectionId: string;
    classId: string;
    status?: string | null;
    setType?: string | null;
    page?: number | null;
    pageSize?: number | null;
  }
>`
  query AssessmentSetsPage($sectionId: String!, $classId: String!, $status: String, $setType: String, $page: Int, $pageSize: Int) {
    assessmentSetsPage(sectionId: $sectionId, classId: $classId, status: $status, setType: $setType, page: $page, pageSize: $pageSize) {
      rows {
        id
        setType
        name
        sectionId
        classId
        subjectId
        status
        basketItems { artifactId qid marks }
        totalMarks
        durationMinutes
        examMinutes
        dueDate
        createdBy
        assembledBy
        assembledAt
        createdAt
      }
      total page pageSize
    }
  }
`;

/** ux-audit F7 — Today's "সাম্প্রতিক সেট": the caller's newest sets across ALL
 *  their sections, each with the id of a still-open tracker (if any) so the
 *  shortcut can route straight to TrackerEntry instead of re-firing the
 *  non-idempotent openTracker mutation. */
export interface RecentSetT {
  id: string;
  setType: string;
  name: string | null;
  sectionId: string;
  classId: string;
  subjectId: string | null;
  status: string;
  itemCount: number;
  totalMarks: number | null;
  dueDate: string | null;
  createdAt: string;
  openTrackerId: string | null;
}

export const MY_RECENT_SETS = gql<{ myRecentSets: RecentSetT[] }, { limit?: number | null }>`
  query MyRecentSets($limit: Int) {
    myRecentSets(limit: $limit) {
      id
      setType
      name
      sectionId
      classId
      subjectId
      status
      itemCount
      totalMarks
      dueDate
      createdAt
      openTrackerId
    }
  }
`;

// ===========================================================================
// Trackers (J4)
// ===========================================================================

export interface TrackerEntryT {
  pseudoStudentId: string;
  score: number | null;
  submitted: boolean | null;
  complete: boolean | null;
}

export interface TrackerRecordT {
  id: string;
  trackerKind: string;
  setId: string;
  sectionId: string;
  classId: string;
  entries: TrackerEntryT[];
  status: string;
  createdBy: string;
  closedAt: string | null;
  createdAt: string;
}

export const TRACKER_QUERY = gql<{ tracker: TrackerRecordT | null }, { id: string }>`
  query Tracker($id: String!) {
    tracker(id: $id) {
      id
      trackerKind
      setId
      sectionId
      classId
      entries { pseudoStudentId score submitted complete }
      status
      createdBy
      closedAt
      createdAt
    }
  }
`;

export const TRACKERS_QUERY = gql<
  { trackers: TrackerRecordT[] },
  { sectionId: string; classId: string; trackerKind?: string | null; setId?: string | null; status?: string | null }
>`
  query Trackers($sectionId: String!, $classId: String!, $trackerKind: String, $setId: String, $status: String) {
    trackers(sectionId: $sectionId, classId: $classId, trackerKind: $trackerKind, setId: $setId, status: $status) {
      id
      trackerKind
      setId
      sectionId
      classId
      entries { pseudoStudentId score submitted complete }
      status
      createdBy
      closedAt
      createdAt
    }
  }
`;

// D-#761: the section's trackers, one page at a time (newest first).
export const TRACKERS_PAGE_QUERY = gql<
  { trackersPage: { rows: TrackerRecordT[]; total: number; page: number; pageSize: number } },
  {
    sectionId: string;
    classId: string;
    trackerKind?: string | null;
    setId?: string | null;
    status?: string | null;
    page?: number | null;
    pageSize?: number | null;
  }
>`
  query TrackersPage($sectionId: String!, $classId: String!, $trackerKind: String, $setId: String, $status: String, $page: Int, $pageSize: Int) {
    trackersPage(sectionId: $sectionId, classId: $classId, trackerKind: $trackerKind, setId: $setId, status: $status, page: $page, pageSize: $pageSize) {
      rows {
        id
        trackerKind
        setId
        sectionId
        classId
        entries { pseudoStudentId score submitted complete }
        status
        createdBy
        closedAt
        createdAt
      }
      total page pageSize
    }
  }
`;

export interface OpenTrackerResultT {
  trackerId: string;
  trackerKind: string;
  setId: string;
  sectionId: string;
  classId: string;
  status: string;
}

export const OPEN_TRACKER = gql<
  { openTracker: OpenTrackerResultT },
  { setId: string; sectionId: string }
>`
  mutation OpenTracker($setId: String!, $sectionId: String!) {
    openTracker(setId: $setId, sectionId: $sectionId) {
      trackerId
      trackerKind
      setId
      sectionId
      classId
      status
    }
  }
`;

export interface RecordEntryResultT {
  trackerId: string;
  pseudoStudentId: string;
  entryCount: number;
}

export const RECORD_ENTRY = gql<
  { recordEntry: RecordEntryResultT },
  { trackerId: string; studentId: string; score?: number | null; submitted?: boolean | null; complete?: boolean | null }
>`
  mutation RecordEntry($trackerId: String!, $studentId: String!, $score: Float, $submitted: Boolean, $complete: Boolean) {
    recordEntry(trackerId: $trackerId, studentId: $studentId, score: $score, submitted: $submitted, complete: $complete) {
      trackerId
      pseudoStudentId
      entryCount
    }
  }
`;

/** One row of the recordEntries batch (ux-audit F1). `clear` removes the entry (undo). */
export interface TrackerEntryInputT {
  studentId: string;
  score?: number | null;
  submitted?: boolean | null;
  complete?: boolean | null;
  clear?: boolean | null;
}

export interface RecordEntriesResultT {
  trackerId: string;
  entryCount: number;
}

export const RECORD_ENTRIES = gql<
  { recordEntries: RecordEntriesResultT },
  { trackerId: string; entries: TrackerEntryInputT[] }
>`
  mutation RecordEntries($trackerId: String!, $entries: [TrackerEntryInput!]!) {
    recordEntries(trackerId: $trackerId, entries: $entries) {
      trackerId
      entryCount
    }
  }
`;

export interface CloseTrackerResultT {
  trackerId: string;
  status: string;
  closedAt: string;
}

export const CLOSE_TRACKER = gql<{ closeTracker: CloseTrackerResultT }, { trackerId: string }>`
  mutation CloseTracker($trackerId: String!) {
    closeTracker(trackerId: $trackerId) {
      trackerId
      status
      closedAt
    }
  }
`;

export interface TrackerSummaryT {
  trackerId: string;
  trackerKind: string;
  totalEntries: number;
  submittedCount: number;
  completeCount: number;
  averageScore: number | null;
}

export const TRACKER_SUMMARY_QUERY = gql<
  { trackerSummary: TrackerSummaryT | null },
  { trackerId: string }
>`
  query TrackerSummary($trackerId: String!) {
    trackerSummary(trackerId: $trackerId) {
      trackerId
      trackerKind
      totalEntries
      submittedCount
      completeCount
      averageScore
    }
  }
`;

export const WA_LINK_QUERY = gql<
  { waLink: string },
  { guardianPhone: string; studentName: string; setTitle: string }
>`
  query WaLink($guardianPhone: String!, $studentName: String!, $setTitle: String!) {
    waLink(guardianPhone: $guardianPhone, studentName: $studentName, setTitle: $setTitle)
  }
`;

// ===========================================================================
// Admin (J1 import, J5 users + scope grants)
// ===========================================================================

/** One element's outcome inside a question_batch upload (import contract v1.1). */
export interface BatchItemVerdictT {
  qid: string;
  /** imported | skipped | failed */
  status: string;
  reason: string | null;
  artifactId: string | null;
  /** True when a re-imported qid superseded a prior version (not a duplicate row). */
  superseded: boolean | null;
}

export interface ImportResultT {
  verdict: string;
  failChecks: string[];
  warnings: string[];
  advisories: string[];
  artifactId: string | null;
  batchId: string;
  /** Set when the app auto-built the envelope from a plan + Markdown pair. */
  envelopeJson: string | null;
  /** Question-bank fan-out tallies (null outside the bank path). */
  itemsTotal: number | null;
  itemsPassed: number | null;
  itemsFailed: number | null;
  /** question_batch (v1.1): per-element verdicts (null on every other path). */
  batchItems: BatchItemVerdictT[] | null;
  bankId: string | null;
  bankVersion: string | null;
}

/** The v1.1 batch fields, shared by both import mutations. */
const BATCH_RESULT_FIELDS = `
      itemsTotal
      itemsPassed
      itemsFailed
      bankId
      bankVersion
      batchItems { qid status reason artifactId superseded }`;

export const IMPORT_ENVELOPE = gql<{ importEnvelope: ImportResultT }, { envelopeJson: string }>`
  mutation ImportEnvelope($envelopeJson: String!) {
    importEnvelope(envelopeJson: $envelopeJson) {
      verdict
      failChecks
      warnings
      advisories
      artifactId
      batchId
      envelopeJson${BATCH_RESULT_FIELDS}
    }
  }
`;

export interface ImportFileT {
  filename: string;
  content: string;
}

/**
 * Import one logical item: a built envelope (single .json), a Project-03 plan as a
 * .json + .md pair (the server auto-wraps it), or a Project-04 question bank
 * ({stimuli,questions} collection — fanned out into N envelopes; pass curationTag).
 * Pairs by filename stem; a bank's companion .md/.tsv is ignored.
 */
export const IMPORT_FILES = gql<
  { importFiles: ImportResultT },
  { files: ImportFileT[]; curationTag?: string; unitTitle?: string }
>`
  mutation ImportFiles($files: [ImportFileInput!]!, $curationTag: String, $unitTitle: String) {
    importFiles(files: $files, curationTag: $curationTag, unitTitle: $unitTitle) {
      verdict
      failChecks
      warnings
      advisories
      artifactId
      batchId
      envelopeJson${BATCH_RESULT_FIELDS}
    }
  }
`;

export interface UserT {
  id: string;
  email: string | null;
  phone: string | null;
  role: string;
  name: string;
  active: boolean;
}

/** Full staff-account list (user:manage / Principal) — the UserList screen. */
export const USERS_QUERY = gql<{ users: UserT[] }, NoVars>`
  query Users {
    users { id email phone role name active }
  }
`;

export const CREATE_USER = gql<
  { createUser: UserT },
  { email: string; password: string; role: string; name: string }
>`
  mutation CreateUser($email: String!, $password: String!, $role: String!, $name: String!) {
    createUser(email: $email, password: $password, role: $role, name: $name) {
      id
      email
      phone
      role
      name
      active
    }
  }
`;

// ===========================================================================
// Credential provisioning (D-#59 guardians, D-#60 staff)
// ===========================================================================

export interface ProvisionedCredentialT {
  identifier: string;
  identifierKind: string;
  password: string;
  name: string;
  contextLabel: string;
  studentCount: number;
  waLink: string;
  alreadyExisted: boolean;
}

const PROVISIONED_FIELDS = `
  identifier
  identifierKind
  password
  name
  contextLabel
  studentCount
  waLink
  alreadyExisted
`;

export interface GuardianCandidateT {
  phone: string;
  suggestedName: string;
  students: Array<{ id: string; name: string; className: string; classLevel: number | null }>;
  loginExists: boolean;
  loginEnabled: boolean;
  guardianId: string | null;
}

export const GUARDIAN_CREDENTIAL_CANDIDATES = gql<
  { guardianCredentialCandidates: GuardianCandidateT[] },
  NoVars
>`
  query GuardianCredentialCandidates {
    guardianCredentialCandidates {
      phone
      suggestedName
      students { id name className classLevel }
      loginExists
      loginEnabled
      guardianId
    }
  }
`;

export interface GuardianDirectoryT {
  id: string;
  name: string;
  phone: string | null;
  identifierKind: string;
  loginEnabled: boolean;
  active: boolean;
}

export const GUARDIANS_QUERY = gql<{ guardians: GuardianDirectoryT[] }, NoVars>`
  query Guardians {
    guardians {
      id
      name
      phone
      identifierKind
      loginEnabled
      active
    }
  }
`;

export const LINK_GUARDIAN_TO_STUDENT = gql<
  { linkGuardianToStudent: boolean },
  { guardianId: string; studentId: string; relation: string }
>`
  mutation LinkGuardianToStudent($guardianId: String!, $studentId: String!, $relation: String!) {
    linkGuardianToStudent(guardianId: $guardianId, studentId: $studentId, relation: $relation)
  }
`;

export const UNLINK_GUARDIAN_FROM_STUDENT = gql<
  { unlinkGuardianFromStudent: boolean },
  { guardianId: string; studentId: string }
>`
  mutation UnlinkGuardianFromStudent($guardianId: String!, $studentId: String!) {
    unlinkGuardianFromStudent(guardianId: $guardianId, studentId: $studentId)
  }
`;

export const PROVISION_GUARDIAN_LOGIN = gql<
  { provisionGuardianLogin: ProvisionedCredentialT },
  { phone: string }
>`
  mutation ProvisionGuardianLogin($phone: String!) {
    provisionGuardianLogin(phone: $phone) {${PROVISIONED_FIELDS}}
  }
`;

export const RESET_GUARDIAN_PASSWORD = gql<
  { resetGuardianPassword: ProvisionedCredentialT },
  { guardianId: string }
>`
  mutation ResetGuardianPassword($guardianId: String!) {
    resetGuardianPassword(guardianId: $guardianId) {${PROVISIONED_FIELDS}}
  }
`;

export interface StaffCandidateT {
  staffId: string;
  name: string;
  category: string;
  phone: string | null;
  mappedRole: string | null;
  provisionable: boolean;
  reason: string | null;
  loginExists: boolean;
  userId: string | null;
}

export const STAFF_CREDENTIAL_CANDIDATES = gql<
  { staffCredentialCandidates: StaffCandidateT[] },
  NoVars
>`
  query StaffCredentialCandidates {
    staffCredentialCandidates {
      staffId
      name
      category
      phone
      mappedRole
      provisionable
      reason
      loginExists
      userId
    }
  }
`;

export const PROVISION_STAFF_LOGIN = gql<
  { provisionStaffLogin: ProvisionedCredentialT },
  { staffProfileId: string }
>`
  mutation ProvisionStaffLogin($staffProfileId: String!) {
    provisionStaffLogin(staffProfileId: $staffProfileId) {${PROVISIONED_FIELDS}}
  }
`;

export const RESET_STAFF_PASSWORD = gql<
  { resetStaffPassword: ProvisionedCredentialT },
  { userId: string }
>`
  mutation ResetStaffPassword($userId: String!) {
    resetStaffPassword(userId: $userId) {${PROVISIONED_FIELDS}}
  }
`;

export const ASSIGN_PROXY = gql<
  { assignProxy: { grantId: string } },
  {
    coveringTeacherId: string;
    absentTeacherId?: string | null;
    classId: string;
    sectionId: string;
    subjectId: string;
    startDate: string;
    durationDays: number;
  }
>`
  mutation AssignProxy(
    $coveringTeacherId: String!
    $absentTeacherId: String
    $classId: String!
    $sectionId: String!
    $subjectId: String!
    $startDate: String!
    $durationDays: Int!
  ) {
    assignProxy(
      coveringTeacherId: $coveringTeacherId
      absentTeacherId: $absentTeacherId
      classId: $classId
      sectionId: $sectionId
      subjectId: $subjectId
      startDate: $startDate
      durationDays: $durationDays
    ) {
      grantId
    }
  }
`;

export const REVOKE_PROXY = gql<{ revokeProxy: boolean }, { grantId: string }>`
  mutation RevokeProxy($grantId: String!) {
    revokeProxy(grantId: $grantId)
  }
`;

export const EXTEND_PROXY = gql<
  { extendProxy: boolean },
  { grantId: string; additionalDays: number }
>`
  mutation ExtendProxy($grantId: String!, $additionalDays: Int!) {
    extendProxy(grantId: $grantId, additionalDays: $additionalDays)
  }
`;

// ===========================================================================
// Homework Tracker (HW-T1..T4 — server/src/modules/trackers/*)
// ===========================================================================

export interface HwDayItemT {
  itemId: string;
  /** Who declared it — Edit/Delete are gated on this (owner report 2026-08-04). */
  declaredBy: string;
  hwId: string;
  subject: string;
  topicLabelBn: string;
  /** D-#317: the teacher's brief "what is the homework" (null pre-D-#317). */
  description: string | null;
  timeDecl: number;
  qCount: number | null;
  revItem: boolean;
  status: string;
  bandWarning: boolean;
  /** D-#336: raw codes + refs so the edit form can prefill. Optional — only the
   *  day-tally selection fetches them (trim-candidate selections do not). */
  topTags?: string[];
  poolRef?: string | null;
  attachmentIds?: string[];
  /** AL-5: the item's HW paper and free lines (the edit form's picker; null / empty when none). */
  paperId?: string | null;
  paperCode?: string | null;
  freeLines?: { kind: string; textBn: string; estMinutes: number }[];
}

export interface HwDayTallyT {
  classId: string;
  dayTotal: number;
  ceiling: number;
  overBy: number;
  withinCeiling: boolean;
  state: string;
  items: HwDayItemT[];
  bandWarnings: string[];
}

/** D-#320: attendance-backed present/absent prefill for the reconcile screen. */
export interface HwIssueRosterT {
  complete: boolean;
  entries: Array<{ studentId: string; present: boolean }>;
}
export const HOMEWORK_ISSUE_ROSTER = gql<
  { homeworkIssueRoster: HwIssueRosterT },
  { sectionId: string; classId: string; date: string }
>`
  query HomeworkIssueRoster($sectionId: String!, $classId: String!, $date: String!) {
    homeworkIssueRoster(sectionId: $sectionId, classId: $classId, date: $date) {
      complete
      entries { studentId present }
    }
  }
`;


/** DE-5 (D-#477): the assignment a routine period can hand out on this date — null
 *  unless the cell is genuinely deliverable today. Resolves the whole term-anchor →
 *  week → cell chain server-side, so the period card needs none of those axes. */
export interface AssignmentCellForSlotT {
  entryId: string;
  academicYearId: string;
  weekNumber: number;
  classId: string;
  classLevel: number;
  sectionId: string;
  subject: string;
  deliveryDate: string;
  dueDate: string;
}

export const ASSIGNMENT_CELL_FOR_SLOT = gql<
  { assignmentCellForSlot: AssignmentCellForSlotT | null },
  { sectionId: string; classId: string; subject: string; date: string }
>`
  query AssignmentCellForSlot($sectionId: String!, $classId: String!, $subject: String!, $date: String!) {
    assignmentCellForSlot(sectionId: $sectionId, classId: $classId, subject: $subject, date: $date) {
      entryId academicYearId weekNumber classId classLevel sectionId subject deliveryDate dueDate
    }
  }
`;

export const HOMEWORK_DAY_TALLY = gql<
  { homeworkDayTally: HwDayTallyT },
  { sectionId: string; classId: string; date: string }
>`
  query HomeworkDayTally($sectionId: String!, $classId: String!, $date: String!) {
    homeworkDayTally(sectionId: $sectionId, classId: $classId, date: $date) {
      classId
      dayTotal
      ceiling
      overBy
      withinCeiling
      state
      items { itemId hwId subject topicLabelBn description timeDecl qCount revItem status bandWarning topTags poolRef attachmentIds declaredBy paperId paperCode freeLines { kind textBn estMinutes } }
      bandWarnings
    }
  }
`;

export interface HwTrimCandidatesT {
  rankA: HwDayItemT[];
  rankB: HwDayItemT[];
  rankC: HwDayItemT[];
}

export const HOMEWORK_TRIM_CANDIDATES = gql<
  { homeworkTrimCandidates: HwTrimCandidatesT },
  { sectionId: string; classId: string; date: string }
>`
  query HomeworkTrimCandidates($sectionId: String!, $classId: String!, $date: String!) {
    homeworkTrimCandidates(sectionId: $sectionId, classId: $classId, date: $date) {
      rankA { itemId hwId subject topicLabelBn timeDecl qCount revItem status bandWarning }
      rankB { itemId hwId subject topicLabelBn timeDecl qCount revItem status bandWarning }
      rankC { itemId hwId subject topicLabelBn timeDecl qCount revItem status bandWarning }
    }
  }
`;

export interface HwChaseEntryT {
  recordId: string;
  hwId: string;
  studentId: string;
  chaseCount: number;
  attention: boolean;
  commsPrompt: boolean;
}
export interface HwTopicTouchT {
  topTag: string;
  count: number;
}
export interface HwSummaryT {
  classId: string;
  chaseList: HwChaseEntryT[];
  attentionCount: number;
  commsPromptCount: number;
  openResubmissions: number;
  pendingChecking: number;
  submittedOnTimePct: number | null;
  chaseVolume: number;
  avgReturnLatencyDays: number | null;
  topicTouches: HwTopicTouchT[];
}

export const HOMEWORK_SUMMARY = gql<
  { homeworkSummary: HwSummaryT },
  { sectionId: string; classId: string }
>`
  query HomeworkSummary($sectionId: String!, $classId: String!) {
    homeworkSummary(sectionId: $sectionId, classId: $classId) {
      classId
      chaseList { recordId hwId studentId chaseCount attention commsPrompt }
      attentionCount
      commsPromptCount
      openResubmissions
      pendingChecking
      submittedOnTimePct
      chaseVolume
      avgReturnLatencyDays
      topicTouches { topTag count }
    }
  }
`;

// Per-SECTION cumulative dashboard counts (D-#770): one ref per section, one row
// back per section (bySection: true) — the class buttons sum their sections' rows.
export interface HwClassOverviewT {
  classId: string;
  sectionId: string | null;
  pendingChecking: number;
  openResubmissions: number;
  activeChases: number;
  onTimePct: number | null;
  overCeilingDaysThisWeek: number;
}
export interface HwClassRefInput {
  classId: string;
  sectionId: string;
}

export const HOMEWORK_CLASS_OVERVIEW = gql<
  { homeworkClassOverview: HwClassOverviewT[] },
  { refs: HwClassRefInput[] }
>`
  query HomeworkClassOverview($refs: [HomeworkClassRefInput!]!) {
    homeworkClassOverview(refs: $refs, bySection: true) {
      classId
      sectionId
      pendingChecking
      openResubmissions
      activeChases
      onTimePct
      overCeilingDaysThisWeek
    }
  }
`;

export interface HwStateStampT {
  state: string;
  at: string;
}
export interface HwStudentRecordT {
  id: string;
  hwId: string;
  studentId: string;
  state: string;
  stateDates: HwStateStampT[];
  dueDate: string | null;
  chaseCount: number;
  result: string | null;
  /** StoredFile id of the attached checked-answer file (GP-A) — null when none. */
  answerFileId: string | null;
}

export const HOMEWORK_STUDENT_RECORDS = gql<
  { homeworkStudentRecords: HwStudentRecordT[] },
  { sectionId: string; classId: string; itemId: string }
>`
  query HomeworkStudentRecords($sectionId: String!, $classId: String!, $itemId: String!) {
    homeworkStudentRecords(sectionId: $sectionId, classId: $classId, itemId: $itemId) {
      id hwId studentId state stateDates { state at } dueDate chaseCount result answerFileId
    }
  }
`;

// All open records across dates (no item drill-in) → the date-grouped Checking queue /
// Records screens. `states` selects which lifecycle states count as "pending".
export interface HwOpenRecordT {
  id: string;
  hwId: string;
  /** The item's Mongo _id — the roster-pass mutations' `itemId` arg (RP-1, D-#355). */
  hwItemId: string;
  /** D-#317: the teacher's brief "what is the homework" (null pre-D-#317). */
  description: string | null;
  subject: string;
  topicLabelBn: string;
  dateGiven: string;
  studentId: string;
  studentName: string;
  state: string;
  chaseCount: number;
  hasAnswerFile: boolean;
  hasGuardianClaim: boolean;
  /** The attached answer file — the checking queue OPENS it (web) rather than
   *  only badging that a submission exists. Null when nothing is attached. */
  answerFileId: string | null;
  dueDate: string | null;
  result: string | null;
  /** AL-5: a linked homework's total (½ marks); null when it has no sheet. */
  earnedMarks?: number | null;
  availableMarks?: number | null;
  /** D-#338: stamps on the record — আনডু is only offered when > 1 (entry never pops). */
  stampCount: number;
  /** D-#338: ISO `at` of the newest stamp — same-Dhaka-day undo hint. */
  lastStateAt: string;
  /** Set when this record is a RESUBMISSION (owner 2026-07-26) — badged in the workspace. */
  resubOf: string | null;
}

const HW_OPEN_RECORD_FIELDS = `
  id hwId hwItemId subject topicLabelBn description dateGiven studentId studentName state chaseCount hasAnswerFile hasGuardianClaim answerFileId dueDate result earnedMarks availableMarks stampCount lastStateAt resubOf
`;

/** D-#761: `skipFinishedItems` leaves out finished items (all returned, none today) —
 *  the workspace pages those through HOMEWORK_DONE_ITEMS_PAGE instead. */
export const HOMEWORK_OPEN_RECORDS = gql<
  { homeworkOpenRecords: HwOpenRecordT[] },
  { sectionId: string; classId: string; states: string[]; skipFinishedItems?: boolean }
>`
  query HomeworkOpenRecords($sectionId: String!, $classId: String!, $states: [String!]!, $skipFinishedItems: Boolean) {
    homeworkOpenRecords(sectionId: $sectionId, classId: $classId, states: $states, skipFinishedItems: $skipFinishedItems) {
      ${HW_OPEN_RECORD_FIELDS}
    }
  }
`;

/** D-#761: the workspace's completed fold, one page of finished ITEMS (cards) at a
 *  time, newest given-date first, each with its records. */
export interface HwDoneItemT {
  hwItemId: string;
  records: HwOpenRecordT[];
}

export const HOMEWORK_DONE_ITEMS_PAGE = gql<
  { homeworkDoneItemsPage: { rows: HwDoneItemT[]; total: number; page: number; pageSize: number } },
  { sectionId: string; classId: string; subject?: string | null; page: number; pageSize: number }
>`
  query HomeworkDoneItemsPage($sectionId: String!, $classId: String!, $subject: String, $page: Int, $pageSize: Int) {
    homeworkDoneItemsPage(sectionId: $sectionId, classId: $classId, subject: $subject, page: $page, pageSize: $pageSize) {
      rows { hwItemId records { ${HW_OPEN_RECORD_FIELDS} } }
      total page pageSize
    }
  }
`;

/** D-#761: finished-card counts per subject — the subject chips and the fold's count. */
export const HOMEWORK_DONE_ITEM_SUBJECTS = gql<
  { homeworkDoneItemSubjects: Array<{ subject: string; count: number }> },
  { sectionId: string; classId: string }
>`
  query HomeworkDoneItemSubjects($sectionId: String!, $classId: String!) {
    homeworkDoneItemSubjects(sectionId: $sectionId, classId: $classId) { subject count }
  }
`;

/** D-#383 — per-item pipeline counts for the workspace card headers. The card
 *  cannot derive these: the workspace fetches only OPEN rows and drops RETURNED
 *  ones older than today, so a finished item's students are simply absent from
 *  `homeworkOpenRecords`. submitted/checked/returned are cumulative. */
export interface HwItemTallyT {
  hwItemId: string;
  total: number;
  submitted: number;
  checked: number;
  returned: number;
  pendingSubmission: number;
  absent: number;
  /** AL-5: the item's HW paper (MasteryPaper Mongo id) — the card's way into the marks grid; null when none. */
  paperId?: string | null;
  /** AL-5: that paper's code ("MP-…") — what the mastery reads and writes take (the grid's route param). */
  paperCode?: string | null;
  /** AL-5: the item's free lines — a free-lines-only homework has no paper but still has "হয়নি" ticks. */
  freeLineCount?: number;
}

export const HOMEWORK_ITEM_TALLIES = gql<
  { homeworkItemTallies: HwItemTallyT[] },
  { sectionId: string; classId: string }
>`
  query HomeworkItemTallies($sectionId: String!, $classId: String!) {
    homeworkItemTallies(sectionId: $sectionId, classId: $classId) {
      hwItemId total submitted checked returned pendingSubmission absent paperId paperCode freeLineCount
    }
  }
`;

// D-#338 — undo the last lifecycle action on one record (server is the gate:
// own-action + same-Dhaka-day for teachers, anytime for Principal/Office).
export const REVERT_HW_RECORD = gql<
  { revertHomeworkRecord: { recordId: string; hwId: string; state: string; poppedStates: string[]; deletedResubmissionId: string | null } },
  { sectionId: string; recordId: string }
>`
  mutation RevertHomeworkRecord($sectionId: String!, $recordId: String!) {
    revertHomeworkRecord(sectionId: $sectionId, recordId: $recordId) {
      recordId hwId state poppedStates deletedResubmissionId
    }
  }
`;

export interface HwItemT {
  id: string;
  hwId: string;
  classLevel: number;
  subject: string;
  dateGiven: string;
  topTags: string[];
  timeDecl: number;
  qCount: number | null;
  revItem: boolean;
  status: string;
  /** StoredFile id of the attached question file (GP-A) — null when none. */
  questionFileId: string | null;
  /** Declare-form multi-attachments (≤5) — empty when none. */
  attachmentIds: string[];
  /** AL-4: the HW paper carrying the per-question marks, and the free lines (R22). */
  paperId?: string | null;
  paperCode?: string | null;
  freeLines?: HwFreeLineT[];
}

/** AL-4 (R22): a homework line with no marks — tracked done / not done per child. */
export interface HwFreeLineT {
  kind: string;
  textBn: string;
  estMinutes: number;
}

export const HOMEWORK_ITEMS = gql<
  { homeworkItems: HwItemT[] },
  { sectionId: string; classId: string; dateGiven?: string | null }
>`
  query HomeworkItems($sectionId: String!, $classId: String!, $dateGiven: String) {
    homeworkItems(sectionId: $sectionId, classId: $classId, dateGiven: $dateGiven) {
      id hwId classLevel subject dateGiven topTags timeDecl qCount revItem status questionFileId attachmentIds paperId paperCode
      freeLines { kind textBn estMinutes }
    }
  }
`;

// Topic picker — the per-(subject, class) catalog a teacher chooses topTags from.
export interface HwTopicT {
  id: string;
  code: string;
  labelBn: string;
  classLevel: number;
  subject: string;
  chapters: { num: number; titleBn: string }[];
  order: number;
}
export const HOMEWORK_TOPICS_QUERY = gql<
  { homeworkTopics: HwTopicT[] },
  { subject: string; classLevel: number }
>`
  query HomeworkTopics($subject: String!, $classLevel: Int!) {
    homeworkTopics(subject: $subject, classLevel: $classLevel) {
      id code labelBn classLevel subject order chapters { num titleBn }
    }
  }
`;

/** AL-5: a teacher's own marked homework item (text + marks). */
export interface HwTeacherItemInput {
  textBn: string;
  marks: number;
}

export const DECLARE_HOMEWORK_ITEM = gql<
  { declareHomeworkItem: HwItemT },
  {
    academicYearId: string;
    classId: string;
    classLevel: number;
    sectionId: string;
    subject: string;
    dateGiven: string;
    topTags: string[];
    timeDecl?: number | null;
    qCount: number | null;
    poolRef?: string | null;
    revItem?: boolean | null;
    description: string;
    attachmentIds?: string[] | null;
    /** AL-5 (switch on): picked bank questions, the teacher's own marked items, and free lines. */
    selectedQids?: string[] | null;
    teacherItems?: HwTeacherItemInput[] | null;
    freeLines?: HwFreeLineT[] | null;
  }
>`
  mutation DeclareHomeworkItem(
    $academicYearId: String!, $classId: String!, $classLevel: Int!, $sectionId: String!,
    $subject: String!, $dateGiven: String!, $topTags: [String!]!, $timeDecl: Int,
    $qCount: Int!, $poolRef: String, $revItem: Boolean, $description: String!, $attachmentIds: [String!],
    $selectedQids: [String!], $teacherItems: [HomeworkTeacherItemInput!], $freeLines: [HomeworkFreeLineInput!]
  ) {
    declareHomeworkItem(
      academicYearId: $academicYearId, classId: $classId, classLevel: $classLevel, sectionId: $sectionId,
      subject: $subject, dateGiven: $dateGiven, topTags: $topTags, timeDecl: $timeDecl,
      qCount: $qCount, poolRef: $poolRef, revItem: $revItem, description: $description, attachmentIds: $attachmentIds,
      selectedQids: $selectedQids, teacherItems: $teacherItems, freeLines: $freeLines
    ) {
      id hwId classLevel subject dateGiven topTags timeDecl qCount revItem status questionFileId attachmentIds paperId
    }
  }
`;

// --- "No homework today" nil declarations (D-#299) ---------------------------

export interface HwNilDeclT {
  id: string;
  classId: string;
  sectionId: string;
  subject: string;
  dateKey: string;
  reason: string;
}

/** D-#336: tiered edit — declared: every declare field; issued: description/topics/
 *  attachments only (server enforces). clearPoolRef=true removes the pool ref. */
export const UPDATE_HOMEWORK_ITEM = gql<
  { updateHomeworkItem: HwItemT },
  {
    itemId: string;
    description?: string | null;
    topTags?: string[] | null;
    timeDecl?: number | null;
    qCount?: number | null;
    poolRef?: string | null;
    clearPoolRef?: boolean | null;
    revItem?: boolean | null;
    attachmentIds?: string[] | null;
    /** AL-5 (switch on): replace the picked questions / own items / free lines. */
    selectedQids?: string[] | null;
    teacherItems?: HwTeacherItemInput[] | null;
    freeLines?: HwFreeLineT[] | null;
  }
>`
  mutation UpdateHomeworkItem(
    $itemId: String!, $description: String, $topTags: [String!], $timeDecl: Int,
    $qCount: Int, $poolRef: String, $clearPoolRef: Boolean, $revItem: Boolean, $attachmentIds: [String!],
    $selectedQids: [String!], $teacherItems: [HomeworkTeacherItemInput!], $freeLines: [HomeworkFreeLineInput!]
  ) {
    updateHomeworkItem(
      itemId: $itemId, description: $description, topTags: $topTags, timeDecl: $timeDecl,
      qCount: $qCount, poolRef: $poolRef, clearPoolRef: $clearPoolRef, revItem: $revItem, attachmentIds: $attachmentIds,
      selectedQids: $selectedQids, teacherItems: $teacherItems, freeLines: $freeLines
    ) {
      id hwId classLevel subject dateGiven topTags timeDecl qCount revItem status questionFileId attachmentIds paperId
    }
  }
`;

/** D-#336: delete a mis-declared item (declared-only + day unreconciled). */
export const DELETE_HOMEWORK_ITEM = gql<
  { deleteHomeworkItem: { itemId: string; hwId: string } },
  { itemId: string }
>`
  mutation DeleteHomeworkItem($itemId: String!) {
    deleteHomeworkItem(itemId: $itemId) {
      itemId
      hwId
    }
  }
`;

/** HW-VOID (D-#741): Principal/Office remove a never-issued declaration — even on a
 *  reconciled day. Gated on `homework:void`, not on a tracker permission. */
export const VOID_HOMEWORK_ITEM = gql<
  { voidHomeworkItem: { itemId: string; hwId: string } },
  { itemId: string }
>`
  mutation VoidHomeworkItem($itemId: String!) {
    voidHomeworkItem(itemId: $itemId) {
      itemId
      hwId
    }
  }
`;

export interface UnissuedHomeworkT {
  itemId: string;
  hwId: string;
  classId: string;
  className: string;
  sectionId: string;
  sectionName: string;
  subject: string;
  dateKey: string;
  timeDecl: number;
  qCount: number;
  description: string | null;
  declaredByName: string;
}

/** HW-VOID (D-#741): 0-question declarations confirm will never issue (last 30 days). */
export const UNISSUED_HOMEWORK = gql<{ unissuedHomework: UnissuedHomeworkT[] }, Record<string, never>>`
  query UnissuedHomework {
    unissuedHomework {
      itemId
      hwId
      classId
      className
      sectionId
      sectionName
      subject
      dateKey
      timeDecl
      qCount
      description
      declaredByName
    }
  }
`;

export const HW_NIL_DECLARATIONS = gql<
  { homeworkNilDeclarations: HwNilDeclT[] },
  { sectionId: string; classId: string; date: string }
>`
  query HomeworkNilDeclarations($sectionId: String!, $classId: String!, $date: String!) {
    homeworkNilDeclarations(sectionId: $sectionId, classId: $classId, date: $date) {
      id classId sectionId subject dateKey reason
    }
  }
`;

export const DECLARE_NO_HOMEWORK = gql<
  { declareNoHomework: HwNilDeclT },
  { classId: string; sectionId: string; subject: string; date: string; reason: string }
>`
  mutation DeclareNoHomework($classId: String!, $sectionId: String!, $subject: String!, $date: String!, $reason: String!) {
    declareNoHomework(classId: $classId, sectionId: $sectionId, subject: $subject, date: $date, reason: $reason) {
      id classId sectionId subject dateKey reason
    }
  }
`;

export const REMOVE_NO_HOMEWORK = gql<
  { removeNoHomework: boolean },
  { classId: string; sectionId: string; subject: string; date: string }
>`
  mutation RemoveNoHomework($classId: String!, $sectionId: String!, $subject: String!, $date: String!) {
    removeNoHomework(classId: $classId, sectionId: $sectionId, subject: $subject, date: $date)
  }
`;

export interface GuardianHwNilDayT {
  dateKey: string;
  subject: string;
  subjectLabelBn: string;
  reason: string;
}

export const CHILD_HW_NIL_DAYS = gql<
  { childHomeworkNilDays: GuardianHwNilDayT[] },
  { studentId: string; from: string; to: string }
>`
  query ChildHomeworkNilDays($studentId: String!, $from: String!, $to: String!) {
    childHomeworkNilDays(studentId: $studentId, from: $from, to: $to) {
      dateKey subject subjectLabelBn reason
    }
  }
`;

// --- GP-A homework file attachments (D-#70) ---------------------------------
// Upload itself is REST (POST /files/hw, see lib/files.ts); these bind the
// uploaded StoredFile to its homework doc. Teachers attach; guardians only view.

export interface HwFileAttachResultT {
  id: string;
  hwId: string;
  fileId: string;
}

export const ATTACH_HW_QUESTION_FILE = gql<
  { attachHomeworkQuestionFile: HwFileAttachResultT },
  { hwItemId: string; fileId: string }
>`
  mutation AttachHomeworkQuestionFile($hwItemId: String!, $fileId: String!) {
    attachHomeworkQuestionFile(hwItemId: $hwItemId, fileId: $fileId) {
      id hwId fileId
    }
  }
`;

export const ATTACH_HW_ANSWER_FILE = gql<
  { attachHomeworkAnswerFile: HwFileAttachResultT },
  { recordId: string; fileId: string }
>`
  mutation AttachHomeworkAnswerFile($recordId: String!, $fileId: String!) {
    attachHomeworkAnswerFile(recordId: $recordId, fileId: $fileId) {
      id hwId fileId
    }
  }
`;

export interface HwTrimResultT {
  hwId: string;
  rank: string;
  trimFrom: number;
  trimTo: number;
  trimMin: number;
  tally: HwDayTallyT;
}

export const TRIM_HOMEWORK_ITEM = gql<
  { trimHomeworkItem: HwTrimResultT },
  { sectionId: string; classId: string; date: string; itemId: string; newQCount?: number; newMinutes?: number; rank: string }
>`
  mutation TrimHomeworkItem(
    $sectionId: String!, $classId: String!, $date: String!, $itemId: String!, $newQCount: Int, $newMinutes: Int, $rank: String!
  ) {
    trimHomeworkItem(
      sectionId: $sectionId, classId: $classId, date: $date, itemId: $itemId, newQCount: $newQCount, newMinutes: $newMinutes, rank: $rank
    ) {
      hwId rank trimFrom trimTo trimMin
      tally {
        classId dayTotal ceiling overBy withinCeiling state
        items { itemId hwId subject topicLabelBn timeDecl qCount revItem status bandWarning }
        bandWarnings
      }
    }
  }
`;

export interface HwConfirmResultT {
  classId: string;
  reconDate: string;
  dayTotal: number;
  ceiling: number;
  reconState: string;
  issuedItems: number;
  issuedRecords: number;
}

export const CONFIRM_HOMEWORK_DAY = gql<
  { confirmHomeworkDay: HwConfirmResultT },
  { sectionId: string; classId: string; date: string; roster: { studentId: string; present: boolean }[] }
>`
  mutation ConfirmHomeworkDay(
    $sectionId: String!, $classId: String!, $date: String!, $roster: [IssueRosterEntryInput!]!
  ) {
    confirmHomeworkDay(sectionId: $sectionId, classId: $classId, date: $date, roster: $roster) {
      classId reconDate dayTotal ceiling reconState issuedItems issuedRecords
    }
  }
`;

export interface HwCheckResultT {
  recordId: string;
  hwId: string;
  state: string;
  result: string;
  resubmission: {
    recordId: string;
    hwId: string;
    state: string;
    topupFlag: boolean;
    topupQids: string[];
    topupTime: number | null;
    dueDate: string | null;
  } | null;
}

export const CHECK_HOMEWORK_RECORD = gql<
  { checkHomeworkRecord: HwCheckResultT },
  { sectionId: string; recordId: string; result: string; resubmit?: boolean | null; topupQids?: string[] | null; topupTime?: number | null }
>`
  mutation CheckHomeworkRecord(
    $sectionId: String!, $recordId: String!, $result: String!, $resubmit: Boolean, $topupQids: [String!], $topupTime: Int
  ) {
    checkHomeworkRecord(
      sectionId: $sectionId, recordId: $recordId, result: $result, resubmit: $resubmit, topupQids: $topupQids, topupTime: $topupTime
    ) {
      recordId hwId state result
      resubmission { recordId hwId state topupFlag topupQids topupTime dueDate }
    }
  }
`;

export interface HwOutcomeResultT {
  recordId: string;
  hwId: string;
  state: string;
  result: string | null;
  chaseCount: number;
  dueDate: string | null;
  resubmission: {
    recordId: string;
    hwId: string;
    state: string;
    topupFlag: boolean;
    topupQids: string[];
    topupTime: number | null;
    dueDate: string | null;
  } | null;
}

/** One-tap outcome recording (HWG-1, D-#267) — fast-forwards the lifecycle then applies
 *  the check logic (CORRECT/PARTIAL/WRONG) or the chase logic (NOT_SUBMITTED). */
export const RECORD_HOMEWORK_OUTCOME = gql<
  { recordHomeworkOutcome: HwOutcomeResultT },
  {
    sectionId: string;
    recordId: string;
    outcome: string;
    resubmit?: boolean | null;
    topupQids?: string[] | null;
    topupTime?: number | null;
  }
>`
  mutation RecordHomeworkOutcome(
    $sectionId: String!, $recordId: String!, $outcome: String!, $resubmit: Boolean, $topupQids: [String!], $topupTime: Int
  ) {
    recordHomeworkOutcome(
      sectionId: $sectionId, recordId: $recordId, outcome: $outcome, resubmit: $resubmit, topupQids: $topupQids, topupTime: $topupTime
    ) {
      recordId hwId state result chaseCount dueDate
      resubmission { recordId hwId state topupFlag topupQids topupTime dueDate }
    }
  }
`;

export interface HwTransitionResultT {
  recordId: string;
  hwId: string;
  state: string;
  chaseCount: number;
  result: string | null;
  dueDate: string | null;
}

/** Apply one legal lifecycle transition to a per-student record (GIVEN→DUE→SUBMITTED…). */
export const TRANSITION_HOMEWORK_RECORD = gql<
  { transitionHomeworkRecord: HwTransitionResultT },
  { sectionId: string; recordId: string; toState: string; result?: string | null }
>`
  mutation TransitionHomeworkRecord($sectionId: String!, $recordId: String!, $toState: String!, $result: String) {
    transitionHomeworkRecord(sectionId: $sectionId, recordId: $recordId, toState: $toState, result: $result) {
      recordId hwId state chaseCount result dueDate
    }
  }
`;

/** D-#313: bulk early GIVEN → DUE for a picked set of the section's records. */
export const MARK_HOMEWORK_RECORDS_DUE = gql<
  { markHomeworkRecordsDue: number },
  { sectionId: string; recordIds: string[] }
>`
  mutation MarkHomeworkRecordsDue($sectionId: String!, $recordIds: [String!]!) {
    markHomeworkRecordsDue(sectionId: $sectionId, recordIds: $recordIds)
  }
`;

// RP-1 (D-#355): the two roster passes. The submit pass fast-forwards the
// uncrossed to SUBMITTED and chases the crossed FIRST-CROSS-ONLY; the return
// pass hands back the uncrossed checked khatas.
export interface HwSubmitPassEntry {
  recordId: string;
  submitted: boolean;
}
/** The reason picked when a pass corrects a same-day chase (D-#937). */
export interface CorrectionReasonVar {
  code: string;
  text?: string | null;
}
export const HOMEWORK_SUBMIT_PASS = gql<
  { homeworkSubmitPass: { submittedCount: number; chasedCount: number; unchangedCount: number; correctedCount: number } },
  { sectionId: string; itemId: string; entries: HwSubmitPassEntry[]; correctionReason?: CorrectionReasonVar | null }
>`
  mutation HomeworkSubmitPass($sectionId: String!, $itemId: String!, $entries: [HwSubmitPassEntryInput!]!, $correctionReason: CorrectionReasonInput) {
    homeworkSubmitPass(sectionId: $sectionId, itemId: $itemId, entries: $entries, correctionReason: $correctionReason) {
      submittedCount chasedCount unchangedCount correctedCount
    }
  }
`;

export interface HwReturnPassEntry {
  recordId: string;
  returned: boolean;
}
export const HOMEWORK_RETURN_PASS = gql<
  { homeworkReturnPass: { returnedCount: number; unchangedCount: number } },
  { sectionId: string; itemId: string; entries: HwReturnPassEntry[] }
>`
  mutation HomeworkReturnPass($sectionId: String!, $itemId: String!, $entries: [HwReturnPassEntryInput!]!) {
    homeworkReturnPass(sectionId: $sectionId, itemId: $itemId, entries: $entries) {
      returnedCount unchangedCount
    }
  }
`;

// --- HW-T4 roll-ups: watch-list / trim-pattern / question-usage (§7.3/§7.4/§8.4) ---

export interface HwWatchEntryT {
  studentId: string;
  resubmissionCount: number;
}
export interface HwWatchListT {
  classId: string;
  threshold: number;
  windowDays: number;
  watchList: HwWatchEntryT[];
}

export const HOMEWORK_WATCHLIST = gql<
  { homeworkWatchList: HwWatchListT },
  { sectionId: string; classId: string }
>`
  query HomeworkWatchList($sectionId: String!, $classId: String!) {
    homeworkWatchList(sectionId: $sectionId, classId: $classId) {
      classId
      threshold
      windowDays
      watchList { studentId resubmissionCount }
    }
  }
`;

export interface HwTrimFlagT {
  subject: string;
  trimmedDays: number;
  schoolDays: number;
  ratio: number;
  flagged: boolean;
}
export interface HwTrimPatternT {
  classId: string;
  schoolDays: number;
  threshold: number;
  flags: HwTrimFlagT[];
}

export const HOMEWORK_TRIM_PATTERN = gql<
  { homeworkTrimPattern: HwTrimPatternT },
  { sectionId: string; classId: string; from: string; to: string }
>`
  query HomeworkTrimPattern($sectionId: String!, $classId: String!, $from: String!, $to: String!) {
    homeworkTrimPattern(sectionId: $sectionId, classId: $classId, from: $from, to: $to) {
      classId
      schoolDays
      threshold
      flags { subject trimmedDays schoolDays ratio flagged }
    }
  }
`;

export interface HwUsageEntryT {
  qid: string;
  count: number;
}
export interface HwQuestionUsageT {
  classId: string;
  feed: HwUsageEntryT[];
}

export const QUESTION_USAGE_FEED = gql<
  { questionUsageFeed: HwQuestionUsageT },
  { sectionId: string; classId: string }
>`
  query QuestionUsageFeed($sectionId: String!, $classId: String!) {
    questionUsageFeed(sectionId: $sectionId, classId: $classId) {
      classId
      feed { qid count }
    }
  }
`;

// --- Class-teacher assignment (D-#42; roster:manage) -----------------------

export interface AssignClassTeacherResultT {
  id: string;
  classTeacherId: string | null;
}

export const ASSIGN_CLASS_TEACHER = gql<
  { assignClassTeacher: AssignClassTeacherResultT },
  { sectionId: string; userId?: string | null }
>`
  mutation AssignClassTeacher($sectionId: String!, $userId: String) {
    assignClassTeacher(sectionId: $sectionId, userId: $userId) {
      id
      classTeacherId
    }
  }
`;

export const ASSIGN_HOMEWORK_CONFIRMER = gql<
  { assignHomeworkConfirmer: { id: string; homeworkConfirmerId: string | null } },
  { sectionId: string; userId?: string | null }
>`
  mutation AssignHomeworkConfirmer($sectionId: String!, $userId: String) {
    assignHomeworkConfirmer(sectionId: $sectionId, userId: $userId) {
      id
      homeworkConfirmerId
    }
  }
`;

// School-wide homework supervisors — may reconcile ANY section's daily homework.
export interface HwSupervisorT {
  id: string;
  name: string;
}
export const HOMEWORK_SUPERVISORS_QUERY = gql<{ homeworkSupervisors: HwSupervisorT[] }, NoVars>`
  query HomeworkSupervisors {
    homeworkSupervisors { id name }
  }
`;
export const SET_HOMEWORK_SUPERVISOR = gql<
  { setHomeworkSupervisor: HwSupervisorT[] },
  { userId: string; on: boolean }
>`
  mutation SetHomeworkSupervisor($userId: String!, $on: Boolean!) {
    setHomeworkSupervisor(userId: $userId, on: $on) { id name }
  }
`;

// ===========================================================================
// Routine / Timetable (R-1..R-3) — routine:read / routine:manage
// ===========================================================================

export interface RoutineSlotT {
  id: string;
  groupType: string;
  groupId: string;
  classId: string | null;
  dayOfWeek: string;
  periodNumber: number;
  subject: string;
  track: string;
  isBreak: boolean;
  teacherId: string | null;
  roomId: string | null;
  effectiveFrom: string;
  effectiveTo: string | null;
  active: boolean;
  coverTeacherId: string | null;
  teacherName: string | null;
  coverTeacherName: string | null;
  startTime: string | null;
  endTime: string | null;
  groupName: string | null;
  /** DE-4: the period's roster class level — keys the inline homework topic picker. */
  classLevel: number | null;
  /** True only on myDay's synthesized rows (PXG-1 gap fix, D-#268): this period
   *  belongs to another (absent) teacher and the caller is covering it under an
   *  approved HR leave-cover slot — teacherName is the ABSENT teacher's name. */
  isCovering: boolean;
}

const ROUTINE_SLOT_FIELDS = `
  id groupType groupId classId dayOfWeek periodNumber subject track
  isBreak teacherId roomId effectiveFrom effectiveTo active coverTeacherId
  teacherName coverTeacherName startTime endTime groupName classLevel isCovering
`;

export const ROUTINE_SLOTS_QUERY = gql<
  { routineSlots: RoutineSlotT[] },
  { groupType: string; groupId: string; date?: string | null }
>`
  query RoutineSlots($groupType: String!, $groupId: String!, $date: String) {
    routineSlots(groupType: $groupType, groupId: $groupId, date: $date) { ${ROUTINE_SLOT_FIELDS} }
  }
`;

/** `date` (YYYY-MM-DD, optional) = the week as in force on that date; default today. */
export const MY_ROUTINE_QUERY = gql<{ myRoutineSlots: RoutineSlotT[] }, { date?: string | null }>`
  query MyRoutine($date: String) {
    myRoutineSlots(date: $date) { ${ROUTINE_SLOT_FIELDS} }
  }
`;

// UX-4 (D-#265): the staff Today dashboard — ONE read composing the caller's own
// periods for the date, summed homework work counts, and the attendance-pending flag.
export interface MyDayHomeworkT {
  pendingChecking: number;
  openResubmissions: number;
  activeChases: number;
}
/** A red backlog alert (D-#279): work owed today OR on a previous school day.
 *  `count` = pending DAYS for attendance/class_note, pending ITEMS for assignment_entry. */
export interface PendingAlertT {
  kind: string;
  count: number;
  oldestDateKey: string | null;
}
/** Principal/Office: per-class presence snapshot, rolled up from every attendance unit. */
export interface ClassPresenceT {
  classId: string;
  classLevel: number;
  classNameBn: string;
  markedCount: number;
  presentCount: number;
  absentCount: number;
  totalCount: number;
  complete: boolean;
}
/** Countdown to having the assignment question ready (D-#280). `dueAt` is the school
 *  day's start on the resolved delivery date; null once delivered or once overdue. */
export interface AssignmentPrepCellT {
  classLevel: number;
  subject: string;
  sectionId: string;
}
export interface AssignmentPrepT {
  dueAt: string;
  deliveryDateKey: string;
  weekNumber: number;
  items: number;
  /** Which (class × subject) still need preparing for the delivery week. */
  cells: AssignmentPrepCellT[];
}
export interface ClassTeacherSectionT {
  sectionId: string;
  nameBn: string;
  classLevel: number;
}
/** AS-T7 (D-#643) — one printed packet to hand out in the last period. */
export interface HandoutPacketT {
  entryId: string;
  subject: string;
  subjectTeacherId: string;
  subjectTeacherName: string | null;
  delivered: boolean;
  asId: string | null;
  description: string | null;
  /** A live ASSIGNMENT print request exists for this cell's delivery date. */
  printRequested: boolean;
}
export interface HandoutSectionT {
  sectionId: string;
  sectionNameBn: string;
  classId: string;
  classLevel: number;
  lastPeriodNumber: number | null;
  lastPeriodSubject: string | null;
  handoutTeacherId: string | null;
  handoutTeacherName: string | null;
  isCover: boolean;
  packets: HandoutPacketT[];
  /** Subjects that declared "no assignment this week" — named so the count adds up. */
  nilPackets: HandoutPacketT[];
}
export interface HandoutBoardT {
  date: string;
  weekNumber: number;
  deliveryDateKey: string | null;
  isDeliveryToday: boolean;
  sections: HandoutSectionT[];
}
const HANDOUT_PACKET_FIELDS = `
  entryId subject subjectTeacherId subjectTeacherName delivered asId description printRequested
`;
const HANDOUT_SECTION_FIELDS = `
  sectionId sectionNameBn classId classLevel
  lastPeriodNumber lastPeriodSubject handoutTeacherId handoutTeacherName isCover
  packets { ${HANDOUT_PACKET_FIELDS} }
  nilPackets { ${HANDOUT_PACKET_FIELDS} }
`;
/** The office/whole-school handout board for the week containing `date` (AS-T7). */
export const ASSIGNMENT_HANDOUT_BOARD_QUERY = gql<
  { assignmentHandoutBoard: HandoutBoardT },
  { date: string }
>`
  query AssignmentHandoutBoard($date: String!) {
    assignmentHandoutBoard(date: $date) {
      date
      weekNumber
      deliveryDateKey
      isDeliveryToday
      sections { ${HANDOUT_SECTION_FIELDS} }
    }
  }
`;
export interface MyDayT {
  date: string;
  dayType: string;
  slots: RoutineSlotT[];
  homework: MyDayHomeworkT;
  attendancePending: boolean;
  alerts: PendingAlertT[];
  assignmentPrep: AssignmentPrepT | null;
  classPresence: ClassPresenceT[];
  classTeacherOf: ClassTeacherSectionT[];
  returningStudents: ReturningStudentT[];
  /** AS-T7: sections whose last period the caller takes on a delivery day. */
  assignmentHandout: HandoutSectionT[];
}
// D-#316 — the Principal/Office Today dashboard (generic cards).
export interface AdminCardBadgeT {
  key: string;
  value: number;
  tone: string;
}
export interface AdminCardRowT {
  title: string;
  subtitle: string | null;
  value: string | null;
  tone: string;
}
export interface AdminTodayCardT {
  key: string;
  badges: AdminCardBadgeT[];
  rows: AdminCardRowT[];
  moreCount: number;
}
export const ADMIN_TODAY_QUERY = gql<{ adminToday: AdminTodayCardT[] }, { date: string }>`
  query AdminToday($date: String!) {
    adminToday(date: $date) {
      key
      badges { key value tone }
      rows { title subtitle value tone }
      moreCount
    }
  }
`;

// D-#318 — the teacher's OWN sections' attendance for a date (counts + absentees).
export interface SectionAttendanceAbsenteeT {
  studentId: string;
  name: string;
  nameBn: string | null;
  rollNumber: string | null;
  schoolId: string;
  leaveCovered: boolean;
}
export interface SectionAttendanceT {
  sectionId: string;
  sectionNameBn: string;
  classLevel: number;
  presentCount: number;
  absentCount: number;
  totalCount: number;
  complete: boolean;
  absentees: SectionAttendanceAbsenteeT[];
}
export const MY_SECTION_ATTENDANCE = gql<
  { mySectionAttendance: SectionAttendanceT[] },
  { dateKey: string }
>`
  query MySectionAttendance($dateKey: String!) {
    mySectionAttendance(dateKey: $dateKey) {
      sectionId sectionNameBn classLevel presentCount absentCount totalCount complete
      absentees { studentId name nameBn rollNumber schoolId leaveCovered }
    }
  }
`;

export interface ReturningOpenItemT {
  recordId: string;
  tracker: string;
  workId: string;
  subject: string;
  state: string;
  description: string | null;
  chaseCount: number;
  /** REDELIVER (hand it out) | COLLECT (take it in) — never mixed. */
  group: string;
}

export interface ReturningStudentT {
  studentId: string;
  studentNameBn: string;
  sectionId: string;
  /** RETURNED (attendance confirmed) | EXPECTED (leave register only). */
  source: string;
  daysAbsent: number;
  leaveEndedKey: string | null;
  items: ReturningOpenItemT[];
}

export const MY_DAY_QUERY = gql<{ myDay: MyDayT }, { date: string }>`
  query MyDay($date: String!) {
    myDay(date: $date) {
      date
      dayType
      slots { ${ROUTINE_SLOT_FIELDS} }
      homework { pendingChecking openResubmissions activeChases }
      attendancePending
      alerts { kind count oldestDateKey }
      assignmentPrep { dueAt deliveryDateKey weekNumber items cells { classLevel subject sectionId } }
      classPresence {
        classId classLevel classNameBn markedCount presentCount absentCount totalCount complete
      }
      classTeacherOf { sectionId nameBn classLevel }
      returningStudents {
        studentId studentNameBn sectionId source daysAbsent leaveEndedKey
        items { recordId tracker workId subject state description chaseCount group }
      }
      assignmentHandout { ${HANDOUT_SECTION_FIELDS} }
    }
  }
`;

/** D-#918 — only the caller's own periods, for the admin dashboard's আমার পিরিয়ড strip. */
export const MY_DAY_SLOTS_QUERY = gql<
  { myDay: Pick<MyDayT, "date" | "dayType" | "slots"> },
  { date: string }
>`
  query MyDaySlots($date: String!) {
    myDay(date: $date) {
      date
      dayType
      slots { ${ROUTINE_SLOT_FIELDS} }
    }
  }
`;

/** D-#290 — the Principal/Office "who didn't reconcile?" report. */
export interface HwReconMissT {
  dateKey: string;
  sectionId: string;
  sectionNameBn: string;
  classLevel: number;
  confirmerName: string | null;
  declaredItems: number;
  declaredMinutes: number;
}
export interface AsReconMissT {
  weekNumber: number;
  deliveryDateKey: string;
  sectionId: string;
  sectionNameBn: string;
  classLevel: number;
  confirmerName: string | null;
  draftItems: number;
  draftMinutes: number;
}
export interface HwNotDeclaredT {
  dateKey: string;
  sectionId: string;
  sectionNameBn: string;
  classLevel: number;
  subject: string;
  teacherName: string | null;
}
export interface HwNilDeclaredT {
  dateKey: string;
  sectionId: string;
  sectionNameBn: string;
  classLevel: number;
  subject: string;
  teacherName: string | null;
  reason: string;
}
export interface AsNilDeclaredT {
  weekNumber: number;
  weekStartKey: string;
  deliveryDateKey: string;
  sectionId: string;
  sectionNameBn: string;
  classLevel: number;
  subject: string;
  teacherName: string | null;
  reason: string;
}
/** D-#309: rotation-expected assignment nobody declared — per section × subject × week. */
export interface AsNotDeclaredT {
  weekNumber: number;
  weekStartKey: string;
  deliveryDateKey: string | null;
  sectionId: string;
  sectionNameBn: string;
  classLevel: number;
  subject: string;
  teacherName: string | null;
}
/** D-#459: rotation-expected assignment with no matching ASSIGNMENT print request. */
export interface AsNotPrintedT {
  weekNumber: number;
  weekStartKey: string;
  deliveryDateKey: string | null;
  sectionId: string;
  sectionNameBn: string;
  classLevel: number;
  subject: string;
  teacherName: string | null;
}
export interface ReconReportT {
  fromKey: string;
  toKey: string;
  hwMisses: HwReconMissT[];
  asMisses: AsReconMissT[];
  hwNotDeclared: HwNotDeclaredT[];
  hwNilDeclared: HwNilDeclaredT[];
  asNilDeclared: AsNilDeclaredT[];
  asNotDeclared: AsNotDeclaredT[];
  asNotPrinted: AsNotPrintedT[];
}
// D-#350 — homework lifecycle report, teacher-first (Principal/Office).
export interface HwTeacherLifecycleRowT {
  teacherId: string;
  teacherName: string;
  declaredItems: number;
  issuedItems: number;
  given: number;
  submitted: number;
  checked: number;
  returned: number;
  pendingSubmission: number;
  pendingChecking: number;
  pendingReturn: number;
  chasedPending: number;
}
export interface HwBacklogRowT {
  sectionId: string;
  sectionNameBn: string;
  classLevel: number;
  subject: string;
  teacherName: string | null;
  count: number;
  oldestDays: number;
}
export interface HwLifecycleReportT {
  fromKey: string;
  toKey: string;
  backlogThresholdDays: number;
  teachers: HwTeacherLifecycleRowT[];
  backlog: HwBacklogRowT[];
}
/** The drill-down behind a pending number: a named stuck student. */
export type HwPendingStage = "SUBMISSION" | "CHECK" | "RETURN" | "CHASE";
export interface HwPendingStudentT {
  studentId: string;
  name: string;
  nameBn: string | null;
  rollNumber: string | null;
  sectionNameBn: string | null;
  classLevel: number;
  subject: string;
  guardianPhone: string | null;
  state: string;
  daysWaiting: number;
  chaseCount: number;
  /** Grouping + navigation for the drill sheet (owner ask 2026-08-04). */
  hwItemId: string;
  dateGiven: string;
  sectionId: string;
  classId: string;
}
export const HW_LIFECYCLE_REPORT_QUERY = gql<
  { homeworkLifecycleReport: HwLifecycleReportT },
  { from: string; to: string; classLevel?: number | null; subject?: string | null }
>`
  query HomeworkLifecycleReport($from: String!, $to: String!, $classLevel: Int, $subject: String) {
    homeworkLifecycleReport(from: $from, to: $to, classLevel: $classLevel, subject: $subject) {
      fromKey
      toKey
      backlogThresholdDays
      teachers { teacherId teacherName declaredItems issuedItems given submitted checked returned pendingSubmission pendingChecking pendingReturn chasedPending }
      backlog { sectionId sectionNameBn classLevel subject teacherName count oldestDays }
    }
  }
`;

/** The caller's OWN homework lifecycle row — the teacher-dashboard card (owner 2026-07-25). */
export const MY_HW_LIFECYCLE_QUERY = gql<
  { myHomeworkLifecycle: HwTeacherLifecycleRowT },
  { from: string; to: string }
>`
  query MyHomeworkLifecycle($from: String!, $to: String!) {
    myHomeworkLifecycle(from: $from, to: $to) {
      teacherId teacherName declaredItems issuedItems given submitted checked returned pendingSubmission pendingChecking pendingReturn chasedPending
    }
  }
`;

export const HW_LIFECYCLE_PENDING_QUERY = gql<
  { homeworkLifecyclePending: HwPendingStudentT[] },
  { from: string; to: string; teacherId: string; stage: HwPendingStage; classLevel?: number | null; subject?: string | null }
>`
  query HomeworkLifecyclePending(
    $from: String!
    $to: String!
    $teacherId: String!
    $stage: String!
    $classLevel: Int
    $subject: String
  ) {
    homeworkLifecyclePending(from: $from, to: $to, teacherId: $teacherId, stage: $stage, classLevel: $classLevel, subject: $subject) {
      studentId
      name
      nameBn
      rollNumber
      sectionNameBn
      classLevel
      subject
      guardianPhone
      state
      daysWaiting
      chaseCount
      hwItemId
      dateGiven
      sectionId
      classId
    }
  }
`;

export const RECON_REPORT_QUERY = gql<
  { reconciliationReport: ReconReportT },
  { from: string; to: string }
>`
  query ReconciliationReport($from: String!, $to: String!) {
    reconciliationReport(from: $from, to: $to) {
      fromKey
      toKey
      hwMisses { dateKey sectionId sectionNameBn classLevel confirmerName declaredItems declaredMinutes }
      asMisses { weekNumber deliveryDateKey sectionId sectionNameBn classLevel confirmerName draftItems draftMinutes }
      hwNotDeclared { dateKey sectionId sectionNameBn classLevel subject teacherName }
      hwNilDeclared { dateKey sectionId sectionNameBn classLevel subject teacherName reason }
      asNilDeclared { weekNumber weekStartKey deliveryDateKey sectionId sectionNameBn classLevel subject teacherName reason }
      asNotDeclared { weekNumber weekStartKey deliveryDateKey sectionId sectionNameBn classLevel subject teacherName }
      asNotPrinted { weekNumber weekStartKey deliveryDateKey sectionId sectionNameBn classLevel subject teacherName }
    }
  }
`;

// Master grid (admin overview): all groups × periods for one day + conflicts.
export interface RoutineMasterColumnT { periodNumber: number; startTime: string | null; endTime: string | null; isBreak: boolean; }
export interface RoutineMasterRowT { groupType: string; groupId: string; label: string; sublabel: string | null; }
export interface RoutineMasterSlotT { id: string; groupType: string; groupId: string; periodNumber: number; subject: string; track: string; isBreak: boolean; teacherId: string | null; teacherName: string | null; roomId: string | null; }
export interface RoutineMasterConflictT { periodNumber: number; teacherId: string; teacherName: string | null; labels: string[]; }
export interface RoutineMasterT {
  day: string;
  columns: RoutineMasterColumnT[];
  rows: RoutineMasterRowT[];
  slots: RoutineMasterSlotT[];
  conflicts: RoutineMasterConflictT[];
}
const ROUTINE_MASTER_FIELDS = `
  day
  columns { periodNumber startTime endTime isBreak }
  rows { groupType groupId label sublabel }
  slots { id groupType groupId periodNumber subject track isBreak teacherId teacherName roomId }
  conflicts { periodNumber teacherId teacherName labels }
`;
export const ROUTINE_MASTER_QUERY = gql<{ routineMaster: RoutineMasterT }, { day: string }>`
  query RoutineMaster($day: String!) { routineMaster(day: $day) { ${ROUTINE_MASTER_FIELDS} } }
`;

/** D-#291 — the routine's teacher(s) per subject in a section (grant/timetable mismatch view). */
export interface SubjectRoutineTeachersT {
  subject: string;
  teacherIds: string[];
  teacherNames: string[];
}
export const SECTION_SUBJECT_ROUTINE_TEACHERS = gql<
  { sectionSubjectRoutineTeachers: SubjectRoutineTeachersT[] },
  { sectionId: string }
>`
  query SectionSubjectRoutineTeachers($sectionId: String!) {
    sectionSubjectRoutineTeachers(sectionId: $sectionId) { subject teacherIds teacherNames }
  }
`;
export const REASSIGN_ROUTINE_SUBJECT_TEACHER = gql<
  { reassignRoutineSubjectTeacher: { updatedSlots: number; warnings: string[] } },
  { sectionId: string; subject: string; teacherId: string; groupType?: string | null; fromTeacherId?: string | null }
>`
  mutation ReassignRoutineSubjectTeacher($sectionId: String!, $subject: String!, $teacherId: String!, $groupType: String, $fromTeacherId: String) {
    reassignRoutineSubjectTeacher(sectionId: $sectionId, subject: $subject, teacherId: $teacherId, groupType: $groupType, fromTeacherId: $fromTeacherId) {
      updatedSlots
      warnings
    }
  }
`;
export const ROUTINE_MASTER_WEEK_QUERY = gql<{ routineMasterWeek: RoutineMasterT[] }, { date?: string | null }>`
  query RoutineMasterWeek($date: String) { routineMasterWeek(date: $date) { ${ROUTINE_MASTER_FIELDS} } }
`;

/** D-#674 — the live class board: class × period, who actually takes each meeting.
 *  `status` is ON_DUTY | COVERED | UNCOVERED | UNASSIGNED; `phase` past|current|upcoming
 *  (the app RE-derives phase from the device clock every minute — see LiveClassCard). */
export interface LiveClassCellT {
  slotId: string;
  groupType: string;
  groupId: string;
  groupName: string | null;
  classLevel: number | null;
  periodNumber: number;
  startTime: string | null;
  endTime: string | null;
  subject: string;
  track: string;
  teacherId: string | null;
  teacherName: string | null;
  coverTeacherId: string | null;
  coverTeacherName: string | null;
  pendingCoverTeacherName: string | null;
  coverSlotStatus: string | null;
  absenceReason: string | null;
  status: string;
  phase: string;
}
export interface LiveBoardPeriodT {
  periodNumber: number;
  startTime: string;
  endTime: string;
  isBreak: boolean;
  phase: string;
}
export interface LiveBoardRowT {
  groupType: string;
  groupId: string;
  label: string;
  sublabel: string | null;
  classLevel: number | null;
}
export interface LiveClassBoardT {
  date: string;
  dayType: string;
  season: string;
  dayStartHHMM: string;
  nowHHMM: string;
  periods: LiveBoardPeriodT[];
  rows: LiveBoardRowT[];
  cells: LiveClassCellT[];
  liveCount: number;
  uncoveredNowCount: number;
  uncoveredTodayCount: number;
}
export const LIVE_CLASS_BOARD_QUERY = gql<{ liveClassBoard: LiveClassBoardT }, { date: string }>`
  query LiveClassBoard($date: String!) {
    liveClassBoard(date: $date) {
      date
      dayType
      season
      dayStartHHMM
      nowHHMM
      periods { periodNumber startTime endTime isBreak phase }
      rows { groupType groupId label sublabel classLevel }
      cells {
        slotId groupType groupId groupName classLevel periodNumber startTime endTime
        subject track teacherId teacherName coverTeacherId coverTeacherName
        pendingCoverTeacherName coverSlotStatus absenceReason status phase
      }
      liveCount
      uncoveredNowCount
      uncoveredTodayCount
    }
  }
`;

export interface SubjectGroupT {
  id: string;
  track: string;
  level: string;
  gender: string;
  code: string;
  nameBn: string;
  active: boolean;
}

export const SUBJECT_GROUPS_QUERY = gql<
  { subjectGroups: SubjectGroupT[] },
  { track?: string | null; includeInactive?: boolean | null }
>`
  query SubjectGroups($track: String, $includeInactive: Boolean) {
    subjectGroups(track: $track, includeInactive: $includeInactive) {
      id track level gender code nameBn active
    }
  }
`;

export const CREATE_SUBJECT_GROUP = gql<
  { createSubjectGroup: SubjectGroupT },
  { track: string; level: string; gender: string; code: string; nameBn: string }
>`
  mutation CreateSubjectGroup(
    $track: String!
    $level: String!
    $gender: String!
    $code: String!
    $nameBn: String!
  ) {
    createSubjectGroup(
      track: $track
      level: $level
      gender: $gender
      code: $code
      nameBn: $nameBn
    ) {
      id track level gender code nameBn active
    }
  }
`;

export const SET_SUBJECT_GROUP_ACTIVE = gql<
  { setSubjectGroupActive: SubjectGroupT },
  { groupId: string; active: boolean }
>`
  mutation SetSubjectGroupActive($groupId: String!, $active: Boolean!) {
    setSubjectGroupActive(groupId: $groupId, active: $active) {
      id track level gender code nameBn active
    }
  }
`;

export interface GroupMemberT {
  id: string;
  name: string;
  schoolId: string;
}

export const SUBJECT_GROUP_MEMBER_PROFILES = gql<
  { subjectGroupMemberProfiles: GroupMemberT[] },
  { groupId: string }
>`
  query SubjectGroupMemberProfiles($groupId: String!) {
    subjectGroupMemberProfiles(groupId: $groupId) { id name schoolId }
  }
`;

export const ADD_GROUP_MEMBER = gql<
  { addGroupMember: boolean },
  { groupId: string; studentId: string }
>`
  mutation AddGroupMember($groupId: String!, $studentId: String!) {
    addGroupMember(groupId: $groupId, studentId: $studentId)
  }
`;

export const REMOVE_GROUP_MEMBER = gql<
  { removeGroupMember: boolean },
  { groupId: string; studentId: string }
>`
  mutation RemoveGroupMember($groupId: String!, $studentId: String!) {
    removeGroupMember(groupId: $groupId, studentId: $studentId)
  }
`;

export interface CreateSlotResultT {
  warnings: string[];
  slot: RoutineSlotT;
}

export const CREATE_ROUTINE_SLOT = gql<
  { createRoutineSlot: CreateSlotResultT },
  {
    groupType: string;
    groupId: string;
    dayOfWeek: string;
    periodNumber: number;
    subject: string;
    track: string;
    isBreak: boolean;
    teacherId?: string | null;
    roomId?: string | null;
    effectiveFrom: string;
    effectiveTo?: string | null;
  }
>`
  mutation CreateRoutineSlot(
    $groupType: String!, $groupId: String!, $dayOfWeek: String!, $periodNumber: Int!,
    $subject: String!, $track: String!, $isBreak: Boolean!, $teacherId: String,
    $roomId: String, $effectiveFrom: String!, $effectiveTo: String
  ) {
    createRoutineSlot(
      groupType: $groupType, groupId: $groupId, dayOfWeek: $dayOfWeek, periodNumber: $periodNumber,
      subject: $subject, track: $track, isBreak: $isBreak, teacherId: $teacherId,
      roomId: $roomId, effectiveFrom: $effectiveFrom, effectiveTo: $effectiveTo
    ) {
      warnings
      slot { ${ROUTINE_SLOT_FIELDS} }
    }
  }
`;

export const UPDATE_ROUTINE_SLOT = gql<
  { updateRoutineSlot: CreateSlotResultT },
  { id: string; subject: string; track: string; teacherId?: string | null; roomId?: string | null }
>`
  mutation UpdateRoutineSlot($id: String!, $subject: String!, $track: String!, $teacherId: String, $roomId: String) {
    updateRoutineSlot(id: $id, subject: $subject, track: $track, teacherId: $teacherId, roomId: $roomId) {
      warnings
      slot { ${ROUTINE_SLOT_FIELDS} }
    }
  }
`;

export const DELETE_ROUTINE_SLOT = gql<
  { deleteRoutineSlot: boolean },
  { id: string }
>`
  mutation DeleteRoutineSlot($id: String!) {
    deleteRoutineSlot(id: $id)
  }
`;

// --- Routine cover / proxy-manage (R-4) ------------------------------------

export const ROUTINE_FOR_DATE_QUERY = gql<
  { routineForDate: RoutineSlotT[] },
  { groupType: string; groupId: string; date: string }
>`
  query RoutineForDate($groupType: String!, $groupId: String!, $date: String!) {
    routineForDate(groupType: $groupType, groupId: $groupId, date: $date) { ${ROUTINE_SLOT_FIELDS} }
  }
`;

export interface AvailabilityRowT {
  teacherId: string;
  name: string;
  classCount: number;
  free: boolean;
}

export const TEACHER_AVAILABILITY_QUERY = gql<
  { teacherAvailability: AvailabilityRowT[] },
  { date: string; periodNumber: number }
>`
  query TeacherAvailability($date: String!, $periodNumber: Int!) {
    teacherAvailability(date: $date, periodNumber: $periodNumber) {
      teacherId name classCount free
    }
  }
`;

// ===========================================================================
// Guardian portal (GP-1/GP-2, D-#68/#69) — guardian:read_child, link-scoped.
// The slot shape is the NARROW guardian type: subject + period + time ONLY.
// ===========================================================================

export interface GuardianChildGroupT {
  id: string;
  name: string;
}

export interface GuardianChildT {
  studentId: string;
  name: string;
  nameBn: string;
  gender: string | null;
  classLevel: number;
  rosterClassLabel: string;
  sectionId: string;
  sectionCode: string;
  sectionName: string;
  quranGroup: GuardianChildGroupT | null;
  arabicGroup: GuardianChildGroupT | null;
}

export const MY_CHILDREN_QUERY = gql<{ myChildren: GuardianChildT[] }, NoVars>`
  query MyChildren {
    myChildren {
      studentId name nameBn gender classLevel rosterClassLabel sectionId sectionCode sectionName
      quranGroup { id name }
      arabicGroup { id name }
    }
  }
`;

export interface GuardianSlotT {
  subject: string;
  subjectLabelBn: string;
  periodNumber: number;
  startHHMM: string | null;
  endHHMM: string | null;
}

export interface GuardianDayT {
  dayType: string;
  dayTypeLabelBn: string;
  holidayNameBn: string | null;
  slots: GuardianSlotT[];
}

export const CHILD_ROUTINE_QUERY = gql<
  { childRoutine: GuardianDayT },
  { studentId: string; date: string }
>`
  query ChildRoutine($studentId: String!, $date: String!) {
    childRoutine(studentId: $studentId, date: $date) {
      dayType dayTypeLabelBn holidayNameBn
      slots { subject subjectLabelBn periodNumber startHHMM endHHMM }
    }
  }
`;

/** GP-9 (D-#506): one day of the child's routine, with its date. */
export interface GuardianRoutineDayT extends GuardianDayT {
  dateKey: string;
}

/** The child's routine for a WHOLE window in one round-trip — what makes it
 *  possible to say "this subject had a period and declared nothing". */
export const CHILD_ROUTINE_RANGE_QUERY = gql<
  { childRoutineRange: GuardianRoutineDayT[] },
  { studentId: string; from: string; to: string }
>`
  query ChildRoutineRange($studentId: String!, $from: String!, $to: String!) {
    childRoutineRange(studentId: $studentId, from: $from, to: $to) {
      dateKey dayType dayTypeLabelBn holidayNameBn
      slots { subject subjectLabelBn periodNumber startHHMM endHHMM }
    }
  }
`;

/** A worksheet/handout the teacher attached to the note. Bytes stream through
 *  GET /files/:id; the gate checks the guardian has a child in the note's group. */
export interface GuardianClassNoteAttachmentT {
  id: string;
  name: string;
  mime: string;
}

export interface GuardianClassNoteT {
  subject: string;
  subjectLabelBn: string;
  periodNumber: number | null;
  taughtSummaryBn: string;
  homework: {
    hwId: string;
    subject: string;
    subjectLabelBn: string;
    qCount: number | null;
    timeDecl: number;
    /** DE-6 (D-#478): what the homework is. Null on pre-D-#317 items. */
    description: string | null;
  } | null;
  attachments: GuardianClassNoteAttachmentT[];
}

export const CHILD_CLASS_NOTES_QUERY = gql<
  { childClassNotes: GuardianClassNoteT[] },
  { studentId: string; date: string }
>`
  query ChildClassNotes($studentId: String!, $date: String!) {
    childClassNotes(studentId: $studentId, date: $date) {
      subject subjectLabelBn periodNumber taughtSummaryBn
      homework { hwId subject subjectLabelBn qCount timeDecl description }
      attachments { id name mime }
    }
  }
`;

/** One day of the class-notes history (D-#476). */
export interface GuardianClassNoteDayT {
  dateKey: string;
  notes: GuardianClassNoteT[];
}

/** D-#476: the whole history window in ONE request. The history screen used to
 *  fire CHILD_CLASS_NOTES_QUERY once per day, which is what capped it at a week. */
export const CHILD_CLASS_NOTES_RANGE_QUERY = gql<
  { childClassNotesRange: GuardianClassNoteDayT[] },
  { studentId: string; from: string; to: string }
>`
  query ChildClassNotesRange($studentId: String!, $from: String!, $to: String!) {
    childClassNotesRange(studentId: $studentId, from: $from, to: $to) {
      dateKey
      notes {
        subject subjectLabelBn periodNumber taughtSummaryBn
        homework { hwId subject subjectLabelBn qCount timeDecl description }
        attachments { id name mime }
      }
    }
  }
`;

export interface GuardianHwRecordT {
  recordId: string;
  hwId: string;
  subject: string;
  subjectLabelBn: string;
  /** The day THIS record reached the child (D-#682) — a resubmission or a
   *  re-delivery carries the day it came home, not the original declaration. */
  dateGiven: string;
  /** The day the ITEM was declared; equals dateGiven on an ordinary record. */
  itemDateGiven: string;
  /** Absent at issue, handed out later. */
  redelivered: boolean;
  state: string;
  stateLabelBn: string;
  givenAt: string | null;
  dueDate: string | null;
  submittedAt: string | null;
  checkedAt: string | null;
  returnedAt: string | null;
  chaseCount: number;
  result: string | null;
  resultLabelBn: string | null;
  /** AL-5: a linked homework's total (½ marks) — "৮/১০ — ভালো"; null when it has no sheet. */
  earnedMarks?: number | null;
  availableMarks?: number | null;
  description: string | null;
  qCount: number | null;
  timeDecl: number;
  resubOf: string | null;
  topupFlag: boolean;
  topupQCount: number;
  topupTimeMin: number | null;
  questionFileId: string | null;
  answerFileId: string | null;
  attachmentIds: string[];
  /** GC-3: may a guardian file "done at home" on this row right now? */
  canClaim: boolean;
  /** Why the button is absent under the same-day floor (D-#683); null otherwise. */
  claimHoldBn: string | null;
  claim: GuardianWorkClaimT | null;
}

export interface GuardianWorkClaimT {
  claimId: string;
  status: string;
  statusLabelBn: string;
  claimedAt: string;
  resolvedAt: string | null;
  rejectReasonLabelBn: string | null;
  rejectNote: string | null;
  attemptNumber: number;
  canReclaim: boolean;
}

const WORK_CLAIM_FIELDS = `
  claimId status statusLabelBn claimedAt resolvedAt
  rejectReasonLabelBn rejectNote attemptNumber canReclaim
`;

export const CHILD_HOMEWORK_QUERY = gql<
  { childHomework: GuardianHwRecordT[] },
  { studentId: string; from: string; to: string }
>`
  query ChildHomework($studentId: String!, $from: String!, $to: String!) {
    childHomework(studentId: $studentId, from: $from, to: $to) {
      recordId hwId subject subjectLabelBn dateGiven itemDateGiven redelivered state stateLabelBn
      givenAt dueDate submittedAt checkedAt returnedAt
      chaseCount result resultLabelBn earnedMarks availableMarks description qCount timeDecl resubOf
      topupFlag topupQCount topupTimeMin
      questionFileId answerFileId attachmentIds
      canClaim claimHoldBn
      claim { ${WORK_CLAIM_FIELDS} }
    }
  }
`;

export interface GuardianDayLoadT {
  studentId: string;
  baseMinutes: number;
  topupMinutes: number;
  totalMinutes: number;
  ceiling: number;
  overCeiling: boolean;
}

export const CHILD_DAY_LOAD_QUERY = gql<
  { childDayLoad: GuardianDayLoadT },
  { studentId: string; date: string }
>`
  query ChildDayLoad($studentId: String!, $date: String!) {
    childDayLoad(studentId: $studentId, date: $date) {
      studentId baseMinutes topupMinutes totalMinutes ceiling overCeiling
    }
  }
`;

export interface SubstitutionT {
  id: string;
  slotId: string;
  date: string;
  coverTeacherId: string;
  absentTeacherId: string | null;
  reason: string | null;
  active: boolean;
  coverTeacherName: string | null;
  absentTeacherName: string | null;
  subject: string | null;
  periodNumber: number | null;
  dayOfWeek: string | null;
  groupName: string | null;
}

export const COVERS_FOR_DATE_QUERY = gql<
  { coversForDate: SubstitutionT[] },
  { date: string }
>`
  query CoversForDate($date: String!) {
    coversForDate(date: $date) {
      id slotId date coverTeacherId absentTeacherId reason active
      coverTeacherName absentTeacherName subject periodNumber dayOfWeek groupName
    }
  }
`;

export const ASSIGN_COVER = gql<
  { assignCover: SubstitutionT },
  { slotId: string; date: string; coverTeacherId: string; reason?: string | null; durationDays?: number | null }
>`
  mutation AssignCover($slotId: String!, $date: String!, $coverTeacherId: String!, $reason: String, $durationDays: Int) {
    assignCover(slotId: $slotId, date: $date, coverTeacherId: $coverTeacherId, reason: $reason, durationDays: $durationDays) {
      id slotId coverTeacherId active
    }
  }
`;

export const CANCEL_COVER = gql<{ cancelCover: boolean }, { id: string }>`
  mutation CancelCover($id: String!) {
    cancelCover(id: $id)
  }
`;

// --- Routine triggers + class-note / daily-diary (R-5) ---------------------

export interface ClassNoteT {
  id: string;
  slotId: string;
  groupType: string;
  groupId: string;
  date: string;
  subject: string;
  taughtSummaryBn: string;
  homeworkItemId: string | null;
  attachmentIds: string[];
  publishedBy: string;
  publishedAt: string;
  /** LP-1 (D-#822): the session plan(s) this period taught, or why none; null = not answered. */
  lessonDelivery: LessonDeliveryT | null;
}

// --- Lesson-plan progress LP-1 (D-#820–#822) -------------------------------

export interface LessonDeliveryT {
  noteId: string;
  dateKey: string;
  sessions: Array<{ key: string; chapter: string; anchorWord: string; sessionIndex: number; sessionOf: number; titleBn: string; finished: boolean }>;
  noneReason: string | null;
  noneNote: string | null;
}

export interface LessonPlanSessionT {
  key: string;
  chapter: string;
  anchorWord: string;
  chapterTitle: string | null;
  sessionIndex: number;
  sessionOf: number;
  titleBn: string;
  artifactId: string;
  finishedOn: string[];
  startedOn: string[];
  /** Class-note auto-fill: from the plan header; null = the plan has none / not clearly stated. */
  objectiveBn: string | null;
  homeworkBn: string | null;
  homeworkMinutes: number | null;
  /** A question-bank task was left out of the plan's homework: the teacher writes it. */
  homeworkNeedsPick: boolean | null;
  topicCode: string | null;
  isDraft: boolean | null;
}

/** OT-5 (prd-objective-tree §8.3): one objective row of a শাখা × subject — taught on / not yet, absent that day. */
export interface LessonObjectiveRowT {
  code: string;
  labelBn: string | null;
  chapterNumber: number | null;
  inCatalogue: boolean;
  sessions: Array<{ key: string; chapter: string; anchorWord: string; sessionIndex: number; sessionOf: number; titleBn: string }>;
  /** [] = not taught yet in this শাখা. */
  taught: Array<{ dateKey: string; attendanceTaken: boolean; absent: Array<{ studentId: string; name: string }> }>;
  absentCount: number;
}

export const LESSON_OBJECTIVE_ROW_FIELDS = `
  code labelBn chapterNumber inCatalogue absentCount
  sessions { key chapter anchorWord sessionIndex sessionOf titleBn }
  taught { dateKey attendanceTaken absent { studentId name } }
`;

/** The class note's lesson-plan answer: sessions, OR a reason (D-#821). */
export interface LessonPlanIn {
  sessions?: Array<{ key: string; finished: boolean }>;
  noneReason?: string | null;
  noneNote?: string | null;
}

const LESSON_DELIVERY_FIELDS = `noteId dateKey sessions { key chapter anchorWord sessionIndex sessionOf titleBn finished } noneReason noneNote`;

export const LESSON_PLAN_FOR_SLOT_QUERY = gql<
  {
    lessonPlanForSlot: {
      applies: boolean;
      sessions: LessonPlanSessionT[];
      suggestedKey: string | null;
      delivery: LessonDeliveryT | null;
    };
  },
  { slotId: string; date: string }
>`
  query LessonPlanForSlot($slotId: String!, $date: String!) {
    lessonPlanForSlot(slotId: $slotId, date: $date) {
      applies suggestedKey
      sessions { key chapter anchorWord chapterTitle sessionIndex sessionOf titleBn artifactId finishedOn startedOn objectiveBn homeworkBn homeworkMinutes homeworkNeedsPick topicCode isDraft }
      delivery { ${LESSON_DELIVERY_FIELDS} }
    }
  }
`;

/** D-#952: the school switch "ক্লাস নোটে পাঠ পরিকল্পনার প্রশ্ন" (default off; a missing row is off). */
export interface LessonPlanQuestionSettingT {
  on: boolean;
  updatedAt: string | null;
}

export const LESSON_PLAN_QUESTION_SETTING_QUERY = gql<{ lessonPlanQuestionSetting: LessonPlanQuestionSettingT }, Record<string, never>>`
  query LessonPlanQuestionSetting {
    lessonPlanQuestionSetting { on updatedAt }
  }
`;

export const SET_LESSON_PLAN_QUESTION_ON = gql<{ setLessonPlanQuestionOn: LessonPlanQuestionSettingT }, { on: boolean }>`
  mutation SetLessonPlanQuestionOn($on: Boolean!) {
    setLessonPlanQuestionOn(on: $on) { on updatedAt }
  }
`;

// --- Lesson-plan progress LP-2 (D-#824/#826) --------------------------------

export interface LessonProgressRowT {
  sectionId: string;
  classLevel: number;
  classNameBn: string;
  sectionNameBn: string;
  subject: string;
  total: number;
  finished: number;
  pct: number;
  finishedLast4Weeks: number;
  pacePerWeek: number;
  projectedFinishKey: string | null;
  lastFinishedKey: string | null;
  daysSinceLastFinished: number | null;
  skipped: number;
  reasons: { revision: number; test: number; other: number };
  unansweredNotes: number;
  lagSessions: number;
  /** LP-4 (D-#827): catch-up tasks raised here that are not done. */
  openCatchups: number;
  /** AL-11 (D-#1675): ON_TRACK | BEHIND | NO_TARGET against the class × subject's term target. */
  targetState: "ON_TRACK" | "BEHIND" | "NO_TARGET" | string;
  targetTerm: string | null;
  targetDate: string | null;
  targetSessions: number;
  expectedByToday: number;
  behindBy: number;
  /** Null when the শাখা has no routine period for the subject. */
  weeksBehind: number | null;
  /** The year has at least one target; with none both screens hide the on-track line. */
  yearHasTargets: boolean;
}

export interface LessonTrackerSessionT {
  key: string;
  chapter: string;
  anchorWord: string;
  chapterTitle: string | null;
  sessionIndex: number;
  sessionOf: number;
  titleBn: string;
  artifactId: string;
  /** FINISHED | STARTED | SKIPPED | NOT_YET */
  status: string;
  finishedOn: string[];
  startedOn: string[];
  teacherNames: string[];
  /** LP-4: roster students absent on a day it was taught; a floor when attendanceComplete is false. */
  absentCount: number;
  attendanceComplete: boolean;
}

export interface LessonCatchupT {
  id: string;
  taskId: string;
  titleBn: string;
  assigneeName: string;
  dueKey: string;
  /** TODO | DOING | DONE | CANCELLED */
  status: string;
  blockedReason: string | null;
  createdAt: string;
  snapshot: { finished: number; total: number; lagSessions: number; skipped: number };
}

const LESSON_CATCHUP_FIELDS = `id taskId titleBn assigneeName dueKey status blockedReason createdAt snapshot { finished total lagSessions skipped }`;

export const LESSON_CATCHUP_SUGGESTION_QUERY = gql<
  {
    lessonCatchupSuggestion: {
      assignees: Array<{ userId: string; name: string; why: string }>;
      titleBn: string;
      notes: string;
      dueKey: string;
      sessionKeys: string[];
    };
  },
  { sectionId: string; subject: string }
>`
  query LessonCatchupSuggestion($sectionId: String!, $subject: String!) {
    lessonCatchupSuggestion(sectionId: $sectionId, subject: $subject) {
      assignees { userId name why } titleBn notes dueKey sessionKeys
    }
  }
`;

export const CREATE_LESSON_CATCHUP = gql<
  { createLessonCatchup: LessonCatchupT },
  {
    sectionId: string;
    subject: string;
    input: { assigneeUserId: string; titleBn: string; notes?: string | null; dueKey: string; effortMin?: number | null; sessionKeys?: string[] | null };
  }
>`
  mutation CreateLessonCatchup($sectionId: String!, $subject: String!, $input: LessonCatchupInput!) {
    createLessonCatchup(sectionId: $sectionId, subject: $subject, input: $input) { ${LESSON_CATCHUP_FIELDS} }
  }
`;

/** D-#1758: one class period an absent child missed. The server's new fields are nullable. */
export interface MissedClassSessionT {
  chapter: string | null;
  chapterTitle?: string | null;
  anchorWord: string | null;
  sessionIndex: number | null;
  sessionOf: number | null;
  titleBn: string | null;
  topics?: string[] | null;
  objectives?: string[] | null;
  presentOtherDay?: boolean | null;
}
export interface MissedClassT {
  dateKey: string | null;
  subject: string | null;
  groupNameBn?: string | null;
  periodNumber?: number | null;
  /** Staff reads only: a guardian document never asks for a teacher (D-#69). */
  teacherName?: string | null;
  /** LESSON | NO_LESSON | NO_NOTE */
  state?: string | null;
  sessions: MissedClassSessionT[] | null;
  noteBn?: string | null;
  noneReason?: string | null;
  onLeave: boolean | null;
}

const MISSED_SESSION_FIELDS = `chapter chapterTitle anchorWord sessionIndex sessionOf titleBn topics objectives presentOtherDay`;

export const STUDENT_MISSED_CLASSES_QUERY = gql<
  { studentMissedClassesPage: { rows: MissedClassT[] | null; total: number | null; page: number | null; pageSize: number | null; narrowed: boolean | null } | null },
  { studentId: string; page?: number | null; pageSize?: number | null; dateKey?: string | null; subject?: string | null; fromKey?: string | null; toKey?: string | null }
>`
  query StudentMissedClassesPage($studentId: String!, $page: Int, $pageSize: Int, $dateKey: String, $subject: String, $fromKey: String, $toKey: String) {
    studentMissedClassesPage(studentId: $studentId, page: $page, pageSize: $pageSize, dateKey: $dateKey, subject: $subject, fromKey: $fromKey, toKey: $toKey) {
      total page pageSize narrowed
      rows {
        dateKey subject groupNameBn periodNumber teacherName state noteBn noneReason onLeave
        sessions { ${MISSED_SESSION_FIELDS} }
      }
    }
  }
`;

/** D-#1758: which subjects the child missed a class of (also with no lesson chosen), for the subject chips. */
export const STUDENT_MISSED_SUBJECTS_QUERY = gql<
  { studentMissedClassesPage: { subjects: string[] | null } | null },
  { studentId: string; fromKey?: string | null; toKey?: string | null }
>`
  query StudentMissedSubjects($studentId: String!, $fromKey: String, $toKey: String) {
    studentMissedClassesPage(studentId: $studentId, pageSize: 1, fromKey: $fromKey, toKey: $toKey) {
      subjects
    }
  }
`;

/** D-#1758: the guardian's list of every missed class period, with homework and home guide. No teacher (D-#69). */
export type GuardianMissedClassT = Omit<MissedClassT, "teacherName" | "noneReason" | "sessions"> & {
  sessions: Array<MissedClassSessionT & { guide: MissedLessonT["sessions"][number]["guide"] }>;
  homework: MissedLessonT["homework"];
};

export const CHILD_MISSED_CLASSES_PAGE_QUERY = gql<
  { childMissedLessonsPage: { rows: GuardianMissedClassT[]; total: number; page: number; pageSize: number } },
  { studentId: string; page?: number | null; pageSize?: number | null; dateKey?: string | null }
>`
  query ChildMissedClassesPage($studentId: String!, $page: Int, $pageSize: Int, $dateKey: String) {
    childMissedLessonsPage(studentId: $studentId, page: $page, pageSize: $pageSize, dateKey: $dateKey, allClasses: true) {
      total page pageSize
      rows {
        dateKey subject groupNameBn periodNumber state noteBn onLeave
        homework { description qCount timeDecl }
        sessions { ${MISSED_SESSION_FIELDS} guide { steps homeTimeMin classworkItems { label textBn } } }
      }
    }
  }
`;

/** D-#1758: the students behind one tracker session's absentCount. */
export const LESSON_SESSION_ABSENTEES_QUERY = gql<
  {
    lessonSessionAbsenteesPage: {
      rows: Array<{ studentId: string | null; name: string | null; absentOn: string[] | null; leaveOn: string[] | null }>;
      total: number;
      page: number;
      pageSize: number;
    } | null;
  },
  { sectionId: string; subject: string; sessionKey: string; page?: number | null; pageSize?: number | null }
>`
  query LessonSessionAbsenteesPage($sectionId: String!, $subject: String!, $sessionKey: String!, $page: Int, $pageSize: Int) {
    lessonSessionAbsenteesPage(sectionId: $sectionId, subject: $subject, sessionKey: $sessionKey, page: $page, pageSize: $pageSize) {
      total page pageSize
      rows { studentId name absentOn leaveOn }
    }
  }
`;

/** LP-4 (D-#828): one class the child missed while a lesson-plan session was taught. */
export interface MissedLessonT {
  dateKey: string;
  subject: string;
  sessions: Array<{
    chapter: string;
    anchorWord: string;
    sessionIndex: number;
    sessionOf: number;
    titleBn: string;
    finished: boolean;
    /** GH-4 (D-#1528): the loaded home guide for this session; null until one is imported. */
    guide: { steps: string[]; classworkItems: Array<{ label: string; textBn: string }>; homeTimeMin: number } | null;
  }>;
  noteBn: string | null;
  /** GH-4: the homework the class note linked that day. */
  homework: { description: string | null; qCount: number | null; timeDecl: number } | null;
  onLeave: boolean;
}

export const CHILD_MISSED_LESSONS_PAGE_QUERY = gql<
  { childMissedLessonsPage: { rows: MissedLessonT[]; total: number; page: number; pageSize: number } },
  { studentId: string; page?: number | null; pageSize?: number | null }
>`
  query ChildMissedLessonsPage($studentId: String!, $page: Int, $pageSize: Int) {
    childMissedLessonsPage(studentId: $studentId, page: $page, pageSize: $pageSize) {
      total page pageSize
      rows {
        dateKey subject noteBn onLeave
        homework { description qCount timeDecl }
        sessions { chapter anchorWord sessionIndex sessionOf titleBn finished guide { steps homeTimeMin classworkItems { label textBn } } }
      }
    }
  }
`;

const LESSON_PROGRESS_ROW_FIELDS = `
  sectionId classLevel classNameBn sectionNameBn subject total finished pct finishedLast4Weeks pacePerWeek
  projectedFinishKey lastFinishedKey daysSinceLastFinished skipped reasons { revision test other } unansweredNotes lagSessions openCatchups
  targetState targetTerm targetDate targetSessions expectedByToday behindBy weeksBehind yearHasTargets
`;

export const LESSON_PROGRESS_OVERVIEW_QUERY = gql<
  { lessonProgressOverview: LessonProgressRowT[] },
  { classLevel?: number | null; subject?: string | null }
>`
  query LessonProgressOverview($classLevel: Int, $subject: String) {
    lessonProgressOverview(classLevel: $classLevel, subject: $subject) { ${LESSON_PROGRESS_ROW_FIELDS} }
  }
`;

export const MY_LESSON_PROGRESS_QUERY = gql<{ myLessonProgress: LessonProgressRowT[] }, Record<string, never>>`
  query MyLessonProgress {
    myLessonProgress { ${LESSON_PROGRESS_ROW_FIELDS} }
  }
`;

export const LESSON_SECTION_TRACKER_QUERY = gql<
  { lessonSectionTracker: { row: LessonProgressRowT; sessions: LessonTrackerSessionT[]; catchups: LessonCatchupT[] } },
  { sectionId: string; subject: string }
>`
  query LessonSectionTracker($sectionId: String!, $subject: String!) {
    lessonSectionTracker(sectionId: $sectionId, subject: $subject) {
      row { ${LESSON_PROGRESS_ROW_FIELDS} }
      sessions { key chapter anchorWord chapterTitle sessionIndex sessionOf titleBn artifactId status finishedOn startedOn teacherNames absentCount attendanceComplete }
      catchups { ${LESSON_CATCHUP_FIELDS} }
    }
  }
`;

/** AL-11 (D-#1675): the Office's term target dates, one class level at a time. */
export interface SyllabusTargetViewT {
  term: string;
  targetDate: string;
  endChapter: string;
  endSessionIndex: number;
  endKey: string;
}
export interface SyllabusTargetBoardRowT {
  subject: string;
  sessions: Array<{ key: string; chapter: string; chapterTitle: string | null; sessionIndex: number; sessionOf: number; titleBn: string }>;
  halfYearly: SyllabusTargetViewT | null;
  annual: SyllabusTargetViewT | null;
}
export interface SyllabusTargetInputT {
  classLevel: number;
  subject: string;
  term: "HALF_YEARLY" | "ANNUAL";
  targetDate?: string | null;
  endChapter?: string | null;
  endSessionIndex?: number | null;
}

export interface SyllabusTargetYearT {
  id: string;
  label: string;
  current: boolean;
  startKey: string;
  endKey: string;
}

export const SYLLABUS_TARGET_YEARS_QUERY = gql<{ syllabusTargetYears: SyllabusTargetYearT[] }, Record<string, never>>`
  query SyllabusTargetYears {
    syllabusTargetYears { id label current startKey endKey }
  }
`;

export const SYLLABUS_TARGET_BOARD_QUERY = gql<
  { syllabusTargetBoard: SyllabusTargetBoardRowT[] },
  { classLevel: number; academicYearId?: string | null }
>`
  query SyllabusTargetBoard($classLevel: Int!, $academicYearId: String) {
    syllabusTargetBoard(classLevel: $classLevel, academicYearId: $academicYearId) {
      subject
      sessions { key chapter chapterTitle sessionIndex sessionOf titleBn }
      halfYearly { term targetDate endChapter endSessionIndex endKey }
      annual { term targetDate endChapter endSessionIndex endKey }
    }
  }
`;

export const SET_SYLLABUS_TARGETS = gql<
  { setSyllabusTargets: { saved: number; cleared: number } },
  { inputs: SyllabusTargetInputT[]; academicYearId?: string | null }
>`
  mutation SetSyllabusTargets($inputs: [SyllabusTargetInput!]!, $academicYearId: String) {
    setSyllabusTargets(inputs: $inputs, academicYearId: $academicYearId) { saved cleared }
  }
`;

/** OT-5: one শাখা × subject per objective row (the tracker's row rule). */
export const LESSON_OBJECTIVE_STATUS_QUERY = gql<
  { lessonObjectiveStatus: LessonObjectiveRowT[] },
  { sectionId: string; subject: string }
>`
  query LessonObjectiveStatus($sectionId: String!, $subject: String!) {
    lessonObjectiveStatus(sectionId: $sectionId, subject: $subject) { ${LESSON_OBJECTIVE_ROW_FIELDS} }
  }
`;

// --- Lesson-plan progress LP-3 (D-#823/#826) --------------------------------

export interface StudentLessonsT {
  studentId: string;
  narrowed: boolean;
  subjects: Array<{
    subject: string;
    counts: { present: number; partial: number; absent: number; unknown: number };
    sessions: StudentLessonSessionT[];
  }>;
}

export const STUDENT_LESSONS_QUERY = gql<{ studentLessons: StudentLessonsT }, { studentId: string }>`
  query StudentLessons($studentId: String!) {
    studentLessons(studentId: $studentId) {
      studentId narrowed
      subjects { subject counts { present partial absent unknown } sessions { ${STUDENT_LESSON_SESSION_FIELDS} } }
    }
  }
`;

const CLASS_NOTE_FIELDS = `
  id slotId groupType groupId date subject taughtSummaryBn homeworkItemId attachmentIds publishedBy publishedAt
  lessonDelivery { ${LESSON_DELIVERY_FIELDS} }
`;

export const CLASS_NOTES_FOR_DATE_QUERY = gql<
  { classNotesForDate: ClassNoteT[] },
  { groupType: string; groupId: string; date: string }
>`
  query ClassNotesForDate($groupType: String!, $groupId: String!, $date: String!) {
    classNotesForDate(groupType: $groupType, groupId: $groupId, date: $date) { ${CLASS_NOTE_FIELDS} }
  }
`;

export const MY_CLASS_NOTE_PROMPTS_QUERY = gql<
  { myClassNotePrompts: RoutineSlotT[] },
  { date: string }
>`
  query MyClassNotePrompts($date: String!) {
    myClassNotePrompts(date: $date) { ${ROUTINE_SLOT_FIELDS} }
  }
`;

/** DE-3 (D-#477): the homework half of a class-note publish. `mode` is a
 *  server-validated String (house pattern — no GraphQL enum, no contract sync). */
export interface ClassNoteHomeworkIn {
  mode: "DECLARE" | "NIL";
  topTags?: string[];
  description?: string;
  qCount?: number;
  timeDecl?: number;
  poolRef?: string;
  revItem?: boolean;
  attachmentIds?: string[];
  reason?: string;
}

export const PUBLISH_CLASS_NOTE = gql<
  { publishClassNote: ClassNoteT },
  {
    slotId: string;
    date: string;
    taughtSummaryBn: string;
    homeworkItemId?: string | null;
    attachmentIds?: string[] | null;
    /** DE-3 (D-#477): declare the day's homework in the SAME call. */
    homework?: ClassNoteHomeworkIn | null;
    /** LP-1 (D-#820): which session plan(s) this period taught, or why none. */
    lessonPlan?: LessonPlanIn | null;
  }
>`
  mutation PublishClassNote($slotId: String!, $date: String!, $taughtSummaryBn: String!, $homeworkItemId: String, $attachmentIds: [String!], $homework: ClassNoteHomeworkInput, $lessonPlan: LessonPlanInput) {
    publishClassNote(slotId: $slotId, date: $date, taughtSummaryBn: $taughtSummaryBn, homeworkItemId: $homeworkItemId, attachmentIds: $attachmentIds, homework: $homework, lessonPlan: $lessonPlan) {
      ${CLASS_NOTE_FIELDS}
    }
  }
`;

// Class-note admin (Principal/Office): list-all-for-date + edit + delete
export interface ClassNoteAttachmentT {
  id: string;
  name: string;
  mime: string;
}
export interface ClassNoteAdminRowT {
  id: string;
  date: string;
  subject: string;
  taughtSummaryBn: string;
  classLevel: number | null;
  classNameBn: string | null;
  sectionCode: string | null;
  sectionNameBn: string | null;
  subjectGroupNameBn: string | null;
  sectionId?: string | null;
  classId?: string | null;
  authorId?: string | null;
  authorName: string | null;
  publishedAt: string;
  attachments: ClassNoteAttachmentT[];
}
export const CLASS_NOTES_ADMIN_QUERY = gql<
  { classNotesAdmin: ClassNoteAdminRowT[] },
  { date: string; dateTo?: string | null }
>`
  query ClassNotesAdmin($date: String!, $dateTo: String) {
    classNotesAdmin(date: $date, dateTo: $dateTo) {
      id date subject taughtSummaryBn classLevel classNameBn sectionCode sectionNameBn
      subjectGroupNameBn authorName publishedAt
      attachments { id name mime }
    }
  }
`;
/** D-#761: the admin list one page at a time, its filters run on the server. */
export const CLASS_NOTES_ADMIN_PAGE_QUERY = gql<
  { classNotesAdminPage: { rows: ClassNoteAdminRowT[]; total: number; page: number; pageSize: number } },
  {
    date: string;
    dateTo?: string | null;
    classLevel?: number | null;
    teacherName?: string | null;
    subject?: string | null;
    page?: number | null;
    pageSize?: number | null;
  }
>`
  query ClassNotesAdminPage(
    $date: String!
    $dateTo: String
    $classLevel: Int
    $teacherName: String
    $subject: String
    $page: Int
    $pageSize: Int
  ) {
    classNotesAdminPage(
      date: $date
      dateTo: $dateTo
      classLevel: $classLevel
      teacherName: $teacherName
      subject: $subject
      page: $page
      pageSize: $pageSize
    ) {
      total page pageSize
      rows {
        id date subject taughtSummaryBn classLevel classNameBn sectionCode sectionNameBn
        subjectGroupNameBn authorName publishedAt
        attachments { id name mime }
      }
    }
  }
`;
/** D-#761: the select options for that window (values that exist in it). */
export const CLASS_NOTES_ADMIN_OPTIONS_QUERY = gql<
  { classNotesAdminOptions: { classLevels: number[]; teachers: string[]; subjects: string[] } },
  { date: string; dateTo?: string | null }
>`
  query ClassNotesAdminOptions($date: String!, $dateTo: String) {
    classNotesAdminOptions(date: $date, dateTo: $dateTo) { classLevels teachers subjects }
  }
`;
export const UPDATE_CLASS_NOTE = gql<
  { updateClassNote: ClassNoteT },
  { id: string; taughtSummaryBn?: string | null; attachmentIds?: string[] | null; lessonPlan?: LessonPlanIn | null }
>`
  mutation UpdateClassNote($id: String!, $taughtSummaryBn: String, $attachmentIds: [String!], $lessonPlan: LessonPlanInput) {
    updateClassNote(id: $id, taughtSummaryBn: $taughtSummaryBn, attachmentIds: $attachmentIds, lessonPlan: $lessonPlan) {
      ${CLASS_NOTE_FIELDS}
    }
  }
`;
export const DELETE_CLASS_NOTE = gql<{ deleteClassNote: { id: string } }, { id: string }>`
  mutation DeleteClassNote($id: String!) { deleteClassNote(id: $id) { id } }
`;

/**
 * The class-note ARCHIVE (owner ask 2026-08-17): every note behind
 * class/section/subject/teacher/date filters, 50 to a page. The server scopes it —
 * routine:manage gets the school, everyone else their own notes — so the same
 * query serves both roles.
 */
export interface ClassNotePageT {
  rows: ClassNoteAdminRowT[];
  total: number;
  page: number;
  pageSize: number;
}
export interface ClassNotesPageVars {
  from?: string | null;
  to?: string | null;
  classId?: string | null;
  sectionId?: string | null;
  subject?: string | null;
  teacherId?: string | null;
  page?: number | null;
  pageSize?: number | null;
}
export const CLASS_NOTES_PAGE_QUERY = gql<{ classNotesPage: ClassNotePageT }, ClassNotesPageVars>`
  query ClassNotesPage(
    $from: String, $to: String, $classId: String, $sectionId: String,
    $subject: String, $teacherId: String, $page: Int, $pageSize: Int
  ) {
    classNotesPage(
      from: $from, to: $to, classId: $classId, sectionId: $sectionId,
      subject: $subject, teacherId: $teacherId, page: $page, pageSize: $pageSize
    ) {
      total page pageSize
      rows {
        id date subject taughtSummaryBn classLevel classNameBn sectionCode sectionNameBn
        subjectGroupNameBn sectionId classId authorId authorName publishedAt
        attachments { id name mime }
      }
    }
  }
`;

export interface ClassNoteFilterOptionT {
  id: string;
  label: string;
  /** Sections carry their owning class id, so the section select narrows with the class. */
  parentId: string | null;
}
export interface ClassNoteFilterOptionsT {
  classes: ClassNoteFilterOptionT[];
  sections: ClassNoteFilterOptionT[];
  subjects: string[];
  teachers: ClassNoteFilterOptionT[];
  canManage: boolean;
}
export const CLASS_NOTE_FILTER_OPTIONS_QUERY = gql<
  { classNoteFilterOptions: ClassNoteFilterOptionsT },
  NoVars
>`
  query ClassNoteFilterOptions {
    classNoteFilterOptions {
      classes { id label parentId }
      sections { id label parentId }
      subjects
      teachers { id label parentId }
      canManage
    }
  }
`;

export interface GuardianAttendanceDayT {
  dateKey: string;
  absent: boolean;
  leaveCovered: boolean;
}

export interface GuardianAttendanceHistoryT {
  studentId: string;
  sectionId: string;
  days: GuardianAttendanceDayT[];
  markedDays: number;
  absentDays: number;
  presentPct: number;
}

export const CHILD_ATTENDANCE_HISTORY_QUERY = gql<
  { childAttendanceHistory: GuardianAttendanceHistoryT },
  { studentId: string; fromKey: string; toKey: string }
>`
  query ChildAttendanceHistory($studentId: String!, $fromKey: String!, $toKey: String!) {
    childAttendanceHistory(studentId: $studentId, fromKey: $fromKey, toKey: $toKey) {
      studentId sectionId markedDays absentDays presentPct
      days { dateKey absent leaveCovered }
    }
  }
`;

export interface GuardianFeeDueT {
  studentId: string;
  studentName: string;
  guardianDue: number;
}

export const CHILD_FEE_DUE_QUERY = gql<
  { childFeeDue: GuardianFeeDueT },
  { studentId: string }
>`
  query ChildFeeDue($studentId: String!) {
    childFeeDue(studentId: $studentId) {
      studentId studentName guardianDue
    }
  }
`;

export interface GuardianLeaveApplicationT {
  id: string;
  studentId: string;
  fromKey: string;
  toKey: string;
  reason: string;
  submittedAt: string;
}

export const CHILD_LEAVE_APPLICATIONS_QUERY = gql<
  { childLeaveApplications: GuardianLeaveApplicationT[] },
  { studentId: string; fromKey: string; toKey: string }
>`
  query ChildLeaveApplications($studentId: String!, $fromKey: String!, $toKey: String!) {
    childLeaveApplications(studentId: $studentId, fromKey: $fromKey, toKey: $toKey) {
      id studentId fromKey toKey reason submittedAt
    }
  }
`;

export const SUBMIT_CHILD_LEAVE_APPLICATION = gql<
  { submitChildLeaveApplication: GuardianLeaveApplicationT },
  { studentId: string; fromKey: string; toKey: string; reason: string }
>`
  mutation SubmitChildLeaveApplication($studentId: String!, $fromKey: String!, $toKey: String!, $reason: String!) {
    submitChildLeaveApplication(studentId: $studentId, fromKey: $fromKey, toKey: $toKey, reason: $reason) {
      id studentId fromKey toKey reason submittedAt
    }
  }
`;

export interface ClassNoteSubmissionRowT {
  groupType: string;
  groupId: string;
  classLevel: number | null;
  classNameBn: string | null;
  sectionCode: string | null;
  sectionNameBn: string | null;
  subjectGroupNameBn: string | null;
  teacherId: string | null;
  teacherName: string | null;
  teacherPhone: string | null;
  teacherSchoolId: string | null;
  publishedSubjects: string[];
  pendingSubjects: string[];
  publishedCount: number;
  pendingCount: number;
}

export const CLASS_NOTE_SUBMISSION_REPORT_QUERY = gql<
  { classNoteSubmissionReport: ClassNoteSubmissionRowT[] },
  { date: string }
>`
  query ClassNoteSubmissionReport($date: String!) {
    classNoteSubmissionReport(date: $date) {
      groupType groupId classLevel classNameBn sectionCode sectionNameBn subjectGroupNameBn teacherId teacherName teacherPhone teacherSchoolId
      publishedSubjects pendingSubjects publishedCount pendingCount
    }
  }
`; 

export interface BellTriggerT {
  periodNumber: number;
  endHHMM: string;
  isBreak: boolean;
  bellAdminId: string | null;
}

export const BELL_SCHEDULE_QUERY = gql<
  { bellSchedule: BellTriggerT[] },
  { date: string; audienceKey: string }
>`
  query BellSchedule($date: String!, $audienceKey: String!) {
    bellSchedule(date: $date, audienceKey: $audienceKey) {
      periodNumber endHHMM isBreak bellAdminId
    }
  }
`;

export interface BellDutyT {
  id: string;
  date: string;
  periodNumber: number | null;
  adminId: string;
  active: boolean;
}

export const ASSIGN_BELL_DUTY = gql<
  { assignBellDuty: BellDutyT },
  { date: string; periodNumber?: number | null; adminId: string }
>`
  mutation AssignBellDuty($date: String!, $periodNumber: Int, $adminId: String!) {
    assignBellDuty(date: $date, periodNumber: $periodNumber, adminId: $adminId) {
      id date periodNumber adminId active
    }
  }
`;

// --- Holidays (D-#50) — ad-hoc closures that OVERRIDE the day type ---

export interface HolidayT {
  id: string;
  fromDate: string;
  toDate: string;
  type: string;
  nameBn: string;
  note: string | null;
  active: boolean;
}

const HOLIDAY_FIELDS = `id fromDate toDate type nameBn note active`;

export const HOLIDAYS_QUERY = gql<{ holidays: HolidayT[] }, Record<string, never>>`
  query Holidays {
    holidays { ${HOLIDAY_FIELDS} }
  }
`;

export const CREATE_HOLIDAY = gql<
  { createHolidayException: HolidayT },
  { fromDate: string; toDate: string; type: string; nameBn: string; note?: string | null }
>`
  mutation CreateHoliday(
    $fromDate: String!
    $toDate: String!
    $type: String!
    $nameBn: String!
    $note: String
  ) {
    createHolidayException(
      fromDate: $fromDate
      toDate: $toDate
      type: $type
      nameBn: $nameBn
      note: $note
    ) { ${HOLIDAY_FIELDS} }
  }
`;

export const RETIRE_HOLIDAY = gql<{ retireHolidayException: HolidayT }, { id: string }>`
  mutation RetireHoliday($id: String!) {
    retireHolidayException(id: $id) { ${HOLIDAY_FIELDS} }
  }
`;

// --- Academic pause windows (D-#1655) ---

export interface AcademicPauseT {
  id: string;
  fromKey: string;
  toKey: string;
  label: string;
  pauses: string[];
}

const PAUSE_FIELDS = `id fromKey toKey label pauses`;

export const ACADEMIC_PAUSES_QUERY = gql<{ academicPauses: AcademicPauseT[] }, Record<string, never>>`
  query AcademicPauses {
    academicPauses { ${PAUSE_FIELDS} }
  }
`;

export const ACADEMIC_PAUSES_IN_RANGE_QUERY = gql<
  { academicPausesInRange: AcademicPauseT[] },
  { fromKey: string; toKey: string }
>`
  query AcademicPausesInRange($fromKey: String!, $toKey: String!) {
    academicPausesInRange(fromKey: $fromKey, toKey: $toKey) { ${PAUSE_FIELDS} }
  }
`;

export const CREATE_ACADEMIC_PAUSE = gql<
  { createAcademicPause: AcademicPauseT },
  { fromKey: string; toKey: string; label: string; pauses: string[] }
>`
  mutation CreateAcademicPause($fromKey: String!, $toKey: String!, $label: String!, $pauses: [String!]!) {
    createAcademicPause(fromKey: $fromKey, toKey: $toKey, label: $label, pauses: $pauses) { ${PAUSE_FIELDS} }
  }
`;

export const UPDATE_ACADEMIC_PAUSE = gql<
  { updateAcademicPause: AcademicPauseT },
  { id: string; fromKey: string; toKey: string; label: string; pauses: string[] }
>`
  mutation UpdateAcademicPause($id: String!, $fromKey: String!, $toKey: String!, $label: String!, $pauses: [String!]!) {
    updateAcademicPause(id: $id, fromKey: $fromKey, toKey: $toKey, label: $label, pauses: $pauses) { ${PAUSE_FIELDS} }
  }
`;

export const DELETE_ACADEMIC_PAUSE = gql<{ deleteAcademicPause: boolean }, { id: string }>`
  mutation DeleteAcademicPause($id: String!) {
    deleteAcademicPause(id: $id)
  }
`;

// --- Class-teacher generalization: support + history + my-sections (CT-1) ---

export const SET_SUPPORT_TEACHER = gql<
  { setSupportTeacher: { id: string; classTeacherId: string | null; supportTeacherIds: string[] } },
  { sectionId: string; userId: string; add: boolean }
>`
  mutation SetSupportTeacher($sectionId: String!, $userId: String!, $add: Boolean!) {
    setSupportTeacher(sectionId: $sectionId, userId: $userId, add: $add) {
      id
      classTeacherId
      supportTeacherIds
    }
  }
`;

export interface ClassTeacherAssignmentT {
  id: string;
  sectionId: string;
  role: string;
  teacherId: string | null;
  op: string;
  actorId: string;
  at: string;
}

export const CLASS_TEACHER_HISTORY_QUERY = gql<
  { classTeacherHistory: ClassTeacherAssignmentT[] },
  { sectionId: string }
>`
  query ClassTeacherHistory($sectionId: String!) {
    classTeacherHistory(sectionId: $sectionId) {
      id sectionId role teacherId op actorId at
    }
  }
`;

export const MY_SECTIONS_AS_CLASS_TEACHER_QUERY = gql<
  { mySectionsAsClassTeacher: SectionT[] },
  NoVars
>`
  query MySectionsAsClassTeacher {
    mySectionsAsClassTeacher { id code nameBn active classTeacherId supportTeacherIds }
  }
`;

// ===========================================================================
// Attendance (AT-1..AT-3 + AT-5, D-#63..#67)
// ===========================================================================

export interface AttPreviewRowT {
  name: string;
  shift: string | null;
  status: string | null;
  punchIn: string | null;
  punchOut: string | null;
  staffProfileId: string | null;
  staffName: string | null;
  skipped: boolean;
}

export interface AttImportPreviewT {
  dateKey: string;
  rows: AttPreviewRowT[];
  matched: number;
  unmatched: number;
  skipped: number;
  alreadyImported: boolean;
}

export const PREVIEW_TEACHER_ATTENDANCE = gql<
  { previewTeacherAttendanceImport: AttImportPreviewT },
  { fileBase64: string }
>`
  mutation PreviewTeacherAttendance($fileBase64: String!) {
    previewTeacherAttendanceImport(fileBase64: $fileBase64) {
      dateKey
      rows { name shift status punchIn punchOut staffProfileId staffName skipped }
      matched unmatched skipped alreadyImported
    }
  }
`;

export interface AttImportResultT {
  dateKey: string;
  imported: number;
  skipped: number;
  ignored: number;
  replaced: boolean;
}

export const COMMIT_TEACHER_ATTENDANCE = gql<
  { commitTeacherAttendanceImport: AttImportResultT },
  { fileBase64: string; mappings?: { name: string; staffProfileId: string }[] | null; ignoreNames?: string[] | null }
>`
  mutation CommitTeacherAttendance($fileBase64: String!, $mappings: [StaffAliasMappingInput!], $ignoreNames: [String!]) {
    commitTeacherAttendanceImport(fileBase64: $fileBase64, mappings: $mappings, ignoreNames: $ignoreNames) {
      dateKey imported skipped ignored replaced
    }
  }
`;

export interface TeacherAttendanceRecordT {
  id: string;
  staffProfileId: string;
  staffName: string;
  category: string;
  status: string;
  punchIn: string | null;
  punchOut: string | null;
  shift: string | null;
}

export const TEACHER_ATTENDANCE_FOR_DATE = gql<
  { teacherAttendanceForDate: TeacherAttendanceRecordT[] },
  { dateKey: string }
>`
  query TeacherAttendanceForDate($dateKey: String!) {
    teacherAttendanceForDate(dateKey: $dateKey) {
      id staffProfileId staffName category status punchIn punchOut shift
    }
  }
`;

export const TEACHER_ATTENDANCE_IMPORTS = gql<
  { teacherAttendanceImports: { dateKey: string; records: number }[] },
  NoVars
>`
  query TeacherAttendanceImports {
    teacherAttendanceImports { dateKey records }
  }
`;

// D-#761: the paged past-uploads list (the query above stops at 60 silently).
export const TEACHER_ATTENDANCE_IMPORTS_PAGE = gql<
  { teacherAttendanceImportsPage: { rows: { dateKey: string; records: number }[]; total: number; page: number; pageSize: number } },
  { page: number; pageSize: number }
>`
  query TeacherAttendanceImportsPage($page: Int, $pageSize: Int) {
    teacherAttendanceImportsPage(page: $page, pageSize: $pageSize) {
      rows { dateKey records }
      total
      page
      pageSize
    }
  }
`;

export interface StaffAttendanceSummaryT {
  staffProfileId: string;
  staffName: string;
  category: string;
  days: number;
  present: number;
  late: number;
  leave: number;
  absent: number;
  presentPct: number;
}

export const TEACHER_ATTENDANCE_SUMMARY = gql<
  { teacherAttendanceSummary: StaffAttendanceSummaryT[] },
  { fromKey: string; toKey: string }
>`
  query TeacherAttendanceSummary($fromKey: String!, $toKey: String!) {
    teacherAttendanceSummary(fromKey: $fromKey, toKey: $toKey) {
      staffProfileId staffName category days present late leave absent presentPct
    }
  }
`;

/** An attendance UNIT the caller must mark (D-#278): their Quran group (Class 1–5)
 *  or their Nursery/KG section. The label already reads class/section-style. */
export interface MarkingUnitT {
  unitType: string;
  unitId: string;
  label: string;
  marked: boolean;
  viaAssignment: boolean;
  source: string | null;
  studentCount: number;
  classLevel: number;
}

export const MY_MARKING_UNITS = gql<
  { myMarkingUnits: MarkingUnitT[] },
  { dateKey: string }
>`
  query MyMarkingUnits($dateKey: String!) {
    myMarkingUnits(dateKey: $dateKey) {
      unitType unitId label marked viaAssignment source studentCount classLevel
    }
  }
`;

export interface RosterStudentT {
  studentId: string;
  name: string;
  nameBn: string | null;
  rollNumber: string | null;
  schoolId: string;
}

/** The unit's roster, bucketed under each student's own class/section — display
 *  stays class/section even for a cross-section Quran group (D-#278). */
export interface RosterSectionT {
  sectionId: string;
  sectionCode: string;
  sectionNameBn: string;
  classLevel: number;
  classNameBn: string;
  students: RosterStudentT[];
}

export const ATTENDANCE_UNIT_ROSTER = gql<
  { attendanceUnitRoster: RosterSectionT[] },
  { unitType: string; unitId: string; dateKey: string }
>`
  query AttendanceUnitRoster($unitType: String!, $unitId: String!, $dateKey: String!) {
    attendanceUnitRoster(unitType: $unitType, unitId: $unitId, dateKey: $dateKey) {
      sectionId sectionCode sectionNameBn classLevel classNameBn
      students { studentId name nameBn rollNumber schoolId }
    }
  }
`;

export interface StudentAttendanceDayT {
  id: string;
  sectionId: string;
  dateKey: string;
  absentStudentIds: string[];
  markedBy: string;
  markedAt: string;
  amendedBy: string | null;
  amendedAt: string | null;
}

export const SECTION_ATTENDANCE = gql<
  { sectionAttendance: StudentAttendanceDayT | null },
  { sectionId: string; dateKey: string }
>`
  query SectionAttendance($sectionId: String!, $dateKey: String!) {
    sectionAttendance(sectionId: $sectionId, dateKey: $dateKey) {
      id sectionId dateKey absentStudentIds markedBy markedAt amendedBy amendedAt
    }
  }
`;

export const MARK_SECTION_ATTENDANCE = gql<
  { markSectionAttendance: StudentAttendanceDayT },
  { sectionId: string; dateKey: string; absentStudentIds: string[] }
>`
  mutation MarkSectionAttendance($sectionId: String!, $dateKey: String!, $absentStudentIds: [String!]!) {
    markSectionAttendance(sectionId: $sectionId, dateKey: $dateKey, absentStudentIds: $absentStudentIds) {
      id sectionId dateKey absentStudentIds markedBy markedAt amendedBy amendedAt
    }
  }
`;

export const ATTENDANCE_UNIT_DAY = gql<
  { attendanceUnitDay: StudentAttendanceDayT | null },
  { unitType: string; unitId: string; dateKey: string }
>`
  query AttendanceUnitDay($unitType: String!, $unitId: String!, $dateKey: String!) {
    attendanceUnitDay(unitType: $unitType, unitId: $unitId, dateKey: $dateKey) {
      id sectionId dateKey absentStudentIds markedBy markedAt amendedBy amendedAt
    }
  }
`;

/** D-#1709: EXAM | NO_EXAM | NONE for a unit on a date (exam-day attendance). */
export const ATTENDANCE_UNIT_EXAM_STATUS = gql<
  { attendanceUnitExamStatus: string },
  { unitType: string; unitId: string; dateKey: string }
>`
  query AttendanceUnitExamStatus($unitType: String!, $unitId: String!, $dateKey: String!) {
    attendanceUnitExamStatus(unitType: $unitType, unitId: $unitId, dateKey: $dateKey)
  }
`;

export const MARK_ATTENDANCE_UNIT = gql<
  { markAttendanceUnit: StudentAttendanceDayT },
  { unitType: string; unitId: string; dateKey: string; absentStudentIds: string[]; correctionReason?: CorrectionReasonVar | null }
>`
  mutation MarkAttendanceUnit($unitType: String!, $unitId: String!, $dateKey: String!, $absentStudentIds: [String!]!, $correctionReason: CorrectionReasonInput) {
    markAttendanceUnit(unitType: $unitType, unitId: $unitId, dateKey: $dateKey, absentStudentIds: $absentStudentIds, correctionReason: $correctionReason) {
      id sectionId dateKey absentStudentIds markedBy markedAt amendedBy amendedAt
    }
  }
`;

/** D-#292: Principal/Office unlock-amend of any unit's day (past or today) — audited. */
export const AMEND_ATTENDANCE_UNIT = gql<
  { amendAttendanceUnit: StudentAttendanceDayT },
  { unitType: string; unitId: string; dateKey: string; absentStudentIds: string[]; correctionReason?: CorrectionReasonVar | null }
>`
  mutation AmendAttendanceUnit($unitType: String!, $unitId: String!, $dateKey: String!, $absentStudentIds: [String!]!, $correctionReason: CorrectionReasonInput) {
    amendAttendanceUnit(unitType: $unitType, unitId: $unitId, dateKey: $dateKey, absentStudentIds: $absentStudentIds, correctionReason: $correctionReason) {
      id sectionId dateKey absentStudentIds markedBy markedAt amendedBy amendedAt
    }
  }
`;

/** D-#292: every populated unit for a date + marked state (the admin mark/amend list). */
export interface AdminUnitDayT {
  unitType: string;
  unitId: string;
  label: string;
  sublabel: string | null;
  marked: boolean;
  markerTeacherId: string | null;
  markerName: string | null;
  studentCount: number;
}
export const ATTENDANCE_UNITS_FOR_DATE = gql<
  { attendanceUnitsForDate: AdminUnitDayT[] },
  { dateKey: string }
>`
  query AttendanceUnitsForDate($dateKey: String!) {
    attendanceUnitsForDate(dateKey: $dateKey) {
      unitType unitId label sublabel marked markerTeacherId markerName studentCount
    }
  }
`;

export interface MarkerAssignmentT {
  id: string;
  /** Null when the override targets a Quran group instead of a section (D-#278). */
  sectionId: string | null;
  subjectGroupId: string | null;
  subjectGroupNameBn: string | null;
  teacherId: string;
  teacherName: string | null;
  classLevel: number | null;
  sectionCode: string | null;
  sectionNameBn: string | null;
  classNameBn: string | null;
  fromKey: string;
  toKey: string;
  active: boolean;
}

const MARKER_ASSIGNMENT_FIELDS =
  "id sectionId subjectGroupId subjectGroupNameBn teacherId teacherName classLevel sectionCode sectionNameBn classNameBn fromKey toKey active";

export const ASSIGN_SECTION_MARKER = gql<
  { assignSectionMarker: MarkerAssignmentT },
  { sectionId: string; teacherId: string; fromKey: string; toKey: string }
>`
  mutation AssignSectionMarker($sectionId: String!, $teacherId: String!, $fromKey: String!, $toKey: String!) {
    assignSectionMarker(sectionId: $sectionId, teacherId: $teacherId, fromKey: $fromKey, toKey: $toKey) {
      ${MARKER_ASSIGNMENT_FIELDS}
    }
  }
`;

export const REVOKE_SECTION_MARKER = gql<
  { revokeSectionMarker: MarkerAssignmentT },
  { assignmentId: string }
>`
  mutation RevokeSectionMarker($assignmentId: String!) {
    revokeSectionMarker(assignmentId: $assignmentId) { ${MARKER_ASSIGNMENT_FIELDS} }
  }
`;

export const SECTION_MARKER_ASSIGNMENTS = gql<
  { sectionMarkerAssignments: MarkerAssignmentT[] },
  { dateKey: string }
>`
  query SectionMarkerAssignments($dateKey: String!) {
    sectionMarkerAssignments(dateKey: $dateKey) { ${MARKER_ASSIGNMENT_FIELDS} }
  }
`;

export interface AbsenteeEntryT {
  studentId: string;
  name: string;
  nameBn: string | null;
  rollNumber: string | null;
  schoolId: string;
  leaveCovered: boolean;
}

export interface SectionAbsenteesT {
  sectionId: string;
  sectionCode: string;
  sectionNameBn: string;
  absentCount: number;
  /** D-#872: present in this section (a split class shows each half's pair). */
  presentCount: number;
  absentees: AbsenteeEntryT[];
}

export interface ClassAbsenteesT {
  classId: string;
  classLevel: number;
  classNameBn: string;
  absentCount: number;
  /** D-#318: covered-and-present count beside the absent badge. */
  presentCount: number;
  sections: SectionAbsenteesT[];
}

export const ABSENTEE_REPORT = gql<{ absenteeReport: ClassAbsenteesT[] }, { dateKey: string }>`
  query AbsenteeReport($dateKey: String!) {
    absenteeReport(dateKey: $dateKey) {
      classId classLevel classNameBn absentCount presentCount
      sections {
        sectionId sectionCode sectionNameBn absentCount presentCount
        absentees { studentId name nameBn rollNumber schoolId leaveCovered }
      }
    }
  }
`;

/** A still-unmarked unit — for a Class 1–5 section these are its Quran GROUPS. */
export interface PendingAttendanceUnitT {
  unitType: string;
  unitId: string;
  label: string;
  markerTeacherId: string | null;
  markerName: string | null;
}

export interface UnmarkedSectionT {
  sectionId: string;
  sectionCode: string;
  sectionNameBn: string;
  classLevel: number;
  classNameBn: string;
  markerTeacherId: string | null;
  markerName: string | null;
  pendingUnits: PendingAttendanceUnitT[];
}

export const UNMARKED_SECTIONS = gql<{ unmarkedSections: UnmarkedSectionT[] }, { dateKey: string }>`
  query UnmarkedSections($dateKey: String!) {
    unmarkedSections(dateKey: $dateKey) {
      sectionId sectionCode sectionNameBn classLevel classNameBn markerTeacherId markerName
      pendingUnits { unitType unitId label markerTeacherId markerName }
    }
  }
`;

export interface AbsentNoApplicationT {
  studentId: string;
  name: string;
  nameBn: string | null;
  rollNumber: string | null;
  schoolId: string;
  sectionId: string;
  dateKeys: string[];
}

export const ABSENT_NO_APPLICATION = gql<
  { absentNoApplication: AbsentNoApplicationT[] },
  { sectionId?: string | null; fromKey: string; toKey: string }
>`
  query AbsentNoApplication($sectionId: String, $fromKey: String!, $toKey: String!) {
    absentNoApplication(sectionId: $sectionId, fromKey: $fromKey, toKey: $toKey) {
      studentId name nameBn rollNumber schoolId sectionId dateKeys
    }
  }
`;

export interface LeaveApplicationT {
  id: string;
  studentId: string;
  fromKey: string;
  toKey: string;
  reason: string;
  submittedBy: string;
  submittedAt: string;
}

export const SUBMIT_LEAVE_APPLICATION = gql<
  { submitLeaveApplication: LeaveApplicationT },
  { studentId: string; fromKey: string; toKey: string; reason: string }
>`
  mutation SubmitLeaveApplication($studentId: String!, $fromKey: String!, $toKey: String!, $reason: String!) {
    submitLeaveApplication(studentId: $studentId, fromKey: $fromKey, toKey: $toKey, reason: $reason) {
      id studentId fromKey toKey reason submittedBy submittedAt
    }
  }
`;

// AT-4 (D-#65): register this device's Expo push token (own-row; any authed user).
export const REGISTER_PUSH_DEVICE = gql<
  { registerPushDevice: boolean },
  { token: string; platform?: string | null }
>`
  mutation RegisterPushDevice($token: String!, $platform: String) {
    registerPushDevice(token: $token, platform: $platform)
  }
`;

// AT4.7: Office-only wa.me chase link for an absent-no-application student.
export const GUARDIAN_CHASE_LINK = gql<
  { guardianChaseLink: string | null },
  { studentId: string }
>`
  query GuardianChaseLink($studentId: String!) {
    guardianChaseLink(studentId: $studentId)
  }
`;

// ===========================================================================
// Assignment Tracker (AS-T1..AS-T5, D-#85–#89)
// ===========================================================================

export interface AsScheduleEntryT {
  id: string;
  cycleWeek: number;
  classId: string;
  classLevel: number;
  sectionId: string;
  subject: string;
  teacherId: string;
  /** D-#728: the cell's window (YYYY-MM-DD, inclusive); null = open-ended. */
  effectiveFrom: string | null;
  effectiveTo: string | null;
}

export interface AsScheduleT {
  id: string;
  academicYearId: string;
  termStartDate: string;
  deliveryDayOfWeek: number;
  dueDayOfWeek: number;
  entries: AsScheduleEntryT[];
}

const AS_SCHEDULE_FIELDS = `
  id academicYearId termStartDate deliveryDayOfWeek dueDayOfWeek
  entries { id cycleWeek classId classLevel sectionId subject teacherId effectiveFrom effectiveTo }
`;

export const AS_SCHEDULE_QUERY = gql<
  { assignmentSchedule: AsScheduleT | null },
  { academicYearId: string }
>`
  query AssignmentSchedule($academicYearId: String!) {
    assignmentSchedule(academicYearId: $academicYearId) { ${AS_SCHEDULE_FIELDS} }
  }
`;

export const UPSERT_AS_SCHEDULE = gql<
  { upsertAssignmentSchedule: AsScheduleT },
  { academicYearId: string; termStartDate: string; deliveryDayOfWeek?: number | null; dueDayOfWeek?: number | null }
>`
  mutation UpsertAssignmentSchedule($academicYearId: String!, $termStartDate: String!, $deliveryDayOfWeek: Int, $dueDayOfWeek: Int) {
    upsertAssignmentSchedule(academicYearId: $academicYearId, termStartDate: $termStartDate, deliveryDayOfWeek: $deliveryDayOfWeek, dueDayOfWeek: $dueDayOfWeek) { ${AS_SCHEDULE_FIELDS} }
  }
`;

export const ADD_AS_SCHEDULE_ENTRY = gql<
  { addAssignmentScheduleEntry: AsScheduleT },
  { academicYearId: string; cycleWeek: number; classId: string; classLevel: number; sectionId: string; subject: string; teacherId: string; effectiveFrom?: string | null }
>`
  mutation AddAssignmentScheduleEntry($academicYearId: String!, $cycleWeek: Int!, $classId: String!, $classLevel: Int!, $sectionId: String!, $subject: String!, $teacherId: String!, $effectiveFrom: String) {
    addAssignmentScheduleEntry(academicYearId: $academicYearId, cycleWeek: $cycleWeek, classId: $classId, classLevel: $classLevel, sectionId: $sectionId, subject: $subject, teacherId: $teacherId, effectiveFrom: $effectiveFrom) { ${AS_SCHEDULE_FIELDS} }
  }
`;

export const REMOVE_AS_SCHEDULE_ENTRY = gql<
  { removeAssignmentScheduleEntry: AsScheduleT },
  { academicYearId: string; entryId: string }
>`
  mutation RemoveAssignmentScheduleEntry($academicYearId: String!, $entryId: String!) {
    removeAssignmentScheduleEntry(academicYearId: $academicYearId, entryId: $entryId) { ${AS_SCHEDULE_FIELDS} }
  }
`;

/** D-#728: end a rotation cell on lastDayKey (inclusive) — the non-destructive remove. */
export const RETIRE_AS_SCHEDULE_ENTRY = gql<
  { retireAssignmentScheduleEntry: AsScheduleT },
  { academicYearId: string; entryId: string; lastDayKey: string }
>`
  mutation RetireAssignmentScheduleEntry($academicYearId: String!, $entryId: String!, $lastDayKey: String!) {
    retireAssignmentScheduleEntry(academicYearId: $academicYearId, entryId: $entryId, lastDayKey: $lastDayKey) { ${AS_SCHEDULE_FIELDS} }
  }
`;

export const UPDATE_AS_SCHEDULE_ENTRY_TEACHER = gql<
  { updateAssignmentScheduleEntryTeacher: AsScheduleT },
  { academicYearId: string; entryId: string; teacherId: string; allWeeks?: boolean | null }
>`
  mutation UpdateAssignmentScheduleEntryTeacher($academicYearId: String!, $entryId: String!, $teacherId: String!, $allWeeks: Boolean) {
    updateAssignmentScheduleEntryTeacher(academicYearId: $academicYearId, entryId: $entryId, teacherId: $teacherId, allWeeks: $allWeeks) { ${AS_SCHEDULE_FIELDS} }
  }
`;

export interface AssignmentLoadRowT {
  key: string;
  label: string;
  planned: number;
  delivered: number;
  issued: number;
}
export interface AssignmentLoadReportT {
  bySubject: AssignmentLoadRowT[];
  byTeacher: AssignmentLoadRowT[];
}
export const ASSIGNMENT_LOAD_REPORT = gql<
  { assignmentLoadReport: AssignmentLoadReportT },
  { academicYearId: string }
>`
  query AssignmentLoadReport($academicYearId: String!) {
    assignmentLoadReport(academicYearId: $academicYearId) {
      bySubject { key label planned delivered issued }
      byTeacher { key label planned delivered issued }
    }
  }
`;

export interface ExpectedAsItemT {
  entryId: string;
  cycleWeek: number;
  classId: string;
  classLevel: number;
  sectionId: string;
  subject: string;
  teacherId: string;
  delivered: boolean;
  status: string | null;
  asItemId: string | null;
  asId: string | null;
  estMinutes: number | null;
  totalMarks: number | null;
  /** D-#478: current value, so the edit sheet prefills without a second read. */
  description: string | null;
  nilDeclared: boolean;
  nilReason: string | null;
  nilDeclarationId: string | null;
}

export interface ExpectedAsWeekT {
  academicYearId: string;
  weekNumber: number;
  cycleWeek: number;
  weekStart: string;
  year: number;
  month: number;
  weekOfMonth: number;
  suspended: boolean;
  deliveryDate: string | null;
  dueDate: string | null;
  items: ExpectedAsItemT[];
}

export const EXPECTED_AS_WEEK = gql<
  { expectedAssignmentsForWeek: ExpectedAsWeekT },
  { academicYearId: string; weekNumber: number }
>`
  query ExpectedAssignmentsForWeek($academicYearId: String!, $weekNumber: Int!) {
    expectedAssignmentsForWeek(academicYearId: $academicYearId, weekNumber: $weekNumber) {
      academicYearId weekNumber cycleWeek weekStart year month weekOfMonth suspended deliveryDate dueDate
      items { entryId cycleWeek classId classLevel sectionId subject teacherId delivered status asItemId asId estMinutes totalMarks description nilDeclared nilReason nilDeclarationId }
    }
  }
`;

export interface AsNilDeclT {
  id: string;
  academicYearId: string;
  weekNumber: number;
  cycleWeek: number;
  weekStartKey: string;
  deliveryDateKey: string;
  classId: string;
  classLevel: number;
  sectionId: string;
  subject: string;
  teacherId: string;
  reason: string;
  declaredBy: string;
}

export const DECLARE_NO_ASSIGNMENT = gql<
  { declareNoAssignment: AsNilDeclT },
  { academicYearId: string; weekNumber: number; entryId: string; sectionId: string; reason: string }
>`
  mutation DeclareNoAssignment($academicYearId: String!, $weekNumber: Int!, $entryId: String!, $sectionId: String!, $reason: String!) {
    declareNoAssignment(academicYearId: $academicYearId, weekNumber: $weekNumber, entryId: $entryId, sectionId: $sectionId, reason: $reason) {
      id academicYearId weekNumber cycleWeek weekStartKey deliveryDateKey classId classLevel sectionId subject teacherId reason declaredBy
    }
  }
`;

export const REMOVE_NO_ASSIGNMENT = gql<
  { removeNoAssignment: boolean },
  { academicYearId: string; weekNumber: number; entryId: string; sectionId: string }
>`
  mutation RemoveNoAssignment($academicYearId: String!, $weekNumber: Int!, $entryId: String!, $sectionId: String!) {
    removeNoAssignment(academicYearId: $academicYearId, weekNumber: $weekNumber, entryId: $entryId, sectionId: $sectionId)
  }
`;

/** D-#353 — tiered edit of a delivered assignment. DRAFT: time + marks + set.
 *  ISSUED: descriptive only (the time is frozen with the confirmed weekly load). */
export const UPDATE_ASSIGNMENT_ITEM = gql<
  { updateAssignmentItem: { itemId: string; asId: string; status: string; estMinutes: number; totalMarks: number | null } },
  { itemId: string; estMinutes?: number | null; totalMarks?: number | null; setId?: string | null; description?: string | null }
>`
  mutation UpdateAssignmentItem($itemId: String!, $estMinutes: Int, $totalMarks: Int, $setId: String, $description: String) {
    updateAssignmentItem(itemId: $itemId, estMinutes: $estMinutes, totalMarks: $totalMarks, setId: $setId, description: $description) {
      itemId asId status estMinutes totalMarks
    }
  }
`;

/** D-#353 — delete a still-DRAFT delivery (the mistaken-delivery fix path). */
export const DELETE_ASSIGNMENT_ITEM = gql<{ deleteAssignmentItem: boolean }, { itemId: string }>`
  mutation DeleteAssignmentItem($itemId: String!) {
    deleteAssignmentItem(itemId: $itemId)
  }
`;

export interface AsPrepPromptT {
  entryId: string;
  weekNumber: number;
  classId: string;
  classLevel: number;
  sectionId: string;
  subject: string;
  deliveryDate: string;
  dueDate: string;
}

export const MY_AS_PREP_PROMPTS = gql<
  { myAssignmentPrepPrompts: AsPrepPromptT[] },
  { academicYearId: string }
>`
  query MyAssignmentPrepPrompts($academicYearId: String!) {
    myAssignmentPrepPrompts(academicYearId: $academicYearId) {
      entryId weekNumber classId classLevel sectionId subject deliveryDate dueDate
    }
  }
`;

export interface AsRosterEntryIn {
  studentId: string;
  present: boolean;
}

export const DELIVER_ASSIGNMENT = gql<
  { deliverAssignment: { itemId: string; asId: string; deliveryDate: string; dueDate: string; status: string; estMinutes: number; presentCount: number; absentCount: number; paperWarning?: string | null } },
  { academicYearId: string; weekNumber: number; entryId: string; sectionId: string; roster: AsRosterEntryIn[]; description: string; setId?: string | null; totalMarks?: number | null; estMinutes?: number | null; attachmentIds?: string[] | null }
>`
  mutation DeliverAssignment($academicYearId: String!, $weekNumber: Int!, $entryId: String!, $sectionId: String!, $roster: [AssignmentRosterEntryInput!]!, $description: String!, $setId: String, $totalMarks: Int, $estMinutes: Int, $attachmentIds: [String!]) {
    deliverAssignment(academicYearId: $academicYearId, weekNumber: $weekNumber, entryId: $entryId, sectionId: $sectionId, roster: $roster, description: $description, setId: $setId, totalMarks: $totalMarks, estMinutes: $estMinutes, attachmentIds: $attachmentIds) {
      itemId asId deliveryDate dueDate status estMinutes presentCount absentCount paperWarning
    }
  }
`;

/** AL-6b: rebuild a delivered, unlocked item's question sheet from its question set (release switch on). */
export const RESYNC_ASSIGNMENT_PAPER = gql<{ resyncAssignmentPaper: boolean }, { itemId: string }>`
  mutation ResyncAssignmentPaper($itemId: String!) {
    resyncAssignmentPaper(itemId: $itemId)
  }
`;

// AS-T6 — weekly load ceiling (reconcile + confirm + trim, D-#274)
export interface AsWeekLoadItemT {
  itemId: string;
  asId: string;
  subject: string;
  estMinutes: number;
  status: string;
  /** AL-6b (switch on): FRI / SAT / BOTH, and the minutes on each day; null / 0 on a 2026 week. */
  doOnDay?: string | null;
  friMinutes?: number;
  satMinutes?: number;
  dayLabel?: string | null;
  dayLabelEn?: string | null;
}
export interface AsWeekLoadT {
  academicYearId: string;
  sectionId: string;
  weekNumber: number;
  ceiling: number;
  totalMinutes: number;
  draftMinutes: number;
  overBy: number;
  withinCeiling: boolean;
  hasDrafts: boolean;
  /** AL-6b: one home day's cap in minutes and what the week puts on each day; 0 = no day budget (2026). */
  dayCap?: number;
  friTotal?: number;
  satTotal?: number;
  items: AsWeekLoadItemT[];
}

export const AS_WEEK_LOAD = gql<
  { assignmentWeekLoad: AsWeekLoadT },
  { academicYearId: string; sectionId: string; weekNumber: number }
>`
  query AssignmentWeekLoad($academicYearId: String!, $sectionId: String!, $weekNumber: Int!) {
    assignmentWeekLoad(academicYearId: $academicYearId, sectionId: $sectionId, weekNumber: $weekNumber) {
      academicYearId sectionId weekNumber ceiling totalMinutes draftMinutes overBy withinCeiling hasDrafts dayCap friTotal satTotal
      items { itemId asId subject estMinutes status doOnDay friMinutes satMinutes dayLabel dayLabelEn }
    }
  }
`;

export const SET_AS_ITEM_MINUTES = gql<
  { setAssignmentItemMinutes: { itemId: string; estMinutes: number } },
  { itemId: string; estMinutes: number }
>`
  mutation SetAssignmentItemMinutes($itemId: String!, $estMinutes: Int!) {
    setAssignmentItemMinutes(itemId: $itemId, estMinutes: $estMinutes) { itemId estMinutes }
  }
`;

export const CONFIRM_AS_WEEK = gql<
  { confirmAssignmentWeek: { weekNumber: number; ceiling: number; totalMinutes: number; itemsIssued: number; recordsIssued: number } },
  { academicYearId: string; sectionId: string; weekNumber: number }
>`
  mutation ConfirmAssignmentWeek($academicYearId: String!, $sectionId: String!, $weekNumber: Int!) {
    confirmAssignmentWeek(academicYearId: $academicYearId, sectionId: $sectionId, weekNumber: $weekNumber) {
      weekNumber ceiling totalMinutes itemsIssued recordsIssued
    }
  }
`;

export interface AsItemT {
  id: string;
  asId: string;
  weekNumber: number;
  subject: string;
  classId: string;
  sectionId: string;
  deliveryDate: string;
  dueDate: string;
  totalMarks: number | null;
}

export const AS_ITEMS = gql<
  { assignmentItems: AsItemT[] },
  { sectionId: string; classId: string; weekNumber?: number | null }
>`
  query AssignmentItems($sectionId: String!, $classId: String!, $weekNumber: Int) {
    assignmentItems(sectionId: $sectionId, classId: $classId, weekNumber: $weekNumber) {
      id asId weekNumber subject classId sectionId deliveryDate dueDate totalMarks
    }
  }
`;

// D-#338 — undo the last lifecycle action on one assignment record.
export const REVERT_AS_RECORD = gql<
  { revertAssignmentRecord: { recordId: string; asId: string; state: string; poppedStates: string[]; deletedResubmissionId: string | null } },
  { sectionId: string; recordId: string }
>`
  mutation RevertAssignmentRecord($sectionId: String!, $recordId: String!) {
    revertAssignmentRecord(sectionId: $sectionId, recordId: $recordId) {
      recordId asId state poppedStates deletedResubmissionId
    }
  }
`;

export const REDELIVER_AS_RECORD = gql<
  { redeliverAssignmentRecord: { recordId: string; state: string; dueDate: string | null } },
  { sectionId: string; recordId: string }
>`
  mutation RedeliverAssignmentRecord($sectionId: String!, $recordId: String!) {
    redeliverAssignmentRecord(sectionId: $sectionId, recordId: $recordId) { recordId state dueDate }
  }
`;

export const TRANSITION_AS_RECORD = gql<
  { transitionAssignmentRecord: { recordId: string; state: string } },
  { sectionId: string; recordId: string; toState: string }
>`
  mutation TransitionAssignmentRecord($sectionId: String!, $recordId: String!, $toState: String!) {
    transitionAssignmentRecord(sectionId: $sectionId, recordId: $recordId, toState: $toState) { recordId state }
  }
`;


export const ISSUE_AS_RESUBMISSION = gql<
  { issueAssignmentResubmission: { recordId: string; originalRecordId: string; state: string } },
  { sectionId: string; recordId: string }
>`
  mutation IssueAssignmentResubmission($sectionId: String!, $recordId: String!) {
    issueAssignmentResubmission(sectionId: $sectionId, recordId: $recordId) { recordId originalRecordId state }
  }
`;

// RP-3 (D-#356): the section-wide roster-pass read + the two passes + the outcome.
export interface AsOpenRecordT {
  id: string;
  asItemId: string;
  asId: string;
  subject: string;
  classLevel: number;
  deliveryDate: string | null;
  dueDate: string | null;
  studentId: string;
  studentName: string;
  state: string;
  chaseCount: number;
  result: string | null;
  marks: number | null;
  totalMarks: number | null;
  feedback: string | null;
  resubOf: string | null;
  stampCount: number;
  lastStateAt: string;
}
export const AS_OPEN_RECORDS = gql<
  { assignmentOpenRecords: AsOpenRecordT[] },
  { sectionId: string; classId: string; states: string[] }
>`
  query AssignmentOpenRecords($sectionId: String!, $classId: String!, $states: [String!]!) {
    assignmentOpenRecords(sectionId: $sectionId, classId: $classId, states: $states) {
      id asItemId asId subject classLevel deliveryDate dueDate studentId studentName state chaseCount result marks totalMarks feedback resubOf stampCount lastStateAt
    }
  }
`;

/** D-#383 — twin of HOMEWORK_ITEM_TALLIES for the assignment workspace cards. */
export interface AsItemTallyT {
  asItemId: string;
  total: number;
  submitted: number;
  checked: number;
  returned: number;
  pendingSubmission: number;
  absent: number;
  /** AL-6b: the item's AS paper code (MP-…) and whether the sheet is locked. */
  paperCode?: string | null;
  paperLocked?: boolean;
}

export const ASSIGNMENT_ITEM_TALLIES = gql<
  { assignmentItemTallies: AsItemTallyT[] },
  { sectionId: string; classId: string }
>`
  query AssignmentItemTallies($sectionId: String!, $classId: String!) {
    assignmentItemTallies(sectionId: $sectionId, classId: $classId) {
      asItemId total submitted checked returned pendingSubmission absent paperCode paperLocked
    }
  }
`;

export interface AsSubmitPassEntry {
  recordId: string;
  submitted: boolean;
}
export const ASSIGNMENT_SUBMIT_PASS = gql<
  { assignmentSubmitPass: { submittedCount: number; chasedCount: number; unchangedCount: number; correctedCount: number } },
  { sectionId: string; itemId: string; entries: AsSubmitPassEntry[]; correctionReason?: CorrectionReasonVar | null }
>`
  mutation AssignmentSubmitPass($sectionId: String!, $itemId: String!, $entries: [AsSubmitPassEntryInput!]!, $correctionReason: CorrectionReasonInput) {
    assignmentSubmitPass(sectionId: $sectionId, itemId: $itemId, entries: $entries, correctionReason: $correctionReason) {
      submittedCount chasedCount unchangedCount correctedCount
    }
  }
`;

export interface AsReturnPassEntry {
  recordId: string;
  returned: boolean;
}
export const ASSIGNMENT_RETURN_PASS = gql<
  { assignmentReturnPass: { returnedCount: number; unchangedCount: number } },
  { sectionId: string; itemId: string; entries: AsReturnPassEntry[] }
>`
  mutation AssignmentReturnPass($sectionId: String!, $itemId: String!, $entries: [AsReturnPassEntryInput!]!) {
    assignmentReturnPass(sectionId: $sectionId, itemId: $itemId, entries: $entries) {
      returnedCount unchangedCount
    }
  }
`;

export const RECORD_AS_OUTCOME = gql<
  { recordAssignmentOutcome: { recordId: string; state: string; result: string; marks: number | null } },
  { sectionId: string; recordId: string; result: string; marks?: number | null; feedback?: string | null }
>`
  mutation RecordAssignmentOutcome($sectionId: String!, $recordId: String!, $result: String!, $marks: Int, $feedback: String) {
    recordAssignmentOutcome(sectionId: $sectionId, recordId: $recordId, result: $result, marks: $marks, feedback: $feedback) {
      recordId state result marks
    }
  }
`;

export interface AsChaseEntryT {
  recordId: string;
  asId: string;
  subject: string;
  weekNumber: number;
  /** The RECORD's section — names বালক / বালিকা on the row (D-#723). */
  sectionId: string;
  studentId: string;
  studentName: string;
  guardianPhone: string | null;
  dueDate: string | null;
  daysOverdue: number;
  chaseCount: number;
  followUpCount: number;
  nextStepNumber: number;
}

export const AS_CHASE_LIST = gql<{ assignmentChaseList: AsChaseEntryT[] }, NoVars>`
  query AssignmentChaseList {
    assignmentChaseList {
      recordId asId subject weekNumber sectionId studentId studentName guardianPhone
      dueDate daysOverdue chaseCount followUpCount nextStepNumber
    }
  }
`;

// D-#761: the school-wide chase list, one page at a time (most overdue first).
export const AS_CHASE_LIST_PAGE = gql<
  { assignmentChaseListPage: { rows: AsChaseEntryT[]; total: number; page: number; pageSize: number } },
  { page?: number | null; pageSize?: number | null }
>`
  query AssignmentChaseListPage($page: Int, $pageSize: Int) {
    assignmentChaseListPage(page: $page, pageSize: $pageSize) {
      rows {
        recordId asId subject weekNumber sectionId studentId studentName guardianPhone
        dueDate daysOverdue chaseCount followUpCount nextStepNumber
      }
      total page pageSize
    }
  }
`;

export interface AsEscalateResultT {
  followUpId: string;
  recordId: string;
  stepNumber: number;
  step: string;
  sentStatus: string;
  messageBn: string;
  waLink: string | null;
}

export const ESCALATE_AS_CHASE = gql<
  { escalateAssignmentChase: AsEscalateResultT },
  { recordId: string; skipInApp?: boolean | null; manualStep?: string | null }
>`
  mutation EscalateAssignmentChase($recordId: String!, $skipInApp: Boolean, $manualStep: String) {
    escalateAssignmentChase(recordId: $recordId, skipInApp: $skipInApp, manualStep: $manualStep) {
      followUpId recordId stepNumber step sentStatus messageBn waLink
    }
  }
`;

// ===========================================================================
// Library (LB-1..LB-4, D-#81–#84)
// ===========================================================================

export interface BookTitleRowT {
  id: string;
  titleBn: string;
  titleEn: string | null;
  author: string | null;
  language: string;
  category: string | null;
  shelf: string | null;
  active: boolean;
  totalCopies: number;
  availableCopies: number;
}

export interface BookCopyT {
  id: string;
  titleId: string;
  accessionNo: string;
  status: string;
  conditionNote: string | null;
}

export interface BookTitleDetailT extends BookTitleRowT {
  isbn: string | null;
  copies: BookCopyT[];
}

export interface BookLoanT {
  id: string;
  copyId: string;
  titleId: string;
  titleBn: string | null;
  accessionNo: string | null;
  borrowerType: string;
  borrowerId: string;
  borrowerName: string | null;
  issuedAt: string;
  dueDate: string;
  renewCount: number;
  status: string;
  returnedAt: string | null;
  lostNote: string | null;
  overdue: boolean;
}

export interface BookReservationT {
  id: string;
  titleId: string;
  titleBn: string | null;
  borrowerType: string;
  borrowerId: string;
  borrowerName: string | null;
  status: string;
  createdAt: string;
  readyAt: string | null;
  heldCopyId: string | null;
  heldAccessionNo: string | null;
  expiresAt: string | null;
}

export interface LibraryPolicyT {
  borrowerType: string;
  loanDays: number;
  maxConcurrent: number;
  maxRenewals: number;
  holdDays: number;
  isDefault: boolean;
}

export interface LibrarianAssignmentT {
  id: string;
  userId: string;
  userName: string | null;
  action: string;
  at: string;
}

const LOAN_FIELDS = `
  id copyId titleId titleBn accessionNo borrowerType borrowerId borrowerName
  issuedAt dueDate renewCount status returnedAt lostNote overdue
`;

const RESERVATION_FIELDS = `
  id titleId titleBn borrowerType borrowerId borrowerName status createdAt
  readyAt heldCopyId heldAccessionNo expiresAt
`;

/** Does the caller pass the desk gate (library:manage OR LibrarianAssignment)? */
export const AM_I_LIBRARIAN_QUERY = gql<{ amILibrarian: boolean }, NoVars>`
  query AmILibrarian {
    amILibrarian
  }
`;

export const BOOK_TITLES_QUERY = gql<
  { bookTitles: BookTitleRowT[] },
  { search?: string | null; language?: string | null; includeInactive?: boolean | null }
>`
  query BookTitles($search: String, $language: String, $includeInactive: Boolean) {
    bookTitles(search: $search, language: $language, includeInactive: $includeInactive) {
      id titleBn titleEn author language category shelf active totalCopies availableCopies
    }
  }
`;

/** D-#761: the catalog, one page at a time (the browse + manage screens). */
export const BOOK_TITLES_PAGE_QUERY = gql<
  { bookTitlesPage: { rows: BookTitleRowT[]; total: number; page: number; pageSize: number } },
  {
    search?: string | null;
    language?: string | null;
    includeInactive?: boolean | null;
    page: number;
    pageSize: number;
  }
>`
  query BookTitlesPage($search: String, $language: String, $includeInactive: Boolean, $page: Int, $pageSize: Int) {
    bookTitlesPage(search: $search, language: $language, includeInactive: $includeInactive, page: $page, pageSize: $pageSize) {
      rows { id titleBn titleEn author language category shelf active totalCopies availableCopies }
      total page pageSize
    }
  }
`;

export const BOOK_TITLE_QUERY = gql<
  { bookTitle: BookTitleDetailT | null },
  { titleId: string }
>`
  query BookTitle($titleId: String!) {
    bookTitle(titleId: $titleId) {
      id titleBn titleEn author language category isbn shelf active totalCopies availableCopies
      copies { id titleId accessionNo status conditionNote }
    }
  }
`;

export const LIBRARY_POLICIES_QUERY = gql<{ libraryPolicies: LibraryPolicyT[] }, NoVars>`
  query LibraryPolicies {
    libraryPolicies { borrowerType loanDays maxConcurrent maxRenewals holdDays isDefault }
  }
`;

export const LIBRARIAN_HISTORY_QUERY = gql<{ librarianHistory: LibrarianAssignmentT[] }, NoVars>`
  query LibrarianHistory {
    librarianHistory { id userId userName action at }
  }
`;

export const CURRENT_LIBRARIANS_QUERY = gql<{ currentLibrarians: LibrarianAssignmentT[] }, NoVars>`
  query CurrentLibrarians {
    currentLibrarians { id userId userName action at }
  }
`;

export const CREATE_BOOK_TITLE = gql<
  { createBookTitle: BookTitleRowT },
  {
    titleBn: string;
    titleEn?: string | null;
    author?: string | null;
    language: string;
    category?: string | null;
    isbn?: string | null;
    shelf?: string | null;
  }
>`
  mutation CreateBookTitle(
    $titleBn: String!
    $titleEn: String
    $author: String
    $language: String!
    $category: String
    $isbn: String
    $shelf: String
  ) {
    createBookTitle(
      titleBn: $titleBn
      titleEn: $titleEn
      author: $author
      language: $language
      category: $category
      isbn: $isbn
      shelf: $shelf
    ) {
      id titleBn titleEn author language category shelf active totalCopies availableCopies
    }
  }
`;

export const UPDATE_BOOK_TITLE = gql<
  { updateBookTitle: BookTitleRowT },
  { titleId: string; active?: boolean | null }
>`
  mutation UpdateBookTitle($titleId: String!, $active: Boolean) {
    updateBookTitle(titleId: $titleId, active: $active) {
      id titleBn titleEn author language category shelf active totalCopies availableCopies
    }
  }
`;

export const ADD_BOOK_COPY = gql<
  { addBookCopy: BookCopyT },
  { titleId: string; accessionNo: string; conditionNote?: string | null }
>`
  mutation AddBookCopy($titleId: String!, $accessionNo: String!, $conditionNote: String) {
    addBookCopy(titleId: $titleId, accessionNo: $accessionNo, conditionNote: $conditionNote) {
      id titleId accessionNo status conditionNote
    }
  }
`;

export const SET_COPY_STATUS = gql<
  { setCopyStatus: BookCopyT },
  { copyId: string; status: string; conditionNote?: string | null }
>`
  mutation SetCopyStatus($copyId: String!, $status: String!, $conditionNote: String) {
    setCopyStatus(copyId: $copyId, status: $status, conditionNote: $conditionNote) {
      id titleId accessionNo status conditionNote
    }
  }
`;

export const UPSERT_LIBRARY_POLICY = gql<
  { upsertLibraryPolicy: LibraryPolicyT },
  { borrowerType: string; loanDays: number; maxConcurrent: number; maxRenewals: number; holdDays: number }
>`
  mutation UpsertLibraryPolicy(
    $borrowerType: String!
    $loanDays: Int!
    $maxConcurrent: Int!
    $maxRenewals: Int!
    $holdDays: Int!
  ) {
    upsertLibraryPolicy(
      borrowerType: $borrowerType
      loanDays: $loanDays
      maxConcurrent: $maxConcurrent
      maxRenewals: $maxRenewals
      holdDays: $holdDays
    ) {
      borrowerType loanDays maxConcurrent maxRenewals holdDays isDefault
    }
  }
`;

export const ASSIGN_LIBRARIAN = gql<
  { assignLibrarian: LibrarianAssignmentT },
  { teacherUserId: string }
>`
  mutation AssignLibrarian($teacherUserId: String!) {
    assignLibrarian(teacherUserId: $teacherUserId) { id userId userName action at }
  }
`;

export const REVOKE_LIBRARIAN = gql<
  { revokeLibrarian: LibrarianAssignmentT },
  { teacherUserId: string }
>`
  mutation RevokeLibrarian($teacherUserId: String!) {
    revokeLibrarian(teacherUserId: $teacherUserId) { id userId userName action at }
  }
`;

export interface LibraryBorrowerHitT {
  id: string;
  name: string;
  detail: string | null;
}

export const LIBRARY_BORROWER_SEARCH = gql<
  { libraryBorrowerSearch: LibraryBorrowerHitT[] },
  { borrowerType: string; search: string }
>`
  query LibraryBorrowerSearch($borrowerType: String!, $search: String!) {
    libraryBorrowerSearch(borrowerType: $borrowerType, search: $search) { id name detail }
  }
`;

export const ISSUE_BOOK = gql<
  { issueBook: BookLoanT },
  { accessionNo: string; borrowerType: string; borrowerId: string }
>`
  mutation IssueBook($accessionNo: String!, $borrowerType: String!, $borrowerId: String!) {
    issueBook(accessionNo: $accessionNo, borrowerType: $borrowerType, borrowerId: $borrowerId) {
      ${LOAN_FIELDS}
    }
  }
`;

export const RETURN_BOOK = gql<{ returnBook: BookLoanT }, { loanId: string }>`
  mutation ReturnBook($loanId: String!) {
    returnBook(loanId: $loanId) { ${LOAN_FIELDS} }
  }
`;

export const RENEW_LOAN = gql<{ renewLoan: BookLoanT }, { loanId: string }>`
  mutation RenewLoan($loanId: String!) {
    renewLoan(loanId: $loanId) { ${LOAN_FIELDS} }
  }
`;

export const MARK_BOOK_LOST = gql<
  { markBookLost: BookLoanT },
  { loanId: string; note: string }
>`
  mutation MarkBookLost($loanId: String!, $note: String!) {
    markBookLost(loanId: $loanId, note: $note) { ${LOAN_FIELDS} }
  }
`;

export const LOANS_QUERY = gql<
  { loans: BookLoanT[] },
  { status?: string | null; borrowerType?: string | null; overdueOnly?: boolean | null }
>`
  query Loans($status: String, $borrowerType: String, $overdueOnly: Boolean) {
    loans(status: $status, borrowerType: $borrowerType, overdueOnly: $overdueOnly) {
      ${LOAN_FIELDS}
    }
  }
`;

/** D-#761: `activeOnly` — the desk renders only the books still out, so it no longer
 *  pulls the borrower's whole loan history. */
export const BORROWER_LOANS_QUERY = gql<
  { borrowerLoans: BookLoanT[] },
  { borrowerType: string; borrowerId: string; activeOnly?: boolean | null }
>`
  query BorrowerLoans($borrowerType: String!, $borrowerId: String!, $activeOnly: Boolean) {
    borrowerLoans(borrowerType: $borrowerType, borrowerId: $borrowerId, activeOnly: $activeOnly) { ${LOAN_FIELDS} }
  }
`;

export const MY_LOANS_QUERY = gql<{ myLoans: BookLoanT[] }, { activeOnly?: boolean | null }>`
  query MyLoans($activeOnly: Boolean) {
    myLoans(activeOnly: $activeOnly) { ${LOAN_FIELDS} }
  }
`;

export const RESERVE_TITLE = gql<
  { reserveTitle: BookReservationT },
  { titleId: string; borrowerType?: string | null; borrowerId?: string | null }
>`
  mutation ReserveTitle($titleId: String!, $borrowerType: String, $borrowerId: String) {
    reserveTitle(titleId: $titleId, borrowerType: $borrowerType, borrowerId: $borrowerId) {
      ${RESERVATION_FIELDS}
    }
  }
`;

export const CANCEL_RESERVATION = gql<
  { cancelReservation: BookReservationT },
  { reservationId: string }
>`
  mutation CancelReservation($reservationId: String!) {
    cancelReservation(reservationId: $reservationId) { ${RESERVATION_FIELDS} }
  }
`;

export const RESERVATIONS_FOR_TITLE_QUERY = gql<
  { reservationsForTitle: BookReservationT[] },
  { titleId: string }
>`
  query ReservationsForTitle($titleId: String!) {
    reservationsForTitle(titleId: $titleId) { ${RESERVATION_FIELDS} }
  }
`;

export const MY_RESERVATIONS_QUERY = gql<{ myReservations: BookReservationT[] }, NoVars>`
  query MyReservations {
    myReservations { ${RESERVATION_FIELDS} }
  }
`;

export const BORROWER_RESERVATIONS_QUERY = gql<
  { borrowerReservations: BookReservationT[] },
  { borrowerType: string; borrowerId: string }
>`
  query BorrowerReservations($borrowerType: String!, $borrowerId: String!) {
    borrowerReservations(borrowerType: $borrowerType, borrowerId: $borrowerId) {
      ${RESERVATION_FIELDS}
    }
  }
`;

// --- LB-5: overdue chase list (librarian) + guardian child-loans rider --------

export interface LibraryChaseRowT {
  loanId: string;
  borrowerType: string;
  borrowerId: string;
  borrowerName: string | null;
  phone: string | null;
  titleBn: string | null;
  accessionNo: string | null;
  dueDate: string;
  daysOverdue: number;
  waLink: string | null;
}

export const LIBRARY_CHASE_LIST_QUERY = gql<{ libraryChaseList: LibraryChaseRowT[] }, NoVars>`
  query LibraryChaseList {
    libraryChaseList {
      loanId borrowerType borrowerId borrowerName phone titleBn accessionNo dueDate daysOverdue waLink
    }
  }
`;

export interface AsFollowUpT {
  id: string;
  stepNumber: number;
  step: string;
  messageBn: string;
  waLink: string | null;
  sentStatus: string;
  outcome: string | null;
  followUpDate: string;
}

export const AS_FOLLOWUPS = gql<{ assignmentFollowUps: AsFollowUpT[] }, { recordId: string }>`
  query AssignmentFollowUps($recordId: String!) {
    assignmentFollowUps(recordId: $recordId) {
      id stepNumber step messageBn waLink sentStatus outcome followUpDate
    }
  }
`;

export const RECORD_AS_FOLLOWUP_OUTCOME = gql<
  { recordAssignmentFollowUpOutcome: AsFollowUpT },
  { followUpId: string; sentStatus: string; outcome?: string | null }
>`
  mutation RecordAssignmentFollowUpOutcome($followUpId: String!, $sentStatus: String!, $outcome: String) {
    recordAssignmentFollowUpOutcome(followUpId: $followUpId, sentStatus: $sentStatus, outcome: $outcome) {
      id stepNumber step messageBn waLink sentStatus outcome followUpDate
    }
  }
`;

export interface AsRateRowT {
  key: string;
  scheduled: number;
  delivered: number;
  deliveryRatePct: number | null;
}

export interface AsSummaryT {
  academicYearId: string;
  weekFrom: number;
  weekTo: number;
  scheduledTotal: number;
  deliveredTotal: number;
  suspendedWeeks: number[];
  byTeacher: AsRateRowT[];
  byClass: AsRateRowT[];
  /** D-#729: per section (key = sectionId). */
  bySection: AsRateRowT[];
  byWeek: AsRateRowT[];
  submissionRatePct: number | null;
  chaseVolume: number;
  attentionStudentIds: string[];
  commsPromptStudentIds: string[];
  openResubmissions: number;
  avgCheckingLatencyDays: number | null;
}

export const AS_SUMMARY = gql<
  { assignmentSummary: AsSummaryT },
  { academicYearId: string; weekFrom?: number | null; weekTo?: number | null }
>`
  query AssignmentSummary($academicYearId: String!, $weekFrom: Int, $weekTo: Int) {
    assignmentSummary(academicYearId: $academicYearId, weekFrom: $weekFrom, weekTo: $weekTo) {
      academicYearId weekFrom weekTo scheduledTotal deliveredTotal suspendedWeeks
      byTeacher { key scheduled delivered deliveryRatePct }
      byClass { key scheduled delivered deliveryRatePct }
      bySection { key scheduled delivered deliveryRatePct }
      byWeek { key scheduled delivered deliveryRatePct }
      submissionRatePct chaseVolume attentionStudentIds commsPromptStudentIds
      openResubmissions avgCheckingLatencyDays
    }
  }
`;

export interface ChildAssignmentT {
  recordId: string;
  asId: string;
  subject: string;
  weekNumber: number;
  state: string;
  pending: boolean;
  daysLate: number;
  deliveryDate: string;
  dueDate: string | null;
  marks: number | null;
  /** AL-10 (R32, R35): the child's own sheet total; set → show "৮/১০ — ভালো", never the result word. */
  availableMarks?: number | null;
  totalMarks: number | null;
  result: string | null;
  feedback: string | null;
  isResubmission: boolean;
  /** D-#478: WHAT the assignment is. Null only for pre-D-#478 items. */
  description: string | null;
  attachmentIds: string[];
  canClaim: boolean;
  /** Why the button is absent under the same-day floor (D-#683); null otherwise. */
  claimHoldBn: string | null;
  claim: GuardianWorkClaimT | null;
}

/** D-#476: limit/offset are optional server-side, so omitting them still returns
 *  the whole history — the guardian list passes them to page instead.
 *  D-#761: `outstandingOnly` = just the rows still to act on (chased, or pending and
 *  late), for the lists that render nothing else. */
export const CHILD_ASSIGNMENTS = gql<
  { childAssignments: ChildAssignmentT[] },
  { studentId: string; limit?: number; offset?: number; outstandingOnly?: boolean }
>`
  query ChildAssignments($studentId: String!, $limit: Int, $offset: Int, $outstandingOnly: Boolean) {
    childAssignments(studentId: $studentId, limit: $limit, offset: $offset, outstandingOnly: $outstandingOnly) {
      recordId asId subject weekNumber state pending daysLate deliveryDate dueDate
      canClaim claimHoldBn
      claim { ${WORK_CLAIM_FIELDS} }
      marks availableMarks totalMarks result feedback isResubmission description attachmentIds
    }
  }
`;

export interface ChildLibraryLoanT {
  id: string;
  titleBn: string | null;
  accessionNo: string | null;
  issuedAt: string;
  dueDate: string;
  status: string;
  returnedAt: string | null;
  overdue: boolean;
}

/** D-#761: `limit` = the newest N loans plus every book still out; omitted = all. */
export const CHILD_LIBRARY_LOANS_QUERY = gql<
  { childLibraryLoans: ChildLibraryLoanT[] },
  { studentId: string; limit?: number }
>`
  query ChildLibraryLoans($studentId: String!, $limit: Int) {
    childLibraryLoans(studentId: $studentId, limit: $limit) {
      id titleBn accessionNo issuedAt dueDate status returnedAt overdue
    }
  }
`;

// ===========================================================================
// Notifications (N-3/N-4, D-#72–#75) — the own-row inbox + device tokens
// ===========================================================================

export interface NotificationRefsT {
  classNoteId: string | null;
  slotId: string | null;
  date: string | null;
  groupType: string | null;
  groupId: string | null;
  hwItemId: string | null;
  studentId: string | null;
  sectionId: string | null;
  reviewAssignmentId: string | null;
  artifactId: string | null;
  substitutionId: string | null;
  loanId: string | null;
  rung: number | null;
  audienceKey: string | null;
  periodNumber: number | null;
  tier: string | null;
  hour: number | null;
  /** D-#301: CO-3 observation kinds carry the id for the detail deep-link. */
  observationId: string | null;
  /** WC-6: the guardian work-claim kinds. The tracker says which list to open —
   *  বাড়ির কাজ and অ্যাসাইনমেন্ট are separate tabs. */
  workClaimId: string | null;
  workClaimTracker: string | null;
  /** CT-8 submit notice — deep-links to ClassTestPublish. */
  classTestId: string | null;
  ctId: string | null;
  /** Work board (WB-1, D-#701) — deep-links to TaskDetail. */
  taskId: string | null;
  /** D-#644 exam syllabus. Staff open SyllabusDetail, which is addressed by the
   *  (exam × class × subject) triple rather than by the row id. */
  syllabusId: string | null;
  examId: string | null;
  classId: string | null;
  subject: string | null;
  /** D-#1679 — assignment week reminder → AssignmentReconcile. */
  academicYearId: string | null;
  weekNumber: number | null;
  month: number | null;
  weekOfMonth: number | null;
  /** SP-4 (D-#738) — deep-links to the improvement action. */
  improvementActionId: string | null;
  /** M-6 (D-#812) — deep-links staff to the mastery action. */
  masteryActionId: string | null;
  /** OT-2 — deep-links the reviewer / Principal to the objective-list review round. */
  masteryReviewId: string | null;
  masteryAssignmentId: string | null;
  /** D-#1032 — the exam paper to review ("list" when one notice covers several). */
  examPaperId: string | null;
  /** D-#1072 — a school notice's page, "Tab/Screen" (the pop-up OPEN_SCREEN convention). */
  screenTarget: string | null;
  /** Book lifecycle (D-#1610) — the book; the AI edit draft for BOOK_EDIT_READY. */
  bookId: string | null;
  bookDraftId: string | null;
}

export interface NotificationT {
  id: string;
  kind: string;
  titleBn: string;
  bodyBn: string;
  refs: NotificationRefsT;
  readAt: string | null;
  createdAt: string;
}

const NOTIFICATION_FIELDS = `
  id kind titleBn bodyBn readAt createdAt
  refs {
    classNoteId slotId date groupType groupId hwItemId studentId sectionId
    reviewAssignmentId artifactId substitutionId loanId rung
    audienceKey periodNumber tier hour observationId
    workClaimId workClaimTracker
    classTestId ctId taskId
    syllabusId examId classId subject academicYearId weekNumber month weekOfMonth
    improvementActionId masteryActionId masteryReviewId masteryAssignmentId examPaperId
    screenTarget bookId bookDraftId
  }
`;

export const MY_NOTIFICATIONS_QUERY = gql<
  { myNotifications: NotificationT[] },
  { unreadOnly?: boolean | null; limit?: number | null; kinds?: string[] | null }
>`
  query MyNotifications($unreadOnly: Boolean, $limit: Int, $kinds: [String!]) {
    myNotifications(unreadOnly: $unreadOnly, limit: $limit, kinds: $kinds) {
      ${NOTIFICATION_FIELDS}
    }
  }
`;

/** D-#761: the inbox, PAGED — every unread row first (newest first), then the read ones.
 *  The server orders it, so an old unread row is reachable, not just counted by the 🔔. */
export const MY_NOTIFICATIONS_PAGE_QUERY = gql<
  { myNotificationsPage: { rows: NotificationT[]; total: number; page: number; pageSize: number } },
  { page?: number | null; pageSize?: number | null }
>`
  query MyNotificationsPage($page: Int, $pageSize: Int) {
    myNotificationsPage(page: $page, pageSize: $pageSize) {
      total page pageSize
      rows { ${NOTIFICATION_FIELDS} }
    }
  }
`;

/** D-#761: ONE own notification by id — the detail screen, so a deep link to an old row
 *  opens it rather than nothing. Null when it is not the caller's. */
export const MY_NOTIFICATION_QUERY = gql<{ myNotification: NotificationT | null }, { id: string }>`
  query MyNotification($id: String!) {
    myNotification(id: $id) {
      ${NOTIFICATION_FIELDS}
    }
  }
`;

export const MY_UNREAD_NOTIFICATION_COUNT = gql<
  { myUnreadNotificationCount: number },
  NoVars
>`
  query MyUnreadNotificationCount {
    myUnreadNotificationCount
  }
`;

export const MARK_NOTIFICATION_READ = gql<
  { markNotificationRead: { id: string; readAt: string | null } },
  { id: string }
>`
  mutation MarkNotificationRead($id: String!) {
    markNotificationRead(id: $id) {
      id readAt
    }
  }
`;

export const MARK_ALL_NOTIFICATIONS_READ = gql<
  { markAllNotificationsRead: number },
  NoVars
>`
  mutation MarkAllNotificationsRead {
    markAllNotificationsRead
  }
`;

/** D-#307: inbox multi-select — mark a picked set of own rows read. */
export const MARK_NOTIFICATIONS_READ = gql<
  { markNotificationsRead: number },
  { ids: string[] }
>`
  mutation MarkNotificationsRead($ids: [String!]!) {
    markNotificationsRead(ids: $ids)
  }
`;

// N-4 (D-#75): deactivate this device's token at logout (own-row).
export const UNREGISTER_PUSH_DEVICE = gql<
  { unregisterPushDevice: boolean },
  { token: string }
>`
  mutation UnregisterPushDevice($token: String!) {
    unregisterPushDevice(token: $token)
  }
`;

// ===========================================================================
// Messaging M-5 (prd-messaging §5; consumes the M-1..M-4 server APIs as-is)
// ===========================================================================

export interface ChatMemberT {
  userId: string;
  name: string;
  source: string;
  muted: boolean; // M-7: the caller reads its OWN row's mute state
  joinedAt: string;
}
export interface ConversationT {
  id: string;
  kind: string; // DIRECT | SECTION | SUBJECT | SCHOOL | CUSTOM
  refId: string | null;
  title: string | null;
  postingPolicy: string; // OPEN | ANNOUNCEMENT
  active: boolean;
  lastMessageAt: string | null;
  members: ChatMemberT[];
  createdAt: string;
}
export interface SeenByT {
  userId: string;
  seenAt: string;
}
export interface ReactionT {
  userId: string;
  emoji: string;
}
export interface ChatAttachmentT {
  fileId: string;
  kind: string; // IMAGE | PDF | VIDEO | AUDIO
  mime: string;
  sizeBytes: number;
  originalName: string;
}
export interface ChatMessageT {
  id: string;
  conversationId: string;
  senderId: string;
  body: string;
  replyToId: string | null;
  forwardOfId: string | null;
  editedAt: string | null;
  deletedAt: string | null;
  seenBy: SeenByT[];
  seenCount: number;
  reactions: ReactionT[];
  attachments: ChatAttachmentT[];
  createdAt: string;
}

const CONVERSATION_FIELDS = `
  id
  kind
  refId
  title
  postingPolicy
  active
  lastMessageAt
  createdAt
  members { userId name source muted joinedAt }
`;

const MESSAGE_FIELDS = `
  id
  conversationId
  senderId
  body
  replyToId
  forwardOfId
  editedAt
  deletedAt
  seenCount
  seenBy { userId seenAt }
  reactions { userId emoji }
  attachments { fileId kind mime sizeBytes originalName }
  createdAt
`;

export const MY_CONVERSATIONS_QUERY = gql<{ myConversations: ConversationT[] }, NoVars>`
  query MyConversations {
    myConversations { ${CONVERSATION_FIELDS} }
  }
`;

export const CONVERSATION_QUERY = gql<{ conversation: ConversationT | null }, { id: string }>`
  query Conversation($id: String!) {
    conversation(id: $id) { ${CONVERSATION_FIELDS} }
  }
`;

export const MESSAGES_QUERY = gql<
  { messages: ChatMessageT[] },
  { conversationId: string; beforeId?: string | null; limit?: number | null }
>`
  query Messages($conversationId: String!, $beforeId: String, $limit: Int) {
    messages(conversationId: $conversationId, beforeId: $beforeId, limit: $limit) { ${MESSAGE_FIELDS} }
  }
`;

export const OPEN_DIRECT_CONVERSATION = gql<
  { openDirectConversation: ConversationT },
  { otherUserId: string }
>`
  mutation OpenDirect($otherUserId: String!) {
    openDirectConversation(otherUserId: $otherUserId) { ${CONVERSATION_FIELDS} }
  }
`;

export const SEND_MESSAGE = gql<
  { sendMessage: ChatMessageT },
  { conversationId: string; body?: string | null; replyToId?: string | null; attachmentIds?: string[] | null }
>`
  mutation SendMessage($conversationId: String!, $body: String, $replyToId: String, $attachmentIds: [String!]) {
    sendMessage(conversationId: $conversationId, body: $body, replyToId: $replyToId, attachmentIds: $attachmentIds) { ${MESSAGE_FIELDS} }
  }
`;

export const MARK_SEEN = gql<{ markSeen: number }, { conversationId: string }>`
  mutation MarkSeen($conversationId: String!) {
    markSeen(conversationId: $conversationId)
  }
`;

export const FORWARD_MESSAGE = gql<
  { forwardMessage: ChatMessageT },
  { messageId: string; toConversationId: string }
>`
  mutation ForwardMessage($messageId: String!, $toConversationId: String!) {
    forwardMessage(messageId: $messageId, toConversationId: $toConversationId) { ${MESSAGE_FIELDS} }
  }
`;

export const EDIT_MESSAGE = gql<{ editMessage: ChatMessageT }, { messageId: string; body: string }>`
  mutation EditMessage($messageId: String!, $body: String!) {
    editMessage(messageId: $messageId, body: $body) { ${MESSAGE_FIELDS} }
  }
`;

export const DELETE_MESSAGE = gql<{ deleteMessage: ChatMessageT }, { messageId: string }>`
  mutation DeleteMessage($messageId: String!) {
    deleteMessage(messageId: $messageId) { ${MESSAGE_FIELDS} }
  }
`;

export const TOGGLE_REACTION = gql<
  { toggleReaction: ChatMessageT },
  { messageId: string; emoji: string }
>`
  mutation ToggleReaction($messageId: String!, $emoji: String!) {
    toggleReaction(messageId: $messageId, emoji: $emoji) { ${MESSAGE_FIELDS} }
  }
`;

export const CREATE_GROUP_CONVERSATION = gql<
  { createGroupConversation: ConversationT },
  { title: string; memberIds?: string[] | null; postingPolicy?: string | null }
>`
  mutation CreateGroup($title: String!, $memberIds: [String!], $postingPolicy: String) {
    createGroupConversation(title: $title, memberIds: $memberIds, postingPolicy: $postingPolicy) { ${CONVERSATION_FIELDS} }
  }
`;

export const ADD_CONVERSATION_MEMBER = gql<
  { addConversationMember: boolean },
  { conversationId: string; userId: string }
>`
  mutation AddMember($conversationId: String!, $userId: String!) {
    addConversationMember(conversationId: $conversationId, userId: $userId)
  }
`;

export const REMOVE_CONVERSATION_MEMBER = gql<
  { removeConversationMember: boolean },
  { conversationId: string; userId: string }
>`
  mutation RemoveMember($conversationId: String!, $userId: String!) {
    removeConversationMember(conversationId: $conversationId, userId: $userId)
  }
`;

export const ARCHIVE_CONVERSATION = gql<
  { archiveConversation: ConversationT },
  { conversationId: string }
>`
  mutation ArchiveConversation($conversationId: String!) {
    archiveConversation(conversationId: $conversationId) { ${CONVERSATION_FIELDS} }
  }
`;

export const SET_POSTING_POLICY = gql<
  { setPostingPolicy: ConversationT },
  { conversationId: string; policy: string }
>`
  mutation SetPostingPolicy($conversationId: String!, $policy: String!) {
    setPostingPolicy(conversationId: $conversationId, policy: $policy) { ${CONVERSATION_FIELDS} }
  }
`;

// ===========================================================================
// Messaging M-6 + M-7 app pass (prd-messaging §5/§6) — consumes the EXISTING
// M-6/M-7 server resolvers as-is; no server/vocab change.
// ===========================================================================

// --- M-7: per-user mute toggle (own-row; the `muted` field rides the member
//     selection in CONVERSATION_FIELDS above). ------------------------------
export const SET_CONVERSATION_MUTED = gql<
  { setConversationMuted: boolean },
  { conversationId: string; muted: boolean }
>`
  mutation SetConversationMuted($conversationId: String!, $muted: Boolean!) {
    setConversationMuted(conversationId: $conversationId, muted: $muted)
  }
`;

// --- M-6: Principal oversight (chat:oversee) — read-only over ANY conversation;
//     the OPEN mutation is the audited entry (CHAT_OVERSIGHT_OPENED), so it is
//     called when a thread is opened, not just read. oversightMessages returns
//     deleted originals UN-masked (server renders them normally). --------------
export const OVERSIGHT_CONVERSATIONS_QUERY = gql<
  { oversightConversations: ConversationT[] },
  NoVars
>`
  query OversightConversations {
    oversightConversations { ${CONVERSATION_FIELDS} }
  }
`;

// D-#761: the oversight browser, one page at a time (newest activity first).
export const OVERSIGHT_CONVERSATIONS_PAGE_QUERY = gql<
  { oversightConversationsPage: { rows: ConversationT[]; total: number; page: number; pageSize: number } },
  { page?: number | null; pageSize?: number | null }
>`
  query OversightConversationsPage($page: Int, $pageSize: Int) {
    oversightConversationsPage(page: $page, pageSize: $pageSize) {
      rows { ${CONVERSATION_FIELDS} }
      total page pageSize
    }
  }
`;

export const OPEN_CONVERSATION_OVERSIGHT = gql<
  { openConversationOversight: ConversationT },
  { conversationId: string }
>`
  mutation OpenConversationOversight($conversationId: String!) {
    openConversationOversight(conversationId: $conversationId) { ${CONVERSATION_FIELDS} }
  }
`;

export const OVERSIGHT_MESSAGES_QUERY = gql<
  { oversightMessages: ChatMessageT[] },
  { conversationId: string; beforeId?: string | null; limit?: number | null }
>`
  query OversightMessages($conversationId: String!, $beforeId: String, $limit: Int) {
    oversightMessages(conversationId: $conversationId, beforeId: $beforeId, limit: $limit) { ${MESSAGE_FIELDS} }
  }
`;

// --- M-6: guardian-notice composer (chat:write + per-scope server check) —
//     produces one ADR-003 wa.me link per reachable guardian + the reach counts.
export interface GuardianNoticeRecipientT {
  studentId: string;
  studentName: string;
  phone: string;
  waLink: string;
}
export interface GuardianNoticeResultT {
  noticeId: string;
  scope: string;
  title: string;
  body: string;
  recipientCount: number;
  unreachableCount: number;
  recipients: GuardianNoticeRecipientT[];
}

export const COMPOSE_GUARDIAN_NOTICE = gql<
  { composeGuardianNotice: GuardianNoticeResultT },
  { scope: string; title: string; body: string; sectionId?: string | null }
>`
  mutation ComposeGuardianNotice($scope: String!, $title: String!, $body: String!, $sectionId: String) {
    composeGuardianNotice(scope: $scope, title: $title, body: $body, sectionId: $sectionId) {
      noticeId
      scope
      title
      body
      recipientCount
      unreachableCount
      recipients { studentId studentName phone waLink }
    }
  }
`;

// ===========================================================================
// HR app surfaces — Leave + staff self-service (PR-1; prd-hr §3/§5, H2/H5)
// All consume EXISTING resolvers (server/src/modules/hr/**); APP-ONLY, no
// server/vocab change. Self-service my* queries need only authentication; the
// admin surfaces are gated leave:manage server-side and deny in-band.
// ===========================================================================

export interface StaffLeaveT {
  id: string;
  staffProfileId: string;
  leaveType: string;
  fromKey: string;
  toKey: string;
  /** D-#361 — "full" | "late_entry" | "early_leave". */
  dayPart: string;
  /** D-#361 — how many periods a partial day covers (null for a full day). */
  partialPeriodCount: number | null;
  /** D-#361 — the period numbers actually missed (empty for a full day). */
  partialPeriods: number[];
  /** Fractional since D-#361: a partial day is 1/3, shown rounded to 2dp. */
  days: number;
  reason: string;
  status: string;
  paidDays: number | null;
  unpaidDays: number | null;
  exceedWarning: string | null;
  decisionNote: string | null;
  decidedAt: string | null;
  createdAt: string;
}

const STAFF_LEAVE_FIELDS = `
  id staffProfileId leaveType fromKey toKey days reason status
  dayPart partialPeriodCount partialPeriods
  paidDays unpaidDays exceedWarning decisionNote decidedAt createdAt
`;

export const MY_STAFF_LEAVE_QUERY = gql<{ myStaffLeave: StaffLeaveT[] }, NoVars>`
  query MyStaffLeave {
    myStaffLeave { ${STAFF_LEAVE_FIELDS} }
  }
`;

export interface StaffLeaveBalanceT {
  leaveType: string;
  paid: boolean;
  balanceTracked: boolean;
  allowanceDays: number;
  carriedOverDays: number;
  takenDays: number;
  remainingDays: number;
  encashableDays: number;
}

const STAFF_LEAVE_BALANCE_FIELDS = `
  leaveType paid balanceTracked allowanceDays carriedOverDays
  takenDays remainingDays encashableDays
`;

export const MY_STAFF_LEAVE_BALANCES_QUERY = gql<
  { myStaffLeaveBalances: StaffLeaveBalanceT[] },
  { academicYearId: string }
>`
  query MyStaffLeaveBalances($academicYearId: String!) {
    myStaffLeaveBalances(academicYearId: $academicYearId) { ${STAFF_LEAVE_BALANCE_FIELDS} }
  }
`;

export const APPLY_FOR_STAFF_LEAVE = gql<
  { applyForStaffLeave: StaffLeaveT },
  {
    leaveType: string;
    fromKey: string;
    toKey: string;
    reason: string;
    staffProfileId?: string | null;
    /** D-#361 — omit for a whole-day leave. */
    dayPart?: string | null;
    partialPeriodCount?: number | null;
  }
>`
  mutation ApplyForStaffLeave($leaveType: String!, $fromKey: String!, $toKey: String!, $reason: String!, $staffProfileId: String, $dayPart: String, $partialPeriodCount: Int) {
    applyForStaffLeave(leaveType: $leaveType, fromKey: $fromKey, toKey: $toKey, reason: $reason, staffProfileId: $staffProfileId, dayPart: $dayPart, partialPeriodCount: $partialPeriodCount) {
      ${STAFF_LEAVE_FIELDS}
    }
  }
`;

export const DECIDE_STAFF_LEAVE = gql<
  { decideStaffLeave: StaffLeaveT },
  { applicationId: string; decision: string; note?: string | null }
>`
  mutation DecideStaffLeave($applicationId: String!, $decision: String!, $note: String) {
    decideStaffLeave(applicationId: $applicationId, decision: $decision, note: $note) {
      ${STAFF_LEAVE_FIELDS}
    }
  }
`;

/** Pending leave applications awaiting approval — the Staff drawer badge (owner 2026-07-26). */
export const STAFF_LEAVE_PENDING_COUNT = gql<{ staffLeavePendingCount: number }, Record<string, never>>`
  query StaffLeavePendingCount {
    staffLeavePendingCount
  }
`;

/** Undelivered comments awaiting review — the Comments drawer badge (owner 2026-07-26). */
export const COMMENT_REVIEW_COUNT = gql<{ commentReviewCount: number }, Record<string, never>>`
  query CommentReviewCount {
    commentReviewCount
  }
`;

/** Observations awaiting my review / awaiting publish — the Observation drawer badge (owner 2026-07-26). */
export const OBSERVATION_COUNTS = gql<
  { observationCounts: { toReview: number; toPublish: number } },
  Record<string, never>
>`
  query ObservationCounts {
    observationCounts {
      toReview
      toPublish
    }
  }
`;

export interface StaffCoverSlotT {
  id: string;
  leaveApplicationId: string;
  /** "section" | "subjectgroup" — subjectgroup (Quran/Arabic) has no class/section/subject. */
  groupType: string;
  classId: string | null;
  sectionId: string | null;
  subjectId: string | null;
  subjectGroupId: string | null;
  /** The routine's subject code — names the period when `subjectId` is null (Arabic/Quran on a section). */
  routineSubject: string | null;
  absentTeacherUserId: string | null;
  dateKey: string;
  periodNumber: number;
  proposedCoverTeacherId: string | null;
  finalCoverTeacherUserId: string | null;
  status: string;
  proxyGrantId: string | null;
}

const STAFF_COVER_SLOT_FIELDS = `
  id leaveApplicationId groupType classId sectionId subjectId subjectGroupId routineSubject
  absentTeacherUserId dateKey periodNumber
  proposedCoverTeacherId finalCoverTeacherUserId status proxyGrantId
`;

export const STAFF_COVER_SLOTS_QUERY = gql<
  { staffCoverSlots: StaffCoverSlotT[] },
  { leaveApplicationId: string }
>`
  query StaffCoverSlots($leaveApplicationId: String!) {
    staffCoverSlots(leaveApplicationId: $leaveApplicationId) { ${STAFF_COVER_SLOT_FIELDS} }
  }
`;

export const PROPOSE_STAFF_COVER = gql<
  { proposeStaffCover: StaffCoverSlotT },
  { slotId: string; coverTeacherUserId: string }
>`
  mutation ProposeStaffCover($slotId: String!, $coverTeacherUserId: String!) {
    proposeStaffCover(slotId: $slotId, coverTeacherUserId: $coverTeacherUserId) { ${STAFF_COVER_SLOT_FIELDS} }
  }
`;

/** overrideCoverTeacherUserId (PXG-1, D-#268) is optional — omitted, behavior is
 *  unchanged; supplied, mints for the override teacher (proposed slot) or
 *  direct-assigns (needs_cover slot, no proposal required). */
export const DECIDE_STAFF_COVER_SLOT = gql<
  { decideStaffCoverSlot: StaffCoverSlotT },
  { slotId: string; approve: boolean; overrideCoverTeacherUserId?: string | null }
>`
  mutation DecideStaffCoverSlot($slotId: String!, $approve: Boolean!, $overrideCoverTeacherUserId: String) {
    decideStaffCoverSlot(slotId: $slotId, approve: $approve, overrideCoverTeacherUserId: $overrideCoverTeacherUserId) { ${STAFF_COVER_SLOT_FIELDS} }
  }
`;

export interface NeedsCoverRowT {
  slotId: string;
  leaveApplicationId: string;
  groupType: string;
  absentTeacherUserId: string | null;
  absentTeacherName: string | null;
  classId: string | null;
  className: string | null;
  sectionId: string | null;
  sectionName: string | null;
  subjectId: string | null;
  subjectName: string | null;
  subjectGroupId: string | null;
  subjectGroupName: string | null;
  routineSubject: string | null;
  dateKey: string;
  periodNumber: number;
}

/** Cross-leave needs-cover inbox (PXG-1, D-#268) — every uncovered class meeting
 *  across every approved leave overlapping [from, to]. */
export const NEEDS_COVER_SLOTS_QUERY = gql<
  { needsCoverSlots: NeedsCoverRowT[] },
  { from: string; to: string }
>`
  query NeedsCoverSlots($from: String!, $to: String!) {
    needsCoverSlots(from: $from, to: $to) {
      slotId leaveApplicationId groupType absentTeacherUserId absentTeacherName
      classId className sectionId sectionName subjectId subjectName
      subjectGroupId subjectGroupName routineSubject dateKey periodNumber
    }
  }
`;

// --- Admin leave surface (leave:manage) --------------------------------------

export const STAFF_LEAVE_APPLICATIONS_QUERY = gql<
  { staffLeaveApplications: StaffLeaveT[] },
  { status?: string | null; fromKey?: string | null; toKey?: string | null }
>`
  query StaffLeaveApplications($status: String, $fromKey: String, $toKey: String) {
    staffLeaveApplications(status: $status, fromKey: $fromKey, toKey: $toKey) { ${STAFF_LEAVE_FIELDS} }
  }
`;

// D-#761: the paged list LeaveAdminScreen reads; the query above stays for released bundles.
export const STAFF_LEAVE_APPLICATIONS_PAGE_QUERY = gql<
  { staffLeaveApplicationsPage: { rows: StaffLeaveT[]; total: number; page: number; pageSize: number } },
  { status?: string | null; fromKey?: string | null; toKey?: string | null; page: number; pageSize: number }
>`
  query StaffLeaveApplicationsPage($status: String, $fromKey: String, $toKey: String, $page: Int, $pageSize: Int) {
    staffLeaveApplicationsPage(status: $status, fromKey: $fromKey, toKey: $toKey, page: $page, pageSize: $pageSize) {
      rows { ${STAFF_LEAVE_FIELDS} }
      total
      page
      pageSize
    }
  }
`;

export const UPSERT_STAFF_LEAVE_ENTITLEMENT = gql<
  { upsertStaffLeaveEntitlement: StaffLeaveBalanceT },
  { staffProfileId: string; academicYearId: string; leaveType: string; allowanceDays: number; carriedOverDays?: number | null; note?: string | null }
>`
  mutation UpsertStaffLeaveEntitlement($staffProfileId: String!, $academicYearId: String!, $leaveType: String!, $allowanceDays: Int!, $carriedOverDays: Int, $note: String) {
    upsertStaffLeaveEntitlement(staffProfileId: $staffProfileId, academicYearId: $academicYearId, leaveType: $leaveType, allowanceDays: $allowanceDays, carriedOverDays: $carriedOverDays, note: $note) {
      ${STAFF_LEAVE_BALANCE_FIELDS}
    }
  }
`;

export const STAFF_LEAVE_BALANCES_QUERY = gql<
  { staffLeaveBalances: StaffLeaveBalanceT[] },
  { staffProfileId: string; academicYearId: string }
>`
  query StaffLeaveBalances($staffProfileId: String!, $academicYearId: String!) {
    staffLeaveBalances(staffProfileId: $staffProfileId, academicYearId: $academicYearId) { ${STAFF_LEAVE_BALANCE_FIELDS} }
  }
`;

// --- Own employment record (read-only self-view; prd-hr H5.5 own-row) --------

export interface ConductRecordT {
  id: string;
  staffProfileId: string;
  stage: string;
  status: string;
  grossMisconduct: boolean;
  issue: string;
  category: string | null;
  evidence: string | null;
  hearingNote: string | null;
  hearingHeldAt: string | null;
  liveUntil: string | null;
  outcome: string | null;
  finalizedAt: string | null;
  createdAt: string;
}

const CONDUCT_RECORD_FIELDS = `
  id staffProfileId stage status grossMisconduct issue category evidence
  hearingNote hearingHeldAt liveUntil outcome finalizedAt createdAt
`;

export const MY_CONDUCT_RECORDS_QUERY = gql<{ myConductRecords: ConductRecordT[] }, NoVars>`
  query MyConductRecords {
    myConductRecords { ${CONDUCT_RECORD_FIELDS} }
  }
`;

export interface AppraisalT {
  id: string;
  staffProfileId: string;
  academicYearId: string;
  status: string;
  goals: string[];
  developmentNeeds: string[];
  overallOutcome: string | null;
  outcomeNote: string | null;
  signedOffAt: string | null;
  createdAt: string;
}

const APPRAISAL_FIELDS = `
  id staffProfileId academicYearId status goals developmentNeeds
  overallOutcome outcomeNote signedOffAt createdAt
`;

export const MY_APPRAISALS_QUERY = gql<{ myAppraisals: AppraisalT[] }, NoVars>`
  query MyAppraisals {
    myAppraisals { ${APPRAISAL_FIELDS} }
  }
`;

export interface GrievanceT {
  id: string;
  raisedByStaffProfileId: string;
  subject: string;
  detail: string;
  status: string;
  resolutionNote: string | null;
  handledAt: string | null;
  createdAt: string;
}

const GRIEVANCE_FIELDS = `
  id raisedByStaffProfileId subject detail status resolutionNote handledAt createdAt
`;

export const MY_GRIEVANCES_QUERY = gql<{ myGrievances: GrievanceT[] }, NoVars>`
  query MyGrievances {
    myGrievances { ${GRIEVANCE_FIELDS} }
  }
`;

export const RAISE_GRIEVANCE = gql<
  { raiseGrievance: GrievanceT },
  { subject: string; detail: string }
>`
  mutation RaiseGrievance($subject: String!, $detail: String!) {
    raiseGrievance(subject: $subject, detail: $detail) { ${GRIEVANCE_FIELDS} }
  }
`;

export interface DevelopmentLogT {
  id: string;
  staffProfileId: string;
  activity: string;
  dateKey: string;
  outcome: string | null;
  sourceAppraisalId: string | null;
  createdAt: string;
}

const DEVELOPMENT_LOG_FIELDS = `
  id staffProfileId activity dateKey outcome sourceAppraisalId createdAt
`;

export const MY_DEVELOPMENT_LOG_QUERY = gql<{ myDevelopmentLog: DevelopmentLogT[] }, NoVars>`
  query MyDevelopmentLog {
    myDevelopmentLog { ${DEVELOPMENT_LOG_FIELDS} }
  }
`;

export interface ObservationT {
  id: string;
  staffProfileId: string;
  observerId: string;
  dateKey: string;
  classId: string | null;
  subjectId: string | null;
  notes: string;
  followUp: string | null;
  createdAt: string;
}

const OBSERVATION_FIELDS = `
  id staffProfileId observerId dateKey classId subjectId notes followUp createdAt
`;

export const MY_OBSERVATIONS_QUERY = gql<{ myObservations: ObservationT[] }, NoVars>`
  query MyObservations {
    myObservations { ${OBSERVATION_FIELDS} }
  }
`;

// D-#761: paged; the query above stays for released bundles.
export const MY_OBSERVATIONS_PAGE_QUERY = gql<
  { myObservationsPage: { rows: ObservationT[]; total: number; page: number; pageSize: number } },
  { page: number; pageSize: number }
>`
  query MyObservationsPage($page: Int, $pageSize: Int) {
    myObservationsPage(page: $page, pageSize: $pageSize) {
      rows { ${OBSERVATION_FIELDS} }
      total
      page
      pageSize
    }
  }
`;

// ===========================================================================
// HR app surfaces — Payroll (PR-2; prd-hr §4, H4, D-#26/#27/#109/#110)
// payroll:manage prepares/reads; payroll:approve (PRINCIPAL only) locks +
// issues/settles advances. APP-ONLY; consumes existing resolvers.
// ===========================================================================

export interface StaffPayT {
  id: string;
  monthlySalary: number | null;
  paymentMethod: string | null;
}

/** One recorded salary change (D-#587). */
export interface StaffPayChangeT {
  id: string;
  effectiveFrom: string;
  monthlySalary: number;
  previousSalary: number | null;
  note: string | null;
}

export const STAFF_PAY_HISTORY_QUERY = gql<
  { staffPayHistory: StaffPayChangeT[] },
  { staffProfileId: string }
>`
  query StaffPayHistory($staffProfileId: String!) {
    staffPayHistory(staffProfileId: $staffProfileId) {
      id effectiveFrom monthlySalary previousSalary note
    }
  }
`;

export const SET_STAFF_PAY = gql<
  { setStaffPay: StaffPayT },
  {
    staffProfileId: string;
    monthlySalary?: number | null;
    paymentMethod?: string | null;
    /** YYYY-MM — the month the new figure takes effect (D-#587). */
    effectiveFrom?: string | null;
    payChangeNote?: string | null;
  }
>`
  mutation SetStaffPay(
    $staffProfileId: String!
    $monthlySalary: Float
    $paymentMethod: String
    $effectiveFrom: String
    $payChangeNote: String
  ) {
    setStaffPay(
      staffProfileId: $staffProfileId
      monthlySalary: $monthlySalary
      paymentMethod: $paymentMethod
      effectiveFrom: $effectiveFrom
      payChangeNote: $payChangeNote
    ) {
      id monthlySalary paymentMethod
    }
  }
`;

export interface PayrollRunT {
  id: string;
  monthKey: string;
  status: string;
  workingDays: number;
  preparedAt: string;
  approvedAt: string | null;
  note: string | null;
  /** D-#904 — reopened after locking: how often, and the last reason. */
  reopenCount: number;
  lastReopenedAt: string | null;
  lastReopenReason: string | null;
}

const PAYROLL_RUN_FIELDS = `id monthKey status workingDays preparedAt approvedAt note reopenCount lastReopenedAt lastReopenReason`;

export const PAYROLL_RUNS_QUERY = gql<{ payrollRuns: PayrollRunT[] }, NoVars>`
  query PayrollRuns {
    payrollRuns { ${PAYROLL_RUN_FIELDS} }
  }
`;

/** One manual line on a payslip — an addition (arrears, bonus) or a deduction. */
export interface PayLineInputT {
  type: string;
  amount: number;
  note?: string | null;
}

/** Per-staff overrides for ONE run (D-#585). The server has taken these since HR-3. */
export interface StaffPayrollAdjustmentInputT {
  staffProfileId: string;
  payableDays?: number | null;
  latenessDeduction?: number | null;
  manualDeductions?: PayLineInputT[];
  manualAdditions?: PayLineInputT[];
  /** Days of a negative leave balance settled by agreement this month (D-#617). */
  leaveRecoveryDays?: number | null;
  leaveRecoveryNote?: string | null;
  /** Days of held probation leave charged to this month's pay, by choice (D-#898). */
  probationChargeDays?: number | null;
  probationChargeNote?: string | null;
  /** D-#908 — per-person lateness: days, and "salary" | "leave". */
  latenessChargeDays?: number | null;
  latenessChargeTo?: string | null;
  /** Recover the outstanding advance in this run (D-#622) — a one-off only when true. */
  recoverAdvance?: boolean | null;
}

/** Someone a run could charge for leave (D-#898); `days` is the most that may be charged. */
export interface LeaveChargeCandidateT {
  staffProfileId: string;
  name: string;
  kind: "probation" | "overdrawn";
  days: number;
}

/** Someone with chargeable late days this month (D-#908). */
export interface LatenessChargeCandidateT {
  staffProfileId: string;
  name: string;
  lateCount: number;
  lateDateKeys: string[];
  days: number;
}

export const LATENESS_CHARGE_CANDIDATES = gql<
  { latenessChargeCandidates: { ruleOn: boolean; lateDaysPerCharge: number; rows: LatenessChargeCandidateT[] } },
  { monthKey: string }
>`
  query LatenessChargeCandidates($monthKey: String!) {
    latenessChargeCandidates(monthKey: $monthKey) {
      ruleOn
      lateDaysPerCharge
      rows { staffProfileId name lateCount lateDateKeys days }
    }
  }
`;

export const LEAVE_CHARGE_CANDIDATES = gql<
  { leaveChargeCandidates: LeaveChargeCandidateT[] },
  { monthKey: string }
>`
  query LeaveChargeCandidates($monthKey: String!) {
    leaveChargeCandidates(monthKey: $monthKey) {
      staffProfileId
      name
      kind
      days
    }
  }
`;

export const PREPARE_PAYROLL_RUN = gql<
  { preparePayrollRun: PayrollRunT },
  {
    monthKey: string;
    workingDays: number;
    note?: string | null;
    adjustments?: StaffPayrollAdjustmentInputT[];
  }
>`
  mutation PreparePayrollRun(
    $monthKey: String!
    $workingDays: Int!
    $note: String
    $adjustments: [StaffPayrollAdjustmentInput!]
  ) {
    preparePayrollRun(
      monthKey: $monthKey
      workingDays: $workingDays
      note: $note
      adjustments: $adjustments
    ) { ${PAYROLL_RUN_FIELDS} }
  }
`;

export const APPROVE_PAYROLL_RUN = gql<{ approvePayrollRun: PayrollRunT }, { runId: string }>`
  mutation ApprovePayrollRun($runId: String!) {
    approvePayrollRun(runId: $runId) { ${PAYROLL_RUN_FIELDS} }
  }
`;

/** D-#904 — reopen a LOCKED run to correct it (Principal; a reason is required). */
export const REOPEN_PAYROLL_RUN = gql<{ reopenPayrollRun: PayrollRunT }, { runId: string; reason: string }>`
  mutation ReopenPayrollRun($runId: String!, $reason: String!) {
    reopenPayrollRun(runId: $runId, reason: $reason) { ${PAYROLL_RUN_FIELDS} }
  }
`;

export const CANCEL_PAYROLL_RUN = gql<{ cancelPayrollRun: PayrollRunT }, { runId: string }>`
  mutation CancelPayrollRun($runId: String!) {
    cancelPayrollRun(runId: $runId) { ${PAYROLL_RUN_FIELDS} }
  }
`;

export interface PayLineT {
  type: string;
  amount: number;
  days: number | null;
  note: string | null;
}

export interface PayslipT {
  id: string;
  payrollRunId: string;
  staffProfileId: string;
  monthKey: string;
  snapshotName: string;
  category: string;
  paymentMethod: string | null;
  grossSalary: number;
  dayRate: number;
  unpaidLeaveDays: number;
  deductions: PayLineT[];
  additions: PayLineT[];
  totalDeductions: number;
  totalAdditions: number;
  netPay: number;
  advanceRepaid: number;
  /** Days paid when the month was pro-rated (mid-month joiner/leaver, D-#711); null = full month. */
  payableDays: number | null;
  /** The leaver's last payslip — it carries the exit dues and is the final settlement. */
  isExitPayslip: boolean;
}

export const PAYSLIPS_FOR_RUN_QUERY = gql<{ payslipsForRun: PayslipT[] }, { runId: string }>`
  query PayslipsForRun($runId: String!) {
    payslipsForRun(runId: $runId) {
      id payrollRunId staffProfileId monthKey snapshotName category paymentMethod
      grossSalary dayRate unpaidLeaveDays
      deductions { type amount days note }
      additions { type amount days note }
      totalDeductions totalAdditions netPay advanceRepaid payableDays isExitPayslip
    }
  }
`;

export interface PaymentExportRowT {
  staffProfileId: string;
  name: string;
  paymentMethod: string;
  account: string | null;
  accountName: string | null;
  bankName: string | null;
  bankBranch: string | null;
  netPay: number;
  /** Non-null = cannot be paid, and why (D-#579). Never silently dropped. */
  blockedReason: string | null;
}

/** One line on a bank advice sheet (D-#683). */
export interface AdviceRowT {
  staffProfileId: string;
  name: string;
  accountName: string | null;
  account: string | null;
  bankName: string | null;
  bankBranch: string | null;
  routingNo: string | null;
  amount: number;
  blockedReason: string | null;
}

export interface AdviceGroupT {
  channel: string;
  rows: AdviceRowT[];
  blocked: AdviceRowT[];
  total: number;
}

export interface PaymentAdviceT {
  monthKey: string;
  paymentInfo: string;
  letterDate: string;
  ready: boolean;
  missing: string[];
  groups: AdviceGroupT[];
}

const ADVICE_ROW_FIELDS = `staffProfileId name accountName account bankName bankBranch routingNo amount blockedReason`;

export const PAYMENT_ADVICE_QUERY = gql<
  { paymentAdvice: PaymentAdviceT },
  { runId: string }
>`
  query PaymentAdvice($runId: String!) {
    paymentAdvice(runId: $runId) {
      monthKey paymentInfo letterDate ready missing
      groups {
        channel total
        rows { ${ADVICE_ROW_FIELDS} }
        blocked { ${ADVICE_ROW_FIELDS} }
      }
    }
  }
`;

export const PAYROLL_PAYMENT_EXPORT_QUERY = gql<
  { payrollPaymentExport: PaymentExportRowT[] },
  { runId: string }
>`
  query PayrollPaymentExport($runId: String!) {
    payrollPaymentExport(runId: $runId) {
      staffProfileId name paymentMethod account accountName bankName bankBranch netPay blockedReason
    }
  }
`;

export interface AdvanceLoanT {
  id: string;
  staffProfileId: string;
  principal: number;
  balance: number;
  recoveryMode: string;
  installmentAmount: number | null;
  status: string;
  issueDate: string;
  note: string | null;
}

const ADVANCE_FIELDS = `id staffProfileId principal balance recoveryMode installmentAmount status issueDate note`;

export const STAFF_ADVANCES_QUERY = gql<{ staffAdvances: AdvanceLoanT[] }, { staffProfileId: string }>`
  query StaffAdvances($staffProfileId: String!) {
    staffAdvances(staffProfileId: $staffProfileId) { ${ADVANCE_FIELDS} }
  }
`;

export const ISSUE_STAFF_ADVANCE = gql<
  { issueStaffAdvance: AdvanceLoanT },
  { staffProfileId: string; principal: number; issueDate: string; recoveryMode: string; installmentAmount?: number | null; note?: string | null }
>`
  mutation IssueStaffAdvance($staffProfileId: String!, $principal: Float!, $issueDate: String!, $recoveryMode: String!, $installmentAmount: Float, $note: String) {
    issueStaffAdvance(staffProfileId: $staffProfileId, principal: $principal, issueDate: $issueDate, recoveryMode: $recoveryMode, installmentAmount: $installmentAmount, note: $note) {
      ${ADVANCE_FIELDS}
    }
  }
`;

export const SETTLE_STAFF_ADVANCE = gql<
  { settleStaffAdvance: AdvanceLoanT },
  { advanceId: string; writeOff?: boolean | null }
>`
  mutation SettleStaffAdvance($advanceId: String!, $writeOff: Boolean) {
    settleStaffAdvance(advanceId: $advanceId, writeOff: $writeOff) { ${ADVANCE_FIELDS} }
  }
`;

// ===========================================================================
// HR app surfaces — Performance / conduct / development (PR-3; prd-hr §5, H5)
// performance:manage (P/O) reads+manages all; performance:signoff (PRINCIPAL)
// signs off appraisals + finalizes conduct. Reuses the ObservationT/AppraisalT/
// ConductRecordT/GrievanceT/DevelopmentLogT types + field fragments from PR-1.
// APP-ONLY; consumes existing resolvers.
// ===========================================================================

// --- Observations ---
export const STAFF_OBSERVATIONS_QUERY = gql<{ staffObservations: ObservationT[] }, { staffProfileId: string }>`
  query StaffObservations($staffProfileId: String!) {
    staffObservations(staffProfileId: $staffProfileId) { ${OBSERVATION_FIELDS} }
  }
`;

// D-#761: paged; the query above stays for released bundles.
export const STAFF_OBSERVATIONS_PAGE_QUERY = gql<
  { staffObservationsPage: { rows: ObservationT[]; total: number; page: number; pageSize: number } },
  { staffProfileId: string; page: number; pageSize: number }
>`
  query StaffObservationsPage($staffProfileId: String!, $page: Int, $pageSize: Int) {
    staffObservationsPage(staffProfileId: $staffProfileId, page: $page, pageSize: $pageSize) {
      rows { ${OBSERVATION_FIELDS} }
      total
      page
      pageSize
    }
  }
`;

export const SUBMIT_OBSERVATION = gql<
  { submitObservation: ObservationT },
  { staffProfileId: string; dateKey: string; notes: string; classId?: string | null; subjectId?: string | null; followUp?: string | null }
>`
  mutation SubmitObservation($staffProfileId: String!, $dateKey: String!, $notes: String!, $classId: String, $subjectId: String, $followUp: String) {
    submitObservation(staffProfileId: $staffProfileId, dateKey: $dateKey, notes: $notes, classId: $classId, subjectId: $subjectId, followUp: $followUp) {
      ${OBSERVATION_FIELDS}
    }
  }
`;

// --- Appraisals ---
export const STAFF_APPRAISALS_QUERY = gql<{ staffAppraisals: AppraisalT[] }, { staffProfileId: string }>`
  query StaffAppraisals($staffProfileId: String!) {
    staffAppraisals(staffProfileId: $staffProfileId) { ${APPRAISAL_FIELDS} }
  }
`;

export const UPSERT_APPRAISAL = gql<
  { upsertAppraisal: AppraisalT },
  { staffProfileId: string; academicYearId: string; goals?: string[] | null; developmentNeeds?: string[] | null }
>`
  mutation UpsertAppraisal($staffProfileId: String!, $academicYearId: String!, $goals: [String!], $developmentNeeds: [String!]) {
    upsertAppraisal(staffProfileId: $staffProfileId, academicYearId: $academicYearId, goals: $goals, developmentNeeds: $developmentNeeds) {
      ${APPRAISAL_FIELDS}
    }
  }
`;

export const SIGN_OFF_APPRAISAL = gql<
  { signOffAppraisal: AppraisalT },
  { appraisalId: string; outcome: string; outcomeNote?: string | null }
>`
  mutation SignOffAppraisal($appraisalId: String!, $outcome: String!, $outcomeNote: String) {
    signOffAppraisal(appraisalId: $appraisalId, outcome: $outcome, outcomeNote: $outcomeNote) { ${APPRAISAL_FIELDS} }
  }
`;

// --- Conduct ladder ---
export const STAFF_CONDUCT_RECORDS_QUERY = gql<{ staffConductRecords: ConductRecordT[] }, { staffProfileId: string }>`
  query StaffConductRecords($staffProfileId: String!) {
    staffConductRecords(staffProfileId: $staffProfileId) { ${CONDUCT_RECORD_FIELDS} }
  }
`;

export const RECORD_CONDUCT_STEP = gql<
  { recordConductStep: ConductRecordT },
  { staffProfileId: string; stage: string; issue: string; category?: string | null; evidence?: string | null; grossMisconduct?: boolean | null }
>`
  mutation RecordConductStep($staffProfileId: String!, $stage: String!, $issue: String!, $category: String, $evidence: String, $grossMisconduct: Boolean) {
    recordConductStep(staffProfileId: $staffProfileId, stage: $stage, issue: $issue, category: $category, evidence: $evidence, grossMisconduct: $grossMisconduct) {
      ${CONDUCT_RECORD_FIELDS}
    }
  }
`;

export const RECORD_CONDUCT_HEARING = gql<
  { recordConductHearing: ConductRecordT },
  { recordId: string; hearingNote: string }
>`
  mutation RecordConductHearing($recordId: String!, $hearingNote: String!) {
    recordConductHearing(recordId: $recordId, hearingNote: $hearingNote) { ${CONDUCT_RECORD_FIELDS} }
  }
`;

export const FINALIZE_CONDUCT_STEP = gql<
  { finalizeConductStep: ConductRecordT },
  { recordId: string; liveUntilKey?: string | null; outcome?: string | null }
>`
  mutation FinalizeConductStep($recordId: String!, $liveUntilKey: String, $outcome: String) {
    finalizeConductStep(recordId: $recordId, liveUntilKey: $liveUntilKey, outcome: $outcome) { ${CONDUCT_RECORD_FIELDS} }
  }
`;

// --- Grievances (admin inbox) ---
export const GRIEVANCES_QUERY = gql<{ grievances: GrievanceT[] }, { status?: string | null }>`
  query Grievances($status: String) {
    grievances(status: $status) { ${GRIEVANCE_FIELDS} }
  }
`;

export const UPDATE_GRIEVANCE = gql<
  { updateGrievance: GrievanceT },
  { grievanceId: string; status: string; resolutionNote?: string | null }
>`
  mutation UpdateGrievance($grievanceId: String!, $status: String!, $resolutionNote: String) {
    updateGrievance(grievanceId: $grievanceId, status: $status, resolutionNote: $resolutionNote) { ${GRIEVANCE_FIELDS} }
  }
`;

// --- Development (CPD) ---
export const STAFF_DEVELOPMENT_LOG_QUERY = gql<{ staffDevelopmentLog: DevelopmentLogT[] }, { staffProfileId: string }>`
  query StaffDevelopmentLog($staffProfileId: String!) {
    staffDevelopmentLog(staffProfileId: $staffProfileId) { ${DEVELOPMENT_LOG_FIELDS} }
  }
`;

export const ADD_DEVELOPMENT_LOG = gql<
  { addDevelopmentLog: DevelopmentLogT },
  { staffProfileId: string; activity: string; dateKey?: string | null; outcome?: string | null }
>`
  mutation AddDevelopmentLog($staffProfileId: String!, $activity: String!, $dateKey: String, $outcome: String) {
    addDevelopmentLog(staffProfileId: $staffProfileId, activity: $activity, dateKey: $dateKey, outcome: $outcome) { ${DEVELOPMENT_LOG_FIELDS} }
  }
`;

// ===========================================================================
// HR app surfaces — Offboarding (PR-4; prd-hr §6, H6, D-#29/#117)
// staff:manage = initiate / clearance / access revoke / exit interview / cert /
// cancel; payroll:manage = compute settlement; payroll:approve (PRINCIPAL) =
// release. APP-ONLY; consumes existing resolvers.
// ===========================================================================

export interface ClearanceItemT {
  key: string;
  label: string;
  status: string;
  note: string | null;
  updatedAt: string | null;
}

export interface SettlementLineT {
  type: string;
  amount: number;
  days: number | null;
  note: string | null;
}

export interface FinalSettlementT {
  workingDays: number;
  payableDays: number | null;
  dayRate: number;
  grossSalary: number;
  leaveEncashmentDays: number;
  deductions: SettlementLineT[];
  additions: SettlementLineT[];
  totalDeductions: number;
  totalAdditions: number;
  netPay: number;
  advanceRecovered: number;
  held: boolean;
  computedAt: string;
  releasedAt: string | null;
  /** The payroll month that paid this as the leaver's last payslip (D-#711). */
  paidInMonthKey: string | null;
}

export interface OffboardingCaseT {
  id: string;
  staffProfileId: string;
  trigger: string;
  status: string;
  noticeDateKey: string | null;
  lastWorkingDayKey: string;
  clearanceItems: ClearanceItemT[];
  accessRevoked: boolean;
  accessRevokedAt: string | null;
  grantsRevokedCount: number | null;
  loginDisabled: boolean | null;
  settlement: FinalSettlementT | null;
  exitInterviewReason: string | null;
  exitInterviewFeedback: string | null;
  serviceCertificateIssuedAt: string | null;
  createdAt: string;
}

const OFFBOARDING_CASE_FIELDS = `
  id staffProfileId trigger status noticeDateKey lastWorkingDayKey
  clearanceItems { key label status note updatedAt }
  accessRevoked accessRevokedAt grantsRevokedCount loginDisabled
  settlement {
    workingDays payableDays dayRate grossSalary leaveEncashmentDays
    deductions { type amount days note }
    additions { type amount days note }
    totalDeductions totalAdditions netPay advanceRecovered held computedAt releasedAt paidInMonthKey
  }
  exitInterviewReason exitInterviewFeedback serviceCertificateIssuedAt createdAt
`;

export const OFFBOARDING_CASES_QUERY = gql<{ offboardingCases: OffboardingCaseT[] }, { status?: string | null }>`
  query OffboardingCases($status: String) {
    offboardingCases(status: $status) { ${OFFBOARDING_CASE_FIELDS} }
  }
`;

export const OFFBOARDING_CASE_QUERY = gql<{ offboardingCase: OffboardingCaseT | null }, { caseId: string }>`
  query OffboardingCase($caseId: String!) {
    offboardingCase(caseId: $caseId) { ${OFFBOARDING_CASE_FIELDS} }
  }
`;

export const INITIATE_OFFBOARDING = gql<
  { initiateOffboarding: OffboardingCaseT },
  { staffProfileId: string; trigger: string; lastWorkingDayKey: string; noticeDateKey?: string | null }
>`
  mutation InitiateOffboarding($staffProfileId: String!, $trigger: String!, $lastWorkingDayKey: String!, $noticeDateKey: String) {
    initiateOffboarding(staffProfileId: $staffProfileId, trigger: $trigger, lastWorkingDayKey: $lastWorkingDayKey, noticeDateKey: $noticeDateKey) {
      ${OFFBOARDING_CASE_FIELDS}
    }
  }
`;

export const ADD_OFFBOARDING_CLEARANCE_ITEM = gql<
  { addOffboardingClearanceItem: OffboardingCaseT },
  { caseId: string; key: string; label: string }
>`
  mutation AddOffboardingClearanceItem($caseId: String!, $key: String!, $label: String!) {
    addOffboardingClearanceItem(caseId: $caseId, key: $key, label: $label) { ${OFFBOARDING_CASE_FIELDS} }
  }
`;

export const UPDATE_OFFBOARDING_CLEARANCE_ITEM = gql<
  { updateOffboardingClearanceItem: OffboardingCaseT },
  { caseId: string; key: string; status: string; note?: string | null }
>`
  mutation UpdateOffboardingClearanceItem($caseId: String!, $key: String!, $status: String!, $note: String) {
    updateOffboardingClearanceItem(caseId: $caseId, key: $key, status: $status, note: $note) { ${OFFBOARDING_CASE_FIELDS} }
  }
`;

export const REVOKE_OFFBOARDING_ACCESS = gql<{ revokeOffboardingAccess: OffboardingCaseT }, { caseId: string }>`
  mutation RevokeOffboardingAccess($caseId: String!) {
    revokeOffboardingAccess(caseId: $caseId) { ${OFFBOARDING_CASE_FIELDS} }
  }
`;

export const COMPUTE_FINAL_SETTLEMENT = gql<
  { computeFinalSettlement: OffboardingCaseT },
  { caseId: string; workingDays: number; academicYearId?: string | null; payableDays?: number | null; arrearsAmount?: number | null; arrearsNote?: string | null }
>`
  mutation ComputeFinalSettlement($caseId: String!, $workingDays: Int!, $academicYearId: String, $payableDays: Int, $arrearsAmount: Int, $arrearsNote: String) {
    computeFinalSettlement(caseId: $caseId, workingDays: $workingDays, academicYearId: $academicYearId, payableDays: $payableDays, arrearsAmount: $arrearsAmount, arrearsNote: $arrearsNote) {
      ${OFFBOARDING_CASE_FIELDS}
    }
  }
`;

export const RELEASE_FINAL_SETTLEMENT = gql<{ releaseFinalSettlement: OffboardingCaseT }, { caseId: string }>`
  mutation ReleaseFinalSettlement($caseId: String!) {
    releaseFinalSettlement(caseId: $caseId) { ${OFFBOARDING_CASE_FIELDS} }
  }
`;

export const RECORD_EXIT_INTERVIEW = gql<
  { recordExitInterview: OffboardingCaseT },
  { caseId: string; reason?: string | null; feedback?: string | null }
>`
  mutation RecordExitInterview($caseId: String!, $reason: String, $feedback: String) {
    recordExitInterview(caseId: $caseId, reason: $reason, feedback: $feedback) { ${OFFBOARDING_CASE_FIELDS} }
  }
`;

export const ISSUE_SERVICE_CERTIFICATE = gql<{ issueServiceCertificate: OffboardingCaseT }, { caseId: string }>`
  mutation IssueServiceCertificate($caseId: String!) {
    issueServiceCertificate(caseId: $caseId) { ${OFFBOARDING_CASE_FIELDS} }
  }
`;

export const CANCEL_OFFBOARDING = gql<{ cancelOffboarding: OffboardingCaseT }, { caseId: string }>`
  mutation CancelOffboarding($caseId: String!) {
    cancelOffboarding(caseId: $caseId) { ${OFFBOARDING_CASE_FIELDS} }
  }
`;

// ===========================================================================
// Message templates (MT-1..MT-3, D-#128–#131) — Principal-only (template:manage)
// ===========================================================================

export interface MessageTemplateRow {
  key: string;
  group: string;
  labelBn: string;
  placeholders: string[];
  bnBody: string;
  enBody: string | null;
  langMode: string;
  isDefault: boolean;
  defaultBnBody: string;
  defaultEnBody: string | null;
  defaultLangMode: string;
  updatedAt: string | null;
  updatedBy: string | null;
}

const MESSAGE_TEMPLATE_FIELDS = `
  key group labelBn placeholders bnBody enBody langMode isDefault
  defaultBnBody defaultEnBody defaultLangMode updatedAt updatedBy
`;

export const MESSAGE_TEMPLATES_QUERY = gql<{ messageTemplates: MessageTemplateRow[] }, NoVars>`
  query MessageTemplates {
    messageTemplates { ${MESSAGE_TEMPLATE_FIELDS} }
  }
`;

export const MESSAGE_TEMPLATE_QUERY = gql<
  { messageTemplate: MessageTemplateRow | null },
  { key: string }
>`
  query MessageTemplate($key: String!) {
    messageTemplate(key: $key) { ${MESSAGE_TEMPLATE_FIELDS} }
  }
`;

export interface MessageTemplateHistoryRow {
  at: string;
  actorId: string | null;
  action: string;
  priorBnBody: string | null;
  priorEnBody: string | null;
  priorLangMode: string | null;
  wasDefault: boolean;
}

export const MESSAGE_TEMPLATE_HISTORY_QUERY = gql<
  { messageTemplateHistory: MessageTemplateHistoryRow[] },
  { key: string }
>`
  query MessageTemplateHistory($key: String!) {
    messageTemplateHistory(key: $key) {
      at actorId action priorBnBody priorEnBody priorLangMode wasDefault
    }
  }
`;

export const EDIT_MESSAGE_TEMPLATE = gql<
  { editMessageTemplate: MessageTemplateRow | null },
  { key: string; bnBody: string; enBody?: string | null; langMode: string }
>`
  mutation EditMessageTemplate($key: String!, $bnBody: String!, $enBody: String, $langMode: String!) {
    editMessageTemplate(key: $key, bnBody: $bnBody, enBody: $enBody, langMode: $langMode) {
      ${MESSAGE_TEMPLATE_FIELDS}
    }
  }
`;

export const RESET_MESSAGE_TEMPLATE = gql<
  { resetMessageTemplate: { key: string; reset: boolean } },
  { key: string }
>`
  mutation ResetMessageTemplate($key: String!) {
    resetMessageTemplate(key: $key) { key reset }
  }
`;

// ===========================================================================
// Vocabulary Tracker (VC-5 app surfaces over the merged VC-1..VC-4 resolvers)
// ===========================================================================

// --- VC-1 word bank --------------------------------------------------------

export interface VocabWordT {
  id: string;
  program: string;
  classLevel: number;
  headword: string;
  banglaMeaning: string;
  active: boolean;
}

const VOCAB_WORD_FIELDS = `id program classLevel headword banglaMeaning active`;

export const VOCAB_WORDS_QUERY = gql<
  { vocabWords: VocabWordT[] },
  { program: string; classLevel: number; includeInactive?: boolean | null }
>`
  query VocabWords($program: String!, $classLevel: Int!, $includeInactive: Boolean) {
    vocabWords(program: $program, classLevel: $classLevel, includeInactive: $includeInactive) { ${VOCAB_WORD_FIELDS} }
  }
`;

export const ADD_VOCAB_WORD = gql<
  { addVocabWord: VocabWordT },
  { program: string; classLevel: number; headword: string; banglaMeaning: string }
>`
  mutation AddVocabWord($program: String!, $classLevel: Int!, $headword: String!, $banglaMeaning: String!) {
    addVocabWord(program: $program, classLevel: $classLevel, headword: $headword, banglaMeaning: $banglaMeaning) { ${VOCAB_WORD_FIELDS} }
  }
`;

export const EDIT_VOCAB_WORD = gql<
  { editVocabWord: VocabWordT },
  { wordId: string; headword?: string | null; banglaMeaning?: string | null }
>`
  mutation EditVocabWord($wordId: String!, $headword: String, $banglaMeaning: String) {
    editVocabWord(wordId: $wordId, headword: $headword, banglaMeaning: $banglaMeaning) { ${VOCAB_WORD_FIELDS} }
  }
`;

export const SET_VOCAB_WORD_ACTIVE = gql<
  { setVocabWordActive: VocabWordT },
  { wordId: string; active: boolean }
>`
  mutation SetVocabWordActive($wordId: String!, $active: Boolean!) {
    setVocabWordActive(wordId: $wordId, active: $active) { ${VOCAB_WORD_FIELDS} }
  }
`;

// --- VC-2 tests + positions + weekly assignment ----------------------------

export interface VocabTestT {
  id: string;
  program: string;
  sectionId: string;
  classLevel: number;
  testDate: string;
  weekOf: string;
  label: string;
  totalMarks: number;
  dictationHalfMissCounts: boolean;
  status: string;
}

const VOCAB_TEST_FIELDS = `id program sectionId classLevel testDate weekOf label totalMarks dictationHalfMissCounts status`;

export const VOCAB_TESTS_QUERY = gql<
  { vocabTests: VocabTestT[] },
  { sectionId?: string | null; program?: string | null; weekOf?: string | null }
>`
  query VocabTests($sectionId: String, $program: String, $weekOf: String) {
    vocabTests(sectionId: $sectionId, program: $program, weekOf: $weekOf) { ${VOCAB_TEST_FIELDS} }
  }
`;

// D-#761: the section's tests, one page at a time (newest first).
export const VOCAB_TESTS_PAGE_QUERY = gql<
  { vocabTestsPage: { rows: VocabTestT[]; total: number; page: number; pageSize: number } },
  { sectionId?: string | null; program?: string | null; weekOf?: string | null; page?: number | null; pageSize?: number | null }
>`
  query VocabTestsPage($sectionId: String, $program: String, $weekOf: String, $page: Int, $pageSize: Int) {
    vocabTestsPage(sectionId: $sectionId, program: $program, weekOf: $weekOf, page: $page, pageSize: $pageSize) {
      rows { ${VOCAB_TEST_FIELDS} }
      total page pageSize
    }
  }
`;

export const VOCAB_TEST_QUERY = gql<{ vocabTest: VocabTestT | null }, { testId: string }>`
  query VocabTest($testId: String!) {
    vocabTest(testId: $testId) { ${VOCAB_TEST_FIELDS} }
  }
`;

export const CREATE_VOCAB_TEST = gql<
  { createVocabTest: VocabTestT },
  { program: string; sectionId: string; classLevel: number; label: string; totalMarks: number; dictationHalfMissCounts?: boolean | null; testDate?: string | null }
>`
  mutation CreateVocabTest($program: String!, $sectionId: String!, $classLevel: Int!, $label: String!, $totalMarks: Int!, $dictationHalfMissCounts: Boolean, $testDate: String) {
    createVocabTest(program: $program, sectionId: $sectionId, classLevel: $classLevel, label: $label, totalMarks: $totalMarks, dictationHalfMissCounts: $dictationHalfMissCounts, testDate: $testDate) { ${VOCAB_TEST_FIELDS} }
  }
`;

export const UPDATE_VOCAB_TEST = gql<
  { updateVocabTest: VocabTestT },
  { testId: string; label?: string | null; totalMarks?: number | null; dictationHalfMissCounts?: boolean | null; testDate?: string | null }
>`
  mutation UpdateVocabTest($testId: String!, $label: String, $totalMarks: Int, $dictationHalfMissCounts: Boolean, $testDate: String) {
    updateVocabTest(testId: $testId, label: $label, totalMarks: $totalMarks, dictationHalfMissCounts: $dictationHalfMissCounts, testDate: $testDate) { ${VOCAB_TEST_FIELDS} }
  }
`;

export interface VocabPositionT {
  id: string;
  testId: string;
  direction: string;
  qNumber: number;
  wordId: string;
}

const VOCAB_POSITION_FIELDS = `id testId direction qNumber wordId`;

export const VOCAB_TEST_POSITIONS_QUERY = gql<
  { vocabTestPositions: VocabPositionT[] },
  { testId: string }
>`
  query VocabTestPositions($testId: String!) {
    vocabTestPositions(testId: $testId) { ${VOCAB_POSITION_FIELDS} }
  }
`;

export interface VocabPositionSelectionIn {
  direction: string;
  wordIds: string[];
}

export const SET_VOCAB_TEST_POSITIONS = gql<
  { setVocabTestPositions: VocabPositionT[] },
  { testId: string; selections: VocabPositionSelectionIn[] }
>`
  mutation SetVocabTestPositions($testId: String!, $selections: [VocabPositionSelectionInput!]!) {
    setVocabTestPositions(testId: $testId, selections: $selections) { ${VOCAB_POSITION_FIELDS} }
  }
`;

export interface VocabAssignmentT {
  id: string;
  sectionId: string;
  program: string;
  weekOf: string;
  assignedTeacherId: string;
  assignedBy: string;
  source: string;
  proxyGrantId: string | null;
  createdAt: string;
}

const VOCAB_ASSIGNMENT_FIELDS = `id sectionId program weekOf assignedTeacherId assignedBy source proxyGrantId createdAt`;

export const ASSIGN_VOCAB_TESTER = gql<
  { assignVocabTester: VocabAssignmentT },
  { sectionId: string; program: string; weekOf: string; teacherId: string }
>`
  mutation AssignVocabTester($sectionId: String!, $program: String!, $weekOf: String!, $teacherId: String!) {
    assignVocabTester(sectionId: $sectionId, program: $program, weekOf: $weekOf, teacherId: $teacherId) { ${VOCAB_ASSIGNMENT_FIELDS} }
  }
`;

export const VOCAB_TESTER_ASSIGNMENT_QUERY = gql<
  { vocabTesterAssignment: VocabAssignmentT | null },
  { sectionId: string; program: string; weekOf: string }
>`
  query VocabTesterAssignment($sectionId: String!, $program: String!, $weekOf: String!) {
    vocabTesterAssignment(sectionId: $sectionId, program: $program, weekOf: $weekOf) { ${VOCAB_ASSIGNMENT_FIELDS} }
  }
`;

export const VOCAB_ASSIGNMENT_HISTORY_QUERY = gql<
  { vocabAssignmentHistory: VocabAssignmentT[] },
  { sectionId: string; program: string }
>`
  query VocabAssignmentHistory($sectionId: String!, $program: String!) {
    vocabAssignmentHistory(sectionId: $sectionId, program: $program) { ${VOCAB_ASSIGNMENT_FIELDS} }
  }
`;

// D-#761: the append-only assignment history, one page at a time.
export const VOCAB_ASSIGNMENT_HISTORY_PAGE_QUERY = gql<
  { vocabAssignmentHistoryPage: { rows: VocabAssignmentT[]; total: number; page: number; pageSize: number } },
  { sectionId: string; program: string; page?: number | null; pageSize?: number | null }
>`
  query VocabAssignmentHistoryPage($sectionId: String!, $program: String!, $page: Int, $pageSize: Int) {
    vocabAssignmentHistoryPage(sectionId: $sectionId, program: $program, page: $page, pageSize: $pageSize) {
      rows { ${VOCAB_ASSIGNMENT_FIELDS} }
      total page pageSize
    }
  }
`;

export const MY_VOCAB_ASSIGNMENTS_QUERY = gql<
  { myVocabAssignments: VocabAssignmentT[] },
  { fromWeek?: string | null }
>`
  query MyVocabAssignments($fromWeek: String) {
    myVocabAssignments(fromWeek: $fromWeek) { ${VOCAB_ASSIGNMENT_FIELDS} }
  }
`;

// D-#761: the caller's weekly tester duty, one page at a time (newest week first).
export const MY_VOCAB_ASSIGNMENTS_PAGE_QUERY = gql<
  { myVocabAssignmentsPage: { rows: VocabAssignmentT[]; total: number; page: number; pageSize: number } },
  { fromWeek?: string | null; page?: number | null; pageSize?: number | null }
>`
  query MyVocabAssignmentsPage($fromWeek: String, $page: Int, $pageSize: Int) {
    myVocabAssignmentsPage(fromWeek: $fromWeek, page: $page, pageSize: $pageSize) {
      rows { ${VOCAB_ASSIGNMENT_FIELDS} }
      total page pageSize
    }
  }
`;

// --- VC-3 marking + derived per-student result -----------------------------

export interface VocabWrongWordT {
  positionId: string;
  wordId: string;
  direction: string;
  headword: string;
  banglaMeaning: string;
  wrongFields: number[];
}

export interface VocabStudentResultT {
  testId: string;
  studentId: string;
  status: string;
  score: number | null;
  totalMarks: number;
  marksLost: number | null;
  wrongCount: number | null;
  wrongWords: VocabWrongWordT[];
}

const VOCAB_RESULT_FIELDS = `
  testId studentId status score totalMarks marksLost wrongCount
  wrongWords { positionId wordId direction headword banglaMeaning wrongFields }
`;

export const VOCAB_TEST_RESULTS_QUERY = gql<
  { vocabTestResults: VocabStudentResultT[] },
  { testId: string }
>`
  query VocabTestResults($testId: String!) {
    vocabTestResults(testId: $testId) { ${VOCAB_RESULT_FIELDS} }
  }
`;

export interface VocabMistakeIn {
  positionId: string;
  wrongFields: number[];
}

export const SUBMIT_VOCAB_STUDENT_RESULT = gql<
  { submitVocabStudentResult: VocabStudentResultT },
  { testId: string; studentId: string; status: string; mistakes?: VocabMistakeIn[] | null }
>`
  mutation SubmitVocabStudentResult($testId: String!, $studentId: String!, $status: String!, $mistakes: [VocabMistakeInput!]) {
    submitVocabStudentResult(testId: $testId, studentId: $studentId, status: $status, mistakes: $mistakes) { ${VOCAB_RESULT_FIELDS} }
  }
`;

// --- VC-4 reports / dashboards / cumulative --------------------------------

export interface VocabTestMetaT {
  testId: string;
  program: string;
  sectionId: string;
  classLevel: number;
  label: string;
  testDate: string;
  totalMarks: number;
  status: string;
}

export interface VocabScoreRollupT {
  presentCount: number;
  absentCount: number;
  totalScore: number;
  totalPossible: number;
  averageScore: number;
  averageTotal: number;
}

export interface VocabMissedWordT {
  wordId: string;
  headword: string;
  banglaMeaning: string;
  missedBy: number;
  missedPct: number;
  flagged: boolean;
  directions: string[];
}

export interface VocabPersistentWordT {
  wordId: string;
  headword: string;
  banglaMeaning: string;
  missCount: number;
  directions: string[];
}

const VOCAB_TEST_META_FIELDS = `testId program sectionId classLevel label testDate totalMarks status`;
const VOCAB_ROLLUP_FIELDS = `presentCount absentCount totalScore totalPossible averageScore averageTotal`;
const VOCAB_MISSED_FIELDS = `wordId headword banglaMeaning missedBy missedPct flagged directions`;
const VOCAB_PERSISTENT_FIELDS = `wordId headword banglaMeaning missCount directions`;

export interface VocabTestReportT {
  test: VocabTestMetaT;
  rollup: VocabScoreRollupT;
  students: VocabStudentResultT[];
  mostMissed: VocabMissedWordT[];
}

export const VOCAB_TEST_REPORT_QUERY = gql<
  { vocabTestReport: VocabTestReportT | null },
  { testId: string; classPersistentPct?: number | null }
>`
  query VocabTestReport($testId: String!, $classPersistentPct: Float) {
    vocabTestReport(testId: $testId, classPersistentPct: $classPersistentPct) {
      test { ${VOCAB_TEST_META_FIELDS} }
      rollup { ${VOCAB_ROLLUP_FIELDS} }
      students { ${VOCAB_RESULT_FIELDS} }
      mostMissed { ${VOCAB_MISSED_FIELDS} }
    }
  }
`;

export interface VocabStudentTestEntryT {
  test: VocabTestMetaT;
  result: VocabStudentResultT;
}

export interface VocabStudentDashboardT {
  studentId: string;
  perTest: VocabStudentTestEntryT[];
  rollup: VocabScoreRollupT;
  persistentWords: VocabPersistentWordT[];
}

export const VOCAB_STUDENT_DASHBOARD_QUERY = gql<
  { vocabStudentDashboard: VocabStudentDashboardT },
  { studentId: string; program?: string | null; persistentMinTests?: number | null }
>`
  query VocabStudentDashboard($studentId: String!, $program: String, $persistentMinTests: Int) {
    vocabStudentDashboard(studentId: $studentId, program: $program, persistentMinTests: $persistentMinTests) {
      studentId
      perTest { test { ${VOCAB_TEST_META_FIELDS} } result { ${VOCAB_RESULT_FIELDS} } }
      rollup { ${VOCAB_ROLLUP_FIELDS} }
      persistentWords { ${VOCAB_PERSISTENT_FIELDS} }
    }
  }
`;

// D-#761: the dashboard WITHOUT perTest (roll-up + persistent words only) — the per-test
// history comes a page at a time from VOCAB_STUDENT_TESTS_PAGE_QUERY.
export const VOCAB_STUDENT_DASHBOARD_SUMMARY_QUERY = gql<
  { vocabStudentDashboard: Omit<VocabStudentDashboardT, "perTest"> },
  { studentId: string; program?: string | null; persistentMinTests?: number | null }
>`
  query VocabStudentDashboardSummary($studentId: String!, $program: String, $persistentMinTests: Int) {
    vocabStudentDashboard(studentId: $studentId, program: $program, persistentMinTests: $persistentMinTests) {
      studentId
      rollup { ${VOCAB_ROLLUP_FIELDS} }
      persistentWords { ${VOCAB_PERSISTENT_FIELDS} }
    }
  }
`;

export const VOCAB_STUDENT_TESTS_PAGE_QUERY = gql<
  { vocabStudentTestsPage: { rows: VocabStudentTestEntryT[]; total: number; page: number; pageSize: number } },
  { studentId: string; program?: string | null; page?: number | null; pageSize?: number | null }
>`
  query VocabStudentTestsPage($studentId: String!, $program: String, $page: Int, $pageSize: Int) {
    vocabStudentTestsPage(studentId: $studentId, program: $program, page: $page, pageSize: $pageSize) {
      rows { test { ${VOCAB_TEST_META_FIELDS} } result { ${VOCAB_RESULT_FIELDS} } }
      total page pageSize
    }
  }
`;

export interface VocabClassTestEntryT {
  test: VocabTestMetaT;
  rollup: VocabScoreRollupT;
}

export interface VocabClassDashboardT {
  sectionId: string;
  program: string | null;
  tests: VocabClassTestEntryT[];
  rollup: VocabScoreRollupT;
  mostMissed: VocabMissedWordT[];
}

export const VOCAB_CLASS_DASHBOARD_QUERY = gql<
  { vocabClassDashboard: VocabClassDashboardT },
  { sectionId: string; program?: string | null; classPersistentPct?: number | null }
>`
  query VocabClassDashboard($sectionId: String!, $program: String, $classPersistentPct: Float) {
    vocabClassDashboard(sectionId: $sectionId, program: $program, classPersistentPct: $classPersistentPct) {
      sectionId program
      tests { test { ${VOCAB_TEST_META_FIELDS} } rollup { ${VOCAB_ROLLUP_FIELDS} } }
      rollup { ${VOCAB_ROLLUP_FIELDS} }
      mostMissed { ${VOCAB_MISSED_FIELDS} }
    }
  }
`;

// D-#761: the class dashboard WITHOUT the per-test rows (roll-up + most-missed only) —
// the rows come a page at a time from VOCAB_CLASS_TESTS_PAGE_QUERY.
export const VOCAB_CLASS_DASHBOARD_SUMMARY_QUERY = gql<
  { vocabClassDashboard: Omit<VocabClassDashboardT, "tests"> },
  { sectionId: string; program?: string | null; classPersistentPct?: number | null }
>`
  query VocabClassDashboardSummary($sectionId: String!, $program: String, $classPersistentPct: Float) {
    vocabClassDashboard(sectionId: $sectionId, program: $program, classPersistentPct: $classPersistentPct) {
      sectionId program
      rollup { ${VOCAB_ROLLUP_FIELDS} }
      mostMissed { ${VOCAB_MISSED_FIELDS} }
    }
  }
`;

export const VOCAB_CLASS_TESTS_PAGE_QUERY = gql<
  { vocabClassTestsPage: { rows: VocabClassTestEntryT[]; total: number; page: number; pageSize: number } },
  { sectionId: string; program?: string | null; page?: number | null; pageSize?: number | null }
>`
  query VocabClassTestsPage($sectionId: String!, $program: String, $page: Int, $pageSize: Int) {
    vocabClassTestsPage(sectionId: $sectionId, program: $program, page: $page, pageSize: $pageSize) {
      rows { test { ${VOCAB_TEST_META_FIELDS} } rollup { ${VOCAB_ROLLUP_FIELDS} } }
      total page pageSize
    }
  }
`;

export interface VocabCumulativeT {
  studentId: string;
  program: string | null;
  mode: string;
  periodLabel: string;
  numTests: number;
  rollup: VocabScoreRollupT;
  persistentWords: VocabPersistentWordT[];
  testIds: string[];
}

export const VOCAB_STUDENT_CUMULATIVE_QUERY = gql<
  { vocabStudentCumulative: VocabCumulativeT },
  { studentId: string; program?: string | null; mode?: string | null; asOf?: string | null; n?: number | null; persistentMinTests?: number | null }
>`
  query VocabStudentCumulative($studentId: String!, $program: String, $mode: String, $asOf: String, $n: Int, $persistentMinTests: Int) {
    vocabStudentCumulative(studentId: $studentId, program: $program, mode: $mode, asOf: $asOf, n: $n, persistentMinTests: $persistentMinTests) {
      studentId program mode periodLabel numTests
      rollup { ${VOCAB_ROLLUP_FIELDS} }
      persistentWords { ${VOCAB_PERSISTENT_FIELDS} }
      testIds
    }
  }
`;

// --- VC-4 guardian message generation --------------------------------------

export interface VocabMessageRecipientT {
  studentId: string;
  studentName: string;
  kind: string;
  messageBn: string;
  waLink: string | null;
  unreachableByWa: boolean;
  notifiedGuardianIds: string[];
}

const VOCAB_RECIPIENT_FIELDS = `studentId studentName kind messageBn waLink unreachableByWa notifiedGuardianIds`;

export interface GenerateVocabMessagesResultT {
  testId: string;
  recipients: VocabMessageRecipientT[];
  unreachableCount: number;
}

export const GENERATE_VOCAB_TEST_MESSAGES = gql<
  { generateVocabTestMessages: GenerateVocabMessagesResultT },
  { testId: string }
>`
  mutation GenerateVocabTestMessages($testId: String!) {
    generateVocabTestMessages(testId: $testId) {
      testId unreachableCount
      recipients { ${VOCAB_RECIPIENT_FIELDS} }
    }
  }
`;

export interface GenerateVocabCumulativeResultT {
  sectionId: string;
  program: string | null;
  recipients: VocabMessageRecipientT[];
  unreachableCount: number;
}

export const GENERATE_VOCAB_CUMULATIVE_MESSAGES = gql<
  { generateVocabCumulativeMessages: GenerateVocabCumulativeResultT },
  { sectionId: string; program?: string | null; mode?: string | null; asOf?: string | null; n?: number | null }
>`
  mutation GenerateVocabCumulativeMessages($sectionId: String!, $program: String, $mode: String, $asOf: String, $n: Int) {
    generateVocabCumulativeMessages(sectionId: $sectionId, program: $program, mode: $mode, asOf: $asOf, n: $n) {
      sectionId program unreachableCount
      recipients { ${VOCAB_RECIPIENT_FIELDS} }
    }
  }
`;

// --- VC-4 guardian child read (read-only, marked-only) ---------------------

export interface ChildVocabResultT {
  testId: string;
  program: string;
  label: string;
  testDate: string;
  classLevel: number;
  result: VocabStudentResultT;
}

/** D-#761: `limit` = the newest N results only; omitted = all. */
export const CHILD_VOCAB_QUERY = gql<
  { childVocab: ChildVocabResultT[] },
  { studentId: string; program?: string | null; limit?: number }
>`
  query ChildVocab($studentId: String!, $program: String, $limit: Int) {
    childVocab(studentId: $studentId, program: $program, limit: $limit) {
      testId program label testDate classLevel
      result { ${VOCAB_RESULT_FIELDS} }
    }
  }
`;

/** D-#471 — the assignment twin of MY_HW_LIFECYCLE_QUERY. Same field names (minus the
 *  homework-only declared/issued split), so the Today card renders from one shape. */
export interface AsTeacherLifecycleRowT {
  teacherId: string;
  deliveredItems: number;
  given: number;
  submitted: number;
  checked: number;
  returned: number;
  pendingSubmission: number;
  pendingChecking: number;
  pendingReturn: number;
  chasedPending: number;
  /** D-#772: the pending buckets per RECORD section — the section a pill opens. */
  sections?: AsLifecycleSectionT[];
}

export interface AsLifecycleSectionT {
  sectionId: string;
  classId: string;
  pendingSubmission: number;
  pendingChecking: number;
  pendingReturn: number;
  chasedPending: number;
}

export const MY_AS_LIFECYCLE_QUERY = gql<
  { myAssignmentLifecycle: AsTeacherLifecycleRowT },
  { from: string; to: string }
>`
  query MyAssignmentLifecycle($from: String!, $to: String!) {
    myAssignmentLifecycle(from: $from, to: $to) {
      teacherId deliveredItems given submitted checked returned pendingSubmission pendingChecking pendingReturn chasedPending
      sections { sectionId classId pendingSubmission pendingChecking pendingReturn chasedPending }
    }
  }
`;

/** D-#472 — the child's upcoming class tests: the guardian-home card that clears
 *  itself the day after the exam (no cleanup job, no stale notice). */
export interface ChildUpcomingClassTestT {
  id: string;
  subject: string;
  subjectLabelBn: string;
  chapter: string | null;
  testNumber: number | null;
  examDate: string;
  totalMarks: number | null;
  durationMinutes: number | null;
  /** Exam-time basis behind `durationMinutes` (QT-2, D-#607). */
  examMinutes: number | null;
  daysAway: number;
}

export const CHILD_UPCOMING_CLASS_TESTS_QUERY = gql<
  { childUpcomingClassTests: ChildUpcomingClassTestT[] },
  { studentId: string }
>`
  query ChildUpcomingClassTests($studentId: String!) {
    childUpcomingClassTests(studentId: $studentId) {
      id subject subjectLabelBn chapter testNumber examDate totalMarks durationMinutes daysAway
    }
  }
`;

// ===========================================================================
// Staff hub (SH-1..SH-5; docs/prd-staff-hub.md)
//
// One operation per TAB, never one aggregate: a caller who lacks a permission
// simply never fires that request. Folding them into a single query would rebuild
// the D-#532 failure — a permission-carrying field returning null under a screen
// that reads through it.
// ===========================================================================

export interface StaffLetterT {
  id: string;
  staffProfileId: string;
  kind: string;
  refNo: string;
  issuedOn: string;
  status: string;
  extraText: string | null;
  voidReason: string | null;
  salaryMode: string;
  monthlySalary: number | null;
  designation: string;
  effectiveFrom: string;
  letterDate: string;
  annualLeaveDays: number;
  /** Increment letters (D-#901): the figure the raise replaced. */
  previousSalary: number | null;
  /** Sending to the staff app (D-#902). */
  sendCount: number;
  lastSentAt: string | null;
  lastSentChannels: string[];
  /** Only on issueStaffLetter's answer: the letter was issued, sending it failed. */
  sendError?: string | null;
}

/** Every StaffLetter field the screens read, in one place. */
const STAFF_LETTER_FIELDS = `
  id staffProfileId kind refNo issuedOn status extraText voidReason
  salaryMode monthlySalary designation effectiveFrom letterDate annualLeaveDays
  previousSalary sendCount lastSentAt lastSentChannels
`;

export const STAFF_LETTERS_QUERY = gql<
  { staffLetters: StaffLetterT[] },
  { staffProfileId: string }
>`
  query StaffLetters($staffProfileId: String!) {
    staffLetters(staffProfileId: $staffProfileId) { ${STAFF_LETTER_FIELDS} }
  }
`;

/** D-#909 — the standard body from the server's own snapshot (the recorded raise's figures). */
export const STAFF_LETTER_DRAFT_QUERY = gql<
  { staffLetterDraft: string },
  { staffProfileId: string; kind: string; effectiveFrom: string; salaryMode: string; monthlySalary?: number | null; designation?: string | null }
>`
  query StaffLetterDraft(
    $staffProfileId: String!
    $kind: String!
    $effectiveFrom: String!
    $salaryMode: String!
    $monthlySalary: Float
    $designation: String
  ) {
    staffLetterDraft(
      staffProfileId: $staffProfileId
      kind: $kind
      effectiveFrom: $effectiveFrom
      salaryMode: $salaryMode
      monthlySalary: $monthlySalary
      designation: $designation
    )
  }
`;

/** D-#903 — the caller's OWN issued letters (void left out). */
export const MY_STAFF_LETTERS_QUERY = gql<{ myStaffLetters: StaffLetterT[] }, Record<string, never>>`
  query MyStaffLetters {
    myStaffLetters { ${STAFF_LETTER_FIELDS} }
  }
`;

/** D-#902 — send an issued letter to the staff member's app: "notification", "popup". */
export const SEND_STAFF_LETTER = gql<{ sendStaffLetter: StaffLetterT }, { letterId: string; channels: string[] }>`
  mutation SendStaffLetter($letterId: String!, $channels: [String!]!) {
    sendStaffLetter(letterId: $letterId, channels: $channels) { ${STAFF_LETTER_FIELDS} }
  }
`;

/** One payment group of a locked run and its "salary sent" notices (D-#915). */
export interface SalarySentGroupT {
  channel: string;
  staffCount: number;
  total: number;
  withoutLogin: string[];
  sends: Array<{ at: string; sendChannels: string[]; recipientCount: number; total: number }>;
}
const SALARY_SENT_GROUP_FIELDS = `channel staffCount total withoutLogin sends { at sendChannels recipientCount total }`;

export const SALARY_SENT_GROUPS = gql<{ salarySentGroups: SalarySentGroupT[] }, { runId: string }>`
  query SalarySentGroups($runId: String!) {
    salarySentGroups(runId: $runId) { ${SALARY_SENT_GROUP_FIELDS} }
  }
`;

export const ANNOUNCE_SALARY_SENT = gql<
  { announceSalarySent: SalarySentGroupT[] },
  { runId: string; channel: string; sendChannels: string[] }
>`
  mutation AnnounceSalarySent($runId: String!, $channel: String!, $sendChannels: [String!]!) {
    announceSalarySent(runId: $runId, channel: $channel, sendChannels: $sendChannels) { ${SALARY_SENT_GROUP_FIELDS} }
  }
`;

/** The Bangla নিয়োগ চুক্তিপত্র's own fields (D-#586). */
export interface SupportContractInputT {
  role: string;
  dutiesBn: string[];
  workingHoursBn: string;
  foodAllowance?: number | null;
  permanentAddressBn?: string | null;
  presentAddressBn?: string | null;
  contactBn?: string | null;
}

export interface SupportContractDefaultsT {
  role: string;
  titleBn: string;
  workingHoursBn: string;
  dutiesBn: string[];
}

/** The starting draft for a contract — the form loads it and the operator EDITS. */
export const SUPPORT_CONTRACT_DEFAULTS_QUERY = gql<
  { supportContractDefaults: SupportContractDefaultsT },
  { role: string }
>`
  query SupportContractDefaults($role: String!) {
    supportContractDefaults(role: $role) { role titleBn workingHoursBn dutiesBn }
  }
`;

export const ISSUE_STAFF_LETTER = gql<
  { issueStaffLetter: StaffLetterT },
  {
    staffProfileId: string;
    kind: string;
    effectiveFrom: string;
    salaryMode: string;
    letterDate?: string | null;
    monthlySalary?: number | null;
    designation?: string | null;
    weeklyHours?: string | null;
    extraText?: string | null;
    /** Required when kind is `support_contract` (D-#586). */
    contract?: SupportContractInputT | null;
    /** D-#902 — send straight to the staff app: "notification", "popup". */
    sendChannels?: string[] | null;
  }
>`
  mutation IssueStaffLetter(
    $staffProfileId: String!
    $kind: String!
    $effectiveFrom: String!
    $salaryMode: String!
    $letterDate: String
    $monthlySalary: Float
    $designation: String
    $weeklyHours: String
    $extraText: String
    $contract: SupportContractInput
    $sendChannels: [String!]
  ) {
    issueStaffLetter(
      staffProfileId: $staffProfileId
      kind: $kind
      effectiveFrom: $effectiveFrom
      salaryMode: $salaryMode
      letterDate: $letterDate
      monthlySalary: $monthlySalary
      designation: $designation
      weeklyHours: $weeklyHours
      extraText: $extraText
      contract: $contract
      sendChannels: $sendChannels
    ) { ${STAFF_LETTER_FIELDS} sendError }
  }
`;

export const VOID_STAFF_LETTER = gql<
  { voidStaffLetter: { id: string; kind: string; refNo: string; status: string; voidReason: string | null } },
  { letterId: string; reason: string }
>`
  mutation VoidStaffLetter($letterId: String!, $reason: String!) {
    voidStaffLetter(letterId: $letterId, reason: $reason) {
      id kind refNo status voidReason
    }
  }
`;

export interface StaffLeavePoolT {
  academicYearId: string | null;
  allowanceDays: number;
  carriedOverDays: number;
  takenDays: number;
  remainingDays: number;
  overridden: boolean;
  proRated: boolean;
  /** True while the person has no confirmation date — the pool exists but cannot be drawn (D-#576). */
  onProbation: boolean;
}

export const STAFF_LEAVE_POOL_QUERY = gql<
  { staffLeavePool: StaffLeavePoolT },
  { staffProfileId: string }
>`
  query StaffLeavePool($staffProfileId: String!) {
    staffLeavePool(staffProfileId: $staffProfileId) {
      academicYearId allowanceDays carriedOverDays takenDays remainingDays overridden proRated onProbation
    }
  }
`;

export const MY_LEAVE_POOL_QUERY = gql<{ myLeavePool: StaffLeavePoolT }, Record<string, never>>`
  query MyLeavePool {
    myLeavePool {
      academicYearId allowanceDays carriedOverDays takenDays remainingDays overridden proRated onProbation
    }
  }
`;

export interface ProbationDebtRowT {
  id: string;
  fromKey: string;
  leaveType: string;
  days: number;
}

export interface ProbationDebtT {
  totalDays: number;
  rows: ProbationDebtRowT[];
}

export const STAFF_PROBATION_DEBT_QUERY = gql<
  { staffProbationDebt: ProbationDebtT },
  { staffProfileId: string }
>`
  query StaffProbationDebt($staffProfileId: String!) {
    staffProbationDebt(staffProfileId: $staffProfileId) {
      totalDays
      rows { id fromKey leaveType days }
    }
  }
`;

export const MY_PROBATION_DEBT_QUERY = gql<{ myProbationDebt: ProbationDebtT }, Record<string, never>>`
  query MyProbationDebt {
    myProbationDebt {
      totalDays
      rows { id fromKey leaveType days }
    }
  }
`;

export interface StaffAttendanceDayT {
  staffProfileId: string;
  dateKey: string;
  status: string;
  punchIn: string | null;
  punchOut: string | null;
  shift: string | null;
}

export const STAFF_ATTENDANCE_QUERY = gql<
  { staffAttendance: StaffAttendanceDayT[] },
  { staffProfileId: string; fromKey: string; toKey: string }
>`
  query StaffAttendance($staffProfileId: String!, $fromKey: String!, $toKey: String!) {
    staffAttendance(staffProfileId: $staffProfileId, fromKey: $fromKey, toKey: $toKey) {
      staffProfileId dateKey status punchIn punchOut shift
    }
  }
`;

export interface StaffMonthSummaryT {
  present: number;
  late: number;
  leave: number;
  absent: number;
  total: number;
  presentPct: number;
}

export const STAFF_ATTENDANCE_SUMMARY_QUERY = gql<
  { staffAttendanceSummary: StaffMonthSummaryT },
  { staffProfileId: string; fromKey: string; toKey: string }
>`
  query StaffAttendanceSummary($staffProfileId: String!, $fromKey: String!, $toKey: String!) {
    staffAttendanceSummary(staffProfileId: $staffProfileId, fromKey: $fromKey, toKey: $toKey) {
      present late leave absent total presentPct
    }
  }
`;

export interface LatenessPreviewT {
  enabled: boolean;
  lateCount: number;
  lateDateKeys: string[];
  lateDaysPerCharge: number;
  chargedDays: number;
  paidFromLeave: number;
  chargedToSalary: number;
  latesUntilNextCharge: number;
}

export const STAFF_LATENESS_PREVIEW_QUERY = gql<
  { staffLatenessPreview: LatenessPreviewT },
  { staffProfileId: string; monthKey: string }
>`
  query StaffLatenessPreview($staffProfileId: String!, $monthKey: String!) {
    staffLatenessPreview(staffProfileId: $staffProfileId, monthKey: $monthKey) {
      enabled lateCount lateDateKeys lateDaysPerCharge chargedDays paidFromLeave
      chargedToSalary latesUntilNextCharge
    }
  }
`;

export interface StaffHubPayslipT {
  id: string;
  monthKey: string;
  grossSalary: number;
  /** The rate payroll ACTUALLY used that month — salary ÷ that run's working days. */
  dayRate: number;
  netPay: number;
  totalDeductions: number;
  totalAdditions: number;
  unpaidLeaveDays: number;
  deductions: Array<{ type: string; amount: number; days: number | null; note: string | null }>;
}

export const STAFF_PAYSLIPS_QUERY = gql<
  { staffPayslips: StaffHubPayslipT[] },
  { staffProfileId: string }
>`
  query StaffPayslips($staffProfileId: String!) {
    staffPayslips(staffProfileId: $staffProfileId) {
      id monthKey grossSalary dayRate netPay totalDeductions totalAdditions unpaidLeaveDays
      deductions { type amount days note }
    }
  }
`;

export interface ConfirmationPreviewT {
  heldDays: number;
  poolAllowance: number;
  poolRemaining: number;
  fromPool: number;
  toSalary: number;
}

export const CONFIRMATION_PREVIEW_QUERY = gql<
  { confirmationPreview: ConfirmationPreviewT },
  { staffProfileId: string }
>`
  query ConfirmationPreview($staffProfileId: String!) {
    confirmationPreview(staffProfileId: $staffProfileId) {
      heldDays poolAllowance poolRemaining fromPool toSalary
    }
  }
`;

export interface ConfirmationResultT {
  staffProfileId: string;
  confirmationDate: string;
  heldDays: number;
  settledFromPool: number;
  settledToSalary: number;
  poolRemainingAfter: number;
  letterId: string | null;
  /** Set when the confirmation SUCCEEDED but the letter could not be issued (D-#574). */
  letterError: string | null;
}

export const CONFIRM_STAFF_EMPLOYMENT = gql<
  { confirmStaffEmployment: ConfirmationResultT },
  { staffProfileId: string; confirmationDate: string; extraText?: string | null; issueLetter?: boolean }
>`
  mutation ConfirmStaffEmployment(
    $staffProfileId: String!
    $confirmationDate: String!
    $extraText: String
    $issueLetter: Boolean
  ) {
    confirmStaffEmployment(
      staffProfileId: $staffProfileId
      confirmationDate: $confirmationDate
      extraText: $extraText
      issueLetter: $issueLetter
    ) {
      staffProfileId confirmationDate heldDays settledFromPool settledToSalary
      poolRemainingAfter letterId letterError
    }
  }
`;

export interface HrPolicyT {
  annualLeaveDays: number;
  lateDaysPerCharge: number;
  latenessRuleEnabled: boolean;
  probationDebtEnabled: boolean;
  /** How long probation runs here — six months, not the Dhaka branch's three (D-#586). */
  probationMonths: number;
  signatoryName: string;
  signatoryTitle: string;
  weeklyHoursText: string;
  /** The Bangla contract block. Empty until set once — the contract refuses without it. */
  orgRegistrationNo: string;
  orgAddress: string;
  orgPhone: string;
  orgEmail: string;
  schoolBankName: string;
  schoolBankBranch: string;
  schoolAccountNo: string;
  employerNameBn: string;
  employerAddressBn: string;
  signatoryNameBn: string;
  signatoryTitleBn: string;
  letterRefPrefix: string;
  adviceLetterBody: string;
}

export const HR_POLICY_QUERY = gql<{ hrPolicy: HrPolicyT }, Record<string, never>>`
  query HrPolicy {
    hrPolicy {
      annualLeaveDays lateDaysPerCharge latenessRuleEnabled probationDebtEnabled probationMonths
      signatoryName signatoryTitle weeklyHoursText letterRefPrefix adviceLetterBody
      employerNameBn employerAddressBn signatoryNameBn signatoryTitleBn
      orgRegistrationNo orgAddress orgPhone orgEmail schoolBankName schoolBankBranch schoolAccountNo
    }
  }
`;

// --- SH-8: the own-row reads the app never actually queried ------------------
// `myStaffAttendance` and `myPayslips` have existed on the server since AT-1/PR-2,
// but no app operation ever called them — so a teacher could not see their own
// punch times or their own payslip anywhere in the app.

export interface MyAttendanceDayT {
  id: string;
  dateKey: string;
  status: string;
  punchIn: string | null;
  punchOut: string | null;
  shift: string | null;
}

export const MY_STAFF_ATTENDANCE_QUERY = gql<
  { myStaffAttendance: MyAttendanceDayT[] },
  { fromKey: string; toKey: string }
>`
  query MyStaffAttendance($fromKey: String!, $toKey: String!) {
    myStaffAttendance(fromKey: $fromKey, toKey: $toKey) {
      id dateKey status punchIn punchOut shift
    }
  }
`;

export interface MyPayslipT {
  id: string;
  monthKey: string;
  grossSalary: number;
  netPay: number;
  totalDeductions: number;
  totalAdditions: number;
  unpaidLeaveDays: number;
  deductions: Array<{ type: string; amount: number; days: number | null; note: string | null }>;
}

export const MY_PAYSLIPS_QUERY = gql<{ myPayslips: MyPayslipT[] }, Record<string, never>>`
  query MyPayslips {
    myPayslips {
      id monthKey grossSalary netPay totalDeductions totalAdditions unpaidLeaveDays
      deductions { type amount days note }
    }
  }
`;

export const SET_HR_POLICY = gql<
  { setHrPolicy: HrPolicyT },
  {
    annualLeaveDays?: number | null;
    lateDaysPerCharge?: number | null;
    latenessRuleEnabled?: boolean | null;
    probationDebtEnabled?: boolean | null;
    probationMonths?: number | null;
    signatoryName?: string | null;
    signatoryTitle?: string | null;
    weeklyHoursText?: string | null;
    orgRegistrationNo?: string | null;
    orgAddress?: string | null;
    orgPhone?: string | null;
    orgEmail?: string | null;
    schoolBankName?: string | null;
    schoolBankBranch?: string | null;
    schoolAccountNo?: string | null;
    employerNameBn?: string | null;
    employerAddressBn?: string | null;
    signatoryNameBn?: string | null;
    signatoryTitleBn?: string | null;
    letterRefPrefix?: string | null;
    adviceLetterBody?: string | null;
  }
>`
  mutation SetHrPolicy(
    $annualLeaveDays: Int
    $lateDaysPerCharge: Int
    $latenessRuleEnabled: Boolean
    $probationDebtEnabled: Boolean
    $probationMonths: Int
    $signatoryName: String
    $signatoryTitle: String
    $weeklyHoursText: String
    $orgRegistrationNo: String
    $orgAddress: String
    $orgPhone: String
    $orgEmail: String
    $schoolBankName: String
    $schoolBankBranch: String
    $schoolAccountNo: String
    $employerNameBn: String
    $employerAddressBn: String
    $signatoryNameBn: String
    $signatoryTitleBn: String
    $letterRefPrefix: String
    $adviceLetterBody: String
  ) {
    setHrPolicy(
      annualLeaveDays: $annualLeaveDays
      lateDaysPerCharge: $lateDaysPerCharge
      latenessRuleEnabled: $latenessRuleEnabled
      probationDebtEnabled: $probationDebtEnabled
      probationMonths: $probationMonths
      signatoryName: $signatoryName
      signatoryTitle: $signatoryTitle
      weeklyHoursText: $weeklyHoursText
      orgRegistrationNo: $orgRegistrationNo
      orgAddress: $orgAddress
      orgPhone: $orgPhone
      orgEmail: $orgEmail
      schoolBankName: $schoolBankName
      schoolBankBranch: $schoolBankBranch
      schoolAccountNo: $schoolAccountNo
      employerNameBn: $employerNameBn
      employerAddressBn: $employerAddressBn
      signatoryNameBn: $signatoryNameBn
      signatoryTitleBn: $signatoryTitleBn
      letterRefPrefix: $letterRefPrefix
      adviceLetterBody: $adviceLetterBody
    ) {
      annualLeaveDays lateDaysPerCharge latenessRuleEnabled probationDebtEnabled
      signatoryName signatoryTitle weeklyHoursText letterRefPrefix adviceLetterBody
    }
  }
`;

/**
 * Raise or lower the IMPORTANT mark (QR-9, D-#550). Principal and Office may mark any
 * question from the bank at any time; a reviewer may mark one in her own open queue.
 */
export const SET_QUESTION_IMPORTANT = gql<
  { setQuestionImportant: { artifactId: string; important: boolean; changedFields: string[] } },
  { artifactId: string; important: boolean }
>`
  mutation SetQuestionImportant($artifactId: String!, $important: Boolean!) {
    setQuestionImportant(artifactId: $artifactId, important: $important) {
      artifactId important changedFields
    }
  }
`;

/** Hold one question for the exam papers, or release it (PR-I, D-#1408). Principal + Office. */
export const SET_QUESTION_EXAM_POOL = gql<
  { setQuestionExamPool: { artifactId: string; examPool: boolean; changed: boolean } },
  { artifactId: string; on: boolean }
>`
  mutation SetQuestionExamPool($artifactId: String!, $on: Boolean!) {
    setQuestionExamPool(artifactId: $artifactId, on: $on) {
      artifactId examPool changed
    }
  }
`;

export interface ExamPoolBulkResult { marked: number; notFound: string[]; notFoundCount: number; unchanged: string[]; unchangedCount: number }

/** Hold / release many questions by a pasted list of ids (PR-I) — marked / not found / unchanged. */
export const MARK_EXAM_POOL = gql<
  { markExamPool: ExamPoolBulkResult },
  { qids: string[]; on: boolean }
>`
  mutation MarkExamPool($qids: [String!]!, $on: Boolean!) {
    markExamPool(qids: $qids, on: $on) { marked notFound notFoundCount unchanged unchangedCount }
  }
`;

export interface QuestionFilterVars {
  subject?: string | null;
  classLevel?: number | null;
  topicTags?: string[] | null;
  questionTypes?: string[] | null;
  chapters?: number[] | null;
  category?: string | null;
  qtCode?: string | null;
  bloomLevel?: string | null;
  difficulty?: string | null;
  paperRole?: string | null;
  marksMin?: number | null;
  marksMax?: number | null;
  reviewStatus?: string | null;
  important?: boolean | null;
  examPool?: string | null;
  search?: string | null;
}

/** How many questions the current bank filter matches — shown before a bulk hold (PR-I). */
export const QUESTIONS_COUNT_QUERY = gql<{ questionsCount: number }, { filter: QuestionFilterVars }>`
  query QuestionsCount($filter: QuestionFilterInput!) {
    questionsCount(filter: $filter)
  }
`;

/** Hold / release every question the filter matches; `expectedCount` is the number the user saw. */
export const MARK_EXAM_POOL_BY_FILTER = gql<
  { markExamPoolByFilter: ExamPoolBulkResult },
  { filter: QuestionFilterVars; expectedCount: number; on: boolean }
>`
  mutation MarkExamPoolByFilter($filter: QuestionFilterInput!, $expectedCount: Int!, $on: Boolean!) {
    markExamPoolByFilter(filter: $filter, expectedCount: $expectedCount, on: $on) { marked notFound notFoundCount unchanged unchangedCount }
  }
`;

// --- GC-3/GC-4/GC-5: the guardian "done at home" loop -----------------------

export const FILE_CHILD_WORK_CLAIM = gql<
  { fileChildWorkClaim: GuardianWorkClaimT },
  { studentId: string; tracker: string; recordId: string; note?: string | null }
>`
  mutation FileChildWorkClaim(
    $studentId: String!
    $tracker: String!
    $recordId: String!
    $note: String
  ) {
    fileChildWorkClaim(
      studentId: $studentId
      tracker: $tracker
      recordId: $recordId
      note: $note
    ) {
      ${WORK_CLAIM_FIELDS}
    }
  }
`;

export interface WorkClaimRowT {
  claimId: string;
  tracker: string;
  workId: string;
  subject: string;
  studentId: string;
  studentNameBn: string;
  sectionId: string;
  sectionNameBn: string;
  /** The section's class — what the card needs to open the right roster. */
  classId: string;
  classLevel: number | null;
  classNameBn: string;
  sectionCode: string;
  teacherId: string;
  teacherName: string;
  claimedAt: string;
  actionDateKey: string;
  /** D-#635: the WORK's own date — which day's homework the claim is about. */
  dueDateKey: string | null;
  note: string | null;
  status: string;
  statusLabelBn: string;
  checkpoint: string;
  checkpointLabelBn: string;
  nudgedToday: boolean;
  /** D-#710: school days from the action day through today (0 = not yet due). */
  pendingSchoolDays: number;
}

const WORK_CLAIM_ROW_FIELDS = `
  claimId tracker workId subject
  studentId studentNameBn sectionId sectionNameBn classId classLevel classNameBn sectionCode
  teacherId teacherName claimedAt actionDateKey dueDateKey note
  status statusLabelBn checkpoint checkpointLabelBn nudgedToday pendingSchoolDays
`;

export const MY_WORK_CLAIMS_QUERY = gql<{ myWorkClaims: WorkClaimRowT[] }, Record<string, never>>`
  query MyWorkClaims {
    myWorkClaims { ${WORK_CLAIM_ROW_FIELDS} }
  }
`;

export const WORK_CLAIM_QUEUE_QUERY = gql<{ workClaimQueue: WorkClaimRowT[] }, Record<string, never>>`
  query WorkClaimQueue {
    workClaimQueue { ${WORK_CLAIM_ROW_FIELDS} }
  }
`;

export const REJECT_WORK_CLAIM = gql<
  { rejectWorkClaim: WorkClaimRowT },
  { claimId: string; reason: string; note?: string | null }
>`
  mutation RejectWorkClaim($claimId: String!, $reason: WorkClaimRejectReason!, $note: String) {
    rejectWorkClaim(claimId: $claimId, reason: $reason, note: $note) {
      ${WORK_CLAIM_ROW_FIELDS}
    }
  }
`;

/** D-#710: the people the Principal added to the 10:30 digest. */
export interface WorkClaimDigestRecipientT {
  userId: string;
  name: string;
  role: string;
}

export const WORK_CLAIM_DIGEST_RECIPIENTS_QUERY = gql<
  { workClaimDigestRecipients: WorkClaimDigestRecipientT[] },
  Record<string, never>
>`
  query WorkClaimDigestRecipients {
    workClaimDigestRecipients { userId name role }
  }
`;

export const SET_WORK_CLAIM_DIGEST_RECIPIENTS = gql<
  { setWorkClaimDigestRecipients: WorkClaimDigestRecipientT[] },
  { userIds: string[] }
>`
  mutation SetWorkClaimDigestRecipients($userIds: [String!]!) {
    setWorkClaimDigestRecipients(userIds: $userIds) { userId name role }
  }
`;

export const NUDGE_WORK_CLAIM = gql<{ nudgeWorkClaim: WorkClaimRowT }, { claimId: string }>`
  mutation NudgeWorkClaim($claimId: String!) {
    nudgeWorkClaim(claimId: $claimId) { ${WORK_CLAIM_ROW_FIELDS} }
  }
`;

/**
 * SH-9 — ONE staff record, live. The hub used to render the row object handed to it as
 * a navigation parameter, so after any write it kept showing pre-write values (a
 * confirmation that had succeeded still read শিক্ষানবিশ). It refetches this on focus.
 */
export const STAFF_PROFILE_QUERY = gql<
  { staffProfile: StaffT | null },
  { staffProfileId: string }
>`
  query StaffProfile($staffProfileId: String!) {
    staffProfile(staffProfileId: $staffProfileId) {
      id schoolId name nameBn category designation employmentType employmentStatus
      joiningDate confirmationDate monthlySalary paymentMethod gender dob bloodGroup
      maritalStatus qualification fatherName motherName spouseName phone whatsapp email
      presentAddress permanentAddress biometricId nid bankAccount bankAccountName bankName bankBranch active
    }
  }
`;

/** Which slices each reviewer holds — who received what (QR-14, D-#568). */
export interface ReviewerSliceT {
  reviewerId: string;
  reviewerName: string | null;
  subject: string;
  classLevel: number;
  chapter: string;
  assigned: number;
  decided: number;
  pending: number;
}

export const QUESTION_REVIEWER_SLICES = gql<
  { questionReviewerSlices: ReviewerSliceT[] },
  { classLevel?: number | null; subject?: string | null; chapter?: number | null }
>`
  query QuestionReviewerSlices($classLevel: Int, $subject: String, $chapter: Int) {
    questionReviewerSlices(classLevel: $classLevel, subject: $subject, chapter: $chapter) {
      reviewerId reviewerName subject classLevel chapter assigned decided pending
    }
  }
`;

/** The chapters the CALLER holds rounds for — her queue filter (QR-14, D-#568). */
export const MY_REVIEW_CHAPTERS = gql<
  { myReviewChapters: number[] },
  { subject?: string | null; classLevel?: number | null }
>`
  query MyReviewChapters($subject: String, $classLevel: Int) {
    myReviewChapters(subject: $subject, classLevel: $classLevel)
  }
`;

/** Where a question has already been used (QU-1, D-#608). */
export interface QuestionUseT {
  setId: string;
  setName: string | null;
  setType: string;
  /** HW | AS | CT | EXTRA_HW | RETEST — the use-history kind (AL-3). */
  kind: string;
  status: string;
  classLevel: number | null;
  className: string | null;
  sectionName: string | null;
  usedOn: string | null;
}

/** Badge counts for a whole bank page — one query, not one per row. */
export const QUESTION_USAGE_COUNTS = gql<
  { questionUsageCounts: { qid: string; count: number; hwCount: number; asCount: number; ctCount: number }[] },
  { qids: string[] }
>`
  query QuestionUsageCounts($qids: [String!]!) {
    questionUsageCounts(qids: $qids) { qid count hwCount asCount ctCount }
  }
`;

/** The full list for ONE question, newest use first. */
export const QUESTION_USAGE = gql<{ questionUsage: QuestionUseT[] }, { qid: string }>`
  query QuestionUsage($qid: String!) {
    questionUsage(qid: $qid) {
      setId setName setType kind status classLevel className sectionName usedOn
    }
  }
`;

// ===========================================================================
// Exams — EX-1..EX-9 (docs/prd-exams.md, D-#375–#382)
// ===========================================================================

export interface ExamGradeBandT {
  letter: string;
  point: number;
  minPercent: number;
  maxPercent: number;
}

export interface ExamT {
  id: string;
  academicYearId: string;
  term: string;
  name: string;
  /** EX fields are null for a caller with no exam_results / exam_custody action (the list is
   *  also a guardian's syllabus picker). */
  status: string | null;
  startDateKey: string | null;
  endDateKey: string | null;
  gradeScale: ExamGradeBandT[] | null;
  failRule: string | null;
  ctAggregationMode: string | null;
  ctAggregationBestN: number | null;
  /** EF-2: "VERIFY" | "BLIND" (null for a caller who does not see the marking cycle). */
  recheckMode: string | null;
  /** Who counts the scripts teachers hand back (null = the Office login). Null for a caller outside the marking cycle. */
  scriptReceiverUserId: string | null;
  publishedAt: string | null;
  publishedVersion: number | null;
  createdAt: string | null;
}

const EXAM_FIELDS = `
  id academicYearId term name status startDateKey endDateKey
  gradeScale { letter point minPercent maxPercent }
  failRule ctAggregationMode ctAggregationBestN recheckMode scriptReceiverUserId publishedAt publishedVersion createdAt
`;

export const EXAMS_QUERY = gql<{ exams: ExamT[] }, { academicYearId?: string | null }>`
  query Exams($academicYearId: String) {
    exams(academicYearId: $academicYearId) { ${EXAM_FIELDS} }
  }
`;

export const CURRENT_EXAM_ID_QUERY = gql<{ currentExamId: string | null }, Record<string, never>>`
  query CurrentExamId { currentExamId }
`;

export const EXAM_QUERY = gql<{ exam: ExamT | null }, { id: string }>`
  query Exam($id: String!) {
    exam(id: $id) { ${EXAM_FIELDS} }
  }
`;

export interface ExamPaperComponentT {
  component: string;
  maxMarks: number;
}

export interface ExamPaperT {
  id: string;
  examId: string;
  classId: string;
  sectionId: string | null;
  subject: string;
  components: ExamPaperComponentT[];
  paperFullMarks: number;
  examDateKey: string | null;
  ctAggregationMode: string | null;
  tabulatedAt: string | null;
}

export const EXAM_PAPERS_QUERY = gql<{ examPapers: ExamPaperT[] }, { examId: string }>`
  query ExamPapers($examId: String!) {
    examPapers(examId: $examId) {
      id examId classId sectionId subject
      components { component maxMarks }
      paperFullMarks examDateKey ctAggregationMode tabulatedAt
    }
  }
`;

// --- EX-2 duty assignments -------------------------------------------------

export interface ExamAssignmentT {
  id: string;
  examId: string;
  paperId: string | null;
  userId: string;
  userName: string | null;
  role: string;
  createdAt: string;
}

const EXAM_ASSIGNMENT_FIELDS = `id examId paperId userId userName role createdAt`;

export const EXAM_ASSIGNMENTS_QUERY = gql<
  { examAssignments: ExamAssignmentT[] },
  { examId: string; paperId?: string | null }
>`
  query ExamAssignments($examId: String!, $paperId: String) {
    examAssignments(examId: $examId, paperId: $paperId) { ${EXAM_ASSIGNMENT_FIELDS} }
  }
`;

export const MY_EXAM_DUTIES_QUERY = gql<
  { myExamDuties: ExamAssignmentT[] },
  { examId?: string | null }
>`
  query MyExamDuties($examId: String) {
    myExamDuties(examId: $examId) { ${EXAM_ASSIGNMENT_FIELDS} }
  }
`;

export const ASSIGN_EXAM_DUTY = gql<
  { assignExamDuty: ExamAssignmentT },
  { examId: string; userId: string; role: string; paperId?: string | null }
>`
  mutation AssignExamDuty($examId: String!, $userId: String!, $role: String!, $paperId: String) {
    assignExamDuty(examId: $examId, userId: $userId, role: $role, paperId: $paperId) { ${EXAM_ASSIGNMENT_FIELDS} }
  }
`;

export const REVOKE_EXAM_DUTY = gql<{ revokeExamDuty: boolean }, { assignmentId: string }>`
  mutation RevokeExamDuty($assignmentId: String!) {
    revokeExamDuty(assignmentId: $assignmentId)
  }
`;

// --- EX-3 marks ------------------------------------------------------------

export interface ExamMarkT {
  id: string;
  paperId: string;
  studentId: string;
  component: string;
  status: string;
  rawMark: number | null;
  entryScale: number | null;
  componentValue: number;
  source: string;
  overrideReason: string | null;
  recheckRawMark: number | null;
  resolvedRawMark: number | null;
}

export const EXAM_PAPER_QUERY = gql<{ examPaper: ExamPaperT | null }, { paperId: string }>`
  query ExamPaper($paperId: String!) {
    examPaper(paperId: $paperId) {
      id examId classId sectionId subject
      components { component maxMarks }
      paperFullMarks examDateKey ctAggregationMode tabulatedAt
    }
  }
`;

export interface ExamRosterStudentT {
  id: string;
  schoolId: string;
  name: string;
  rollNumber: string | null;
}

export const EXAM_PAPER_ROSTER_QUERY = gql<
  { examPaperRoster: ExamRosterStudentT[] },
  { paperId: string }
>`
  query ExamPaperRoster($paperId: String!) {
    examPaperRoster(paperId: $paperId) { id schoolId name rollNumber }
  }
`;

export const EXAM_MARKS_QUERY = gql<{ examMarks: ExamMarkT[] }, { paperId: string }>`
  query ExamMarks($paperId: String!) {
    examMarks(paperId: $paperId) {
      id paperId studentId component status rawMark entryScale componentValue
      source overrideReason recheckRawMark resolvedRawMark
    }
  }
`;

export interface ExamCtProposalT {
  studentId: string;
  value: number | null;
  testsCounted: number;
  mode: string;
  bestN: number;
}

export const EXAM_CT_PROPOSALS_QUERY = gql<
  { examCtProposals: ExamCtProposalT[] },
  { paperId: string }
>`
  query ExamCtProposals($paperId: String!) {
    examCtProposals(paperId: $paperId) { studentId value testsCounted mode bestN }
  }
`;

export const ENTER_EXAM_MARKS = gql<
  { enterExamMarks: ExamMarkT[] },
  {
    paperId: string;
    studentIds: string[];
    components: string[];
    statuses: string[];
    rawMarks?: (number | null)[] | null;
    overrideReason?: string | null;
  }
>`
  mutation EnterExamMarks(
    $paperId: String!, $studentIds: [String!]!, $components: [String!]!,
    $statuses: [String!]!, $rawMarks: [Float!], $overrideReason: String
  ) {
    enterExamMarks(
      paperId: $paperId, studentIds: $studentIds, components: $components,
      statuses: $statuses, rawMarks: $rawMarks, overrideReason: $overrideReason
    ) {
      id paperId studentId component status rawMark entryScale componentValue
      source overrideReason recheckRawMark resolvedRawMark
    }
  }
`;

export const APPLY_EXAM_CT_PULL = gql<{ applyExamCtPull: number }, { paperId: string }>`
  mutation ApplyExamCtPull($paperId: String!) {
    applyExamCtPull(paperId: $paperId)
  }
`;

export const APPLY_EXAM_VIVA_PULL = gql<
  { applyExamVivaPull: { written: number; absent: number; blank: number; incomplete: number } },
  { paperId: string }
>`
  mutation ApplyExamVivaPull($paperId: String!) {
    applyExamVivaPull(paperId: $paperId) { written absent blank incomplete }
  }
`;

// --- EX-4 recheck ----------------------------------------------------------

export interface ExamRecheckRowT {
  studentId: string;
  component: string;
  checkerRawMark: number | null;
  checkerStatus: string | null;
  recheckRawMark: number | null;
  recheckStatus: string | null;
  divergent: boolean;
  resolvedRawMark: number | null;
}

export const EXAM_RECHECK_WORKSHEET_QUERY = gql<
  { examRecheckWorksheet: ExamRecheckRowT[] },
  { paperId: string }
>`
  query ExamRecheckWorksheet($paperId: String!) {
    examRecheckWorksheet(paperId: $paperId) {
      studentId component checkerRawMark checkerStatus
      recheckRawMark recheckStatus divergent resolvedRawMark
    }
  }
`;

export interface ExamDivergenceT {
  studentId: string;
  component: string;
  checkerRawMark: number | null;
  checkerStatus: string;
  recheckRawMark: number | null;
  recheckStatus: string;
  resolved: boolean;
}

export const EXAM_DIVERGENCES_QUERY = gql<
  { examDivergences: ExamDivergenceT[] },
  { paperId: string }
>`
  query ExamDivergences($paperId: String!) {
    examDivergences(paperId: $paperId) {
      studentId component checkerRawMark checkerStatus recheckRawMark recheckStatus resolved
    }
  }
`;

export interface ExamTabulationReadinessT {
  ready: boolean;
  missingMarks: number;
  unresolvedDivergences: number;
  notRechecked: number;
  custodyBlockers: string[];
  /** MK-4: what the script-check flow still needs; empty for a paper without script batches. */
  scriptCheckBlockers: string[];
  batched: boolean;
}

export const EXAM_TABULATION_READINESS_QUERY = gql<
  { examTabulationReadiness: ExamTabulationReadinessT },
  { paperId: string }
>`
  query ExamTabulationReadiness($paperId: String!) {
    examTabulationReadiness(paperId: $paperId) {
      ready missingMarks unresolvedDivergences notRechecked custodyBlockers scriptCheckBlockers batched
    }
  }
`;

export const ENTER_EXAM_RECHECK_MARKS = gql<
  { enterExamRecheckMarks: number },
  { paperId: string; studentIds: string[]; components: string[]; statuses: string[]; rawMarks?: (number | null)[] | null }
>`
  mutation EnterExamRecheckMarks(
    $paperId: String!, $studentIds: [String!]!, $components: [String!]!,
    $statuses: [String!]!, $rawMarks: [Float!]
  ) {
    enterExamRecheckMarks(
      paperId: $paperId, studentIds: $studentIds, components: $components,
      statuses: $statuses, rawMarks: $rawMarks
    )
  }
`;

export const RESOLVE_EXAM_DIVERGENCE = gql<
  { resolveExamDivergence: boolean },
  { paperId: string; studentId: string; component: string; status: string; rawMark?: number | null }
>`
  mutation ResolveExamDivergence(
    $paperId: String!, $studentId: String!, $component: String!, $status: String!, $rawMark: Float
  ) {
    resolveExamDivergence(
      paperId: $paperId, studentId: $studentId, component: $component, status: $status, rawMark: $rawMark
    )
  }
`;

export const TABULATE_EXAM_PAPER = gql<
  { tabulateExamPaper: { id: string; tabulatedAt: string | null } },
  { paperId: string }
>`
  mutation TabulateExamPaper($paperId: String!) {
    tabulateExamPaper(paperId: $paperId) { id tabulatedAt }
  }
`;

export const REOPEN_EXAM_PAPER = gql<
  { reopenExamPaper: { id: string; tabulatedAt: string | null } },
  { paperId: string; reason: string }
>`
  mutation ReopenExamPaper($paperId: String!, $reason: String!) {
    reopenExamPaper(paperId: $paperId, reason: $reason) { id tabulatedAt }
  }
`;

// --- EX-5 report cards -----------------------------------------------------

export interface ExamReportCellT {
  component: string;
  value: number | null;
  absent: boolean;
}

export interface ExamReportRowT {
  paperId: string;
  subject: string;
  cells: ExamReportCellT[];
  obtained: number;
  fullMarks: number;
  percent: number;
  /** Null only on an absent Quran-exam row (no grade). */
  point: number | null;
  letter: string | null;
  highest: number | null;
  /** Quran level on a Quran-exam row ("Hifz 3", "Nazira"), else null. */
  level: string | null;
}

export interface ExamReportTotalsT {
  totalObtained: number;
  totalFullMarks: number;
  gpa: number;
  letter: string;
  failedBySubject: boolean;
  failedSubjects: string[];
}

export interface ExamReportCardT {
  examId: string;
  examName: string;
  term: string;
  session: string;
  studentId: string;
  studentSchoolId: string;
  studentName: string;
  branch: string;
  shift: string;
  rows: ExamReportRowT[];
  totals: ExamReportTotalsT;
  comment: string | null;
  publishedAt: string | null;
}

const REPORT_CARD_FIELDS = `
  examId examName term session studentId studentSchoolId studentName branch shift
  rows {
    paperId subject obtained fullMarks percent point letter highest level
    cells { component value absent }
  }
  totals { totalObtained totalFullMarks gpa letter failedBySubject failedSubjects }
  comment publishedAt
`;

export const EXAM_REPORT_CARD_QUERY = gql<
  { examReportCard: ExamReportCardT },
  { examId: string; studentId: string }
>`
  query ExamReportCard($examId: String!, $studentId: String!) {
    examReportCard(examId: $examId, studentId: $studentId) { ${REPORT_CARD_FIELDS} }
  }
`;

/** Guardian plane: the linked child's cards for every PUBLISHED exam, newest first. */
export const GUARDIAN_CHILD_RESULTS_QUERY = gql<
  { guardianChildResults: ExamReportCardT[] },
  { studentId: string }
>`
  query GuardianChildResults($studentId: String!) {
    guardianChildResults(studentId: $studentId) { ${REPORT_CARD_FIELDS} }
  }
`;

export const GUARDIAN_RESULTS_AVAILABLE_QUERY = gql<
  { guardianResultsAvailable: boolean },
  { studentId: string }
>`
  query GuardianResultsAvailable($studentId: String!) {
    guardianResultsAvailable(studentId: $studentId)
  }
`;

export const EXAM_CLASS_REPORT_CARDS_QUERY = gql<
  { examClassReportCards: ExamReportCardT[] },
  { examId: string; classId: string }
>`
  query ExamClassReportCards($examId: String!, $classId: String!) {
    examClassReportCards(examId: $examId, classId: $classId) { ${REPORT_CARD_FIELDS} }
  }
`;

export const EXAM_COMMENT_SUGGESTIONS_QUERY = gql<{ examCommentSuggestions: string[] }, NoVars>`
  query ExamCommentSuggestions { examCommentSuggestions }
`;

export const SET_EXAM_REPORT_COMMENT = gql<
  { setExamReportComment: string },
  { examId: string; studentId: string; comment: string }
>`
  mutation SetExamReportComment($examId: String!, $studentId: String!, $comment: String!) {
    setExamReportComment(examId: $examId, studentId: $studentId, comment: $comment)
  }
`;

// --- EX-6/7/8 custody ------------------------------------------------------

export interface ExamCustodyEventT {
  id: string;
  examId: string;
  paperId: string | null;
  stage: string;
  itemKind: string;
  fromUserId: string;
  fromName: string | null;
  toUserId: string;
  toName: string | null;
  /** "শ্রেণি ১ · বাংলা" — the paper's class and subject (null for exam-wide rows). */
  paperLabel: string | null;
  declaredCount: number;
  countedCount: number | null;
  status: string;
  discrepancyNote: string | null;
  handedOverAt: string;
  acknowledgedAt: string | null;
  /** Room envelope handovers only ("কক্ষ ৩ · বুক ২ ×২ …"). */
  envelopeLine: string | null;
  /** "Waiting on you" only: the row is addressed to someone else and the caller may accept it for them. */
  onBehalf: boolean;
}

const CUSTODY_FIELDS = `
  id examId paperId stage itemKind fromUserId fromName toUserId toName paperLabel
  declaredCount countedCount status discrepancyNote handedOverAt acknowledgedAt envelopeLine onBehalf
`;

export interface ExamCustodyRecipientT {
  id: string;
  name: string;
  role: string;
}

export const EXAM_CUSTODY_RECIPIENTS_QUERY = gql<
  { examCustodyRecipients: ExamCustodyRecipientT[] },
  NoVars
>`
  query ExamCustodyRecipients {
    examCustodyRecipients { id name role }
  }
`;

export const EXAM_CUSTODY_EVENTS_QUERY = gql<
  { examCustodyEvents: ExamCustodyEventT[] },
  { examId: string; paperId?: string | null }
>`
  query ExamCustodyEvents($examId: String!, $paperId: String) {
    examCustodyEvents(examId: $examId, paperId: $paperId) { ${CUSTODY_FIELDS} }
  }
`;

/** D-#761: the handover log grows with every stage of every paper, so the screen pages it. */
export const EXAM_CUSTODY_EVENTS_PAGE_QUERY = gql<
  { examCustodyEventsPage: { rows: ExamCustodyEventT[]; total: number; page: number; pageSize: number } },
  { examId: string; paperId?: string | null; page?: number | null; pageSize?: number | null }
>`
  query ExamCustodyEventsPage($examId: String!, $paperId: String, $page: Int, $pageSize: Int) {
    examCustodyEventsPage(examId: $examId, paperId: $paperId, page: $page, pageSize: $pageSize) {
      rows { ${CUSTODY_FIELDS} }
      total
      page
      pageSize
    }
  }
`;

export interface ExamCustodyTallyT {
  stage: string;
  declared: number;
  counted: number;
  pending: number;
  disputed: number;
}

export interface ExamCustodyBalanceT {
  paperId: string | null;
  studentsPresent: number;
  tallies: ExamCustodyTallyT[];
  blockers: string[];
  balanced: boolean;
}

export const EXAM_CUSTODY_BALANCE_QUERY = gql<
  { examCustodyBalance: ExamCustodyBalanceT },
  { paperId: string }
>`
  query ExamCustodyBalance($paperId: String!) {
    examCustodyBalance(paperId: $paperId) {
      paperId studentsPresent balanced blockers
      tallies { stage declared counted pending disputed }
    }
  }
`;

export const MY_PENDING_CUSTODY_QUERY = gql<
  { myPendingCustodyAcknowledgements: ExamCustodyEventT[] },
  NoVars
>`
  query MyPendingCustody {
    myPendingCustodyAcknowledgements { ${CUSTODY_FIELDS} }
  }
`;

export const EXAM_CUSTODY_EXCEPTIONS_QUERY = gql<
  { examCustodyExceptions: ExamCustodyEventT[] },
  { examId: string; staleHours?: number | null }
>`
  query ExamCustodyExceptions($examId: String!, $staleHours: Int) {
    examCustodyExceptions(examId: $examId, staleHours: $staleHours) { ${CUSTODY_FIELDS} }
  }
`;

export const RECORD_EXAM_CUSTODY_HANDOVER = gql<
  { recordExamCustodyHandover: ExamCustodyEventT },
  {
    examId: string; paperId?: string | null; stage: string; itemKind: string;
    toUserId: string; declaredCount: number;
  }
>`
  mutation RecordExamCustodyHandover(
    $examId: String!, $paperId: String, $stage: String!, $itemKind: String!,
    $toUserId: String!, $declaredCount: Int!
  ) {
    recordExamCustodyHandover(
      examId: $examId, paperId: $paperId, stage: $stage, itemKind: $itemKind,
      toUserId: $toUserId, declaredCount: $declaredCount
    ) { ${CUSTODY_FIELDS} }
  }
`;

export const ACKNOWLEDGE_EXAM_CUSTODY = gql<
  { acknowledgeExamCustodyHandover: ExamCustodyEventT },
  { eventId: string; countedCount: number; discrepancyNote?: string | null }
>`
  mutation AcknowledgeExamCustody($eventId: String!, $countedCount: Int!, $discrepancyNote: String) {
    acknowledgeExamCustodyHandover(
      eventId: $eventId, countedCount: $countedCount, discrepancyNote: $discrepancyNote
    ) { ${CUSTODY_FIELDS} }
  }
`;

export const CANCEL_EXAM_CUSTODY = gql<
  { cancelExamCustodyHandover: ExamCustodyEventT },
  { eventId: string }
>`
  mutation CancelExamCustody($eventId: String!) {
    cancelExamCustodyHandover(eventId: $eventId) { ${CUSTODY_FIELDS} }
  }
`;

// --- EX-9 publish ----------------------------------------------------------

export interface ExamPublishStateT {
  id: string;
  status: string;
  submittedAt: string | null;
  approvedAt: string | null;
  publishedAt: string | null;
  publishedVersion: number;
  sendBackReason: string | null;
}

const PUBLISH_FIELDS = `id status submittedAt approvedAt publishedAt publishedVersion sendBackReason`;

export const SUBMIT_EXAM_RESULTS = gql<{ submitExamResults: ExamPublishStateT }, { examId: string }>`
  mutation SubmitExamResults($examId: String!) {
    submitExamResults(examId: $examId) { ${PUBLISH_FIELDS} }
  }
`;

export const APPROVE_EXAM_RESULTS = gql<{ approveExamResults: ExamPublishStateT }, { examId: string }>`
  mutation ApproveExamResults($examId: String!) {
    approveExamResults(examId: $examId) { ${PUBLISH_FIELDS} }
  }
`;

export const SEND_BACK_EXAM_RESULTS = gql<
  { sendBackExamResults: ExamPublishStateT },
  { examId: string; reason: string }
>`
  mutation SendBackExamResults($examId: String!, $reason: String!) {
    sendBackExamResults(examId: $examId, reason: $reason) { ${PUBLISH_FIELDS} }
  }
`;

export const UNPUBLISH_EXAM_RESULTS = gql<{ unpublishExamResults: ExamPublishStateT }, { examId: string }>`
  mutation UnpublishExamResults($examId: String!) {
    unpublishExamResults(examId: $examId) { ${PUBLISH_FIELDS} }
  }
`;

// ---- Telegram bot link (TB-1, D-#1666) --------------------------------------
export interface TelegramLinkT {
  linked: boolean;
  available: boolean;
  tgUsername: string | null;
  linkedAt: string | null;
}

export const MY_TELEGRAM_LINK = gql<{ myTelegramLink: TelegramLinkT }, Record<string, never>>`
  query MyTelegramLink {
    myTelegramLink { linked available tgUsername linkedAt }
  }
`;

export const CREATE_TELEGRAM_LINK = gql<{ createTelegramLink: { url: string; expiresAt: string } }, Record<string, never>>`
  mutation CreateTelegramLink {
    createTelegramLink { url expiresAt }
  }
`;

export const UNLINK_TELEGRAM = gql<{ unlinkTelegram: boolean }, Record<string, never>>`
  mutation UnlinkTelegram {
    unlinkTelegram
  }
`;

// Exam UX job A: Setup → who receives returned scripts (exam_results:settings; the server checks the holder).
export const SET_EXAM_SCRIPT_RECEIVER = gql<
  { setExamScriptReceiver: { id: string; scriptReceiverUserId: string | null } },
  { examId: string; userId?: string | null }
>`
  mutation SetExamScriptReceiver($examId: String!, $userId: String) {
    setExamScriptReceiver(examId: $examId, userId: $userId) { id scriptReceiverUserId }
  }
`;

// --- Student list (students:directory) --------------------------------------

export interface StudentListClassT {
  classId: string;
  level: number | null;
  count: number | null;
  sections: { sectionId: string; nameBn: string | null }[] | null;
}

export interface StudentListRowT {
  id: string;
  schoolId: string | null;
  name: string | null;
  nameBn: string | null;
  classId: string | null;
  classLevel: number | null;
  classNameBn: string | null;
  sectionId: string | null;
  sectionCode: string | null;
  sectionNameBn: string | null;
}

export interface StudentListCardT extends StudentListRowT {
  gender: string | null;
  classTeacherName: string | null;
  quranGroupNameBn: string | null;
  quranGroupLevel: string | null;
  quranGroupGender: string | null;
  arabicGroupNameBn: string | null;
  arabicGroupLevel: string | null;
  arabicGroupGender: string | null;
  canOpenProfile: boolean | null;
}

export const STUDENT_LIST_CLASSES_QUERY = gql<{ studentListClasses: StudentListClassT[] | null }, Record<string, never>>`
  query StudentListClasses {
    studentListClasses {
      classId
      level
      count
      sections {
        sectionId
        nameBn
      }
    }
  }
`;

export const STUDENT_LIST_PAGE_QUERY = gql<
  { studentListPage: { rows: StudentListRowT[]; total: number; page: number; pageSize: number } | null },
  { classId: string | null; sectionId: string | null; search: string | null; page: number }
>`
  query StudentListPage($classId: String, $sectionId: String, $search: String, $page: Int) {
    studentListPage(classId: $classId, sectionId: $sectionId, search: $search, page: $page) {
      total
      page
      pageSize
      rows {
        id
        schoolId
        name
        nameBn
        classId
        classLevel
        classNameBn
        sectionId
        sectionCode
        sectionNameBn
      }
    }
  }
`;

export const STUDENT_LIST_CARD_QUERY = gql<{ studentListCard: StudentListCardT | null }, { studentId: string }>`
  query StudentListCard($studentId: String!) {
    studentListCard(studentId: $studentId) {
      id
      schoolId
      name
      nameBn
      classId
      classLevel
      classNameBn
      sectionId
      sectionCode
      sectionNameBn
      gender
      classTeacherName
      quranGroupNameBn
      quranGroupLevel
      quranGroupGender
      arabicGroupNameBn
      arabicGroupLevel
      arabicGroupGender
      canOpenProfile
    }
  }
`;
