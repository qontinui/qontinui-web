/**
 * Lint runs through the ESLint CLI on eslint-config-next's own flat config,
 * not through `next lint` and the FlatCompat bridge to the legacy config.
 *
 * Next.js 16 removes `next lint`, so a script that still calls it stops
 * linting at the version bump. Plan
 * 2026-12-07-qontinui-web-moves-to-next-16-before-next-15-security-support-ends,
 * Phase 2.
 */

import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const FRONTEND = join(dirname(fileURLToPath(import.meta.url)), "..");

describe("the lint entry point", () => {
  it("no package.json script runs next lint", () => {
    const { scripts } = JSON.parse(
      readFileSync(join(FRONTEND, "package.json"), "utf8")
    );
    // Positive control: this is the manifest that carries the lint script.
    expect(scripts).toHaveProperty("lint");
    const callers = Object.entries(scripts)
      .filter(([, command]) => /\bnext\s+lint\b/.test(command))
      .map(([name]) => name);
    expect(callers).toEqual([]);
  });

  it("no legacy .eslintrc* file sits in frontend/", () => {
    // One directory only, so node_modules is never scanned.
    const names = readdirSync(FRONTEND);
    // Positive control: this is the directory that holds the flat config.
    expect(names).toContain("eslint.config.mjs");
    expect(names.filter((name) => name.startsWith(".eslintrc"))).toEqual([]);
  });

  it("eslint.config.mjs does not import @eslint/eslintrc", () => {
    const config = readFileSync(join(FRONTEND, "eslint.config.mjs"), "utf8");
    expect(config).not.toMatch(/["']@eslint\/eslintrc["']/);
  });
});
