/**
 * The playback rules of the phonics sound buttons (owner 24 Dec 2026). PURE: no React Native, the
 * audio, clock and timers are injected, so server jest runs it.
 *
 *   tap           plays the sound `times` times; tapping the sound that is playing adds one more
 *                 play (cap MAX_PLAYS); in a loop, tapping it stops
 *   group         plays a list in order, each `times` times; in a loop the list goes round
 *   a loop        stops by itself after MAX_RUN_MS; a counted run always plays to its end
 *   one at a time starting another sound stops the first, and a load that finishes after a stop
 *                 never starts
 */

export const PLAY_TIMES = [1, 2, 3, 5, "loop"] as const;
export type PlayTimes = (typeof PLAY_TIMES)[number];
export const GAP_MS = { short: 350, long: 1000, turn: 2000 } as const;
export type GapMs = (typeof GAP_MS)[keyof typeof GAP_MS];
export const MAX_RUN_MS = 120_000;
export const MAX_PLAYS = 20;

export interface PhonicsPlayerDeps {
  /** Make the clip ready. Kept apart from `play` so a slow load is checked before anything sounds. */
  load(key: string): Promise<void>;
  /** Start the clip; resolves when it ends. */
  play(key: string): Promise<void>;
  /** Silence whatever is sounding (and whatever is about to). */
  stop(): void;
  setTimer(fn: () => void, ms: number): unknown;
  clearTimer(handle: unknown): void;
}

export interface PhonicsPlayerState {
  mode: "idle" | "single" | "group";
  key: string | null;
  /** The list being played in group mode, else empty. */
  queue: string[];
  /** Plays of the current sound started so far. */
  done: number;
  /** Plays wanted of the current sound; Infinity = until stopped. */
  want: number;
  /** The last run stopped because a sound could not be loaded or played. */
  failed: boolean;
}

export interface PhonicsPlayer {
  getState(): PhonicsPlayerState;
  tap(key: string): void;
  playGroup(keys: string[]): void;
  stop(): void;
  setTimes(times: PlayTimes): void;
  setGap(ms: GapMs): void;
}

const IDLE: PhonicsPlayerState = { mode: "idle", key: null, queue: [], done: 0, want: 0, failed: false };

export function createPhonicsPlayer(deps: PhonicsPlayerDeps, onChange: (s: PhonicsPlayerState) => void): PhonicsPlayer {
  let state: PhonicsPlayerState = IDLE;
  let times: PlayTimes = 1;
  let gap: GapMs = GAP_MS.short;
  /** Bumped by every stop or restart: an await or timer from an older run does nothing. */
  let run = 0;
  let gapTimer: unknown = null;
  let deadline: unknown = null;

  const emit = (next: Partial<PhonicsPlayerState>): void => {
    state = { ...state, ...next };
    onChange(state);
  };

  function halt(): void {
    run += 1;
    if (gapTimer !== null) deps.clearTimer(gapTimer);
    if (deadline !== null) deps.clearTimer(deadline);
    gapTimer = deadline = null;
    deps.stop();
  }

  function stop(): void {
    halt();
    emit(IDLE);
  }

  async function beat(): Promise<void> {
    const me = run;
    const key = state.key;
    if (key === null) return;
    try {
      await deps.load(key);
      if (me !== run) return;
      emit({ done: state.done + 1 });
      await deps.play(key);
    } catch {
      if (me !== run) return;
      halt();
      emit({ ...IDLE, failed: true });
      return;
    }
    if (me !== run) return;
    advance();
  }

  /** After a play ends: the same sound again, the next one of the group, or the end. */
  function advance(): void {
    if (state.done >= state.want) {
      if (state.mode !== "group" || state.key === null) return stop();
      let next = state.queue.indexOf(state.key) + 1;
      if (next >= state.queue.length) {
        if (times !== "loop") return stop();
        next = 0;
      }
      later(() => {
        emit({ key: state.queue[next], done: 0, want: times === "loop" ? 1 : times });
        void beat();
      });
      return;
    }
    later(() => {
      // "Play" may have been lowered during the gap.
      if (state.done >= state.want) advance();
      else void beat();
    });
  }

  function later(fn: () => void): void {
    const me = run;
    gapTimer = deps.setTimer(() => {
      gapTimer = null;
      if (me === run) fn();
    }, gap);
  }

  /** The time limit belongs to a loop only: "Play all 42" with long gaps may take longer. */
  function armLimit(): void {
    if (times === "loop") deadline ??= deps.setTimer(stop, MAX_RUN_MS);
    else if (deadline !== null) {
      deps.clearTimer(deadline);
      deadline = null;
    }
  }

  function start(next: Partial<PhonicsPlayerState>): void {
    halt();
    armLimit();
    emit({ ...IDLE, ...next });
    void beat();
  }

  return {
    getState: () => state,
    stop,
    tap(key) {
      if (state.mode === "single" && state.key === key) {
        if (state.want === Infinity) return stop();
        emit({ want: Math.min(state.want + 1, MAX_PLAYS) });
        return;
      }
      start({ mode: "single", key, want: times === "loop" ? Infinity : times });
    },
    playGroup(keys) {
      if (keys.length === 0) return;
      start({ mode: "group", queue: [...keys], key: keys[0], want: times === "loop" ? 1 : times });
    },
    setTimes(next) {
      times = next;
      if (state.mode !== "idle") armLimit();
      if (state.mode === "single") emit({ want: next === "loop" ? Infinity : Math.max(state.done, next) });
    },
    setGap(ms) {
      gap = ms;
    },
  };
}
