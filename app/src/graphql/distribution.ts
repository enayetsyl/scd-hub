/**
 * Typed GraphQL operations for giving out books and supplies (server/src/modules/distribution).
 * Hand-written to mirror the resolvers and types.ts exactly.
 */
import { gql } from "urql";

type NoVars = Record<string, never>;

export interface DistributionItemT { key: string; nameBn: string; order: number; active: boolean }
export interface DistributionNumberT { itemKey: string; qty: number }
export interface DistributionItemTotalT { itemKey: string; planned: number; given: number; missing: number }
export interface DistributionSectionSummaryT {
  sectionId: string; classLevel: number; sectionNameBn: string;
  teacherId: string | null; teacherName: string | null; childCount: number;
  totals: DistributionItemTotalT[]; planned: number; given: number; missing: number;
  childrenMissing: number; // children with at least one thing missing
  waitingToReceive: number; // OUT hand-overs in SENT
  waitingReturns: number; // BACK hand-overs in SENT
}
export interface DistributionOverviewT {
  planId: string; academicYearId: string; yearLabel: string;
  items: DistributionItemT[]; // all, in order, inactive too
  sections: DistributionSectionSummaryT[]; totals: DistributionItemTotalT[];
}
export interface DistributionCellT { itemKey: string; planned: number; given: number; missing: number; exception: boolean }
export interface DistributionChildRowT {
  studentId: string; schoolId: string; name: string; // nameBn || name
  arabicBook: string | null; cells: DistributionCellT[]; // active items only, in item order
}
export interface DistributionLeftChildT { studentId: string; schoolId: string; name: string }
export interface DistributionSectionViewT {
  sectionId: string; classLevel: number; sectionNameBn: string;
  teacherId: string | null; // the chosen teacher only, null = class teacher
  teacherName: string | null; // the teacher in effect
  items: DistributionItemT[]; numbers: DistributionNumberT[]; children: DistributionChildRowT[];
  leftChildren: DistributionLeftChildT[]; // have left the school, total not 0
  canWrite: boolean;
}
export interface DistributionAccountLineT {
  itemKey: string; needed: number; taken: number; waiting: number;
  given: number; returned: number; returnWaiting: number; left: number;
}
/** Information only: nothing of it reaches fees. */
export interface DistributionAmountT {
  givenCount: number; givenTaka: number; toGetCount: number; toGetTaka: number; noPriceCount: number;
}
export interface DistributionAccountT {
  sectionId: string; items: DistributionItemT[]; lines: DistributionAccountLineT[];
  amount: DistributionAmountT | null;
}
export interface DistributionMissingRowT {
  studentId: string; schoolId: string; name: string; sectionId: string;
  classLevel: number; sectionNameBn: string; itemKey: string; planned: number; given: number; missing: number;
}
export interface DistributionEntryT {
  id: string; itemKey: string; kind: "GIVE" | "FIX"; qty: number; totalAfter: number;
  byName: string; at: string; classLevel: number | null; sectionNameBn: string | null;
  arabicBook: string | null; reasonBn: string | null;
}
export interface DistributionChildT {
  studentId: string; schoolId: string; name: string; sectionId: string;
  classLevel: number; sectionNameBn: string; arabicBook: string | null; items: DistributionItemT[];
  cells: DistributionCellT[]; // active items, plus inactive ones with given > 0
  entries: DistributionEntryT[]; // newest first, at most 200 by the write rule
  active: boolean; // false = has left the school
  canWrite: boolean;
  amount: DistributionAmountT | null;
}
export interface DistributionHandoverLineT { itemKey: string; qty: number; confirmedQty: number | null }
export interface DistributionHandoverT {
  id: string; sectionId: string; classLevel: number; sectionNameBn: string;
  kind: "OUT" | "BACK"; status: "SENT" | "CONFIRMED" | "CANCELLED"; lines: DistributionHandoverLineT[];
  sentByName: string; sentAt: string; noteBn: string | null; confirmedByName: string | null; confirmedAt: string | null;
  cancelledByName: string | null; cancelledAt: string | null; cancelReasonBn: string | null;
  hasDifference: boolean; canConfirm: boolean; canCancel: boolean;
}
export interface DistributionGiveConflictT {
  studentId: string; reason: "CHANGED" | "OVER" | "NOT_IN_SECTION"; givenNow: number; planned: number;
}
export interface DistributionGiveResultT { savedCount: number; alreadyCount: number; conflicts: DistributionGiveConflictT[] }

export interface DistributionPriceClassT { classLevel: number; total: number; missingCount: number; rowCount: number }
export interface DistributionPriceItemT { key: string; nameBn: string; countByDefault: boolean }
export interface DistributionPriceHomeT {
  yearId: string; yearLabel: string;
  years: { id: string; label: string; current: boolean }[];
  classes: DistributionPriceClassT[]; items: DistributionPriceItemT[];
  nextYear: { id: string; label: string; hasPrices: boolean } | null;
}
export interface DistributionPriceRowT {
  id: string; classLevel: number; nameBn: string; price: number | null; itemKey: string | null;
  itemNameBn: string | null; countForChild: boolean; order: number; active: boolean; used: boolean; version: number;
}
export interface DistributionPriceChangeT {
  id: string; at: string; byName: string; what: string[]; priceFrom: number | null; priceTo: number | null;
  nameFrom: string | null; nameTo: string | null;
}
export interface DistributionPriceSaveT {
  id?: string | null; academicYearId: string; classLevel: number; nameBn: string; price: number | null;
  itemKey: string | null; countForChild: boolean; active: boolean; version?: number | null;
}

export interface DistributionPageT<T> { rows: T[]; total: number; page: number; pageSize: number }
export interface DistributionNumberInputT { itemKey: string; qty: number }
export interface DistributionGiveRowInputT { studentId: string; qty: number; givenBefore: number }

const ITEM = `key nameBn order active`;
const TOTAL = `itemKey planned given missing`;
const CELL = `itemKey planned given missing exception`;
const ENTRY = `id itemKey kind qty totalAfter byName at classLevel sectionNameBn arabicBook reasonBn`;
const AMOUNT = `givenCount givenTaka toGetCount toGetTaka noPriceCount`;
const HANDOVER = `id sectionId classLevel sectionNameBn kind status lines { itemKey qty confirmedQty }
  sentByName sentAt noteBn confirmedByName confirmedAt cancelledByName cancelledAt cancelReasonBn
  hasDifference canConfirm canCancel`;

// ---------------------------------------------------------------------------
// Queries
// ---------------------------------------------------------------------------

export const DISTRIBUTION_OVERVIEW = gql<{ distributionOverview: DistributionOverviewT | null }, NoVars>`
  query DistributionOverview {
    distributionOverview {
      planId academicYearId yearLabel
      items { ${ITEM} }
      sections {
        sectionId classLevel sectionNameBn teacherId teacherName childCount
        totals { ${TOTAL} }
        planned given missing childrenMissing waitingToReceive waitingReturns
      }
      totals { ${TOTAL} }
    }
  }
`;

export const DISTRIBUTION_SECTION = gql<{ distributionSection: DistributionSectionViewT }, { sectionId: string }>`
  query DistributionSection($sectionId: String!) {
    distributionSection(sectionId: $sectionId) {
      sectionId classLevel sectionNameBn teacherId teacherName canWrite
      items { ${ITEM} }
      numbers { itemKey qty }
      children { studentId schoolId name arabicBook cells { ${CELL} } }
      leftChildren { studentId schoolId name }
    }
  }
`;

export const DISTRIBUTION_ACCOUNT = gql<{ distributionAccount: DistributionAccountT }, { sectionId: string }>`
  query DistributionAccount($sectionId: String!) {
    distributionAccount(sectionId: $sectionId) {
      sectionId
      items { ${ITEM} }
      lines { itemKey needed taken waiting given returned returnWaiting left }
      amount { ${AMOUNT} }
    }
  }
`;

export const DISTRIBUTION_MISSING_PAGE = gql<
  { distributionMissingPage: DistributionPageT<DistributionMissingRowT> },
  { sectionId?: string | null; itemKey?: string | null; page?: number | null; pageSize?: number | null }
>`
  query DistributionMissingPage($sectionId: String, $itemKey: String, $page: Int, $pageSize: Int) {
    distributionMissingPage(sectionId: $sectionId, itemKey: $itemKey, page: $page, pageSize: $pageSize) {
      rows { studentId schoolId name sectionId classLevel sectionNameBn itemKey planned given missing }
      total page pageSize
    }
  }
`;

export const DISTRIBUTION_HANDOVERS_PAGE = gql<
  { distributionHandoversPage: DistributionPageT<DistributionHandoverT> },
  { sectionId?: string | null; page?: number | null; pageSize?: number | null }
>`
  query DistributionHandoversPage($sectionId: String, $page: Int, $pageSize: Int) {
    distributionHandoversPage(sectionId: $sectionId, page: $page, pageSize: $pageSize) {
      rows { ${HANDOVER} }
      total page pageSize
    }
  }
`;

export const DISTRIBUTION_CHILD = gql<{ distributionChild: DistributionChildT }, { studentId: string }>`
  query DistributionChild($studentId: String!) {
    distributionChild(studentId: $studentId) {
      studentId schoolId name sectionId classLevel sectionNameBn arabicBook canWrite active
      items { ${ITEM} }
      cells { ${CELL} }
      entries { ${ENTRY} }
      amount { ${AMOUNT} }
    }
  }
`;

export const DISTRIBUTION_PRICE_HOME = gql<
  { distributionPriceHome: DistributionPriceHomeT | null },
  { academicYearId?: string | null }
>`
  query DistributionPriceHome($academicYearId: String) {
    distributionPriceHome(academicYearId: $academicYearId) {
      yearId yearLabel
      years { id label current }
      classes { classLevel total missingCount rowCount }
      items { key nameBn countByDefault }
      nextYear { id label hasPrices }
    }
  }
`;

export const DISTRIBUTION_PRICES_PAGE = gql<
  { distributionPricesPage: DistributionPageT<DistributionPriceRowT> },
  { academicYearId: string; classLevel: number; page?: number | null; pageSize?: number | null }
>`
  query DistributionPricesPage($academicYearId: String!, $classLevel: Int!, $page: Int, $pageSize: Int) {
    distributionPricesPage(academicYearId: $academicYearId, classLevel: $classLevel, page: $page, pageSize: $pageSize) {
      rows { id classLevel nameBn price itemKey itemNameBn countForChild order active used version }
      total page pageSize
    }
  }
`;

export const DISTRIBUTION_PRICE_HISTORY_PAGE = gql<
  { distributionPriceHistoryPage: DistributionPageT<DistributionPriceChangeT> },
  { priceId: string; page?: number | null; pageSize?: number | null }
>`
  query DistributionPriceHistoryPage($priceId: String!, $page: Int, $pageSize: Int) {
    distributionPriceHistoryPage(priceId: $priceId, page: $page, pageSize: $pageSize) {
      rows { id at byName what priceFrom priceTo nameFrom nameTo }
      total page pageSize
    }
  }
`;

// ---------------------------------------------------------------------------
// Mutations
// ---------------------------------------------------------------------------

export const SAVE_DISTRIBUTION_PRICE = gql<{ saveDistributionPrice: boolean }, DistributionPriceSaveT>`
  mutation SaveDistributionPrice($id: String, $academicYearId: String!, $classLevel: Int!, $nameBn: String!, $price: Int, $itemKey: String, $countForChild: Boolean, $active: Boolean!, $version: Int) {
    saveDistributionPrice(id: $id, academicYearId: $academicYearId, classLevel: $classLevel, nameBn: $nameBn, price: $price, itemKey: $itemKey, countForChild: $countForChild, active: $active, version: $version)
  }
`;

export const MOVE_DISTRIBUTION_PRICE = gql<{ moveDistributionPrice: boolean }, { id: string; up: boolean }>`
  mutation MoveDistributionPrice($id: String!, $up: Boolean!) {
    moveDistributionPrice(id: $id, up: $up)
  }
`;

export const DELETE_DISTRIBUTION_PRICE = gql<{ deleteDistributionPrice: boolean }, { id: string }>`
  mutation DeleteDistributionPrice($id: String!) {
    deleteDistributionPrice(id: $id)
  }
`;

export const COPY_DISTRIBUTION_PRICES = gql<{ copyDistributionPrices: string }, { fromYearId: string }>`
  mutation CopyDistributionPrices($fromYearId: String!) {
    copyDistributionPrices(fromYearId: $fromYearId)
  }
`;

export const GIVE_DISTRIBUTION = gql<
  { giveDistribution: DistributionGiveResultT },
  { sectionId: string; itemKey: string; rows: DistributionGiveRowInputT[]; clientKey: string }
>`
  mutation GiveDistribution($sectionId: String!, $itemKey: String!, $rows: [DistributionGiveRowInput!]!, $clientKey: String!) {
    giveDistribution(sectionId: $sectionId, itemKey: $itemKey, rows: $rows, clientKey: $clientKey) {
      savedCount alreadyCount conflicts { studentId reason givenNow planned }
    }
  }
`;

export const SET_DISTRIBUTION_ARABIC_BOOK = gql<
  { setDistributionArabicBook: boolean },
  { studentId: string; book?: string | null }
>`
  mutation SetDistributionArabicBook($studentId: String!, $book: String) {
    setDistributionArabicBook(studentId: $studentId, book: $book)
  }
`;

export const CORRECT_DISTRIBUTION = gql<
  { correctDistribution: boolean },
  { studentId: string; itemKey: string; newTotal: number; givenBefore: number; reasonBn: string; clientKey: string }
>`
  mutation CorrectDistribution($studentId: String!, $itemKey: String!, $newTotal: Int!, $givenBefore: Int!, $reasonBn: String!, $clientKey: String!) {
    correctDistribution(studentId: $studentId, itemKey: $itemKey, newTotal: $newTotal, givenBefore: $givenBefore, reasonBn: $reasonBn, clientKey: $clientKey)
  }
`;

export const HAND_OVER_DISTRIBUTION = gql<
  { handOverDistribution: DistributionHandoverT },
  { sectionId: string; lines: DistributionNumberInputT[]; noteBn?: string | null; clientKey: string }
>`
  mutation HandOverDistribution($sectionId: String!, $lines: [DistributionNumberInput!]!, $noteBn: String, $clientKey: String!) {
    handOverDistribution(sectionId: $sectionId, lines: $lines, noteBn: $noteBn, clientKey: $clientKey) {
      ${HANDOVER}
    }
  }
`;

export const RECEIVE_DISTRIBUTION = gql<
  { receiveDistribution: DistributionHandoverT },
  { handoverId: string; lines: DistributionNumberInputT[] }
>`
  mutation ReceiveDistribution($handoverId: String!, $lines: [DistributionNumberInput!]!) {
    receiveDistribution(handoverId: $handoverId, lines: $lines) {
      ${HANDOVER}
    }
  }
`;

export const RETURN_DISTRIBUTION = gql<
  { returnDistribution: DistributionHandoverT },
  { sectionId: string; lines: DistributionNumberInputT[]; noteBn?: string | null; clientKey: string }
>`
  mutation ReturnDistribution($sectionId: String!, $lines: [DistributionNumberInput!]!, $noteBn: String, $clientKey: String!) {
    returnDistribution(sectionId: $sectionId, lines: $lines, noteBn: $noteBn, clientKey: $clientKey) {
      ${HANDOVER}
    }
  }
`;

export const ACCEPT_DISTRIBUTION_RETURN = gql<
  { acceptDistributionReturn: DistributionHandoverT },
  { handoverId: string; lines: DistributionNumberInputT[] }
>`
  mutation AcceptDistributionReturn($handoverId: String!, $lines: [DistributionNumberInput!]!) {
    acceptDistributionReturn(handoverId: $handoverId, lines: $lines) {
      ${HANDOVER}
    }
  }
`;

export const CANCEL_DISTRIBUTION_HANDOVER = gql<
  { cancelDistributionHandover: DistributionHandoverT },
  { handoverId: string; reasonBn: string }
>`
  mutation CancelDistributionHandover($handoverId: String!, $reasonBn: String!) {
    cancelDistributionHandover(handoverId: $handoverId, reasonBn: $reasonBn) {
      ${HANDOVER}
    }
  }
`;

export const SAVE_DISTRIBUTION_ITEM = gql<
  { saveDistributionItem: boolean },
  { itemKey?: string | null; nameBn: string; active: boolean }
>`
  mutation SaveDistributionItem($itemKey: String, $nameBn: String!, $active: Boolean!) {
    saveDistributionItem(itemKey: $itemKey, nameBn: $nameBn, active: $active)
  }
`;

export const SET_DISTRIBUTION_NUMBERS = gql<
  { setDistributionNumbers: boolean },
  { sectionId: string; lines: DistributionNumberInputT[] }
>`
  mutation SetDistributionNumbers($sectionId: String!, $lines: [DistributionNumberInput!]!) {
    setDistributionNumbers(sectionId: $sectionId, lines: $lines)
  }
`;

export const SET_DISTRIBUTION_TEACHER = gql<
  { setDistributionTeacher: boolean },
  { sectionId: string; teacherId?: string | null }
>`
  mutation SetDistributionTeacher($sectionId: String!, $teacherId: String) {
    setDistributionTeacher(sectionId: $sectionId, teacherId: $teacherId)
  }
`;

export const SET_DISTRIBUTION_EXCEPTION = gql<
  { setDistributionException: boolean },
  { studentId: string; itemKey: string; qty?: number | null }
>`
  mutation SetDistributionException($studentId: String!, $itemKey: String!, $qty: Int) {
    setDistributionException(studentId: $studentId, itemKey: $itemKey, qty: $qty)
  }
`;
