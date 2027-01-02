/**
 * QuestionPreviewScreen (S5 / J2.3) — full question detail with the answer
 * carrier rendered per type (MCQ options, T/F, fill-blank, matching, short
 * answer, descriptive). Add-to-basket from here too.
 */
import React, { useState } from "react";
import { View } from "react-native";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import { useQuery, useMutation } from "urql";
import {
  QUESTION_QUERY,
  SET_QUESTION_IMPORTANT,
  SET_QUESTION_EXAM_POOL,
  RESTORE_QUESTION,
  QUESTION_USAGE,
} from "../../graphql/operations";
import { MatchingColumns, matchingKeyLines } from "../../components/MatchingColumns";
import { PassageBlock } from "../../components/PassageBlock";
import { QuestionEditSheet } from "../../components/QuestionEditSheet";
import { useAuth } from "../../auth/AuthContext";
import type { QuestionsStackParamList } from "../../navigation/types";
import {
  Screen,
  H2,
  Body,
  Muted,
  Card,
  Badge,
  Button,
  ChipRow,
  Loader,
  ErrorBanner,
  Notice,
  Divider,
} from "../../components/ui";
import {
  STR,
  subjectLabel,
  classLevelLabel,
  useKindLabel,
  difficultyLabel,
  paperRoleLabel,
  curationTagLabel,
  reviewStatusLabel,
  bnNum,
} from "../../lib/labels";
import { friendlyError } from "../../lib/errors";
import { useBasket } from "../../state/BasketContext";
import { parsePayload, prettyCode, type QuestionPayload } from "../../lib/question";
import { space } from "../../theme/tokens";

type Props = NativeStackScreenProps<QuestionsStackParamList, "QuestionPreview">;

function AnswerCarrier({ p }: { p: QuestionPayload }): React.ReactElement | null {
  switch (p.question_type) {
    case "mcq":
      return (
        <View>
          <Muted>{STR.options}</Muted>
          {(p.options ?? []).map((o, i) => (
            <Body key={o.option_id ?? i} style={{ marginTop: 4 }}>
              {(o.option_id ? `${o.option_id}. ` : "") + (o.text ?? "")}
              {o.is_correct ? "  ✓" : ""}
            </Body>
          ))}
        </View>
      );
    case "true_false":
      return (
        <Body>
          {STR.answer}: {p.tf_answer === true ? STR.true : STR.false}
        </Body>
      );
    case "fill_blank":
      return (
        <View>
          <Muted>{STR.answer}</Muted>
          {(p.blanks ?? []).map((b, i) => (
            <Body key={i} style={{ marginTop: 4 }}>
              {bnNum(String(b.blank_no ?? i + 1))}: {(b.accepted ?? []).join(" / ")}
            </Body>
          ))}
        </View>
      );
    case "matching":
      return (
        <View>
          <Muted>{STR.answer}</Muted>
          {matchingKeyLines(p).map((line, i) => (
            <Body key={i} style={{ marginTop: 4 }}>
              {line}
            </Body>
          ))}
        </View>
      );
    case "short_answer":
      return (
        <View>
          <Body>
            {STR.answer}: {(p.answer_key?.accepted ?? []).join(" / ")}
          </Body>
          {p.answer_key?.model_note ? <Muted style={{ marginTop: 4 }}>{p.answer_key.model_note}</Muted> : null}
        </View>
      );
    case "descriptive":
      return <Muted>{STR.descriptiveSeeRubric}</Muted>;
    default:
      return null;
  }
}

export default function QuestionPreviewScreen({ route }: Props): React.ReactElement {
  const { id } = route.params;
  const { can } = useAuth();
  // Correct + mark: question_bank:edit; restore a retired one: question_bank:delete (PM, D-#790).
  const mayManage = can("question_bank:edit");
  const mayRetire = can("question_bank:delete");
  const [editing, setEditing] = useState(false);
  const [markBusy, setMarkBusy] = useState(false);
  const [, setImportant] = useMutation(SET_QUESTION_IMPORTANT);
  const [, setExamPool] = useMutation(SET_QUESTION_EXAM_POOL);
  const [, restore] = useMutation(RESTORE_QUESTION);
  const [notice, setNotice] = useState<string | null>(null);
  const basket = useBasket();
  const [{ data, fetching, error }, refetch] = useQuery({ query: QUESTION_QUERY, variables: { id } });

  /**
   * Where this question has already been used (QU-1, D-#608).
   *
   * The bank row shows a COUNT; this shows the rows, because a count alone cannot answer
   * the actual question. “Class 5 last month” is a reason not to reuse it and “class 3 two
   * years ago” is not — only the date and the section say which.
   */
  const [usageQ] = useQuery({
    query: QUESTION_USAGE,
    // Reads `data` not `q`: hooks must run before the fetching/error early returns below.
    variables: { qid: data?.question?.qid ?? "" },
    pause: !data?.question?.qid,
  });
  const uses = usageQ.data?.questionUsage ?? [];

  if (fetching) return <Loader label={STR.loading} />;
  if (error) {
    return (
      <Screen>
        <ErrorBanner message={friendlyError(error)} onRetry={() => refetch({ requestPolicy: "network-only" })} />
      </Screen>
    );
  }
  const q = data?.question;
  if (!q) {
    return (
      <Screen>
        <Notice message={STR.empty} tone="warn" />
      </Screen>
    );
  }

  const p = parsePayload(q.payloadJson);
  const inBasket = basket.has(q.id);
  const text = p.question_text ?? "";

  return (
    <Screen scroll>
      <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
        <Muted style={{ fontWeight: "700" }}>{q.qid ?? q.id.slice(-6)}</Muted>
        <Badge text={`${bnNum(q.marks ?? 0)} ${STR.marks}`} tone="brand" />
        {/* The IMPORTANT mark (QR-9, D-#550) — visible to EVERY caller who can open the
            question, teachers included, because it is a signal for whoever assembles a set. */}
        {q.important ? (
          <View style={{ marginLeft: space(2) }}>
            <Badge text={STR.qImportant} tone="gold" />
          </View>
        ) : null}
        {/* Held for the exam papers (PR-I, D-#1408) — every reader sees it. */}
        {q.examPool ? (
          <View style={{ marginLeft: space(2) }}>
            <Badge text={STR.qExamPool} tone="info" />
          </View>
        ) : null}
      </View>

      <PassageBlock title={q.passageTitle} text={q.passageText} problem={q.passageProblem} />
      <H2>{text || "—"}</H2>

      <ChipRow>
        <Badge text={subjectLabel(q.subject)} tone="muted" />
        <View style={{ marginLeft: space(2) }}>
          <Badge text={classLevelLabel(q.classLevel)} tone="muted" />
        </View>
        {q.questionType ? (
          <View style={{ marginLeft: space(2) }}>
            <Badge text={prettyCode(q.questionType)} tone="muted" />
          </View>
        ) : null}
      </ChipRow>

      <MatchingColumns payload={p} />

      <Card>
        <AnswerCarrier p={p} />
      </Card>

      <Divider />

      <Card>
        <Muted>{STR.paperRole}: {paperRoleLabel(q.paperRole)}</Muted>
        <Muted>{STR.difficulty}: {difficultyLabel(q.difficulty)}</Muted>
        <Muted>{STR.bloom}: {q.bloomLevel ?? "—"}</Muted>
        <Muted>{STR.curationTag}: {curationTagLabel(q.curationTag)}</Muted>
        <Muted>{STR.reviewStatus}: {reviewStatusLabel(q.reviewStatus)}</Muted>
      </Card>

      {/* A RETIRED question offers no basket (D-#566). The server refuses it now —
          assertPublished checks `retiredAt` as well — but a button that exists only to fail
          is worse than no button: it says the question is still usable, directly under a
          notice saying it is not. */}
      {!q.retired && p.stimulus_ref && !q.passageProblem ? <Muted>{STR.qPassageComes}</Muted> : null}
      {q.retired ? null : (
        <Button
          title={inBasket ? STR.inBasket : STR.addToBasket}
          variant={inBasket ? "secondary" : "primary"}
          onPress={() =>
            inBasket
              ? basket.remove(q.id)
              : basket.add({
                  artifactId: q.id,
                  qid: q.qid ?? q.id,
                  marks: q.marks ?? 0,
                  label: text || q.qid || q.id,
                  subject: q.subject,
                  questionType: q.questionType,
                  classLevel: q.classLevel,
                  stimulusRef: p.stimulus_ref ?? null,
                  passageTitle: q.passageTitle,
                  passageText: q.passageText,
                  passageProblem: q.passageProblem,
                })
          }
        />
      )}

      {/* Correct or retire the question in place (QR-8, D-#548) — Principal + Office. The
          bank is where a wrong answer is usually spotted, so the fix belongs here too, not
          only on the review screens. */}
      {mayManage || mayRetire ? (
        editing ? (
          <QuestionEditSheet
            artifactId={q.id}
            payload={p}
            isPublished={q.reviewStatus === "gold"}
            onDone={(message) => {
              setEditing(false);
              setNotice(message);
              refetch({ requestPolicy: "network-only" });
            }}
            onCancel={() => setEditing(false)}
          />
        ) : (
          <View style={{ marginTop: space(3) }}>
            {/* A RETIRED question is a different object to act on (D-#558). Editing or
                marking one is meaningless while it is out of the bank, so the only offer
                here is the way back — which is what made retire a one-way door until now. */}
            {q.retired ? (
              <View>
                <Notice tone="warn" message={STR.qeRetiredNotice} />
                {mayRetire ? (
                <View style={{ marginTop: space(2) }}>
                  <Button
                    title={STR.qeRestore}
                    loading={markBusy}
                    onPress={() => {
                      setMarkBusy(true);
                      void restore({ artifactId: q.id }).then((res) => {
                        setMarkBusy(false);
                        if (res.error) { setNotice(friendlyError(res.error)); return; }
                        setNotice(STR.qeRestored);
                        refetch({ requestPolicy: "network-only" });
                      });
                    }}
                  />
                </View>
                ) : null}
              </View>
            ) : !mayManage ? null : (
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space(2) }}>
            <Button title={STR.qeEdit} variant="secondary" onPress={() => setEditing(true)} />
            {/* Office and the Principal mark from the bank at ANY time (QR-9, D-#550) — not
                only while a review round is open, which is the reviewer’s path. */}
            <Button
              title={q.important ? STR.qUnmarkImportant : STR.qMarkImportant}
              variant="secondary"
              loading={markBusy}
              onPress={() => {
                setMarkBusy(true);
                void setImportant({ artifactId: q.id, important: !q.important }).then((res) => {
                  setMarkBusy(false);
                  if (res.error) { setNotice(friendlyError(res.error)); return; }
                  setNotice(q.important ? STR.qImportantCleared : STR.qImportantMarked);
                  refetch({ requestPolicy: "network-only" });
                });
              }}
            />
            {/* Hold / release for the exam papers (PR-I, D-#1408). */}
            <Button
              title={q.examPool ? STR.qExamRelease : STR.qExamHold}
              variant="secondary"
              loading={markBusy}
              onPress={() => {
                setMarkBusy(true);
                void setExamPool({ artifactId: q.id, on: !q.examPool }).then((res) => {
                  setMarkBusy(false);
                  if (res.error) { setNotice(friendlyError(res.error)); return; }
                  setNotice(q.examPool ? STR.qExamReleased : STR.qExamHeld);
                  refetch({ requestPolicy: "network-only" });
                });
              }}
            />
            </View>
            )}
          </View>
        )
      ) : null}

      {/* Where it has already been used (QU-1). Shown only when there IS a history — a
          permanent “not used yet” on every unused question would be noise on 11,785 rows,
          and the absence of the block already says it. */}
      {uses.length > 0 ? (
        <Card>
          <Muted style={{ fontWeight: "700" }}>{STR.quUsedInTitle}</Muted>
          {uses.map((u) => (
            <View key={`${u.setId}-${u.sectionName ?? ""}-${u.kind}`} style={{ paddingVertical: space(1) }}>
              <Body>
                {/* Name first when there is one — that is what a teacher recognises — and
                    the set TYPE when there is not, since `name` is optional on the model. */}
                {u.setName ?? useKindLabel(u.kind)}
              </Body>
              <Muted>
                {[
                  u.setName ? useKindLabel(u.kind) : null,
                  u.classLevel != null ? classLevelLabel(u.classLevel) : u.className,
                  u.sectionName,
                  u.usedOn ? u.usedOn.slice(0, 10) : null,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </Muted>
            </View>
          ))}
        </Card>
      ) : null}
      {notice ? <Notice tone="ok" message={notice} /> : null}
    </Screen>
  );
}
