/**
 * Source census: the two analytics tags are imported from exactly one mount
 * (plan `2026-12-07-google-analytics-runs-on-token-bearing-qontinui-io-pages`,
 * Phase 1). A second import anywhere else would load a tag outside the
 * marketing allowlist the mount enforces.
 *
 * Comments are stripped by PARSING, not by regex: each file whose raw text
 * names a needle is parsed with the TypeScript compiler and printed back with
 * comments removed. The regex strip of `alerts-retired.test.ts` removes
 * everything from any `/*` to the next `*\/`, including a `/*` inside a `//`
 * comment or a string, which can erase live code from the search (plan
 * `2026-12-14-source-census-tests-strip-comments-with-regexes-that-erase-live-code`).
 */

import { existsSync, readdirSync, readFileSync, statSync } from "fs";
import { join } from "path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const FRONTEND = join(__dirname, "..", "..");
const SRC = join(FRONTEND, "src");
const MOUNT = "src/components/marketing-analytics.tsx";

const SCRIPT_KINDS: Record<string, ts.ScriptKind> = {
  ".ts": ts.ScriptKind.TS,
  ".tsx": ts.ScriptKind.TSX,
  ".js": ts.ScriptKind.JS,
  ".jsx": ts.ScriptKind.JSX,
  ".mjs": ts.ScriptKind.JS,
};

function extensionOf(file: string): string | undefined {
  return Object.keys(SCRIPT_KINDS).find((ext) => file.endsWith(ext));
}

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) return walk(full);
    return extensionOf(full) ? [full] : [];
  });
}

const files = walk(SRC).filter((f) => !/\.(test|spec)\.[^/\\]+$/.test(f));
const printer = ts.createPrinter({ removeComments: true });

function relative(file: string): string {
  return file.slice(FRONTEND.length + 1).replace(/\\/g, "/");
}

/** The files whose code, comments removed, names `needle`. */
function filesNaming(needle: string): string[] {
  return files
    .filter((f) => {
      const raw = readFileSync(f, "utf8");
      if (!raw.includes(needle)) return false;
      const source = ts.createSourceFile(
        f,
        raw,
        ts.ScriptTarget.Latest,
        false,
        SCRIPT_KINDS[extensionOf(f)!]
      );
      return printer.printFile(source).includes(needle);
    })
    .map(relative)
    .sort();
}

describe("analytics tag census", () => {
  it("finds the tree it asserts over", () => {
    // Without this the sweeps below would pass vacuously on an empty walk.
    expect(files.length).toBeGreaterThan(300);
  });

  it("the allowed mount exists", () => {
    expect(existsSync(join(FRONTEND, MOUNT))).toBe(true);
  });

  it("only the marketing analytics mount imports the Google tag package", () => {
    expect(filesNaming("@next/third-parties")).toEqual([MOUNT]);
  });

  it("only the marketing analytics mount imports Vercel Web Analytics", () => {
    expect(filesNaming("@vercel/analytics")).toEqual([MOUNT]);
  });

  it("only the telemetry ignore list names the Google tag host", () => {
    expect(filesNaming("googletagmanager.com")).toEqual([
      "src/lib/telemetry/beacon.ts",
    ]);
  });
});
