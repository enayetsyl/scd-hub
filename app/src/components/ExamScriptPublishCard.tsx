/**
 * ExamScriptPublishCard (D-#1749) — "অভিভাবকদের দেখানো" on the exam's script scan screen: whether the
 * scanned papers are shown, the counts, and publish / stop. Each press asks first. The caller shows
 * it only to `exam_results:publish`; the server is the gate.
 */
import React, { useState } from "react";
import { View } from "react-native";
import { useMutation, useQuery } from "urql";
import { EXAM_SCRIPT_PUBLISH_STATE, PUBLISH_EXAM_SCRIPTS, UNPUBLISH_EXAM_SCRIPTS } from "../graphql/examScripts";
import { Badge, Body, Button, Card, Muted, Notice } from "./ui";
import { useConfirm } from "../state/ConfirmContext";
import { friendlyError } from "../lib/errors";
import { fillCounts, publishCardView } from "../lib/examScriptPublish";
import { STR, bnNum } from "../lib/labels";
import { space } from "../theme/tokens";

export default function ExamScriptPublishCard({ examId, onChanged }: { examId: string; onChanged: () => void }): React.ReactElement | null {
  const [stateQ, refetch] = useQuery({ query: EXAM_SCRIPT_PUBLISH_STATE, variables: { examId }, requestPolicy: "cache-and-network" });
  const [, publish] = useMutation(PUBLISH_EXAM_SCRIPTS);
  const [, unpublish] = useMutation(UNPUBLISH_EXAM_SCRIPTS);
  const { confirmAction } = useConfirm();
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ text: string; tone: "ok" | "danger" } | null>(null);

  const s = stateQ.data?.examScriptPublishState;
  if (!s) return stateQ.error ? <Notice message={friendlyError(stateQ.error)} tone="danger" /> : null;
  const view = publishCardView(s);
  const publishTitle = view.publish?.kind === "NEW" ? fillCounts(STR.xspPublishNew, { n: bnNum(view.publish.count) }) : STR.xspPublish;

  async function act(
    title: string,
    message: string,
    done: string,
    tone: "primary" | "danger",
    mutate: (v: { examId: string }) => PromiseLike<{ error?: Parameters<typeof friendlyError>[0] }>,
  ): Promise<void> {
    if (!(await confirmAction({ title, message, confirmLabel: title, tone }))) return;
    setNote(null);
    setBusy(true);
    try {
      const res = await mutate({ examId });
      setNote(res.error ? { text: friendlyError(res.error), tone: "danger" } : { text: done, tone: "ok" });
      refetch({ requestPolicy: "network-only" });
      onChanged();
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: space(2) }}>
        <Body style={{ fontWeight: "700" }}>{STR.xspTitle}</Body>
        <Badge text={s.published ? STR.xspOn : STR.xspOff} tone={s.published ? "ok" : "muted"} />
      </View>
      <Muted>
        {STR.xspShowing} {bnNum(s.showingCount)} · {STR.xspNew} {bnNum(s.newCount)} · {STR.xspHeld} {bnNum(s.heldCount)}
      </Muted>
      {s.published && !s.resultsPublished ? <Muted>{STR.xspResultsHidden}</Muted> : null}
      {view.blocked === "RESULTS" && !s.published ? <Muted>{STR.xspNeedResults}</Muted> : null}
      {view.blocked === "NOTHING" ? <Muted>{STR.xspNothing}</Muted> : null}
      {note ? <Notice message={note.text} tone={note.tone} /> : null}
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space(2), marginTop: space(2) }}>
        {view.publish ? (
          <Button
            title={publishTitle}
            disabled={busy || !!view.blocked}
            onPress={() =>
              void act(
                publishTitle,
                fillCounts(STR.xspPublishConfirm, { a: bnNum(s.publishChildren), b: bnNum(s.messageChildren) }),
                STR.xspPublished,
                "primary",
                publish,
              )
            }
          />
        ) : null}
        {view.canUnpublish ? (
          <Button
            title={STR.xspStop}
            variant="secondary"
            disabled={busy}
            onPress={() => void act(STR.xspStop, fillCounts(STR.xspStopConfirm, { a: bnNum(s.showingChildren) }), STR.xspStopped, "danger", unpublish)}
          />
        ) : null}
      </View>
    </Card>
  );
}
