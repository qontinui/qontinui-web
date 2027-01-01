import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { RUNNER_PUBLIC_KEY } from "./runner-release";

describe("the public key shown on the download pages", () => {
  it("is the one the backend checks installers against", () => {
    const service = readFileSync(
      join(__dirname, "../../../backend/app/services/runner_releases.py"),
      "utf8"
    );
    const entries = /TRUSTED_PUBKEYS[^=]*= \(\n([\s\S]*?)\n\)/.exec(
      service
    )?.[1];
    const encoded = [...(entries ?? "").matchAll(/"([^"]+)"/g)]
      .map((match) => match[1])
      .join("");
    const [, key] = Buffer.from(encoded, "base64").toString("utf8").split("\n");
    expect(key).toBe(RUNNER_PUBLIC_KEY);
  });
});
