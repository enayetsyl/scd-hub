/**
 * Routine versions — typed urql documents for the server resolvers.
 * 
 * These mirror server/src/modules/routine/resolvers/routineVersions.ts exactly.
 * Field selections are kept to what each screen renders (list vs detail variants).
 */
import { gql } from "urql";

export interface RoutineVersionSlotT {
  id: string;
  dayOfWeek: string;
  periodNumber: number;
  startMinutes: number | null;
  endMinutes: number | null;
  sectionId: string | null;
  sectionName: string | null;
  subjectGroupId: string | null;
  subjectGroupName: string | null;
  subject: string;
  track: string;
  isBreak: boolean;
  teacherId: string | null;
  teacherName: string | null;
  roomId: string | null;
  roomName: string | null;
}

export interface RoutineVersionPeriodT {
  periodNumber: number;
  startMinutes: number;
  endMinutes: number;
  durationMin: number;
  isBreak: boolean;
  track: string;
  nameBn: string;
}

export interface RoutineVersionPeriodListT {
  audienceKey: string;
  periods: RoutineVersionPeriodT[];
}

export interface RoutineVersionT {
  id: string;
  academicYearId: string;
  number: number | null;
  title: string;
  note: string;
  effectiveFrom: string;
  status: string;
  state: string | null;
  createdBy: string;
  publishedBy: string | null;
  publishedAt: string | null;
  slots: RoutineVersionSlotT[];
  periodLists: RoutineVersionPeriodListT[];
}

export interface RoutineSlotChangeT {
  before: RoutineVersionSlotT | null;
  after: RoutineVersionSlotT | null;
  fields: string[];
}

export interface RoutineVersionChangesT {
  previousVersionId: string | null;
  previousNumber: number | null;
  added: RoutineVersionSlotT[];
  removed: RoutineVersionSlotT[];
  changed: RoutineSlotChangeT[];
}

// Query: List versions for an academic year
export const ROUTINE_VERSIONS_QUERY = gql<
  { routineVersions: RoutineVersionT[] },
  { academicYearId: string }
>`
  query RoutineVersions($academicYearId: String!) {
    routineVersions(academicYearId: $academicYearId) {
      id
      academicYearId
      number
      title
      note
      effectiveFrom
      status
      state
      createdBy
      publishedBy
      publishedAt
      # IMPORTANT: Do NOT ask for slots or periodLists here (they are big)
    }
  }
`;

// Query: Get single version details
export const ROUTINE_VERSION_QUERY = gql<
  { routineVersion: RoutineVersionT },
  { id: string }
>`
  query RoutineVersion($id: String!) {
    routineVersion(id: $id) {
      id
      academicYearId
      number
      title
      note
      effectiveFrom
      status
      state
      createdBy
      publishedBy
      publishedAt
      # Include slots and periodLists for detail view
      slots {
        id
        dayOfWeek
        periodNumber
        startMinutes
        endMinutes
        sectionId
        sectionName
        subjectGroupId
        subjectGroupName
        subject
        track
        isBreak
        teacherId
        teacherName
        roomId
        roomName
      }
      periodLists {
        audienceKey
        periods {
          periodNumber
          startMinutes
          endMinutes
          durationMin
          isBreak
          track
          nameBn
        }
      }
    }
  }
`;

// Query: Get version changes (diff between versions)
export const ROUTINE_VERSION_CHANGES_QUERY = gql<
  { routineVersionChanges: RoutineVersionChangesT },
  { id: string }
>`
  query RoutineVersionChanges($id: String!) {
    routineVersionChanges(id: $id) {
      previousVersionId
      previousNumber
      added {
        id
        dayOfWeek
        periodNumber
        startMinutes
        endMinutes
        sectionId
        sectionName
        subjectGroupId
        subjectGroupName
        subject
        track
        isBreak
        teacherId
        teacherName
        roomId
        roomName
      }
      removed {
        id
        dayOfWeek
        periodNumber
        startMinutes
        endMinutes
        sectionId
        sectionName
        subjectGroupId
        subjectGroupName
        subject
        track
        isBreak
        teacherId
        teacherName
        roomId
        roomName
      }
      changed {
        before {
          id
          dayOfWeek
          periodNumber
          startMinutes
          endMinutes
          sectionId
          sectionName
          subjectGroupId
          subjectGroupName
          subject
          track
          isBreak
          teacherId
          teacherName
          roomId
          roomName
        }
        after {
          id
          dayOfWeek
          periodNumber
          startMinutes
          endMinutes
          sectionId
          sectionName
          subjectGroupId
          subjectGroupName
          subject
          track
          isBreak
          teacherId
          teacherName
          roomId
          roomName
        }
        fields
      }
    }
  }
`;

// Query: Get user's own slots in a version
export const MY_ROUTINE_IN_VERSION_QUERY = gql<
  { myRoutineInVersion: RoutineVersionSlotT[] },
  { id: string }
>`
  query MyRoutineInVersion($id: String!) {
    myRoutineInVersion(id: $id) {
      id
      dayOfWeek
      periodNumber
      startMinutes
      endMinutes
      sectionId
      sectionName
      subjectGroupId
      subjectGroupName
      subject
      track
      isBreak
      teacherId
      teacherName
      roomId
      roomName
    }
  }
`;

// Mutation: Create new routine version (draft)
export const CREATE_ROUTINE_VERSION = gql<
  { createRoutineVersion: RoutineVersionT },
  { academicYearId: string; title: string; note?: string | null; effectiveFrom: string }
>`
  mutation CreateRoutineVersion($academicYearId: String!, $title: String!, $note: String, $effectiveFrom: String!) {
    createRoutineVersion(academicYearId: $academicYearId, title: $title, note: $note, effectiveFrom: $effectiveFrom) {
      id
      academicYearId
      number
      title
      note
      effectiveFrom
      status
      state
      createdBy
      publishedBy
      publishedAt
    }
  }
`;

// Mutation: Update routine version (draft only)
export const UPDATE_ROUTINE_VERSION = gql<
  { updateRoutineVersion: RoutineVersionT },
  { id: string; title?: string | null; note?: string | null; effectiveFrom?: string | null }
>`
  mutation UpdateRoutineVersion($id: String!, $title: String, $note: String, $effectiveFrom: String) {
    updateRoutineVersion(id: $id, title: $title, note: $note, effectiveFrom: $effectiveFrom) {
      id
      academicYearId
      number
      title
      note
      effectiveFrom
      status
      state
      createdBy
      publishedBy
      publishedAt
    }
  }
`;

// Mutation: Publish routine version
export const PUBLISH_ROUTINE_VERSION = gql<
  { publishRoutineVersion: RoutineVersionT },
  { id: string }
>`
  mutation PublishRoutineVersion($id: String!) {
    publishRoutineVersion(id: $id) {
      id
      academicYearId
      number
      title
      note
      effectiveFrom
      status
      state
      createdBy
      publishedBy
      publishedAt
    }
  }
`;