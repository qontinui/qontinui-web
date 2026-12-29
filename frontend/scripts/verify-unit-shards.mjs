#!/usr/bin/env node
// @ts-check
/**
 * verify-unit-shards — the proof behind Frontend CI's one unit verdict per
 * lane (plan
 * `2026-12-08-web-frontend-ci-unit-tests-outrun-their-job-bounds-on-a-loaded-runner-so-both-jobs-are-cancelled`,
 * D3 and Phase 1 step 4). Each lane runs its unit suite as `--shard` jobs;
 * `src/test/shardSequencer.ts` writes each shard's manifest and vitest writes
 * its JSON report. A green lane must mean that the union of the shards'
 * executed files equals the collected set, with nothing run twice and nothing
 * missed (served policy testing `a-green-run-must-prove-it-ran`).
 *
 * ## Aggregate mode: the `Unit tests (OSS)` / `Unit tests (composed)` job
 *
 *   node frontend/scripts/verify-unit-shards.mjs --lane <oss|composed> \
 *     --expected <n> --bound-seconds <s> [--write-durations <file>] <dir>
 *
 * finds every `unit-manifest.json` under <dir>, at any depth, pairs each with
 * the `unit-report.json` and, when there is one, the `unit-timing.json` in the
 * same directory, and prints this line LAST:
 *
 *   unit-lane: verdict=<v> lane=<l> shards=<n> order=<o> files=<f> tests=<t> max_shard_seconds=<s> max_test_seconds=<s> bound_seconds=<b> headroom_pct=<p> exit=<c>
 *
 * The verdict is the first of these checks to fail, in this order:
 *
 *   unreadable         <dir>, a manifest or a report cannot be read, is not
 *                      JSON, or is not the expected shape;
 *   missing_shard      a manifest's report is absent, a report has no
 *                      manifest beside it, or the manifests' shard indexes
 *                      are not exactly 1..<expected>, each once, with
 *                      count <expected>;
 *   digest_mismatch    the manifests disagree on all_files_sha256,
 *                      all_files_count or order: the shards did not collect
 *                      the same files, or did not run in one order mode;
 *   overlap            a file is assigned to more than one shard;
 *   gap                the union of the assigned lists is not every collected
 *                      file: its size or its `filesDigest` (the definition
 *                      the sequencer's all_files_sha256 uses) differs;
 *   executed_mismatch  a shard's report did not execute exactly its
 *                      manifest's files, each once (its testResults[].name,
 *                      made relative to THAT manifest's root);
 *   no_tests           the shards executed no test;
 *   ok                 none of the above.
 *
 * Exit 0 on ok, 1 on any other verdict, 2 on a usage error (which prints the
 * line too, with verdict=unreadable). Each problem is printed before the line
 * as a GitHub `::error` annotation.
 *
 * The fields:
 *   shards             the manifests read;
 *   order              their shared order (`longest` or `shuffle:<seed>`),
 *                      `mixed` when they disagree;
 *   files              the distinct files the reports executed: on ok, every
 *                      collected file, so `vitest list --filesOnly`'s count;
 *   tests              the tests the reports executed, numPassedTests +
 *                      numFailedTests summed: the count test-verify.sh reads
 *                      as tests_ran, since a skipped or todo test did not run;
 *   max_shard_seconds  the slowest shard's JOB time, by its timing record
 *                      ({@link timingSeconds}): from the job's first step to
 *                      its shard line. That is most of the span the job's
 *                      `timeout-minutes` bounds, not all of it: the bound
 *                      also counts "Set up job", the steps after the shard
 *                      line and the post-job steps, which backend-ci's shard
 *                      headroom reads as well (completed_at - started_at),
 *                      so headroom_pct overstates the margin by those
 *                      seconds. `unknown` unless every expected shard, 1 to
 *                      N of this lane's N, was read once with a readable
 *                      timing record;
 *   max_test_seconds   the slowest shard's TEST time, by its own report
 *                      ({@link reportWallSeconds}): a lower bound on its job
 *                      time, which also counts checkout, install and setup.
 *                      `unknown` unless every expected shard was read once
 *                      with a report that gives its test time;
 *   headroom_pct       100 x (1 - max_shard_seconds / bound_seconds), rounded.
 * A field reads `unknown` when nothing it needs could be read.
 *
 * When max_shard_seconds exceeds 70% of the bound, a `::warning` comes first:
 * the frontend twin of backend-ci's soft budget. When it is unknown, the
 * warning reads each shard it found by the best figure that shard has: its
 * job time where it was timed, otherwise its test time, a lower bound on its
 * job time. It fires on the largest, and each of those is a lower bound on the
 * lane's slowest job, so it never fires falsely. It says which kind of figure
 * it read, and calls a shard's job time unknown only when that shard has no
 * timing record. An ok lane whose job time is unknown draws a second warning
 * naming the shards with no timing record. Timing never decides the verdict.
 * With `--write-durations <file>`, an ok lane also writes the proposed
 * `test-durations.json` from its reports (`./test-durations.mjs`), so a
 * refresh is a copy, not a re-measurement. A refresh copies the OSS lane's
 * table; `./test-durations.mjs` says why.
 *
 * ## Shard mode: each shard job's `if: always()` step, from `frontend/`
 *
 *   node scripts/verify-unit-shards.mjs --shard-line --lane <oss|composed> \
 *     --manifest unit-manifest.json --report unit-report.json \
 *     [--timing unit-timing.json] [--timeouts unit-timeouts.json] \
 *     --bound-seconds <s>
 *
 * prints exactly one line and always exits 0:
 *
 *   unit-shard: lane=<l> shard=<k>/<n> order=<o> files=<n> tests=<t> seconds=<s> test_seconds=<s> bound_seconds=<b> timeouts=<n> hook_timeouts=<n>
 *
 * with the fields above for one shard: `seconds` is its job time so far, from
 * JOB_START_EPOCH (which the job's first step, "Record job start time",
 * writes to $GITHUB_ENV) to now, and `test_seconds` its test time by its
 * report. With `--timing <file>` and a usable JOB_START_EPOCH it also writes
 * the shard's timing record to <file> for the aggregate, whatever else it
 * could read. `timeouts` and `hook_timeouts` are how many tests, and how many
 * tests, suites and files through a hook, ran past their time limit, by the
 * record `src/test/timeoutReporter.ts` writes to VITEST_TIMEOUT_RECORD. Without
 * a readable record (no `--timeouts`, or a run cancelled before its end) both
 * read `unknown`, never 0, and nothing else on the line changes. An expired
 * `findBy*` or `waitFor` is not counted, so 0 does not rule out host load.
 * When any other input is absent or unreadable, the fields that depend
 * on it read `unknown` and the line ends `verdict=unreadable input=<path>
 * reason=<absent|unreadable|unparseable|malformed|usage>`.
 *
 * Imports only Node built-ins and `./test-durations.mjs`: the aggregate job
 * checks out `frontend/scripts` alone.
 */

import {
  readdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  comparePaths,
  durationsFromReports,
  filesDigest,
  formatDurations,
  rootRelative,
  testResultsOf,
} from "./test-durations.mjs";

/** The file the sequencer writes under `VITEST_SHARD_MANIFEST` in CI. */
export const MANIFEST_FILE = "unit-manifest.json";

/** vitest's JSON report, beside the manifest. */
export const REPORT_FILE = "unit-report.json";

/** The shard's timing record, beside the manifest: see {@link parseTiming}. */
export const TIMING_FILE = "unit-timing.json";

/** The shard's timeout record, beside the manifest: see {@link parseTimeouts}. */
export const TIMEOUTS_FILE = "unit-timeouts.json";

/** No job started before 2020: an earlier epoch is not a measurement. */
const EARLIEST_EPOCH = 1_600_000_000;

/** The lanes Frontend CI runs the suite in. */
export const LANES = ["oss", "composed"];

/** Above this share of the bound, the slowest shard draws a warning. */
export const SOFT_BUDGET_SHARE = 0.7;

/** How many files one problem line names before "and N more". */
const LIST_LIMIT = 10;

/**
 * @typedef {object} Manifest
 * @property {number} shard
 * @property {number} count
 * @property {string} root
 * @property {string} all_files_sha256
 * @property {number} all_files_count
 * @property {string[]} assigned
 * @property {string} order
 */

/**
 * @typedef {object} Report
 * @property {number} startTime
 * @property {number} numPassedTests
 * @property {number} numFailedTests
 * @property {import("./test-durations.mjs").ReportEntry[]} testResults
 */

/**
 * A shard's timing record: its job's start (JOB_START_EPOCH) and the moment
 * its shard line ran, in whole seconds since the epoch.
 * @typedef {object} Timing
 * @property {number} job_start_epoch
 * @property {number} shard_line_epoch
 */

/**
 * @typedef {object} Shard
 * @property {string} manifestPath
 * @property {Manifest} manifest
 * @property {Report | null} report null when its report is absent
 * @property {Timing | null} timing null when its timing record is absent or unreadable
 */

/**
 * @typedef {object} LaneResult
 * @property {string} verdict
 * @property {string} lane
 * @property {number | null} boundSeconds
 * @property {number} shards
 * @property {string} order
 * @property {number | null} files
 * @property {number | null} tests
 * @property {number | null} maxShardSeconds
 * @property {number | null} maxTestSeconds
 * @property {number | null} slowestTimedJobSeconds the slowest job time among the shards with a timing record: maxShardSeconds on a whole, timed set, otherwise a lower bound on the lane's slowest job
 * @property {number | null} slowestUntimedTestSeconds the slowest test time among the shards with no timing record whose report gives one: a lower bound on those shards' job time
 * @property {number | null} headroomPct
 * @property {number} exit
 * @property {string[]} problems
 * @property {{ manifest: Manifest, report: Report }[]} read the shards whose manifest and report were both read
 * @property {string[]} untimed the directories of the shards with no readable timing record
 */

/**
 * @typedef {{ ok: true, value: unknown } | { ok: false, reason: "absent" | "unreadable" | "unparseable", detail: string }} JsonRead
 */

/**
 * @param {unknown} error
 * @returns {string}
 */
function messageOf(error) {
  return error instanceof Error ? error.message : String(error);
}

/**
 * @param {string} path
 * @returns {JsonRead}
 */
function readJson(path) {
  let text;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    const code = /** @type {{ code?: unknown }} */ (error).code;
    return {
      ok: false,
      reason: code === "ENOENT" ? "absent" : "unreadable",
      detail: messageOf(error),
    };
  }
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch (error) {
    return { ok: false, reason: "unparseable", detail: messageOf(error) };
  }
}

/**
 * @param {unknown} value
 * @returns {value is number}
 */
function isCount(value) {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

/**
 * A shard manifest, checked field by field. Throws, naming the first bad one.
 * @param {unknown} value
 * @returns {Manifest}
 */
export function parseManifest(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("not a JSON object");
  }
  const {
    shard,
    count,
    root,
    all_files_sha256,
    all_files_count,
    assigned,
    order,
  } = /** @type {Record<string, unknown>} */ (value);
  if (!isCount(count) || count < 1)
    throw new Error("count is not a positive integer");
  if (!isCount(shard) || shard < 1 || shard > count) {
    throw new Error("shard is not an integer in 1..count");
  }
  if (typeof root !== "string" || root === "")
    throw new Error("root is not a path");
  if (
    typeof all_files_sha256 !== "string" ||
    !/^[0-9a-f]{64}$/.test(all_files_sha256)
  ) {
    throw new Error("all_files_sha256 is not a sha256");
  }
  if (!isCount(all_files_count))
    throw new Error("all_files_count is not a count");
  if (
    !Array.isArray(assigned) ||
    !assigned.every((file) => typeof file === "string" && file !== "")
  ) {
    throw new Error("assigned is not a list of paths");
  }
  if (typeof order !== "string" || !/^(longest|shuffle:\S+)$/.test(order)) {
    throw new Error("order is not longest or shuffle:<seed>");
  }
  return {
    shard,
    count,
    root,
    all_files_sha256,
    all_files_count,
    assigned,
    order,
  };
}

/**
 * A vitest JSON report, checked down to what this checker reads. Throws,
 * naming the first thing that is not vitest's shape.
 * @param {unknown} value
 * @returns {Report}
 */
export function parseReport(value) {
  const testResults = testResultsOf(value);
  const { startTime, numPassedTests, numFailedTests } =
    /** @type {Record<string, unknown>} */ (value);
  if (typeof startTime !== "number" || !Number.isFinite(startTime)) {
    throw new Error("startTime is not a number");
  }
  if (!isCount(numPassedTests))
    throw new Error("numPassedTests is not a count");
  if (!isCount(numFailedTests))
    throw new Error("numFailedTests is not a count");
  return { startTime, numPassedTests, numFailedTests, testResults };
}

/**
 * A shard's timeout record, as `src/test/timeoutReporter.ts` writes it, down
 * to its two counts. Throws, naming the first thing that is not its shape.
 * @param {unknown} value
 * @returns {{ test_timeouts: number, hook_timeouts: number }}
 */
export function parseTimeouts(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("not a JSON object");
  }
  const { test_timeouts, hook_timeouts } =
    /** @type {Record<string, unknown>} */ (value);
  if (!isCount(test_timeouts)) throw new Error("test_timeouts is not a count");
  if (!isCount(hook_timeouts)) throw new Error("hook_timeouts is not a count");
  return { test_timeouts, hook_timeouts };
}

/**
 * A shard's wall time by its own JSON report, in seconds: from the report's
 * top-level `startTime` (vitest's JSON reporter init, before any file is
 * collected) to the latest `testResults[].endTime` (the end of the last test
 * to finish). It leaves out vitest's startup before that init, its teardown
 * after the last test, and the job's setup steps, so it is a lower bound on
 * the shard step's wall time. `null` when no file recorded an end.
 * @param {Report} report
 * @returns {number | null}
 */
export function reportWallSeconds(report) {
  let end = -Infinity;
  for (const { endTime } of report.testResults) {
    if (endTime !== undefined && endTime > end) end = endTime;
  }
  return end === -Infinity ? null : Math.max(0, end - report.startTime) / 1000;
}

/**
 * JOB_START_EPOCH as the soft-budget tripwire reads it: whole seconds, digits
 * only and at most 11 of them, and no earlier than 2020. null otherwise.
 * @param {string | undefined} text
 * @returns {number | null}
 */
export function parseJobStartEpoch(text) {
  if (text === undefined || !/^\d{1,11}$/.test(text)) return null;
  const epoch = Number(text);
  return epoch >= EARLIEST_EPOCH ? epoch : null;
}

/**
 * A shard's timing record, checked field by field. Throws, naming the first
 * bad one.
 * @param {unknown} value
 * @returns {Timing}
 */
export function parseTiming(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("not a JSON object");
  }
  const { job_start_epoch, shard_line_epoch } =
    /** @type {Record<string, unknown>} */ (value);
  if (!isCount(job_start_epoch) || job_start_epoch < EARLIEST_EPOCH) {
    throw new Error("job_start_epoch is not an epoch in seconds");
  }
  if (!isCount(shard_line_epoch) || shard_line_epoch < job_start_epoch) {
    throw new Error(
      "shard_line_epoch is not an epoch at or after job_start_epoch"
    );
  }
  return { job_start_epoch, shard_line_epoch };
}

/**
 * A shard's job time, in seconds: from its job's first step to its shard line.
 * @param {Timing} timing
 * @returns {number}
 */
export function timingSeconds(timing) {
  return timing.shard_line_epoch - timing.job_start_epoch;
}

/**
 * The timing record beside a manifest, or null when it is absent or
 * unreadable: it only sizes the headroom, so it never decides a verdict.
 * @param {string} manifestPath
 * @returns {Timing | null}
 */
function readTiming(manifestPath) {
  const read = readJson(join(dirname(manifestPath), TIMING_FILE));
  if (!read.ok) return null;
  try {
    return parseTiming(read.value);
  } catch {
    return null;
  }
}

/**
 * The tests a report executed: passed + failed. A skipped or todo test did not.
 * @param {Report} report
 * @returns {number}
 */
export function executedTests(report) {
  return report.numPassedTests + report.numFailedTests;
}

/**
 * Each file a report executed, relative to `root`, in report order.
 * @param {Report} report
 * @param {string} root
 * @returns {string[]}
 */
function executedFiles(report, root) {
  return report.testResults.map((entry) => rootRelative(root, entry.name));
}

/**
 * Every manifest under `dir`, at any depth, and every report with no manifest
 * beside it, as absolute paths in walk order (entries sorted by name).
 * Throws when `dir` cannot be read.
 * @param {string} dir
 * @returns {{ manifests: string[], orphanReports: string[] }}
 */
export function findShardFiles(dir) {
  /** @type {string[]} */
  const manifests = [];
  /** @type {string[]} */
  const orphanReports = [];
  /** @param {string} current */
  const walk = (current) => {
    const entries = readdirSync(current, { withFileTypes: true }).sort((a, b) =>
      comparePaths(a.name, b.name)
    );
    const files = new Set(entries.filter((e) => e.isFile()).map((e) => e.name));
    if (files.has(MANIFEST_FILE)) manifests.push(join(current, MANIFEST_FILE));
    else if (files.has(REPORT_FILE))
      orphanReports.push(join(current, REPORT_FILE));
    for (const entry of entries) {
      if (entry.isDirectory()) walk(join(current, entry.name));
    }
  };
  walk(resolve(dir));
  return { manifests, orphanReports };
}

/**
 * At most {@link LIST_LIMIT} items, then how many more.
 * @param {readonly string[]} items
 * @returns {string}
 */
function listed(items) {
  const shown = items.slice(0, LIST_LIMIT).join(", ");
  return items.length > LIST_LIMIT
    ? `${shown}, and ${items.length - LIST_LIMIT} more`
    : shown;
}

/**
 * The result's fields, computed over whatever could be read. The lane's maxima
 * are read only over a whole set: every expected shard, each read once.
 * @param {{ verdict: string, lane: string, expected: number | null, boundSeconds: number | null, problems: string[], shards: Shard[] }} state
 * @returns {LaneResult}
 */
function summarize({
  verdict,
  lane,
  expected,
  boundSeconds,
  problems,
  shards,
}) {
  /** @type {{ manifest: Manifest, report: Report }[]} */
  const read = [];
  for (const { manifest, report } of shards) {
    if (report !== null) read.push({ manifest, report });
  }
  const orders = new Set(shards.map((s) => s.manifest.order));
  const order =
    orders.size === 0
      ? "unknown"
      : orders.size === 1
        ? ([...orders][0] ?? "unknown")
        : "mixed";
  const files =
    read.length === 0
      ? null
      : new Set(read.flatMap((s) => executedFiles(s.report, s.manifest.root)))
          .size;
  const tests =
    read.length === 0
      ? null
      : read.reduce((n, s) => n + executedTests(s.report), 0);
  /** @type {number[]} */
  const walls = [];
  for (const { report } of read) {
    const wall = reportWallSeconds(report);
    if (wall !== null) walls.push(wall);
  }
  const slowestReadTestSeconds = walls.length === 0 ? null : Math.max(...walls);
  // Each shard's best figure for its job time: the job time itself where it
  // was timed, otherwise its test time, a lower bound on it.
  /** @type {number[]} */
  const jobs = [];
  /** @type {number[]} */
  const untimedWalls = [];
  /** @type {string[]} */
  const untimed = [];
  for (const { manifestPath, report, timing } of shards) {
    if (timing !== null) {
      jobs.push(timingSeconds(timing));
      continue;
    }
    untimed.push(dirname(manifestPath));
    const wall = report === null ? null : reportWallSeconds(report);
    if (wall !== null) untimedWalls.push(wall);
  }
  const slowestTimedJobSeconds = jobs.length === 0 ? null : Math.max(...jobs);
  const slowestUntimedTestSeconds =
    untimedWalls.length === 0 ? null : Math.max(...untimedWalls);
  // The slowest of SOME shards is not the lane's slowest, in job time or in
  // test time: every expected shard, each read once and measured, or none. A
  // shard that never arrived is not in `untimed`, so the shards found cannot
  // say the set is whole.
  const everyShardOnce =
    expected !== null &&
    shards.length === expected &&
    shards.every(
      (s) =>
        s.manifest.count === expected &&
        shards.filter((t) => t.manifest.shard === s.manifest.shard).length === 1
    );
  const maxShardSeconds =
    !everyShardOnce || jobs.length === 0 || untimed.length > 0
      ? null
      : Math.max(...jobs);
  const maxTestSeconds =
    everyShardOnce && walls.length === shards.length
      ? slowestReadTestSeconds
      : null;
  const headroomPct =
    maxShardSeconds === null || boundSeconds === null
      ? null
      : Math.round(100 * (1 - maxShardSeconds / boundSeconds));
  return {
    verdict,
    lane,
    boundSeconds,
    shards: shards.length,
    order,
    files,
    tests,
    maxShardSeconds,
    maxTestSeconds,
    slowestTimedJobSeconds,
    slowestUntimedTestSeconds,
    headroomPct,
    exit: verdict === "ok" ? 0 : 1,
    problems,
    read,
    untimed,
  };
}

/**
 * Check one lane's shards. The module header lists the checks, in order.
 * @param {{ dir: string, lane: string, expected: number, boundSeconds: number }} options
 * @returns {LaneResult}
 */
export function verifyLane({ dir, lane, expected, boundSeconds }) {
  /** @type {string[]} */
  const problems = [];
  /** @type {Shard[]} */
  const shards = [];
  /** @param {string} verdict */
  const finish = (verdict) =>
    summarize({ verdict, lane, expected, boundSeconds, problems, shards });

  // 1. Every expected manifest and report is present, and parses.
  let found;
  try {
    found = findShardFiles(dir);
  } catch (error) {
    problems.push(`cannot read ${dir}: ${messageOf(error)}`);
    return finish("unreadable");
  }
  let unreadable = false;
  for (const manifestPath of found.manifests) {
    const manifestRead = readJson(manifestPath);
    if (!manifestRead.ok) {
      problems.push(
        `${manifestPath}: ${manifestRead.reason} (${manifestRead.detail})`
      );
      unreadable = true;
      continue;
    }
    let manifest;
    try {
      manifest = parseManifest(manifestRead.value);
    } catch (error) {
      problems.push(`${manifestPath}: malformed (${messageOf(error)})`);
      unreadable = true;
      continue;
    }
    const reportPath = join(dirname(manifestPath), REPORT_FILE);
    const reportRead = readJson(reportPath);
    /** @type {Report | null} */
    let report = null;
    if (reportRead.ok) {
      try {
        report = parseReport(reportRead.value);
      } catch (error) {
        problems.push(`${reportPath}: malformed (${messageOf(error)})`);
        unreadable = true;
      }
    } else if (reportRead.reason !== "absent") {
      problems.push(
        `${reportPath}: ${reportRead.reason} (${reportRead.detail})`
      );
      unreadable = true;
    }
    shards.push({
      manifestPath,
      manifest,
      report,
      timing: readTiming(manifestPath),
    });
  }
  if (unreadable) return finish("unreadable");

  for (const { manifestPath, manifest, report } of shards) {
    if (report === null) {
      problems.push(
        `shard ${manifest.shard}/${manifest.count}: no ${REPORT_FILE} beside ${manifestPath}`
      );
    }
    if (manifest.count !== expected) {
      problems.push(
        `${manifestPath}: shard ${manifest.shard}/${manifest.count}, but the lane expects ${expected} shards`
      );
    }
  }
  for (let index = 1; index <= expected; index++) {
    const claims = shards.filter((s) => s.manifest.shard === index).length;
    if (claims === 0) {
      problems.push(
        `shard ${index}/${expected}: no ${MANIFEST_FILE} under ${dir}`
      );
    } else if (claims > 1) {
      problems.push(`shard ${index}/${expected}: ${claims} manifests claim it`);
    }
  }
  for (const orphan of found.orphanReports) {
    problems.push(`${orphan}: a report with no ${MANIFEST_FILE} beside it`);
  }
  if (problems.length > 0) return finish("missing_shard");

  // 2. Every manifest carries the same file-set digest, count and order.
  for (const key of /** @type {const} */ ([
    "all_files_sha256",
    "all_files_count",
    "order",
  ])) {
    if (new Set(shards.map((s) => s.manifest[key])).size > 1) {
      problems.push(
        `${key} differs between shards: ${shards.map((s) => `shard ${s.manifest.shard}=${s.manifest[key]}`).join(", ")}`
      );
    }
  }
  if (problems.length > 0) return finish("digest_mismatch");
  const collected = /** @type {Shard} */ (shards[0]).manifest;

  // 3. The assigned lists are pairwise disjoint.
  /** @type {Map<string, number[]>} */
  const owners = new Map();
  for (const { manifest } of shards) {
    for (const file of manifest.assigned) {
      owners.set(file, [...(owners.get(file) ?? []), manifest.shard]);
    }
  }
  const repeated = [...owners].filter(([, owner]) => owner.length > 1);
  if (repeated.length > 0) {
    problems.push(
      `${repeated.length} file(s) assigned more than once: ${listed(repeated.map(([file, owner]) => `${file} (shards ${owner.join(",")})`))}`
    );
    return finish("overlap");
  }

  // 4. Their union equals every collected file.
  const union = [...owners.keys()];
  const unionDigest = filesDigest(union);
  if (
    union.length !== collected.all_files_count ||
    unionDigest !== collected.all_files_sha256
  ) {
    problems.push(
      `the shards were assigned ${union.length} file(s) (digest ${unionDigest}); they collected ${collected.all_files_count} (digest ${collected.all_files_sha256})`
    );
    return finish("gap");
  }

  // 5. Each report executed exactly its manifest's files, each once.
  for (const { manifest, report } of shards) {
    if (report === null) continue;
    const label = `shard ${manifest.shard}/${manifest.count}`;
    /** @type {Map<string, number>} */
    const runs = new Map();
    for (const file of executedFiles(report, manifest.root)) {
      runs.set(file, (runs.get(file) ?? 0) + 1);
    }
    const assigned = new Set(manifest.assigned);
    const notRun = manifest.assigned.filter((file) => !runs.has(file));
    const notAssigned = [...runs.keys()].filter((file) => !assigned.has(file));
    const twice = [...runs].filter(([, n]) => n > 1).map(([file]) => file);
    if (notRun.length > 0) {
      problems.push(
        `${label}: ${notRun.length} assigned file(s) did not run: ${listed(notRun)}`
      );
    }
    if (notAssigned.length > 0) {
      problems.push(
        `${label}: ran ${notAssigned.length} file(s) it was not assigned: ${listed(notAssigned)}`
      );
    }
    if (twice.length > 0) {
      problems.push(
        `${label}: ran ${twice.length} file(s) more than once: ${listed(twice)}`
      );
    }
  }
  if (problems.length > 0) return finish("executed_mismatch");

  // 6. The total test count is above zero.
  const tests = shards.reduce(
    (n, { report }) => n + (report === null ? 0 : executedTests(report)),
    0
  );
  if (tests === 0) {
    problems.push(
      "the shards executed no test: every test was skipped, todo or absent"
    );
    return finish("no_tests");
  }
  return finish("ok");
}

/**
 * @param {number | null} value
 * @returns {string}
 */
function shown(value) {
  return value === null ? "unknown" : String(value);
}

/**
 * @param {number | null} seconds
 * @returns {string}
 */
function shownSeconds(seconds) {
  return seconds === null ? "unknown" : seconds.toFixed(1);
}

/**
 * The lane's one verdict line.
 * @param {LaneResult} result
 * @returns {string}
 */
export function formatLaneLine(result) {
  return [
    "unit-lane:",
    `verdict=${result.verdict}`,
    `lane=${result.lane}`,
    `shards=${result.shards}`,
    `order=${result.order}`,
    `files=${shown(result.files)}`,
    `tests=${shown(result.tests)}`,
    `max_shard_seconds=${shownSeconds(result.maxShardSeconds)}`,
    `max_test_seconds=${shownSeconds(result.maxTestSeconds)}`,
    `bound_seconds=${shown(result.boundSeconds)}`,
    `headroom_pct=${shown(result.headroomPct)}`,
    `exit=${result.exit}`,
  ].join(" ");
}

/**
 * The soft-budget warning, or null when the slowest shard is within 70% of
 * the bound. It reads the slowest shard's job time. When the lane's is
 * unknown, it reads each shard by the best figure that shard has: its job
 * time where it was timed, otherwise its test time, a lower bound on its job
 * time. It warns on the largest, a lower bound on the lane's slowest job, so
 * it never warns falsely. It says which kind of figure it read, and calls a
 * shard's job time unknown only when that shard has no timing record.
 * @param {LaneResult} result
 * @returns {string | null}
 */
export function softBudgetWarning(result) {
  const {
    maxShardSeconds,
    slowestTimedJobSeconds,
    slowestUntimedTestSeconds,
    boundSeconds,
  } = result;
  if (boundSeconds === null) return null;
  const jobKnown = maxShardSeconds !== null;
  const byTest =
    !jobKnown &&
    slowestUntimedTestSeconds !== null &&
    (slowestTimedJobSeconds === null ||
      slowestUntimedTestSeconds > slowestTimedJobSeconds);
  const seconds = jobKnown
    ? maxShardSeconds
    : byTest
      ? slowestUntimedTestSeconds
      : slowestTimedJobSeconds;
  if (seconds === null || seconds <= SOFT_BUDGET_SHARE * boundSeconds) {
    return null;
  }
  const share = Math.round((100 * seconds) / boundSeconds);
  const measured = jobKnown
    ? "the slowest shard's job ran"
    : byTest
      ? "the slowest untimed shard's tests alone ran"
      : "the slowest timed shard's job ran";
  const lowerBound = jobKnown
    ? ""
    : byTest
      ? " That shard has no timing record, and its job also counts checkout, install and setup, so the lane's slowest job ran longer than this."
      : " The lane line's max_shard_seconds is unknown, so the lane's slowest job ran at least this long.";
  return annotation(
    "warning",
    `Unit tests (${result.lane}) soft budget`,
    `${measured} ${shownSeconds(seconds)} s, ${share}% of the ${boundSeconds} s job bound (soft budget ${Math.round(SOFT_BUDGET_SHARE * 100)}%): add a shard or refresh test-durations.json before the bound cancels one.${lowerBound}`
  );
}

/**
 * The warning an ok lane draws when its job time is unknown, naming the shards
 * with no readable timing record; null otherwise.
 * @param {LaneResult} result
 * @returns {string | null}
 */
export function jobTimeUnknownWarning(result) {
  if (result.verdict !== "ok" || result.untimed.length === 0) return null;
  return annotation(
    "warning",
    `Unit tests (${result.lane}) job time unknown`,
    `no readable ${TIMING_FILE} beside ${listed(result.untimed)}, so max_shard_seconds and headroom_pct read unknown, and the soft budget read those shards' test time, a lower bound on their job time. Each shard job's first step must be "Record job start time", and its shard line must pass --timing ${TIMING_FILE}.`
  );
}

/**
 * A GitHub workflow command, its message escaped to one line.
 * @param {"error" | "warning"} level
 * @param {string} title
 * @param {string} message
 * @returns {string}
 */
function annotation(level, title, message) {
  const escaped = message
    .replace(/%/g, "%25")
    .replace(/\r/g, "%0D")
    .replace(/\n/g, "%0A");
  return `::${level} title=${title}::${escaped}`;
}

/**
 * A line value: as it is when it is one token, JSON-quoted otherwise.
 * @param {string} value
 * @returns {string}
 */
function token(value) {
  return /^[^\s"]+$/.test(value) ? value : JSON.stringify(value);
}

/**
 * The one line a shard job prints, from its manifest, its report and its job's
 * start; with `timingPath`, it also writes the shard's timing record there.
 * Never throws.
 * @param {{ lane: string, manifestPath: string, reportPath: string, boundSeconds: number | null, jobStartEpoch: number | null, nowEpoch: number, timingPath?: string, timeoutsPath?: string }} options
 * @returns {string}
 */
export function shardLine({
  lane,
  manifestPath,
  reportPath,
  boundSeconds,
  jobStartEpoch,
  nowEpoch,
  timingPath,
  timeoutsPath,
}) {
  const fields = {
    lane,
    shard: "unknown",
    order: "unknown",
    files: "unknown",
    tests: "unknown",
    seconds: "unknown",
    test_seconds: "unknown",
    bound_seconds: shown(boundSeconds),
    timeouts: "unknown",
    hook_timeouts: "unknown",
  };
  // The job time first: it does not depend on anything vitest left behind.
  if (jobStartEpoch !== null && nowEpoch >= jobStartEpoch) {
    fields.seconds = shownSeconds(nowEpoch - jobStartEpoch);
    if (timingPath !== undefined) {
      /** @type {Timing} */
      const timing = {
        job_start_epoch: jobStartEpoch,
        shard_line_epoch: nowEpoch,
      };
      try {
        writeFileSync(timingPath, `${JSON.stringify(timing)}\n`);
      } catch {
        // The aggregate names a shard with no timing record, and this line
        // stays one line.
      }
    }
  }
  const timeoutsRead =
    timeoutsPath === undefined ? null : readJson(timeoutsPath);
  if (timeoutsRead?.ok) {
    try {
      const timeouts = parseTimeouts(timeoutsRead.value);
      fields.timeouts = String(timeouts.test_timeouts);
      fields.hook_timeouts = String(timeouts.hook_timeouts);
    } catch {
      // Not a record: both counts stay unknown, and the line is otherwise
      // what it would be without one.
    }
  }
  const line = (tail = "") =>
    `unit-shard: ${Object.entries(fields)
      .map(([key, value]) => `${key}=${token(value)}`)
      .join(" ")}${tail}`;
  /**
   * @param {string} input
   * @param {string} reason
   * @param {string} [detail]
   */
  const unreadable = (input, reason, detail) =>
    line(
      ` verdict=unreadable input=${token(input)} reason=${reason}${detail === undefined ? "" : ` detail=${token(detail)}`}`
    );

  const manifestRead = readJson(manifestPath);
  if (!manifestRead.ok) {
    return unreadable(
      manifestPath,
      manifestRead.reason,
      manifestRead.reason === "absent" ? undefined : manifestRead.detail
    );
  }
  let manifest;
  try {
    manifest = parseManifest(manifestRead.value);
  } catch (error) {
    return unreadable(manifestPath, "malformed", messageOf(error));
  }
  fields.shard = `${manifest.shard}/${manifest.count}`;
  fields.order = manifest.order;

  const reportRead = readJson(reportPath);
  if (!reportRead.ok) {
    return unreadable(
      reportPath,
      reportRead.reason,
      reportRead.reason === "absent" ? undefined : reportRead.detail
    );
  }
  let report;
  try {
    report = parseReport(reportRead.value);
  } catch (error) {
    return unreadable(reportPath, "malformed", messageOf(error));
  }
  fields.files = String(new Set(executedFiles(report, manifest.root)).size);
  fields.tests = String(executedTests(report));
  fields.test_seconds = shownSeconds(reportWallSeconds(report));
  return line();
}

/**
 * @typedef {object} Args
 * @property {boolean} shardLine
 * @property {string | undefined} lane
 * @property {string | undefined} expected
 * @property {string | undefined} boundSeconds
 * @property {string | undefined} writeDurations
 * @property {string | undefined} manifest
 * @property {string | undefined} report
 * @property {string | undefined} timing
 * @property {string | undefined} timeouts
 * @property {string[]} positional
 */

/** @type {Record<string, Exclude<keyof Args, "shardLine" | "positional">>} */
const VALUED_FLAGS = {
  "--lane": "lane",
  "--expected": "expected",
  "--bound-seconds": "boundSeconds",
  "--write-durations": "writeDurations",
  "--manifest": "manifest",
  "--report": "report",
  "--timing": "timing",
  "--timeouts": "timeouts",
};

/**
 * The command line, as far as it parses, and the first problem with it.
 * @param {string[]} argv
 * @returns {{ args: Args, error: string | null }}
 */
export function parseArgs(argv) {
  /** @type {Args} */
  const args = {
    shardLine: false,
    lane: undefined,
    expected: undefined,
    boundSeconds: undefined,
    writeDurations: undefined,
    manifest: undefined,
    report: undefined,
    timing: undefined,
    timeouts: undefined,
    positional: [],
  };
  /** @type {string | null} */
  let error = null;
  for (let i = 0; i < argv.length; i++) {
    const arg = /** @type {string} */ (argv[i]);
    if (arg === "--shard-line") {
      args.shardLine = true;
      continue;
    }
    if (!arg.startsWith("--")) {
      args.positional.push(arg);
      continue;
    }
    const eq = arg.indexOf("=");
    const flag = eq === -1 ? arg : arg.slice(0, eq);
    const key = VALUED_FLAGS[flag];
    if (key === undefined) {
      error ??= `unknown option ${flag}`;
      continue;
    }
    const value = eq === -1 ? argv[++i] : arg.slice(eq + 1);
    if (value === undefined || value === "") error ??= `${flag} needs a value`;
    else args[key] = value;
  }
  return { args, error };
}

/**
 * @param {string | undefined} text
 * @returns {number | null}
 */
function positiveNumber(text) {
  if (text === undefined || !/^\d+(\.\d+)?$/.test(text)) return null;
  const value = Number(text);
  return value > 0 ? value : null;
}

/**
 * @typedef {object} Io
 * @property {(line: string) => void} out
 * @property {(line: string) => void} err
 * @property {string} cwd
 * @property {Record<string, string | undefined>} env where the shard line reads JOB_START_EPOCH
 * @property {() => number} now milliseconds since the epoch, as Date.now
 */

/** @type {Io} */
const PROCESS_IO = {
  out: (line) => process.stdout.write(`${line}\n`),
  err: (line) => process.stderr.write(`${line}\n`),
  cwd: process.cwd(),
  env: process.env,
  now: () => Date.now(),
};

const USAGE = [
  "usage: node scripts/verify-unit-shards.mjs --lane <oss|composed> --expected <n> --bound-seconds <s> [--write-durations <file>] <dir>",
  "       node scripts/verify-unit-shards.mjs --shard-line --lane <oss|composed> --manifest <file> --report <file> [--timing <file>] [--timeouts <file>] --bound-seconds <s>",
].join("\n");

/**
 * The command line. Returns the exit code.
 * @param {string[]} argv
 * @param {Io} [io]
 * @returns {number}
 */
export function main(argv, io = PROCESS_IO) {
  const { args, error: parseError } = parseArgs(argv);
  const lane =
    args.lane !== undefined && LANES.includes(args.lane) ? args.lane : null;
  const boundSeconds = positiveNumber(args.boundSeconds);
  const shownLane =
    lane ?? (args.lane === undefined ? "unknown" : token(args.lane));

  if (args.shardLine) {
    const problem =
      parseError ??
      (lane === null ? `--lane must be one of ${LANES.join(", ")}` : null) ??
      (boundSeconds === null
        ? "--bound-seconds must be a positive number"
        : null) ??
      (args.manifest === undefined ? "--manifest is required" : null) ??
      (args.report === undefined ? "--report is required" : null) ??
      (args.positional.length > 0
        ? `unexpected argument ${args.positional[0]}`
        : null);
    if (
      problem !== null ||
      args.manifest === undefined ||
      args.report === undefined
    ) {
      io.out(
        `unit-shard: lane=${shownLane} shard=unknown order=unknown files=unknown tests=unknown seconds=unknown test_seconds=unknown bound_seconds=${shown(boundSeconds)} timeouts=unknown hook_timeouts=unknown verdict=unreadable input=arguments reason=usage detail=${token(problem ?? "")}`
      );
      return 0;
    }
    io.out(
      shardLine({
        lane: shownLane,
        manifestPath: resolve(io.cwd, args.manifest),
        reportPath: resolve(io.cwd, args.report),
        boundSeconds,
        jobStartEpoch: parseJobStartEpoch(io.env.JOB_START_EPOCH),
        nowEpoch: Math.floor(io.now() / 1000),
        timingPath:
          args.timing === undefined ? undefined : resolve(io.cwd, args.timing),
        timeoutsPath:
          args.timeouts === undefined
            ? undefined
            : resolve(io.cwd, args.timeouts),
      })
    );
    return 0;
  }

  const expected = positiveNumber(args.expected);
  const problem =
    parseError ??
    (lane === null ? `--lane must be one of ${LANES.join(", ")}` : null) ??
    (expected === null || !Number.isInteger(expected)
      ? "--expected must be a positive integer"
      : null) ??
    (boundSeconds === null
      ? "--bound-seconds must be a positive number"
      : null) ??
    (args.positional.length !== 1
      ? "exactly one artifacts directory is required"
      : null) ??
    (args.manifest !== undefined ||
    args.report !== undefined ||
    args.timing !== undefined ||
    args.timeouts !== undefined
      ? "--manifest, --report, --timing and --timeouts belong to --shard-line"
      : null);
  const dir = args.positional[0];
  if (
    problem !== null ||
    lane === null ||
    expected === null ||
    boundSeconds === null ||
    dir === undefined
  ) {
    io.err(`verify-unit-shards: ${problem}\n${USAGE}`);
    io.out(
      formatLaneLine({
        ...summarize({
          verdict: "unreadable",
          lane: shownLane,
          expected,
          boundSeconds,
          problems: [],
          shards: [],
        }),
        exit: 2,
      })
    );
    return 2;
  }

  const result = verifyLane({
    dir: resolve(io.cwd, dir),
    lane,
    expected,
    boundSeconds,
  });
  for (const problemLine of result.problems) {
    io.out(
      annotation("error", `Unit tests (${lane}) ${result.verdict}`, problemLine)
    );
  }
  const warning = softBudgetWarning(result);
  if (warning !== null) io.out(warning);
  const untimed = jobTimeUnknownWarning(result);
  if (untimed !== null) io.out(untimed);
  if (args.writeDurations !== undefined) {
    if (result.verdict === "ok") {
      const target = resolve(io.cwd, args.writeDurations);
      try {
        const durations = durationsFromReports(
          result.read.map(({ manifest, report }) => ({
            report,
            root: manifest.root,
          }))
        );
        writeFileSync(target, formatDurations(durations));
        io.out(
          `verify-unit-shards: wrote proposed durations for ${Object.keys(durations).length} files to ${target}`
        );
      } catch (error) {
        io.out(
          annotation(
            "warning",
            `Unit tests (${lane}) durations`,
            `could not write ${target}: ${messageOf(error)}`
          )
        );
      }
    } else {
      io.out(
        `verify-unit-shards: no proposed durations written: verdict=${result.verdict}`
      );
    }
  }
  io.out(formatLaneLine(result));
  return result.exit;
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
