/**
 * Phonics sound buttons. Server resolver: server/src/modules/phonics/resolvers/phonics.ts
 */
import { gql } from "urql";

export interface PhonicsSoundT {
  key: string;
  group: number;
  order: number;
  label: string;
  word: string;
  fileId: string;
  mime: string;
}

export const PHONICS_SOUNDS_QUERY = gql<{ phonicsSounds: PhonicsSoundT[] }, Record<string, never>>`
  query PhonicsSounds {
    phonicsSounds {
      key
      group
      order
      label
      word
      fileId
      mime
    }
  }
`;

export interface PhonicsChantT {
  key: string;
  group: number;
  order: number;
  label: string;
  word: string;
  lines: string[];
  /** Null until the chant is recorded. */
  fileId: string | null;
}

export const PHONICS_CHANTS_QUERY = gql<{ phonicsChants: PhonicsChantT[] }, Record<string, never>>`
  query PhonicsChants {
    phonicsChants {
      key
      group
      order
      label
      word
      lines
      fileId
    }
  }
`;
