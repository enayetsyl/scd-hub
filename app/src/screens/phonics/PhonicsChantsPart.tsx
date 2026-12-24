/**
 * The chants part of Phonics (owner 24 Dec 2026): the words of every chant, and a play button on the
 * recorded ones. All text comes from the server, so a changed chant needs no app update.
 */
import React from "react";
import { AppState, ScrollView, Text, View } from "react-native";
import { useFocusEffect } from "@react-navigation/native";
import { useQuery } from "urql";
import { PHONICS_CHANTS_QUERY, type PhonicsChantT } from "../../graphql/phonics";
import { Button, Card, Chip, ChipRow, EmptyState, H2, Loader, Muted, Notice, Screen } from "../../components/ui";
import { canPlayPhonics, createPhonicsAudio, readPhonicsList, savePhonicsList, type PhonicsAudio } from "../../lib/phonicsAudio";
import { STR, bnNum } from "../../lib/labels";
import { friendlyError } from "../../lib/errors";
import { fonts, makeStyles, space } from "../../theme";

type Recorded = PhonicsChantT & { fileId: string };
const isRecorded = (c: PhonicsChantT): c is Recorded => c.fileId !== null;

export default function PhonicsChantsPart({ top }: { top: React.ReactNode }): React.ReactElement {
  const styles = useStyles();
  const [{ data, fetching, error }] = useQuery({ query: PHONICS_CHANTS_QUERY, requestPolicy: "cache-and-network" });
  const [saved, setSaved] = React.useState<PhonicsChantT[]>([]);
  const fresh = data?.phonicsChants;
  const chants = fresh ?? saved;
  React.useEffect(() => {
    void readPhonicsList("chants").then((json) => {
      if (!json) return;
      try {
        setSaved(JSON.parse(json) as PhonicsChantT[]);
      } catch {
        // A damaged copy is replaced by the next successful load.
      }
    });
  }, []);
  React.useEffect(() => {
    if (fresh) void savePhonicsList(JSON.stringify(fresh), "chants");
  }, [fresh]);

  const [audio, setAudio] = React.useState<PhonicsAudio | null>(null);
  const [playing, setPlaying] = React.useState<string | null>(null);
  const [failed, setFailed] = React.useState(false);
  const run = React.useRef(0); // bumped by every start and stop: an older play that ends changes nothing
  React.useEffect(() => {
    const a = createPhonicsAudio();
    setAudio(a);
    return () => {
      run.current += 1;
      a.dispose();
    };
  }, []);
  const supported = canPlayPhonics();
  React.useEffect(() => {
    const recorded = chants.filter(isRecorded);
    if (audio && supported && recorded.length > 0) void audio.preload(recorded);
  }, [audio, supported, chants]);

  const stop = React.useCallback((): void => {
    run.current += 1;
    audio?.stop();
    setPlaying(null);
  }, [audio]);
  const play = async (key: string): Promise<void> => {
    if (!audio) return;
    stop();
    const me = run.current;
    setFailed(false);
    setPlaying(key);
    try {
      await audio.play(key);
    } catch {
      if (me === run.current) setFailed(true);
    }
    if (me === run.current) setPlaying(null);
  };
  // Never keep sounding behind another screen or in the background.
  useFocusEffect(React.useCallback(() => stop, [stop]));
  React.useEffect(() => {
    const sub = AppState.addEventListener("change", (s) => {
      if (s !== "active") stop();
    });
    return () => sub.remove();
  }, [stop]);

  const [group, setGroup] = React.useState(1); // 0 = all
  const groups = [...new Set(chants.map((c) => c.group))].sort((a, b) => a - b);
  const pickGroup = (g: number): void => {
    stop();
    setGroup(g);
  };

  if (chants.length === 0) {
    if (fetching) return <Screen>{top}<Loader /></Screen>;
    return <Screen>{top}<EmptyState message={error ? friendlyError(error) : STR.phsChantEmpty} /></Screen>;
  }
  return (
    <Screen>
      {top}
      {failed ? <Notice tone="warn" message={STR.phsError} /> : null}
      <ScrollView style={styles.body} contentContainerStyle={styles.bodyContent}>
        <ChipRow>
          <Chip label={STR.phsAll} selected={group === 0} onPress={() => pickGroup(0)} />
          {groups.map((g) => (
            <Chip key={g} label={`${STR.phsGroup} ${bnNum(g)}`} selected={group === g} onPress={() => pickGroup(g)} />
          ))}
        </ChipRow>
        {groups
          .filter((g) => group === 0 || g === group)
          .map((g) => {
            const list = chants.filter((c) => c.group === g);
            return (
              <View key={g}>
                <H2>{`${STR.phsGroup} ${bnNum(g)}`}</H2>
                {list.some((c) => !isRecorded(c)) ? <Muted>{STR.phsChantNoAudio}</Muted> : null}
                {list.map((c) => (
                  <Card key={c.key}>
                    <View style={styles.head}>
                      <Text style={styles.letter}>{c.label}</Text>
                      <Text style={styles.word}>{c.word}</Text>
                      {supported && isRecorded(c) ? (
                        <Button
                          title={playing === c.key ? STR.phsStop : STR.phsChantPlay}
                          variant={playing === c.key ? "danger" : "primary"}
                          onPress={() => (playing === c.key ? stop() : void play(c.key))}
                        />
                      ) : null}
                    </View>
                    {c.lines.map((line, i) => (
                      <Text key={i} style={styles.line}>{line}</Text>
                    ))}
                  </Card>
                ))}
              </View>
            );
          })}
      </ScrollView>
    </Screen>
  );
}

const useStyles = makeStyles((c) => ({
  body: { flex: 1 },
  bodyContent: { paddingBottom: space(4) },
  head: { flexDirection: "row", alignItems: "center", gap: space(3), marginBottom: space(1) },
  letter: { fontFamily: fonts.bold, fontSize: 34, lineHeight: 46, color: c.textPrimary },
  word: { flex: 1, minWidth: 0, fontFamily: fonts.regular, fontSize: 15, color: c.textSecondary },
  line: { fontFamily: fonts.medium, fontSize: 20, lineHeight: 30, color: c.textPrimary },
}));
