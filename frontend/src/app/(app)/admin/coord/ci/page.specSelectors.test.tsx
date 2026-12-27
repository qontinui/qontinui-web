/**
 * Every page-owned criterion in the COMMITTED Spec-CI spec for
 * `/admin/coord/ci`, run against the real page with the spec's own route stubs
 * as its data. It READS `specs/pages/coord-ci/state-machine.derived.json` at
 * test time and holds no copy, so it cannot drift from the spec.
 *
 * `coord-ci-shell` asserts the layout's `h1` and `CoordNav`, which rendering
 * the page alone does not mount; it is excluded by name. A jsdom render is not
 * the Spec-CI executor: the authoritative check is a live run.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { readFileSync } from "fs";
import { resolve } from "path";
import type { RepoCiRow } from "@/components/operations/types";

interface DerivedSpec {
  states: {
    id: string;
    assertions: {
      id: string;
      target: { criteria: { id?: string; textContains?: string } };
    }[];
  }[];
  metadata: { routeStubs: { urlPattern: string; body: unknown }[] };
}

const SPEC: DerivedSpec = JSON.parse(
  readFileSync(
    resolve(
      __dirname,
      "../../../../../../specs/pages/coord-ci/state-machine.derived.json"
    ),
    "utf-8"
  )
);

/** Playwright's glob as these stubs use it: anchored, `**` = anything, `?` literal. */
function globMatches(glob: string, url: string): boolean {
  const source = glob
    .split("**")
    .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join(".*");
  return new RegExp(`^${source}$`).test(url);
}

function stubBody(url: string): unknown {
  const stub = SPEC.metadata.routeStubs.find((s) =>
    globMatches(s.urlPattern, url)
  );
  if (!stub) throw new Error(`GET ${url} failed: 404 - not stubbed`);
  return stub.body;
}

vi.mock("@/services/service-factory", () => ({
  httpClient: {
    get: async (url: string) => stubBody(url),
    fetch: async (url: string) =>
      new Response(JSON.stringify(stubBody(url)), { status: 200 }),
    put: vi.fn(),
  },
}));

vi.mock("@/contexts/auth-context", () => ({
  useAuth: () => ({ user: { is_superuser: false, coord_is_admin: true } }),
}));

vi.mock("@/contexts/tenant-context", () => ({
  useTenant: () => ({
    tenants: [{ id: "t", slug: "t", name: "T", roles: ["admin"] }],
    activeTenantId: "t",
  }),
}));

// The WebSocket stream is replaced; its REST seed is the spec's own stub.
vi.mock("@/components/operations/useCiStatusStream", () => ({
  useCiStatusStream: () => {
    const body = stubBody("/api/v1/operations/ci-status") as {
      as_of: string;
      repos: RepoCiRow[];
    };
    return {
      byRepo: new Map(body.repos.map((r) => [r.repo, r])),
      connected: true,
      seeded: true,
      error: null,
      asOf: body.as_of,
      refetch: vi.fn(),
    };
  },
}));

import CoordCiPage from "./page";

const PAGE_OWNED = SPEC.states.filter((s) => s.id !== "coord-ci-shell");

beforeEach(() => {
  try {
    window.localStorage.clear();
  } catch {
    // jsdom without storage — the panels default open either way.
  }
});

describe("coord-ci Spec-CI selectors resolve against the page", () => {
  it("excludes only the layout's shell state", () => {
    expect(SPEC.states.length - PAGE_OWNED.length).toBe(1);
  });

  it("resolves every page-owned id and text criterion", async () => {
    render(<CoordCiPage />);
    await waitFor(() => {
      const missing = PAGE_OWNED.flatMap((s) => s.assertions).filter((a) => {
        const { id, textContains = "" } = a.target.criteria;
        return !screen
          .queryAllByTestId(id ?? "")
          .some((el) => el.textContent?.includes(textContains));
      });
      expect(missing.map((a) => `${a.id} → ${a.target.criteria.id}`)).toEqual(
        []
      );
    });
  });
});
