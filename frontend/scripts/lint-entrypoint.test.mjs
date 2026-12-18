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
import { ESLint } from "eslint";
import { describe, expect, it } from "vitest";

const FRONTEND = join(dirname(fileURLToPath(import.meta.url)), "..");

const readScripts = () =>
  JSON.parse(readFileSync(join(FRONTEND, "package.json"), "utf8")).scripts;

describe("the lint entry point", () => {
  it("no package.json script runs next lint", () => {
    const scripts = readScripts();
    // Positive control: this is the manifest that carries the lint script.
    expect(scripts).toHaveProperty("lint");
    const callers = Object.entries(scripts)
      .filter(([, command]) => /\bnext\s+lint\b/.test(command))
      .map(([name]) => name);
    expect(callers).toEqual([]);
  });

  it("lint runs the ESLint CLI over src with no warnings allowed, then lint:config", () => {
    const steps = readScripts()
      .lint.split("&&")
      .map((step) => step.trim());
    expect(steps).toContain("eslint src --max-warnings 0");
    expect(steps).toContain("npm run lint:config");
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

  it('a .cjs file gets the rules of eslint-config-next\'s "next" block that a .js file gets', async () => {
    // eslint-config-next 16 scopes its "next" block to
    // **/*.{js,jsx,mjs,ts,tsx,mts,cts}. eslint.config.mjs applies it to .cjs
    // as well, as the 15.x preset did, for the scripts/prod-probes/*.cjs files.
    // Only that block's rules are compared: eslint.config.mjs turns
    // @typescript-eslint/no-require-imports off for .cjs on purpose.
    const { default: nextVitals } =
      await import("eslint-config-next/core-web-vitals");
    const nextRules = Object.keys(
      nextVitals.find((config) => config.name === "next").rules
    );
    const eslint = new ESLint({ cwd: FRONTEND });
    const rulesFor = async (file) => {
      const { rules } = await eslint.calculateConfigForFile(
        join(FRONTEND, file)
      );
      return Object.fromEntries(nextRules.map((rule) => [rule, rules[rule]]));
    };
    // A hypothetical .js sibling of the probe: no such file exists, and
    // calculateConfigForFile needs none, because a config is chosen by path.
    const js = await rulesFor("scripts/prod-probes/ws-spam-check.js");
    // Positive control: that .js path gets a rule only that block enables.
    expect(js["react/jsx-key"]).toBeDefined();
    expect(await rulesFor("scripts/prod-probes/ws-spam-check.cjs")).toEqual(js);
  });
});
