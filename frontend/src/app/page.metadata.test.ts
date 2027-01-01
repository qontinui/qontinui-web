import type { Metadata, ResolvedMetadata } from "next";
import { describe, expect, it } from "vitest";

import { generateMetadata as impressum } from "./impressum/page";
import { metadata as home } from "./page";
import { generateMetadata as play } from "./play/page";
import { generateMetadata as signup } from "./signup/page";
import { generateMetadata as work } from "./work/page";

/** What Next hands a page of its own segment: the root's settled metadata, card files included. */
const CARDS = {
  openGraph: { images: [{ url: "https://qontinui.io/opengraph-image" }] },
  twitter: { images: [{ url: "https://qontinui.io/twitter-image" }] },
};
const fromRoot = () => Promise.resolve(CARDS as unknown as ResolvedMetadata);
const PAGES: Record<string, () => Promise<Metadata>> = {
  "/": async () => home,
  "/work": () => work({}, fromRoot()),
  "/play": () => play({}, fromRoot()),
  "/signup": () => signup({}, fromRoot()),
  "/impressum": () => impressum({}, fromRoot()),
};

describe.each(Object.entries(PAGES))("%s page metadata", (_route, read) => {
  it("gives a link preview the same title and description as the page", async () => {
    const metadata = await read();
    expect(metadata.openGraph).toMatchObject({
      title: metadata.title,
      description: metadata.description,
    });
    expect(metadata.twitter).toMatchObject({
      card: "summary_large_image",
      title: metadata.title,
      description: metadata.description,
    });
    // Search results cut a description near 160 characters.
    expect(String(metadata.description).length).toBeLessThanOrEqual(160);
    expect(String(metadata.title).length).toBeLessThanOrEqual(65);
  });
});

describe("the card images of a link preview", () => {
  it("are left to the root segment's files on the page that shares that segment", () => {
    expect(Object.hasOwn(home.openGraph ?? {}, "images")).toBe(false);
    expect(Object.hasOwn(home.twitter ?? {}, "images")).toBe(false);
  });

  // A page's own `openGraph` replaces the inherited one, image and all.
  it.each(["/work", "/play", "/signup", "/impressum"])(
    "are taken over from there by %s",
    async (route) => {
      const metadata = await PAGES[route]?.();
      expect(metadata?.openGraph).toMatchObject(CARDS.openGraph);
      expect(metadata?.twitter).toMatchObject(CARDS.twitter);
    }
  );
});

it("the landing page describes itself as the factory it presents", () => {
  expect(home.title).toBe(
    "Qontinui — the automated factory for complex applications"
  );
});
