/**
 * Source census: no client code spells the in-house ingest path (plan
 * 2026-12-07-the-client-telemetry-beacon-reports-to-qontinui-web-not-sentry,
 * Phase 7, test 9).
 *
 * The beacon takes the path only from `NEXT_PUBLIC_TELEMETRY_INHOUSE_PATH`,
 * which the build sets when the upstream resolved. So the chunks a page loads
 * contain the path exactly when the deployment has an upstream, and Phase 9
 * reads the switch-on from that. A literal anywhere in client code would make
 * the string appear in every build. (Next writes it into every build's
 * `_buildManifest.js` as well, with the other rewrites: leave that file out.)
 */

import { readdirSync, readFileSync, statSync } from "fs";
import { join } from "path";
import { describe, expect, it } from "vitest";

const FRONTEND = join(__dirname, "..", "..", "..");
const SRC = join(FRONTEND, "src");
const PATH = "/api/v1/client-telemetry/events";

/** Generated from the backend's routes, and imported by no client chunk. */
const GENERATED = "src/lib/api-client/generated-types.ts";

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) return walk(full);
    return /\.tsx?$/.test(name) ? [full] : [];
  });
}

function relative(file: string): string {
  return file.slice(FRONTEND.length + 1).replaceAll("\\", "/");
}

const files = walk(SRC).filter((f) => !/\.(test|spec)\.tsx?$/.test(f));

describe("the in-house ingest path", () => {
  it("is spelled by no client source file", () => {
    // Without this the search below would pass on an empty walk.
    expect(files.length).toBeGreaterThan(300);
    const naming = files
      .filter((f) => readFileSync(f, "utf8").includes(PATH))
      .map(relative);
    expect(naming).toEqual([GENERATED]);
  });
});
