/**
 * The playback rules of the phonics sound buttons (app/src/lib/phonicsPlayer.ts, pure; the app
 * workspace has no test runner). Fake timers; each clip "plays" until the test ends it.
 */
type Times = 1 | 2 | 3 | 5 | "loop";
interface State {
  mode: "idle" | "single" | "group";
  key: string | null;
  queue: string[];
  done: number;
  want: number;
  failed: boolean;
}
interface Player {
  getState(): State;
  tap(key: string): void;
  playGroup(keys: string[]): void;
  stop(): void;
  setTimes(t: Times): void;
  setGap(ms: number): void;
}
const lib = require("../../../app/src/lib/phonicsPlayer") as {
  createPhonicsPlayer: (deps: unknown, onChange: (s: State) => void) => Player;
  MAX_PLAYS: number;
  MAX_RUN_MS: number;
  GAP_MS: { short: number; long: number; turn: number };
};

function setup(load: (key: string) => Promise<void> = () => Promise.resolve()) {
  const played: string[] = [];
  let finish: (() => void) | null = null;
  const stop = jest.fn(() => {
    finish = null;
  });
  const player = lib.createPhonicsPlayer(
    {
      load,
      play: (key: string) =>
        new Promise<void>((resolve) => {
          played.push(key);
          finish = resolve;
        }),
      stop,
      setTimer: (fn: () => void, ms: number) => setTimeout(fn, ms),
      clearTimer: (h: unknown) => clearTimeout(h as ReturnType<typeof setTimeout>),
    },
    () => undefined,
  );
  const flush = () => jest.advanceTimersByTimeAsync(0);
  /** The sounding clip ends, then the gap passes. */
  const end = async (gap = lib.GAP_MS.short) => {
    finish?.();
    await flush();
    await jest.advanceTimersByTimeAsync(gap);
  };
  return { player, played, stop, flush, end };
}

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

test("a tap plays once and goes idle", async () => {
  const { player, played, flush, end } = setup();
  player.tap("s");
  await flush();
  expect(player.getState()).toMatchObject({ mode: "single", key: "s", done: 1, want: 1 });
  await end();
  expect(played).toEqual(["s"]);
  expect(player.getState().mode).toBe("idle");
});

test("tapping the playing sound adds one more play, capped", async () => {
  const { player, played, flush, end } = setup();
  player.tap("s");
  await flush();
  player.tap("s");
  player.tap("s");
  expect(player.getState().want).toBe(3);
  await end();
  await end();
  await end();
  expect(played).toEqual(["s", "s", "s"]);
  expect(player.getState().mode).toBe("idle");

  player.tap("a");
  for (let i = 0; i < 40; i++) player.tap("a");
  expect(player.getState().want).toBe(lib.MAX_PLAYS);
});

test("the next play waits for the chosen gap", async () => {
  const { player, played, flush, end } = setup();
  player.setTimes(2);
  player.setGap(lib.GAP_MS.turn);
  player.tap("s");
  await flush();
  await end(lib.GAP_MS.turn - 1);
  expect(played).toEqual(["s"]);
  await jest.advanceTimersByTimeAsync(1);
  expect(played).toEqual(["s", "s"]);
});

test("a loop repeats until the same button is tapped", async () => {
  const { player, played, flush, end, stop } = setup();
  player.setTimes("loop");
  player.tap("s");
  await flush();
  await end();
  await end();
  expect(played).toEqual(["s", "s", "s"]);
  stop.mockClear();
  player.tap("s");
  expect(player.getState().mode).toBe("idle");
  expect(stop).toHaveBeenCalled();
  await jest.advanceTimersByTimeAsync(10_000);
  expect(played).toHaveLength(3);
});

test("a loop stops by itself after two minutes", async () => {
  const { player, flush } = setup();
  player.setTimes("loop");
  player.tap("s");
  await flush();
  await jest.advanceTimersByTimeAsync(lib.MAX_RUN_MS - 1);
  expect(player.getState().mode).toBe("single");
  await jest.advanceTimersByTimeAsync(1);
  expect(player.getState().mode).toBe("idle");
});

test("the time limit is for a loop only, also when Loop is chosen or left during a run", async () => {
  const { player, flush } = setup();
  player.playGroup(["s", "a"]);
  await flush();
  await jest.advanceTimersByTimeAsync(lib.MAX_RUN_MS * 2);
  expect(player.getState().mode).toBe("group");
  player.setTimes("loop");
  player.setTimes(2);
  await jest.advanceTimersByTimeAsync(lib.MAX_RUN_MS * 2);
  expect(player.getState().mode).toBe("group");
  player.setTimes("loop");
  await jest.advanceTimersByTimeAsync(lib.MAX_RUN_MS);
  expect(player.getState().mode).toBe("idle");
});

test("another sound stops the first", async () => {
  const { player, played, flush, end, stop } = setup();
  player.setTimes(3);
  player.tap("s");
  await flush();
  stop.mockClear();
  player.tap("a");
  expect(stop).toHaveBeenCalled();
  await flush();
  await end();
  await end();
  await end();
  expect(played).toEqual(["s", "a", "a", "a"]);
});

test("a group plays in order, each sound the chosen times", async () => {
  const { player, played, flush, end } = setup();
  player.setTimes(2);
  player.playGroup(["s", "a", "t"]);
  await flush();
  for (let i = 0; i < 6; i++) await end();
  expect(played).toEqual(["s", "s", "a", "a", "t", "t"]);
  expect(player.getState().mode).toBe("idle");
});

test("a group in a loop goes round, and Stop ends it", async () => {
  const { player, played, flush, end } = setup();
  player.setTimes("loop");
  player.playGroup(["s", "a"]);
  await flush();
  for (let i = 0; i < 4; i++) await end();
  expect(played).toEqual(["s", "a", "s", "a", "s"]);
  player.stop();
  await jest.advanceTimersByTimeAsync(10_000);
  expect(played).toHaveLength(5);
});

test("a load that finishes after Stop never plays", async () => {
  let release: () => void = () => undefined;
  const { player, played, flush } = setup(() => new Promise<void>((r) => (release = r)));
  player.tap("s");
  await flush();
  player.stop();
  release();
  await flush();
  expect(played).toEqual([]);
  expect(player.getState().mode).toBe("idle");
});

test("a load that finishes after another tap plays only the new sound", async () => {
  const waiting = new Map<string, () => void>();
  const { player, played, flush } = setup((key) => new Promise<void>((r) => void waiting.set(key, r)));
  player.tap("s");
  player.tap("a");
  waiting.get("a")!();
  waiting.get("s")!();
  await flush();
  expect(played).toEqual(["a"]);
});

test("a sound that cannot load stops the run and says so", async () => {
  const { player, played, flush } = setup(() => Promise.reject(new Error("offline")));
  player.tap("s");
  await flush();
  expect(played).toEqual([]);
  expect(player.getState()).toMatchObject({ mode: "idle", failed: true });
});
