/**
 * Files that moved into `public/media/` still answer at their old addresses
 * (plan 2027-01-01-every-ui-project-keeps-style-and-media-in-one-layout-and-
 * the-overview-shows-it, Phase 2).
 *
 * `config/moved-media.test.mjs` pins the table and the config entries; this
 * spec proves the RUNNING app honours them for a visitor who is signed out. A
 * bounce to the login page also ends in a 200, so the final address and the
 * bytes are compared, never the status alone.
 */

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test, expect } from "@playwright/test";

import { MOVED_MEDIA } from "../../../config/moved-media.mjs";

const PUBLIC = join(__dirname, "../../../public");
const sha256 = (bytes: Buffer) =>
  createHash("sha256").update(bytes).digest("hex");

test.describe("Moved media, signed out", () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  for (const [from, to] of Object.entries(MOVED_MEDIA)) {
    test(`${from} ends at ${to} with the same bytes`, async ({ request }) => {
      const first = await request.get(from, { maxRedirects: 0 });
      expect(first.status()).toBe(308);

      const response = await request.get(from);
      expect(new URL(response.url()).pathname).toBe(to);
      expect(response.status()).toBe(200);
      expect(sha256(await response.body())).toBe(
        sha256(readFileSync(join(PUBLIC, to)))
      );
    });
  }
});
