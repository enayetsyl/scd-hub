/** Giving out books and supplies (docs/prd-distribution.md): the shared contract. */
export const ARABIC_BOOKS = ["BOOK_1", "BOOK_2", "BOOK_3", "QURANIC", "QAIDA"] as const;
export const ITEM_KEY_RE = /^[a-z][a-z0-9]{0,19}$/;
export const MAX_CHILD_QTY = 99;
export const MAX_HANDOVER_QTY = 999;
export const MAX_ENTRIES = 200;

export interface DistributionItem { key: string; nameBn: string; order: number; active: boolean }
export interface DistributionNumber { itemKey: string; qty: number }
export interface DistributionItemTotal { itemKey: string; planned: number; given: number; missing: number }
export interface DistributionSectionSummary {
  sectionId: string; classLevel: number; sectionNameBn: string;
  teacherId: string | null; teacherName: string | null; childCount: number;
  totals: DistributionItemTotal[]; planned: number; given: number; missing: number;
  childrenMissing: number; // children with at least one thing missing
  waitingToReceive: number; // OUT hand-overs in SENT
  waitingReturns: number; // BACK hand-overs in SENT
}
export interface DistributionOverview {
  planId: string; academicYearId: string; yearLabel: string;
  items: DistributionItem[]; // all, in order, inactive too
  sections: DistributionSectionSummary[]; totals: DistributionItemTotal[];
}
export interface DistributionCell { itemKey: string; planned: number; given: number; missing: number; exception: boolean }
export interface DistributionChildRow {
  studentId: string; schoolId: string; name: string; // nameBn || name
  arabicBook: string | null; cells: DistributionCell[]; // active items only, in item order
}
/** A child who has left the school but still has something booked: only to be corrected. */
export interface DistributionLeftChild { studentId: string; schoolId: string; name: string }
export interface DistributionSectionView {
  sectionId: string; classLevel: number; sectionNameBn: string;
  teacherId: string | null; // the chosen teacher only, null = class teacher
  teacherName: string | null; // the teacher in effect
  items: DistributionItem[]; numbers: DistributionNumber[]; children: DistributionChildRow[];
  leftChildren: DistributionLeftChild[]; canWrite: boolean;
}
export interface DistributionAccountLine {
  itemKey: string; needed: number; taken: number; waiting: number;
  given: number; returned: number; returnWaiting: number; left: number;
}
export interface DistributionAmount {
  givenCount: number; givenTaka: number; toGetCount: number; toGetTaka: number;
  noPriceCount: number; // pieces (given or to get) whose price is not known
}
export interface DistributionAccount {
  sectionId: string; items: DistributionItem[]; lines: DistributionAccountLine[];
  amount: DistributionAmount | null; // the section's active children; null without view_all
}
export interface DistributionMissingRow {
  studentId: string; schoolId: string; name: string; sectionId: string;
  classLevel: number; sectionNameBn: string; itemKey: string; planned: number; given: number; missing: number;
}
export interface DistributionEntryRow {
  id: string; itemKey: string; kind: "GIVE" | "FIX"; qty: number; totalAfter: number;
  byName: string; at: string; classLevel: number | null; sectionNameBn: string | null;
  arabicBook: string | null; reasonBn: string | null;
}
export interface DistributionChild {
  studentId: string; schoolId: string; name: string; sectionId: string;
  classLevel: number; sectionNameBn: string; arabicBook: string | null; items: DistributionItem[];
  cells: DistributionCell[]; // active items, plus inactive ones with given > 0
  entries: DistributionEntryRow[]; // newest first, at most 200 by the write rule
  active: boolean; // false = has left the school
  canWrite: boolean;
  amount: DistributionAmount | null;
}
export interface DistributionHandoverLine { itemKey: string; qty: number; confirmedQty: number | null }
export interface DistributionHandoverRow {
  id: string; sectionId: string; classLevel: number; sectionNameBn: string;
  kind: "OUT" | "BACK"; status: "SENT" | "CONFIRMED" | "CANCELLED"; lines: DistributionHandoverLine[];
  sentByName: string; sentAt: string; noteBn: string | null; confirmedByName: string | null; confirmedAt: string | null;
  cancelledByName: string | null; cancelledAt: string | null; cancelReasonBn: string | null;
  hasDifference: boolean; canConfirm: boolean; canCancel: boolean;
}
export interface DistributionGiveConflict {
  studentId: string; reason: "CHANGED" | "OVER" | "NOT_IN_SECTION"; givenNow: number; planned: number;
}
export interface DistributionGiveResult { savedCount: number; alreadyCount: number; conflicts: DistributionGiveConflict[] }
