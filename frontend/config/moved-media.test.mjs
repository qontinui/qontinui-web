/**
 * Files moved into `public/media/` keep their old addresses, and nothing else
 * is redirected with them (config/moved-media.mjs).
 *
 * `tests/e2e/pages/moved-media.spec.ts` asks a running build for every old
 * address and compares the bytes.
 */

import { existsSync, readdirSync, statSync } from "node:fs";
import { basename, dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { getPathMatch } from "next/dist/shared/lib/router/utils/path-match";
import { beforeAll, describe, expect, it } from "vitest";
import { MOVED_MEDIA, movedMediaRedirects } from "./moved-media.mjs";

const FRONTEND = join(dirname(fileURLToPath(import.meta.url)), "..");
const PUBLIC = join(FRONTEND, "public");

/** Every address that moved, written out apart from the table under test. */
const OLD_ADDRESSES = [
  "/q-logo.png",
  "/early-access.svg",
  ...[
    "b2b-analytics",
    "b2b-documents",
    "b2b-hero",
    "b2b-phone",
    "film-still-tall",
    "film-still",
    "portofino-desktop-menu",
    "portofino-desktop",
    "portofino-phone-menu",
  ].map((name) => `/landing/${name}.webp`),
  ...[
    "s1-plan-lifecycle",
    "s2-digital-twin",
    "s3-gates-continuations",
    "s4-merge-train",
    "s5-fleet",
    "s6-self-correction",
    "s7-gui-automation",
  ].map((scene) => `/studio/posters/${scene}-16x9.png`),
  ...[
    "Inter-Bold.woff2",
    "Inter-Regular.woff2",
    "Inter-SemiBold.woff2",
    "OFL.txt",
  ].map((file) => `/studio/fonts/${file}`),
];

/** The address of every file under `public/`. */
function publicAddresses(dir = PUBLIC) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    return entry.isDirectory()
      ? publicAddresses(path)
      : [`/${relative(PUBLIC, path).split(sep).join("/")}`];
  });
}

/** Whether a rule's `source` matches, by the matcher Next.js routes with. */
const matches = (source, address) =>
  getPathMatch(source, { strict: true, removeUnnamedParams: true })(address) !==
  false;

describe("the old address of a file that moved into public/media/", () => {
  let redirects;
  let headers;
  beforeAll(async () => {
    const config = (
      await import(/* @vite-ignore */ join(FRONTEND, "next.config.mjs"))
    ).default;
    redirects = await config.redirects();
    headers = await config.headers();
  });

  it("is kept for every file that moved", () => {
    expect(Object.keys(MOVED_MEDIA).sort()).toEqual([...OLD_ADDRESSES].sort());
  });

  it.each(OLD_ADDRESSES)(
    "%s goes permanently to the file it held",
    (address) => {
      // The first rule that matches answers, and a redirect runs before the
      // middleware. Rules with a `has` are for another host or a query.
      const rule = redirects.find(
        ({ source, has }) => !has && matches(source, address)
      );
      expect(rule).toMatchObject({
        destination: MOVED_MEDIA[address],
        permanent: true,
      });
      expect(basename(rule.destination)).toBe(basename(address));
      expect(rule.destination).toMatch(/^\/media\/(brand|images|fonts)\//);
      expect(statSync(join(PUBLIC, rule.destination)).isFile()).toBe(true);
      // A file left at the old address could never be served again.
      expect(existsSync(join(PUBLIC, address))).toBe(false);
    }
  );

  it("is the only thing its rule catches", () => {
    const served = publicAddresses();
    expect(served).toContain("/media/brand/q-logo.png");
    const neighbours = [
      "/",
      "/landing",
      "/landing/other.webp",
      "/studio",
      "/studio/posters",
      "/studio/fonts/other.woff2",
      "/q-logo.png/more",
      "/more/q-logo.png",
      "/q-logoxpng",
    ];
    const caught = [...served, ...neighbours].filter((address) =>
      movedMediaRedirects().some(({ source }) => matches(source, address))
    );
    expect(caught).toEqual([]);
  });

  // An SVG opened directly is a document of this origin.
  it("leads to a file that runs no script when it is opened directly", () => {
    const rule = headers.find(({ source }) => source === "/media/:path*");
    expect(rule?.headers).toEqual(
      expect.arrayContaining([
        {
          key: "Content-Security-Policy",
          value: "script-src 'none'; sandbox",
        },
        { key: "X-Content-Type-Options", value: "nosniff" },
      ])
    );
  });
});
