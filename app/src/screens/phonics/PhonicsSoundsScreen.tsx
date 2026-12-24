/**
 * Phonics: the sound buttons, and the chants in PhonicsChantsPart (owner 24 Dec 2026). A teacher taps a sound and the class hears it.
 * The rules live in lib/phonicsPlayer.ts and the audio in lib/phonicsAudio.ts. Letters stay lower
 * case, and an English sound is never written in Bangla letters.
 */
import React from "react";
import { AppState, Modal, Pressable, ScrollView, Text, View, type LayoutChangeEvent } from "react-native";
import { useFocusEffect } from "@react-navigation/native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useQuery } from "urql";
import { PHONICS_SOUNDS_QUERY, type PhonicsSoundT } from "../../graphql/phonics";
import { Button, Chip, ChipRow, EmptyState, H2, Loader, Muted, Notice, Screen } from "../../components/ui";
import { canPlayPhonics, createPhonicsAudio, readPhonicsList, savePhonicsList, type PhonicsAudio } from "../../lib/phonicsAudio";
import {
  createPhonicsPlayer,
  GAP_MS,
  PLAY_TIMES,
  type GapMs,
  type PhonicsPlayer,
  type PhonicsPlayerState,
  type PlayTimes,
} from "../../lib/phonicsPlayer";
import PhonicsChantsPart from "./PhonicsChantsPart";
import { STR, bnNum } from "../../lib/labels";
import { friendlyError } from "../../lib/errors";
import { fonts, makeStyles, radius, space, useColors } from "../../theme";

const IDLE: PhonicsPlayerState = { mode: "idle", key: null, queue: [], done: 0, want: 0, failed: false };
const MIN_COLUMNS = 3;
const TILE_WIDTH = 110;

type Part = "sounds" | "chants";

/** Sounds or chants. Only the chosen part is mounted, so changing it also stops what is playing. */
export default function PhonicsSoundsScreen(): React.ReactElement {
  const [part, setPart] = React.useState<Part>("sounds");
  const switcher = (
    <ChipRow>
      <Chip label={STR.phsSounds} selected={part === "sounds"} onPress={() => setPart("sounds")} />
      <Chip label={STR.phsChants} selected={part === "chants"} onPress={() => setPart("chants")} />
    </ChipRow>
  );
  return part === "sounds" ? <SoundsPart top={switcher} /> : <PhonicsChantsPart top={switcher} />;
}

function SoundsPart({ top }: { top: React.ReactNode }): React.ReactElement {
  const [{ data, fetching, error }] = useQuery({ query: PHONICS_SOUNDS_QUERY, requestPolicy: "cache-and-network" });
  const [saved, setSaved] = React.useState<PhonicsSoundT[]>([]);
  const fresh = data?.phonicsSounds;
  const sounds = fresh ?? saved;

  React.useEffect(() => {
    void readPhonicsList().then((json) => {
      if (!json) return;
      try {
        setSaved(JSON.parse(json) as PhonicsSoundT[]);
      } catch {
        // A damaged copy is replaced by the next successful load.
      }
    });
  }, []);
  React.useEffect(() => {
    if (fresh) void savePhonicsList(JSON.stringify(fresh));
  }, [fresh]);

  const [engine, setEngine] = React.useState<{ audio: PhonicsAudio; player: PhonicsPlayer } | null>(null);
  const [state, setState] = React.useState<PhonicsPlayerState>(IDLE);
  React.useEffect(() => {
    const audio = createPhonicsAudio();
    const player = createPhonicsPlayer(
      {
        load: (key) => audio.load(key),
        play: (key) => audio.play(key),
        stop: () => audio.stop(),
        setTimer: (fn, ms) => setTimeout(fn, ms),
        clearTimer: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
      },
      setState,
    );
    setEngine({ audio, player });
    return () => {
      player.stop();
      audio.dispose();
    };
  }, []);

  const supported = canPlayPhonics();
  React.useEffect(() => {
    if (engine && supported && sounds.length > 0) void engine.audio.preload(sounds);
  }, [engine, supported, sounds]);

  // Never keep sounding behind another screen or in the background.
  useFocusEffect(React.useCallback(() => () => engine?.player.stop(), [engine]));
  React.useEffect(() => {
    const sub = AppState.addEventListener("change", (s) => {
      if (s !== "active") engine?.player.stop();
    });
    return () => sub.remove();
  }, [engine]);

  const [group, setGroup] = React.useState(1); // 0 = all; opens on group 1, the first one taught
  const [times, setTimes] = React.useState<PlayTimes>(1);
  const [gap, setGap] = React.useState<GapMs>(GAP_MS.short);
  const [big, setBig] = React.useState<number | null>(null);
  const [lastKey, setLastKey] = React.useState<string | null>(null);
  const [width, setWidth] = React.useState(0);
  const styles = useStyles();

  const player = engine?.player;
  const shown = group === 0 ? sounds : sounds.filter((s) => s.group === group);
  const groups = [...new Set(sounds.map((s) => s.group))].sort((a, b) => a - b);
  const current = sounds.find((s) => s.key === state.key) ?? null;
  const columns = Math.max(MIN_COLUMNS, Math.floor(width / TILE_WIDTH));
  const tileWidth = width > 0 ? Math.floor((width - space(2) * (columns - 1)) / columns) : TILE_WIDTH;

  const tap = (s: PhonicsSoundT): void => {
    setLastKey(s.key);
    player?.tap(s.key);
  };
  const pickGroup = (g: number): void => {
    if (state.mode === "group") player?.stop();
    setGroup(g);
  };
  const openBig = (): void => {
    if (state.mode === "group") player?.stop();
    const at = sounds.findIndex((s) => s.key === (state.key ?? lastKey));
    const inGroup = at >= 0 && (group === 0 || sounds[at].group === group);
    setBig(inGroup ? at : Math.max(0, sounds.findIndex((s) => group === 0 || s.group === group)));
  };
  const closeBig = (): void => {
    player?.stop();
    setBig(null);
  };
  const move = (delta: -1 | 1): void => {
    player?.stop();
    setBig((i) => (i === null ? i : (i + delta + sounds.length) % sounds.length));
  };

  if (!supported) return <Screen>{top}<EmptyState message={STR.phsUpdateApp} /></Screen>;
  if (sounds.length === 0) {
    if (fetching) return <Screen>{top}<Loader /></Screen>;
    return <Screen>{top}<EmptyState message={error ? friendlyError(error) : STR.phsEmpty} /></Screen>;
  }

  return (
    <Screen>
      {top}
      <ScrollView style={styles.body} contentContainerStyle={styles.bodyContent} keyboardShouldPersistTaps="handled">
      <ChipRow>
        <Chip label={STR.phsAll} selected={group === 0} onPress={() => pickGroup(0)} />
        {groups.map((g) => (
          <Chip key={g} label={`${STR.phsGroup} ${bnNum(g)}`} selected={group === g} onPress={() => pickGroup(g)} />
        ))}
      </ChipRow>

      <View onLayout={(e: LayoutChangeEvent) => setWidth(e.nativeEvent.layout.width)}>
        {groups
          .filter((g) => group === 0 || g === group)
          .map((g) => (
            <View key={g}>
              <H2>{`${STR.phsGroup} ${bnNum(g)}`}</H2>
              <View style={styles.grid}>
                {shown
                  .filter((s) => s.group === g)
                  .map((s) => (
                    <SoundTile
                      key={s.key}
                      sound={s}
                      width={tileWidth}
                      active={state.key === s.key}
                      queued={state.queue.includes(s.key)}
                      remaining={state.key === s.key ? state.want - Math.max(state.done, 1) : 0}
                      onPress={() => tap(s)}
                    />
                  ))}
              </View>
            </View>
          ))}
      </View>

      <Muted>{STR.phsTimes}</Muted>
      <ChipRow>
        {PLAY_TIMES.map((t) => (
          <Chip
            key={String(t)}
            label={t === "loop" ? STR.phsLoop : bnNum(t)}
            selected={times === t}
            onPress={() => {
              setTimes(t);
              player?.setTimes(t);
            }}
          />
        ))}
      </ChipRow>
      <Muted>{STR.phsGap}</Muted>
      <ChipRow>
        {(
          [
            [GAP_MS.short, STR.phsGapShort],
            [GAP_MS.long, STR.phsGapLong],
            [GAP_MS.turn, STR.phsGapTurn],
          ] as const
        ).map(([ms, label]) => (
          <Chip
            key={ms}
            label={label}
            selected={gap === ms}
            onPress={() => {
              setGap(ms);
              player?.setGap(ms);
            }}
          />
        ))}
      </ChipRow>

      <Button
        title={group === 0 ? STR.phsPlayAll.replace("{n}", bnNum(shown.length)) : STR.phsPlayGroup}
        onPress={() => player?.playGroup(shown.map((s) => s.key))}
      />
      <Button title={STR.phsBig} variant="secondary" onPress={openBig} />
      </ScrollView>

      {/* Outside the scroll: Stop stays in reach with all 42 buttons showing. */}
      <View style={styles.nowRow}>
        <Text style={styles.now} accessibilityLiveRegion="polite">{statusText(state, current)}</Text>
        <Button title={STR.phsStop} variant="danger" disabled={state.mode === "idle"} onPress={() => player?.stop()} />
      </View>
      {state.failed ? <Notice tone="warn" message={STR.phsError} /> : null}

      {big !== null && sounds[big] ? (
        <BigLetter
          sound={sounds[big]}
          playing={state.key === sounds[big].key}
          failed={state.failed}
          onTap={() => tap(sounds[big])}
          onPrev={() => move(-1)}
          onNext={() => move(1)}
          onClose={closeBig}
        />
      ) : null}
    </Screen>
  );
}

function statusText(state: PhonicsPlayerState, current: PhonicsSoundT | null): string {
  if (!current) return STR.phsIdle;
  const name = `${current.label} · ${current.word}`;
  if (state.want === Infinity) return `${name} · ${STR.phsLooping}`;
  if (state.want > 1) {
    return `${name} · ${STR.phsOf.replace("{d}", bnNum(Math.max(state.done, 1))).replace("{w}", bnNum(state.want))}`;
  }
  return name;
}

const a11yLabel = (s: PhonicsSoundT): string => STR.phsSoundA11y.replace("{l}", s.label).replace("{w}", s.word);

function SoundTile({
  sound,
  width,
  active,
  queued,
  remaining,
  onPress,
}: {
  sound: PhonicsSoundT;
  width: number;
  active: boolean;
  queued: boolean;
  remaining: number;
  onPress: () => void;
}): React.ReactElement {
  const styles = useStyles();
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={a11yLabel(sound)}
      accessibilityState={{ selected: active }}
      style={({ pressed }) => [styles.tile, { width }, queued && styles.queued, (active || pressed) && styles.active]}
    >
      <Text style={styles.letter}>{sound.label}</Text>
      <Text style={styles.word} numberOfLines={1}>{sound.word}</Text>
      {remaining > 0 ? (
        <View style={styles.badge}>
          <Text style={styles.badgeText}>{remaining === Infinity ? "∞" : bnNum(remaining)}</Text>
        </View>
      ) : null}
    </Pressable>
  );
}

function BigLetter({
  sound,
  playing,
  failed,
  onTap,
  onPrev,
  onNext,
  onClose,
}: {
  sound: PhonicsSoundT;
  playing: boolean;
  failed: boolean;
  onTap: () => void;
  onPrev: () => void;
  onNext: () => void;
  onClose: () => void;
}): React.ReactElement {
  const styles = useStyles();
  const colors = useColors();
  const insets = useSafeAreaInsets();
  return (
    <Modal visible animationType="fade" onRequestClose={onClose}>
      <View style={[styles.big, { paddingTop: insets.top + space(2), paddingBottom: insets.bottom + space(3) }]}>
        <Button title={STR.phsClose} variant="ghost" onPress={onClose} />
        {failed ? <Notice tone="warn" message={STR.phsError} /> : null}
        <Pressable
          onPress={onTap}
          accessibilityRole="button"
          accessibilityLabel={a11yLabel(sound)}
          style={[styles.bigHit, playing && { backgroundColor: colors.primaryContainer }]}
        >
          <Text style={styles.bigLetter} adjustsFontSizeToFit numberOfLines={1}>{sound.label}</Text>
          <Text style={styles.bigWord}>{sound.word}</Text>
        </Pressable>
        <View style={styles.arrows}>
          <Pressable onPress={onPrev} accessibilityRole="button" accessibilityLabel={STR.phsPrev} style={styles.arrow}>
            <Text style={styles.arrowText}>←</Text>
          </Pressable>
          <Pressable onPress={onNext} accessibilityRole="button" accessibilityLabel={STR.phsNext} style={styles.arrow}>
            <Text style={styles.arrowText}>→</Text>
          </Pressable>
        </View>
      </View>
    </Modal>
  );
}

const useStyles = makeStyles((c) => ({
  body: { flex: 1 },
  bodyContent: { paddingBottom: space(4) },
  grid: { flexDirection: "row", flexWrap: "wrap", gap: space(2), marginBottom: space(3) },
  tile: {
    minHeight: 92,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 2,
    borderColor: c.border,
    borderRadius: radius.md,
    backgroundColor: c.surface,
    paddingVertical: space(2),
  },
  queued: { borderColor: c.primary },
  active: { borderColor: c.primary, backgroundColor: c.primaryContainer },
  letter: { fontFamily: fonts.bold, fontSize: 34, lineHeight: 46, color: c.textPrimary },
  word: { fontFamily: fonts.regular, fontSize: 13, color: c.textSecondary },
  badge: {
    position: "absolute",
    top: 4,
    right: 4,
    minWidth: 24,
    height: 24,
    borderRadius: 12,
    paddingHorizontal: 4,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: c.primary,
  },
  badgeText: { fontFamily: fonts.bold, fontSize: 13, color: c.onPrimary },
  nowRow: { flexDirection: "row", alignItems: "center", gap: space(3), paddingVertical: space(2) },
  now: { flex: 1, minWidth: 0, fontFamily: fonts.medium, fontSize: 16, color: c.textPrimary },
  big: { flex: 1, backgroundColor: c.surface, paddingHorizontal: space(4), gap: space(3) },
  bigHit: { flex: 1, alignItems: "center", justifyContent: "center", borderRadius: radius.md, borderWidth: 1, borderColor: c.border },
  bigLetter: { fontFamily: fonts.bold, fontSize: 160, lineHeight: 220, color: c.textPrimary },
  bigWord: { fontFamily: fonts.regular, fontSize: 32, color: c.textSecondary },
  arrows: { flexDirection: "row", gap: space(3) },
  arrow: { flex: 1, minHeight: 64, alignItems: "center", justifyContent: "center", borderRadius: radius.md, borderWidth: 1, borderColor: c.border },
  arrowText: { fontSize: 30, color: c.textPrimary },
}));
