/**
 * Pieces of the mutation check that need no Stryker: choosing files, lines and tests, the cap,
 * the limits and the clean-up. Tested by `node --test` in this folder.
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const SKIPPED_DIRS = /(^|\/)(__tests__|__mocks__|test-setup|models|migrations|node_modules|dist|generated|__generated__)\//;

/** Server and shared source only: never tests, models, migrations, generated code or screens. */
export function isMutable(file) {
  if (!/^(server\/src|shared)\/.+\.ts$/.test(file)) return false;
  if (/\.(d|test|spec|generated)\.ts$/.test(file)) return false;
  return !SKIPPED_DIRS.test(file);
}

/** `git diff -U0` text → Map(file → Set of line numbers in the new version). */
export function parseDiff(text) {
  const out = new Map();
  let file = null;
  let inHeader = false;
  for (const line of text.split("\n")) {
    if (line.startsWith("diff --git ")) {
      inHeader = true;
      file = null;
    } else if (inHeader && line.startsWith("+++ ")) {
      file = line.startsWith("+++ b/") ? line.slice(6).replace(/\t$/, "") : null;
    } else if (line.startsWith("@@")) {
      inHeader = false;
      const m = /^@@ -\S+ \+(\d+)(?:,(\d+))? @@/.exec(line);
      if (!m || !file) continue;
      const count = m[2] === undefined ? 1 : Number(m[2]);
      if (!count) continue; // lines only removed
      const lines = out.get(file) ?? new Set();
      for (let i = 0; i < count; i++) lines.add(Number(m[1]) + i);
      out.set(file, lines);
    }
  }
  return out;
}

/** `path`, `path:12` or `path:10-40` → { file, lines: Set | null }. */
export function parseFileArg(arg) {
  const m = /^(.*?):(\d+)(?:-(\d+))?$/.exec(arg);
  if (!m) return { file: arg, lines: null };
  const from = Number(m[2]);
  const to = Number(m[3] ?? m[2]);
  const lines = new Set();
  for (let i = from; i <= to; i++) lines.add(i);
  return { file: m[1], lines };
}

const PRIORITY =
  /amount|money|fee|price|salary|payroll|paid|payment|balance|total|discount|waiv|taka|mark|grade|gpa|score|percent|pass|fail|letter|permission|role|principal|teacher|office|guardian|allow|assert|forbid|access|date|day|month|year|today|since|until|due|deadline|expir|time/i;

/** Money, marks, permissions and dates come first. */
export const isPriority = (lineText) => PRIORITY.test(lineText);

/**
 * The cap. `mutants` are { startLine, endLine } (1-based) of ONE OR MORE files, each with `file`.
 * A mutant is tested only when all of its lines are chosen. Lines are added priority first.
 * Returns the chosen lines per file, how many mutants that is, and the lines left out.
 */
export function selectLines(mutants, lineText, cap) {
  const starts = new Map(); // "file\0line" → { file, line }
  for (const m of mutants) starts.set(`${m.file}\0${m.startLine}`, { file: m.file, line: m.startLine });
  const order = [...starts.values()].sort(
    (a, b) =>
      Number(isPriority(lineText(b.file, b.line))) - Number(isPriority(lineText(a.file, a.line))) ||
      a.file.localeCompare(b.file) ||
      a.line - b.line,
  );
  const chosen = new Map();
  const within = (m) => {
    const lines = chosen.get(m.file);
    if (!lines) return false;
    for (let l = m.startLine; l <= m.endLine; l++) if (!lines.has(l)) return false;
    return true;
  };
  const leftOut = [];
  let count = 0;
  for (const { file, line } of order) {
    const before = new Set(chosen.get(file) ?? []);
    const want = chosen.get(file) ?? new Set();
    chosen.set(file, want);
    for (const m of mutants) if (m.file === file && m.startLine === line) for (let l = line; l <= m.endLine; l++) want.add(l);
    const next = mutants.filter(within).length;
    if (next > cap) {
      chosen.set(file, before);
      leftOut.push({ file, line });
    } else count = next;
  }
  return { chosen, count, total: mutants.length, leftOut };
}

/** Set of lines → [[from, to], …]. */
export function toRanges(lines) {
  const out = [];
  for (const l of [...lines].sort((a, b) => a - b)) {
    const last = out[out.length - 1];
    if (last && l === last[1] + 1) last[1] = l;
    else out.push([l, l]);
  }
  return out;
}

const IMPORT = /(?:^|\n)\s*(import|export)\s+(type\s+)?(?:[\w*{}\s,$]+?\s+from\s+)?["']([^"']+)["']|(?:require|requireActual|import)\(\s*["']([^"']+)["']\s*\)/g;

export function importsOf(source) {
  const out = [];
  for (const m of source.matchAll(IMPORT)) {
    if (m[2]) continue; // type-only
    out.push(m[3] ?? m[4]);
  }
  return out;
}

function resolveImport(from, spec, files) {
  if (spec === "@scd/shared") return "shared/index.ts";
  if (!spec.startsWith(".")) return null;
  const base = path.posix.join(path.posix.dirname(from), spec);
  return [base, `${base}.ts`, `${base}/index.ts`].find((f) => files.has(f)) ?? null;
}

const isTest = (f) => /\/__tests__\/.+\.test\.ts$/.test(f);

/**
 * The tests nearest to each target in the import graph (a test that imports the file, then a test
 * that imports an importer, …), a same-named one first, taken in turn per target up to `max`.
 * `files` = Map(repo path → source).
 */
export function pickTests(files, targets, max, maxHops = 3) {
  const importers = new Map();
  for (const [file, source] of files) {
    for (const spec of importsOf(source)) {
      const to = resolveImport(file, spec, files);
      if (!to) continue;
      if (!importers.has(to)) importers.set(to, []);
      importers.get(to).push(file);
    }
  }
  const perTarget = targets.map((target) => {
    const stem = path.posix.basename(target, ".ts").replace(/(Service|Math)$/, "").toLowerCase();
    const similar = (f) => Number(path.posix.basename(f).toLowerCase().startsWith(stem));
    const seen = new Set([target]);
    const found = [];
    let frontier = [target];
    for (let hop = 1; hop <= maxHops && frontier.length; hop++) {
      const next = [];
      for (const f of frontier)
        for (const up of importers.get(f) ?? []) {
          if (seen.has(up)) continue;
          seen.add(up);
          if (isTest(up)) found.push({ file: up, hop });
          else next.push(up);
        }
      frontier = next;
    }
    return found.sort((a, b) => a.hop - b.hop || similar(b.file) - similar(a.file) || a.file.localeCompare(b.file)).map((t) => t.file);
  });
  const chosen = new Set();
  for (let i = 0; chosen.size < max && perTarget.some((list) => i < list.length); i++)
    for (const list of perTarget) if (chosen.size < max && i < list.length) chosen.add(list[i]);
  const all = new Set(perTarget.flat());
  return { tests: [...chosen], leftOut: all.size - chosen.size, untested: targets.filter((_, i) => !perTarget[i].length) };
}

export function availableGb(meminfo = fs.readFileSync("/proc/meminfo", "utf8")) {
  const m = /MemAvailable:\s+(\d+) kB/.exec(meminfo);
  return m ? Number(m[1]) / 1024 / 1024 : os.freemem() / 1024 ** 3;
}

/** Processes of the run: the child's process group, and anything that names the work folder (mongod). */
export function processesOf(pgid, workDir) {
  const out = [];
  for (const name of fs.readdirSync("/proc")) {
    if (!/^\d+$/.test(name) || Number(name) === process.pid) continue;
    try {
      const stat = fs.readFileSync(`/proc/${name}/stat`, "utf8");
      const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
      const inGroup = Number(fields[2]) === pgid;
      if (!inGroup && !fs.readFileSync(`/proc/${name}/cmdline`, "utf8").includes(workDir)) continue;
      out.push({ pid: Number(name), rssBytes: Number(fields[21]) * 4096 });
    } catch {
      // the process ended while we were looking
    }
  }
  return out;
}

export function killRun(pgid, workDir) {
  for (const { pid } of processesOf(pgid, workDir)) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // already gone
    }
  }
}

/**
 * Run a command in its own process group at nice 10; stop it on the time limit or when the machine
 * runs low on memory. Nothing it started is left running. Returns { code, stopped, peakBytes }.
 */
export function runLimited(command, args, { cwd, env, workDir, timeoutMs, minFreeGb, log, onChild, freeGb = availableGb, everyMs = 1000 }) {
  return new Promise((resolve) => {
    const fd = fs.openSync(log, "a");
    const child = spawn("nice", ["-n", "10", command, ...args], { cwd, env, detached: true, stdio: ["ignore", fd, fd] });
    fs.closeSync(fd);
    onChild?.(child.pid);
    let stopped = null;
    let peakBytes = 0;
    const stop = (why) => {
      stopped ??= why;
      killRun(child.pid, workDir);
    };
    const timer = setTimeout(() => stop("time limit"), Math.max(0, timeoutMs));
    const watch = setInterval(() => {
      peakBytes = Math.max(peakBytes, processesOf(child.pid, workDir).reduce((sum, p) => sum + p.rssBytes, 0));
      if (freeGb() < minFreeGb) stop("low memory");
    }, everyMs);
    const done = (code) => {
      clearTimeout(timer);
      clearInterval(watch);
      killRun(child.pid, workDir);
      resolve({ code, stopped, peakBytes });
    };
    child.on("error", () => done(-1));
    child.on("exit", (code) => done(code));
  });
}

const PREFIX = "mutation-check-";

/** A new work folder; folders left by a run that was killed outright are removed first. */
export function makeWorkDir(tmp = os.tmpdir()) {
  for (const name of fs.readdirSync(tmp)) {
    if (!name.startsWith(PREFIX)) continue;
    const dir = path.join(tmp, name);
    try {
      const owner = Number(fs.readFileSync(path.join(dir, "owner.pid"), "utf8"));
      if (owner && !fs.existsSync(`/proc/${owner}`)) {
        killRun(-1, dir);
        fs.rmSync(dir, { recursive: true, force: true });
      }
    } catch {
      // not ours, or another run is just making it
    }
  }
  const dir = fs.mkdtempSync(path.join(tmp, PREFIX));
  fs.writeFileSync(path.join(dir, "owner.pid"), String(process.pid));
  return dir;
}

/** Real copies (never links: the copy gets changed), with node_modules linked in. */
export function copyRepo(root, dest, files) {
  for (const file of files) {
    const from = path.join(root, file);
    const stat = fs.lstatSync(from, { throwIfNoEntry: false });
    if (!stat?.isFile() || /(^|\/)\.env/.test(file)) continue;
    const to = path.join(dest, file);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(from, to);
  }
  for (const dir of ["node_modules", "server/node_modules", "shared/node_modules"]) {
    if (!fs.existsSync(path.join(root, dir))) continue;
    fs.mkdirSync(path.dirname(path.join(dest, dir)), { recursive: true });
    fs.symlinkSync(path.join(root, dir), path.join(dest, dir), "dir");
  }
}

const RULE_MUTATORS = /Equality|Conditional|Logical|Arithmetic|Boolean|Unary|Update|Assignment|MethodExpression|OptionalChaining/;

/** Lines of the chosen changes that have no result (the run was stopped), as "file:line". */
export function untriedLines(mutants, chosen, tested) {
  const left = new Map();
  for (const m of mutants) {
    let whole = chosen.has(m.file);
    for (let l = m.startLine; whole && l <= m.endLine; l++) whole = chosen.get(m.file).has(l);
    const key = `${m.file}:${m.startLine}`;
    if (whole) left.set(key, (left.get(key) ?? 0) + 1);
  }
  for (const t of tested) left.set(`${t.file}:${t.line}`, (left.get(`${t.file}:${t.line}`) ?? 0) - 1);
  return [...left].filter(([, n]) => n > 0).map(([key]) => key);
}

/** Survivors, most important first. */
export function sortSurvivors(survivors) {
  const rank = (s) => (s.priority ? 0 : 2) + (RULE_MUTATORS.test(s.mutator) ? 0 : 1);
  return [...survivors].sort((a, b) => rank(a) - rank(b) || a.file.localeCompare(b.file) || a.line - b.line);
}

/** The text at a 1-based location, on one line, shortened. */
export function snippet(source, start, end, width = 60) {
  const lines = source.split("\n").slice(start.line - 1, end.line);
  if (!lines.length) return "";
  lines[lines.length - 1] = lines[lines.length - 1].slice(0, end.column - 1);
  lines[0] = lines[0].slice(start.column - 1);
  return shorten(lines.join(" "), width);
}

export function shorten(text, width = 60) {
  const one = text.replace(/\s+/g, " ").trim();
  return one.length > width ? `${one.slice(0, width - 1)}…` : one;
}
