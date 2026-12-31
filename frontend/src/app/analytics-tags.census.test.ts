/**
 * Source census: the analytics tag is imported from exactly one mount
 * (plan `2026-12-07-google-analytics-runs-on-token-bearing-qontinui-io-pages`,
 * Phase 1). A second import anywhere else would load a tag outside the
 * marketing allowlist the mount enforces.
 *
 * Comments are stripped by parsing (`src/test/stripComments.ts`), so a note that
 * names a tag is not an import of it.
 */

import { existsSync, readdirSync, readFileSync, statSync } from "fs";
import { join } from "path";
import { describe, expect, it } from "vitest";

import { codeIncludes } from "@/test/stripComments";

const FRONTEND = join(__dirname, "..", "..");
const SRC = join(FRONTEND, "src");
const MOUNT = "src/components/marketing-analytics.tsx";

const MODULE = /\.(ts|tsx|js|jsx|mjs)$/;

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) return walk(full);
    return MODULE.test(full) ? [full] : [];
  });
}

const files = walk(SRC).filter((f) => !/\.(test|spec)\.[^/\\]+$/.test(f));

function relative(file: string): string {
  return file.slice(FRONTEND.length + 1).replace(/\\/g, "/");
}

/** The files whose code, comments removed, names `needle`. */
function filesNaming(needle: string): string[] {
  return files
    .filter((f) => codeIncludes(f, readFileSync(f, "utf8"), needle))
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

  it("nothing imports or depends on Vercel Web Analytics", () => {
    expect(filesNaming("@vercel/analytics")).toEqual([]);
    expect(filesNaming("/_vercel/insights")).toEqual([]);
    const manifest = JSON.parse(
      readFileSync(join(FRONTEND, "package.json"), "utf8")
    );
    // Positive control: this is the manifest that carries the dependencies.
    expect(manifest.dependencies).toHaveProperty("next");
    expect({
      ...manifest.dependencies,
      ...manifest.devDependencies,
    }).not.toHaveProperty("@vercel/analytics");
  });

  it("only the telemetry ignore list names the Google tag host", () => {
    expect(filesNaming("googletagmanager.com")).toEqual([
      "src/lib/telemetry/beacon.ts",
    ]);
  });
});
