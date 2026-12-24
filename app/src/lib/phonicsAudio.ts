/**
 * Platform audio for the phonics sound buttons — the other half of phonicsPlayer.ts.
 *
 * Clips are kept by fileId so a tap is instant: ANDROID in documentDirectory (they play with no
 * internet after the first opening), WEB as blob URLs in memory, freed by `dispose()`.
 * voicePlayer.playClip is not used: it revokes and refetches on every play.
 *
 * expo-av is a NATIVE module: an APK built before it has no `ExponentAV` and importing the package
 * there throws at load, so it is only `require`d after `requireOptionalNativeModule` confirms it.
 */
import { Platform } from "react-native";
import { requireOptionalNativeModule } from "expo";
import * as FileSystem from "expo-file-system";
import { keepStoredFileAndroid, localUriForStoredFile } from "./files";
import { getItem, setItem } from "./storage";

const nativeAudio: boolean = Platform.OS === "android" && !!requireOptionalNativeModule("ExponentAV");

/** This build can play a sound (web, or an Android APK with the audio module). */
export function canPlayPhonics(): boolean {
  if (Platform.OS === "web") return typeof Audio !== "undefined";
  return nativeAudio;
}

export interface PhonicsClip {
  key: string;
  fileId: string;
}

export interface PhonicsAudio {
  /** Fetch every clip ahead of the first tap. Failures are left for the tap to report. */
  preload(clips: PhonicsClip[]): Promise<void>;
  load(key: string): Promise<void>;
  /** Start the clip; resolves when it ends or is stopped. */
  play(key: string): Promise<void>;
  stop(): void;
  dispose(): void;
}

type AvLib = typeof import("expo-av");
type AvSound = InstanceType<AvLib["Audio"]["Sound"]>;

const dir = (): string => `${FileSystem.documentDirectory}phonics/`;

export function createPhonicsAudio(): PhonicsAudio {
  const fileIds = new Map<string, string>();
  /** fileId → local address (the promise, so a tap during preload waits for the same download). */
  const cache = new Map<string, Promise<string>>();
  /** Bumped by stop(): a play still being set up must not start. */
  let turn = 0;
  let disposed = false;
  let endCurrent: (() => void) | null = null;
  // One element for the web: a browser that unlocked it on a tap lets it play again.
  let element: HTMLAudioElement | null = null;
  let sound: { uri: string; player: AvSound; ms: number } | null = null;

  async function fetchClip(fileId: string): Promise<string> {
    if (Platform.OS === "web") {
      const url = await localUriForStoredFile(fileId, "mp3");
      if (disposed) URL.revokeObjectURL(url);
      return url;
    }
    await FileSystem.makeDirectoryAsync(dir(), { intermediates: true });
    const target = `${dir()}${fileId}.mp3`;
    await keepStoredFileAndroid(fileId, target);
    return target;
  }

  function uriFor(key: string): Promise<string> {
    const fileId = fileIds.get(key);
    if (!fileId) return Promise.reject(new Error(`unknown sound ${key}`));
    let p = cache.get(fileId);
    if (!p) {
      p = fetchClip(fileId);
      cache.set(fileId, p);
      p.catch(() => cache.delete(fileId)); // try again on the next tap
    }
    return p;
  }

  /** Let go of the loaded player. The reference goes first: a tap during the unload must not reuse it. */
  async function dropPlayer(): Promise<void> {
    const old = sound;
    sound = null;
    await old?.player.unloadAsync().catch(() => undefined);
  }

  /** A copy that would not play is forgotten, so the next tap fetches it again. */
  async function forgetClip(key: string, uri: string): Promise<void> {
    const fileId = fileIds.get(key);
    if (fileId) cache.delete(fileId);
    if (Platform.OS === "web") return URL.revokeObjectURL(uri);
    await dropPlayer();
    await FileSystem.deleteAsync(uri, { idempotent: true }).catch(() => undefined);
  }

  function stop(): void {
    turn += 1;
    element?.pause();
    void sound?.player.stopAsync().catch(() => undefined);
    endCurrent?.();
    endCurrent = null;
  }

  async function playWeb(uri: string, me: number): Promise<void> {
    element = element ?? new Audio();
    const el = element;
    el.src = uri;
    const ended = new Promise<void>((resolve, reject) => {
      endCurrent = resolve;
      el.onended = () => resolve();
      el.onerror = () => reject(new Error("playback failed"));
    });
    ended.catch(() => undefined); // if play() itself throws, nobody awaits this one
    try {
      await el.play();
    } catch (e) {
      if (me !== turn) return; // our own stop() interrupted it
      throw e;
    }
    await ended;
  }

  async function playNative(uri: string, me: number): Promise<void> {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { Audio: AV } = require("expo-av") as AvLib;
    // The last clip stays loaded, so repeats start at once.
    if (sound?.uri !== uri) {
      await dropPlayer();
      await AV.setAudioModeAsync({ allowsRecordingIOS: false, playsInSilentModeIOS: true });
      const { sound: created, status } = await AV.Sound.createAsync({ uri }, { shouldPlay: false });
      // A newer tap or a stop came while this one was loading: drop it.
      if (disposed || me !== turn) {
        await created.unloadAsync().catch(() => undefined);
        return;
      }
      sound = { uri, player: created, ms: (status.isLoaded && status.durationMillis) || 5000 };
    }
    if (!sound || me !== turn) return;
    const { player, ms } = sound;
    let guard: ReturnType<typeof setTimeout> | undefined;
    const ended = new Promise<void>((resolve, reject) => {
      endCurrent = resolve;
      // Another app that takes the sound for good sends no end event: never wait for ever.
      guard = setTimeout(resolve, ms + 3000);
      player.setOnPlaybackStatusUpdate((status) => {
        if (status.isLoaded) {
          if (status.didJustFinish) resolve();
        } else if (status.error) reject(new Error(status.error));
      });
    });
    ended.catch(() => undefined);
    try {
      await player.replayAsync();
      // Stopped meanwhile: stop() has silenced this player itself. Stopping it again here could cut
      // off a newer play of the same clip.
      if (me !== turn) return;
      await ended;
    } finally {
      clearTimeout(guard);
    }
  }

  return {
    async preload(clips) {
      for (const c of clips) fileIds.set(c.key, c.fileId);
      // A few at a time: 42 parallel downloads are unkind to a weak connection.
      const queue = clips.map((c) => c.key);
      const worker = async (): Promise<void> => {
        for (let key = queue.shift(); key !== undefined && !disposed; key = queue.shift()) {
          await uriFor(key).catch(() => undefined);
        }
      };
      await Promise.all([worker(), worker(), worker(), worker()]);
    },
    async load(key) {
      await uriFor(key);
    },
    async play(key) {
      const me = turn;
      const uri = await uriFor(key);
      if (me !== turn || disposed) return;
      try {
        if (Platform.OS === "web") await playWeb(uri, me);
        else await playNative(uri, me);
      } catch (e) {
        if (me !== turn) return; // an older play, broken off by a newer one
        // Refused only because a call or another app holds the sound: the copy itself is good.
        if (!/focus/i.test(String(e)) && !/NotAllowed/.test(String(e))) await forgetClip(key, uri);
        throw e;
      }
    },
    stop,
    dispose() {
      stop();
      disposed = true;
      void dropPlayer();
      if (Platform.OS === "web") {
        for (const p of cache.values()) void p.then((url) => URL.revokeObjectURL(url)).catch(() => undefined);
      }
      cache.clear();
    },
  };
}

/** The two kept lists; "list" is the sound buttons. */
export type PhonicsListName = "list" | "chants";
const listKey = (name: PhonicsListName): string => (name === "list" ? "phonics_sounds_v1" : "phonics_chants_v1");
const listFile = (name: PhonicsListName): string => `${dir()}${name}.json`;

/**
 * The last sound or chant list, kept so the page still shows with no internet. Android writes a file (the
 * list is larger than SecureStore likes); web uses the app's storage helper.
 */
export async function savePhonicsList(json: string, name: PhonicsListName = "list"): Promise<void> {
  try {
    if (Platform.OS === "web") return await setItem(listKey(name), json);
    await FileSystem.makeDirectoryAsync(dir(), { intermediates: true });
    await FileSystem.writeAsStringAsync(listFile(name), json);
  } catch {
    // Offline memory is a convenience only.
  }
}

export async function readPhonicsList(name: PhonicsListName = "list"): Promise<string | null> {
  try {
    if (Platform.OS === "web") return await getItem(listKey(name));
    return await FileSystem.readAsStringAsync(listFile(name));
  } catch {
    return null;
  }
}
