/**
 * The tab "Session groups" — the list says which subprojects have stopped,
 * counts every view from coord's own totals, and never renders an unanswered
 * read as an empty list (plan
 * `2026-11-08-subprojects-group-sessions-gates-and-plans-and-say-why-one-stalled`
 * Phase 6, D12; style guide R1, R2, R5, R6).
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type {
  SubprojectListResponse,
  SubprojectSummary,
} from "@/lib/api/operations/coordSubprojects";

const fetchSubprojects = vi.fn();
vi.mock("@/lib/api/operations/coordSubprojects", () => ({
  fetchSubprojects: (...args: unknown[]) => fetchSubprojects(...args),
}));

let mockTab: string | null = null;
const replace = vi.fn();
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(mockTab ? { tab: mockTab } : {}),
  useRouter: () => ({ replace, push: vi.fn() }),
  usePathname: () => "/admin/coord/subprojects",
}));

vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    ...rest
  }: {
    href: string;
    children: React.ReactNode;
  }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

import { SessionGroups } from "./SessionGroups";
import {
  SUBPROJECTS_COUNTS_POLL_MS,
  SUBPROJECTS_ROWS_POLL_MS,
} from "../_hooks/useSubprojectsList";

function summary(over: Partial<SubprojectSummary> = {}): SubprojectSummary {
  return {
    id: "6f1c2d3e-4a5b-4c6d-8e7f-0a1b2c3d4e5f",
    slug: "dashboards",
    title: "dashboards-and-presentation",
    title_source: "root_session",
    goal: null,
    origin: "operator_prompt",
    status: "open",
    merged_into: null,
    root_agent_session_id: null,
    created_at: "2026-11-01T00:00:00Z",
    updated_at: "2026-11-08T00:00:00Z",
    closed_at: null,
    headline: "stalled",
    top_reason: {
      kind: "gate_dependency_unowned",
      summary: "Waiting on qontinui-runner#2569, whose author session closed",
      refs: [],
      detail: null,
    },
    reasons_count: 2,
    sessions: { live: 0, total: 3 },
    work_units: { total: 2, open: 1 },
    last_activity_at: "2026-11-08T00:00:00Z",
    verdict_as_of: "2026-11-08T15:00:00Z",
    ...over,
  };
}

function page(
  items: SubprojectSummary[],
  total: number | null
): SubprojectListResponse {
  return {
    items,
    next_cursor: null,
    truncated: false,
    total,
    unattached_units: { count: 4, by_class: { stalled: 1, not_started: 3 } },
    generated_at: "2026-11-08T15:01:00Z",
  };
}

const NOT_DONE = [
  "needs_you",
  "stalled",
  "working",
  "waiting",
  "unknown",
] as const;

/** coord's `counts` facet over `totals` (a missing headline counts 0). */
function facetOf(totals: Partial<Record<string, number | null>>) {
  const n = (k: string) => totals[k] ?? 0;
  return {
    by_headline: {
      needs_you: n("needs_you"),
      stalled: n("stalled"),
      working: n("working"),
      waiting: n("waiting"),
      done: n("done"),
      unknown: n("unknown"),
    },
    folded: { one_off: 0, scheduled: 0, merged: 0 },
    as_of: "2026-11-08T15:00:00Z",
  };
}

/**
 * Answer each read by its filter. A `limit=1` read with no headline is a
 * SCOPE read and carries the `counts` facet (unless `facet: false`, an older
 * coord); a `limit=1` read with a headline is that view's own count; any
 * other read is rows — `rows[view]` for the first page, with
 * `cursors[view]` as its next cursor, and `rows["<view>@<cursor>"]` for the
 * page after it. Open's one read (`exclude_headline=done`) is the `open`
 * view; `refuseExclude` answers it as a coord without the parameter does —
 * `400 {"error": "unknown_query_parameter", "unknown": ["exclude_headline"]}` —
 * in the shape the browser receives it. In production that is `"flat"`: the
 * backend's `error_handler` spreads coord's fields onto the top level of its
 * envelope, beside its own `message`, `timestamp` and `path`. `"nested"` is
 * the same object under `detail`, as an app without that handler serves it.
 */
function route(
  totals: Partial<Record<string, number | null>>,
  rows: Partial<Record<string, SubprojectSummary[]>> = {},
  opts: {
    facet?: boolean;
    cursors?: Partial<Record<string, string>>;
    refuseExclude?: "flat" | "nested";
    /** The rows reads' `topics_status`; absent (an older coord) when unset. */
    topicsStatus?: string;
  } = {}
) {
  const topics =
    opts.topicsStatus === undefined ? {} : { topics_status: opts.topicsStatus };
  fetchSubprojects.mockImplementation(async (query: URLSearchParams) => {
    const headline = query.get("headline");
    const excludesDone = query.get("exclude_headline") === "done";
    if (excludesDone && opts.refuseExclude) {
      const refusal = {
        error: "unknown_query_parameter",
        unknown: ["exclude_headline"],
      };
      const body =
        opts.refuseExclude === "flat"
          ? {
              ...refusal,
              message: "unknown_query_parameter",
              timestamp: 1_799_000_000,
              path: `http://localhost/api/v1/operations/subprojects?${query.toString()}`,
            }
          : { detail: refusal };
      throw new Error(
        `GET /api/v1/operations/subprojects?${query.toString()} failed: 400 - ${JSON.stringify(body)}`
      );
    }
    if (query.get("limit") === "1") {
      if (headline !== null) return page([], totals[headline] ?? 0);
      const scopeTotal =
        query.get("status") === "all"
          ? (totals.all ?? 0)
          : NOT_DONE.reduce((sum, h) => sum + (totals[h] ?? 0), 0);
      return opts.facet === false
        ? page([], scopeTotal)
        : { ...page([], scopeTotal), counts: facetOf(totals) };
    }
    const view = headline ?? (excludesDone ? "open" : "all");
    const cursor = query.get("cursor");
    if (cursor)
      return {
        ...page(rows[`${view}@${cursor}`] ?? [], totals[view] ?? 0),
        ...topics,
      };
    return {
      ...page(rows[view] ?? [], totals[view] ?? 0),
      next_cursor: opts.cursors?.[view] ?? null,
      ...topics,
    };
  });
}

function queries(): string[] {
  return fetchSubprojects.mock.calls.map((c) =>
    (c[0] as URLSearchParams).toString()
  );
}

function tabCount(tab: string): HTMLElement {
  return screen.getByTestId(`coord-subprojects-tab-${tab}`);
}

/** A tab's count note: its count's hover title (`null` when current). */
function noteOf(tab: string): string | null {
  return tabCount(tab).querySelector("[title]")?.getAttribute("title") ?? null;
}

const CALM = {
  needs_you: 0,
  stalled: 0,
  working: 1,
  waiting: 2,
  done: 5,
  all: 8,
  unknown: 0,
};

describe("/admin/coord/subprojects", () => {
  beforeEach(() => {
    fetchSubprojects.mockReset();
    replace.mockReset();
    mockTab = null;
  });

  it("opens on Open with a red strip and live tab counts when anything is stalled", async () => {
    route({ ...CALM, stalled: 2, needs_you: 1 }, { open: [summary()] });
    render(<SessionGroups pageTabs={null} />);
    const strip = await screen.findByTestId("coord-subprojects-strip");
    await waitFor(() =>
      expect(strip).toHaveTextContent(
        "1 group needs you · 2 groups have stalled"
      )
    );
    expect(within(tabCount("stalled")).getByText("2")).toBeInTheDocument();
    // Open is every headline but done: 1 + 2 + 1 + 2 + 0.
    expect(within(tabCount("open")).getByText("6")).toBeInTheDocument();
    // Open is the default view: no tab parameter reads it, in ONE read.
    await waitFor(() =>
      expect(queries()).toContain("status=open&exclude_headline=done&limit=100")
    );
    expect(
      screen.getByTestId("coord-subprojects-unattached")
    ).toHaveTextContent(
      "Work units that belong to no subproject: 4 (stalled 1, not started 3)"
    );
    expect(
      await screen.findByTestId("coord-subproject-row")
    ).toBeInTheDocument();
  });

  it("reads every count from coord's facet in two reads, and Open's rows in ONE", async () => {
    route({ ...CALM, stalled: 2 });
    render(<SessionGroups pageTabs={null} />);
    await waitFor(() =>
      expect(within(tabCount("stalled")).getByText("2")).toBeInTheDocument()
    );
    expect(
      queries()
        .filter((q) => q.endsWith("limit=1"))
        .sort()
    ).toEqual(["status=all&limit=1", "status=open&limit=1"]);
    expect(queries().filter((q) => q.endsWith("limit=100"))).toEqual([
      "status=open&exclude_headline=done&limit=100",
    ]);
    expect(within(tabCount("open")).getByText("5")).toBeInTheDocument();
    expect(within(tabCount("done")).getByText("5")).toBeInTheDocument();
    expect(within(tabCount("all")).getByText("8")).toBeInTheDocument();
  });

  it.each(["flat", "nested"] as const)(
    "reads Open per headline when coord refuses exclude_headline as unknown (%s body) — and keeps doing so",
    async (shape) => {
      route(
        CALM,
        {
          stalled: [summary({ title: "a-stalled-one" })],
          waiting: [
            summary({
              id: "22222222-2222-4222-8222-222222222222",
              headline: "waiting",
              title: "a-waiting-one",
            }),
          ],
        },
        { refuseExclude: shape }
      );
      render(<SessionGroups pageTabs={null} />);
      expect(await screen.findByText("a-stalled-one")).toBeInTheDocument();
      expect(screen.getByText("a-waiting-one")).toBeInTheDocument();
      // The refused parameter is not a failure of the view.
      expect(
        screen.queryByTestId("coord-subprojects-rows-stale")
      ).not.toBeInTheDocument();
      const before = queries().filter((q) =>
        q.includes("exclude_headline")
      ).length;
      expect(before).toBe(1);
      fireEvent.click(screen.getByTestId("coord-subprojects-refresh"));
      await waitFor(() =>
        expect(
          queries().filter(
            (q) => q === "status=open&headline=stalled&limit=100"
          )
        ).toHaveLength(2)
      );
      expect(
        queries().filter((q) => q.includes("exclude_headline"))
      ).toHaveLength(before);
    }
  );

  it("reads Open per headline when coord IGNORED exclude_headline — a done row in its answer proves it", async () => {
    route(CALM, {
      // What a coord that ignored the parameter answers: every open subproject.
      open: [
        summary({ title: "still-open" }),
        summary({
          id: "33333333-3333-4333-8333-333333333333",
          headline: "done",
          title: "already-done",
        }),
      ],
      stalled: [summary({ title: "still-open" })],
    });
    render(<SessionGroups pageTabs={null} />);
    expect(await screen.findByText("still-open")).toBeInTheDocument();
    expect(screen.queryByText("already-done")).not.toBeInTheDocument();
    await waitFor(() =>
      expect(queries()).toContain("status=open&headline=stalled&limit=100")
    );
    // Once fallen back, a refresh does not try the ignored parameter again.
    const tried = queries().filter((q) =>
      q.includes("exclude_headline")
    ).length;
    fireEvent.click(screen.getByTestId("coord-subprojects-refresh"));
    await waitFor(() =>
      expect(
        queries().filter((q) => q === "status=open&headline=stalled&limit=100")
      ).toHaveLength(2)
    );
    expect(
      queries().filter((q) => q.includes("exclude_headline"))
    ).toHaveLength(tried);
  });

  it("never renders an all-done first page from a coord that ignored the parameter as 'nothing open'", async () => {
    const done = (id: string, title: string) =>
      summary({ id, title, headline: "done", top_reason: null });
    route(CALM, {
      open: [
        done("11111111-1111-4111-8111-111111111111", "done-one"),
        done("22222222-2222-4222-8222-222222222222", "done-two"),
      ],
      waiting: [
        summary({
          id: "44444444-4444-4444-8444-444444444444",
          headline: "waiting",
          title: "an-open-one",
        }),
      ],
    });
    render(<SessionGroups pageTabs={null} />);
    expect(await screen.findByText("an-open-one")).toBeInTheDocument();
    expect(screen.queryByText("done-one")).not.toBeInTheDocument();
    expect(
      screen.queryByTestId("coord-subprojects-empty")
    ).not.toBeInTheDocument();
  });

  it("starts Open again per headline when a LATER page shows coord ignored the parameter", async () => {
    route(
      CALM,
      {
        open: [summary({ title: "page-one" })],
        "open@c2": [
          summary({
            id: "55555555-5555-4555-8555-555555555555",
            headline: "done",
            title: "a-done-one",
          }),
        ],
        stalled: [summary({ title: "per-headline-row" })],
      },
      { cursors: { open: "c2" } }
    );
    render(<SessionGroups pageTabs={null} />);
    await screen.findByText("page-one");
    fireEvent.click(screen.getByTestId("coord-subprojects-load-more"));
    // The pages read through the ignored parameter are no view of Open:
    // it starts again, per headline, from the first page.
    expect(await screen.findByText("per-headline-row")).toBeInTheDocument();
    expect(screen.queryByText("a-done-one")).not.toBeInTheDocument();
    expect(screen.queryByText("page-one")).not.toBeInTheDocument();
    expect(
      screen.queryByTestId("coord-subprojects-rows-paused")
    ).not.toBeInTheDocument();
  });

  it("keeps a tab chosen since when Open's later page proves the parameter was ignored", async () => {
    route(
      CALM,
      {
        open: [summary({ title: "open-page-one" })],
        stalled: [summary({ title: "per-headline-open-row" })],
        waiting: [
          summary({
            id: "66666666-6666-4666-8666-666666666666",
            headline: "waiting",
            title: "a-waiting-row",
          }),
        ],
      },
      { cursors: { open: "c2" } }
    );
    const answered = fetchSubprojects.getMockImplementation();
    let answerPageTwo: (() => void) | undefined;
    fetchSubprojects.mockImplementation(async (query: URLSearchParams) => {
      if (query.get("cursor") === "c2")
        return new Promise((resolve) => {
          answerPageTwo = () =>
            resolve(
              page(
                [
                  summary({
                    id: "77777777-7777-4777-8777-777777777777",
                    headline: "done",
                    title: "a-done-row",
                  }),
                ],
                0
              )
            );
        });
      return answered?.(query);
    });
    const { rerender } = render(<SessionGroups pageTabs={null} />);
    await screen.findByText("open-page-one");
    fireEvent.click(screen.getByTestId("coord-subprojects-load-more"));
    await waitFor(() => expect(answerPageTwo).toBeDefined());
    // The operator moves to Waiting while Open's next page is out.
    mockTab = "waiting";
    rerender(<SessionGroups pageTabs={null} />);
    expect(await screen.findByText("a-waiting-row")).toBeInTheDocument();
    // Open's page answers with a done row: Open is re-read per headline — as
    // Load more's own, older read, so it cannot replace Waiting's rows.
    await act(async () => {
      answerPageTwo?.();
    });
    await waitFor(() =>
      expect(queries()).toContain("status=open&headline=stalled&limit=100")
    );
    // Let those reads answer and settle before looking: the claim is about
    // what their settling does (nothing, here), not about a moment before it.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(screen.getByText("a-waiting-row")).toBeInTheDocument();
    expect(screen.queryByText("per-headline-open-row")).not.toBeInTheDocument();
    expect(screen.queryByText("a-done-row")).not.toBeInTheDocument();
  });

  it("calls a refusal of some OTHER parameter a failed read, not a reason to fall back", async () => {
    route(CALM, { open: [summary()] });
    const answered = fetchSubprojects.getMockImplementation();
    fetchSubprojects.mockImplementation(async (query: URLSearchParams) => {
      if (query.get("exclude_headline") === "done")
        throw new Error(
          `GET /api/v1/operations/subprojects?${query.toString()} failed: 400 - {"detail":{"error":"unknown_query_parameter","unknown":["origin"]}}`
        );
      return answered?.(query);
    });
    render(<SessionGroups pageTabs={null} />);
    // A paragraph cannot hold the fold with coord's own words.
    await waitFor(() =>
      expect(screen.getByTestId("coord-subprojects-empty").tagName).toBe("DIV")
    );
    await waitFor(() =>
      expect(screen.getByTestId("coord-subprojects-empty")).toHaveTextContent(
        /^Whether any subproject is in this view is not known/
      )
    );
    expect(queries()).not.toContain("status=open&headline=stalled&limit=100");
  });

  it("lists a stalled one-session subproject with no work units under Stalled AND Open — never folded", async () => {
    const lone = summary({
      title: "a-lone-stall",
      headline: "stalled",
      sessions: { live: 0, total: 1 },
      work_units: { total: 0, open: 0 },
    });
    route({ ...CALM, stalled: 1 }, { open: [lone], stalled: [lone] });
    const { rerender } = render(<SessionGroups pageTabs={null} />);
    expect(await screen.findByText("a-lone-stall")).toBeInTheDocument();
    expect(
      screen.queryByTestId("coord-subprojects-folded")
    ).not.toBeInTheDocument();
    mockTab = "stalled";
    rerender(<SessionGroups pageTabs={null} />);
    await waitFor(() =>
      expect(queries()).toContain("status=open&headline=stalled&limit=100")
    );
    expect(await screen.findByText("a-lone-stall")).toBeInTheDocument();
    expect(
      screen.queryByTestId("coord-subprojects-folded")
    ).not.toBeInTheDocument();
  });

  it("says a count is stale on its tab, the strip and the 'of M' line when its read fails after a success", async () => {
    mockTab = "all";
    route(CALM, { all: [summary({ title: "row-under-all" })] });
    render(<SessionGroups pageTabs={null} />);
    await screen.findByText("row-under-all");
    await waitFor(() =>
      expect(within(tabCount("all")).getByText("8")).toBeInTheDocument()
    );
    expect(noteOf("all")).toBeNull();
    expect(
      screen.getByTestId("coord-subprojects-page-count")
    ).toHaveTextContent("1 loaded of 8.");
    const answered = fetchSubprojects.getMockImplementation();
    fetchSubprojects.mockImplementation(async (query: URLSearchParams) => {
      if (query.toString() === "status=all&limit=1")
        throw new TypeError("Failed to fetch");
      return answered?.(query);
    });
    fireEvent.click(screen.getByTestId("coord-subprojects-refresh"));
    await waitFor(() =>
      expect(noteOf("all")).toEqual(
        "the last good count; the latest read failed (coord did not answer (Failed to fetch))"
      )
    );
    // The number is kept, and starred.
    expect(tabCount("all").textContent).toContain("8*");
    expect(tabCount("done").textContent).toContain("5*");
    // The views the strip's own sentence does not cover are named on it.
    expect(screen.getByTestId("coord-subprojects-strip")).toHaveTextContent(
      "Done and All are the last good counts — the latest read failed (coord did not answer (Failed to fetch))."
    );
    expect(
      screen.getByTestId("coord-subprojects-page-count")
    ).toHaveTextContent(
      "1 loaded of 8 (the last good count; its latest read failed)."
    );
    // The open scope still answered: its tabs carry nothing.
    expect(noteOf("open")).toBeNull();
  });

  it("applies an older count read that answers after a newer one failed — and calls it stale", async () => {
    mockTab = "all";
    const pending: Array<(n: number) => void> = [];
    route(CALM, { all: [] });
    const answered = fetchSubprojects.getMockImplementation();
    let allScopeReads = 0;
    fetchSubprojects.mockImplementation(async (query: URLSearchParams) => {
      if (query.toString() === "status=all&limit=1") {
        allScopeReads += 1;
        if (allScopeReads === 1)
          // The first (mount) read hangs until the test releases it.
          return new Promise((resolve) => {
            pending.push((n) => resolve({ ...page([], n), counts: null }));
          });
        throw new TypeError("Failed to fetch");
      }
      return answered?.(query);
    });
    render(<SessionGroups pageTabs={null} />);
    await waitFor(() => expect(allScopeReads).toBe(1));
    // A newer read fails while the first is still out.
    fireEvent.click(screen.getByTestId("coord-subprojects-refresh"));
    await waitFor(() => expect(allScopeReads).toBe(2));
    await waitFor(() =>
      expect(noteOf("all")).toEqual(expect.stringMatching(/^could not be read/))
    );
    // The older read now answers: its number is real — applied, and stale.
    await act(async () => {
      pending[0]?.(12);
    });
    await waitFor(() =>
      expect(within(tabCount("all")).getByText(/12/)).toBeInTheDocument()
    );
    expect(tabCount("all").textContent).toContain("12*");
    expect(noteOf("all")).toEqual(
      expect.stringMatching(/^the last good count; the latest read failed/)
    );
  });

  it("ignores an older count read that fails after a newer one answered", async () => {
    mockTab = "all";
    const pending: Array<() => void> = [];
    route(CALM, { all: [] });
    const answered = fetchSubprojects.getMockImplementation();
    let allScopeReads = 0;
    fetchSubprojects.mockImplementation(async (query: URLSearchParams) => {
      if (query.toString() === "status=all&limit=1") {
        allScopeReads += 1;
        if (allScopeReads === 1)
          return new Promise((_, reject) => {
            pending.push(() => reject(new TypeError("Failed to fetch")));
          });
      }
      return answered?.(query);
    });
    render(<SessionGroups pageTabs={null} />);
    await waitFor(() => expect(allScopeReads).toBe(1));
    fireEvent.click(screen.getByTestId("coord-subprojects-refresh"));
    await waitFor(() =>
      expect(within(tabCount("all")).getByText("8")).toBeInTheDocument()
    );
    await act(async () => {
      pending[0]?.();
    });
    // The superseded failure changes nothing: current, unstarred.
    expect(noteOf("all")).toBeNull();
    expect(tabCount("all").textContent).not.toContain("*");
  });

  it("falls back to one count read per view when coord sends no facet", async () => {
    route({ ...CALM, stalled: 2 }, {}, { facet: false });
    render(<SessionGroups pageTabs={null} />);
    await waitFor(() =>
      expect(within(tabCount("stalled")).getByText("2")).toBeInTheDocument()
    );
    expect(queries().filter((q) => q.endsWith("limit=1"))).toEqual(
      expect.arrayContaining([
        "status=open&limit=1",
        "status=all&limit=1",
        "status=open&headline=needs_you&limit=1",
        "status=open&headline=stalled&limit=1",
        "status=open&headline=working&limit=1",
        "status=open&headline=waiting&limit=1",
        "status=open&headline=unknown&limit=1",
        "status=all&headline=done&limit=1",
      ])
    );
    // Open is the sum of its five views' own counts: 0 + 2 + 1 + 2 + 0.
    await waitFor(() =>
      expect(within(tabCount("open")).getByText("5")).toBeInTheDocument()
    );
    expect(within(tabCount("all")).getByText("8")).toBeInTheDocument();
  });

  it("words a per-view count that failed as a failed read, never as 'not taken'", async () => {
    route(CALM, {}, { facet: false });
    const answered = fetchSubprojects.getMockImplementation();
    fetchSubprojects.mockImplementation(async (query: URLSearchParams) => {
      if (query.get("headline") === "stalled" && query.get("limit") === "1")
        throw new TypeError("Failed to fetch");
      return answered?.(query);
    });
    render(<SessionGroups pageTabs={null} />);
    const strip = screen.getByTestId("coord-subprojects-strip");
    await waitFor(() =>
      expect(strip).toHaveTextContent(/the stalled count could not be read/)
    );
    expect(strip).toHaveAttribute("data-health-level", "amber");
    expect(within(tabCount("stalled")).getByText("–")).toBeInTheDocument();
  });

  it("re-reads the counts less often than the rows", () => {
    expect(SUBPROJECTS_COUNTS_POLL_MS).toBeGreaterThan(
      SUBPROJECTS_ROWS_POLL_MS
    );
  });

  it("renders one line per subproject: sessions, title, headline, reason, times", async () => {
    route(CALM, { open: [summary()] });
    render(<SessionGroups pageTabs={null} />);
    const row = await screen.findByTestId("coord-subproject-row");
    expect(row).toHaveTextContent("0/3");
    expect(row).toHaveTextContent("dashboards-and-presentation");
    expect(row).toHaveTextContent("Stalled");
    expect(row).toHaveTextContent("Waiting on qontinui-runner#2569");
    expect(row.querySelector("[data-status-kind]")).toHaveAttribute(
      "data-status-kind",
      "stalled"
    );
    // A label that may truncate carries its full text as a tooltip.
    expect(
      within(row).getByTitle("dashboards-and-presentation")
    ).toBeInTheDocument();
  });

  it("expands a row in place with the way into the subproject's page", async () => {
    route(CALM, { open: [summary()] });
    render(<SessionGroups pageTabs={null} />);
    const row = await screen.findByTestId("coord-subproject-row");
    // The testid is on the row's wrapper; the line itself is the toggle.
    fireEvent.click(row.querySelector("[data-console-row]") as HTMLElement);
    expect(await screen.findByTestId("coord-subproject-open")).toHaveAttribute(
      "href",
      "/admin/coord/subprojects/6f1c2d3e-4a5b-4c6d-8e7f-0a1b2c3d4e5f"
    );
  });

  const TOPIC_A = {
    id: "0b7e5c1a-2d3f-4e5a-8b6c-7d8e9f0a1b2c",
    slug: "subproject-topics",
    title: "Subproject topics",
  };
  const TOPIC_B = {
    id: "1c8f6d2b-3e4a-4f5b-9c7d-8e9f0a1b2c3d",
    slug: "dashboards",
    title: "Dashboards",
  };

  it("names a row's topic from the list when coord says topics are ok, and groups by it", async () => {
    route(
      CALM,
      {
        open: [
          summary({ id: "a", title: "row-a", topic: TOPIC_A }),
          summary({ id: "b", title: "row-b", topic: TOPIC_B }),
          summary({ id: "c", title: "row-c", topic: TOPIC_A }),
        ],
      },
      { topicsStatus: "ok" }
    );
    render(<SessionGroups pageTabs={null} />);
    await screen.findByText("row-a");
    const cells = screen.getAllByTestId("coord-subproject-row-topic");
    expect(cells[0]).toHaveTextContent("topic Subproject topics");
    expect(cells[0]).toHaveAttribute("data-topic-kind", "topic");
    const toggle = screen.getByTestId("coord-subprojects-group-by-topic");
    expect(toggle).toBeEnabled();
    expect(toggle).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-pressed", "true");
    const groups = screen.getAllByTestId("coord-subprojects-topic-group");
    expect(
      groups.map(
        (g) =>
          within(g).getByTestId("coord-subprojects-topic-group-label")
            .textContent
      )
    ).toEqual(["Dashboards", "Subproject topics"]);
    expect(
      within(groups[1]!).getAllByTestId("coord-subproject-row")
    ).toHaveLength(2);
    // One row is open at a time across groups (R5).
    const rowsShown = screen.getAllByTestId("coord-subproject-row");
    const lineOf = (r: HTMLElement) =>
      r.querySelector("[data-console-row]") as HTMLElement;
    fireEvent.click(lineOf(rowsShown[0]!));
    fireEvent.click(lineOf(rowsShown[1]!));
    expect(screen.getAllByTestId("coord-subproject-open")).toHaveLength(1);
    // Grouping is built from the rows already read: no per-topic read.
    expect(queries().every((q) => !q.includes("topic"))).toBe(true);
  });

  it("calls topic: null under ok 'no topic', and groups those rows last under No topic", async () => {
    route(
      CALM,
      {
        open: [
          summary({ id: "a", title: "row-a", topic: null }),
          summary({ id: "b", title: "row-b", topic: TOPIC_B }),
        ],
      },
      { topicsStatus: "ok" }
    );
    render(<SessionGroups pageTabs={null} />);
    await screen.findByText("row-a");
    const cells = screen.getAllByTestId("coord-subproject-row-topic");
    expect(cells[0]).toHaveTextContent("no topic");
    expect(cells[0]).toHaveAttribute("data-topic-kind", "none");
    fireEvent.click(screen.getByTestId("coord-subprojects-group-by-topic"));
    const labels = screen
      .getAllByTestId("coord-subprojects-topic-group-label")
      .map((l) => l.textContent);
    expect(labels).toEqual(["Dashboards", "No topic"]);
  });

  it.each([
    [
      "coord could not read topics",
      { topicsStatus: "unavailable:schema_migration_pending" },
      /coord could not read topics \(schema_migration_pending\)/,
    ],
    [
      "an older coord sends no topics_status",
      {},
      /this coord does not serve topic data/,
    ],
  ])(
    "renders topic: null as unknown, never 'no topic', and keeps grouping off when %s",
    async (_label, opts, reason) => {
      route(
        CALM,
        { open: [summary({ topic: null })] },
        opts as { topicsStatus?: string }
      );
      render(<SessionGroups pageTabs={null} />);
      const topicCell = await screen.findByTestId("coord-subproject-row-topic");
      expect(topicCell).toHaveTextContent("topic –");
      expect(topicCell).not.toHaveTextContent("no topic");
      expect(topicCell).toHaveAttribute("data-topic-kind", "unknown");
      expect(topicCell.getAttribute("title")).toMatch(reason);
      const toggle = screen.getByTestId("coord-subprojects-group-by-topic");
      expect(toggle).toBeDisabled();
      expect(
        screen
          .getByTestId("coord-subprojects-group-by-topic-wrap")
          .getAttribute("title")
      ).toMatch(reason);
      expect(
        screen.queryByTestId("coord-subprojects-topic-groups")
      ).not.toBeInTheDocument();
    }
  );

  it("dashes every count before any read answers, and never claims an empty list", async () => {
    fetchSubprojects.mockReturnValue(new Promise(() => {}));
    render(<SessionGroups pageTabs={null} />);
    expect(screen.getByTestId("coord-subprojects-strip")).toHaveAttribute(
      "data-health-level",
      "amber"
    );
    expect(within(tabCount("stalled")).getByText("–")).toBeInTheDocument();
    expect(
      screen.queryByTestId("coord-subprojects-empty")
    ).not.toBeInTheDocument();
  });

  it("says a pending migration is unknown, never 'no subprojects'", async () => {
    fetchSubprojects.mockRejectedValue(
      new Error(
        'GET /api/v1/operations/subprojects failed: 503 - {"error":"schema_migration_pending"}'
      )
    );
    render(<SessionGroups pageTabs={null} />);
    const strip = screen.getByTestId("coord-subprojects-strip");
    await waitFor(() => expect(strip).toHaveTextContent(/not migrated/));
    expect(strip).toHaveAttribute("data-health-level", "amber");
    const empty = await screen.findByTestId("coord-subprojects-empty");
    expect(empty).toHaveTextContent(/is not known/);
    expect(empty).not.toHaveTextContent(/^No subproject/);
    expect(within(tabCount("all")).getByText("–")).toBeInTheDocument();
  });

  it("calls a failed read under a newly chosen tab unknown, and never shows another tab's rows", async () => {
    route(CALM, {
      open: [summary({ headline: "waiting", title: "an-open-row" })],
    });
    const { rerender } = render(<SessionGroups pageTabs={null} />);
    await screen.findByText("an-open-row");
    const answered = fetchSubprojects.getMockImplementation();
    fetchSubprojects.mockImplementation(async (query: URLSearchParams) => {
      if (query.get("headline") === "stalled" && query.get("limit") !== "1")
        throw new TypeError("Failed to fetch");
      return answered?.(query);
    });
    mockTab = "stalled";
    rerender(<SessionGroups pageTabs={null} />);
    await waitFor(() =>
      expect(screen.getByTestId("coord-subprojects-empty")).toHaveTextContent(
        /^Whether any subproject is in this view is not known/
      )
    );
    expect(screen.queryByText("an-open-row")).not.toBeInTheDocument();
    // Nothing of THIS view was ever read, so there is nothing to call stale.
    expect(
      screen.queryByTestId("coord-subprojects-rows-stale")
    ).not.toBeInTheDocument();
  });

  it("folds one-offs out of Done into All, and says how many it folded", async () => {
    mockTab = "done";
    const oneOff = summary({
      id: "11111111-1111-4111-8111-111111111111",
      title: "a-quick-question",
      headline: "done",
      top_reason: null,
      sessions: { live: 0, total: 1 },
      work_units: { total: 0, open: 0 },
    });
    const real = summary({
      id: "22222222-2222-4222-8222-222222222222",
      title: "shipped-feature",
      headline: "done",
      top_reason: null,
    });
    route({ ...CALM, done: 2 }, { done: [oneOff, real] });
    render(<SessionGroups pageTabs={null} />);
    await screen.findByText("shipped-feature");
    expect(screen.queryByText("a-quick-question")).not.toBeInTheDocument();
    expect(screen.getByTestId("coord-subprojects-folded")).toHaveTextContent(
      "1 more on this page is a one-off, scheduled or merged subproject, listed under All."
    );
  });

  it("says a Done page made only of one-offs is listed under All, never 'No subproject is done'", async () => {
    mockTab = "done";
    const oneOff = (id: string, title: string) =>
      summary({
        id,
        title,
        headline: "done",
        top_reason: null,
        sessions: { live: 0, total: 1 },
        work_units: { total: 0, open: 0 },
      });
    route(
      { ...CALM, done: 40 },
      {
        done: [
          oneOff("11111111-1111-4111-8111-111111111111", "q-one"),
          oneOff("22222222-2222-4222-8222-222222222222", "q-two"),
        ],
      },
      { cursors: { done: "c2" } }
    );
    render(<SessionGroups pageTabs={null} />);
    await waitFor(() =>
      expect(screen.getByTestId("coord-subprojects-empty")).toHaveTextContent(
        "The 2 subprojects on this page in this view are one-off, scheduled or merged, listed under All. More may be on the next page: Load more."
      )
    );
    expect(screen.getByTestId("coord-subprojects-empty")).not.toHaveTextContent(
      /No subproject/
    );
    expect(
      screen.getByTestId("coord-subprojects-load-more")
    ).toBeInTheDocument();
  });

  it("after Load more, dates the rows and says their minute refresh is paused", async () => {
    mockTab = "stalled";
    route(
      { ...CALM, stalled: 2 },
      {
        stalled: [summary({ title: "first-page" })],
        "stalled@c2": [
          summary({
            id: "33333333-3333-4333-8333-333333333333",
            title: "second-page",
          }),
        ],
      },
      { cursors: { stalled: "c2" } }
    );
    render(<SessionGroups pageTabs={null} />);
    await screen.findByText("first-page");
    expect(
      screen.queryByTestId("coord-subprojects-rows-paused")
    ).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId("coord-subprojects-load-more"));
    await screen.findByText("second-page");
    const paused = screen.getByTestId("coord-subprojects-rows-paused");
    expect(paused).toHaveTextContent(/^These rows are as of/);
    expect(paused).toHaveTextContent(/not re-read every minute/);
    expect(
      screen.getByTestId("coord-subprojects-page-count")
    ).toHaveTextContent("2 loaded of 2.");
    expect(queries()).toContain(
      "status=open&headline=stalled&limit=100&cursor=c2"
    );
  });

  it("keeps a failed Load more with its own tab, never showing it under another", async () => {
    mockTab = "stalled";
    route(
      { ...CALM, stalled: 2 },
      {
        stalled: [summary({ title: "first-page" })],
        waiting: [
          summary({
            id: "44444444-4444-4444-8444-444444444444",
            headline: "waiting",
            title: "a-waiting-row",
          }),
        ],
      },
      { cursors: { stalled: "c2" } }
    );
    const answered = fetchSubprojects.getMockImplementation();
    const failNextPage: Array<() => void> = [];
    fetchSubprojects.mockImplementation(async (query: URLSearchParams) => {
      if (query.get("cursor") === "c2")
        return new Promise((_, reject) => {
          failNextPage.push(() => reject(new TypeError("Failed to fetch")));
        });
      return answered?.(query);
    });
    const { rerender } = render(<SessionGroups pageTabs={null} />);
    await screen.findByText("first-page");
    fireEvent.click(screen.getByTestId("coord-subprojects-load-more"));
    await waitFor(() => expect(failNextPage).toHaveLength(1));
    // The operator moves on while Stalled's next page is still out...
    mockTab = "waiting";
    rerender(<SessionGroups pageTabs={null} />);
    await screen.findByText("a-waiting-row");
    // ...and it fails there: Stalled's failure, not Waiting's.
    await act(async () => {
      failNextPage[0]?.();
    });
    expect(
      screen.queryByTestId("coord-subprojects-load-more-failed")
    ).not.toBeInTheDocument();
    expect(screen.queryByText("Loading…")).not.toBeInTheDocument();
  });

  it("names every view in the address, Open too: without one it is another tab of the page", async () => {
    mockTab = "stalled";
    route(CALM);
    render(<SessionGroups pageTabs={null} />);
    fireEvent.click(await screen.findByTestId("coord-subprojects-tab-all"));
    expect(replace).toHaveBeenLastCalledWith(
      "/admin/coord/subprojects?tab=all",
      {
        scroll: false,
      }
    );
    fireEvent.click(screen.getByTestId("coord-subprojects-tab-waiting"));
    expect(replace).toHaveBeenLastCalledWith(
      "/admin/coord/subprojects?tab=waiting",
      { scroll: false }
    );
    fireEvent.click(screen.getByTestId("coord-subprojects-tab-open"));
    expect(replace).toHaveBeenLastCalledWith(
      "/admin/coord/subprojects?tab=open",
      { scroll: false }
    );
  });

  it("keeps a view's rows across a failed refresh and says they are the last good read", async () => {
    route(CALM, { open: [summary()] });
    render(<SessionGroups pageTabs={null} />);
    await screen.findByTestId("coord-subproject-row");
    fetchSubprojects.mockRejectedValue(new TypeError("Failed to fetch"));
    fireEvent.click(screen.getByTestId("coord-subprojects-refresh"));
    expect(
      await screen.findByTestId("coord-subprojects-rows-stale")
    ).toHaveTextContent(/latest read of this view failed/);
    // What the browser says is for somebody who looks for the cause.
    expect(
      screen
        .getByTestId("coord-subprojects-rows-stale")
        .querySelector("details")
    ).toHaveTextContent("Failed to fetch");
    expect(screen.getByTestId("coord-subproject-row")).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByTestId("coord-subprojects-strip")).toHaveAttribute(
        "data-health-level",
        "amber"
      )
    );
  });
});
