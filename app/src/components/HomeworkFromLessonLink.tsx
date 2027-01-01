/**
 * PR-D (D-#1321): on a published class note with a lesson marked, "এই পাঠের বাড়ির কাজ তৈরি করুন" opens
 * the new-sheet screen (homework) for that শাখা × subject × day, where "আজকের পাঠ থেকে খসড়া" drafts the
 * items. Shown only where the mastery add-on is switched on for the class × subject this year, and only to
 * someone who can build sheets (mastery:create). Renders nothing otherwise.
 * With the 2027 release switch on, homework is declared with its questions in one step (AL-5), so the button opens the
 * declare form for that lesson instead: a sheet alone is not a declared homework.
 */
import React from "react";
import { useNavigation } from "@react-navigation/native";
import { useQuery } from "urql";
import { MASTERY_LOOP_POLICY_QUERY, MASTERY_SECTION_SWITCH_QUERY } from "../graphql/mastery";
import { Button } from "./ui";
import { STR } from "../lib/labels";
import { useAuth } from "../auth/AuthContext";
import { space } from "../theme/tokens";

type CrossNav = { navigate: (name: string, params?: object) => void };

export function HomeworkFromLessonLink({
  sectionId,
  subject,
  date,
  hasLesson,
}: {
  sectionId: string | null;
  subject: string;
  date: string;
  hasLesson: boolean;
}): React.ReactElement | null {
  const { can } = useAuth();
  const nav = useNavigation() as unknown as CrossNav;
  const show = !!sectionId && hasLesson && can("mastery:create") && can("mastery:view");
  const [{ data }] = useQuery({
    query: MASTERY_SECTION_SWITCH_QUERY,
    variables: { sectionId: sectionId ?? "", subject },
    pause: !show,
  });
  const sw = data?.masterySectionSwitch as { enabled: boolean; classLevel: number | null } | undefined;
  // AL-6b: with the 2027 release switch on, the same lesson can also make an in-class work sheet.
  const [{ data: loopData, fetching: loopFetching }] = useQuery({ query: MASTERY_LOOP_POLICY_QUERY, pause: !show });
  const loopOn = loopData?.masteryPolicy?.resolved?.academicLoop2027On === true;
  const declares = loopOn && can("homework:view") && can("homework:declare");
  // Wait for the switch: an early press would open the wrong form.
  if (loopFetching && !loopData) return null;
  if (!show || !sw?.enabled || sw.classLevel === null) return null;
  return (
    <>
    <Button
      title={STR.ctnHomeworkFromLesson}
      variant="secondary"
      style={{ marginTop: space(2) }}
      onPress={() =>
        declares
          ? nav.navigate("HomeworkTab", {
              screen: "DeclareHomework",
              // A form already open keeps its params unless they are cleared here: never open an earlier edit.
              params: { date, fromLesson: { sectionId, subject, at: Date.now() }, editItem: undefined, loadQuestions: undefined },
              initial: false,
            })
          : nav.navigate("MasteryTab", {
              screen: "MasteryNewPaper",
              params: { sectionId, subject, classLevel: sw.classLevel, date, fromLesson: true },
              initial: false,
            })
      }
    />
    {loopOn ? (
      <Button
        title={STR.al6CwFromLesson}
        variant="secondary"
        style={{ marginTop: space(2) }}
        onPress={() =>
          nav.navigate("MasteryTab", {
            screen: "MasteryNewPaper",
            params: { sectionId, subject, classLevel: sw.classLevel, date, fromLesson: true, source: "CW" },
            initial: false,
          })
        }
      />
    ) : null}
    </>
  );
}
