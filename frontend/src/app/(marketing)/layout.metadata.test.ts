import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { metadata } from "./layout";

describe("(marketing) layout metadata", () => {
  // Next merges the file-based cards beside this layout only when its own
  // `openGraph` / `twitter` declare no `images` key. An `images` entry here
  // would silently replace the generated card.
  it("leaves the card images to the file-based routes", () => {
    expect(metadata.openGraph).toBeDefined();
    expect(metadata.twitter).toBeDefined();
    expect(Object.hasOwn(metadata.openGraph ?? {}, "images")).toBe(false);
    expect(Object.hasOwn(metadata.twitter ?? {}, "images")).toBe(false);
  });

  it("asks X for the large-image card", () => {
    expect(metadata.twitter).toMatchObject({ card: "summary_large_image" });
  });

  // coord, the factory's coordinator, is proprietary. Saying that parts are
  // open source is true; saying it of the whole factory is not. The root
  // layout and the footer are read as source, because importing the root
  // layout needs every provider mocked.
  it.each([
    "src/app/layout.tsx",
    "src/app/(marketing)/layout.tsx",
    "src/app/(marketing)/privacy/page.tsx",
    "src/components/marketing/footer.tsx",
  ])("%s does not call the whole factory open source", (file) => {
    const text = readFileSync(resolve(process.cwd(), file), "utf8");
    expect(text).toMatch(/software factory/i);
    expect(text.replace(/\s+/g, " ")).not.toMatch(
      /open[- ]source software factory/i
    );
  });

  it("names the open parts in the page description", () => {
    expect(metadata.description).toMatch(/runner.*open source/i);
  });
});
