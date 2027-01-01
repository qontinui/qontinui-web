/**
 * The `/analytics` page is gone. It showed two totals and nothing linked to
 * it. This census fails if a page serves the route again or a source file
 * links to it. `/automation-builder/analytics` is a different page that stays,
 * and is the control: the same two reads must find it.
 */
import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const SRC = join(__dirname, "..");

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    if (entry === "node_modules" || entry.startsWith(".")) continue;
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      walk(full, out);
    } else if (
      /\.(ts|tsx|js|jsx|mjs|json)$/.test(entry) &&
      !/\.(test|spec)\.[^.]+$/.test(entry)
    ) {
      out.push(full);
    }
  }
  return out;
}

const files = walk(SRC);

/** The URL of each page file, without its route groups: `(app)/a` is `/a`. */
const servedRoutes = files
  .map((f) => relative(__dirname, f).replace(/\\/g, "/"))
  .filter((f) => !f.startsWith("..") && /(^|\/)page\.[jt]sx?$/.test(f))
  .map((f) => {
    const segments = f.split("/").slice(0, -1);
    return `/${segments.filter((s) => !/^\(.*\)$/.test(s)).join("/")}`;
  });

/** The source files holding a string literal that starts at `route`. */
function filesLinkingTo(route: string): string[] {
  const link = new RegExp(`["'\`]${route}(?=["'\`/?#])`);
  return files
    .filter((f) => link.test(readFileSync(f, "utf8")))
    .map((f) => relative(SRC, f).replace(/\\/g, "/"));
}

describe("the removed /analytics page (census of frontend/src)", () => {
  it("finds the page that stays, and a link to it", () => {
    expect(servedRoutes).toContain("/automation-builder/analytics");
    expect(filesLinkingTo("/automation-builder/analytics")).not.toEqual([]);
  });

  it("no page serves /analytics", () => {
    expect(servedRoutes).not.toContain("/analytics");
  });

  it("no source file links to /analytics", () => {
    expect(filesLinkingTo("/analytics")).toEqual([]);
  });
});
