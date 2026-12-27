/**
 * The shard sequencer (plan
 * `2026-12-08-web-frontend-ci-unit-tests-outrun-their-job-bounds-on-a-loaded-runner-so-both-jobs-are-cancelled`,
 * Phase 1 step 5; `shardSequencer.ts`): shards that partition the collected
 * files, deterministically; the readiness group whole in one shard at every
 * count; an unknown file weighed at the median; balance on the committed
 * durations; the two orders; and what a sharded run writes.
 *
 * Generated cases derive from {@link GENERATOR_SEED}, which is committed, so a
 * failure reproduces. vitest's own objects are faked down to what the
 * sequencer reads, its base class included: `vitest/node` loads vite, whose
 * esbuild refuses to start under jsdom ("new TextEncoder().encode("")
 * instanceof Uint8Array" is false there), and `setup.ts` needs jsdom. The real
 * base class and the real wiring are exercised by every sharded run, whose
 * manifests `scripts/verify-unit-shards.mjs` checks.
 */

import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  BaseSequencer,
  type TestSpecification,
  type Vitest,
} from "vitest/node";
import { PRESENTATION_READY_ROUTES } from "@/components/presentation/presentationReadiness";
import { filesDigest, parseDurations } from "../../scripts/test-durations.mjs";
import {
  READINESS_ARMING_TEST,
  SHARD_MANIFEST_ENV,
  SHUFFLE_SEED_ENV,
  ShardSequencer,
  assignShards,
  fileWeights,
  medianSeconds,
  orderFiles,
  readinessGroup,
  shardGroups,
  type Durations,
} from "./shardSequencer";

vi.mock("vitest/node", () => ({
  /** `BaseSequencer` down to its shape: the context, and a `sort` to defer to. */
  BaseSequencer: class {
    protected readonly ctx: unknown;
    constructor(ctx: unknown) {
      this.ctx = ctx;
    }
    async shard(files: unknown[]): Promise<unknown[]> {
      return files;
    }
    async sort(files: unknown[]): Promise<unknown[]> {
      return files;
    }
  },
}));

/** The vitest root (`frontend/`), resolved from this file. */
const ROOT = join(__dirname, "..", "..");

/** The committed durations table the CI shards are packed by. */
const SEEDED: Durations = parseDurations(
  readFileSync(join(ROOT, "test-durations.json"), "utf8")
);

/** Every file the table knows, plus the readiness group: a proof newer than the table weighs the median. */
const SEEDED_FILES = [
  ...new Set([...Object.keys(SEEDED), ...readinessGroup()]),
];

/** The committed seed every generated case derives from. */
const GENERATOR_SEED = 20_261_208;

/** mulberry32: a small deterministic generator over [0, 1). */
function generator(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

interface GeneratedCase {
  readonly files: string[];
  readonly durations: Record<string, number>;
  readonly groups: string[][];
  readonly count: number;
}

/**
 * `n` cases from {@link GENERATOR_SEED}: up to 80 files (a repeat now and
 * then), most of them in the table with a heavy tail, a stale table row, up
 * to three groups that may overlap or name an absent file, and 1-8 shards.
 */
function generatedCases(n: number): GeneratedCase[] {
  const random = generator(GENERATOR_SEED);
  const between = (lo: number, hi: number) =>
    lo + Math.floor(random() * (hi - lo + 1));
  const cases: GeneratedCase[] = [];
  for (let c = 0; c < n; c++) {
    const fileCount = between(1, 80);
    const files = Array.from(
      { length: fileCount },
      (_, i) => `src/case${c}/f${between(0, 999)}-${i}.test.ts`
    );
    const durations: Record<string, number> = {};
    for (const file of files) {
      if (random() < 0.8) {
        durations[file] = random() < 0.05 ? random() * 300 : random() * 5;
      }
    }
    if (random() < 0.3) durations["src/deleted.test.ts"] = random() * 10;
    const pick = () =>
      random() < 0.9
        ? (files[between(0, fileCount - 1)] ?? "")
        : `src/absent-${between(0, 9)}.test.ts`;
    const groups = Array.from({ length: between(0, 3) }, () =>
      Array.from({ length: between(1, 5) }, pick)
    );
    if (random() < 0.2) files.push(files[0] ?? "");
    cases.push({ files, durations, groups, count: between(1, 8) });
  }
  return cases;
}

/** The sum of `files`' weights. */
function load(files: readonly string[], weights: Map<string, number>): number {
  return files.reduce((sum, file) => sum + (weights.get(file) ?? 0), 0);
}

describe("assignShards", () => {
  it("partitions every generated case: count lists, pairwise disjoint, sorted, whose union is the files", () => {
    for (const { files, durations, groups, count } of generatedCases(300)) {
      const shards = assignShards(files, durations, groups, count);
      expect(shards).toHaveLength(count);
      const assigned = shards.flat();
      expect(new Set(assigned).size).toBe(assigned.length);
      expect([...assigned].sort()).toEqual([...new Set(files)].sort());
      for (const shard of shards) expect(shard).toEqual([...shard].sort());
    }
  });

  it("keeps every group's present files in one shard, in every generated case", () => {
    for (const { files, durations, groups, count } of generatedCases(300)) {
      const shards = assignShards(files, durations, groups, count);
      for (const group of groups) {
        const holders = new Set(
          group
            .filter((file) => files.includes(file))
            .map((file) => shards.findIndex((shard) => shard.includes(file)))
        );
        expect(holders.size).toBeLessThanOrEqual(1);
      }
    }
  });

  it("is deterministic: the same inputs, in any order, give the same shards", () => {
    for (const { files, durations, groups, count } of generatedCases(100)) {
      const once = assignShards(files, durations, groups, count);
      expect(assignShards(files, durations, groups, count)).toEqual(once);
      expect(
        assignShards(
          [...files].reverse(),
          durations,
          [...groups].reverse().map((group) => [...group].reverse()),
          count
        )
      ).toEqual(once);
    }
  });

  it("weighs a file the table does not know at the median of the known durations", () => {
    const durations = { "a.ts": 1, "b.ts": 2, "c.ts": 4, "d.ts": 100 };
    expect(medianSeconds(durations)).toBe(3);
    expect(medianSeconds({ "a.ts": 1, "b.ts": 5, "c.ts": 100 })).toBe(5);
    expect(medianSeconds({})).toBe(1);
    expect(fileWeights(["x.ts", "c.ts"], durations)).toEqual(
      new Map([
        ["x.ts", 3],
        ["c.ts", 4],
      ])
    );
    // At 3, x sits between c (4) and b (2): not 0, not the mean (26.75).
    expect(
      orderFiles(["a.ts", "b.ts", "c.ts", "d.ts", "x.ts"], durations)
    ).toEqual(["d.ts", "c.ts", "x.ts", "b.ts", "a.ts"]);
    // Packed: a=10, b=6, then x at the median 4 joins b, so c and d split.
    expect(
      assignShards(
        ["a.ts", "b.ts", "c.ts", "d.ts", "x.ts"],
        { "a.ts": 10, "b.ts": 6, "c.ts": 2, "d.ts": 2 },
        [],
        2
      )
    ).toEqual([
      ["a.ts", "c.ts"],
      ["b.ts", "d.ts", "x.ts"],
    ]);
  });

  it("refuses a shard count that is not a positive integer", () => {
    expect(() => assignShards(["a.ts"], {}, [], 0)).toThrow(RangeError);
    expect(() => assignShards(["a.ts"], {}, [], 1.5)).toThrow(RangeError);
  });

  // 6 is the count both Frontend CI lanes pack at (frontend-ci.yml's
  // `unit-oss` and `unit-composed` matrices); 4 is the count they packed at
  // before the plan's Phase 3 re-size.
  it.each([4, 6])(
    "balances the committed durations at %i shards: the heaviest shard is at most 1.25 x the mean, or is the single heaviest unit",
    (count) => {
      const groups = shardGroups();
      const weights = fileWeights(SEEDED_FILES, SEEDED);
      const loads = assignShards(SEEDED_FILES, SEEDED, groups, count).map(
        (shard) => load(shard, weights)
      );
      const heaviest = Math.max(...loads);
      const mean = loads.reduce((sum, l) => sum + l, 0) / loads.length;
      const grouped = new Set(groups.flat());
      const heaviestUnit = Math.max(
        ...groups.map((group) =>
          load(
            [...group].filter((file) => SEEDED_FILES.includes(file)).sort(),
            weights
          )
        ),
        ...SEEDED_FILES.filter((file) => !grouped.has(file)).map(
          (file) => weights.get(file) ?? 0
        )
      );
      expect(
        heaviest <= 1.25 * mean || heaviest === heaviestUnit,
        `shard loads ${loads.map((l) => l.toFixed(1)).join(", ")} s; mean ${mean.toFixed(1)} s; heaviest unit ${heaviestUnit.toFixed(1)} s`
      ).toBe(true);
    }
  );
});

describe("the readiness group", () => {
  it("is the arming test and every ready route's proof, src/-relative, and every file exists", () => {
    expect(readinessGroup()).toEqual([
      READINESS_ARMING_TEST,
      ...PRESENTATION_READY_ROUTES.map((route) => `src/${route.provenBy}`),
    ]);
    expect(shardGroups()).toContainEqual(readinessGroup());
    for (const file of readinessGroup()) {
      expect(existsSync(join(ROOT, file)), file).toBe(true);
    }
  });

  it.each([1, 2, 3, 4, 5, 6, 7, 8])(
    "lands whole in one shard at %i shard(s) over the committed durations",
    (count) => {
      const group = readinessGroup();
      const shards = assignShards(SEEDED_FILES, SEEDED, shardGroups(), count);
      const holding = shards
        .map((shard, index) => ({
          index,
          members: group.filter((file) => shard.includes(file)).length,
        }))
        .filter(({ members }) => members > 0);
      expect(holding).toHaveLength(1);
      expect(holding[0]?.members).toBe(group.length);
    }
  );
});

describe("orderFiles", () => {
  it("with no seed runs longest first, equal weights in path order, whatever the input order", () => {
    const weights = fileWeights(SEEDED_FILES, SEEDED);
    const order = orderFiles(SEEDED_FILES, SEEDED);
    for (let i = 1; i < order.length; i++) {
      const before = order[i - 1] ?? "";
      const after = order[i] ?? "";
      const [wb, wa] = [weights.get(before) ?? 0, weights.get(after) ?? 0];
      expect(
        wb > wa || (wb === wa && before < after),
        `${before} then ${after}`
      ).toBe(true);
    }
    expect(orderFiles([...SEEDED_FILES].reverse(), SEEDED)).toEqual(order);
    expect(orderFiles(SEEDED_FILES, SEEDED, "")).toEqual(order);
    expect(
      orderFiles(["b.ts", "a.ts", "c.ts"], { "a.ts": 1, "b.ts": 1, "c.ts": 3 })
    ).toEqual(["c.ts", "a.ts", "b.ts"]);
  });

  it("with a seed returns a permutation of its input, the same one for the same seed", () => {
    const shuffled = orderFiles(SEEDED_FILES, SEEDED, "1");
    expect([...shuffled].sort()).toEqual([...SEEDED_FILES].sort());
    expect(orderFiles([...SEEDED_FILES].reverse(), SEEDED, "1")).toEqual(
      shuffled
    );
    expect(orderFiles(SEEDED_FILES, {}, "1")).toEqual(shuffled);
    expect(shuffled).not.toEqual(orderFiles(SEEDED_FILES, SEEDED));
  });

  it("with two different seeds returns two different permutations over the committed durations", () => {
    expect(orderFiles(SEEDED_FILES, SEEDED, "1")).not.toEqual(
      orderFiles(SEEDED_FILES, SEEDED, "2")
    );
  });
});

describe("ShardSequencer", () => {
  const FILES = [
    "eslint-rules/rule.test.mjs",
    "scripts/tool.test.mjs",
    "src/a.test.ts",
    "src/b.test.tsx",
    "src/c.test.ts",
    ...readinessGroup(),
  ];
  const DURATIONS: Durations = {
    "eslint-rules/rule.test.mjs": 1,
    "scripts/tool.test.mjs": 2,
    "src/a.test.ts": 30,
    "src/b.test.tsx": 20,
    "src/c.test.ts": 10,
  };
  let root = "";

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "shard-sequencer-"));
    writeFileSync(join(root, "test-durations.json"), JSON.stringify(DURATIONS));
  });

  afterEach(() => {
    vi.restoreAllMocks();
    rmSync(root, { recursive: true, force: true });
  });

  /** A vitest context down to what the sequencer reads. */
  const vitest = (shard?: { index: number; count: number }) =>
    ({ config: { root, shard } }) as unknown as Vitest;

  /** The collected specs, in glob order (not sorted). */
  const specs = () =>
    [...FILES]
      .reverse()
      .map(
        (file) =>
          ({ moduleId: `${root}/${file}` }) as unknown as TestSpecification
      );

  const pathsOf = (list: readonly TestSpecification[]) =>
    list.map((spec) => spec.moduleId.slice(root.length + 1));

  it("shard() returns this shard's files and writes the manifest", async () => {
    const manifestPath = join(root, "out", "unit-manifest.json");
    const sequencer = new ShardSequencer(vitest({ index: 2, count: 3 }), {
      [SHARD_MANIFEST_ENV]: manifestPath,
    });
    const all = [...FILES].sort();
    const expected = assignShards(all, DURATIONS, shardGroups(), 3)[1];

    expect(pathsOf(await sequencer.shard(specs()))).toEqual(expected);
    const manifest: unknown = JSON.parse(readFileSync(manifestPath, "utf8"));
    expect(Object.keys(manifest as object)).toEqual([
      "shard",
      "count",
      "root",
      "all_files_sha256",
      "all_files_count",
      "assigned",
      "order",
    ]);
    expect(manifest).toEqual({
      shard: 2,
      count: 3,
      root,
      all_files_sha256: filesDigest(all),
      all_files_count: all.length,
      assigned: expected,
      order: "longest",
    });
  });

  it("shard() records a seeded run's order as shuffle:<seed>, and writes nothing without VITEST_SHARD_MANIFEST", async () => {
    const manifestPath = join(root, "unit-manifest.json");
    await new ShardSequencer(vitest({ index: 1, count: 2 }), {
      [SHARD_MANIFEST_ENV]: manifestPath,
      [SHUFFLE_SEED_ENV]: "7",
    }).shard(specs());
    expect(JSON.parse(readFileSync(manifestPath, "utf8"))).toMatchObject({
      order: "shuffle:7",
    });

    rmSync(manifestPath);
    await new ShardSequencer(vitest({ index: 1, count: 2 }), {
      [SHARD_MANIFEST_ENV]: "",
    }).shard(specs());
    expect(existsSync(manifestPath)).toBe(false);
  });

  it("shard() refuses to pack without the durations table, naming it", async () => {
    rmSync(join(root, "test-durations.json"));
    await expect(
      new ShardSequencer(vitest({ index: 1, count: 2 }), {}).shard(specs())
    ).rejects.toThrow("test-durations.json");
  });

  it("sort() runs a shard longest first, and shuffled under a seed", async () => {
    const sharded = vitest({ index: 1, count: 2 });
    expect(
      pathsOf(await new ShardSequencer(sharded, {}).sort(specs()))
    ).toEqual(orderFiles(FILES, DURATIONS));
    expect(
      pathsOf(
        await new ShardSequencer(sharded, { [SHUFFLE_SEED_ENV]: "7" }).sort(
          specs()
        )
      )
    ).toEqual(orderFiles(FILES, {}, "7"));
    expect(
      pathsOf(
        await new ShardSequencer(vitest(), { [SHUFFLE_SEED_ENV]: "7" }).sort(
          specs()
        )
      )
    ).toEqual(orderFiles(FILES, {}, "7"));
  });

  it("sort() leaves an unsharded run with no seed to vitest's own order", async () => {
    const own = vi.spyOn(BaseSequencer.prototype, "sort").mockResolvedValue([]);
    const sequencer = new ShardSequencer(vitest(), { [SHUFFLE_SEED_ENV]: "" });
    const files = specs();
    await sequencer.sort(files);
    expect(own).toHaveBeenCalledOnce();
    expect(own).toHaveBeenCalledWith(files);
  });

  it("shard() and sort() refuse a path that carries two specs, naming the path and the checker", async () => {
    const twice = [
      ...specs(),
      { moduleId: `${root}/${FILES[0]}` } as unknown as TestSpecification,
    ];
    await expect(
      new ShardSequencer(vitest({ index: 1, count: 2 }), {}).shard(twice)
    ).rejects.toThrow(/verify-unit-shards\.mjs/);
    await expect(
      new ShardSequencer(vitest({ index: 1, count: 2 }), {}).sort(twice)
    ).rejects.toThrow(FILES[0]);
  });

  it("sort() refuses a seed that would not stay one token", async () => {
    await expect(
      new ShardSequencer(vitest({ index: 1, count: 2 }), {
        [SHUFFLE_SEED_ENV]: "two words",
      }).sort(specs())
    ).rejects.toThrow(SHUFFLE_SEED_ENV);
  });
});
