/**
 * What Next.js 16 needs from this app's own config files — plan
 * `2026-12-07-qontinui-web-moves-to-next-16-before-next-15-security-support-ends`
 * Phase 3.
 *
 * Next 16 defaults to Turbopack. `next.config.mjs` has a `webpack` hook (the
 * cloud-control aliases) and no `turbopack` key, and for that pair `next dev`
 * and `next build` both exit 1 unless the command names a bundler. The two
 * tsconfig values are the ones every Next 16 dev or build run writes into
 * `tsconfig.json` when they are missing, which would leave each checkout
 * dirty. The `eslint` config key and build-time lint are gone from Next 16.
 */

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const FRONTEND = join(dirname(fileURLToPath(import.meta.url)), "..");

const readJson = (name) =>
  JSON.parse(readFileSync(join(FRONTEND, name), "utf8"));

// With ANALYZE unset, @next/bundle-analyzer hands the config object back as is.
const readNextConfig = async () =>
  (await import(/* @vite-ignore */ join(FRONTEND, "next.config.mjs"))).default;

/** Every `next dev` / `next build` command in the package.json scripts. */
function bundlerCommands(scripts) {
  return Object.entries(scripts).flatMap(([name, script]) =>
    script
      .split(/&&|\|\||[;|]/)
      .filter((command) => /\bnext\s+(dev|build)\b/.test(command))
      .map((command) => ({ name, command: command.trim() }))
  );
}

describe("the config files Next.js 16 reads", () => {
  it("every next dev and next build script names its bundler while next.config.mjs has a webpack hook and no turbopack key", async () => {
    const config = await readNextConfig();
    const commands = bundlerCommands(readJson("package.json").scripts);
    // Positive control: these are the scripts that start Next.
    expect(commands.map(({ name }) => name)).toEqual(
      expect.arrayContaining(["dev", "build", "analyze"])
    );
    const bundlerRequired =
      typeof config.webpack === "function" && config.turbopack === undefined;
    const unnamed = commands.filter(
      ({ command }) => !/\s--(webpack|turbopack)\b/.test(command)
    );
    expect(bundlerRequired ? unnamed : []).toEqual([]);
  });

  it("tsconfig.json includes the types next dev writes under .next/dev", () => {
    expect(readJson("tsconfig.json").include).toContain(
      ".next/dev/types/**/*.ts"
    );
  });

  it("tsconfig.json sets jsx to react-jsx, the value Next.js 16 requires", () => {
    expect(readJson("tsconfig.json").compilerOptions.jsx).toBe("react-jsx");
  });

  // `jsx: preserve` here would hide every `import React` that only JSX uses.
  it("tsconfig.typecheck.json sets no jsx of its own, so type-check uses react-jsx too", () => {
    const { config, error } = ts.readConfigFile(
      join(FRONTEND, "tsconfig.typecheck.json"),
      ts.sys.readFile
    );
    expect(error).toBeUndefined();
    // Positive control: this is the type-check config.
    expect(config.compilerOptions).toHaveProperty("paths");
    expect(config.compilerOptions).not.toHaveProperty("jsx");
  });

  it("next.config.mjs has no eslint key", async () => {
    const config = await readNextConfig();
    // Positive control: this is the app's config object.
    expect(config).toHaveProperty("typescript");
    expect(config).not.toHaveProperty("eslint");
  });
});
