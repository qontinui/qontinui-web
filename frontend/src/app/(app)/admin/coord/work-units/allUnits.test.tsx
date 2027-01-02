/**
 * `/admin/coord/work-units?tab=all` — every unit, and an honest word on how
 * much of the list the page holds.
 *
 * Replaces the page tests of the list before it had tabs (corpusWalk,
 * windowCaveats, bodySignalFilters, difficultyFilter). What they guarded is
 * here: the walk to the end, every filter on every page of it, no "all" and
 * no "none" over a part of the list, a count that is never made up, and a
 * narrowing that is not put on coord. Given up with their controls: the
 * scanner chips, the two ingest orders and "least recently updated".
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  indexDifficulty,
  type DifficultyIndex,
} from "@/components/admin/coord/planDifficulty";

const get = vi.fn();
const address = { params: "tab=all" };
let difficultyIndex: DifficultyIndex = { state: "pending" };

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => "/admin/coord/work-units",
  useSearchParams: () => new URLSearchParams(address.params),
  useParams: () => ({}),
}));

vi.mock("./usePlanDifficulty", () => ({
  usePlanDifficulty: () => ({
    index: difficultyIndex,
    refresh: () => Promise.resolve(),
  }),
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

const LIMIT = 500;

function unit(slug: string, extra: Record<string, unknown> = {}) {
  return {
    slug,
    title: `Title ${slug}`,
    status: "shipped",
    authored_at: `${slug.slice(0, 10)}T00:00:00Z`,
    created_at: "2026-08-01T00:00:00Z",
    updated_at: "2026-09-19T12:00:00Z",
    ...extra,
  };
}

const FIRST = [unit("2026-09-19-first-a"), unit("2026-09-18-first-b")];
const OLD = unit("2026-09-01-an-old-quiet-plan");
const CURSOR = {
  after_authored_at: "2026-09-18T00:00:00Z",
  after_slug: "2026-09-18-first-b",
};

const OVERVIEW = {
  row_count: 2400,
  facets: {
    by_status: { shipped: 2300, blocked: 100 },
    by_status_truncated: false,
  },
};

type Answer = (url: string) => unknown;

/** Two pages by default; `second` answers the one after the cursor. */
function serve({
  overview = () => OVERVIEW,
  first = () => ({
    order: "authored_desc",
    work_units: FIRST,
    next_cursor: CURSOR,
  }),
  second = () => ({
    order: "authored_desc",
    work_units: [OLD],
    next_cursor: null,
  }),
}: { overview?: Answer; first?: Answer; second?: Answer } = {}) {
  get.mockImplementation(async (url: string) => {
    if (url.endsWith("/plans/overview")) return overview(url);
    if (url.includes("include_live_sessions"))
      return { order: "authored_desc", work_units: [], next_cursor: null };
    return url.includes("after_slug=") ? second(url) : first(url);
  });
}

function deferred() {
  let resolve!: (body: unknown) => void;
  const promise = new Promise((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

/** The reads of this list; the groups and an opened row ask with sessions. */
const listCalls = () =>
  get.mock.calls
    .map((c) => String(c[0]))
    .filter(
      (u) =>
        u.includes("/operations/plans?") && !u.includes("include_live_sessions")
    );
const shown = () =>
  screen
    .queryAllByTestId("coord-plan-card")
    .map((el) => el.getAttribute("data-row-key"));
const readState = () => screen.getByTestId("coord-work-units-read-state");

async function pick(
  user: ReturnType<typeof userEvent.setup>,
  select: string,
  option: string | RegExp
) {
  await user.click(screen.getByTestId(`coord-work-units-${select}-select`));
  await user.click(await screen.findByRole("option", { name: option }));
}

beforeEach(() => {
  get.mockReset();
  address.params = "tab=all";
  difficultyIndex = { state: "pending" };
  window.localStorage.clear();
});

describe("how much of the list is read", () => {
  it("shows the first page at once, with how far the read has come", async () => {
    const second = deferred();
    serve({ second: () => second.promise });
    render(<CoordWorkUnitsListPage />);

    await screen.findByText(/first-a/);
    expect(readState()).toHaveTextContent(
      "2 of 2,400 read so far. More follow."
    );

    await act(async () => {
      second.resolve({
        order: "authored_desc",
        work_units: [OLD],
        next_cursor: null,
      });
    });
    await waitFor(() => expect(shown()).toHaveLength(3));
    expect(readState()).toHaveTextContent(/^3 work units, read /);
    expect(listCalls()[0]).toContain("order=authored_desc");
    expect(listCalls()[1]).toContain(`after_slug=${CURSOR.after_slug}`);
  });

  it("says how long it takes before the first page has come", async () => {
    const first = deferred();
    serve({ first: () => first.promise });
    render(<CoordWorkUnitsListPage />);
    await waitFor(() =>
      expect(readState()).toHaveTextContent(
        "Reading 2,400 work units. The first ones come in a few seconds, the whole list takes a minute or two."
      )
    );
    expect(screen.queryByTestId("coord-work-units-empty")).toBeNull();
    await act(async () => {
      first.resolve({ work_units: [] });
    });
  });

  it("keeps the rows when a later page fails, and says that older work is missing", async () => {
    serve({
      second: () => {
        throw new Error("HTTP 502");
      },
    });
    render(<CoordWorkUnitsListPage />);
    await waitFor(() =>
      expect(readState()).toHaveTextContent("Only 2 of 2,400 could be read")
    );
    expect(readState()).toHaveTextContent("HTTP 502");
    expect(readState()).toHaveTextContent("The rest is missing here.");
    expect(shown()).toHaveLength(2);
  });

  it("names no total when coord's count could not be read", async () => {
    serve({
      overview: () => {
        throw new Error("HTTP 503");
      },
      second: () => {
        throw new Error("HTTP 502");
      },
    });
    render(<CoordWorkUnitsListPage />);
    await waitFor(() =>
      expect(readState()).toHaveTextContent("Only 2 could be read")
    );
  });

  it("does not replace a whole list by a later read that was cut short", async () => {
    let calls = 0;
    serve({
      second: () => {
        calls += 1;
        if (calls > 1) throw new Error("HTTP 502");
        return { order: "authored_desc", work_units: [OLD], next_cursor: null };
      },
    });
    const user = userEvent.setup();
    render(<CoordWorkUnitsListPage />);
    await waitFor(() => expect(shown()).toHaveLength(3));

    await user.click(screen.getByTestId("coord-work-units-refresh"));
    expect(
      await screen.findByTestId("coord-work-units-error")
    ).toHaveTextContent(
      "The last refresh failed. This list may be out of date."
    );
    expect(shown()).toHaveLength(3);
  });

  it("one full page of 'recently updated' says how far back it goes, and is not walked", async () => {
    serve({
      first: (url) =>
        url.includes("order=updated_desc")
          ? {
              order: "updated_desc",
              work_units: Array.from({ length: LIMIT }, (_, i) =>
                unit(`2026-09-10-unit-${i}`)
              ),
              next_cursor: CURSOR,
            }
          : { order: "authored_desc", work_units: FIRST, next_cursor: null },
    });
    const user = userEvent.setup();
    render(<CoordWorkUnitsListPage />);
    await screen.findByText(/first-a/);
    await pick(user, "sort", "Recently updated");

    await waitFor(() =>
      expect(readState()).toHaveTextContent(/^The 500 last updated, back to /)
    );
    expect(readState()).toHaveTextContent(
      "Anything older is not in this order."
    );
    const calls = listCalls().filter((u) => u.includes("order=updated_desc"));
    expect(calls).toHaveLength(1);
    // Fifty rows at a time.
    expect(shown()).toHaveLength(50);
    await user.click(screen.getByTestId("coord-work-units-more"));
    expect(shown()).toHaveLength(100);
  });

  it("a coord that does not know the order gets one read, and the page says what it is", async () => {
    serve({
      first: () => ({
        work_units: Array.from({ length: LIMIT }, (_, i) =>
          unit(`2026-09-10-unit-${i}`)
        ),
      }),
    });
    render(<CoordWorkUnitsListPage />);
    await waitFor(() =>
      expect(readState()).toHaveTextContent(/^The 500 last updated/)
    );
    expect(listCalls()).toHaveLength(1);
  });

  it("another order of the same list does not read it again", async () => {
    serve();
    const user = userEvent.setup();
    render(<CoordWorkUnitsListPage />);
    await waitFor(() => expect(shown()).toHaveLength(3));
    await pick(user, "sort", "Oldest first");
    expect(shown()[0]).toBe(OLD.slug);
    expect(listCalls()).toHaveLength(2);
  });

  it("going back to an order that was read shows it at once, without another walk", async () => {
    serve({
      first: (url) =>
        url.includes("order=updated_desc")
          ? {
              order: "updated_desc",
              work_units: Array.from({ length: LIMIT }, (_, i) =>
                unit(`2026-09-10-unit-${i}`)
              ),
            }
          : {
              order: "authored_desc",
              work_units: FIRST,
              next_cursor: CURSOR,
            },
    });
    const user = userEvent.setup();
    render(<CoordWorkUnitsListPage />);
    await waitFor(() => expect(shown()).toHaveLength(3));
    await pick(user, "sort", "Recently updated");
    await waitFor(() => expect(shown()).toHaveLength(50));
    const before = listCalls().length;
    await pick(user, "sort", "Newest first");
    await waitFor(() => expect(shown()).toHaveLength(3));
    expect(readState()).toHaveTextContent(/^3 work units, read /);
    expect(listCalls()).toHaveLength(before);
  });

  it("leaving the tab during the first read does not throw it away", async () => {
    const second = deferred();
    serve({ second: () => second.promise });
    const { rerender } = render(<CoordWorkUnitsListPage key="same" />);
    await screen.findByText(/first-a/);
    await waitFor(() => expect(listCalls()).toHaveLength(2));
    address.params = "tab=blocked";
    rerender(<CoordWorkUnitsListPage key="same" />);
    await act(async () => {
      second.resolve({
        order: "authored_desc",
        work_units: [OLD],
        next_cursor: null,
      });
    });
    address.params = "tab=all";
    rerender(<CoordWorkUnitsListPage key="same" />);
    await waitFor(() => expect(shown()).toHaveLength(3));
    expect(listCalls()).toHaveLength(2);
  });

  it("does not call work undated whose name carries the date", async () => {
    serve({
      first: () => ({
        order: "authored_desc",
        work_units: [
          unit("2026-09-19-dated-by-name", { authored_at: null }),
          unit("loose", { authored_at: null }),
        ],
        next_cursor: null,
      }),
    });
    render(<CoordWorkUnitsListPage />);
    await waitFor(() =>
      expect(readState()).toHaveTextContent(
        "1 without a written date come last."
      )
    );
  });

  it("a retry after a failed first read shows its progress, not the old failure", async () => {
    const second = deferred();
    let calls = 0;
    serve({
      first: () => {
        calls += 1;
        if (calls === 1) throw new Error("HTTP 504");
        return {
          order: "authored_desc",
          work_units: FIRST,
          next_cursor: CURSOR,
        };
      },
      second: () => second.promise,
    });
    const user = userEvent.setup();
    render(<CoordWorkUnitsListPage />);
    await screen.findByTestId("coord-work-units-unknown");
    await user.click(screen.getByTestId("coord-work-units-refresh"));
    await waitFor(() => expect(readState()).toHaveTextContent("read so far"));
    expect(screen.queryByTestId("coord-work-units-error")).toBeNull();
    await act(async () => {
      second.resolve({ order: "authored_desc", work_units: [OLD] });
    });
  });

  it("does not pass off the newest rows as the oldest while the read runs", async () => {
    const second = deferred();
    serve({ second: () => second.promise });
    const user = userEvent.setup();
    render(<CoordWorkUnitsListPage />);
    await screen.findByText(/first-a/);
    await pick(user, "sort", "Oldest first");
    expect(shown()).toHaveLength(0);
    expect(readState()).toHaveTextContent(
      "This order is shown once all are read."
    );
    await act(async () => {
      second.resolve({
        order: "authored_desc",
        work_units: [OLD],
        next_cursor: null,
      });
    });
    await waitFor(() => expect(shown()[0]).toBe(OLD.slug));
  });

  it("leaving out the pull requests holds on every page, and a late page of the old question is dropped", async () => {
    const late = deferred();
    serve({
      second: (url) =>
        url.includes("exclude_slug_prefix=")
          ? { order: "authored_desc", work_units: [OLD], next_cursor: null }
          : late.promise,
    });
    const user = userEvent.setup();
    render(<CoordWorkUnitsListPage />);
    await screen.findByText(/first-a/);
    const before = listCalls().length;
    await user.click(screen.getByText("More filters"));
    await pick(user, "shepherd", "Without them");
    await waitFor(() => expect(shown()).toHaveLength(3));
    await act(async () => {
      late.resolve({
        order: "authored_desc",
        work_units: [unit("2026-08-01-of-the-old-question")],
        next_cursor: null,
      });
    });

    const walk = listCalls().slice(before);
    expect(walk).toHaveLength(2);
    expect(walk[0]).not.toContain("after_slug=");
    for (const url of walk) {
      expect(url).toContain("exclude_slug_prefix=shepherd-");
    }
    expect(screen.queryByText(/old-question/)).toBeNull();
  });
});

describe("search", () => {
  it("says 'not found' only of what was read, and finds it once it arrives", async () => {
    address.params = "q=quiet";
    const second = deferred();
    serve({ second: () => second.promise });
    render(<CoordWorkUnitsListPage />);
    expect(
      await screen.findByText("Not found in the 2 read so far. Still looking.")
    ).toBeInTheDocument();
    await act(async () => {
      second.resolve({
        order: "authored_desc",
        work_units: [OLD],
        next_cursor: null,
      });
    });
    await waitFor(() => expect(shown()).toEqual([OLD.slug]));
  });

  it("says 'no match' after a whole read, and less after a part of one", async () => {
    address.params = "q=nowhere";
    serve();
    const { unmount } = render(<CoordWorkUnitsListPage />);
    await screen.findByText("No work unit here matches “nowhere”.");
    unmount();

    serve({
      second: () => {
        throw new Error("HTTP 502");
      },
    });
    render(<CoordWorkUnitsListPage />);
    await screen.findByText("Nothing found in the part that was read.");
  });

  it("asks coord for a name directly, so it need not wait for the whole list", async () => {
    address.params = `q=${OLD.slug}`;
    const second = deferred();
    serve({
      first: (url) =>
        url.includes("slug_prefix=")
          ? { order: "authored_desc", work_units: [OLD], next_cursor: null }
          : {
              order: "authored_desc",
              work_units: FIRST,
              next_cursor: CURSOR,
            },
      second: () => second.promise,
    });
    render(<CoordWorkUnitsListPage />);
    await waitFor(() => expect(shown()).toEqual([OLD.slug]));
    expect(readState()).toHaveTextContent("read so far");
    await act(async () => {
      second.resolve({ order: "authored_desc", work_units: [] });
    });
  });

  it("a broad name is asked for once, not walked beside the whole list", async () => {
    address.params = "q=2026-0";
    const second = deferred();
    const asked: string[] = [];
    serve({
      first: (url) => {
        asked.push(url);
        return {
          order: "authored_desc",
          work_units: FIRST,
          next_cursor: CURSOR,
        };
      },
      second: (url: string) => {
        asked.push(url);
        return second.promise;
      },
    });
    render(<CoordWorkUnitsListPage />);
    await waitFor(() =>
      expect(readState()).toHaveTextContent(
        "Of the names that start with “2026-0”, only the first 500 were read."
      )
    );
    expect(asked.filter((u) => u.includes("slug_prefix=2026-0"))).toHaveLength(
      1
    );
  });
});

describe("filters over the rows read", () => {
  const ROWS = [
    unit("2026-09-12-with", { has_body: true }),
    unit("2026-09-11-without", { has_body: false }),
    unit("2026-09-10-unsure", { has_body: "unknown" }),
  ];
  const one = () => ({
    order: "authored_desc",
    work_units: ROWS,
    next_cursor: null,
  });

  it("filters on the plan document, keeps the counts, and 'not known' is its own answer", async () => {
    serve({ first: one });
    const user = userEvent.setup();
    render(<CoordWorkUnitsListPage />);
    await waitFor(() => expect(shown()).toHaveLength(3));
    await user.click(screen.getByText("More filters"));
    const chip = (v: string) =>
      screen.getByTestId(`coord-work-units-has-body-filter-${v}`);
    await user.click(chip("unknown"));
    expect(shown()).toEqual(["2026-09-10-unsure"]);
    expect(chip("yes")).toHaveTextContent("1");
    expect(chip("no")).toHaveTextContent("1");
    expect(readState()).toHaveTextContent("1 found.");
  });

  it("counts no plan documents when the rows came without that word", async () => {
    serve({
      first: () => ({
        order: "authored_desc",
        work_units: FIRST,
        next_cursor: null,
      }),
    });
    const user = userEvent.setup();
    render(<CoordWorkUnitsListPage />);
    await waitFor(() => expect(shown()).toHaveLength(2));
    await user.click(screen.getByText("More filters"));
    expect(
      screen.getByTestId("coord-work-units-has-body-filter-no")
    ).not.toHaveTextContent("0");
  });

  it("filters on difficulty, and a unit without a rating is unrated, not low", async () => {
    const base = {
      source_repo: "notes/plans",
      difficulty_source: "computed" as const,
      difficulty_rubric_version: 1,
    };
    difficultyIndex = indexDifficulty({
      items: [
        {
          ...base,
          id: "1",
          slug: "2026-09-12-with",
          work_unit_slug: "2026-09-12-with",
          difficulty: "low",
          difficulty_conceptual: "low",
          difficulty_implementation: "low",
        },
      ],
      count: 1,
      rerated: 0,
      rerate_pending: 0,
      rerate_failed_reason: null,
      rubric_version: 1,
      model_tiers: { high: "a", medium: "b", low: "c" },
    });
    serve({ first: one });
    const user = userEvent.setup();
    render(<CoordWorkUnitsListPage />);
    await waitFor(() => expect(shown()).toHaveLength(3));
    await user.click(screen.getByText("More filters"));
    await pick(user, "difficulty", "Low difficulty");
    expect(shown()).toEqual(["2026-09-12-with"]);
    await pick(user, "difficulty", "Unrated");
    expect(shown()).toEqual(["2026-09-11-without", "2026-09-10-unsure"]);
    await pick(user, "difficulty", "Medium difficulty");
    expect(screen.getByTestId("coord-work-units-empty")).toHaveTextContent(
      "No work unit matches these filters."
    );
  });

  it("offers no difficulty filter on ratings it does not have", async () => {
    difficultyIndex = { state: "failed", reason: "HTTP 503" };
    serve({ first: one });
    const user = userEvent.setup();
    render(<CoordWorkUnitsListPage />);
    await waitFor(() => expect(shown()).toHaveLength(3));
    await user.click(screen.getByText("More filters"));
    expect(
      screen.getByTestId("coord-work-units-difficulty-select")
    ).toBeDisabled();
    expect(
      screen.getByTestId("coord-work-units-difficulty-unknown")
    ).toBeInTheDocument();
  });

  it("puts coord's own count beside each status", async () => {
    serve({ first: one });
    const user = userEvent.setup();
    render(<CoordWorkUnitsListPage />);
    await waitFor(() => expect(shown()).toHaveLength(3));
    await pick(user, "status", "Blocked (100)");
    await waitFor(() =>
      expect(listCalls().some((u) => u.includes("status=blocked"))).toBe(true)
    );
  });
});
