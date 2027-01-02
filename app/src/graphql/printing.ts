/**
 * Print queue operations (PQ-3/PQ-4, D-#281) — one queue for everything the Office
 * prints. Teachers file requests (`tracker:write`) and may withdraw their own while
 * REQUESTED; the Office works the queue (`roster:manage`).
 */
import { gql } from "urql";

export interface PrintFileT {
  id: string;
  name: string;
  mime: string;
}

export interface PrintRequestT {
  id: string;
  title: string;
  purpose: string;
  sourceType: string;
  setId: string | null;
  contentArtifactId: string | null;
  fileIds: string[];
  files: PrintFileT[];
  linkUrl: string | null;
  /** AL-4: the homework paper of a MASTERY_PAPER job — opens /pdf/mastery-homework/:id. */
  masteryPaperId: string | null;
  /** EF-5: the FINAL exam paper for an EXAM_PAPER job — opens /pdf/exam-paper/:id. */
  examPaperDraftId: string | null;
  /** EF-5: the paper was reopened after this job printed — the printed copies are stale. */
  examPaperStale: boolean;
  copiesChanges: Array<{ from: number; to: number; reason: string; at: string }>;
  envelopeName: string | null;
  storageLocation: string | null;
  colour: string;
  sides: string;
  copies: number;
  /** D-#294: FIXED (typed number) | CLASS_PRESENT (per student present on the use day)
   *  | CLASS_ENROLLED (EF-5: every active student of the class, "ভর্তি অনুযায়ী"). */
  copiesMode: string;
  copiesClassId: string | null;
  copiesClassLevel: number | null;
  /** Set when the count is ONE section of that class (a বালক/বালিকা job), else null. */
  copiesSectionNameBn: string | null;
  /** Resolved count for CLASS_PRESENT jobs; null while the use day's attendance is pending. */
  effectiveCopies: number | null;
  copiesPending: boolean;
  neededByKey: string | null;
  /** D-#362: the job's own class/section — the reprint history groups and labels by it. */
  classId: string | null;
  classLevel: number | null;
  sectionId: string | null;
  sectionNameBn: string | null;
  subject: string | null;
  /** PQ-5: set when this job prints a CLASS TEST's paper — cancelling it retires the
   *  exam too, so the queue confirms with that spelled out (D-#628). */
  classTestId: string | null;
  notes: string | null;
  status: string;
  requestedBy: string;
  requesterName: string | null;
  requestedAt: string;
  printedAt: string | null;
  deliveredAt: string | null;
  cancelReason: string | null;
}

const PRINT_REQUEST_FIELDS = `
  id title purpose sourceType setId contentArtifactId fileIds linkUrl masteryPaperId
  examPaperDraftId examPaperStale envelopeName storageLocation
  copiesChanges { from to reason at }
  files { id name mime }
  colour sides copies copiesMode copiesClassId copiesClassLevel copiesSectionNameBn effectiveCopies copiesPending
  neededByKey classId classLevel sectionId sectionNameBn subject classTestId notes status
  requestedBy requesterName requestedAt printedAt deliveredAt cancelReason
`;

/** One PAGE of a queue bucket (D-#461). The active buckets stay oldest-first (the order
 *  the Office works them); DELIVERED/CANCELLED are newest-first. Requires roster:manage.
 *  D-#1010: `sort: "CLASS"` orders the two work buckets Nursery → KG → Class 1…5. */
export const PRINT_QUEUE_QUERY = gql<
  { printQueue: { items: PrintRequestT[]; total: number; hasMore: boolean } },
  { status: string; limit?: number | null; offset?: number | null; sort?: "ARRIVAL" | "CLASS" | null }
>`
  query PrintQueue($status: String!, $limit: Int, $offset: Int, $sort: String) {
    printQueue(status: $status, limit: $limit, offset: $offset, sort: $sort) {
      items { ${PRINT_REQUEST_FIELDS} }
      total
      hasMore
    }
  }
`;

/** The caller's own requests, newest first. */
export const MY_PRINT_REQUESTS_QUERY = gql<{ myPrintRequests: PrintRequestT[] }, { limit?: number | null }>`
  query MyPrintRequests($limit: Int) {
    myPrintRequests(limit: $limit) { ${PRINT_REQUEST_FIELDS} }
  }
`;

/** D-#761: the caller's own requests, PAGED. `active`: true = in flight
 *  (REQUESTED/PRINTED), false = past (delivered/cancelled). */
export const MY_PRINT_REQUESTS_PAGE_QUERY = gql<
  { myPrintRequestsPage: { rows: PrintRequestT[]; total: number; page: number; pageSize: number } },
  { active?: boolean | null; page?: number | null; pageSize?: number | null }
>`
  query MyPrintRequestsPage($active: Boolean, $page: Int, $pageSize: Int) {
    myPrintRequestsPage(active: $active, page: $page, pageSize: $pageSize) {
      total page pageSize
      rows { ${PRINT_REQUEST_FIELDS} }
    }
  }
`;

export interface CreatePrintRequestVars {
  title: string;
  purpose: string;
  sourceType: string;
  setId?: string | null;
  contentArtifactId?: string | null;
  fileIds?: string[] | null;
  linkUrl?: string | null;
  /** AL-5: a class homework paper (sourceType MASTERY_PAPER) — "প্রিন্টে পাঠান"; locks its items. */
  masteryPaperId?: string | null;
  /** Mandatory — the Office cannot start a job without these. */
  colour: string;
  sides: string;
  copies: number;
  /** D-#294: FIXED (default) | CLASS_PRESENT (+ copiesClassId). */
  copiesMode?: string | null;
  copiesClassId?: string | null;
  neededByKey: string;
  classId?: string | null;
  sectionId?: string | null;
  subject?: string | null;
  notes?: string | null;
}

export const CREATE_PRINT_REQUEST = gql<{ createPrintRequest: PrintRequestT }, CreatePrintRequestVars>`
  mutation CreatePrintRequest(
    $title: String!, $purpose: String!, $sourceType: String!,
    $setId: String, $contentArtifactId: String, $fileIds: [String!], $linkUrl: String, $masteryPaperId: String,
    $colour: String!, $sides: String!, $copies: Int!, $copiesMode: String, $copiesClassId: String,
    $neededByKey: String!,
    $classId: String, $sectionId: String, $subject: String, $notes: String
  ) {
    createPrintRequest(
      title: $title, purpose: $purpose, sourceType: $sourceType,
      setId: $setId, contentArtifactId: $contentArtifactId, fileIds: $fileIds, linkUrl: $linkUrl, masteryPaperId: $masteryPaperId,
      colour: $colour, sides: $sides, copies: $copies, copiesMode: $copiesMode, copiesClassId: $copiesClassId,
      neededByKey: $neededByKey,
      classId: $classId, sectionId: $sectionId, subject: $subject, notes: $notes
    ) { ${PRINT_REQUEST_FIELDS} }
  }
`;

export const MARK_PRINT_REQUEST_PRINTED = gql<
  { markPrintRequestPrinted: PrintRequestT },
  { id: string; copies?: number | null }
>`
  mutation MarkPrintRequestPrinted($id: String!, $copies: Int) {
    markPrintRequestPrinted(id: $id, copies: $copies) { ${PRINT_REQUEST_FIELDS} }
  }
`;

/** D-#294: the sidebar badge counts — pending printing / pending delivery. */
export const PRINT_QUEUE_COUNTS = gql<{ printQueueCounts: { requested: number; printed: number } }, Record<string, never>>`
  query PrintQueueCounts {
    printQueueCounts { requested printed }
  }
`;

export const MARK_PRINT_REQUEST_DELIVERED = gql<{ markPrintRequestDelivered: PrintRequestT }, { id: string }>`
  mutation MarkPrintRequestDelivered($id: String!) {
    markPrintRequestDelivered(id: $id) { ${PRINT_REQUEST_FIELDS} }
  }
`;

// ---------------------------------------------------------------------------
// D-#362 — reprint history: find what was already printed, send it again
// ---------------------------------------------------------------------------

export interface PrintHistoryRowT {
  key: string;
  /** The most recent print of this document — what a reprint clones. */
  latest: PrintRequestT;
  printCount: number;
  lastPrintedAt: string;
  firstPrintedAt: string;
  requesterNames: string[];
  /** PQ-7: index-aligned with `requesterNames` — the teacher filter keys off these. */
  requesterIds: string[];
  /** PQ-8: the class the ROW is for — the job's own class, else the class its copy count
   *  follows. Browse by this, not `latest.classId`: only the class-test path sets that. */
  classId: string | null;
  classLevel: number | null;
  /** PQ-9: every job behind the row — what the tag mutation is called with. */
  jobIds: string[];
  /** PQ-9: read out of the job's own file name / title, present only on an untagged row.
   *  A pre-fill for the tag control; `suggestionEvidence` is the text it came from. */
  suggestedClassId: string | null;
  suggestedClassLevel: number | null;
  suggestedSubject: string | null;
  suggestionEvidence: string | null;
}

/** Already-printed jobs, ONE ROW PER DOCUMENT, ordered class → subject → purpose →
 *  newest print. The Office sees everyone's; a teacher sees only their own (server-side
 *  scope — there is no argument to widen it).
 *
 *  PQ-7: `fromKey`/`toKey` narrow the PRINTED-ON window server-side (applied to the jobs
 *  before grouping); `truncated` reports a page cut short instead of hiding it. */
export const PRINT_HISTORY_QUERY = gql<
  { printHistory: { rows: PrintHistoryRowT[]; scannedCapped: boolean; truncated: boolean; totalRows: number } },
  {
    classId?: string | null;
    subject?: string | null;
    purpose?: string | null;
    requestedBy?: string | null;
    fromKey?: string | null;
    toKey?: string | null;
    limit?: number | null;
  }
>`
  query PrintHistory(
    $classId: String, $subject: String, $purpose: String,
    $requestedBy: String, $fromKey: String, $toKey: String, $limit: Int
  ) {
    printHistory(
      classId: $classId, subject: $subject, purpose: $purpose,
      requestedBy: $requestedBy, fromKey: $fromKey, toKey: $toKey, limit: $limit
    ) {
      scannedCapped
      truncated
      totalRows
      rows {
        key printCount lastPrintedAt firstPrintedAt requesterNames requesterIds classId classLevel
        jobIds suggestedClassId suggestedClassLevel suggestedSubject suggestionEvidence
        latest { ${PRINT_REQUEST_FIELDS} }
      }
    }
  }
`;

/** D-#761: the history, PAGED — every document reachable, `total` the real count. The
 *  class/subject/purpose chips and the Office teacher chip (`printedBy`) narrow
 *  server-side now, since one page is not enough to filter on. */
export const PRINT_HISTORY_PAGE_QUERY = gql<
  { printHistoryPage: { rows: PrintHistoryRowT[]; total: number; page: number; pageSize: number } },
  {
    classId?: string | null;
    noClass?: boolean | null;
    subject?: string | null;
    purpose?: string | null;
    printedBy?: string | null;
    fromKey?: string | null;
    toKey?: string | null;
    page?: number | null;
    pageSize?: number | null;
  }
>`
  query PrintHistoryPage(
    $classId: String, $noClass: Boolean, $subject: String, $purpose: String,
    $printedBy: String, $fromKey: String, $toKey: String, $page: Int, $pageSize: Int
  ) {
    printHistoryPage(
      classId: $classId, noClass: $noClass, subject: $subject, purpose: $purpose,
      printedBy: $printedBy, fromKey: $fromKey, toKey: $toKey, page: $page, pageSize: $pageSize
    ) {
      total page pageSize
      rows {
        key printCount lastPrintedAt firstPrintedAt requesterNames requesterIds classId classLevel
        jobIds suggestedClassId suggestedClassLevel suggestedSubject suggestionEvidence
        latest { ${PRINT_REQUEST_FIELDS} }
      }
    }
  }
`;

export interface PrintHistoryFacetsT {
  classes: Array<{ classId: string; classLevel: number | null }>;
  hasNoClass: boolean;
  subjects: string[];
  purposes: string[];
  requesters: Array<{ id: string; name: string }>;
}

/** D-#761: the chip options for the paged history, over the whole printed-on window. */
export const PRINT_HISTORY_FACETS_QUERY = gql<
  { printHistoryFacets: PrintHistoryFacetsT },
  { fromKey?: string | null; toKey?: string | null }
>`
  query PrintHistoryFacets($fromKey: String, $toKey: String) {
    printHistoryFacets(fromKey: $fromKey, toKey: $toKey) {
      classes { classId classLevel }
      hasNoClass subjects purposes
      requesters { id name }
    }
  }
`;

/** PQ-9: name the class/subject a historical job was for. Pass the row's whole `jobIds`
 *  list — the row is a document, not a single print. Omitting an argument leaves that
 *  field alone; passing null clears it. */
export const TAG_PRINT_REQUESTS = gql<
  { tagPrintRequests: PrintRequestT[] },
  { ids: string[]; classId?: string | null; sectionId?: string | null; subject?: string | null }
>`
  mutation TagPrintRequests($ids: [String!]!, $classId: String, $sectionId: String, $subject: String) {
    tagPrintRequests(ids: $ids, classId: $classId, sectionId: $sectionId, subject: $subject) {
      id
    }
  }
`;

/** Re-queue an already-printed job — same source, no re-upload — for a new use date. */
export const REPRINT_PRINT_REQUEST = gql<
  { reprintPrintRequest: PrintRequestT },
  {
    id: string;
    neededByKey: string;
    copies?: number | null;
    /** D-#294: omitted keeps the original's mode; FIXED makes `copies` the count. */
    copiesMode?: string | null;
    notes?: string | null;
  }
>`
  mutation ReprintPrintRequest(
    $id: String!, $neededByKey: String!, $copies: Int, $copiesMode: String, $notes: String
  ) {
    reprintPrintRequest(
      id: $id, neededByKey: $neededByKey, copies: $copies, copiesMode: $copiesMode, notes: $notes
    ) {
      ${PRINT_REQUEST_FIELDS}
    }
  }
`;

/** EF-5: the Office changes a REQUESTED job's copies — a reason is mandatory. printing:process. */
export const ADJUST_PRINT_COPIES = gql<
  { adjustPrintCopies: PrintRequestT },
  { id: string; copies: number; reason: string }
>`
  mutation AdjustPrintCopies($id: String!, $copies: Int!, $reason: String!) {
    adjustPrintCopies(id: $id, copies: $copies, reason: $reason) { ${PRINT_REQUEST_FIELDS} }
  }
`;

/** EF-5: the envelope name and where it is kept. printing:process. */
export const SET_PRINT_ENVELOPE = gql<
  { setPrintEnvelope: PrintRequestT },
  { id: string; envelopeName?: string | null; storageLocation?: string | null }
>`
  mutation SetPrintEnvelope($id: String!, $envelopeName: String, $storageLocation: String) {
    setPrintEnvelope(id: $id, envelopeName: $envelopeName, storageLocation: $storageLocation) { ${PRINT_REQUEST_FIELDS} }
  }
`;

export const CANCEL_PRINT_REQUEST = gql<
  { cancelPrintRequest: PrintRequestT },
  { id: string; reason?: string | null }
>`
  mutation CancelPrintRequest($id: String!, $reason: String) {
    cancelPrintRequest(id: $id, reason: $reason) { ${PRINT_REQUEST_FIELDS} }
  }
`;
