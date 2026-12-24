/**
 * Phonics sound buttons — in-memory MongoDB; Drive is a map; the "recordings" are tiny fake buffers.
 *   query gate, GET /files/:id gate, and the loader (dry run / apply / re-run / changed clip).
 */
const mockDrive = new Map<string, Buffer>();
jest.mock("../modules/platform/services/DriveStore", () => {
  const actual = jest.requireActual("../modules/platform/services/DriveStore");
  return {
    DriveUnavailableError: actual.DriveUnavailableError,
    uploadToDrive: async (i: { data: Buffer }) => {
      const id = `drive-${mockDrive.size + 1}`;
      mockDrive.set(id, Buffer.from(i.data));
      return id;
    },
    downloadFromDrive: async (id: string) => mockDrive.get(id)!,
  };
});

import { promises as fs } from "fs";
import os from "os";
import path from "path";
import express from "express";
import request from "supertest";
import jwt from "jsonwebtoken";
import mongoose, { Types } from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";
import { graphql, type ExecutionResult } from "graphql";
import { builder } from "../schema";
import "../registerResolvers";
import { filesRouter } from "../routes/files";
import { StoredFile } from "../modules/platform/models/StoredFile";
import { PhonicsSound } from "../modules/phonics/models/PhonicsSound";
import { PhonicsChant } from "../modules/phonics/models/PhonicsChant";
import { loadPhonicsChants } from "../modules/phonics/services/loadPhonicsChants";
import { PHONICS_SOUNDS, phonicsFileName } from "../modules/phonics/constants";
import { loadPhonicsSounds, verifyPhonicsSounds, PhonicsLoadError } from "../modules/phonics/services/loadPhonicsSounds";
import type { AuthPayload } from "../context";

jest.setTimeout(120_000);

const app = express();
app.use("/files", filesRouter);

const ACTOR = new Types.ObjectId().toString();
let mongo: MongoMemoryServer;
let dir: string;

const auth = (role: AuthPayload["role"], granted: string[] = []): AuthPayload =>
  ({ userId: new Types.ObjectId().toString(), role, grantedPermissions: granted }) as AuthPayload;
const bearer = (a: AuthPayload) => `Bearer ${jwt.sign({ ...a }, process.env.JWT_SECRET ?? "dev-secret")}`;
const getFile = (fileId: unknown, a: AuthPayload) => request(app).get(`/files/${String(fileId)}`).set("Authorization", bearer(a));

const QUERY = `query { phonicsSounds { key group order label word fileId mime } }`;
const run = (a: AuthPayload) =>
  graphql({ schema: builder.toSchema(), source: QUERY, contextValue: { auth: a } }) as Promise<
    ExecutionResult<{ phonicsSounds: Array<{ key: string; group: number; order: number; label: string; word: string; fileId: string; mime: string }> }>
  >;

const load = (apply: boolean) => loadPhonicsSounds({ dir, apply, actorId: ACTOR });
const actions = (rows: Array<{ action: string }>) => [...new Set(rows.map((r) => r.action))];

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
  await PhonicsSound.init();
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "phonics-test-"));
  for (const s of PHONICS_SOUNDS) await fs.writeFile(path.join(dir, phonicsFileName(s)), `fake ${s.key}`);
});

afterAll(async () => {
  await fs.rm(dir, { recursive: true, force: true });
  await mongoose.disconnect();
  await mongo.stop();
});

test("the constant holds 42 sounds, six to a group, with unique keys", () => {
  expect(PHONICS_SOUNDS).toHaveLength(42);
  expect(new Set(PHONICS_SOUNDS.map((s) => s.key)).size).toBe(42);
  for (let g = 1; g <= 7; g++) expect(PHONICS_SOUNDS.filter((s) => s.group === g)).toHaveLength(6);
  expect(phonicsFileName(PHONICS_SOUNDS[0])).toBe("01-s.mp3");
  expect(phonicsFileName(PHONICS_SOUNDS[41])).toBe("42-ar.mp3");
});

test("a dry run writes nothing", async () => {
  const rows = await load(false);
  expect(rows).toHaveLength(42);
  expect(actions(rows)).toEqual(["new"]);
  expect(await PhonicsSound.countDocuments()).toBe(0);
  expect(await StoredFile.countDocuments()).toBe(0);
  expect(mockDrive.size).toBe(0);
});

test("a folder with a missing recording changes nothing", async () => {
  const gone = path.join(dir, "05-p.mp3");
  await fs.rm(gone);
  await expect(load(true)).rejects.toThrow(PhonicsLoadError);
  expect(await StoredFile.countDocuments()).toBe(0);
  await fs.writeFile(gone, "fake p");
});

test("apply writes all 42 and reads them back; a re-run changes nothing", async () => {
  expect(actions(await load(true))).toEqual(["new"]);
  expect(await PhonicsSound.countDocuments()).toBe(42);
  expect(await StoredFile.countDocuments({ kind: "phonics_sound" })).toBe(42);
  expect(await verifyPhonicsSounds(dir)).toEqual([]);

  expect(actions(await load(true))).toEqual(["same"]);
  expect(await StoredFile.countDocuments()).toBe(42);
});

test("a changed clip gets a new file, the old one is kept and no longer readable", async () => {
  const before = (await PhonicsSound.findOne({ key: "s" }).lean())!.fileId;
  await fs.writeFile(path.join(dir, "01-s.mp3"), "a better s");
  expect((await load(false)).find((r) => r.key === "s")!.action).toBe("replace");
  expect(await verifyPhonicsSounds(dir)).toEqual(["s: stored bytes differ from 01-s.mp3"]);

  const rows = await load(true);
  expect(rows.filter((r) => r.action !== "same").map((r) => r.key)).toEqual(["s"]);
  const after = (await PhonicsSound.findOne({ key: "s" }).lean())!.fileId;
  expect(String(after)).not.toBe(String(before));
  expect(await StoredFile.countDocuments()).toBe(43);
  expect(await verifyPhonicsSounds(dir)).toEqual([]);

  const holder = auth("TEACHER", ["phonics:view"]);
  expect((await getFile(before, holder)).status).toBe(403);
  expect((await getFile(after, holder)).status).toBe(200);
});

test("the query: only a phonics:view holder, never a guardian; 42 sounds in order", async () => {
  expect((await run(auth("TEACHER"))).errors).toBeDefined();
  expect((await run(auth("OFFICE"))).errors).toBeDefined();
  expect((await run(auth("GUARDIAN", ["phonics:view"]))).errors).toBeDefined();
  expect((await run(auth("PRINCIPAL"))).errors).toBeUndefined();

  const r = await run(auth("TEACHER", ["phonics:view"]));
  expect(r.errors).toBeUndefined();
  const rows = r.data!.phonicsSounds;
  expect(rows.map((s) => s.order)).toEqual(PHONICS_SOUNDS.map((s) => s.order));
  expect(rows[6]).toMatchObject({ key: "ck", group: 2, label: "c k", word: "cat", mime: "audio/mpeg" });
});

test("the file gate: teacher without the grant 403, guardian 403, granted 200", async () => {
  const { fileId } = (await PhonicsSound.findOne({ key: "a" }).lean())!;
  expect((await getFile(fileId, auth("TEACHER"))).status).toBe(403);
  expect((await getFile(fileId, auth("GUARDIAN"))).status).toBe(403);
  expect((await getFile(fileId, auth("GUARDIAN", ["phonics:view"]))).status).toBe(403);
  const ok = await getFile(fileId, auth("TEACHER", ["phonics:view"]));
  expect(ok.status).toBe(200);
  expect(ok.headers["content-type"]).toMatch(/audio\/mpeg/);
});

describe("chants", () => {
  const CHANTS_QUERY = `query { phonicsChants { key group order label word lines fileId } }`;
  type Row = { key: string; group: number; order: number; label: string; word: string; lines: string[]; fileId: string | null };
  const ask = (a: AuthPayload) =>
    graphql({ schema: builder.toSchema(), source: CHANTS_QUERY, contextValue: { auth: a } }) as Promise<ExecutionResult<{ phonicsChants: Row[] }>>;
  const holder = auth("TEACHER", ["phonics:view"]);
  const all = PHONICS_SOUNDS.map((s) => ({ key: s.key, lines: [`${s.word} one,`, `${s.word} two!`] }));
  const put = (chants: unknown, apply = true, audioDir?: string) => loadPhonicsChants({ chants, audioDir, apply, actorId: ACTOR });
  let audioDir: string;

  beforeAll(async () => {
    await PhonicsChant.init();
    audioDir = await fs.mkdtemp(path.join(os.tmpdir(), "phonics-chants-"));
  });
  afterAll(() => fs.rm(audioDir, { recursive: true, force: true }));

  test("a dry run writes nothing; apply stores the words with no recording, in teaching order", async () => {
    await put(all, false);
    expect(await PhonicsChant.countDocuments()).toBe(0);
    // Written in reverse, read in teaching order.
    expect(actions((await put([...all].reverse())).map((r) => ({ action: r.words })))).toEqual(["new"]);
    const rows = (await ask(holder)).data!.phonicsChants;
    expect(rows.map((r) => r.order)).toEqual(PHONICS_SOUNDS.map((s) => s.order));
    expect(rows[6]).toEqual({ key: "ck", group: 2, order: 7, label: "c k", word: "cat", lines: ["cat one,", "cat two!"], fileId: null });
  });

  test("a file with one chant changes that chant only", async () => {
    const others = () => PhonicsChant.find({ key: { $ne: "s" } }).sort({ key: 1 }).lean();
    const before = await others();
    expect(await put([{ key: "s", lines: ["new words"] }])).toEqual([{ key: "s", words: "changed", audio: "none", oldRecording: false }]);
    expect(await others()).toEqual(before);
    expect((await PhonicsChant.findOne({ key: "s" }).lean())!.lines).toEqual(["new words"]);
  });

  test("a recording is added alone, survives a change of words, and is behind the same gate", async () => {
    await fs.writeFile(path.join(audioDir, "02-a.mp3"), "chant a");
    const rows = await put(all.slice(0, 3), true, audioDir);
    expect(rows.map((r) => r.audio)).toEqual(["none", "new", "none"]);
    const { fileId } = (await ask(holder)).data!.phonicsChants[1];
    expect((await getFile(fileId, holder)).status).toBe(200);
    expect((await getFile(fileId, auth("TEACHER"))).status).toBe(403);
    expect((await getFile(fileId, auth("GUARDIAN", ["phonics:view"]))).status).toBe(403);

    expect((await put(all.slice(0, 3), true, audioDir)).map((r) => [r.words, r.audio])).toEqual([["same", "none"], ["same", "same"], ["same", "none"]]);
    expect((await put([{ key: "a", lines: ["other"] }]))[0]).toMatchObject({ words: "changed", oldRecording: true });
    expect(String((await PhonicsChant.findOne({ key: "a" }).lean())!.fileId)).toBe(fileId);

    await fs.writeFile(path.join(audioDir, "02-a.mp3"), "better chant a");
    expect((await put([{ key: "a", lines: ["other"] }], true, audioDir))[0].audio).toBe("changed");
    expect((await getFile(fileId, holder)).status).toBe(403); // the replaced recording
  });

  test.each([
    ["an unknown sound", [{ key: "zz", lines: ["x"] }]],
    ["a chant listed twice", [all[0], all[0]]],
    ["no lines", [{ key: "s", lines: [] }]],
    ["Bangla letters", [{ key: "s", lines: ["\u09b8 snake"] }]],
    ["not a list", { key: "s" }],
  ])("%s is refused before anything is written", async (_name, bad) => {
    const before = await PhonicsChant.find({}).lean();
    await expect(put(Array.isArray(bad) ? [all[5], ...bad] : bad)).rejects.toThrow(PhonicsLoadError);
    expect(await PhonicsChant.find({}).lean()).toEqual(before);
  });

  test("the query is refused without the grant and for a guardian", async () => {
    expect((await ask(auth("TEACHER"))).errors).toBeDefined();
    expect((await ask(auth("GUARDIAN", ["phonics:view"]))).errors).toBeDefined();
  });
});
