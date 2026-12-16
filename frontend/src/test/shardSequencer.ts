/**
 * shardSequencer — how Frontend CI splits one lane's unit suite into
 * `--shard` jobs, and the order each shard runs its files in (plan
 * `2026-12-08-web-frontend-ci-unit-tests-outrun-their-job-bounds-on-a-loaded-runner-so-both-jobs-are-cancelled`,
 * D2 and Phase 1 step 1).
 *
 * vitest's own `shard()` slices equal file COUNTS by a hash of each path. On
 * this suite one file ran about 300 s on a loaded CI runner (run
 * 48131047426) and about 116 s in the local run `test-durations.json` was
 * seeded from, where the median file runs in under a second, so a count split
 * hands one shard an arbitrary share of the heavy files.
 * {@link assignShards} packs by DURATION instead: greedy longest-processing-
 * time over the committed `test-durations.json` (written by
 * `scripts/test-durations.mjs`), heaviest item first, each onto the lightest
 * shard. A file the table does not know weighs the table's median.
 *
 * **One group never splits.** The readiness reporter (`readinessReporter.ts`)
 * fails any run in which the arming test ran but a ready route's proof file
 * did not run in THAT SAME run (`readinessEvidence.ts`). So the arming test
 * and every `provenBy` file of `PRESENTATION_READY_ROUTES` — read from the
 * module the reporter reads, never copied — are one item, weighted by the sum
 * of their files ({@link readinessGroup}). A later run-level check that needs
 * files in one run joins {@link shardGroups}.
 *
 * **Order within a shard** ({@link orderFiles}): longest first, so the
 * heaviest file never starts last; or, under a non-empty
 * `VITEST_SHUFFLE_FILES_SEED`, a deterministic shuffle by that seed — the
 * randomized-order run that reads the order residue. vitest's own
 * `--sequence.shuffle.files` cannot be that run: its `resolveConfig` keeps a
 * configured sequencer (`sequence.sequencer ??= …`), so with this one wired
 * the flag does nothing.
 *
 * **What a run reports.** With `VITEST_SHARD_MANIFEST` set, a sharded run
 * writes {@link ShardManifest} there — one digest of the whole collected set
 * with its count, this shard's files and the order mode — which
 * `scripts/verify-unit-shards.mjs` checks against the shard's JSON report and
 * the other shards'.
 *
 * A run without `--shard` never calls `shard()`, so `npm test` and the
 * local-CI lane still run every file. Paths everywhere (the manifest, the
 * durations table, the checker) are vitest-root-relative and `/`-separated:
 * `src/` is not a common root, because the config also collects
 * `eslint-rules/`, `tests/`, `config/` and `scripts/`.
 *
 * The vitest config bundles this module, so it imports only Node, vitest,
 * relative modules and `scripts/test-durations.mjs` — no `@/` alias.
 */

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join, resolve } from "node:path";
import {
  BaseSequencer,
  type TestSpecification,
  type Vitest,
} from "vitest/node";
import {
  PRESENTATION_READY_ROUTES,
  type PresentationReadyRoute,
} from "../components/presentation/presentationReadiness";
import {
  DURATIONS_FILE,
  comparePaths,
  filesDigest,
  parseDurations,
  rootRelative,
} from "../../scripts/test-durations.mjs";

/** Seconds per vitest-root-relative test file. */
export type Durations = Readonly<Record<string, number>>;

/** Where a sharded run writes its {@link ShardManifest}, resolved against the working directory. */
export const SHARD_MANIFEST_ENV = "VITEST_SHARD_MANIFEST";

/** A non-empty value shuffles each shard's files with it; empty or unset means longest first. */
export const SHUFFLE_SEED_ENV = "VITEST_SHUFFLE_FILES_SEED";

/** The readiness test, whose run arms the same-run proof requirement. */
export const READINESS_ARMING_TEST =
  "src/components/presentation/presentationReadiness.test.ts";

/** What a sharded run writes to {@link SHARD_MANIFEST_ENV}. */
export interface ShardManifest {
  /** This shard's index, 1-based. */
  readonly shard: number;
  /** How many shards the run was split into. */
  readonly count: number;
  /** The run's absolute vitest root; every path here is relative to it. */
  readonly root: string;
  /** `filesDigest` of every file the run collected, before sharding. */
  readonly all_files_sha256: string;
  readonly all_files_count: number;
  /** This shard's files, sorted. */
  readonly assigned: readonly string[];
  /** `longest`, or `shuffle:<seed>`. */
  readonly order: string;
}

/** The median of the table's seconds; 1 for an empty table, so every file then weighs the same. */
export function medianSeconds(durations: Durations): number {
  const values = Object.values(durations).sort((a, b) => a - b);
  if (values.length === 0) return 1;
  const mid = Math.floor(values.length / 2);
  return values.length % 2 === 1
    ? (values[mid] ?? 1)
    : ((values[mid - 1] ?? 1) + (values[mid] ?? 1)) / 2;
}

/** Each file's weight: its seconds in the table, or the table's median when the table does not know it. */
export function fileWeights(
  files: Iterable<string>,
  durations: Durations
): Map<string, number> {
  const median = medianSeconds(durations);
  const weights = new Map<string, number>();
  for (const file of files) {
    const known = Object.hasOwn(durations, file) ? durations[file] : undefined;
    weights.set(file, known ?? median);
  }
  return weights;
}

/**
 * The units {@link assignShards} places: each group's members present in
 * `files` as one unit (groups that share a file merge into one), and every
 * other file alone. Each unit's files are sorted.
 */
function assignmentUnits(
  files: readonly string[],
  groups: readonly (readonly string[])[]
): string[][] {
  const present = new Set(files);
  const unitOf = new Map<string, number>();
  const units: Set<string>[] = [];
  for (const group of groups) {
    const merged = new Set(group.filter((file) => present.has(file)));
    if (merged.size === 0) continue;
    for (const file of [...merged]) {
      const earlier = unitOf.get(file);
      if (earlier === undefined) continue;
      for (const member of units[earlier] ?? []) merged.add(member);
      units[earlier] = new Set();
    }
    for (const file of merged) unitOf.set(file, units.length);
    units.push(merged);
  }
  const out = units
    .filter((unit) => unit.size > 0)
    .map((unit) => [...unit].sort(comparePaths));
  for (const file of files) if (!unitOf.has(file)) out.push([file]);
  return out;
}

/**
 * Split `files` into `count` disjoint, sorted lists whose union is `files`:
 * greedy longest-processing-time, heaviest unit first, each onto the lightest
 * shard (the lowest index among equally light ones). Units of equal weight go
 * in path order, so the result depends on the inputs alone, never on their
 * order. Every group in `groups` (its members present in `files`) is one unit,
 * weighted by the sum of its files, and so lands whole in one shard.
 */
export function assignShards(
  files: readonly string[],
  durations: Durations,
  groups: readonly (readonly string[])[],
  count: number
): string[][] {
  if (!Number.isInteger(count) || count < 1) {
    throw new RangeError(
      `shard count must be a positive integer, got ${count}`
    );
  }
  const all = [...new Set(files)].sort(comparePaths);
  const weights = fileWeights(all, durations);
  const units = assignmentUnits(all, groups).map((unit) => ({
    files: unit,
    first: unit[0] ?? "",
    weight: unit.reduce((sum, file) => sum + (weights.get(file) ?? 0), 0),
  }));
  units.sort((a, b) => b.weight - a.weight || comparePaths(a.first, b.first));

  const shards: string[][] = Array.from({ length: count }, () => []);
  const loads: number[] = Array.from({ length: count }, () => 0);
  for (const unit of units) {
    let lightest = 0;
    for (let i = 1; i < count; i++) {
      if ((loads[i] ?? 0) < (loads[lightest] ?? 0)) lightest = i;
    }
    shards[lightest]?.push(...unit.files);
    loads[lightest] = (loads[lightest] ?? 0) + unit.weight;
  }
  return shards.map((shard) => shard.sort(comparePaths));
}

/**
 * The order to run `files` in. With no seed (or an empty one): longest first
 * by the table, a file it does not know weighing its median, equal weights in
 * path order. With a seed: a deterministic shuffle — the files sorted by the
 * sha256 of the seed and the path, so the same seed gives the same
 * permutation whatever the input order, and another seed another one.
 */
export function orderFiles(
  files: readonly string[],
  durations: Durations,
  seed?: string
): string[] {
  if (seed !== undefined && seed !== "") {
    const keys = new Map(
      files.map((file) => [
        file,
        createHash("sha256").update(`${seed}\n${file}`).digest("hex"),
      ])
    );
    return [...files].sort(
      (a, b) =>
        comparePaths(keys.get(a) ?? "", keys.get(b) ?? "") || comparePaths(a, b)
    );
  }
  const weights = fileWeights(files, durations);
  return [...files].sort(
    (a, b) =>
      (weights.get(b) ?? 0) - (weights.get(a) ?? 0) || comparePaths(a, b)
  );
}

/** The arming test and every ready route's proof file, vitest-root-relative: one unit that never splits. */
export function readinessGroup(
  routes: readonly PresentationReadyRoute[] = PRESENTATION_READY_ROUTES
): string[] {
  return [READINESS_ARMING_TEST, ...routes.map((r) => `src/${r.provenBy}`)];
}

/** Every set of files that must run in one vitest run. */
export function shardGroups(): string[][] {
  return [readinessGroup()];
}

const SEED_PATTERN = /^[A-Za-z0-9._-]{1,64}$/;

/**
 * The shuffle seed from `env`, or `undefined` when it is unset or empty.
 * Throws on a seed the manifest's and the checker's `order=shuffle:<seed>`
 * field could not carry as one token.
 */
export function shuffleSeed(env: NodeJS.ProcessEnv): string | undefined {
  const seed = env[SHUFFLE_SEED_ENV];
  if (seed === undefined || seed === "") return undefined;
  if (!SEED_PATTERN.test(seed)) {
    throw new Error(
      `${SHUFFLE_SEED_ENV}=${JSON.stringify(seed)}: a seed is 1-64 of A-Z a-z 0-9 . _ - so that order=shuffle:<seed> stays one token`
    );
  }
  return seed;
}

/** The committed durations table at `root`. Throws, naming the file, when it is absent or malformed. */
export function readDurations(root: string): Durations {
  const path = join(root, DURATIONS_FILE);
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    throw new Error(
      `shard sequencer: cannot read ${path} (${error instanceof Error ? error.message : String(error)}). It weighs every file the shards are packed by; regenerate it with scripts/test-durations.mjs.`
    );
  }
  try {
    return parseDurations(text);
  } catch (error) {
    throw new Error(
      `shard sequencer: ${path} is not a durations table: ${error instanceof Error ? error.message : String(error)}`
    );
  }
}

/**
 * `files` keyed by their vitest-root-relative path, ONE spec per path. A
 * second spec for a path (a vitest project, or a second pool such as
 * typecheck, running the same file again) is refused rather than packed:
 * scripts/verify-unit-shards.mjs counts executed files by path, so a path run
 * twice reads there as `executed_mismatch`. Teach both to key on the project
 * before adding one; this config defines none.
 */
function specByPath(
  root: string,
  files: readonly TestSpecification[]
): Map<string, TestSpecification> {
  const byPath = new Map<string, TestSpecification>();
  for (const spec of files) {
    const path = rootRelative(root, spec.moduleId);
    if (byPath.has(path)) {
      throw new Error(
        `shard sequencer: ${path} has more than one test specification (a vitest project or a second pool runs it again). This sequencer packs one per path, and scripts/verify-unit-shards.mjs reads a path executed twice as executed_mismatch: teach both to key on the project first.`
      );
    }
    byPath.set(path, spec);
  }
  return byPath;
}

/** The specs of `paths`, in that order. */
function specsOf(
  paths: readonly string[],
  specs: ReadonlyMap<string, TestSpecification>
): TestSpecification[] {
  return paths.flatMap((path) => {
    const spec = specs.get(path);
    return spec === undefined ? [] : [spec];
  });
}

/** The vitest sequencer: {@link assignShards} for `shard()`, {@link orderFiles} for `sort()`. */
export class ShardSequencer extends BaseSequencer {
  private readonly env: NodeJS.ProcessEnv;

  /** `env` is a seam for tests; vitest constructs it with the context alone. */
  constructor(ctx: Vitest, env: NodeJS.ProcessEnv = process.env) {
    super(ctx);
    this.env = env;
  }

  override async shard(
    files: TestSpecification[]
  ): Promise<TestSpecification[]> {
    const { root, shard } = this.ctx.config;
    // vitest calls shard() only under `--shard`, which sets this.
    if (shard === undefined) return files;
    const seed = shuffleSeed(this.env);
    const specs = specByPath(root, files);
    const all = [...specs.keys()].sort(comparePaths);
    const assigned =
      assignShards(all, readDurations(root), shardGroups(), shard.count)[
        shard.index - 1
      ] ?? [];

    const manifestPath = this.env[SHARD_MANIFEST_ENV];
    if (manifestPath !== undefined && manifestPath !== "") {
      const manifest: ShardManifest = {
        shard: shard.index,
        count: shard.count,
        root,
        all_files_sha256: filesDigest(all),
        all_files_count: all.length,
        assigned,
        order: seed === undefined ? "longest" : `shuffle:${seed}`,
      };
      const target = resolve(manifestPath);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, `${JSON.stringify(manifest, null, 2)}\n`);
    }
    return specsOf(assigned, specs);
  }

  override async sort(
    files: TestSpecification[]
  ): Promise<TestSpecification[]> {
    const seed = shuffleSeed(this.env);
    // Unsharded with no seed — a developer's `npm test` — keeps vitest's own
    // order: failed first, then longest first, from its result cache. A CI
    // shard has no cache, and there vitest would run unknown files first
    // and then by byte size, so a shard orders longest first itself. (The
    // vet's recommendation for this plan.)
    if (seed === undefined && this.ctx.config.shard === undefined) {
      return super.sort(files);
    }
    const { root } = this.ctx.config;
    const specs = specByPath(root, files);
    const order = orderFiles(
      [...specs.keys()],
      seed === undefined ? readDurations(root) : {},
      seed
    );
    return specsOf(order, specs);
  }
}
