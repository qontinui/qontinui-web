import { describe, expect, it } from "vitest";

import { metadata } from "./page";

describe("/ page metadata", () => {
  it("describes the page as the software producer it now presents", () => {
    expect(metadata.title).toBe("Qontinui — software built by a factory of AI agents");
    expect(metadata.openGraph).toMatchObject({ title: metadata.title, description: metadata.description });
    expect(metadata.twitter).toMatchObject({ card: "summary_large_image", title: metadata.title });
  });

  it("leaves the card images to the root segment's file-based routes", () => {
    expect(Object.hasOwn(metadata.openGraph ?? {}, "images")).toBe(false);
    expect(Object.hasOwn(metadata.twitter ?? {}, "images")).toBe(false);
  });
});
