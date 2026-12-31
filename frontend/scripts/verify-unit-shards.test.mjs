// The shard checker behind Frontend CI's one unit verdict per lane (plan
// 2026-12-08-web-frontend-ci-unit-tests-outrun-their-job-bounds-on-a-loaded-runner-so-both-jobs-are-cancelled,
// Phase 1 steps 4 and 5): one case per verdict, each built from small fixture
// manifests and reports laid out the way download-artifact lays them out, then
// the order the verdicts are checked in, the per-shard line, the proposed
// durations, and the command line's exit codes. Also the durations script the
// checker shares its path basis and digest with, and the Frontend CI steps
// that call the checker: their bound, shard count and file names must agree
// with the jobs and with what this script reads.
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parse as parseYaml } from "yaml";
import { filesDigest, main as durationsMain } from "./test-durations.mjs";
import {
  formatLaneLine,
  main,
  MANIFEST_FILE,
  parseArgs,
  parseJobStartEpoch,
  parseTiming,
  REPORT_FILE,
  shardLine,
  TIMEOUTS_FILE,
  TIMING_FILE,
  verifyLane,
} from "./verify-unit-shards.mjs";

// The string form: under jsdom the global URL is not Node's, and Node's
// fileURLToPath refuses jsdom's.
const SCRIPT = join(
  dirname(fileURLToPath(import.meta.url)),
  "verify-unit-shards.mjs"
);

/** The shards' vitest root, as a runner wrote it. */
const ROOT = "/runner/work/qontinui-web/qontinui-web/frontend";
/** Every file the lane collected. */
const FILES = [
  "config/x.test.mjs",
  "src/a.test.ts",
  "src/b.test.tsx",
  "src/c.test.ts",
];
/** How the sequencer split them over two shards. */
const SPLIT = [
  ["config/x.test.mjs", "src/b.test.tsx"],
  ["src/a.test.ts", "src/c.test.ts"],
];
const START = 1_700_000_000_000;
/** A shard job's JOB_START_EPOCH, in seconds. */
const JOB_START = 1_700_000_000;
/** The clock `run` hands the command line: 45 s into the job. */
const NOW_MS = (JOB_START + 45) * 1000;

let dir = "";

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "verify-unit-shards-"));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

/** A manifest as the sequencer writes it. */
function manifest(shard, assigned, overrides = {}) {
  return {
    shard,
    count: SPLIT.length,
    root: ROOT,
    all_files_sha256: filesDigest(FILES),
    all_files_count: FILES.length,
    assigned,
    order: "longest",
    ...overrides,
  };
}

/**
 * A vitest JSON report that executed `files`, two tests each unless told
 * otherwise, file i running from second i to second i + 0.5, and the last one
 * ending `seconds` after the run started.
 */
function report(
  files,
  { seconds = 60, passed = 2 * files.length, failed = 0, root = ROOT } = {}
) {
  return {
    numTotalTests: passed + failed + (passed === 0 ? 2 * files.length : 0),
    numPassedTests: passed,
    numFailedTests: failed,
    numPendingTests: passed === 0 ? 2 * files.length : 0,
    numTodoTests: 0,
    startTime: START,
    success: failed === 0,
    testResults: files.map((file, i) => ({
      assertionResults: [],
      startTime: START + 1000 * i,
      endTime:
        i === files.length - 1
          ? START + 1000 * seconds
          : START + 1000 * i + 500,
      status: "passed",
      message: "",
      name: `${root}/${file}`,
    })),
  };
}

/** A timing record whose job ran `seconds` up to its shard line. */
function timing(seconds) {
  return { job_start_epoch: JOB_START, shard_line_epoch: JOB_START + seconds };
}

/**
 * Write shard `k`'s artifact as download-artifact lays it out, one directory
 * per artifact. `null` leaves a file out; a string is written as it is.
 */
function writeShard(
  k,
  {
    manifest: m = manifest(k, SPLIT[k - 1]),
    report: r = report(SPLIT[k - 1]),
    timing: t = timing(100),
    lane = "oss",
  } = {}
) {
  const shardDir = join(dir, `unit-${lane}-${k}`);
  mkdirSync(shardDir, { recursive: true });
  if (m !== null) {
    writeFileSync(
      join(shardDir, "unit-manifest.json"),
      typeof m === "string" ? m : JSON.stringify(m)
    );
  }
  if (r !== null) {
    writeFileSync(
      join(shardDir, "unit-report.json"),
      typeof r === "string" ? r : JSON.stringify(r)
    );
  }
  if (t !== null) {
    writeFileSync(
      join(shardDir, "unit-timing.json"),
      typeof t === "string" ? t : JSON.stringify(t)
    );
  }
  return shardDir;
}

function verify(options = {}) {
  return verifyLane({
    dir,
    lane: "oss",
    expected: 2,
    boundSeconds: 1200,
    ...options,
  });
}

/** Run `main` with captured output, `env` and a fixed clock. */
function run(argv, env = {}) {
  const out = [];
  const err = [];
  const code = main(argv, {
    out: (line) => out.push(line),
    err: (line) => err.push(line),
    cwd: dir,
    env,
    now: () => NOW_MS,
  });
  return { code, out, err };
}

describe("verifyLane, one case per verdict", () => {
  it("ok: the shards partition the collected files and each executed its own", () => {
    writeShard(1);
    writeShard(2, { report: report(SPLIT[1], { seconds: 90 }) });
    const result = verify();
    expect(result.problems).toEqual([]);
    expect(formatLaneLine(result)).toBe(
      "unit-lane: verdict=ok lane=oss shards=2 order=longest files=4 tests=8 max_shard_seconds=100.0 max_test_seconds=90.0 bound_seconds=1200 headroom_pct=92 exit=0"
    );
  });

  it("missing_shard: an expected shard's artifact never arrived", () => {
    writeShard(1);
    const result = verify();
    expect(result.verdict).toBe("missing_shard");
    expect(result.problems.join("\n")).toContain(
      "shard 2/2: no unit-manifest.json"
    );
  });

  it("missing_shard: a manifest's report is absent", () => {
    writeShard(1);
    writeShard(2, { report: null });
    const result = verify();
    expect(result.verdict).toBe("missing_shard");
    expect(result.problems.join("\n")).toContain(
      "shard 2/2: no unit-report.json"
    );
  });

  it("unreadable: a manifest is not JSON", () => {
    writeShard(1);
    writeShard(2, { manifest: "{ not json" });
    const result = verify();
    expect(result.verdict).toBe("unreadable");
    expect(result.problems.join("\n")).toContain("unparseable");
  });

  it("unreadable: a report is not vitest's shape", () => {
    writeShard(1);
    writeShard(2, { report: { testResults: "none" } });
    expect(verify().verdict).toBe("unreadable");
  });

  it("digest_mismatch: one shard collected a different file set (a shard run with --exclude)", () => {
    const narrowed = FILES.filter((file) => file !== "src/c.test.ts");
    writeShard(1);
    writeShard(2, {
      manifest: manifest(2, ["src/a.test.ts"], {
        all_files_sha256: filesDigest(narrowed),
        all_files_count: narrowed.length,
      }),
      report: report(["src/a.test.ts"]),
    });
    const result = verify();
    expect(result.verdict).toBe("digest_mismatch");
    expect(result.problems.join("\n")).toContain("all_files_sha256 differs");
  });

  it("digest_mismatch: the shards ran in different orders", () => {
    writeShard(1);
    writeShard(2, { manifest: manifest(2, SPLIT[1], { order: "shuffle:7" }) });
    const result = verify();
    expect(result.verdict).toBe("digest_mismatch");
    expect(result.order).toBe("mixed");
  });

  it("overlap: a file is assigned to two shards", () => {
    const first = [...SPLIT[0], "src/a.test.ts"].sort();
    writeShard(1, { manifest: manifest(1, first), report: report(first) });
    writeShard(2);
    const result = verify();
    expect(result.verdict).toBe("overlap");
    expect(result.problems.join("\n")).toContain("src/a.test.ts (shards 1,2)");
  });

  it("gap: a collected file was assigned to no shard", () => {
    writeShard(1);
    writeShard(2, {
      manifest: manifest(2, ["src/a.test.ts"]),
      report: report(["src/a.test.ts"]),
    });
    const result = verify();
    expect(result.verdict).toBe("gap");
    expect(result.problems.join("\n")).toContain("assigned 3 file(s)");
  });

  it("executed_mismatch: a shard's report lost an assigned file", () => {
    const lost = report(SPLIT[1]);
    lost.testResults.pop();
    writeShard(1);
    writeShard(2, { report: lost });
    const result = verify();
    expect(result.verdict).toBe("executed_mismatch");
    expect(result.problems.join("\n")).toContain(
      "1 assigned file(s) did not run: src/c.test.ts"
    );
  });

  it("executed_mismatch: a shard ran a file it was not assigned, and one twice", () => {
    writeShard(1, {
      report: report([...SPLIT[0], "src/a.test.ts", "src/b.test.tsx"]),
    });
    writeShard(2);
    const result = verify();
    expect(result.verdict).toBe("executed_mismatch");
    const problems = result.problems.join("\n");
    expect(problems).toContain(
      "ran 1 file(s) it was not assigned: src/a.test.ts"
    );
    expect(problems).toContain("ran 1 file(s) more than once: src/b.test.tsx");
  });

  it("no_tests: the shards executed no test", () => {
    writeShard(1, { report: report(SPLIT[0], { passed: 0 }) });
    writeShard(2, { report: report(SPLIT[1], { passed: 0 }) });
    const result = verify();
    expect(result.verdict).toBe("no_tests");
    expect(result.tests).toBe(0);
  });
});

describe("verifyLane, how it reads", () => {
  it("checks in the plan's order: digest before overlap, overlap before gap, gap before executed", () => {
    // Shard 2 both collected a different set and repeats shard 1's file.
    const narrowed = FILES.filter((file) => file !== "src/c.test.ts");
    writeShard(1);
    writeShard(2, {
      manifest: manifest(2, ["src/b.test.tsx"], {
        all_files_sha256: filesDigest(narrowed),
        all_files_count: narrowed.length,
      }),
      report: report([]),
    });
    expect(verify().verdict).toBe("digest_mismatch");

    // An overlap that also leaves a gap and an executed mismatch.
    rmSync(join(dir, "unit-oss-2"), { recursive: true });
    writeShard(2, {
      manifest: manifest(2, ["src/b.test.tsx"]),
      report: report([]),
    });
    expect(verify().verdict).toBe("overlap");

    // A gap that also has an executed mismatch.
    rmSync(join(dir, "unit-oss-2"), { recursive: true });
    writeShard(2, {
      manifest: manifest(2, ["src/a.test.ts"]),
      report: report([]),
    });
    expect(verify().verdict).toBe("gap");
  });

  it("reads each report relative to its own manifest's root", () => {
    writeShard(1, {
      manifest: manifest(1, SPLIT[0], { root: "/runner-a/frontend" }),
      report: report(SPLIT[0], { root: "/runner-a/frontend" }),
    });
    writeShard(2, {
      manifest: manifest(2, SPLIT[1], { root: "C:\\runner-b\\frontend" }),
      report: report(SPLIT[1], { root: "C:/runner-b/frontend" }),
    });
    expect(verify().verdict).toBe("ok");
  });

  it("finds the manifests at any depth, and an empty directory is every shard missing", () => {
    expect(verify().verdict).toBe("missing_shard");
    writeShard(1);
    const deep = join(dir, "nested", "deeper");
    mkdirSync(deep, { recursive: true });
    writeFileSync(
      join(deep, "unit-manifest.json"),
      JSON.stringify(manifest(2, SPLIT[1]))
    );
    writeFileSync(
      join(deep, "unit-report.json"),
      JSON.stringify(report(SPLIT[1]))
    );
    expect(verify().verdict).toBe("ok");
  });

  it("missing_shard: a manifest from a run with another shard count", () => {
    writeShard(1, { manifest: manifest(1, SPLIT[0], { count: 3 }) });
    writeShard(2);
    expect(verify().verdict).toBe("missing_shard");
  });

  it("reads each shard's job time from its timing record, and the lane's only when every shard has one", () => {
    writeShard(1, { timing: timing(140) });
    writeShard(2, { report: report(SPLIT[1], { seconds: 90 }) });
    const timed = verify();
    expect(timed.maxShardSeconds).toBe(140);
    expect(timed.maxTestSeconds).toBe(90);
    expect(timed.untimed).toEqual([]);

    rmSync(join(dir, "unit-oss-1", "unit-timing.json"));
    const partial = verify();
    expect(partial.verdict).toBe("ok");
    expect(partial.maxShardSeconds).toBeNull();
    expect(partial.headroomPct).toBeNull();
    expect(partial.maxTestSeconds).toBe(90);
    expect(partial.untimed).toEqual([join(dir, "unit-oss-1")]);
  });

  it("reads a timing record that is not one as none, and it never changes the verdict", () => {
    writeShard(1, { timing: "nope" });
    writeShard(2, {
      timing: { job_start_epoch: JOB_START, shard_line_epoch: JOB_START - 1 },
    });
    const result = verify();
    expect(result.verdict).toBe("ok");
    expect(result.maxShardSeconds).toBeNull();
    expect(result.untimed).toEqual([
      join(dir, "unit-oss-1"),
      join(dir, "unit-oss-2"),
    ]);
  });

  it("reads no lane job or test time unless every expected shard of this run arrived once", () => {
    // Every shard found is timed, but shard 2 never arrived.
    writeShard(1, { timing: timing(950) });
    const missing = verify();
    expect(missing.verdict).toBe("missing_shard");
    expect(missing.untimed).toEqual([]);
    expect(missing.maxShardSeconds).toBeNull();
    expect(missing.headroomPct).toBeNull();
    expect(missing.maxTestSeconds).toBeNull();
    expect(missing.slowestTimedJobSeconds).toBe(950);
    expect(missing.slowestUntimedTestSeconds).toBeNull();

    // Both arrived and are timed, but they come from a three-shard run.
    writeShard(1, {
      manifest: manifest(1, SPLIT[0], { count: 3 }),
      timing: timing(950),
    });
    writeShard(2, {
      manifest: manifest(2, SPLIT[1], { count: 3 }),
      timing: timing(900),
    });
    const otherRun = verify();
    expect(otherRun.verdict).toBe("missing_shard");
    expect(otherRun.untimed).toEqual([]);
    expect(otherRun.maxShardSeconds).toBeNull();
    expect(otherRun.maxTestSeconds).toBeNull();
  });

  it("reads no lane job or test time when two artifacts claim one shard", () => {
    // Two timed artifacts claim shard 1 of 2, and shard 2's never arrived:
    // as many artifacts as expected shards, but not every shard once.
    writeShard(1, { timing: timing(950) });
    writeShard(2, {
      manifest: manifest(1, SPLIT[0]),
      report: report(SPLIT[0], { seconds: 70 }),
      timing: timing(900),
    });
    const result = verify();
    expect(result.verdict).toBe("missing_shard");
    expect(result.shards).toBe(2);
    expect(result.untimed).toEqual([]);
    expect(result.maxShardSeconds).toBeNull();
    expect(result.headroomPct).toBeNull();
    expect(result.maxTestSeconds).toBeNull();
    expect(result.slowestTimedJobSeconds).toBe(950);
    expect(result.slowestUntimedTestSeconds).toBeNull();
  });

  it("reads no lane test time when a shard's report is absent, though its job time is whole", () => {
    // Every shard arrived once and is timed, but shard 2 has no report.
    writeShard(1, { report: report(SPLIT[0], { seconds: 90 }) });
    writeShard(2, { report: null });
    const result = verify();
    expect(result.verdict).toBe("missing_shard");
    expect(result.maxTestSeconds).toBeNull();
    expect(result.slowestTimedJobSeconds).toBe(100);
    expect(result.maxShardSeconds).toBe(100);
  });

  it("unreadable: the artifacts directory does not exist", () => {
    expect(verify({ dir: join(dir, "absent") }).verdict).toBe("unreadable");
  });
});

describe("the command line", () => {
  it("prints the lane line last and exits 0 on ok", () => {
    writeShard(1);
    writeShard(2);
    const { code, out } = run([
      "--lane",
      "oss",
      "--expected",
      "2",
      "--bound-seconds",
      "1200",
      dir,
    ]);
    expect(code).toBe(0);
    expect(out.at(-1)).toMatch(
      /^unit-lane: verdict=ok lane=oss shards=2 order=longest files=4 tests=8 /
    );
  });

  it("annotates each problem, prints the lane line last, and exits 1 off ok", () => {
    writeShard(1);
    writeShard(2, {
      manifest: manifest(2, ["src/a.test.ts"]),
      report: report(["src/a.test.ts"]),
    });
    const { code, out } = run([
      "--lane=oss",
      "--expected=2",
      "--bound-seconds=1200",
      dir,
    ]);
    expect(code).toBe(1);
    expect(out[0]).toMatch(/^::error title=Unit tests \(oss\) gap::/);
    expect(out.at(-1)).toMatch(/^unit-lane: verdict=gap .* exit=1$/);
  });

  it("warns when the slowest shard's job time passes 70% of the bound", () => {
    writeShard(1);
    writeShard(2, {
      report: report(SPLIT[1], { seconds: 900 }),
      timing: timing(960),
    });
    const { code, out } = run([
      "--lane",
      "composed",
      "--expected",
      "2",
      "--bound-seconds",
      "1200",
      dir,
    ]);
    expect(code).toBe(0);
    // A workflow command carries `%` as `%25`; GitHub shows it decoded.
    expect(out[0]).toMatch(
      /^::warning title=Unit tests \(composed\) soft budget::the slowest shard's job ran 960\.0 s, 80%25 of the 1200 s job bound/
    );
    expect(out).toHaveLength(2);
    expect(out.at(-1)).toContain(
      "max_shard_seconds=960.0 max_test_seconds=900.0 bound_seconds=1200 headroom_pct=20 exit=0"
    );
  });

  it("does not warn at 835 s of job time, under 70% of the bound", () => {
    writeShard(1);
    writeShard(2, {
      report: report(SPLIT[1], { seconds: 830 }),
      timing: timing(835),
    });
    const { code, out } = run([
      "--lane",
      "oss",
      "--expected",
      "2",
      "--bound-seconds",
      "1200",
      dir,
    ]);
    expect(code).toBe(0);
    expect(out).toHaveLength(1);
  });

  it("reads the job time, not the test time, once every shard's job time is known", () => {
    // Not a run that can happen (on one clock a job's span contains its
    // tests): it pins which of the two figures the soft budget reads.
    writeShard(1);
    writeShard(2, {
      report: report(SPLIT[1], { seconds: 900 }),
      timing: timing(835),
    });
    const { code, out } = run([
      "--lane",
      "oss",
      "--expected",
      "2",
      "--bound-seconds",
      "1200",
      dir,
    ]);
    expect(code).toBe(0);
    expect(out).toEqual([
      "unit-lane: verdict=ok lane=oss shards=2 order=longest files=4 tests=8 max_shard_seconds=835.0 max_test_seconds=900.0 bound_seconds=1200 headroom_pct=30 exit=0",
    ]);
  });

  it("with no job time, warns on test time, a lower bound, says so, and names the untimed shards", () => {
    writeShard(1, { timing: null });
    writeShard(2, {
      report: report(SPLIT[1], { seconds: 900 }),
      timing: null,
    });
    const { code, out } = run([
      "--lane",
      "oss",
      "--expected",
      "2",
      "--bound-seconds",
      "1200",
      dir,
    ]);
    expect(code).toBe(0);
    expect(out[0]).toMatch(
      /^::warning title=Unit tests \(oss\) soft budget::the slowest untimed shard's tests alone ran 900\.0 s, 75%25 of the 1200 s job bound .* That shard has no timing record, and its job also counts checkout, install and setup, so the lane's slowest job ran longer than this\.$/
    );
    expect(out[1]).toBe(
      `::warning title=Unit tests (oss) job time unknown::no readable unit-timing.json beside ${join(dir, "unit-oss-1")}, ${join(dir, "unit-oss-2")}, so max_shard_seconds and headroom_pct read unknown, and the soft budget read those shards' test time, a lower bound on their job time. Each shard job's first step must be "Record job start time", and its shard line must pass --timing unit-timing.json.`
    );
    expect(out.at(-1)).toBe(
      "unit-lane: verdict=ok lane=oss shards=2 order=longest files=4 tests=8 max_shard_seconds=unknown max_test_seconds=900.0 bound_seconds=1200 headroom_pct=unknown exit=0"
    );
  });

  it("with a shard missing, warns on the job time of the timed shard read, says the lane's slowest ran at least that long, and prints no lane maximum", () => {
    writeShard(1, {
      report: report(SPLIT[0], { seconds: 900 }),
      timing: timing(950),
    });
    const { code, out } = run([
      "--lane",
      "oss",
      "--expected",
      "2",
      "--bound-seconds",
      "1200",
      dir,
    ]);
    expect(code).toBe(1);
    const warnings = out.filter((l) => l.startsWith("::warning "));
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatch(
      /^::warning title=Unit tests \(oss\) soft budget::the slowest timed shard's job ran 950\.0 s, 79%25 of the 1200 s job bound .* The lane line's max_shard_seconds is unknown, so the lane's slowest job ran at least this long\.$/
    );
    expect(out.at(-1)).toMatch(
      /^unit-lane: verdict=missing_shard .* max_shard_seconds=unknown max_test_seconds=unknown bound_seconds=1200 headroom_pct=unknown exit=1$/
    );
  });

  it("with one shard untimed, warns on a timed shard's job time when it is the larger figure, and names the untimed shard", () => {
    writeShard(1, {
      report: report(SPLIT[0], { seconds: 800 }),
      timing: timing(1000),
    });
    writeShard(2, { timing: null });
    const result = verify();
    expect(result.verdict).toBe("ok");
    expect(result.slowestTimedJobSeconds).toBe(1000);
    // Only the untimed shard's test time: shard 1's 800 s is not among them.
    expect(result.slowestUntimedTestSeconds).toBe(60);
    const { code, out } = run([
      "--lane",
      "oss",
      "--expected",
      "2",
      "--bound-seconds",
      "1200",
      dir,
    ]);
    expect(code).toBe(0);
    expect(out[0]).toBe(
      "::warning title=Unit tests (oss) soft budget::the slowest timed shard's job ran 1000.0 s, 83%25 of the 1200 s job bound (soft budget 70%25): add a shard or refresh test-durations.json before the bound cancels one. The lane line's max_shard_seconds is unknown, so the lane's slowest job ran at least this long."
    );
    expect(out[1]).toContain(
      `job time unknown::no readable unit-timing.json beside ${join(dir, "unit-oss-2")}, so `
    );
    expect(out).toHaveLength(3);
    expect(out.at(-1)).toBe(
      "unit-lane: verdict=ok lane=oss shards=2 order=longest files=4 tests=8 max_shard_seconds=unknown max_test_seconds=800.0 bound_seconds=1200 headroom_pct=unknown exit=0"
    );
  });

  it("with one shard untimed, warns on its test time when that is the larger figure, and says its job time is unknown", () => {
    writeShard(1, {
      report: report(SPLIT[0], { seconds: 690 }),
      timing: timing(700),
    });
    writeShard(2, {
      report: report(SPLIT[1], { seconds: 900 }),
      timing: null,
    });
    const { code, out } = run([
      "--lane",
      "oss",
      "--expected",
      "2",
      "--bound-seconds",
      "1200",
      dir,
    ]);
    expect(code).toBe(0);
    expect(out[0]).toBe(
      "::warning title=Unit tests (oss) soft budget::the slowest untimed shard's tests alone ran 900.0 s, 75%25 of the 1200 s job bound (soft budget 70%25): add a shard or refresh test-durations.json before the bound cancels one. That shard has no timing record, and its job also counts checkout, install and setup, so the lane's slowest job ran longer than this."
    );
    expect(out).toHaveLength(3);
  });

  it("reads a timed shard by its job time, not its test time, when another shard is untimed", () => {
    // As at "reads the job time, not the test time" above, not a run that can
    // happen: it pins that a timed shard's test time is never the figure.
    writeShard(1, {
      report: report(SPLIT[0], { seconds: 900 }),
      timing: timing(835),
    });
    writeShard(2, { timing: null });
    const { code, out } = run([
      "--lane",
      "oss",
      "--expected",
      "2",
      "--bound-seconds",
      "1200",
      dir,
    ]);
    expect(code).toBe(0);
    expect(out).toHaveLength(2);
    expect(out[0]).toMatch(
      /^::warning title=Unit tests \(oss\) job time unknown::/
    );
  });

  it("with --write-durations, writes the proposed table from an ok lane's reports", () => {
    writeShard(1, {
      manifest: manifest(1, SPLIT[0], { root: "/runner-a/frontend" }),
      report: report(SPLIT[0], { root: "/runner-a/frontend", seconds: 30 }),
    });
    writeShard(2);
    const { code, out } = run([
      "--lane",
      "oss",
      "--expected",
      "2",
      "--bound-seconds",
      "1200",
      "--write-durations",
      "test-durations.proposed.json",
      dir,
    ]);
    expect(code).toBe(0);
    expect(out.at(-2)).toMatch(
      /^verify-unit-shards: wrote proposed durations for 4 files to /
    );
    const text = readFileSync(
      join(dir, "test-durations.proposed.json"),
      "utf8"
    );
    expect(JSON.parse(text)).toEqual({
      "config/x.test.mjs": 0.5,
      "src/a.test.ts": 0.5,
      "src/b.test.tsx": 29,
      "src/c.test.ts": 59,
    });
    expect(Object.keys(JSON.parse(text))).toEqual([...FILES].sort());
    expect(text.endsWith("}\n")).toBe(true);
  });

  it("with --write-durations, writes nothing for a lane that is not ok", () => {
    writeShard(1);
    const { code, out } = run([
      "--lane",
      "oss",
      "--expected",
      "2",
      "--bound-seconds",
      "1200",
      "--write-durations",
      "test-durations.proposed.json",
      dir,
    ]);
    expect(code).toBe(1);
    expect(out).toContain(
      "verify-unit-shards: no proposed durations written: verdict=missing_shard"
    );
  });

  it("refuses a usage error with exit 2, still ending on the lane line", () => {
    const { code, out, err } = run([
      "--lane",
      "lint",
      "--expected",
      "2",
      "--bound-seconds",
      "1200",
      dir,
    ]);
    expect(code).toBe(2);
    expect(err.join("\n")).toContain("--lane must be one of oss, composed");
    expect(out.at(-1)).toBe(
      "unit-lane: verdict=unreadable lane=lint shards=0 order=unknown files=unknown tests=unknown max_shard_seconds=unknown max_test_seconds=unknown bound_seconds=1200 headroom_pct=unknown exit=2"
    );
  });

  it("refuses --timing outside --shard-line", () => {
    const { code, err } = run([
      "--lane",
      "oss",
      "--expected",
      "2",
      "--bound-seconds",
      "1200",
      "--timing",
      "unit-timing.json",
      dir,
    ]);
    expect(code).toBe(2);
    expect(err.join("\n")).toContain(
      "--manifest, --report, --timing and --timeouts belong to --shard-line"
    );
  });

  it("as a process: exit 0 on ok and 1 on a gap, the lane line last on stdout", () => {
    writeShard(1);
    writeShard(2);
    const args = [
      SCRIPT,
      "--lane",
      "oss",
      "--expected",
      "2",
      "--bound-seconds",
      "1200",
      dir,
    ];
    const ok = spawnSync(process.execPath, args, { encoding: "utf8" });
    expect(ok.status).toBe(0);
    expect(ok.stdout.trim().split("\n").at(-1)).toMatch(
      /^unit-lane: verdict=ok /
    );

    rmSync(join(dir, "unit-oss-2"), { recursive: true });
    writeShard(2, {
      manifest: manifest(2, ["src/a.test.ts"]),
      report: report(["src/a.test.ts"]),
    });
    const gap = spawnSync(process.execPath, args, { encoding: "utf8" });
    expect(gap.status).toBe(1);
    expect(gap.stdout.trim().split("\n").at(-1)).toMatch(
      /^unit-lane: verdict=gap /
    );
  });
});

describe("the per-shard line", () => {
  it("prints the shard's own figures, and writes the timing record the aggregate reads", () => {
    const shardDir = writeShard(2, {
      report: report(SPLIT[1], { seconds: 90, passed: 3, failed: 1 }),
      timing: null,
    });
    const timingPath = join(shardDir, "unit-timing.json");
    expect(
      shardLine({
        lane: "oss",
        manifestPath: join(shardDir, "unit-manifest.json"),
        reportPath: join(shardDir, "unit-report.json"),
        boundSeconds: 1200,
        jobStartEpoch: JOB_START,
        nowEpoch: JOB_START + 125,
        timingPath,
      })
    ).toBe(
      "unit-shard: lane=oss shard=2/2 order=longest files=2 tests=4 seconds=125.0 test_seconds=90.0 bound_seconds=1200 timeouts=unknown hook_timeouts=unknown"
    );
    expect(JSON.parse(readFileSync(timingPath, "utf8"))).toEqual(timing(125));
    // The lane's figure needs every shard's record: shard 1's is 100 s.
    writeShard(1);
    expect(verify().maxShardSeconds).toBe(125);
  });

  it("names an absent report, keeping what the manifest says, and still records the job time", () => {
    const shardDir = writeShard(1, { report: null, timing: null });
    const reportPath = join(shardDir, "unit-report.json");
    const timingPath = join(shardDir, "unit-timing.json");
    expect(
      shardLine({
        lane: "composed",
        manifestPath: join(shardDir, "unit-manifest.json"),
        reportPath,
        boundSeconds: 1200,
        jobStartEpoch: JOB_START,
        nowEpoch: JOB_START + 30,
        timingPath,
      })
    ).toBe(
      `unit-shard: lane=composed shard=1/2 order=longest files=unknown tests=unknown seconds=30.0 test_seconds=unknown bound_seconds=1200 timeouts=unknown hook_timeouts=unknown verdict=unreadable input=${reportPath} reason=absent`
    );
    expect(existsSync(timingPath)).toBe(true);
  });

  it("with no usable job start, reads the job time unknown and writes no timing record", () => {
    const shardDir = writeShard(1, { timing: null });
    const timingPath = join(shardDir, "unit-timing.json");
    const options = {
      lane: "oss",
      manifestPath: join(shardDir, "unit-manifest.json"),
      reportPath: join(shardDir, "unit-report.json"),
      boundSeconds: 1200,
      timingPath,
    };
    for (const [jobStartEpoch, nowEpoch] of [
      [null, JOB_START],
      [JOB_START, JOB_START - 5],
    ]) {
      expect(shardLine({ ...options, jobStartEpoch, nowEpoch })).toBe(
        "unit-shard: lane=oss shard=1/2 order=longest files=2 tests=4 seconds=unknown test_seconds=60.0 bound_seconds=1200 timeouts=unknown hook_timeouts=unknown"
      );
    }
    expect(existsSync(timingPath)).toBe(false);
  });

  it("names an unparseable manifest", () => {
    const shardDir = writeShard(1, { manifest: "nope" });
    const manifestPath = join(shardDir, "unit-manifest.json");
    const line = shardLine({
      lane: "oss",
      manifestPath,
      reportPath: join(shardDir, "unit-report.json"),
      boundSeconds: 1200,
      jobStartEpoch: null,
      nowEpoch: JOB_START,
    });
    expect(line).toMatch(
      new RegExp(
        `^unit-shard: lane=oss shard=unknown order=unknown .* verdict=unreadable input=${manifestPath.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} reason=unparseable detail=`
      )
    );
  });

  describe("the timeout counts", () => {
    /** Shard 1's line, its timeout record holding `record`; null writes none. */
    function lineWith(record, options = {}) {
      const shardDir = writeShard(1, { timing: null, ...options });
      const timeoutsPath = join(shardDir, TIMEOUTS_FILE);
      if (record !== null) writeFileSync(timeoutsPath, record);
      return shardLine({
        lane: "oss",
        manifestPath: join(shardDir, "unit-manifest.json"),
        reportPath: join(shardDir, "unit-report.json"),
        boundSeconds: 1200,
        jobStartEpoch: JOB_START,
        nowEpoch: JOB_START + 30,
        timeoutsPath,
      });
    }
    const FIGURES =
      "unit-shard: lane=oss shard=1/2 order=longest files=2 tests=4 seconds=30.0 test_seconds=60.0 bound_seconds=1200";
    const counts = (test_timeouts, hook_timeouts) =>
      JSON.stringify({ test_timeouts, hook_timeouts, files: [] });

    it("prints the record's two counts, zeros included", () => {
      expect(lineWith(counts(2, 1))).toBe(
        `${FIGURES} timeouts=2 hook_timeouts=1`
      );
      expect(lineWith(counts(0, 0))).toBe(
        `${FIGURES} timeouts=0 hook_timeouts=0`
      );
    });

    it.each([
      ["absent", null],
      ["not JSON", "nope"],
      ["not an object", "[]"],
      ["missing a count", '{"test_timeouts":1}'],
      ["negative", counts(-1, 0)],
      ["not a whole number", counts(0, 1.5)],
    ])(
      "reads both unknown, and changes nothing else, when the record is %s",
      (_what, record) => {
        expect(lineWith(record)).toBe(
          `${FIGURES} timeouts=unknown hook_timeouts=unknown`
        );
      }
    );

    it("keeps the counts on a line whose report is unreadable", () => {
      expect(lineWith(counts(3, 0), { report: null })).toMatch(
        / timeouts=3 hook_timeouts=0 verdict=unreadable input=\S+ reason=absent$/
      );
    });

    it("takes the record's path from --timeouts, against the step's directory", () => {
      const shardDir = writeShard(1);
      writeFileSync(join(dir, TIMEOUTS_FILE), counts(4, 5));
      const { code, out } = run([
        "--shard-line",
        "--lane=oss",
        `--manifest=${join(shardDir, "unit-manifest.json")}`,
        `--report=${join(shardDir, "unit-report.json")}`,
        `--timeouts=${TIMEOUTS_FILE}`,
        "--bound-seconds=1200",
      ]);
      expect(code).toBe(0);
      expect(out).toHaveLength(1);
      expect(out[0]).toMatch(/ timeouts=4 hook_timeouts=5$/);
    });
  });

  it("prints exactly one line and exits 0, whatever its inputs", () => {
    const shardDir = writeShard(1, { report: null, timing: null });
    const argv = [
      "--shard-line",
      "--lane",
      "oss",
      "--manifest",
      join(shardDir, "unit-manifest.json"),
      "--report",
      join(shardDir, "unit-report.json"),
      "--timing",
      "unit-timing.json",
      "--bound-seconds",
      "1200",
    ];
    const { code, out } = run(argv, { JOB_START_EPOCH: String(JOB_START) });
    expect(code).toBe(0);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatch(
      /^unit-shard: lane=oss shard=1\/2 .* seconds=45\.0 test_seconds=unknown .* verdict=unreadable /
    );
    // --timing resolves against the step's working directory.
    expect(
      JSON.parse(readFileSync(join(dir, "unit-timing.json"), "utf8"))
    ).toEqual(timing(45));

    const unstamped = run(argv, { JOB_START_EPOCH: "08" });
    expect(unstamped.out).toHaveLength(1);
    expect(unstamped.out[0]).toContain(" seconds=unknown ");

    const usage = run([
      "--shard-line",
      "--lane",
      "oss",
      "--bound-seconds",
      "1200",
    ]);
    expect(usage.code).toBe(0);
    expect(usage.out).toEqual([
      'unit-shard: lane=oss shard=unknown order=unknown files=unknown tests=unknown seconds=unknown test_seconds=unknown bound_seconds=1200 timeouts=unknown hook_timeouts=unknown verdict=unreadable input=arguments reason=usage detail="--manifest is required"',
    ]);
  });
});

describe("the timing parsers", () => {
  it("reads JOB_START_EPOCH as the soft-budget tripwire does", () => {
    expect(parseJobStartEpoch(String(JOB_START))).toBe(JOB_START);
    for (const text of [
      undefined,
      "",
      "17e8",
      " 1700000000",
      "08",
      "1599999999",
      "123456789012",
    ]) {
      expect(parseJobStartEpoch(text), String(text)).toBeNull();
    }
  });

  it("reads a timing record field by field, naming the first bad one", () => {
    expect(parseTiming(timing(90))).toEqual(timing(90));
    expect(() => parseTiming([])).toThrow("not a JSON object");
    expect(() =>
      parseTiming({
        job_start_epoch: 1_599_999_999,
        shard_line_epoch: JOB_START,
      })
    ).toThrow("job_start_epoch");
    expect(() =>
      parseTiming({ job_start_epoch: JOB_START, shard_line_epoch: "later" })
    ).toThrow("shard_line_epoch");
    expect(() =>
      parseTiming({
        job_start_epoch: JOB_START,
        shard_line_epoch: JOB_START - 1,
      })
    ).toThrow("shard_line_epoch");
  });
});

/** frontend-ci.yml's jobs, as GitHub reads them. */
const WORKFLOW = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  ".github",
  "workflows",
  "frontend-ci.yml"
);
let workflowDoc = null;
/** The parsed workflow, read once. */
function workflow() {
  workflowDoc ??= parseYaml(readFileSync(WORKFLOW, "utf8"));
  return workflowDoc;
}
function jobs() {
  return workflow().jobs;
}

/** The one step of `jobId` named `name`. */
function stepOf(jobId, name) {
  const found = jobs()[jobId].steps.filter((s) => s.name === name);
  expect(found, `${jobId}: steps named ${JSON.stringify(name)}`).toHaveLength(
    1
  );
  return found[0];
}

/**
 * Whether `setsid` starts `bash` here and bash receives the environment it
 * is given, as runGitHubStep needs. Off CI, a box without both, or whose
 * only `bash` is WSL's launcher, which does not pass the environment on,
 * skips the tests that execute a step. In CI they never skip: GitHub sets
 * `CI` on every runner, and on a runner that fails this probe they fail,
 * first on the probe itself.
 */
const BASH_RUNS_STEPS =
  spawnSync("setsid", ["bash", "--noprofile", "--norc", "-s"], {
    input: 'test "$PROBE" = ok\n',
    env: { PATH: process.env.PATH, PROBE: "ok" },
  }).status === 0;
const PROBE_FAILED =
  "setsid bash failed the probe above, so this runner cannot run a step as GitHub does; in CI the test fails rather than skip";

/**
 * Runs `step`, a `run:` step of `jobId` in the parsed workflow `doc`, as GitHub runs one on Linux: its
 * body written to a file and run by bash with its shell's flags. A step
 * that names no shell, under no `defaults.run.shell`, runs as
 * `bash -e {0}`, without pipefail; one with `shell: bash` runs as
 * `bash --noprofile --norc -eo pipefail {0}`. Its environment is PATH,
 * the workflow's, the job's and the step's `env:`, then `env`, which gives
 * a value to each of those variables that holds an expression and to no
 * other, and four files GitHub hands a step (GITHUB_STEP_SUMMARY,
 * GITHUB_OUTPUT, GITHUB_ENV and GITHUB_PATH), each empty. Nothing else:
 * none of GitHub's default variables (CI, HOME, GITHUB_WORKSPACE,
 * RUNNER_TEMP, GITHUB_EVENT_PATH and the rest) and no GITHUB_STATE, so a
 * step that reads one does not run here as it does on GitHub. The step
 * runs in this test's `dir`. GitHub runs one in the checkout, or in its
 * `working-directory`, so a step that reads the checkout cannot run here,
 * no step run here writes into it, and a step that names a directory is
 * refused. The step runs in a session and process group of its own, and
 * when the call returns, however the step ended, every process still in
 * that group is killed; one the step moved to another group or session
 * (with `set -m`, setpgid or setsid) is out of reach. A step still running after `boundMs` (ten seconds unless the
 * caller says) is killed with SIGKILL, and the result's `error` says so.
 * So is a step that exited but left a process holding its output, which
 * the call waits for until the bound.
 */
function runGitHubStep(
  jobId,
  step,
  env = {},
  { doc = workflow(), boundMs = 10_000 } = {}
) {
  const job = doc.jobs[jobId];
  const where = `${jobId}: ${step.name}`;
  // GitHub expands an inline `${{ }}` before bash runs, which this cannot
  // do. The workflow reads expressions through `env:`, as zizmor's
  // template-injection rule asks, and the caller gives each a value.
  expect(step.run, `${where}: an inline \${{ }}`).not.toContain("${{");
  const shell =
    step.shell ?? job.defaults?.run?.shell ?? doc.defaults?.run?.shell;
  expect(
    [undefined, "bash"],
    `${where}: its shell (runGitHubStep runs a step only as bash: with no shell named, or shell: bash)`
  ).toContain(shell);
  // GitHub runs a step in its `working-directory` (the step's, else the
  // `defaults.run` of its job or workflow), under the checkout.
  const workingDirectory =
    step["working-directory"] ??
    job.defaults?.run?.["working-directory"] ??
    doc.defaults?.run?.["working-directory"];
  expect(
    workingDirectory,
    `${where}: a working-directory, which runGitHubStep cannot honour: it runs every step in a directory of its own`
  ).toBeUndefined();
  const flags =
    shell === "bash" ? ["--noprofile", "--norc", "-eo", "pipefail"] : ["-e"];
  // GitHub turns a value that is not a string into one; a null value
  // (`FOO:` or `FOO: ~`) becomes the empty string.
  const strings = (vars) =>
    Object.fromEntries(
      Object.entries(vars ?? {}).map(([k, v]) => [
        k,
        v === null ? "" : String(v),
      ])
    );
  const declared = {
    ...strings(doc.env),
    ...strings(job.env),
    ...strings(step.env),
  };
  const unanswered = Object.keys(declared).filter(
    (name) => declared[name].includes("${{") && !Object.hasOwn(env, name)
  );
  expect(
    unanswered,
    `${where}: env: expressions with no value (give each one a value in runGitHubStep's env)`
  ).toEqual([]);
  const unexpected = Object.keys(env).filter(
    (name) => !declared[name]?.includes("${{")
  );
  expect(
    unexpected,
    `${where}: values in runGitHubStep's env for names that no env: level sets from an expression`
  ).toEqual([]);
  const script = join(dir, "step.sh");
  writeFileSync(script, step.run);
  const files = {};
  for (const name of [
    "GITHUB_STEP_SUMMARY",
    "GITHUB_OUTPUT",
    "GITHUB_ENV",
    "GITHUB_PATH",
  ]) {
    files[name] = join(dir, name);
    writeFileSync(files[name], "");
  }
  const run = spawnSync("setsid", ["bash", ...flags, script], {
    cwd: dir,
    env: { PATH: process.env.PATH, ...declared, ...files, ...env },
    encoding: "utf8",
    timeout: boundMs,
    killSignal: "SIGKILL",
  });
  // setsid made bash the leader of a new process group, whose id is its
  // pid. ESRCH means nothing is left in that group.
  if (run.pid) {
    try {
      process.kill(-run.pid, "SIGKILL");
    } catch (error) {
      if (error.code !== "ESRCH") throw error;
    }
  }
  return run;
}

/**
 * How many live processes have `token` in their command line, waiting up
 * to two seconds for the count to reach zero. Reads /proc, so Linux only.
 */
function processesNaming(token) {
  const count = () =>
    readdirSync("/proc").filter((pid) => {
      if (!/^\d+$/.test(pid)) return false;
      try {
        return readFileSync(`/proc/${pid}/cmdline`, "utf8").includes(token);
      } catch {
        return false;
      }
    }).length;
  const until = Date.now() + 2000;
  for (;;) {
    const n = count();
    if (n === 0 || Date.now() > until) return n;
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
  }
}

describe("runGitHubStep, on synthetic steps", () => {
  const probeStep = (extra = {}) => ({
    name: "probe",
    run: 'test -z "$FOO"\n',
    ...extra,
  });
  const workflowOf = (job, top = {}) => ({
    ...top,
    jobs: { j: { steps: [], ...job } },
  });

  it("refuses a working-directory named by the step, by its job's defaults or by the workflow's", () => {
    const named = { run: { "working-directory": "frontend" } };
    for (const [step, doc] of [
      [probeStep({ "working-directory": "frontend" }), workflowOf({})],
      [probeStep(), workflowOf({ defaults: named })],
      [probeStep(), workflowOf({}, { defaults: named })],
    ]) {
      expect(() => runGitHubStep("j", step, {}, { doc })).toThrow(
        /a working-directory, which runGitHubStep cannot honour/
      );
    }
  });

  it("refuses a value for a name that no env: level sets from an expression", () => {
    const doc = workflowOf({
      env: { LITERAL: "1", FROM_EXPRESSION: "${{ github.run_id }}" },
    });
    for (const extra of [{ UNDECLARED: "x" }, { LITERAL: "2" }]) {
      expect(() =>
        runGitHubStep(
          "j",
          probeStep(),
          { FROM_EXPRESSION: "7", ...extra },
          { doc }
        )
      ).toThrow(/no env: level sets from an expression/);
    }
  });

  it.skipIf(!BASH_RUNS_STEPS && !process.env.CI)(
    "gives a null env: value to the step as the empty string, as GitHub does",
    () => {
      expect(BASH_RUNS_STEPS, PROBE_FAILED).toBe(true);
      // Set, and empty: `test -z` alone would pass on an unset variable.
      const run = (value) =>
        runGitHubStep(
          "j",
          probeStep({ run: 'test "${FOO+set}" = set && test -z "$FOO"\n' }),
          {},
          {
            doc: workflowOf({ env: { FOO: value } }),
          }
        );
      expect(run(null).status).toBe(0);
      expect(run("set").status).not.toBe(0);
    }
  );

  it.skipIf(!BASH_RUNS_STEPS && !process.env.CI)(
    "leaves nothing the step started running, whether the step exited or passed its bound ignoring SIGTERM",
    () => {
      expect(BASH_RUNS_STEPS, PROBE_FAILED).toBe(true);
      // A sleep of 30.<digits> seconds, unique to this run.
      const token = `30.${process.pid}${Date.now()}`;
      const exited = runGitHubStep(
        "j",
        // The step ends only once its background sleep is seen alive, so
        // a count of zero below is the group kill's doing.
        probeStep({
          run: `sleep ${token}1 >/dev/null 2>&1 &\nsleep 0.2\nkill -0 $!\n`,
        }),
        {},
        { doc: workflowOf({}) }
      );
      expect(exited.error).toBeUndefined();
      expect(exited.status).toBe(0);
      expect(processesNaming(`${token}1`)).toBe(0);
      const started = Date.now();
      const hung = runGitHubStep(
        "j",
        probeStep({ run: `trap '' TERM\nsleep ${token}2\n` }),
        {},
        { doc: workflowOf({}), boundMs: 1000 }
      );
      expect(hung.error?.code).toBe("ETIMEDOUT");
      expect(Date.now() - started).toBeLessThan(8000);
      expect(processesNaming(`${token}2`)).toBe(0);
    }
  );
});

describe("frontend-ci.yml's unit lanes, against this checker", () => {
  describe.each([
    ["oss", "unit-oss", "unit-oss-gate"],
    ["composed", "unit-composed", "unit-composed-gate"],
  ])("lane %s", (lane, shardId, gateId) => {
    it("numbers its shards 1..N, and the test step's --shard and the gate's EXPECTED_SHARDS say N", () => {
      const shards = jobs()[shardId];
      const gate = jobs()[gateId];
      const n = shards.strategy.matrix.shard.length;
      expect(n).toBeGreaterThan(0);
      expect(shards.strategy.matrix.shard).toEqual(
        Array.from({ length: n }, (_, i) => i + 1)
      );
      expect(shards.strategy["fail-fast"]).toBe(false);
      expect(stepOf(shardId, "Unit tests (this shard)").run).toContain(
        `--shard="\${SHARD}/${n}"`
      );
      expect(gate.env.EXPECTED_SHARDS).toBe(String(n));
      expect([gate.needs].flat()).toEqual([shardId]);
      expect(gate.if).toBe("always()");
      // The count the check names and the gate's texts carry is read, never
      // written: `strategy.job-total` is the matrix's length.
      expect(shards.name).toBe(
        `${gate.name} (shard \${{ matrix.shard }}/\${{ strategy.job-total }})`
      );
      const assert = stepOf(gateId, "Assert every shard succeeded").run;
      expect(assert).toContain(`(shard N/\${EXPECTED_SHARDS})`);
      expect(assert).not.toMatch(/shard N\/\d|\d+-minute/);
    });

    it("runs the union proof only after every shard passed, and fails the job when either step fails: the assert step first, no `if:` up to the proof, and no continue-on-error on either", () => {
      const steps = jobs()[gateId].steps;
      expect(steps[0].name).toBe("Assert every shard succeeded");
      const prove = steps.findIndex(
        (s) => s.name === "Prove every collected file ran exactly once"
      );
      expect(prove).toBeGreaterThan(0);
      // A step with no `if:` takes GitHub's default `success()`, so once the
      // assert step fails, every step after it up to the proof is skipped and
      // the run prints no `unit-lane:` line, as the workflow's comments say.
      // An `if:` on the assert step or on the proof could run the proof over
      // a lane whose shards did not all pass; on a step between them, it
      // would make the comments' "the steps after it ... are skipped" false.
      for (const step of steps.slice(0, prove + 1)) {
        expect(step.if, `${gateId}: ${step.name}`).toBeUndefined();
      }
      // continue-on-error on the assert step would let the proof run after
      // it failed; on the proof, a failed proof would leave the gate green.
      for (const step of [steps[0], steps[prove]]) {
        expect(
          step["continue-on-error"],
          `${gateId}: ${step.name}`
        ).toBeUndefined();
      }
    });

    it.skipIf(!BASH_RUNS_STEPS && !process.env.CI)(
      "fails the assert step on every result of its own shard matrix but success, and on any other value",
      () => {
        expect(BASH_RUNS_STEPS, PROBE_FAILED).toBe(true);
        const step = stepOf(gateId, "Assert every shard succeeded");
        expect(step.env.SHARDS_RESULT).toBe(`\${{ needs.${shardId}.result }}`);
        // The four results GitHub gives a job, then an empty value for any
        // other. Any non-zero exit fails a step, so only `success` may exit 0.
        for (const result of [
          "success",
          "failure",
          "cancelled",
          "skipped",
          "",
        ]) {
          const run = runGitHubStep(gateId, step, { SHARDS_RESULT: result });
          const label = `${gateId}: SHARDS_RESULT=${JSON.stringify(result)}`;
          expect(run.error, label).toBeUndefined();
          expect(run.signal, label).toBeNull();
          expect(run.status === 0, label).toBe(result === "success");
        }
      }
    );

    it("passes every checker call the shard job's own bound, in seconds", () => {
      const shards = jobs()[shardId];
      const bound = shards["timeout-minutes"] * 60;
      const calls = [...shards.steps, ...jobs()[gateId].steps].flatMap((s) =>
        [...String(s.run ?? "").matchAll(/--bound-seconds[= ](\d+)/g)].map(
          (m) => Number(m[1])
        )
      );
      expect(calls).toEqual([bound, bound]);
    });

    it("stamps the job's start first, and its shard line writes the files the gate reads", () => {
      const first = jobs()[shardId].steps[0];
      expect(first.name).toBe("Record job start time");
      expect(first.run).toContain("JOB_START_EPOCH=");
      expect(first.run).toContain("$GITHUB_ENV");
      expect(first["working-directory"]).toBe("${{ github.workspace }}");

      const line = stepOf(shardId, "Unit shard line");
      expect(line.if).toBe("always()");
      const words = String(line.run).trim().split(/\s+/);
      const at = words.findIndex((w) => w.endsWith("verify-unit-shards.mjs"));
      expect(at).toBeGreaterThan(-1);
      const { args, error } = parseArgs(words.slice(at + 1));
      expect(error).toBeNull();
      expect(args).toMatchObject({
        shardLine: true,
        lane,
        manifest: MANIFEST_FILE,
        report: REPORT_FILE,
        timing: TIMING_FILE,
        timeouts: TIMEOUTS_FILE,
        positional: [],
      });

      const test = stepOf(shardId, "Unit tests (this shard)");
      expect(test.env.VITEST_SHARD_MANIFEST).toBe(MANIFEST_FILE);
      expect(test.env.VITEST_TIMEOUT_RECORD).toBe(TIMEOUTS_FILE);
      expect(test.run).toContain(`--outputFile.json=${REPORT_FILE}`);
      // Naming any reporter drops vitest's defaults, and under GitHub Actions
      // those add github-actions, which puts a failing test's error on its
      // file and line in the pull request.
      const reporters = [
        ...String(test.run).matchAll(/--reporter[= ](\S+)/g),
      ].map((m) => m[1]);
      expect(reporters).toEqual(
        expect.arrayContaining(["default", "github-actions", "json"])
      );

      const upload = stepOf(
        shardId,
        "Upload the shard's manifest, report, timing and timeouts"
      );
      expect(upload.if).toBe("always()");
      expect(upload.with.name).toBe(`unit-${lane}-\${{ matrix.shard }}`);
      expect(
        upload.with.path
          .trim()
          .split("\n")
          .map((p) => p.trim())
      ).toEqual(
        [MANIFEST_FILE, REPORT_FILE, TIMING_FILE, TIMEOUTS_FILE].map(
          (f) => `frontend/${f}`
        )
      );
      expect(
        stepOf(gateId, "Download the shards' manifests and reports").with
          .pattern
      ).toBe(`unit-${lane}-*`);
    });

    it("on a push to main, writes the proposed durations where the upload reads them", () => {
      const onMain =
        "github.event_name == 'push' && github.ref == 'refs/heads/main'";
      const written = /^\$\{\{ \((.*)\) && '([^']+)' \|\| '' \}\}$/.exec(
        stepOf(gateId, "Prove every collected file ran exactly once").env
          .WRITE_DURATIONS
      );
      expect(written).not.toBeNull();
      expect(written[1]).toBe(onMain);
      const upload = stepOf(gateId, "Upload the proposed test durations");
      expect(upload.if).toBe(`success() && ${onMain}`);
      expect(upload.with.name).toBe(`test-durations-proposed-${lane}`);
      expect(upload.with.path).toBe(written[2]);
    });

    it("runs the gate's checker with this lane and the gate's shard count", () => {
      const gate = jobs()[gateId];
      const prove = stepOf(
        gateId,
        "Prove every collected file ran exactly once"
      );
      const array = /args=\(([^)]*)\)/.exec(prove.run);
      expect(array).not.toBeNull();
      const words = array[1]
        .trim()
        .split(/\s+/)
        .map((w) =>
          w === '"$EXPECTED_SHARDS"' ? gate.env.EXPECTED_SHARDS : w
        );
      const { args, error } = parseArgs(words);
      expect(error).toBeNull();
      expect(args).toMatchObject({
        shardLine: false,
        lane,
        expected: gate.env.EXPECTED_SHARDS,
        positional: [],
      });
      expect(prove.run).toContain(
        'node frontend/scripts/verify-unit-shards.mjs "${args[@]}" unit-artifacts'
      );
    });
  });

  it("checks cloud-control out at the one pin read for the run, in every job that checks it out", () => {
    const users = Object.entries(jobs()).filter(([, job]) =>
      (job.steps ?? []).some(
        (s) => s.with?.repository === "qontinui/qontinui-cloud-control"
      )
    );
    expect(users.map(([id]) => id)).toEqual(
      expect.arrayContaining(["composed-cloud-build", "unit-composed"])
    );
    for (const [id, job] of users) {
      expect([job.needs].flat(), id).toContain("cloud-control-pin");
      for (const s of job.steps.filter(
        (s) => s.with?.repository === "qontinui/qontinui-cloud-control"
      )) {
        expect(s.with.ref, `${id}: ${s.name}`).toBe(
          "${{ needs.cloud-control-pin.outputs.sha }}"
        );
      }
    }
    expect(jobs()["cloud-control-pin"].outputs.sha).toBe(
      "${{ steps.pin.outputs.sha }}"
    );
  });

  it("runs the composed build when the pin read failed, and reds it before any checkout", () => {
    const build = jobs()["composed-cloud-build"];
    expect(build.if).toBe("${{ !cancelled() }}");
    const names = build.steps.map((s) => s.name);
    const guard = names.indexOf("Require cloud-control's pin");
    expect(names[0]).toBe("Record job start time");
    expect(guard).toBe(1);
    expect(
      build.steps.findIndex((s) => s.uses?.startsWith("actions/checkout@"))
    ).toBeGreaterThan(guard);
    const step = build.steps[guard];
    expect(step.env).toEqual({
      PIN_RESULT: "${{ needs.cloud-control-pin.result }}",
    });
    expect(step.run).toContain('if [ "$PIN_RESULT" != "success" ]; then');
    expect(step.run).toContain(
      "::error title=Composed cloud build has no cloud-control commit::"
    );
    expect(step.run).toMatch(/\n\s*exit 1\n\s*fi\s*$/);
  });
});

describe("test-durations.mjs", () => {
  /** A durations run with captured output. */
  function durations(argv) {
    const out = [];
    const err = [];
    const code = durationsMain(argv, {
      out: (line) => out.push(line),
      err: (line) => err.push(line),
      cwd: dir,
    });
    return { code, out, err };
  }

  it("writes root-relative paths, sorted, summing a file across reports", () => {
    const root = realpathSync(dir);
    writeFileSync(
      join(dir, "r1.json"),
      JSON.stringify(
        report(["src/b.test.tsx", "src/a.test.ts"], { root, seconds: 5 })
      )
    );
    writeFileSync(
      join(dir, "r2.json"),
      JSON.stringify(report(["src/b.test.tsx"], { root, seconds: 2 }))
    );
    const { code, out } = durations([
      "--root",
      dir,
      "--out",
      "table.json",
      "r1.json",
      "r2.json",
    ]);
    expect(code).toBe(0);
    expect(out[0]).toMatch(/^test-durations: files=2 reports=2 /);
    const text = readFileSync(join(dir, "table.json"), "utf8");
    expect(text).toBe(
      `${JSON.stringify({ "src/a.test.ts": 4, "src/b.test.tsx": 2.5 }, null, 2)}\n`
    );
  });

  it("refuses a report whose files are outside the root", () => {
    writeFileSync(
      join(dir, "r.json"),
      JSON.stringify(report(["src/a.test.ts"], { root: "/elsewhere/frontend" }))
    );
    const { code, err } = durations([
      "--root",
      dir,
      "--out",
      "table.json",
      "r.json",
    ]);
    expect(code).toBe(2);
    expect(err.join("\n")).toContain("outside --root");
  });

  it("refuses a report that is not vitest's JSON", () => {
    writeFileSync(join(dir, "r.json"), "[]");
    const { code, err } = durations(["--out", "table.json", "r.json"]);
    expect(code).toBe(2);
    expect(err.join("\n")).toContain("not a JSON object");
  });

  it("filesDigest sorts before hashing, so the order a list arrives in does not matter", () => {
    expect(filesDigest(["b", "a"])).toBe(filesDigest(["a", "b"]));
    expect(filesDigest(["a", "b"])).not.toBe(filesDigest(["a", "b", "c"]));
  });
});
