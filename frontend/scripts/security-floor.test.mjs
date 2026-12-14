/**
 * Security floor for the frontend's installed Next.js and sharp — plan
 * `2026-12-07-qontinui-web-moves-to-next-16-before-next-15-security-support-ends` Phase 1.
 *
 * Reads `package-lock.json` (what `npm ci` installs, not the `package.json`
 * range) and fails when the installed `next` is below 15.5.29 or ANY installed
 * copy of `sharp` is below 0.35.5. Versions are compared as x.y.z inline, so
 * the floor needs no dependency of its own.
 */

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const NEXT_FLOOR = "15.5.29";
const SHARP_FLOOR = "0.35.5";

const lockPath = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "package-lock.json"
);
const packages = JSON.parse(readFileSync(lockPath, "utf8")).packages;

/** `a` compared with `b` as x.y.z: negative, zero or positive. */
function compareVersions(a, b) {
  const pa = a.split("-")[0].split(".").map(Number);
  const pb = b.split("-")[0].split(".").map(Number);
  for (let i = 0; i < 3; i += 1) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

describe("frontend security floor (package-lock.json)", () => {
  it(`installs next at or above ${NEXT_FLOOR}`, () => {
    const next = packages["node_modules/next"];
    expect(next, "the lock has no node_modules/next entry").toBeDefined();
    expect(
      compareVersions(next.version, NEXT_FLOOR),
      `next ${next.version} is below ${NEXT_FLOOR}`
    ).toBeGreaterThanOrEqual(0);
  });

  it(`installs every copy of sharp at or above ${SHARP_FLOOR}`, () => {
    const copies = Object.entries(packages).filter(([key]) =>
      key.endsWith("node_modules/sharp")
    );
    expect(copies.length, "the lock has no sharp entry").toBeGreaterThan(0);
    for (const [key, entry] of copies) {
      expect(
        compareVersions(entry.version, SHARP_FLOOR),
        `${key} ${entry.version} is below ${SHARP_FLOOR}`
      ).toBeGreaterThanOrEqual(0);
    }
  });

  it("compares versions numerically, not as strings", () => {
    expect(compareVersions("15.5.29", "15.5.3")).toBeGreaterThan(0);
    expect(compareVersions("0.35.5", "0.35.5")).toBe(0);
    expect(compareVersions("0.34.5", "0.35.5")).toBeLessThan(0);
  });
});
