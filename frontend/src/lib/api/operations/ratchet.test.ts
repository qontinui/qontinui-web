import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { stripComments } from "@/test/stripComments";

/**
 * The migration ratchet for the typed `/operations` client (plan
 * `2026-10-04-web-coord-operator-pages-are-monolith-components-with-hand-typed-urls`,
 * Phase 7).
 *
 * Every file under `frontend/src` that still hand-types an `/operations` URL —
 * a non-comment `/api/v1/operations` literal, an import of the absolute
 * `OPERATIONS_API`, or a use of `OPERATIONS_BASE` outside the client — is a file not yet moved onto `lib/api/operations/`. The
 * count may only fall: each migration PR lowers `PINNED_COUNT` to what it
 * leaves, and a change that adds a hand-typed URL somewhere new goes red.
 *
 * Out of the scan, by design: the client itself (`lib/api/operations/`), tests
 * (they pin literal URLs on purpose), and the two infrastructure files that
 * must name the prefix (`services/http-client.ts`, the active-tenant prefix;
 * `lib/api/route-walker.ts`, the contract checker), plus the generated
 * `lib/api-client/generated-types.ts`, which only declares route types.
 *
 * Resume point: when the pin reaches 0 the migration is done, and
 * `components/operations/utils.ts` exports no URL.
 *
 * Pin 0 does NOT mean every `/operations` request is relative. The two
 * `/sessions/{id}/events` SSE readers in `sessions.ts` sit inside the client
 * (so this scan never counts them) and deliberately stay on the ABSOLUTE base
 * (`ApiConfig.getBaseUrl()`) until the Vercel rewrite is measured for
 * long-lived streaming bodies.
 */
const PINNED_COUNT = 0;

const SRC_ROOT = path.resolve(__dirname, "../../..");

const EXCLUDED_FILES = new Set([
  "services/http-client.ts",
  "lib/api/route-walker.ts",
  // Generated from the OpenAPI snapshot, so it names every route as a type key
  // and calls none of them. Drift-gated in frontend-ci.yml.
  "lib/api-client/generated-types.ts",
]);

const NEEDLE = /OPERATIONS_API|OPERATIONS_BASE|\/api\/v1\/operations/;

function isTestOrExcluded(rel: string): boolean {
  return (
    rel.startsWith("lib/api/operations/") ||
    EXCLUDED_FILES.has(rel) ||
    /\.test\.tsx?$/.test(rel) ||
    rel.split("/").includes("__tests__")
  );
}

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "node_modules") continue;
      sourceFiles(full, out);
    } else if (/\.tsx?$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

/** Whether the module's code, comments aside, names the URL. Parsed only on a raw hit. */
function handTypesOperationsUrl(file: string, text: string): boolean {
  return NEEDLE.test(text) && NEEDLE.test(stripComments(file, text));
}

/** Repo-relative (to `src/`), forward-slash paths of the files still hand-typing a URL. */
function filesStillHandTypingOperationsUrls(root = SRC_ROOT): string[] {
  const hits: string[] = [];
  for (const file of sourceFiles(root)) {
    const rel = path.relative(root, file).split(path.sep).join("/");
    if (isTestOrExcluded(rel)) continue;
    if (handTypesOperationsUrl(file, readFileSync(file, "utf8")))
      hits.push(rel);
  }
  return hits.sort();
}

describe("/operations URL ratchet", () => {
  it("the count of files hand-typing an /operations URL never rises above the pin", () => {
    const hits = filesStillHandTypingOperationsUrls();
    expect(
      hits.length,
      `${hits.length} files hand-type an /operations URL (pinned ${PINNED_COUNT}). ` +
        `Add the call to lib/api/operations/ instead. Files:\n${hits.join("\n")}`
    ).toBeLessThanOrEqual(PINNED_COUNT);
  });

  it("the pin is tight: lower PINNED_COUNT when a migration lands", () => {
    expect(filesStillHandTypingOperationsUrls().length).toBe(PINNED_COUNT);
  });

  it.each([
    "// /api/v1/operations",
    "/** see /api/v1/operations/fleet */",
    "const a = 1; // was OPERATIONS_API",
  ])("a comment is not a hand-typed URL: %s", (text) => {
    expect(handTypesOperationsUrl("a.ts", text)).toBe(false);
  });

  it.each([
    'const u = "/api/v1/operations/x";',
    '/* note */ const u = "/api/v1/operations/x";',
    "const n = 2\n  * OPERATIONS_BASE.length;",
  ])("code is, wherever it sits on its line: %s", (text) => {
    expect(handTypesOperationsUrl("a.ts", text)).toBe(true);
  });
});
