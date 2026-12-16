/**
 * The first-party download counter is gone from the frontend — plan
 * `2026-12-07-google-analytics-runs-on-token-bearing-qontinui-io-pages`
 * Phase 2.
 *
 * `/runner/download` used to POST every download, with the visitor's
 * `document.referrer`, to `/api/v1/analytics/download`. The route queued the
 * referrer with an anonymized IP, an unsalted hash of the IP and a city-level
 * geolocation as a `runner_download` metric, though no row was ever stored:
 * its `user_id=None` broke a NOT NULL column. Phase 2 deletes the POST and the
 * route. This census walks `frontend/src` the way
 * `src/app/(app)/admin/coord/devops/alerts-retired.test.ts` does and fails if
 * any source file still names the route or reads the referrer. It reads raw
 * text, comments included. Stripping comments with regular expressions can
 * erase live code: a `/*` inside a `//` comment opens a block that swallows
 * what follows. No source file needs a comment naming either needle. Unit
 * tests are skipped, because they may name the route to assert that it is
 * absent.
 */
import { describe, expect, it } from "vitest";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

const FRONTEND = join(__dirname, "..", "..");

function walk(dir: string, out: string[] = []): string[] {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir)) {
    if (entry === "node_modules" || entry.startsWith(".")) continue;
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      walk(full, out);
    } else if (/\.(ts|tsx|js|jsx|mjs)$/.test(entry)) {
      out.push(full);
    }
  }
  return out;
}

const files = walk(join(FRONTEND, "src")).filter(
  (f) => !/\.(test|spec)\.[^/\\]+$/.test(f)
);

/** The source files whose text, comments included, names `needle`. */
function filesNaming(needle: string): string[] {
  return files
    .filter((f) => readFileSync(f, "utf8").includes(needle))
    .map((f) => f.slice(FRONTEND.length + 1).replace(/\\/g, "/"))
    .sort();
}

describe("the retired download counter (source census of frontend/src)", () => {
  it("finds the tree it asserts over", () => {
    // Without this the two censuses below would pass on an empty walk.
    expect(files.length).toBeGreaterThan(300);
  });

  it("no source file posts to the retired download counter", () => {
    expect(filesNaming("analytics/download")).toEqual([]);
  });

  it("no source file reads document.referrer", () => {
    expect(filesNaming("document.referrer")).toEqual([]);
  });
});
