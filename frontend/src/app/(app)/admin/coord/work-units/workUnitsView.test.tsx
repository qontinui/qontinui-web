/**
 * `/admin/coord/work-units` — the groups: what is blocked and why, the pull
 * requests handed over, and work in progress without a plan.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const get = vi.fn();
const address = { params: "" };

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => "/admin/coord/work-units",
  useSearchParams: () => new URLSearchParams(address.params),
  useParams: () => ({}),
}));

vi.mock("./usePlanDifficulty", () => ({
  usePlanDifficulty: () => ({
    index: { state: "pending" },
    refresh: () => Promise.resolve(),
  }),
}));

vi.mock("@/components/admin/coord/SpawnModal", () => ({
  SpawnModal: ({ planSlug }: { planSlug: string }) => (
    <div role="dialog">start {planSlug}</div>
  ),
}));

vi.mock("@/services/service-factory", async () => {
  const { withVerbFetch } = await import("@/test/verbFetch");
  return {
    httpClient: withVerbFetch({
      get: (...args: unknown[]) => get(...args),
      post: vi.fn(),
    }),
  };
});

import CoordWorkUnitsListPage from "./page";

const list = (work_units: unknown[], next_cursor: unknown = null) => ({
  order: "authored_desc",
  work_units,
  next_cursor,
});

const blocked = (slug: string, day: string, extra = {}) => ({
  slug,
  title: `Plan ${slug}`,
  status: "blocked",
  has_body: true,
  authored_at: `${slug.slice(0, 10)}T00:00:00Z`,
  updated_at: `2026-12-${day}T00:00:00Z`,
  live_sessions: [],
  ...extra,
});

const BLOCKED = [
  blocked("2026-12-01-told", "20", {
    metadata: { blocked_on: "Waits for the build slot" },
  }),
  blocked("2026-12-02-noted", "22"),
  blocked("2026-12-03-silent", "21"),
  blocked("2026-12-04-fourth", "10"),
];

const HISTORY: Record<string, unknown> = {
  "2026-12-02-noted": [
    {
      from_status: "ready",
      to_status: "blocked",
      by_actor: "someone",
      reason: "Held by the intake hold",
      transitioned_at: "2026-12-22T00:00:00Z",
    },
  ],
};

const PR = {
  slug: "shepherd-acme-widget-12",
  title: null,
  status: "tier3_dispatched",
  created_at: "2026-12-30T00:00:00Z",
  updated_at: "2026-12-31T00:00:00Z",
  has_body: false,
  metadata: {
    repo: "acme/widget",
    pr_number: 12,
    reason_code: "conflicted",
  },
};

const LOOSE = {
  slug: "loose-work",
  title: "Loose work",
  status: "in_progress",
  has_body: false,
  updated_at: "2026-12-31T00:00:00Z",
  live_sessions: [
    {
      custody: {
        state: "sole",
        session_id: "s-1",
        session_name: "Fixing the thing",
      },
    },
  ],
};

const OVERVIEW = {
  row_count: 9000,
  facets: {
    by_status: { blocked: 40, tier3_dispatched: 537, in_progress: 1600 },
    by_status_truncated: false,
  },
};

interface Answers {
  overview?: () => unknown;
  blocked?: () => unknown;
  prs?: () => unknown;
  noplan?: () => unknown;
  one?: (slug: string) => unknown;
  pending?: () => unknown;
}

function serve(answers: Answers = {}) {
  get.mockImplementation(async (url: string) => {
    if (url.endsWith("/plans/overview"))
      return (answers.overview ?? (() => OVERVIEW))();
    if (url.includes("/agent-questions/pending"))
      return answers.pending?.() ?? { questions: [], total: 0 };
    if (url.includes("/agent-questions/")) throw new Error("not in this test");
    const single = /\/operations\/plans\/([^/?]+)/.exec(url)?.[1];
    if (single) {
      return answers.one
        ? answers.one(single)
        : {
            work_unit: { slug: single },
            recent_history: HISTORY[single] ?? [],
          };
    }
    if (url.includes("status=blocked"))
      return (answers.blocked ?? (() => list(BLOCKED)))();
    if (url.includes("status=tier3_dispatched"))
      return (answers.prs ?? (() => list([PR])))();
    return (
      answers.noplan ??
      (() =>
        list([
          LOOSE,
          { ...LOOSE, slug: "has-plan", has_body: true },
          { ...LOOSE, slug: "unsure", has_body: "unknown" },
        ]))
    )();
  });
}

const fail = () => {
  throw new Error("HTTP 504");
};
const group = (id: string) =>
  screen.getByTestId(`coord-work-units-group-${id}`);
const keys = (id: string) =>
  within(group(id))
    .queryAllByTestId("coord-plan-card")
    .map((el) => el.getAttribute("data-row-key"));
const health = () => screen.getByTestId("coord-work-units-health");

beforeEach(() => {
  get.mockReset();
  address.params = "";
  window.history.replaceState(null, "", "/admin/coord/work-units");
});

describe("overview", () => {
  it("leads with what is blocked, latest first, each with the reason coord holds", async () => {
    serve();
    render(<CoordWorkUnitsListPage />);
    await waitFor(() =>
      expect(keys("blocked")).toEqual([
        "2026-12-02-noted",
        "2026-12-03-silent",
        "2026-12-01-told",
      ])
    );
    await waitFor(() =>
      expect(
        within(group("blocked"))
          .getAllByTestId("coord-work-units-why")
          .map((el) => el.textContent)
      ).toEqual([
        "Coord's note: Held by the intake hold",
        "Coord holds no reason.",
        "Coord's note: Waits for the build slot",
      ])
    );
    expect(health()).toHaveTextContent("4 work units are blocked");
    expect(health()).not.toHaveTextContent(/human/i);
    // All reasons are read, for the line on top; what is on screen goes first.
    await waitFor(() =>
      expect(
        get.mock.calls
          .map(
            (c) => /\/operations\/plans\/(2026[^/?]+)/.exec(String(c[0]))?.[1]
          )
          .filter(Boolean)
          .at(-1)
      ).toBe("2026-12-04-fourth")
    );
  });

  it("asks again for a reason that could not be read", async () => {
    let down = true;
    serve({
      one: (slug) =>
        down
          ? fail()
          : { work_unit: { slug }, recent_history: HISTORY[slug] ?? [] },
    });
    const user = userEvent.setup();
    render(<CoordWorkUnitsListPage />);
    await waitFor(() =>
      expect(group("blocked")).toHaveTextContent(
        "The reason could not be read."
      )
    );
    down = false;
    await user.click(screen.getByTestId("coord-work-units-refresh"));
    await waitFor(() =>
      expect(group("blocked")).toHaveTextContent("Held by the intake hold")
    );
    expect(group("blocked")).not.toHaveTextContent("could not be read");
  });

  it("does not read the whole list", async () => {
    serve();
    render(<CoordWorkUnitsListPage />);
    await waitFor(() => expect(keys("noplan")).toHaveLength(1));
    const lists = get.mock.calls
      .map((c) => String(c[0]))
      .filter((u) => u.includes("/operations/plans?"));
    expect(lists).toHaveLength(3);
    for (const url of lists) expect(url).toContain("status=");
  });

  it("names a handed-over pull request and why it was stuck", async () => {
    serve();
    render(<CoordWorkUnitsListPage />);
    await waitFor(() => expect(keys("prs")).toHaveLength(1));
    expect(group("prs")).toHaveTextContent("widget #12");
    expect(group("prs")).toHaveTextContent("Conflicts with main");
  });

  it("lists only work known to have no plan, and counts what is not known", async () => {
    serve();
    render(<CoordWorkUnitsListPage />);
    await waitFor(() => expect(keys("noplan")).toEqual(["loose-work"]));
    expect(group("noplan")).toHaveTextContent("Fixing the thing");
    expect(group("noplan")).toHaveTextContent(
      "For 1 more in progress it is not known whether a plan exists."
    );
    expect(health()).toHaveTextContent("at least 1 in progress without a plan");
  });

  it("a group that fails says so, and the others stand", async () => {
    serve({ blocked: fail });
    render(<CoordWorkUnitsListPage />);
    expect(
      await screen.findByTestId("coord-work-units-error")
    ).toHaveTextContent("This could not be read.");
    expect(group("blocked")).not.toHaveTextContent("no work as blocked");
    await waitFor(() => expect(keys("prs")).toHaveLength(1));
    // coord's own count still answers how many.
    expect(health()).toHaveTextContent("40 work units are blocked");
  });

  it("is never green without an answer", async () => {
    serve({ overview: fail, blocked: fail });
    render(<CoordWorkUnitsListPage />);
    await waitFor(() =>
      expect(health()).toHaveTextContent("Unknown what is blocked")
    );
    expect(health()).not.toHaveTextContent("No work unit is blocked");
  });

  it("says nothing is blocked only after a whole read", async () => {
    serve({ blocked: () => list([]) });
    render(<CoordWorkUnitsListPage />);
    await waitFor(() =>
      expect(health()).toHaveTextContent("No work unit is blocked")
    );
    expect(group("blocked")).toHaveTextContent(
      "Coord records no work as blocked."
    );
  });

  it("keeps the rows after a failed refresh, marked as old", async () => {
    let calls = 0;
    serve({ blocked: () => (++calls > 1 ? fail() : list(BLOCKED)) });
    const user = userEvent.setup();
    render(<CoordWorkUnitsListPage />);
    await waitFor(() => expect(keys("blocked")).toHaveLength(3));
    await user.click(screen.getByTestId("coord-work-units-refresh"));
    expect(
      await screen.findByTestId("coord-work-units-error")
    ).toHaveTextContent("The last refresh failed. This may be out of date.");
    expect(keys("blocked")).toHaveLength(3);
    expect(health()).toHaveTextContent("the last refresh failed");
  });

  it("says when a reason could not be read", async () => {
    serve({ one: fail });
    render(<CoordWorkUnitsListPage />);
    await waitFor(() =>
      expect(
        within(group("blocked"))
          .getAllByTestId("coord-work-units-why")
          .map((el) => el.textContent)
      ).toEqual([
        "The reason could not be read.",
        "The reason could not be read.",
        "Coord's note: Waits for the build slot",
      ])
    );
  });

  it("'See all' and a search go to the address", async () => {
    serve();
    const user = userEvent.setup();
    render(<CoordWorkUnitsListPage />);
    await user.click(
      await screen.findByRole("button", { name: "See all 4: Blocked" })
    );
    expect(window.location.search).toBe("?tab=blocked");
    await user.type(
      screen.getByRole("textbox", { name: "Search work units" }),
      "intake"
    );
    await waitFor(() =>
      expect(window.location.search).toBe("?tab=all&q=intake")
    );
  });
});

describe("an opened row", () => {
  const toggle = (key: string) =>
    within(
      screen
        .getAllByTestId("coord-plan-card")
        .find((el) => el.getAttribute("data-row-key") === key)!
    ).getAllByRole("button")[0]!;

  it("blocked work: the reason, its pull requests, its plan, and a session to start", async () => {
    serve({
      one: (slug) => ({
        work_unit: { slug },
        recent_history: HISTORY[slug] ?? [],
        citations: [{ repo: "acme/widget", pr_number: 7, merged: true }],
        delivery: { phases_declared_indices: [1, 2], phases_delivered: [1] },
      }),
    });
    const user = userEvent.setup();
    render(<CoordWorkUnitsListPage />);
    await waitFor(() => expect(keys("blocked")).toHaveLength(3));
    await user.click(toggle("2026-12-02-noted"));
    const detail = await screen.findByTestId("coord-work-units-detail");
    await within(detail).findByTestId("coord-work-units-prs");
    expect(detail).toHaveTextContent("Held by the intake hold");
    expect(detail).toHaveTextContent("1 of 2 phases delivered.");
    expect(detail).toHaveTextContent("widget #7 (merged)");
    expect(detail).toHaveTextContent("No session reports working on it now.");
    expect(
      within(detail).getByRole("link", { name: "Read the plan" })
    ).toHaveAttribute("href", "/admin/coord/plans?q=2026-12-02-noted");
    expect(
      within(detail).getByRole("link", { name: "Full page" })
    ).toHaveAttribute("href", "/admin/coord/work-units/2026-12-02-noted");
    await user.click(
      within(detail).getByRole("button", { name: "Start a session anyway…" })
    );
    expect(screen.getByRole("dialog")).toHaveTextContent(
      "start 2026-12-02-noted"
    );
  });

  describe("blocked work that waits for an answer", () => {
    const ID = "6bd95fa5-1111-2222-3333-444455556666";
    const serveAsked = (pending: unknown) =>
      serve({
        one: (slug) => ({
          work_unit: { slug },
          recent_history:
            slug === "2026-12-04-fourth"
              ? [
                  {
                    to_status: "blocked",
                    reason:
                      "HELD behind operator question 6bd95fa5 (session x)",
                    transitioned_at: "2026-12-10T00:00:00Z",
                  },
                ]
              : [],
        }),
        pending: () => pending,
      });

    it("is counted in the line on top, and opens on 'Answer'", async () => {
      address.params = "tab=blocked";
      serveAsked({ questions: [{ question_id: ID, question: "?" }], total: 1 });
      const user = userEvent.setup();
      render(<CoordWorkUnitsListPage />);
      await waitFor(() =>
        expect(health()).toHaveTextContent(
          "1 work unit waits for your answer · 4 work units are blocked"
        )
      );
      await user.click(toggle("2026-12-04-fourth"));
      const detail = await screen.findByTestId("coord-work-units-detail");
      expect(
        await within(detail).findByRole("link", { name: "Answer" })
      ).toHaveAttribute("href", `/admin/coord/questions/${ID}`);
      expect(detail).toHaveTextContent("Coord wrote: HELD behind operator");
    });

    it("says when the question is no longer open, and claims nothing for it", async () => {
      address.params = "tab=blocked";
      serveAsked({ questions: [], total: 0 });
      const user = userEvent.setup();
      render(<CoordWorkUnitsListPage />);
      await waitFor(() => expect(keys("blocked")).toHaveLength(4));
      await user.click(toggle("2026-12-04-fourth"));
      const detail = await screen.findByTestId("coord-work-units-detail");
      await waitFor(() =>
        expect(detail).toHaveTextContent("That question is no longer open")
      );
      expect(within(detail).queryByRole("link", { name: "Answer" })).toBeNull();
      await waitFor(() =>
        expect(group("blocked")).toHaveTextContent(
          "The question it waited for is no longer open."
        )
      );
      expect(health()).not.toHaveTextContent("your answer");
    });
  });

  it("a handed-over pull request leads to GitHub and offers no session form", async () => {
    serve();
    const user = userEvent.setup();
    render(<CoordWorkUnitsListPage />);
    await waitFor(() => expect(keys("prs")).toHaveLength(1));
    await user.click(toggle(PR.slug));
    const detail = await screen.findByTestId("coord-work-units-detail");
    expect(
      within(detail).getByRole("link", { name: "Open pull request" })
    ).toHaveAttribute("href", "https://github.com/acme/widget/pull/12");
    expect(within(detail).queryByRole("button", { name: /Start/ })).toBeNull();
    // Sessions were not served with this row: not the same as "none".
    expect(detail).not.toHaveTextContent("No session");
  });

  it("leads to the session that is on it", async () => {
    serve();
    const user = userEvent.setup();
    render(<CoordWorkUnitsListPage />);
    await waitFor(() => expect(keys("noplan")).toHaveLength(1));
    await user.click(toggle("loose-work"));
    const detail = await screen.findByTestId("coord-work-units-detail");
    expect(
      within(detail).getByRole("link", { name: "Open session" })
    ).toHaveAttribute("href", "/sessions/s-1");
    expect(detail).toHaveTextContent("It has no plan document.");
  });
});

describe("one group", () => {
  it("shows 25 at a time and filters pull requests by repository", async () => {
    address.params = "tab=prs";
    const prs = Array.from({ length: 30 }, (_, i) => ({
      ...PR,
      slug: `shepherd-acme-${i}`,
      metadata: {
        ...PR.metadata,
        repo: i < 4 ? "acme/gadget" : "acme/widget",
        pr_number: i,
      },
    }));
    serve({ prs: () => list(prs) });
    const user = userEvent.setup();
    render(<CoordWorkUnitsListPage />);
    await waitFor(() => expect(keys("prs")).toHaveLength(25));
    await user.click(screen.getByTestId("coord-work-units-more"));
    expect(keys("prs")).toHaveLength(30);
    await user.click(screen.getByTestId("coord-work-units-repo-select"));
    await user.click(await screen.findByRole("option", { name: "gadget (4)" }));
    expect(keys("prs")).toHaveLength(4);
  });

  it("drops a repository filter when its last pull request is gone", async () => {
    address.params = "tab=prs";
    const other = {
      ...PR,
      slug: "shepherd-acme-gadget-1",
      metadata: { ...PR.metadata, repo: "acme/gadget", pr_number: 1 },
    };
    let landed = false;
    serve({ prs: () => list(landed ? [PR] : [PR, other]) });
    const user = userEvent.setup();
    render(<CoordWorkUnitsListPage />);
    await waitFor(() => expect(keys("prs")).toHaveLength(2));
    await user.click(screen.getByTestId("coord-work-units-repo-select"));
    await user.click(await screen.findByRole("option", { name: "gadget (1)" }));
    expect(keys("prs")).toEqual([other.slug]);
    landed = true;
    await user.click(screen.getByTestId("coord-work-units-refresh"));
    await waitFor(() => expect(keys("prs")).toEqual([PR.slug]));
  });

  it("the line on top stays current on another tab", async () => {
    address.params = "tab=prs";
    let now: unknown[] = [];
    serve({ blocked: () => list(now) });
    const user = userEvent.setup();
    render(<CoordWorkUnitsListPage />);
    await waitFor(() =>
      expect(health()).toHaveTextContent("No work unit is blocked")
    );
    now = BLOCKED;
    await user.click(screen.getByTestId("coord-work-units-refresh"));
    await waitFor(() =>
      expect(health()).toHaveTextContent("4 work units are blocked")
    );
  });

  it("an old zero does not outrank coord's newer count", async () => {
    let down = false;
    serve({
      overview: () => (down ? OVERVIEW : fail()),
      blocked: () => (down ? fail() : list([])),
    });
    const user = userEvent.setup();
    render(<CoordWorkUnitsListPage />);
    await waitFor(() =>
      expect(health()).toHaveTextContent("No work unit is blocked")
    );
    down = true;
    await user.click(screen.getByTestId("coord-work-units-refresh"));
    await waitFor(() =>
      expect(health()).toHaveTextContent("40 work units are blocked")
    );
  });

  it("choosing a tab drops a search that was not applied yet", async () => {
    serve();
    const user = userEvent.setup();
    render(<CoordWorkUnitsListPage />);
    await waitFor(() => expect(keys("blocked")).toHaveLength(3));
    await user.type(
      screen.getByRole("textbox", { name: "Search work units" }),
      "intake"
    );
    await user.click(screen.getByTestId("coord-work-units-tab-blocked"));
    await new Promise((r) => setTimeout(r, 400));
    expect(window.location.search).toBe("?tab=blocked");
  });

  it("a row of the whole list asks who works on it when it opens", async () => {
    address.params = "tab=all";
    const { live_sessions, ...bare } = LOOSE;
    void live_sessions;
    get.mockImplementation(async (url: string) => {
      if (url.endsWith("/plans/overview")) return OVERVIEW;
      if (url.includes("slug_prefix=loose-work")) return list([LOOSE]);
      if (url.includes("/plans/loose-work"))
        return { work_unit: bare, recent_history: [] };
      if (url.includes("include_live_sessions")) return list([]);
      return list([bare]);
    });
    const user = userEvent.setup();
    render(<CoordWorkUnitsListPage />);
    const row = await screen.findByTestId("coord-plan-card");
    await user.click(within(row).getAllByRole("button")[0]!);
    expect(
      await screen.findByRole("link", { name: "Open session" })
    ).toHaveAttribute("href", "/sessions/s-1");
    expect(
      screen.getByRole("button", { name: "Start another session…" })
    ).toBeInTheDocument();
  });

  it("a list cut short is not called empty or whole", async () => {
    address.params = "tab=blocked";
    get.mockImplementation(async (url: string) => {
      if (url.endsWith("/plans/overview")) return fail();
      if (url.includes("after_slug=")) return fail();
      return list([], {
        after_authored_at: "2026-09-18T00:00:00Z",
        after_slug: "x",
      });
    });
    render(<CoordWorkUnitsListPage />);
    await screen.findByText("None in the part of the list that was read.");
    expect(health()).toHaveTextContent("Unknown what is blocked");
  });
});
