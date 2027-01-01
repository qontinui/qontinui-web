/**
 * The analytics figures nothing records are gone from the frontend.
 *
 * `auth.usage_metrics` has no writer, so the since-removed `/analytics` page
 * showed API-call and last-active figures that were always empty, beside a
 * storage breakdown and an activity timeline whose routes never existed and
 * whose numbers were mock data. This census fails if a source file names any
 * of them again. Unit tests are skipped, because they may name a needle to
 * assert it is absent.
 */
import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const SRC = join(__dirname, "..");

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    if (entry === "node_modules" || entry.startsWith(".")) continue;
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      walk(full, out);
    } else if (/\.(ts|tsx|js|jsx|mjs|json)$/.test(entry)) {
      out.push(full);
    }
  }
  return out;
}

const sources = walk(SRC)
  .filter((f) => !/\.(test|spec)\.[^/\\]+$/.test(f))
  .map((f) => ({
    file: relative(SRC, f).replace(/\\/g, "/"),
    text: readFileSync(f, "utf8"),
  }));

describe("analytics figures with no recorded source (census of frontend/src)", () => {
  it("finds the tree it asserts over", () => {
    expect(sources.length).toBeGreaterThan(300);
  });

  it.each([
    "api_calls",
    "avg_response_time",
    "storage-breakdown",
    "analytics/activity",
    "analytics/metrics",
  ])("no source file names %s", (needle) => {
    expect(
      sources.filter((s) => s.text.includes(needle)).map((s) => s.file)
    ).toEqual([]);
  });
});
