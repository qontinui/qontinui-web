/**
 * The `/api/*` proxy forwards the largest recording whole
 * (config/proxy-body-limit.mjs says what happens when it does not).
 */

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  PROXY_BODY_COPY_BYTES,
  PROXY_MAX_BODY_BYTES,
} from "./proxy-body-limit.mjs";

const FRONTEND = join(dirname(fileURLToPath(import.meta.url)), "..");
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

  it("covers the largest file the recordings page accepts", () => {
    expect(PROXY_MAX_BODY_BYTES).toBeGreaterThanOrEqual(
      megabyteLimit(
        "src/components/recordings/_hooks/useRecordingUpload.ts",
        "MAX_FILE_SIZE"
      ) + MULTIPART_ROOM
    );
  });
});
