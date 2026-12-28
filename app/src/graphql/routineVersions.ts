/**
 * Routine versions — typed urql documents
 * (server/src/modules/routine/resolvers/routineVersions.ts).
 */
import { gql } from "urql";

export type RoutineVersionState = "UPCOMING" | "LIVE" | "SUPERSEDED";

/** A frozen slot. It has no id; exactly one of sectionId / subjectGroupId is set. */
export interface RoutineVersionSlotT {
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

export interface RoutineVersionHeadT {
  id: string;
  academicYearId: string;
  /** Null on a draft. */
  number: number | null;
  title: string;
  note: string;
  /** ISO instant of the start day. */
  effectiveFrom: string;
  status: "DRAFT" | "PUBLISHED";
  /** Null on a draft. */
  state: RoutineVersionState | null;
}

export interface RoutineVersionT extends RoutineVersionHeadT {
  /** Every slot with routine:view_all, otherwise only the caller's own. Empty on a draft. */
  slots: RoutineVersionSlotT[];
}

export interface RoutineVersionChangesT {
  previousVersionId: string | null;
  previousNumber: number | null;
  added: RoutineVersionSlotT[];
  removed: RoutineVersionSlotT[];
  changed: { before: RoutineVersionSlotT; after: RoutineVersionSlotT; fields: string[] }[];
}

const HEAD_FIELDS = `id academicYearId number title note effectiveFrom status state`;

const SLOT_FIELDS = `
  dayOfWeek periodNumber startMinutes endMinutes
  sectionId sectionName subjectGroupId subjectGroupName
  subject track isBreak teacherId teacherName roomId roomName
`;

/** No slots or period lists here: they are big. */
export const ROUTINE_VERSIONS_QUERY = gql<{ routineVersions: RoutineVersionHeadT[] }, { academicYearId: string }>`
  query RoutineVersions($academicYearId: String!) {
    routineVersions(academicYearId: $academicYearId) { ${HEAD_FIELDS} }
  }
`;

export const ROUTINE_VERSION_QUERY = gql<{ routineVersion: RoutineVersionT }, { id: string }>`
  query RoutineVersion($id: String!) {
    routineVersion(id: $id) { ${HEAD_FIELDS} slots { ${SLOT_FIELDS} } }
  }
`;

/** routine:view_all, published versions only. */
export const ROUTINE_VERSION_CHANGES_QUERY = gql<{ routineVersionChanges: RoutineVersionChangesT }, { id: string }>`
  query RoutineVersionChanges($id: String!) {
    routineVersionChanges(id: $id) {
      previousVersionId
      previousNumber
      added { ${SLOT_FIELDS} }
      removed { ${SLOT_FIELDS} }
      changed { before { ${SLOT_FIELDS} } after { ${SLOT_FIELDS} } fields }
    }
  }
`;

export const CREATE_ROUTINE_VERSION = gql<
  { createRoutineVersion: RoutineVersionHeadT },
  { academicYearId: string; title: string; note?: string | null; effectiveFrom: string }
>`
  mutation CreateRoutineVersion($academicYearId: String!, $title: String!, $note: String, $effectiveFrom: String!) {
    createRoutineVersion(academicYearId: $academicYearId, title: $title, note: $note, effectiveFrom: $effectiveFrom) {
      ${HEAD_FIELDS}
    }
  }
`;

export const UPDATE_ROUTINE_VERSION = gql<
  { updateRoutineVersion: RoutineVersionHeadT },
  { id: string; title?: string | null; note?: string | null; effectiveFrom?: string | null }
>`
  mutation UpdateRoutineVersion($id: String!, $title: String, $note: String, $effectiveFrom: String) {
    updateRoutineVersion(id: $id, title: $title, note: $note, effectiveFrom: $effectiveFrom) { ${HEAD_FIELDS} }
  }
`;

export const PUBLISH_ROUTINE_VERSION = gql<{ publishRoutineVersion: RoutineVersionHeadT }, { id: string }>`
  mutation PublishRoutineVersion($id: String!) {
    publishRoutineVersion(id: $id) { ${HEAD_FIELDS} }
  }
`;
