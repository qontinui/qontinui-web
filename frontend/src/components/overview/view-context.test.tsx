/**
 * What an overview component learns from its view, and what happens to a read
 * when the view is missing, names no project, or moves to another one (plan
 * `2026-12-09-business-customers-web-views` Phase C10).
 */

import {
  act,
  cleanup,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import { Component, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useDomainCost } from "@/app/(app)/overview/_hooks/useDomainCost";
import { useEstimate } from "@/app/(app)/overview/_hooks/useEstimate";
import { useObjectives } from "@/app/(app)/overview/_hooks/useObjectives";
import { useOverviewProject } from "@/app/(app)/overview/_hooks/useOverviewProject";
import { usePage, useWikiSlugs } from "@/app/(app)/overview/_hooks/usePages";
import { useSchedule } from "@/app/(app)/overview/_hooks/useSchedule";
import { useSpend } from "@/app/(app)/overview/_hooks/useSpend";
import { useSummaryData } from "@/app/(app)/overview/_hooks/useSummaryData";
import { useSourceDocument } from "@/app/(app)/overview/team/edit/_lib/source";
import { useVerificationMetrics } from "@/components/admin/coord/useVerificationMetrics";
import { ACTIVE_TENANT_HEADER } from "@/services/http-client";
import {
  ClientViewFixture,
  clientView,
} from "./__fixtures__/ClientViewFixture";
import { DOCUMENT_ID, serveOverview } from "./__fixtures__/overviewServer";
import { fence } from "./blocks/__fixtures__/render";
import { MarkdownView } from "./MarkdownView";
import {
  OverviewPermissionsProvider,
  useOverviewCatalog,
} from "./editing/permissions";
import { useResourceList, useResourceRecord } from "./editing/useResource";
import {
  OverviewViewMissingError,
  ProjectPinMissingError,
  requirePin,
  teamOverviewView,
  useOverviewHref,
  useOverviewPin,
  usePinnedState,
  useOverviewView,
} from "./view-context";

const B = "00000000-0000-4000-8000-00000000000b";
const C = "00000000-0000-4000-8000-00000000000c";

const team = teamOverviewView(
  {
    tenants: [{ id: "t1", slug: "one", name: "Project One" }],
    activeTenantId: "t1",
    loading: false,
    error: null,
  },
  "u1"
);

/** What a render threw, instead of a test that dies of it. */
class Caught extends Component<
  { children: ReactNode; onError: (e: Error) => void },
  { failed: boolean }
> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch(error: Error) {
    this.props.onError(error);
  }
  render() {
    return this.state.failed ? null : this.props.children;
  }
}

let server: ReturnType<typeof serveOverview>;
beforeEach(() => {
  localStorage.clear();
  server = serveOverview("project-a");
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** The exported hooks that read a project's data, as a page calls them. Those
 *  private to one file (the Costs summary, two document blocks) are not here. */
const READS: Record<string, () => unknown> = {
  useResourceList: () =>
    useResourceList("pages", { hold: false, reloadKey: "same" }),
  useResourceRecord: () =>
    useResourceRecord("pages", DOCUMENT_ID, { hold: false, reloadKey: "same" }),
  usePage: () =>
    usePage({ id: DOCUMENT_ID }, { hold: false, reloadKey: "same" }),
  useWikiSlugs: () => useWikiSlugs({ hold: false, reloadKey: "same" }),
  useSummaryData: () => useSummaryData("same", false),
  useObjectives: () => useObjectives("same", false),
  useSchedule: () => useSchedule("same", false),
  useEstimate: () => useEstimate("same", false),
  useDomainCost: () => useDomainCost("same", false, null),
  useSourceDocument: () => useSourceDocument(DOCUMENT_ID, false, "same"),
  useVerificationMetrics: () =>
    useVerificationMetrics("same", false, undefined, null, useOverviewPin()),
  useSpend: () =>
    useSpend({
      projectId: "same",
      hold: false,
      refreshToken: 0,
      breakdownBy: "scope",
      breakdownVendor: null,
    }),
};

describe("a client view that names no project", () => {
  it("throws ProjectPinMissingError for null, and for an empty id in any view", () => {
    expect(() => requirePin(clientView(null))).toThrow(ProjectPinMissingError);
    // The HTTP client treats an empty project header as none at all.
    expect(() => requirePin(clientView(""))).toThrow(ProjectPinMissingError);
    expect(requirePin(clientView(B))).toEqual({ tenant: B });
    expect(requirePin(team)).toBeUndefined();
    expect(() => requirePin({ ...team, pin: { tenant: "" } })).toThrow(
      ProjectPinMissingError
    );
  });

  it.each(Object.entries(READS))(
    "%s throws before anything is requested",
    async (_, useRead) => {
      vi.spyOn(console, "error").mockImplementation(() => {});
      expect(() =>
        renderHook(useRead, {
          wrapper: ({ children }) => (
            <ClientViewFixture tenant={null}>{children}</ClientViewFixture>
          ),
        })
      ).toThrow(ProjectPinMissingError);
      await act(async () => {});
      expect(server.sent).toEqual([]);
    }
  );

  it("holds for a document's own blocks and for the permissions read", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const onError = vi.fn();
    render(
      <ClientViewFixture tenant={null}>
        <Caught onError={onError}>
          <MarkdownView>
            {fence("report-items", "report: platform-review")}
          </MarkdownView>
        </Caught>
        <Caught onError={onError}>
          <OverviewPermissionsProvider tenantId={B} hold={false}>
            page
          </OverviewPermissionsProvider>
        </Caught>
      </ClientViewFixture>
    );
    await waitFor(() => expect(onError).toHaveBeenCalledTimes(2));
    for (const [error] of onError.mock.calls)
      expect(error).toBeInstanceOf(ProjectPinMissingError);
    expect(server.sent).toEqual([]);
  });
});

describe("no view at all", () => {
  it.each(Object.entries(READS))(
    "%s throws before anything is requested",
    async (_, useRead) => {
      vi.spyOn(console, "error").mockImplementation(() => {});
      expect(() => renderHook(useRead)).toThrow(OverviewViewMissingError);
      await act(async () => {});
      expect(server.sent).toEqual([]);
    }
  );

  it("still draws a document, with the console's links and no report read", async () => {
    render(
      <MarkdownView>
        {`[wiki](/overview/wiki/x)\n\n${fence("report-items", "report: platform-review")}`}
      </MarkdownView>
    );
    expect(screen.getByRole("link").getAttribute("href")).toBe(
      "/overview/wiki/x"
    );
    await screen.findByText(/doesn't say which project it shows/);
    expect(server.sent).toEqual([]);
  });
});

describe("what a view says", () => {
  it("mounts links under its own base path", () => {
    const at = (view: typeof team) =>
      renderHook(() => useOverviewHref("/wiki/x"), {
        wrapper: ({ children }) => (
          <ClientViewFixture tenant={B} overrides={view}>
            {children}
          </ClientViewFixture>
        ),
      }).result.current;
    expect(at(clientView(B, { basePath: "/workspace/u/overview" }))).toBe(
      "/workspace/u/overview/wiki/x"
    );
    expect(at(team)).toBe("/overview/wiki/x");
  });

  it("fills its parent for a client, and leaves the console its height", () => {
    expect(clientView(B).frameClassName).toBe("h-full min-h-0");
    expect(team.frameClassName).toBe("h-[calc(100vh-44px)]");
  });

  it("takes the project on screen from the pin, whatever else is said", () => {
    const { result } = renderHook(() => useOverviewProject(), {
      wrapper: ({ children }) => (
        <ClientViewFixture tenant={B} overrides={{ projectId: "other" }}>
          {children}
        </ClientViewFixture>
      ),
    });
    expect(result.current.projectId).toBe(B);
  });

  it("lets a team member's preview pin a project too", () => {
    const { result } = renderHook(() => [useOverviewPin(), useOverviewView()], {
      wrapper: ({ children }) => (
        <ClientViewFixture tenant={B} overrides={{ audience: "team" }}>
          {children}
        </ClientViewFixture>
      ),
    });
    expect(result.current[0]).toEqual({ tenant: B });
  });
});

/** Hold every answer for B until `release`, and then refuse it: whatever B's
 *  answer does to the page is then plain to see. */
function holdB() {
  const real = window.fetch;
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const answer = await real(url, init);
    if (new Headers(init.headers).get(ACTIVE_TENANT_HEADER) !== B)
      return answer;
    await held;
    return new Response(JSON.stringify({ detail: "refused in B" }), {
      status: 403,
    });
  });
  return () => release();
}

describe("a view that moves from project B to project C", () => {
  it.each(
    Object.entries({
      ...READS,
      useOverviewCatalog: () => useOverviewCatalog(),
    })
  )("%s reads again for C, and drops B's late answer", async (_, useRead) => {
    const settle = () =>
      act(async () => {
        await new Promise((r) => setTimeout(r, 100));
      });
    const release = holdB();
    let tenant = B;
    const { result, rerender } = renderHook(useRead, {
      wrapper: ({ children }) => (
        <ClientViewFixture tenant={tenant}>
          <OverviewPermissionsProvider tenantId="same" hold={false}>
            {children}
          </OverviewPermissionsProvider>
        </ClientViewFixture>
      ),
    });
    const askedOf = (t: string) =>
      server
        .to(t)
        .map((r) => r.path)
        .sort();
    await waitFor(() => expect(askedOf(B)).not.toEqual([]));
    await settle();
    const first = askedOf(B);
    tenant = C;
    rerender();
    // Everything asked of B is asked again of C.
    await waitFor(() =>
      expect(askedOf(C)).toEqual(expect.arrayContaining(first))
    );
    await settle();
    const shown = JSON.stringify(result.current);
    release();
    await settle();
    expect(JSON.stringify(result.current)).toBe(shown);
    expect(shown).not.toContain("refused in B");
  });
});

describe("usePinnedState", () => {
  it("starts over with the project, and ignores the old project's setter", () => {
    const { result, rerender } = renderHook(
      ({ tenant }: { tenant: string | undefined }) =>
        usePinnedState(tenant === undefined ? undefined : { tenant }, "empty"),
      { initialProps: { tenant: B as string | undefined } }
    );
    const [, setB] = result.current;
    act(() => setB("b's"));
    expect(result.current[0]).toBe("b's");
    rerender({ tenant: C });
    expect(result.current[0]).toBe("empty");
    act(() => setB("late"));
    expect(result.current[0]).toBe("empty");
    act(() => result.current[1]((v) => `${v}, then c's`));
    expect(result.current[0]).toBe("empty, then c's");
  });
});
