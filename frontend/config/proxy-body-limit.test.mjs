/**
 * The `/api/*` proxy forwards the largest video and recording whole
 * (config/proxy-body-limit.mjs says what happens when it does not).
 */

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parse as parseYaml } from "yaml";
import { MAX_RECORDING_MB } from "../src/components/recordings/_upload-limit";
import {
  PROXY_BODY_COPY_BYTES,
  PROXY_MAX_BODY_BYTES,
} from "./proxy-body-limit.mjs";

const FRONTEND = join(dirname(fileURLToPath(import.meta.url)), "..");
const VIDEOS = "backend/app/api/v1/endpoints/videos.py";
const MULTIPART_ROOM = 1024 * 1024;

/** The value of a `NAME = <n> * 1024 * 1024` line in a source file. */
function megabyteLimit(path, name) {
  const source = readFileSync(join(FRONTEND, path), "utf8");
  const match = new RegExp(`\\b${name} = (\\d+) \\* 1024 \\* 1024\\b`).exec(
    source
  );
  if (!match) throw new Error(`${name} not found in ${path}`);
  return Number(match[1]) * 1024 * 1024;
}

describe("the /api proxy's request body limit", () => {
  // Next.js keeps more than the limit, so the middleware can tell a cut
  // chunked body (which declares no length) from one that fits.
  it("is what next.config.mjs has Next.js keep, with room to see it passed", async () => {
    const config = (
      await import(/* @vite-ignore */ join(FRONTEND, "next.config.mjs"))
    ).default;
    expect(config.experimental.proxyClientMaxBodySize).toBe(
      PROXY_BODY_COPY_BYTES
    );
    expect(PROXY_BODY_COPY_BYTES - PROXY_MAX_BODY_BYTES).toBeGreaterThanOrEqual(
      MULTIPART_ROOM
    );
  });

  it.each([
    ["video", megabyteLimit(`../${VIDEOS}`, "MAX_VIDEO_FILE_SIZE")],
    ["recording", MAX_RECORDING_MB * 1_000_000],
  ])("covers the largest %s accepted", (_kind, bytes) => {
    expect(PROXY_MAX_BODY_BYTES).toBeGreaterThanOrEqual(bytes + MULTIPART_ROOM);
  });

  // Without videos.py in both filters, a backend-only PR that raises its limit
  // runs no Frontend CI and fails a later, unrelated frontend PR.
  it.each(["pull_request", "push"])(
    "is checked by the %s that changes videos.py alone",
    (trigger) => {
      const workflow = parseYaml(
        readFileSync(
          join(FRONTEND, "../.github/workflows/frontend-ci.yml"),
          "utf8"
        )
      );
      expect(workflow.on[trigger].paths).toContain(VIDEOS);
    }
  );
});
