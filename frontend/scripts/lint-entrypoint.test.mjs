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
    // --cache keeps the incremental local lint next lint had by default, in
    // next lint's own location: per checkout (/.next/ is gitignored), never
    // node_modules/.cache, which agent worktrees share through a link.
    expect(steps).toContain(
      "eslint src --max-warnings 0 --cache --cache-location .next/cache/eslint/"
    );
    expect(steps).toContain("npm run lint:config");
  });

  it("the local @qontinui-web plugin carries a cache identity that moves with its rule sources and the installed tree", async () => {
    // ESLint's cache keys each result on the serialized config, which names a
    // plugin as namespace:meta.name@meta.version, or by the bare namespace
    // when the plugin declares no meta. Without the version, an edit to a rule
    // in eslint-rules/ would leave a warm `npm run lint` replaying old results,
    // and so would an upgrade of a third-party plugin that declares no version.
    const { rulesSourceDigest, installedTreeDigest } =
      await import("../eslint-rules/index.mjs");
    const eslint = new ESLint({ cwd: FRONTEND });
    const config = await eslint.calculateConfigForFile(
      join(FRONTEND, "src/app/page.tsx")
    );
    const plugins = config.toJSON().plugins;
    // Positive control: the plugin is configured for src/ files at all.
    expect(plugins.some((id) => id.startsWith("@qontinui-web"))).toBe(true);
    expect(plugins).toContain(
      `@qontinui-web:@qontinui-web/eslint-rules@0.0.0-${rulesSourceDigest()}.${installedTreeDigest()}`
    );
    // Positive control: this checkout has an installed tree to digest.
    expect(installedTreeDigest()).not.toBe("none");
  });

  it("the installed-tree digest prefers npm's hidden lockfile and moves with it", async () => {
    const { mkdtempSync, mkdirSync, writeFileSync, rmSync } =
      await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { installedTreeDigest } = await import("../eslint-rules/index.mjs");
    const dir = mkdtempSync(join(tmpdir(), "installed-tree-digest-"));
    try {
      expect(installedTreeDigest(dir)).toBe("none");
      writeFileSync(join(dir, "package-lock.json"), '{"v":1}');
      const fromCommitted = installedTreeDigest(dir);
      expect(fromCommitted).not.toBe("none");
      mkdirSync(join(dir, "node_modules"));
      writeFileSync(join(dir, "node_modules/.package-lock.json"), '{"v":1}');
      const installed = installedTreeDigest(dir);
      // The installed tree wins over the committed lockfile.
      expect(installed).not.toBe(fromCommitted);
      writeFileSync(join(dir, "node_modules/.package-lock.json"), '{"v":2}');
      expect(installedTreeDigest(dir)).not.toBe(installed);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("the rule-source digest changes when a rule source changes", async () => {
    const { mkdtempSync, writeFileSync, rmSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { rulesSourceDigest } = await import("../eslint-rules/index.mjs");
    const dir = mkdtempSync(join(tmpdir(), "eslint-rules-digest-"));
    try {
      writeFileSync(join(dir, "a-rule.mjs"), "export default 1;\n");
      writeFileSync(join(dir, "a-rule.test.mjs"), "// test\n");
      const before = rulesSourceDigest(dir);
      // A test file is not a rule source.
      writeFileSync(join(dir, "a-rule.test.mjs"), "// edited test\n");
      expect(rulesSourceDigest(dir)).toBe(before);
      writeFileSync(join(dir, "a-rule.mjs"), "export default 2;\n");
      expect(rulesSourceDigest(dir)).not.toBe(before);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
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
