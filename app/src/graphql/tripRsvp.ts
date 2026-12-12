/**
 * Trip RSVP (picnic planner P1) — GraphQL documents and TS types matching the server.
 * Server: server/src/modules/trips/resolvers/rsvp.ts
 */
import { gql } from "urql";

export interface TripPopupOption {
  id: string;
  titleBn: string;
  status: string;
  createdDateKey: string;
}

export interface TripRsvpChoice {
  choiceId: string;
  labelBn: string;
  count: number;
}

export interface TripRsvpChild {
  studentId: string;
  nameBn: string;
  classLabelBn: string;
  choiceId: string | null;
  choiceLabelBn: string;
  reachable: boolean;
  onTrip: boolean;
}

export interface TripRsvp {
  popupNoticeId: string;
  titleBn: string;
  choices: TripRsvpChoice[];
  childTotal: number;
  childAnswered: number;
  children: TripRsvpChild[];
}

export interface TripPersonRef {
  id: string;
  nameBn: string;
}

const POPUP_OPTION = `id titleBn status createdDateKey`;
const RSVP_CHOICE = `choiceId labelBn count`;
const RSVP_CHILD = `studentId nameBn classLabelBn choiceId choiceLabelBn reachable onTrip`;
const RSVP = `popupNoticeId titleBn choices { ${RSVP_CHOICE} } childTotal childAnswered children { ${RSVP_CHILD} }`;

export const TRIP_POPUP_OPTIONS_QUERY = gql<{ tripPopupOptions: TripPopupOption[] }>`
  query TripPopupOptions { tripPopupOptions { ${POPUP_OPTION} } }
`;

export const TRIP_RSVP_QUERY = gql<{ tripRsvp: TripRsvp | null }, { tripId: string }>`
  query TripRsvp($tripId: String!) { tripRsvp(tripId: $tripId) { ${RSVP} } }
`;

export const LINK_TRIP_POPUP_MUTATION = gql<
  { linkTripPopup: { id: string; nameBn: string; dateKey: string; placeBn: string; departAt: string | null; returnAt: string | null; status: string } },
  { tripId: string; popupNoticeId: string | null }
>`
  mutation LinkTripPopup($tripId: String!, $popupNoticeId: String) {
    linkTripPopup(tripId: $tripId, popupNoticeId: $popupNoticeId) { id nameBn dateKey placeBn departAt returnAt status }
  }
`;

export const ADD_TRIP_STUDENTS_FROM_RSVP_MUTATION = gql<
  { addTripStudentsFromRsvp: TripPersonRef[] },
  { tripId: string; choiceIds: string[] }
>`
  mutation AddTripStudentsFromRsvp($tripId: String!, $choiceIds: [String!]!) {
    addTripStudentsFromRsvp(tripId: $tripId, choiceIds: $choiceIds) { id nameBn }
  }
`;