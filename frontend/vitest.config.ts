import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import fs from "fs";
import os from "os";
import path from "path";
import { isCi, testTimeouts } from "./src/test/ciTimeouts";
import { presentationReadiness } from "./src/test/readinessReporter";
import { ShardSequencer } from "./src/test/shardSequencer";
import { timeoutRecord } from "./src/test/timeoutReporter";

// Mirror of the switch in `next.config.mjs`: the optional
// `@qontinui/cloud-control` overlay is present (composed cloud build) or it is
// not (OSS-only), and the absent case resolves the specifier to a local no-op
// so the boot module's static import works in both shapes. Vitest has its own
// resolver, so the fallback has to be declared here too or every OSS run dies
// on an unresolved import. See docs/composed-cloud-build.md.
const cloudControlPresent = fs.existsSync(
  path.resolve(__dirname, "node_modules/@qontinui/cloud-control/package.json")
);

// Mirror of `next.config.mjs`'s `@cloud` build-time route alias. Vitest has
// its own resolver, so the mapping has to be declared here too — without it
// `src/cloud-absent/cloud-route-shims.test.ts` (and any test that imports a
// mounted route) dies on an unresolved specifier. Present -> the linked
// package's sources; absent -> the `cloud-absent/` mirror.
const cloudAliasTarget = path.resolve(
  __dirname,
  cloudControlPresent
    ? "./node_modules/@qontinui/cloud-control/frontend/src"
    : "./src/cloud-absent"
);

// A test's and a hook's limit: 60 s under CI, 20 s locally (ciTimeouts.ts).
const { testMs } = testTimeouts(process.env);
if (isCi(process.env)) {
  // Names the limit that governed the run in each CI shard's log. On stderr,
  // so it cannot corrupt a report written to stdout.
  process.stderr.write(
    `[vitest.config] CI timeouts: test=${testMs}ms hook=${testMs}ms\n`
  );
}

// How many test workers one run starts. Vitest's own default for a single run
// is one per CPU (less one): 127 on the 128-CPU machines where several sessions
// run this suite at once, beside the terminal windows that need the same CPUs.
// Measured 2027-01-02 on such a machine at a load of 90 to 150, whole suite
// (22,742 tests), one run each:
//
//      8 workers  396 s   5.4 GiB       32 workers  118 s  10.1 GiB
//     16 workers  232 s   5.8 GiB      127 workers  153 s  19.6 GiB,
//     24 workers  156 s   9.5 GiB                   one test timed out
//
// So: half the CPUs, at most 32. Under 16 CPUs vitest's default stands.
// VITEST_MAX_WORKERS and `--maxWorkers` win over this. The GitHub jobs of this
// repo set the first; the two test steps of .qontinui/ci.toml, which can run on
// the same machines, set neither and get this limit.
const cpus = os.availableParallelism();
const maxWorkers = cpus >= 16 ? Math.min(32, Math.floor(cpus / 2)) : undefined;

export default defineConfig({
  // `presentationReadiness()` arms the end-of-run step that fails a run which
  // executes the readiness test without proving every presentation-ready
  // route (src/test/readinessEvidence.ts). It adds its reporter after the
  // command line's are resolved, so `--reporter` cannot drop it.
  // `timeoutRecord()` adds, the same way, the reporter that counts the tests
  // and hooks lost to their time limit (src/test/timeoutReporter.ts).
  plugins: [react(), presentationReadiness(), timeoutRecord()],
  // Vitest 4.x bundles rolldown-vite internally; its transformer is oxc, not esbuild.
  // @vitejs/plugin-react 4.x only wires JSX into esbuild, so .tsx files fail to parse
  // under vitest without this explicit oxc JSX config.
  oxc: {
    jsx: {
      runtime: "automatic",
      importSource: "react",
    },
  },
  test: {
    globals: true,
    environment: "jsdom",
    maxWorkers,
    // Heavy component test files (e.g. workflow-canvas/auto-layout, nodes) do the
    // same work but wall-clock-slower under parallel CPU contention, so vitest's
    // 5s DEFAULT testTimeout flakes them on full-suite runs while they pass in
    // isolation. 20s absorbs that locally. A loaded CI host is slower still,
    // and picks its victim by load, not by the test, so CI's limit is 60s for
    // every test that sets none of its own, rather than a longer one per
    // victim. A real hang still fails.
    testTimeout: testMs,
    hookTimeout: testMs,
    setupFiles: ["./src/test/setup.ts"],
    include: [
      "src/**/*.{test,spec}.{ts,tsx}",
      "eslint-rules/**/*.{test,spec}.{js,mjs}",
      // Pure, dependency-free helpers under tests/e2e may carry vitest unit
      // tests (e.g. the style-gate snapshot normalizer). The Playwright SPECS
      // (*.spec.ts) stay excluded below — only `*.test.ts` here is collected.
      "tests/e2e/**/*.test.ts",
      // Same reason for the Spec CI harness: its waiver matchers decide what
      // the gate lets through for every other PR, so they carry unit tests.
      // Only `*.test.ts` is collected; the harness scripts themselves are
      // run by the Spec CI workflow, not by vitest.
      "tests/spec-ci/**/*.test.ts",
      // The pure decision next.config.mjs imports for its proxy rewrites.
      "config/**/*.test.mjs",
      // The coverage producer's scratch-dir helper (scripts/export-test-coverage.mjs).
      "scripts/*.test.mjs",
    ],
    // Exclude the Playwright e2e SPECS (they import @playwright/test and run
    // under `playwright test`, not vitest) but NOT the `*.test.ts` unit tests
    // included above.
    exclude: ["node_modules", "tests/e2e/**/*.spec.ts"],
    // Frontend CI runs each lane's suite as `--shard` jobs. This sequencer
    // packs the shards by the durations in test-durations.json rather than by
    // file count, keeps the readiness test and its proofs in one shard, and
    // runs a shard longest first, or shuffled under VITEST_SHUFFLE_FILES_SEED
    // (which replaces --sequence.shuffle.files: a configured sequencer
    // overrides that flag). A run without --shard keeps every file, and with
    // no seed vitest's own order. See src/test/shardSequencer.ts.
    sequence: {
      sequencer: ShardSequencer,
    },
    server: {
      deps: {
        // `@qontinui/cloud-control` is the optional composed-cloud-build
        // overlay (docs/composed-cloud-build.md). It lives under
        // node_modules, so vitest would externalize it and hand its raw
        // `.ts` entry point to Node, which cannot load TypeScript. Inlining
        // routes it through vite's transform instead — the same "compile the
        // package inside the host graph" treatment `transpilePackages` gives
        // it under webpack. No effect on OSS-only runs, where the package is
        // absent and the tests that touch it skip themselves.
        inline: [/@qontinui[\\/]cloud-control/],
      },
    },
    coverage: {
      provider: "v8",
      reporter: ["text", "json", "html"],
      exclude: [
        "node_modules/",
        "src/test/",
        "**/*.d.ts",
        "**/*.config.*",
        "**/mockData/**",
        "tests/e2e/**",
      ],
    },
  },
  resolve: {
    // The cloud-control overlay is a link into node_modules pointing at a
    // sibling checkout. Without this, vite canonicalises it to a real path
    // OUTSIDE this project and every bare import inside the package
    // ("lucide-react", "react-hook-form", …) fails to resolve, because there
    // is no node_modules above the sibling repo. Keeping the linked path
    // makes the normal upward node_modules lookup land in this app's tree —
    // the same thing `config.resolve.modules` does for webpack in
    // next.config.mjs. Harmless when no overlay is installed: `npm ci`
    // creates no symlinks, so nothing else here is affected.
    preserveSymlinks: true,
    alias: {
      "@": path.resolve(__dirname, "./src"),
      "@cloud": cloudAliasTarget,
      ...(cloudControlPresent
        ? {}
        : {
            "@qontinui/cloud-control": path.resolve(
              __dirname,
              "./src/cloud-absent/index.ts"
            ),
          }),
    },
  },
  css: {
    // Disable PostCSS processing in tests to avoid Tailwind v4 compatibility issues
    postcss: {
      plugins: [],
    },
  },
});
