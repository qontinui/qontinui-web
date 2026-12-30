/** The old address of the comparison leads to the new one. */

import { existsSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";

const FRONTEND = join(__dirname, "..", "..", "..", "..", "..");

interface Redirect {
  source: string;
  destination: string;
  permanent?: boolean;
  has?: { type: string; key: string; value?: string }[];
}

it("sends /qa-dashboard/compare on, its project_id as project", async () => {
  const config = (await import(
    /* @vite-ignore */ join(FRONTEND, "next.config.mjs")
  )) as { default: { redirects: () => Promise<Redirect[]> } };
  const entries = (await config.default.redirects()).filter(
    ({ source }) => source === "/qa-dashboard/compare"
  );

  // Next takes the first that fits, so the one with the parameter comes first.
  expect(entries).toEqual([
    {
      source: "/qa-dashboard/compare",
      has: [{ type: "query", key: "project_id", value: "(?<project>.+)" }],
      destination: "/testing/compare?project=:project",
      permanent: true,
    },
    {
      source: "/qa-dashboard/compare",
      destination: "/testing/compare",
      permanent: true,
    },
  ]);
});

it("has a page at the new address and none at the old one", () => {
  expect(existsSync(join(__dirname, "page.tsx"))).toBe(true);
  expect(
    existsSync(join(__dirname, "../../qa-dashboard/compare/page.tsx"))
  ).toBe(false);
});
