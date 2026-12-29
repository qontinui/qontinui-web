import { describe, expect, it } from "vitest";
import { imageStorageOrigins, pageImagePolicy } from "./image-sources.mjs";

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

describe("pageImagePolicy", () => {
  it("allows the site, inline images and the given origins, not all of https", () => {
    const policy = pageImagePolicy(["https://files.example.test"]);
    const sources = policy.split(" ");
    expect(sources[0]).toBe("img-src");
    expect(sources).toEqual(
      expect.arrayContaining([
        "'self'",
        "data:",
        "blob:",
        "https://files.example.test",
      ])
    );
    expect(sources).not.toContain("https:");
    expect(sources).not.toContain("*");
  });
});
