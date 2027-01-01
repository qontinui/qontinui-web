import { afterEach, describe, expect, it, vi } from "vitest";
import { imageStorageOrigins } from "./image-sources.mjs";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("imageStorageOrigins", () => {
  it("is the API's origin and the configured ones, once each", () => {
    expect(
      imageStorageOrigins({
        NEXT_PUBLIC_API_URL: "https://api.example.test/base/",
        IMAGE_STORAGE_ORIGINS:
          "https://files.example.test, https://api.example.test/,",
      })
    ).toEqual(["https://api.example.test", "https://files.example.test"]);
  });

  it("is empty with nothing configured, and the dev stack under next dev", () => {
    expect(imageStorageOrigins({})).toEqual([]);
    expect(imageStorageOrigins({ NEXT_PUBLIC_API_URL: "" })).toEqual([]);
    expect(imageStorageOrigins({ NODE_ENV: "development" })).toEqual([
      "http://localhost:8000",
    ]);
  });

  it.each([
    "https://*.amazonaws.com",
    "*",
    "files.example.test",
    "https://files.example.test/bucket",
    "https://user:pw@files.example.test",
    "data:image/png,x",
    "https://files.example.test; script-src *",
  ])("refuses %s, naming the variable", (value) => {
    expect(() => imageStorageOrigins({ IMAGE_STORAGE_ORIGINS: value })).toThrow(
      /IMAGE_STORAGE_ORIGINS/
    );
  });
});

// The Markdown image rule (src/components/markdown/image-source.ts) knows the
// storage hosts only through this build-time variable.
it("next.config.mjs hands the list to the Markdown image rule", async () => {
  vi.stubEnv("NEXT_PUBLIC_API_URL", "https://api.example.test");
  vi.stubEnv("IMAGE_STORAGE_ORIGINS", "https://files.example.test");
  vi.resetModules();
  const { default: config } = await import("../next.config.mjs");
  expect(config.env.NEXT_PUBLIC_IMAGE_STORAGE_ORIGINS).toBe(
    "https://api.example.test,https://files.example.test"
  );
});
