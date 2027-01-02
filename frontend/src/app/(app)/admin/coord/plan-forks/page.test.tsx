/**
 * `/admin/coord/plan-forks`: the page opens on whether anything needs the
 * operator, finds one plan, and opens it on the text of its copies.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { DivergentGroup, DivergentResponse } from "./forkStatus";

const get = vi.fn();
let params = new URLSearchParams();

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => "/admin/coord/plan-forks",
  useSearchParams: () => params,
  useParams: () => ({}),
}));

vi.mock("@/contexts/auth-context", () => ({
  useAuth: () => ({ isCoordAdmin: true }),
}));

vi.mock("@/contexts/tenant-context", () => ({
  useOptionalTenant: () => ({
    tenants: [{ id: "t-auto", slug: "automation", name: "Automation" }],
  }),
}));

vi.mock("@/services/service-factory", () => ({
  httpClient: {
    get: (...args: unknown[]) => get(...args),
    post: vi.fn(),
  },
}));

import CoordPlanForksPage from "./page";

function pair(n: number): DivergentGroup {
  const base = {
    kind: "plan",
    content_sha256: `digest-${n}`,
    title: `Plan: number ${n}`,
  };
  return {
    kind: "plan",
    slug: `2026-09-0${n}-number-${n}`,
    variant_count: 2,
    variants: [
      {
        ...base,
        id: `old-${n}`,
        kind_locked: true,
        source_repo: null,
        source_path: null,
        status: "draft",
        current_version: 1,
        updated_at: `2026-09-0${n}T00:00:00Z`,
        captured_by: "agent",
      },
      {
        ...base,
        id: `scan-${n}`,
        kind_locked: false,
        source_repo: "qontinui-dev-notes/plans",
        source_path: `2026-09-0${n}-number-${n}.md`,
        status: "shipped",
        current_version: 9,
        updated_at: "2026-12-01T00:00:00Z",
        captured_by: "runner_scan",
      },
    ],
  };
}

const RESPONSE: DivergentResponse = {
  groups: [1, 2, 3, 4, 5, 6, 7].map(pair),
  total: 7,
  kind_forks: [
    {
      slug: "2026-08-01-question",
      source_repo: null,
      kinds: ["investigation_prompt", "investigation_report"],
      variant_count: 2,
      resolvable: false,
      variants: pair(8).variants.map((v, i) => ({
        ...v,
        title: "The question",
        kind: i === 0 ? "investigation_prompt" : "investigation_report",
        kind_locked: true,
        captured_by: "agent",
        content_sha256: `q-${i}`,
      })),
    },
  ],
  kind_fork_total: 1,
  contested_tenants: [
    {
      id: "c-1",
      kind: "plan",
      slug: "2026-12-08-shared-work",
      source_repo: "automation-notes/plans",
      tenant_id: "t-auto",
      tenant_source: "ambiguous",
      updated_at: "2026-12-10T00:00:00Z",
    },
  ],
  contested_tenant_total: 1,
  tenant_unattributed_count: 0,
};

/** The list route answers `list`; a document answers with its own id. */
function serve(list: DivergentResponse | Error) {
  get.mockImplementation((url: string) => {
    if (url.endsWith("/divergent")) {
      return list instanceof Error
        ? Promise.reject(list)
        : Promise.resolve(list);
    }
    return Promise.resolve({ body: `Text of ${url.split("/").pop()}` });
  });
}

const health = () => screen.getByTestId("coord-plan-forks-health");

beforeEach(() => {
  get.mockReset();
  params = new URLSearchParams();
});

describe("/admin/coord/plan-forks", () => {
  it("links a stopped name to the place where its type is confirmed", async () => {
    const [stopped] = RESPONSE.kind_forks;
    serve({
      ...RESPONSE,
      groups: [],
      kind_forks: [
        {
          ...stopped!,
          variants: stopped!.variants.map((v) => ({
            ...v,
            kind_locked: false,
            captured_by: "runner_scan",
          })),
        },
      ],
    });
    render(<CoordPlanForksPage />);
    const row = (await screen.findAllByTestId("coord-fork-row"))[0]!;
    await userEvent.setup().click(within(row).getAllByRole("button")[0]!);
    expect(
      screen
        .getAllByTestId("coord-fork-confirm-link")
        .map((a) => a.getAttribute("href"))
    ).toContain("/admin/coord/plan-library/artifacts?open=scan-8&view=record");
  });

  it("opens on the answer and shows all three lists", async () => {
    serve(RESPONSE);
    render(<CoordPlanForksPage />);

    await screen.findAllByTestId("coord-fork-row");
    expect(health()).toHaveTextContent("No duplicate copy needs you");
    expect(health()).toHaveTextContent("9 listed");
    expect(health()).toHaveAttribute("data-health-level", "green");
    expect(screen.queryByTestId("coord-fork-look")).toBeNull();
    expect(screen.getByTestId("coord-fork-names")).toHaveTextContent(
      "The question"
    );
    expect(screen.getByTestId("coord-fork-project-row")).toHaveTextContent(
      "Shared work"
    );
    expect(screen.getByTestId("coord-fork-project-row")).toHaveTextContent(
      "Now under Automation"
    );
  });

  it("shows five rows, the last saved first, and the rest on a press", async () => {
    const user = userEvent.setup();
    serve(RESPONSE);
    render(<CoordPlanForksPage />);

    const copies = await screen.findByTestId("coord-fork-copies");
    const rows = within(copies).getAllByTestId("coord-fork-row");
    expect(rows).toHaveLength(5);
    expect(rows[0]).toHaveTextContent("Number 7");
    expect(rows[0]).toHaveTextContent("Extra copy says Draft");

    await user.click(within(copies).getByTestId("coord-fork-copies-more"));
    const all = within(copies).getAllByTestId("coord-fork-row");
    expect(all).toHaveLength(7);
    expect(within(all[5]).getByRole("button")).toHaveFocus();
  });

  it("opens a row on the folder's text and switches to the extra copy", async () => {
    const user = userEvent.setup();
    serve(RESPONSE);
    render(<CoordPlanForksPage />);

    const [row] = await screen.findAllByTestId("coord-fork-row");
    await user.click(within(row).getByRole("button"));

    expect(await screen.findByTestId("coord-fork-text")).toHaveTextContent(
      "Text of scan-7"
    );
    const [live, extra] = screen.getAllByTestId("coord-fork-copy");
    expect(live).toHaveTextContent("From the plans folder");
    expect(live).toHaveAttribute("aria-pressed", "true");
    expect(extra).toHaveTextContent("Extra copy");
    await user.click(extra);
    await waitFor(() =>
      expect(screen.getByTestId("coord-fork-text")).toHaveTextContent(
        "Text of old-7"
      )
    );
    expect(
      screen.getByRole("link", { name: /find it in plans/i })
    ).toHaveAttribute("href", "/admin/coord/plans?q=2026-09-07-number-7");
  });

  it("reads the open text again when a refresh brings a new one", async () => {
    const user = userEvent.setup();
    serve(RESPONSE);
    render(<CoordPlanForksPage />);
    const [row] = await screen.findAllByTestId("coord-fork-row");
    await user.click(within(row).getByRole("button"));
    await screen.findByTestId("coord-fork-text");

    const changed = structuredClone(RESPONSE);
    changed.groups![6].variants[1].content_sha256 = "new";
    get.mockImplementation((url: string) =>
      Promise.resolve(
        url.endsWith("/divergent") ? changed : { body: "New words" }
      )
    );
    await user.click(screen.getByTestId("coord-plan-forks-refresh"));
    await waitFor(() =>
      expect(screen.getByTestId("coord-fork-text")).toHaveTextContent(
        "New words"
      )
    );
  });

  it("says when the text of a copy could not be loaded", async () => {
    const user = userEvent.setup();
    get.mockImplementation((url: string) =>
      url.endsWith("/divergent")
        ? Promise.resolve(RESPONSE)
        : Promise.reject(new Error("503"))
    );
    render(<CoordPlanForksPage />);
    const [row] = await screen.findAllByTestId("coord-fork-row");
    await user.click(within(row).getByRole("button"));
    await waitFor(() =>
      expect(screen.getByTestId("coord-fork-text-note")).toHaveTextContent(
        "could not be loaded"
      )
    );
  });

  it("lists the copies to compare first and says whose work it is", async () => {
    const newer = pair(3);
    newer.variants[0].updated_at = "2026-12-03T00:00:00Z";
    serve({ ...RESPONSE, groups: [pair(1), newer], total: 2 });
    render(<CoordPlanForksPage />);

    const look = await screen.findByTestId("coord-fork-look");
    expect(look).toHaveTextContent("Number 3");
    expect(screen.getByTestId("coord-fork-copies")).not.toHaveTextContent(
      "Number 3"
    );
    expect(health()).toHaveTextContent("1 document needs its copies compared");
    expect(health()).toHaveTextContent("An agent can compare them");
  });

  describe("search", () => {
    it("opens the one plan a link names", async () => {
      // Number 1 sorts last: without the search it is behind "Show 2 more".
      params = new URLSearchParams({ q: "2026-09-01-number-1" });
      serve(RESPONSE);
      render(<CoordPlanForksPage />);

      expect(await screen.findByTestId("coord-fork-text")).toHaveTextContent(
        "Text of scan-1"
      );
      expect(screen.getAllByTestId("coord-fork-row")).toHaveLength(1);
      expect(screen.queryByTestId("coord-fork-names")).toBeNull();
    });

    it("shows every match, and says when there is none", async () => {
      const user = userEvent.setup();
      serve(RESPONSE);
      render(<CoordPlanForksPage />);
      await screen.findAllByTestId("coord-fork-row");

      const box = screen.getByTestId("coord-plan-forks-search");
      await user.type(box, "number");
      await waitFor(() =>
        expect(screen.getAllByTestId("coord-fork-row")).toHaveLength(7)
      );
      await user.clear(box);
      await user.type(box, "absent");
      expect(
        await screen.findByTestId("coord-plan-forks-no-match")
      ).toHaveTextContent("No document listed here matches “absent”");
    });

    it("does not say none when part of the list was not read", async () => {
      params = new URLSearchParams({ q: "absent" });
      serve({ ...RESPONSE, kind_forks: undefined });
      render(<CoordPlanForksPage />);
      expect(
        await screen.findByTestId("coord-plan-forks-no-match")
      ).toHaveTextContent("Nothing in the part that was read");
    });
  });

  describe("what was not read is never shown as none", () => {
    it("on a failed first read", async () => {
      serve(new Error("GET /x failed: 503"));
      render(<CoordPlanForksPage />);
      await waitFor(() =>
        expect(health()).toHaveTextContent("The copies could not be read")
      );
      expect(screen.queryByText("None.")).toBeNull();
    });

    it("on a failed refresh, which keeps the rows of the last good read", async () => {
      const user = userEvent.setup();
      serve(RESPONSE);
      render(<CoordPlanForksPage />);
      await screen.findAllByTestId("coord-fork-row");
      serve(new Error("503"));
      await user.click(screen.getByTestId("coord-plan-forks-refresh"));
      await waitFor(() =>
        expect(health()).toHaveTextContent("at the last good read")
      );
      expect(screen.getAllByTestId("coord-fork-row").length).toBeGreaterThan(0);
    });

    it("keeps the age of the last good read counting while reads fail", async () => {
      vi.useFakeTimers();
      try {
        serve(RESPONSE);
        render(<CoordPlanForksPage />);
        await act(() => vi.advanceTimersByTimeAsync(10));
        expect(health()).toHaveTextContent("No duplicate copy needs you");
        serve(new Error("503"));
        await act(() => vi.advanceTimersByTimeAsync(60_000));
        expect(health()).toHaveTextContent("read 1m ago");
        await act(() => vi.advanceTimersByTimeAsync(120_000));
        expect(health()).toHaveTextContent("read 3m ago");
      } finally {
        vi.useRealTimers();
      }
    });

    it("says a missing shared list was not read, not that it was capped", async () => {
      serve({
        ...RESPONSE,
        contested_tenants: undefined,
        contested_tenant_total: 5,
      });
      render(<CoordPlanForksPage />);
      const group = await screen.findByTestId("coord-fork-projects");
      expect(group).toHaveTextContent("not read in full");
      expect(group).not.toHaveTextContent("The newest");
    });

    it("on a list the route left out, whatever its count says", async () => {
      serve({ ...RESPONSE, groups: undefined, total: 4 });
      render(<CoordPlanForksPage />);
      expect(
        await screen.findByTestId("coord-fork-copies-unread")
      ).toHaveTextContent("not read in full");
      expect(screen.queryByTestId("coord-fork-copies-empty")).toBeNull();
      expect(health()).toHaveTextContent("Part of the list was not read");
    });

    it("and a measured none says none", async () => {
      serve({
        groups: [],
        total: 0,
        kind_forks: [],
        kind_fork_total: 0,
        contested_tenants: [],
        contested_tenant_total: 0,
        tenant_unattributed_count: 0,
      });
      render(<CoordPlanForksPage />);
      expect(
        await screen.findByTestId("coord-fork-copies-empty")
      ).toHaveTextContent("None.");
      expect(health()).toHaveTextContent(
        "No document is stored with different texts"
      );
    });
  });

  it("says when more plans are shared than were listed", async () => {
    serve({ ...RESPONSE, contested_tenant_total: 3 });
    render(<CoordPlanForksPage />);
    expect(await screen.findByTestId("coord-fork-projects")).toHaveTextContent(
      "The newest 1 of 3"
    );
    expect(health()).toHaveAttribute("data-health-level", "amber");
  });
});
