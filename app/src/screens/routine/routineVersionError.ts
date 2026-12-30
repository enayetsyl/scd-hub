/** The routine-version refusals in the school's words; anything else reads as usual. */
import type { CombinedError } from "urql";
import { friendlyError } from "../../lib/errors";
import { STR } from "../../lib/labels";

export function routineVersionError(error: CombinedError): string {
  const message = error.graphQLErrors[0]?.message ?? "";
  if (message.includes("A draft already exists")) return STR.rvErrDraftExists;
  if (message.includes("already published") || message.includes("cannot be changed")) return STR.rvErrPublished;
  if (message.includes("changed while publishing")) return STR.rvErrRetry;
  return friendlyError(error);
}
