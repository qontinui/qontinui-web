/**
 * The census of the sub-space drawer matrix's slices
 * (`src/test/subspaceDetailMatrixCases.tsx`, "The slices"; plan
 * `2026-12-08-web-frontend-ci-unit-tests-outrun-their-job-bounds-on-a-loaded-runner-so-both-jobs-are-cancelled`
 * Phase 2). Every slice file is a `MATRIX_SLICES` row and every row a file;
 * each case of the enumeration runs in exactly one slice, beside its mode
 * twin; and the slice files are one file four times, each naming itself only
 * through `import.meta.url`.
 *
 * It renders nothing and imports no slice file, so no slice's `describe` or
 * `vi.mock` registers here. It reads the lists `matrixSliceCases` returns,
 * which are the lists the slices register, and the slice files' bytes.
 */

import { readFileSync, readdirSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import {
  MATRIX_CASES,
  MATRIX_SLICES,
  MODES,
  matrixSliceCases,
  type MatrixCase,
} from "@/test/subspaceDetailMatrixCases";

const SELF = fileURLToPath(import.meta.url);
const DIR = dirname(SELF);

/**
 * A matrix test file, under any suffix vitest collects here (`.test` or
 * `.spec`, then `.ts` or `.tsx`): a slice (`SubspaceDetail.matrix.<k>.test.tsx`),
 * any other `SubspaceDetail.matrix.<…>` test or spec, or the whole file added
 * back under its old name, with nothing between `matrix.` and the suffix.
 * This census is one too, and is left out by its own name.
 */
const MATRIX_TEST_FILE =
  /^SubspaceDetail\.matrix\.(?:.+\.)?(?:test|spec)\.tsx?$/;

/** The slice rows in `k` order. */
const BY_K = [...MATRIX_SLICES].sort((a, b) => a.k - b.k);

const sliceSource = (file: string) => readFileSync(join(DIR, file), "utf8");

/** A case's name without the ` · <mode>` it ends with: the name its twin shares. */
const twinName = (c: MatrixCase) => c.name.slice(0, -` · ${c.mode}`.length);

describe("the SubspaceDetail matrix slices", () => {
  it("npm run type-check compiles the cases module", () => {
    // `tsconfig.json` excludes src/test/**, and only test files import the
    // cases module, so unless `tsconfig.typecheck.json` names it in `files` its
    // exhaustive switch over the kinds of case is type-checked nowhere. Ask
    // TypeScript for the program's root files rather than reading the text.
    const root = join(DIR, "../../../../..");
    const parsed = ts.getParsedCommandLineOfConfigFile(
      join(root, "tsconfig.typecheck.json"),
      {},
      {
        ...ts.sys,
        // `files` entries are root files whatever the `include` globs match, so
        // the globs get an empty listing instead of a walk of the source tree.
        readDirectory: () => [],
        onUnRecoverableConfigFileDiagnostic: (d) => {
          throw new Error(ts.flattenDiagnosticMessageText(d.messageText, "\n"));
        },
      }
    );
    expect(parsed?.errors ?? []).toEqual([]);
    expect(parsed?.fileNames).toContain(
      join(root, "src/test/subspaceDetailMatrixCases.tsx").replaceAll("\\", "/")
    );
  });

  it("MATRIX_SLICES holds k = 1..4, each exactly once", () => {
    expect(MATRIX_SLICES.map((row) => row.k).sort((a, b) => a - b)).toEqual([
      1, 2, 3, 4,
    ]);
  });

  it("names exactly the matrix test files in this directory", () => {
    const files = readdirSync(DIR)
      .filter((name) => MATRIX_TEST_FILE.test(name) && name !== basename(SELF))
      .sort();
    expect(files).toEqual(MATRIX_SLICES.map((row) => row.file).sort());
  });

  it("runs every case of the enumeration in exactly one slice: 324, 324, 324 and 322", () => {
    expect(MATRIX_CASES).toHaveLength(1294);
    expect(BY_K.map((row) => matrixSliceCases(row.file).length)).toEqual([
      324, 324, 324, 322,
    ]);
    const runs = new Map<MatrixCase, number>();
    for (const { file } of MATRIX_SLICES) {
      for (const c of matrixSliceCases(file)) {
        runs.set(c, (runs.get(c) ?? 0) + 1);
      }
    }
    // Every case runs once. The four counts above sum to the enumeration's
    // length, so no slice runs anything else.
    expect(
      MATRIX_CASES.filter((c) => runs.get(c) !== 1).map((c) => c.name),
      "cases not run exactly once"
    ).toEqual([]);
  });

  it("runs each case beside its mode twin: the same case in every mode, in a row", () => {
    for (const { file } of BY_K) {
      const cases = matrixSliceCases(file);
      for (let i = 0; i < cases.length; i += MODES.length) {
        const run = cases.slice(i, i + MODES.length);
        expect(
          run.map((c) => c.name),
          `${file}, cases ${i} to ${i + MODES.length - 1}`
        ).toEqual(MODES.map((mode) => `${twinName(run[0]!)} · ${mode}`));
      }
    }
  });

  it("gives every slice as many cases of each mode, so the slower presenting cases spread evenly", () => {
    for (const { file } of BY_K) {
      const cases = matrixSliceCases(file);
      expect(
        MODES.map((mode) => cases.filter((c) => c.mode === mode).length),
        file
      ).toEqual(MODES.map(() => cases.length / MODES.length));
    }
  });

  it("is one file four times: the slice files are byte-identical", () => {
    const [first, ...rest] = BY_K.map((row) => row.file);
    const bytes = readFileSync(join(DIR, first!));
    for (const file of rest) {
      expect(sliceSource(file), `${file} against ${first}`).toBe(
        sliceSource(first!)
      );
      expect(readFileSync(join(DIR, file)).equals(bytes), file).toBe(true);
    }
  });

  it("slice 1 makes one runMatrixSlice call, named from import.meta.url, and registers no suite, test or hook of its own", () => {
    const source = sliceSource(BY_K[0]!.file);
    expect(
      source.match(/\brunMatrixSlice\s*\(/g) ?? [],
      "runMatrixSlice calls"
    ).toHaveLength(1);
    expect(source).toMatch(
      /\brunMatrixSlice\(\s*state\s*,\s*basename\(\s*fileURLToPath\(\s*import\.meta\.url\s*\)\s*\)\s*\)/
    );
    expect(
      source.match(
        /\b(?:describe|suite|it|test|bench|beforeAll|beforeEach|afterAll|afterEach)(?:\.\w+)*\s*\(/g
      ) ?? [],
      "its own describe, suite, it, test, bench, beforeAll, beforeEach, afterAll or afterEach"
    ).toEqual([]);
  });
});
