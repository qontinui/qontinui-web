#!/usr/bin/env node
// @ts-check
/**
 * test-durations — turn vitest JSON reports into `test-durations.json`, the
 * per-file weights Frontend CI's unit shards are packed by
 * (`src/test/shardSequencer.ts`; plan
 * `2026-12-08-web-frontend-ci-unit-tests-outrun-their-job-bounds-on-a-loaded-runner-so-both-jobs-are-cancelled`,
 * Phase 1 step 2).
 *
 *   node scripts/test-durations.mjs [--root <dir>] --out <file> <report.json>...
 *
 * Each report is vitest's `--reporter=json` output. A file's seconds in one
 * report are its `testResults[]` entry's `endTime - startTime`: from the first
 * of its tests to start to the last to end. No field of the report carries the
 * file's import and collection time, so a weight is the file's test time, not
 * everything its worker spends on it. Only relative weights matter: a stale or
 * rough weight moves the balance between shards, never which tests run.
 *
 * A file's seconds are summed across the reports given, so the reports of one
 * run's shards feed one table. Every path is relative to the vitest root
 * (`--root`, default the current directory, resolved through symlinks the way
 * vitest's own root is) and `/`-separated: the one basis the sequencer, this
 * table and `scripts/verify-unit-shards.mjs` share. A report entry outside the
 * root is refused rather than written as a `../` key the sequencer would never
 * look up.
 *
 * The file is a JSON object, keys sorted, seconds rounded to the millisecond,
 * pretty-printed, so a refresh diff stays readable. On a push to main, each of
 * Frontend CI's two unit aggregates writes a `test-durations.proposed.json`,
 * and a refresh is a copy of the OSS lane's: artifact
 * `test-durations-proposed-oss`. Both lanes collect the same files, under the
 * same bound, and pack by this one table. The OSS shape is the one the
 * committed table was first measured in, and the one a checkout without the
 * `@qontinui/cloud-control` overlay runs. The composed lane's table,
 * `test-durations-proposed-composed`, measures the same files in the composed
 * shape.
 *
 * This module also holds what the sequencer and the shard checker must agree
 * on byte for byte: the path basis ({@link rootRelative}), the sort
 * ({@link comparePaths}) and the file-set digest ({@link filesDigest}). It
 * imports only Node built-ins, because the aggregate job checks out
 * `frontend/scripts` alone.
 *
 * Exit: 0 written; 2 a usage error, or a report that is absent, not JSON, not
 * vitest's JSON shape, or names a file outside the root.
 */

import { createHash } from "node:crypto";
import { readFileSync, realpathSync, writeFileSync } from "node:fs";
import { posix, resolve } from "node:path";
import { pathToFileURL } from "node:url";

/** The durations table's file name, at the vitest root. */
export const DURATIONS_FILE = "test-durations.json";

/** @typedef {Record<string, number>} Durations */

/**
 * @typedef {object} ReportEntry
 * @property {string} name The test file's absolute path, as vitest wrote it.
 * @property {number} [startTime] Epoch ms the file's first test started.
 * @property {number} [endTime] Epoch ms the file's last test ended.
 */

/**
 * Code-unit order: the one sort every path list here is kept in.
 * @param {string} a
 * @param {string} b
 * @returns {number}
 */
export function comparePaths(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * `file` relative to `root`, `/`-separated. Both are absolute paths in either
 * separator; vitest writes them with `/` on every platform.
 * @param {string} root
 * @param {string} file
 * @returns {string}
 */
export function rootRelative(root, file) {
  const base = root.replace(/\\/g, "/").replace(/\/+$/, "");
  const path = file.replace(/\\/g, "/");
  if (path.startsWith(`${base}/`)) return path.slice(base.length + 1);
  return posix.relative(base, path);
}

/**
 * The digest of a list of root-relative paths: sha256 (hex) of the paths
 * sorted by {@link comparePaths} and joined with "\n". A shard manifest's
 * `all_files_sha256` and the shard checker's union digest are both this
 * function, so they agree by construction.
 * @param {Iterable<string>} paths
 * @returns {string}
 */
export function filesDigest(paths) {
  return createHash("sha256")
    .update([...paths].sort(comparePaths).join("\n"), "utf8")
    .digest("hex");
}

/**
 * Parse a durations table: a JSON object mapping each path to a finite,
 * non-negative number of seconds. Throws, naming the first bad entry.
 * @param {string} text
 * @returns {Durations}
 */
export function parseDurations(text) {
  /** @type {unknown} */
  const value = JSON.parse(text);
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("expected a JSON object mapping each test file to seconds");
  }
  /** @type {Durations} */
  const durations = {};
  for (const [file, seconds] of Object.entries(value)) {
    if (
      typeof seconds !== "number" ||
      !Number.isFinite(seconds) ||
      seconds < 0
    ) {
      throw new Error(
        `${JSON.stringify(file)}: expected a non-negative number of seconds, got ${JSON.stringify(seconds)}`
      );
    }
    durations[file] = seconds;
  }
  return durations;
}

/**
 * A vitest JSON report's `testResults`, checked down to what this module and
 * the shard checker read. Throws, naming the first thing that is not
 * vitest's shape.
 * @param {unknown} report
 * @returns {ReportEntry[]}
 */
export function testResultsOf(report) {
  if (report === null || typeof report !== "object" || Array.isArray(report)) {
    throw new Error("the report is not a JSON object");
  }
  const results = /** @type {{ testResults?: unknown }} */ (report).testResults;
  if (!Array.isArray(results)) {
    throw new Error("the report has no testResults array");
  }
  return results.map((entry, i) => {
    if (entry === null || typeof entry !== "object") {
      throw new Error(`testResults[${i}] is not an object`);
    }
    const { name, startTime, endTime } =
      /** @type {Record<string, unknown>} */ (entry);
    if (typeof name !== "string" || name === "") {
      throw new Error(`testResults[${i}].name is not a path`);
    }
    for (const [key, value] of [
      ["startTime", startTime],
      ["endTime", endTime],
    ]) {
      if (
        value !== undefined &&
        (typeof value !== "number" || !Number.isFinite(value))
      ) {
        throw new Error(`testResults[${i}].${key} is not a number`);
      }
    }
    return /** @type {ReportEntry} */ ({ name, startTime, endTime });
  });
}

/**
 * One report's seconds per file, keyed by each entry's `name` made relative
 * to `root`: `endTime - startTime`, summed if a file appears twice. An entry
 * without both times weighs 0.
 * @param {unknown} report
 * @param {string} root
 * @returns {Map<string, number>}
 */
export function reportFileSeconds(report, root) {
  /** @type {Map<string, number>} */
  const seconds = new Map();
  for (const { name, startTime, endTime } of testResultsOf(report)) {
    const file = rootRelative(root, name);
    const span =
      startTime === undefined || endTime === undefined
        ? 0
        : Math.max(0, endTime - startTime) / 1000;
    seconds.set(file, (seconds.get(file) ?? 0) + span);
  }
  return seconds;
}

/**
 * The durations table of several reports, each read relative to its own
 * root (a shard's root is the directory its runner checked out to), with a
 * file's seconds summed across them.
 * @param {Iterable<{ report: unknown, root: string }>} sources
 * @returns {Durations}
 */
export function durationsFromReports(sources) {
  /** @type {Map<string, number>} */
  const sums = new Map();
  for (const { report, root } of sources) {
    for (const [file, seconds] of reportFileSeconds(report, root)) {
      sums.set(file, (sums.get(file) ?? 0) + seconds);
    }
  }
  /** @type {Durations} */
  const durations = {};
  for (const file of [...sums.keys()].sort(comparePaths)) {
    durations[file] = sums.get(file) ?? 0;
  }
  return durations;
}

/**
 * The durations file's text: keys sorted, seconds rounded to the
 * millisecond, two-space indent, trailing newline.
 * @param {Durations} durations
 * @returns {string}
 */
export function formatDurations(durations) {
  /** @type {Durations} */
  const rounded = {};
  for (const file of Object.keys(durations).sort(comparePaths)) {
    rounded[file] = Math.round((durations[file] ?? 0) * 1000) / 1000;
  }
  return `${JSON.stringify(rounded, null, 2)}\n`;
}

/**
 * @typedef {object} Io
 * @property {(line: string) => void} out
 * @property {(line: string) => void} err
 * @property {string} cwd
 */

/** @type {Io} */
const PROCESS_IO = {
  out: (line) => process.stdout.write(`${line}\n`),
  err: (line) => process.stderr.write(`${line}\n`),
  cwd: process.cwd(),
};

const USAGE =
  "usage: node scripts/test-durations.mjs [--root <dir>] --out <file> <report.json>...";

/**
 * The command line: read the reports, write the table, print one summary line.
 * @param {string[]} argv
 * @param {Io} [io]
 * @returns {number} the exit code
 */
export function main(argv, io = PROCESS_IO) {
  /** @type {string | undefined} */
  let rootArg;
  /** @type {string | undefined} */
  let out;
  /** @type {string[]} */
  const reports = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = /** @type {string} */ (argv[i]);
    const [flag, inline] = arg.startsWith("--") ? arg.split(/=(.*)/s) : [arg];
    if (flag === "--root" || flag === "--out") {
      const value = inline ?? argv[++i];
      if (value === undefined || value === "") {
        io.err(`test-durations: ${flag} needs a value\n${USAGE}`);
        return 2;
      }
      if (flag === "--root") rootArg = value;
      else out = value;
    } else if (arg.startsWith("--")) {
      io.err(`test-durations: unknown option ${arg}\n${USAGE}`);
      return 2;
    } else {
      reports.push(arg);
    }
  }
  if (out === undefined || reports.length === 0) {
    io.err(
      `test-durations: --out and at least one report are required\n${USAGE}`
    );
    return 2;
  }

  // vitest's root is its working directory's real path, so its report names
  // carry no symlink: resolve the given root the same way.
  let root = resolve(io.cwd, rootArg ?? ".");
  try {
    root = realpathSync(root);
  } catch {
    io.err(`test-durations: --root ${root} does not exist`);
    return 2;
  }

  /** @type {{ report: unknown, root: string }[]} */
  const sources = [];
  for (const path of reports) {
    let report;
    try {
      report = JSON.parse(readFileSync(resolve(io.cwd, path), "utf8"));
      testResultsOf(report);
    } catch (error) {
      io.err(
        `test-durations: ${path}: ${error instanceof Error ? error.message : String(error)}`
      );
      return 2;
    }
    sources.push({ report, root });
  }
  const durations = durationsFromReports(sources);
  const outside = Object.keys(durations).filter(
    (file) => file.startsWith("../") || file === ".." || posix.isAbsolute(file)
  );
  if (outside.length > 0) {
    io.err(
      `test-durations: ${outside.length} report entr${outside.length === 1 ? "y is" : "ies are"} outside --root ${root} (first: ${outside[0]}); pass the vitest root the reports were written under`
    );
    return 2;
  }

  const target = resolve(io.cwd, out);
  writeFileSync(target, formatDurations(durations));
  const files = Object.keys(durations).length;
  const total = Object.values(durations).reduce((sum, s) => sum + s, 0);
  io.out(
    `test-durations: files=${files} reports=${reports.length} total_seconds=${total.toFixed(1)} out=${target}`
  );
  return 0;
}

/** Whether this module is the process's entry point, not an import. */
function isEntryPoint() {
  try {
    return (
      process.argv[1] !== undefined &&
      import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href
    );
  } catch {
    return false;
  }
}

if (isEntryPoint()) {
  process.exitCode = main(process.argv.slice(2));
}
