// The shard checker behind Frontend CI's one unit verdict per lane (plan
// 2026-12-08-web-frontend-ci-unit-tests-outrun-their-job-bounds-on-a-loaded-runner-so-both-jobs-are-cancelled,
// Phase 1 steps 4 and 5): one case per verdict, each built from small fixture
// manifests and reports laid out the way download-artifact lays them out, then
// the order the verdicts are checked in, the per-shard line, the proposed
// durations, and the command line's exit codes. Also the durations script the
// checker shares its path basis and digest with.
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { filesDigest, main as durationsMain } from "./test-durations.mjs";
import {
  formatLaneLine,
  main,
  shardLine,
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

/**
 * Write shard `k`'s artifact as download-artifact lays it out, one directory
 * per artifact. `null` leaves a file out; a string is written as it is.
 */
function writeShard(
  k,
  {
    manifest: m = manifest(k, SPLIT[k - 1]),
    report: r = report(SPLIT[k - 1]),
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

/** Run `main` with captured output. */
function run(argv) {
  const out = [];
  const err = [];
  const code = main(argv, {
    out: (line) => out.push(line),
    err: (line) => err.push(line),
    cwd: dir,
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
      "unit-lane: verdict=ok lane=oss shards=2 order=longest files=4 tests=8 max_shard_seconds=90.0 bound_seconds=1200 headroom_pct=93 exit=0"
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

  it("warns above 70% of the bound", () => {
    writeShard(1);
    writeShard(2, { report: report(SPLIT[1], { seconds: 900 }) });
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
      /^::warning title=Unit tests \(composed\) soft budget::.*900\.0 s, 75%25 of the 1200 s/
    );
    expect(out.at(-1)).toContain(
      "max_shard_seconds=900.0 bound_seconds=1200 headroom_pct=25 exit=0"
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
      "unit-lane: verdict=unreadable lane=lint shards=0 order=unknown files=unknown tests=unknown max_shard_seconds=unknown bound_seconds=1200 headroom_pct=unknown exit=2"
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
  it("prints the shard's own figures", () => {
    const shardDir = writeShard(2, {
      report: report(SPLIT[1], { seconds: 90, passed: 3, failed: 1 }),
    });
    expect(
      shardLine({
        lane: "oss",
        manifestPath: join(shardDir, "unit-manifest.json"),
        reportPath: join(shardDir, "unit-report.json"),
        boundSeconds: 1200,
      })
    ).toBe(
      "unit-shard: lane=oss shard=2/2 order=longest files=2 tests=4 seconds=90.0 bound_seconds=1200"
    );
  });

  it("names an absent report, keeping what the manifest says", () => {
    const shardDir = writeShard(1, { report: null });
    const reportPath = join(shardDir, "unit-report.json");
    expect(
      shardLine({
        lane: "composed",
        manifestPath: join(shardDir, "unit-manifest.json"),
        reportPath,
        boundSeconds: 1200,
      })
    ).toBe(
      `unit-shard: lane=composed shard=1/2 order=longest files=unknown tests=unknown seconds=unknown bound_seconds=1200 verdict=unreadable input=${reportPath} reason=absent`
    );
  });

  it("names an unparseable manifest", () => {
    const shardDir = writeShard(1, { manifest: "nope" });
    const manifestPath = join(shardDir, "unit-manifest.json");
    const line = shardLine({
      lane: "oss",
      manifestPath,
      reportPath: join(shardDir, "unit-report.json"),
      boundSeconds: 1200,
    });
    expect(line).toMatch(
      new RegExp(
        `^unit-shard: lane=oss shard=unknown order=unknown .* verdict=unreadable input=${manifestPath.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} reason=unparseable detail=`
      )
    );
  });

  it("prints exactly one line and exits 0, whatever its inputs", () => {
    const shardDir = writeShard(1, { report: null });
    const { code, out } = run([
      "--shard-line",
      "--lane",
      "oss",
      "--manifest",
      join(shardDir, "unit-manifest.json"),
      "--report",
      join(shardDir, "unit-report.json"),
      "--bound-seconds",
      "1200",
    ]);
    expect(code).toBe(0);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatch(
      /^unit-shard: lane=oss shard=1\/2 .* verdict=unreadable /
    );

    const usage = run([
      "--shard-line",
      "--lane",
      "oss",
      "--bound-seconds",
      "1200",
    ]);
    expect(usage.code).toBe(0);
    expect(usage.out).toEqual([
      'unit-shard: lane=oss shard=unknown order=unknown files=unknown tests=unknown seconds=unknown bound_seconds=1200 verdict=unreadable input=arguments reason=usage detail="--manifest is required"',
    ]);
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
