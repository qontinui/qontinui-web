/**
 * `/admin/coord/plan-followups`: what each tab and filter asks for, what a row
 * and an opened row show, what a failed read says, and starting, closing,
 * undoing and putting back a follow-up.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { OpenFollowup, OpenFollowupResponse } from "./followupStatus";

const { get, post, repos, listeners, search, spawnProps, toasts } = vi.hoisted(
  () => ({
    get: vi.fn(),
    post: vi.fn(),
    repos: vi.fn(),
    listeners: new Set<() => void>(),
    search: { value: "" },
    spawnProps: vi.fn(),
    toasts: { success: vi.fn(), error: vi.fn() },
  })
);

vi.mock("@/services/service-factory", () => ({ httpClient: { get, post } }));
vi.mock("@/lib/api/operations/repos", () => ({ fetchRepos: repos }));
vi.mock("sonner", () => ({ toast: toasts }));
vi.mock("@/components/admin/coord/SpawnModal", () => ({
  SpawnModal: (props: unknown) => {
    spawnProps(props);
    return <div data-testid="spawn-modal" />;
  },
}));
// Next follows `history.replaceState`; so does this stand-in.
const nativeReplace = window.history.replaceState.bind(window.history);
window.history.replaceState = (state, unused, url) => {
  nativeReplace(state, unused, url);
  search.value = window.location.search;
  listeners.forEach((tell) => tell());
};
vi.mock("next/navigation", async () => {
  const { useSyncExternalStore } = await import("react");
  return {
    usePathname: () => "/admin/coord/plan-followups",
    useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
    useSearchParams: () =>
      new URLSearchParams(
        useSyncExternalStore(
          (tell) => {
            listeners.add(tell);
            return () => listeners.delete(tell);
          },
          () => search.value
        )
      ),
  };
});

import CoordPlanFollowupsPage from "./page";

const LONG_NOTE =
  "The list door answers 504 on 5 of 8 reads (backend/app/a.py:17). " +
  "This plan makes no backend change and does not fix it; a separate plan " +
  "owns it, and until one exists this is the only record of the measurement.";

const daysAgo = (n: number) =>
  new Date(Date.now() - n * 86_400_000).toISOString();

const row = (over: Partial<OpenFollowup> = {}): OpenFollowup => ({
  edge_id: "e1",
  from_id: "a1",
  from_kind: "plan",
  from_slug: "2026-09-20-the-plans-page",
  from_title: "Plan: the plans page reads the wrong store",
  note: LONG_NOTE,
  created_by: "someone@example.com",
  created_at: daysAgo(31),
  age_days: 31,
  state: "open",
  anchors: [
    { repo: "acme/widgets", path: "backend/app/a.py", line_start: 17 },
    { repo: "acme/widgets", path: "docs/[id]/readme.md" },
  ],
  size_class: null,
  ...over,
});
const page = (
  items: OpenFollowup[],
  over: Partial<OpenFollowupResponse> = {}
): OpenFollowupResponse => ({
  items,
  count: items.length,
  total: items.length,
  truncated: false,
  next_cursor: null,
  bound_kind: "exact",
  ordering: "oldest_first",
  ...over,
});

const BIG = row({
  edge_id: "big",
  note: "The store needs a retention rule for every table it keeps.",
  size_class: "plan_sized",
});
const fixing = (id: string, days: number) =>
  row({
    edge_id: id,
    note: `Held by a pull request, number ${id}.`,
    state: "fixing",
    resolution_pr: "acme/widgets#1234",
    resolved_at: daysAgo(days),
  });

/** What the store answers; each test changes the part it is about. */
let store: (qs: URLSearchParams) => OpenFollowupResponse | Error;
const defaultStore = (qs: URLSearchParams): OpenFollowupResponse => {
  const size = qs.get("size_class");
  if (qs.get("state") === "fixing") {
    return page([fixing("new", 2), fixing("old", 20)]);
  }
  if (qs.get("state") === "resolved") return page([], { total: 624 });
  if (size === "plan_sized") return page([BIG], { total: 7 });
  if (size === "unclassified") return page([row()], { total: 1900 });
  return page([row()], { total: 2030, truncated: true, next_cursor: "c2" });
};
const queries = () =>
  get.mock.calls
    .filter(([url]) => String(url).includes("/followups?"))
    .map(([url]) => new URL(String(url), "http://x").searchParams);
/** What the follow-up is when it is put back, by the record of its plan. */
let now: object | Error;

beforeEach(() => {
  vi.clearAllMocks();
  store = defaultStore;
  now = { state: "dismissed" };
  get.mockImplementation(async (url: string) => {
    if (!url.includes("/followups?")) {
      if (now instanceof Error) throw now;
      return {
        edges: ["e1", "old"].map((id) => ({ id, followup: now })),
      };
    }
    const answer = store(new URL(url, "http://x").searchParams);
    if (answer instanceof Error) throw answer;
    return answer;
  });
  post.mockResolvedValue({ changed: true });
  repos.mockResolvedValue({ repos: [{ repo: "Acme/Gears" }] });
  window.history.replaceState(null, "", "/admin/coord/plan-followups");
});

const list = async () =>
  within(await screen.findByTestId("coord-followups-list"));
/** Opens the first row of the main list and returns its detail. */
async function openFirst(user: ReturnType<typeof userEvent.setup>) {
  const first = (await (await list()).findAllByTestId("coord-followup"))[0]!;
  await user.click(within(first).getByRole("button"));
  return within(within(first).getByTestId("coord-followup-detail"));
}

describe("the list", () => {
  it("shows a readable line with its repository, under its plan with its age, and the whole note when opened", async () => {
    const user = userEvent.setup();
    render(<CoordPlanFollowupsPage />);
    const first = await (await list()).findByTestId("coord-followup");
    expect(first).toHaveTextContent(
      "The list door answers 504 on 5 of 8 reads"
    );
    expect(first).not.toHaveTextContent("This plan makes no backend change");
    const group = (await list()).getByTestId("coord-followup-group");
    expect(within(group).getByRole("heading")).toHaveTextContent(
      "The plans page reads the wrong store · waiting 31 days"
    );
    expect(within(first).getByTestId("coord-followup-repo")).toHaveTextContent(
      "widgets"
    );
    expect(first).not.toHaveTextContent("someone@example.com");

    const detail = await openFirst(user);
    expect(detail.getByTestId("coord-followup-note").textContent).toBe(
      LONG_NOTE
    );
  });

  it("says what a plan was about once, over all it left, with one row open at a time", async () => {
    const user = userEvent.setup();
    store = (qs) =>
      qs.get("state") === "open" && !qs.has("size_class")
        ? page([
            row({ age_days: 40 }),
            row({ edge_id: "e2", from_id: "a2", from_title: "Another plan" }),
            row({ edge_id: "e3", note: "The second thing it left undone." }),
          ])
        : defaultStore(qs);
    render(<CoordPlanFollowupsPage />);
    const main = await list();
    const [first, second] = await main.findAllByTestId("coord-followup-group");
    expect(within(first!).getByRole("heading")).toHaveTextContent(
      "Left by: The plans page reads the wrong store · 2 here · waiting 31 to 40 days"
    );
    expect(within(first!).getAllByTestId("coord-followup")).toHaveLength(2);
    for (const group of [first!, second!]) {
      const opened = within(group).getAllByTestId("coord-followup")[0]!;
      await user.click(within(opened).getByRole("button"));
    }
    expect(main.getAllByTestId("coord-followup-detail")).toHaveLength(1);
  });

  it("keeps a reason being typed when the row above it leaves", async () => {
    const user = userEvent.setup();
    const second = row({
      edge_id: "e2",
      note: "The second thing left undone.",
    });
    let rows = [row(), second];
    store = (qs) =>
      qs.get("state") === "open" && !qs.has("size_class")
        ? page(rows)
        : defaultStore(qs);
    render(<CoordPlanFollowupsPage />);
    const shown = await (await list()).findAllByTestId("coord-followup");
    await user.click(within(shown[1]!).getByRole("button"));
    await user.click(within(shown[1]!).getByTestId("coord-followup-dismiss"));
    await user.type(screen.getByTestId("coord-followup-reason"), "not needed");
    rows = [second];
    await user.click(screen.getByTestId("coord-followups-refresh"));
    await waitFor(async () =>
      expect((await list()).getAllByTestId("coord-followup")).toHaveLength(1)
    );
    expect(screen.getByTestId("coord-followup-reason")).toHaveValue(
      "not needed"
    );
  });

  it("asks anew on a later refresh, past a request that hangs", async () => {
    const user = userEvent.setup();
    const time = vi.spyOn(Date, "now");
    const start = Date.now();
    const hung: ((v: unknown) => void)[] = [];
    get.mockImplementation(() => new Promise((resolve) => hung.push(resolve)));
    render(<CoordPlanFollowupsPage />);
    await waitFor(() => expect(queries().length).toBeGreaterThan(5));
    const before = queries().length;
    time.mockReturnValue(start + 5_000);
    await user.click(screen.getByTestId("coord-followups-refresh"));
    await waitFor(() => expect(queries().length).toBeGreaterThan(before));
    time.mockRestore();
    await act(async () => hung.forEach((end) => end(page([]))));
  });

  it("asks the same question once per visit", async () => {
    render(<CoordPlanFollowupsPage />);
    await (await list()).findByTestId("coord-followup");
    await waitFor(() => expect(queries().length).toBeGreaterThan(5));
    const asked = queries().map(String);
    expect(new Set(asked).size).toBe(asked.length);
    expect(asked).toHaveLength(7);
  });

  it("links the plan and each file", async () => {
    const user = userEvent.setup();
    render(<CoordPlanFollowupsPage />);
    const detail = await openFirst(user);
    expect(detail.getByTestId("coord-followup-plan")).toHaveAttribute(
      "href",
      "/admin/coord/plans?q=2026-09-20-the-plans-page"
    );
    expect(
      detail
        .getAllByTestId("coord-followup-anchor")
        .map((a) => [a.textContent, a.getAttribute("href")])
    ).toEqual([
      [
        "acme/widgets:backend/app/a.py:17",
        "https://github.com/acme/widgets/blob/HEAD/backend/app/a.py#L17",
      ],
      [
        "acme/widgets:docs/[id]/readme.md",
        "https://github.com/acme/widgets/blob/HEAD/docs/%5Bid%5D/readme.md",
      ],
    ]);
  });

  it("says when a follow-up names no file, and why", async () => {
    const user = userEvent.setup();
    store = (qs) =>
      qs.get("state") === "open"
        ? page([row({ anchors: [], unanchored_reason: "a process finding" })])
        : defaultStore(qs);
    render(<CoordPlanFollowupsPage />);
    const detail = await openFirst(user);
    expect(detail.getByTestId("coord-followup-unanchored")).toHaveTextContent(
      "It names no file, so no session comes across it by changing that file: a process finding"
    );
  });

  it("puts the big ones first, with how many were never sized, and opens them all", async () => {
    const user = userEvent.setup();
    render(<CoordPlanFollowupsPage />);
    const big = await screen.findByTestId("coord-followups-big");
    expect(big).toHaveTextContent("Needs its own plan");
    await waitFor(() =>
      expect(big).toHaveTextContent("1,900 others have no size yet")
    );
    // The heading says it; the rows do not repeat it.
    expect(within(big).queryByTestId("coord-followup-size")).toBeNull();
    await user.click(screen.getByTestId("coord-followups-big-all"));
    expect(window.location.search).toBe("?size=plan_sized");
    await waitFor(() =>
      expect(screen.queryByTestId("coord-followups-big")).toBeNull()
    );
  });

  it("keeps the way back when a later page cannot be read", async () => {
    const user = userEvent.setup();
    store = (qs) => (qs.has("cursor") ? new Error("503") : defaultStore(qs));
    render(<CoordPlanFollowupsPage />);
    await user.click(await screen.findByTestId("coord-followups-page-next"));
    await screen.findByTestId("coord-followups-failed");
    expect(screen.getByTestId("coord-followups-page-next")).toBeDisabled();
    await user.click(screen.getByTestId("coord-followups-page-prev"));
    expect(
      await (await list()).findByTestId("coord-followup")
    ).toBeInTheDocument();
  });

  it("pages with the route's cursor", async () => {
    const user = userEvent.setup();
    render(<CoordPlanFollowupsPage />);
    expect(
      await screen.findByTestId("coord-followups-window")
    ).toHaveTextContent("1–1 of 2,030");
    await user.click(screen.getByTestId("coord-followups-page-next"));
    await waitFor(() =>
      expect(queries().some((q) => q.get("cursor") === "c2")).toBe(true)
    );
  });
});

describe("tabs and filters", () => {
  it("counts every tab, whatever the filter", async () => {
    window.history.replaceState(null, "", "?size=small");
    render(<CoordPlanFollowupsPage />);
    await waitFor(() =>
      expect(screen.getByTestId("coord-followups-view-open")).toHaveTextContent(
        "2,030"
      )
    );
    expect(
      screen.getByTestId("coord-followups-view-resolved")
    ).toHaveTextContent("624");
  });

  it("asks for the tab, size and repository in the address", async () => {
    window.history.replaceState(
      null,
      "",
      "?tab=resolved&size=small&repo=acme/widgets"
    );
    render(<CoordPlanFollowupsPage />);
    await waitFor(() =>
      expect(
        queries().some(
          (q) =>
            q.get("state") === "resolved" &&
            q.get("size_class") === "small" &&
            q.get("repo") === "acme/widgets" &&
            q.get("limit") === "25"
        )
      ).toBe(true)
    );
    expect(
      await screen.findByTestId("coord-followups-empty")
    ).toHaveTextContent("No follow-up here matches these filters.");
  });

  it("starts at the first page again when the tab changes", async () => {
    const user = userEvent.setup();
    render(<CoordPlanFollowupsPage />);
    await screen.findByTestId("coord-followups-window");
    await user.click(screen.getByTestId("coord-followups-page-next"));
    get.mockClear();
    await user.click(screen.getByTestId("coord-followups-view-fixing"));
    await waitFor(() => expect(queries().length).toBeGreaterThan(0));
    expect(
      queries().some((q) => q.get("state") === "fixing" && q.has("cursor"))
    ).toBe(false);
  });
});

describe("being fixed", () => {
  it("puts the longest first and says it is not landing", async () => {
    const user = userEvent.setup();
    window.history.replaceState(null, "", "?tab=fixing");
    render(<CoordPlanFollowupsPage />);
    const rows = await (await list()).findAllByTestId("coord-followup");
    expect(rows[0]).toHaveTextContent("in a fix for 20 days");
    expect(rows[1]).toHaveTextContent("in a fix for 2 days");
    const detail = await openFirst(user);
    expect(detail.getByTestId("coord-followup-fixing")).toHaveTextContent(
      "Being fixed in widgets #1234, for 20 days. It has not landed"
    );
    expect(detail.getByTestId("coord-followup-pr")).toHaveAttribute(
      "href",
      "https://github.com/acme/widgets/pull/1234"
    );
  });

  it("keeps that order when one plan left both an old and a new one", async () => {
    window.history.replaceState(null, "", "?tab=fixing");
    store = (qs) =>
      qs.get("state") === "fixing"
        ? page([
            fixing("new", 1),
            { ...fixing("mid", 15), from_id: "a2" },
            fixing("old", 20),
          ])
        : defaultStore(qs);
    render(<CoordPlanFollowupsPage />);
    const rows = await (await list()).findAllByTestId("coord-followup");
    expect(
      rows.map((r) => /in a fix for \d+ days?/.exec(r.textContent ?? "")?.[0])
    ).toEqual([
      "in a fix for 20 days",
      "in a fix for 15 days",
      "in a fix for 1 day",
    ]);
  });

  it("lets the pull request do it while it may still land", async () => {
    const user = userEvent.setup();
    window.history.replaceState(null, "", "?tab=fixing");
    render(<CoordPlanFollowupsPage />);
    const [stuck, fresh] = await (
      await list()
    ).findAllByTestId("coord-followup");
    await user.click(within(stuck!).getByRole("button"));
    expect(
      within(stuck!).getByTestId("coord-followup-start")
    ).toHaveTextContent(/^Start a session…$/);
    await user.click(within(fresh!).getByRole("button"));
    expect(
      within(fresh!).getByTestId("coord-followup-start")
    ).toHaveTextContent("Start a session anyway…");
  });

  it("puts one back with a reason", async () => {
    const user = userEvent.setup();
    now = { state: "fixing", resolution_pr: "acme/widgets#1234" };
    window.history.replaceState(null, "", "?tab=fixing");
    render(<CoordPlanFollowupsPage />);
    const detail = await openFirst(user);
    await user.click(detail.getByTestId("coord-followup-reopen"));
    await user.type(
      detail.getByTestId("coord-followup-reason"),
      "the pull request was given up"
    );
    await user.click(detail.getByTestId("coord-followup-reason-confirm"));
    await waitFor(() =>
      expect(post).toHaveBeenCalledWith(
        "/api/v1/plan-library/edges/old/resolution",
        { resolution: "open", resolution_note: "the pull request was given up" }
      )
    );
  });
});

describe("starting a session", () => {
  it("opens the form filled in, tied to no plan, and marks the row only once it was requested", async () => {
    const user = userEvent.setup();
    render(<CoordPlanFollowupsPage />);
    const detail = await openFirst(user);
    await user.click(detail.getByTestId("coord-followup-start"));
    await screen.findByTestId("spawn-modal");
    const props = spawnProps.mock.lastCall?.[0] as {
      instructions: string;
      onSuccess: (agent: object) => void;
    };
    expect(props.instructions).toContain(LONG_NOTE);
    expect(props.instructions).toContain("- acme/widgets:backend/app/a.py:17");
    expect(props).not.toHaveProperty("planSlug");
    expect(detail.queryByTestId("coord-followup-started")).toBeNull();

    act(() => props.onSuccess({}));
    expect(detail.getByTestId("coord-followup-started")).toHaveTextContent(
      "Session requested. This stays under “Not picked up” until the session has a pull request"
    );
  });

  it("copies the instructions for a session that already runs", async () => {
    const user = userEvent.setup();
    const write = vi
      .spyOn(navigator.clipboard, "writeText")
      .mockResolvedValue(undefined);
    render(<CoordPlanFollowupsPage />);
    const detail = await openFirst(user);
    await user.click(detail.getByTestId("coord-followup-copy"));
    expect(write).toHaveBeenCalledWith(expect.stringContaining(LONG_NOTE));
    expect(toasts.success).toHaveBeenCalledWith("Instructions copied.");
    expect(screen.queryByTestId("spawn-modal")).toBeNull();
  });
});

describe("closed", () => {
  it("shows the commit that fixed it, and the order it is really in", async () => {
    const user = userEvent.setup();
    window.history.replaceState(null, "", "?tab=resolved");
    store = (qs) =>
      qs.get("state") === "resolved"
        ? page([
            row({
              state: "already_fixed",
              resolution_commit: "0026623608b1aaaa",
              resolved_at: daysAgo(8),
            }),
          ])
        : defaultStore(qs);
    render(<CoordPlanFollowupsPage />);
    const detail = await openFirst(user);
    expect(detail.getByTestId("coord-followup-resolution")).toHaveTextContent(
      "Already fixed by commit 0026623608b1"
    );
    expect(screen.getByTestId("coord-followups-list")).toHaveTextContent(
      "By the plan that left them, in the order they were recorded"
    );
  });

  it("is opened again with a reason", async () => {
    const user = userEvent.setup();
    window.history.replaceState(null, "", "?tab=resolved");
    store = (qs) =>
      qs.get("state") === "resolved"
        ? page([row({ state: "dismissed", resolved_at: daysAgo(3) })])
        : defaultStore(qs);
    render(<CoordPlanFollowupsPage />);
    const detail = await openFirst(user);
    expect(detail.queryByTestId("coord-followup-start")).toBeNull();
    await user.click(detail.getByTestId("coord-followup-reopen"));
    expect(detail.getByTestId("coord-followup-reason-confirm")).toBeDisabled();
    await user.type(
      detail.getByTestId("coord-followup-reason"),
      "it broke again"
    );
    await user.click(detail.getByTestId("coord-followup-reason-confirm"));
    await waitFor(() =>
      expect(post).toHaveBeenCalledWith(
        "/api/v1/plan-library/edges/e1/resolution",
        { resolution: "open", resolution_note: "it broke again" }
      )
    );
    expect(
      await screen.findByTestId("coord-followups-change")
    ).toBeInTheDocument();
  });
});

describe("closing without a fix", () => {
  async function close(user: ReturnType<typeof userEvent.setup>, why: string) {
    const detail = await openFirst(user);
    await user.click(detail.getByTestId("coord-followup-dismiss"));
    await user.type(detail.getByTestId("coord-followup-reason"), why);
    await user.click(detail.getByTestId("coord-followup-reason-confirm"));
    return detail;
  }

  it("sends nothing while the reason is blank", async () => {
    const user = userEvent.setup();
    render(<CoordPlanFollowupsPage />);
    const detail = await close(user, "   ");
    expect(detail.getByTestId("coord-followup-reason-confirm")).toBeDisabled();
    expect(post).not.toHaveBeenCalled();
  });

  it("sends the reason, reads again, and can be undone in place", async () => {
    const user = userEvent.setup();
    render(<CoordPlanFollowupsPage />);
    await close(user, "superseded by the rewrite");
    await waitFor(() =>
      expect(post).toHaveBeenCalledWith(
        "/api/v1/plan-library/edges/e1/resolution",
        {
          resolution: "dismissed",
          resolution_note: "superseded by the rewrite",
        }
      )
    );
    const change = await screen.findByTestId("coord-followups-change");
    expect(change).toHaveTextContent("Closed without a fix: The list door");

    await user.click(screen.getByTestId("coord-followups-undo"));
    await waitFor(() => expect(post).toHaveBeenCalledTimes(2));
    expect(post.mock.calls[1]?.[1]).toMatchObject({ resolution: "open" });
    await waitFor(() =>
      expect(screen.queryByTestId("coord-followups-change")).toBeNull()
    );
  });

  it.each([
    [
      { state: "fixing", resolution_pr: "acme/widgets#9" },
      "acme/widgets#9 is fixing it now",
    ],
    [{ state: "claimed" }, "a plan has taken it over"],
    [
      { state: "dismissed", resolution_note: "somebody else's reason" },
      "it has been closed in another way since",
    ],
    [new Error("503"), "could not be read, so nothing was changed"],
  ])(
    "is not undone when it is no longer what was closed: %o",
    async (is, why) => {
      const user = userEvent.setup();
      render(<CoordPlanFollowupsPage />);
      await close(user, "stale");
      now = is;
      await user.click(await screen.findByTestId("coord-followups-undo"));
      await waitFor(() =>
        expect(toasts.error).toHaveBeenCalledWith(expect.stringContaining(why))
      );
      expect(post).toHaveBeenCalledTimes(1);
    }
  );

  it("says so in a message too when a save fails after the row is gone", async () => {
    const user = userEvent.setup();
    let fail = (_: Error) => {};
    post.mockReturnValue(new Promise((_, reject) => (fail = reject)));
    render(<CoordPlanFollowupsPage />);
    await close(user, "stale");
    await user.click(screen.getByTestId("coord-followups-view-fixing"));
    await act(async () => fail(new Error("503")));
    expect(toasts.error).toHaveBeenCalledWith(
      "Not saved: The list door answers 504 on 5 of 8 reads. 503"
    );
  });

  it("reads the tab on screen when the save answers after a tab change", async () => {
    const user = userEvent.setup();
    let answer = (_: unknown) => {};
    post.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    render(<CoordPlanFollowupsPage />);
    await close(user, "stale");
    await user.click(screen.getByTestId("coord-followups-view-fixing"));
    await (await list()).findByText(/Held by a pull request, number old/);
    answer({ changed: true });
    await screen.findByTestId("coord-followups-change");
    expect(
      await (await list()).findByText(/Held by a pull request, number old/)
    ).toBeInTheDocument();
    expect((await list()).queryByText(/The list door answers/)).toBeNull();
  });

  it("leaves the form after a save even when the next read fails", async () => {
    const user = userEvent.setup();
    render(<CoordPlanFollowupsPage />);
    await (await list()).findByTestId("coord-followup");
    post.mockImplementation(async () => {
      store = () => new Error("503");
    });
    await close(user, "stale");
    await screen.findByTestId("coord-followups-failed");
    expect(screen.queryByTestId("coord-followup-reason-form")).toBeNull();
  });

  it("does not call the whole list empty when a later page was emptied", async () => {
    const user = userEvent.setup();
    store = (qs) =>
      qs.has("cursor") ? page([], { total: 0 }) : defaultStore(qs);
    render(<CoordPlanFollowupsPage />);
    await user.click(await screen.findByTestId("coord-followups-page-next"));
    expect(
      await screen.findByTestId("coord-followups-empty")
    ).toHaveTextContent("Nothing is left on this page");
  });

  it("keeps the typed reason and says why when it is refused", async () => {
    const user = userEvent.setup();
    post.mockRejectedValue(new Error("POST failed: 409 - conflict"));
    render(<CoordPlanFollowupsPage />);
    const detail = await close(user, "stale");
    expect(
      await detail.findByTestId("coord-followup-reason-error")
    ).toHaveTextContent("It was not saved: POST failed: 409");
    expect(detail.getByTestId("coord-followup-reason")).toHaveValue("stale");
    expect(screen.queryByTestId("coord-followups-change")).toBeNull();
  });
});

describe("a failed read", () => {
  it("is never an empty list", async () => {
    store = () => new Error("503");
    render(<CoordPlanFollowupsPage />);
    expect(
      await screen.findByTestId("coord-followups-failed")
    ).toHaveTextContent("The follow-ups could not be read.");
    expect(screen.queryByTestId("coord-followups-empty")).toBeNull();
    await waitFor(() =>
      expect(
        screen.getByTestId("coord-plan-followups-health")
      ).toHaveTextContent("How many follow-ups are waiting could not be read")
    );
  });

  it("keeps the rows of the last good read, marked", async () => {
    const user = userEvent.setup();
    render(<CoordPlanFollowupsPage />);
    await (await list()).findByTestId("coord-followup");
    store = () => new Error("503");
    await user.click(screen.getByTestId("coord-followups-refresh"));
    expect(
      await screen.findByTestId("coord-followups-failed")
    ).toHaveTextContent("This list may be out of date.");
    expect((await list()).getByTestId("coord-followup")).toBeInTheDocument();
  });
});
