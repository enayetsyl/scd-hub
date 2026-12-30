/** `node --test` in this folder. Needs no install: Stryker itself is not loaded. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { test } from "node:test";
import * as lib from "./lib.mjs";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "mc-test-"));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const alive = (pid) => fs.existsSync(`/proc/${pid}`) && !/\) Z /.test(fs.readFileSync(`/proc/${pid}/stat`, "utf8"));

test("only server and shared source is ever changed", () => {
  for (const f of ["server/src/modules/finance/services/A.ts", "shared/vocab.ts"]) assert.equal(lib.isMutable(f), true, f);
  for (const f of [
    "server/src/__tests__/a.test.ts",
    "server/src/test-setup/pauseStub.ts",
    "server/src/modules/finance/models/A.ts",
    "server/scripts/migrations/x.ts",
    "server/src/migrations/x.ts",
    "server/src/generated/x.ts",
    "shared/index.d.ts",
    "shared/dist/index.ts",
    "app/src/screens/A.tsx",
    "app/src/lib/a.ts",
    "server/src/a.json",
  ]) assert.equal(lib.isMutable(f), false, f);
});

test("changed lines come from the diff; removed lines and files do not", () => {
  const diff = [
    "diff --git a/shared/a.ts b/shared/a.ts",
    "--- a/shared/a.ts",
    "+++ b/shared/a.ts",
    "@@ -3 +3 @@",
    "-x",
    "+++ b/looks/like/a/header.ts",
    "@@ -9,2 +9,0 @@",
    "-gone",
    "-gone",
    "@@ -20,0 +19,3 @@ function f() {",
    "+a",
    "diff --git a/shared/b.ts b/shared/b.ts",
    "--- a/shared/b.ts",
    "+++ /dev/null",
    "@@ -1,2 +0,0 @@",
  ].join("\n");
  const got = lib.parseDiff(diff);
  assert.deepEqual([...got.keys()], ["shared/a.ts"]);
  assert.deepEqual([...got.get("shared/a.ts")], [3, 19, 20, 21]);
});

test("a named file may carry a line or a range", () => {
  assert.deepEqual(lib.parseFileArg("shared/a.ts"), { file: "shared/a.ts", lines: null });
  assert.deepEqual([...lib.parseFileArg("shared/a.ts:4-6").lines], [4, 5, 6]);
  assert.deepEqual([...lib.parseFileArg("shared/a.ts:4").lines], [4]);
});

test("the cap takes money and permission lines first and names what it left out", () => {
  const text = { 1: "const x = a > b;", 2: "if (fee > 0) return;", 3: "const y = c + d;" };
  const m = (line, end = line) => ({ file: "f.ts", startLine: line, endLine: end });
  const got = lib.selectLines([m(1), m(2), m(2), m(3)], (_f, l) => text[l], 3);
  assert.deepEqual([...got.chosen.get("f.ts")].sort(), [1, 2]);
  assert.equal(got.count, 3);
  assert.equal(got.total, 4);
  assert.deepEqual(got.leftOut, [{ file: "f.ts", line: 3 }]);
});

test("the cap counts a change that spans lines only with all of them chosen, and never goes over", () => {
  const got = lib.selectLines(
    [{ file: "f.ts", startLine: 1, endLine: 3 }, { file: "f.ts", startLine: 2, endLine: 2 }],
    () => "",
    1,
  );
  assert.equal(got.count, 1);
  assert.deepEqual(got.leftOut, [{ file: "f.ts", line: 1 }]);
  assert.deepEqual(lib.toRanges(new Set([5, 1, 2, 3, 9])), [[1, 3], [5, 5], [9, 9]]);
});

test("the nearest tests are picked; type-only imports and mocks do not count", () => {
  const files = new Map([
    ["server/src/m/fee.ts", ""],
    ["server/src/m/use.ts", 'import { a } from "./fee";'],
    ["server/src/m/typed.ts", 'import type { A } from "./fee";'],
    ["server/src/__tests__/far.test.ts", 'import "../m/use";'],
    ["server/src/__tests__/fee.test.ts", 'import {\n  a,\n} from "../m/fee";'],
    ["server/src/__tests__/typed.test.ts", 'import "../m/typed";'],
    ["server/src/__tests__/mocked.test.ts", 'jest.mock("../m/fee", () => ({}));'],
  ]);
  const got = lib.pickTests(files, ["server/src/m/fee.ts"], 8);
  assert.deepEqual(got.tests, ["server/src/__tests__/fee.test.ts", "server/src/__tests__/far.test.ts"]);
  const one = lib.pickTests(files, ["server/src/m/fee.ts"], 1);
  assert.deepEqual([one.tests.length, one.leftOut], [1, 1]);
  assert.deepEqual(lib.pickTests(files, ["server/src/m/typed.ts", "shared/x.ts"], 8).untested, ["shared/x.ts"]);
});

test("a stopped run names the lines it did not try", () => {
  const m = (line, end = line) => ({ file: "f.ts", startLine: line, endLine: end });
  const chosen = new Map([["f.ts", new Set([1, 2, 3])]]);
  const got = lib.untriedLines([m(1), m(2), m(2), m(3, 9)], chosen, [{ file: "f.ts", line: 1 }, { file: "f.ts", line: 2 }]);
  assert.deepEqual(got, ["f.ts:2"]);
});

test("survivors on money lines and rule changes come first", () => {
  const s = (line, priority, mutator) => ({ file: "f.ts", line, priority, mutator });
  const got = lib.sortSurvivors([s(1, false, "StringLiteral"), s(2, true, "StringLiteral"), s(3, false, "EqualityOperator"), s(4, true, "ConditionalExpression")]);
  assert.deepEqual(got.map((x) => x.line), [4, 2, 3, 1]);
});

const limits = (dir, extra) => ({ cwd: dir, env: process.env, workDir: dir, log: path.join(dir, "log"), timeoutMs: 20_000, minFreeGb: 6, freeGb: () => 100, everyMs: 50, ...extra });
/** Starts a grandchild in its own session (as mongod may be) that names the work folder. */
const SPAWNER = `
const { spawn } = require("node:child_process");
const c = spawn(process.execPath, ["-e", "setInterval(()=>{},1000)", process.argv[1]], { detached: true, stdio: "ignore" });
require("node:fs").writeFileSync(process.argv[1] + "/grandchild", String(c.pid));
setInterval(()=>{}, 1000);`;

for (const [why, extra] of [
  ["time limit", { timeoutMs: 1500 }],
  ["low memory", {}],
]) {
  test(`${why}: the run is stopped and nothing it started is left`, async () => {
    const dir = tmp();
    // "low memory" starts once the grandchild exists
    const low = why === "low memory" ? { freeGb: () => (fs.existsSync(path.join(dir, "grandchild")) ? 1 : 100) } : {};
    const got = await lib.runLimited(process.execPath, ["-e", SPAWNER, dir], limits(dir, { ...extra, ...low }));
    assert.equal(got.stopped, why);
    assert.ok(got.peakBytes > 0);
    const pid = Number(fs.readFileSync(path.join(dir, "grandchild"), "utf8"));
    await sleep(200);
    assert.equal(alive(pid), false);
    fs.rmSync(dir, { recursive: true, force: true });
  });
}

test("a run that ends by itself keeps its exit code, at nice 10", async () => {
  const dir = tmp();
  const got = await lib.runLimited(process.execPath, ["-e", "console.log(require('os').getPriority()); process.exit(3)"], limits(dir));
  assert.deepEqual([got.code, got.stopped], [3, null]);
  assert.equal(Number(fs.readFileSync(path.join(dir, "log"), "utf8")), Math.min(19, os.getPriority() + 10));
  fs.rmSync(dir, { recursive: true, force: true });
});

test("the copy holds real files, never a .env, and removing it leaves the original", () => {
  const root = tmp();
  const dest = tmp();
  fs.mkdirSync(path.join(root, "shared"));
  fs.mkdirSync(path.join(root, "node_modules"));
  fs.writeFileSync(path.join(root, "node_modules/keep"), "1");
  fs.writeFileSync(path.join(root, "shared/a.ts"), "original");
  fs.writeFileSync(path.join(root, ".env"), "SECRET=1");
  lib.copyRepo(root, dest, ["shared/a.ts", ".env", "shared/deleted.ts"]);
  assert.equal(fs.existsSync(path.join(dest, ".env")), false);
  fs.writeFileSync(path.join(dest, "shared/a.ts"), "mutated");
  fs.rmSync(dest, { recursive: true, force: true });
  assert.equal(fs.readFileSync(path.join(root, "shared/a.ts"), "utf8"), "original");
  assert.equal(fs.readFileSync(path.join(root, "node_modules/keep"), "utf8"), "1");
  fs.rmSync(root, { recursive: true, force: true });
});

test("a folder left by a killed run is removed by the next one; a live run's folder is kept", () => {
  const base = tmp();
  const make = (name, pid) => {
    fs.mkdirSync(path.join(base, name));
    fs.writeFileSync(path.join(base, name, "owner.pid"), String(pid));
  };
  make("mutation-check-dead", 999999999);
  make("mutation-check-live", process.pid);
  const dir = lib.makeWorkDir(base);
  assert.deepEqual(fs.readdirSync(base).sort(), [path.basename(dir), "mutation-check-live"].sort());
  fs.rmSync(base, { recursive: true, force: true });
});

test("the copy's tests cannot reach the network", () => {
  const guard = createRequire(import.meta.url).resolve("./netguard.cjs");
  const script = `
    require(${JSON.stringify(guard)});
    const net = require("node:net");
    for (const args of [[443, "example.com"], [{ port: 443, host: "10.0.0.1" }]]) {
      try { net.connect(...args); process.exit(1); } catch (e) { if (!/blocked/.test(e.message)) process.exit(2); }
    }
    const server = net.createServer((s) => s.end()).listen(0, "127.0.0.1", () => {
      net.connect(server.address().port, "127.0.0.1").on("close", () => server.close()).resume();
    });`;
  execFileSync(process.execPath, ["-e", script], { timeout: 10_000 });
});

test("the command always exits 0, also when it cannot run", () => {
  const tool = path.join(path.dirname(createRequire(import.meta.url).resolve("./lib.mjs")), "..", "mutation_check.mjs");
  for (const args of [["--nope"], ["--help"]]) {
    execFileSync(process.execPath, [tool, ...args], { encoding: "utf8" });
  }
});
