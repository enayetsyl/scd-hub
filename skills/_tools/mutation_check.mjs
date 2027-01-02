#!/usr/bin/env node
/**
 * "Do our tests really catch mistakes?" — changes one small thing at a time in a COPY of the code,
 * runs the nearest tests and lists each change that no test noticed. Advises only: always exit 0.
 * How to use and read it: skills/mutation-check/SKILL.md
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as lib from "./mutation/lib.mjs";

const HELP = `node skills/_tools/mutation_check.mjs [files…] [options]
  (no files)        server/shared source changed against origin/dev, changed lines only
  file | file:10-40 just these
  --all-lines       the whole of each named file
  --base <ref>      compare with another ref (default origin/dev)
  --tests <a,b>     also run these test files
  --max-tests <n>   nearest tests to use (default 8)
  --max-mutants <n> cap (default 80)
  --minutes <n>     time limit (default 10)`;

const TOOLS = path.join(path.dirname(fileURLToPath(import.meta.url)), "mutation");
const MIN_FREE_GB = 6;

function parseArgs(argv) {
  const opts = { files: [], base: "origin/dev", tests: [], maxTests: 8, maxMutants: 80, minutes: 10, allLines: false };
  const numbers = { "--max-tests": "maxTests", "--max-mutants": "maxMutants", "--minutes": "minutes" };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--help") opts.help = true;
    else if (a === "--all-lines") opts.allLines = true;
    else if (a === "--base") opts.base = argv[++i];
    else if (a === "--tests") opts.tests = String(argv[++i]).split(",");
    else if (numbers[a]) {
      const n = Number(argv[++i]);
      if (!(n > 0)) throw new Error(`${a} needs a number above 0`);
      opts[numbers[a]] = n;
    } else if (a.startsWith("--")) throw new Error(`unknown option ${a}`);
    else opts.files.push(a);
  }
  return opts;
}

let root;
const git = (...args) => execFileSync("git", ["-C", root, ...args], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");
const allLines = (file) => new Set(read(file).split("\n").map((_, i) => i + 1));

/** Map(file → lines to mutate), and why anything was left out. */
function targetsOf(opts) {
  const base = git("merge-base", opts.base, "HEAD").trim();
  const changed = lib.parseDiff(git("diff", "-U0", "--no-color", "--no-ext-diff", "--src-prefix=a/", "--dst-prefix=b/", base));
  for (const file of git("ls-files", "--others", "--exclude-standard").split("\n").filter(Boolean)) {
    if (lib.isMutable(file)) changed.set(file, allLines(file));
  }
  const targets = new Map();
  const skipped = [];
  const asked = opts.files.length
    ? opts.files.map((arg) => {
        const { file, lines } = lib.parseFileArg(arg);
        return { file: path.relative(root, path.resolve(file)).split(path.sep).join("/"), lines };
      })
    : [...changed.keys()].map((file) => ({ file, lines: null }));
  for (const { file, lines } of asked) {
    if (!lib.isMutable(file)) skipped.push(`${file}: not server/shared source (tests, models, migrations, screens are never changed)`);
    else if (!fs.existsSync(path.join(root, file))) skipped.push(`${file}: no such file`);
    else {
      const use = lines ?? (opts.allLines ? allLines(file) : changed.get(file));
      if (use?.size) targets.set(file, new Set([...(targets.get(file) ?? []), ...use]));
      else skipped.push(`${file}: no changed lines (use --all-lines or ${file}:from-to)`);
    }
  }
  return { targets, skipped };
}

/** Every mutant Stryker would make on the chosen lines, so the cap can be applied first. */
async function listMutants(targets) {
  const entry = path.join(TOOLS, "node_modules/@stryker-mutator/instrumenter/dist/src/index.js");
  const { Instrumenter } = await import(pathToFileURL(entry).href);
  const quiet = () => {};
  const logger = { trace: quiet, debug: quiet, info: quiet, warn: quiet, error: quiet, fatal: quiet, isDebugEnabled: () => false, isTraceEnabled: () => false };
  const files = [...targets].map(([file, lines]) => ({
    name: file,
    content: read(file),
    mutate: lib.toRanges(lines).map(([from, to]) => ({ start: { line: from - 1, column: 0 }, end: { line: to - 1, column: Number.MAX_SAFE_INTEGER } })),
  }));
  const result = await new Instrumenter(logger).instrument(files, { plugins: null, excludedMutations: [], ignorers: [] });
  return result.mutants.map((m) => ({ file: m.fileName, startLine: m.location.start.line + 1, endLine: m.location.end.line + 1 }));
}

function writeConfig(copy, chosen, tests, opts) {
  const jestConfig = `const base = require("./jest.config.js");
const [, tsJest] = base.transform["^.+\\\\.tsx?$"];
module.exports = {
  ...base,
  // transpile only: a changed line need not type-check, and it starts much faster
  transform: { "^.+\\\\.tsx?$": ["ts-jest", { ...tsJest, diagnostics: false, isolatedModules: true }] },
  testMatch: ${JSON.stringify(tests.map((t) => `<rootDir>/${t.replace(/^server\//, "")}`))},
  setupFiles: [${JSON.stringify(path.join(TOOLS, "netguard.cjs"))}],
};
`;
  fs.writeFileSync(path.join(copy, "server/jest.mutation.config.js"), jestConfig);
  const mutate = [];
  for (const [file, lines] of chosen) for (const [from, to] of lib.toRanges(lines)) mutate.push(`${file}:${from}-${to}`);
  const config = {
    mutate,
    testRunner: "jest",
    plugins: [path.join(TOOLS, "node_modules/@stryker-mutator/jest-runner/dist/src/index.js"), path.join(TOOLS, "reporter.mjs")],
    jest: { projectType: "custom", configFile: "server/jest.mutation.config.js", enableFindRelatedTests: false },
    coverageAnalysis: "perTest",
    reporters: ["jsonl"],
    concurrency: 1,
    inPlace: true, // the folder is already our own throw-away copy
    disableTypeChecks: true,
    dryRunTimeoutMinutes: opts.minutes,
    timeoutMS: 20000,
    checkers: [],
    allowEmpty: true,
    tempDirName: ".stryker-tmp",
  };
  fs.writeFileSync(path.join(copy, "stryker.config.json"), JSON.stringify(config, null, 2));
}

const childEnv = (workDir, out) => ({
  PATH: process.env.PATH,
  HOME: process.env.HOME,
  LANG: process.env.LANG ?? "C.UTF-8",
  ...(process.env.TZ ? { TZ: process.env.TZ } : {}),
  TMPDIR: path.join(workDir, "tmp"),
  NODE_ENV: "test",
  MONGOMS_RUNTIME_DOWNLOAD: "false",
  MUTATION_OUT: out,
});

const rows = (out) =>
  fs.existsSync(out)
    ? fs.readFileSync(out, "utf8").split("\n").filter(Boolean).flatMap((l) => {
        try {
          return [JSON.parse(l)];
        } catch {
          return []; // cut off when the run was stopped
        }
      })
    : [];

const inRepo = (file) => file.replace(/^.*?\/copy\//, "");

function report({ results, run, mutants, chosen, mutantCount, seconds, log, sources }) {
  const tested = results.filter((r) => r.type === "mutant");
  const count = (...s) => tested.filter((r) => s.includes(r.status)).length;
  const survivors = lib.sortSurvivors(
    tested
      .filter((r) => r.status === "Survived" || r.status === "NoCoverage")
      .map((r) => {
        const file = inRepo(r.file);
        const source = sources.get(file) ?? "";
        const line = r.location.start.line;
        return {
          file,
          line,
          mutator: r.mutator,
          priority: lib.isPriority(source.split("\n")[line - 1] ?? ""),
          was: lib.snippet(source, r.location.start, r.location.end),
          now: lib.shorten(r.replacement ?? ""),
          uncovered: r.status === "NoCoverage",
        };
      }),
  );
  if (survivors.length) console.log("\nNo test noticed these changes (money, marks, permissions, dates first):");
  for (const s of survivors) {
    console.log(`  ${s.file}:${s.line}  \`${s.was}\` → \`${s.now || "(removed)"}\`  [${s.mutator}]${s.uncovered ? " no test runs this line" : ""}`);
  }
  console.log(
    `\n${tested.length} of ${mutantCount} changes tried: ${count("Killed", "Timeout")} noticed, ${count("Survived")} not noticed, ` +
      `${count("NoCoverage")} on lines no chosen test runs, ${count("RuntimeError", "CompileError", "Ignored")} not usable.`,
  );
  console.log(`Time ${Math.round(seconds)} s, highest memory ${(run.peakBytes / 1024 ** 3).toFixed(2)} GB.`);
  if (run.stopped) {
    console.log(`STOPPED (${run.stopped}): ${mutantCount - tested.length} changes were not tried, on lines:`);
    const done = tested.map((r) => ({ file: inRepo(r.file), line: r.location.start.line }));
    console.log(`  ${lib.untriedLines(mutants, chosen, done).join(" ")}`);
  }
  else if (run.code !== 0) {
    console.log(`The run failed (exit ${run.code}); this is not a clean result. Last lines of its log:`);
    console.log(fs.readFileSync(log, "utf8").trimEnd().split("\n").slice(-25).join("\n"));
  }
}

let workDir = null;
let childPid = null;
function cleanUp() {
  if (!workDir) return;
  if (childPid) lib.killRun(childPid, workDir);
  fs.rmSync(workDir, { recursive: true, force: true, maxRetries: 3 });
  workDir = null;
}

async function main(argv) {
  const started = Date.now();
  const opts = parseArgs(argv);
  if (opts.help) return console.log(HELP);
  root = execFileSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" }).trim();
  if (!fs.existsSync(path.join(TOOLS, "node_modules/@stryker-mutator/core"))) {
    return console.log("Stryker is not installed yet. Run once: npm ci --prefix skills/_tools/mutation");
  }
  const { targets, skipped } = targetsOf(opts);
  for (const s of skipped) console.log(`left out: ${s}`);
  if (!targets.size) return console.log("Nothing to check.");
  const free = lib.availableGb();
  if (free < MIN_FREE_GB) return console.log(`Not run: ${free.toFixed(1)} GB of memory is available, ${MIN_FREE_GB} GB is needed.`);

  const mutants = await listMutants(targets);
  if (!mutants.length) return console.log("Nothing on these lines can be changed (types, imports, comments).");
  const sources = new Map([...targets.keys()].map((f) => [f, read(f)]));
  const pick = lib.selectLines(mutants, (f, l) => sources.get(f).split("\n")[l - 1] ?? "", opts.maxMutants);

  const listed = git("ls-files", "-z", "--cached", "--others", "--exclude-standard").split("\0").filter(Boolean);
  const code = new Map(listed.filter((f) => /^(server\/src|shared)\/.*\.ts$/.test(f) && fs.existsSync(path.join(root, f))).map((f) => [f, read(f)]));
  const near = lib.pickTests(code, [...targets.keys()], opts.maxTests);
  const tests = [...new Set([...near.tests, ...opts.tests.map((t) => path.relative(root, path.resolve(t)))])];
  console.log(`Files: ${[...targets.keys()].join(", ")}`);
  console.log(`Tests used: ${tests.map((t) => path.basename(t)).join(", ") || "none"}`);
  if (near.leftOut) console.log(`left out: ${near.leftOut} farther test files (--max-tests or --tests to add)`);
  for (const f of near.untested) console.log(`no test imports ${f}, even indirectly`);
  if (pick.leftOut.length) {
    console.log(`left out: ${pick.total - pick.count} changes over the cap of ${opts.maxMutants}, on lines:`);
    console.log(`  ${pick.leftOut.map((l) => `${l.file}:${l.line}`).join(" ")}`);
  }
  if (!tests.length || !pick.count) return console.log("Nothing to run.");

  workDir = lib.makeWorkDir();
  const copy = path.join(workDir, "copy");
  const out = path.join(workDir, "results.jsonl");
  const log = path.join(workDir, "stryker.log");
  fs.mkdirSync(path.join(workDir, "tmp"));
  lib.copyRepo(root, copy, listed);
  writeConfig(copy, pick.chosen, tests, opts);

  const run = await lib.runLimited(process.execPath, [path.join(TOOLS, "node_modules/@stryker-mutator/core/bin/stryker.js"), "run"], {
    cwd: copy,
    env: childEnv(workDir, out),
    workDir,
    log,
    timeoutMs: opts.minutes * 60_000 - (Date.now() - started),
    minFreeGb: MIN_FREE_GB,
    onChild: (pid) => (childPid = pid),
  });
  report({ results: rows(out), run, mutants, chosen: pick.chosen, mutantCount: pick.count, seconds: (Date.now() - started) / 1000, log, sources });
}

for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
  process.on(signal, () => {
    cleanUp();
    process.exit(0);
  });
}

main(process.argv.slice(2))
  .catch((err) => console.log(`mutation check could not run: ${err.message}`))
  .finally(cleanUp);
