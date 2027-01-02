/**
 * StudentMissedClasses (D-#1758) — the staff list of the classes one child missed, 10 a page: all of them, one
 * day's (`dateKey`) or one subject's. Mount it with a `key` of the filter, so a new filter starts on page 1 and never
 * shows the previous filter's rows.
 */
import React from "react";
import { View } from "react-native";
import { useQuery } from "urql";
import { STUDENT_MISSED_CLASSES_QUERY } from "../graphql/operations";
import { Loader, ErrorBanner, EmptyState, Notice } from "./ui";
import { Pager } from "./Pager";
import { MissedClassCard } from "./MissedClassCard";
import { STR } from "../lib/labels";
import { friendlyError } from "../lib/errors";
import { usePageState } from "../lib/paging";
import { space } from "../theme/tokens";

const MISSED_PAGE_SIZE = 10;

export function StudentMissedClasses({
  studentId,
  dateKey,
  subject,
  fromKey,
  toKey,
  emptyText,
}: {
  studentId: string;
  dateKey?: string;
  subject?: string;
  /** A past academic year's window; not given = the current year. */
  fromKey?: string;
  toKey?: string;
  emptyText: string;
}): React.ReactElement {
  const [page, setPage] = usePageState();
  const [q, refetch] = useQuery({
    query: STUDENT_MISSED_CLASSES_QUERY,
    variables: { studentId, dateKey, subject, fromKey, toKey, page, pageSize: MISSED_PAGE_SIZE },
    requestPolicy: "cache-and-network",
  });
  const pg = q.data?.studentMissedClassesPage;
  if (q.error) return <ErrorBanner message={friendlyError(q.error)} onRetry={() => refetch({ requestPolicy: "network-only" })} />;
  if (!pg) return q.fetching ? <Loader label={STR.loading} /> : <EmptyState message={emptyText} />;
  const rows = pg.rows ?? [];
  return (
    <View style={{ gap: space(2) }}>
      {pg.narrowed ? <Notice message={STR.lpNarrowed} tone="info" /> : null}
      {rows.length === 0 ? <EmptyState message={emptyText} /> : null}
      {rows.map((r, i) => (
        <MissedClassCard key={`${r.dateKey}|${r.periodNumber}|${r.subject}|${i}`} row={r} audience="staff" />
      ))}
      <Pager page={pg.page ?? page} pageSize={pg.pageSize ?? MISSED_PAGE_SIZE} total={pg.total ?? 0} onPage={setPage} />
    </View>
  );
}
