/**
 * Security floor for the frontend's installed Next.js, sharp and Next's own
 * postcss — plan
 * `2026-12-07-qontinui-web-moves-to-next-16-before-next-15-security-support-ends`
 * Phases 1 and 3.
 *
 * Reads `package-lock.json` (what `npm ci` installs, not the `package.json`
 * range) and fails when ANY installed copy of `next` is below 16.5.3, ANY
 * installed copy of `sharp` is below 0.35.6 (the lowest that next accepts), or
 * the copy of `postcss` that next resolves is below 8.5.23. Versions are
 * compared as x.y.z inline, so the floor needs no dependency of its own. A
 * prerelease sorts below its own release by semver precedence, so
 * `0.35.6-rc.1` is below the 0.35.6 floor, and the floor fails closed on it.
 */

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const NEXT_FLOOR = "16.5.3";
const SHARP_FLOOR = "0.35.6";
const POSTCSS_FLOOR = "8.5.23";

const lockPath = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "package-lock.json"
);
const packages = JSON.parse(readFileSync(lockPath, "utf8")).packages;

/**
 * `a` compared with `b`: negative, zero or positive. x.y.z is compared
 * numerically; at the same x.y.z a prerelease sorts below the release.
 */
function compareVersions(a, b) {
  const pa = a.split("-")[0].split(".").map(Number);
  const pb = b.split("-")[0].split(".").map(Number);
  for (let i = 0; i < 3; i += 1) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d;
  }
  const releaseA = !a.includes("-");
  const releaseB = !b.includes("-");
  if (releaseA === releaseB) return 0;
  return releaseA ? 1 : -1;
}

/** Every lock entry installed under the package name `name`, nested or not. */
function copiesOf(name) {
  return Object.entries(packages).filter(([key]) =>
    key.endsWith(`node_modules/${name}`)
  );
}

describe("frontend security floor (package-lock.json)", () => {
  it(`installs every copy of next at or above ${NEXT_FLOOR}`, () => {
    expect(
      packages["node_modules/next"],
      "the lock has no node_modules/next entry"
    ).toBeDefined();
    for (const [key, entry] of copiesOf("next")) {
      expect(
        compareVersions(entry.version, NEXT_FLOOR),
        `${key} ${entry.version} is below ${NEXT_FLOOR}`
      ).toBeGreaterThanOrEqual(0);
    }
  });

  it(`installs every copy of sharp at or above ${SHARP_FLOOR}`, () => {
    const copies = copiesOf("sharp");
    expect(copies.length, "the lock has no sharp entry").toBeGreaterThan(0);
    for (const [key, entry] of copies) {
      expect(
        compareVersions(entry.version, SHARP_FLOOR),
        `${key} ${entry.version} is below ${SHARP_FLOOR}`
      ).toBeGreaterThanOrEqual(0);
    }
  });

  it(`resolves postcss for next at or above ${POSTCSS_FLOOR}`, () => {
    // Node's lookup order: the copy nested under next, else the shared one.
    const nested = "node_modules/next/node_modules/postcss";
    const key = nested in packages ? nested : "node_modules/postcss";
    expect(packages[key], "the lock has no postcss for next").toBeDefined();
    expect(
      compareVersions(packages[key].version, POSTCSS_FLOOR),
      `${key} ${packages[key].version} is below ${POSTCSS_FLOOR}`
    ).toBeGreaterThanOrEqual(0);
  });

  it("compares versions numerically, and a prerelease below its release", () => {
    expect(compareVersions("15.5.29", "15.5.3")).toBeGreaterThan(0);
    expect(compareVersions("0.35.5", "0.35.5")).toBe(0);
    expect(compareVersions("0.34.5", "0.35.5")).toBeLessThan(0);
    expect(compareVersions("0.35.5-rc.1", "0.35.5")).toBeLessThan(0);
    expect(compareVersions("15.5.29", "15.5.29-canary.1")).toBeGreaterThan(0);
    expect(compareVersions("0.35.6-rc.0", "0.35.5")).toBeGreaterThan(0);
  });
});
