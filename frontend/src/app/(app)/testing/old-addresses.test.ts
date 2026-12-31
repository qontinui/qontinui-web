// @vitest-environment node
/** The addresses of the pages that went lead to the page that answers now. */

import { existsSync } from "node:fs";
import type { IncomingMessage } from "node:http";
import { join } from "node:path";
import { getPathMatch } from "next/dist/shared/lib/router/utils/path-match";
import {
  matchHas,
  prepareDestination,
} from "next/dist/shared/lib/router/utils/prepare-destination";
import type { Redirect } from "next/dist/lib/load-custom-routes";
import { expect, it } from "vitest";

const FRONTEND = join(__dirname, "..", "..", "..", "..");

/** Where Next.js sends an address, by the first redirect that fits it. */
async function sentTo(address: string): Promise<string | null> {
  const config = (await import(
    /* @vite-ignore */ join(FRONTEND, "next.config.mjs")
  )) as { default: { redirects: () => Promise<Redirect[]> } };
  const { pathname, searchParams } = new URL(address, "http://localhost:3001");
  const query = Object.fromEntries(searchParams);
  const request = { headers: {} } as IncomingMessage;

  for (const redirect of await config.default.redirects()) {
    const inPath = getPathMatch(redirect.source, {
      strict: true,
      removeUnnamedParams: true,
    })(pathname);
    const inRest =
      inPath && matchHas(request, query, redirect.has, redirect.missing);
    if (!inPath || !inRest) continue;
    const { parsedDestination } = prepareDestination({
      appendParamsToQuery: false,
      destination: redirect.destination,
      params: { ...inPath, ...inRest },
      query,
    });
    const kept = new URLSearchParams(
      parsedDestination.query as Record<string, string>
    ).toString();
    return parsedDestination.pathname + (kept && `?${kept}`);
  }
  return null;
}

it.each([
  ["/qa-dashboard", "/testing"],
  ["/qa-dashboard/coverage", "/testing"],
  ["/qa-dashboard/runs", "/testing/runs"],
  ["/qa-dashboard/runs/run-7", "/testing/runs/run-7"],
  ["/qa-dashboard/deficiencies", "/testing/deficiencies"],
  ["/qa-dashboard/compare", "/testing/compare"],
  ["/projects/project-1/testing/coverage", "/projects/project-1/testing"],
])("sends %s to %s, with the project", async (old, now) => {
  expect(await sentTo(old)).toBe(now);
  expect(await sentTo(`${old}?project=project-1`)).toBe(
    `${now}?project=project-1`
  );
});

it("sends the comparison's project_id on as project", async () => {
  const address = await sentTo("/qa-dashboard/compare?project_id=project-1");
  const { pathname, searchParams } = new URL(address!, "http://localhost:3001");

  expect(pathname).toBe("/testing/compare");
  expect(searchParams.get("project")).toBe("project-1");
});

it("sends the pages that stay nowhere", async () => {
  expect(await sentTo("/testing/runs/run-7")).toBeNull();
  expect(await sentTo("/projects/project-1/testing/runs")).toBeNull();
});

// A redirect is taken before a page, so one left behind would never open.
it("leaves no page at an old address", () => {
  const app = join(FRONTEND, "src/app/(app)");

  expect(existsSync(join(app, "testing/compare/page.tsx"))).toBe(true);
  expect(existsSync(join(app, "qa-dashboard"))).toBe(false);
  expect(existsSync(join(app, "projects/[projectId]/testing/coverage"))).toBe(
    false
  );
});
