/**
 * Component test for /admin/coord/dossiers. Pinned:
 *
 *  - the first read asks for problems with no fix planned, seen in the last
 *    two weeks, the most counted first, and the page says so;
 *  - the tabs, the ready filter, the search and the order ask coord again and
 *    are held in the address; older links keep their meaning;
 *  - a row is the count, the name in words and what is wrong; the opened row
 *    shows the plans, the way to start a fix and the record's text;
 *  - "Show more" shows the rows at hand before it asks for the next page;
 *  - what could not be read says so, and is never "none".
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
import userEvent from "@testing-library/user-event";

const httpGet = vi.fn();
vi.mock("@/services/service-factory", () => ({
  httpClient: {
    fetch: async (url: string) =>
      new Response(JSON.stringify((await httpGet(url)) ?? null)),
  },
}));

const { address, listeners, spawnProps, liveWork } = vi.hoisted(() => ({
  address: { value: "" },
  listeners: new Set<() => void>(),
  spawnProps: vi.fn(),
  liveWork: { value: { state: "pending" } as unknown, reads: 0 },
}));
// Next patches `replaceState` so `useSearchParams` follows it.
const nativeReplace = window.history.replaceState.bind(window.history);
window.history.replaceState = (state, unused, url) => {
  nativeReplace(state, unused, url);
  address.value = window.location.search;
  listeners.forEach((tell) => tell());
};
vi.mock("next/navigation", async () => {
  const { useSyncExternalStore } = await import("react");
  return {
    usePathname: () => "/admin/coord/dossiers",
    useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
    useSearchParams: () =>
      new URLSearchParams(
        useSyncExternalStore(
          (tell) => {
            listeners.add(tell);
            return () => listeners.delete(tell);
          },
          () => address.value
        )
      ),
  };
});
vi.mock("@/components/admin/coord/SpawnModal", () => ({
  SpawnModal: (props: { onSuccess?: (a: object) => void }) => {
    spawnProps(props);
    return (
      <button data-testid="spawn-modal" onClick={() => props.onSuccess?.({})}>
        confirm
      </button>
    );
  },
}));
vi.mock("../plans/usePlanList", () => ({
  useLiveWork: () => {
    liveWork.reads += 1;
    return { live: liveWork.value, refresh: vi.fn() };
  },
}));

import CoordDossiersPage from "./page";
import { daysBack } from "./_lib/dossierStatus";

const ID_A = "fec41291-67ed-4cf8-b331-888ad1126b45";
const ID_B = "0f4d1a2b-6c8e-4f10-9a33-2b7c5d8e1f90";

function dossier(over: Record<string, unknown> = {}) {
  return {
    finding_id: ID_A,
    slug: "worktree-sibling-build-dependency",
    title: "DOSSIER worktree-sibling-build-dependency",
    readiness: "ready_for_pvi",
    recurrence_count: 27,
    first_seen: "2026-06-01",
    last_seen: "2026-10-20",
    updated_at: new Date(Date.now() - 86_400_000).toISOString(),
    remediations: [],
    remediation_state: "none",
    has_open_remediation: false,
    scope: "tenant",
    ...over,
  };
}

function page(
  rows: Record<string, unknown>[],
  over: Record<string, unknown> = {}
) {
  return {
    available: true,
    count: rows.length,
    dossiers: rows,
    facets: {
      readiness: { ready_for_pvi: 1, accumulating: 4 },
      remediation_state: {
        none: 1,
        draft: 0,
        vetted: 0,
        in_progress: 2,
        shipped: 0,
        closed: 0,
        unknown: 0,
      },
    },
    truncated: false,
    bound_kind: "complete",
    next_cursor: null,
    total: rows.length,
    shown: rows.length,
    limit: 50,
    ...over,
  };
}

const isList = (u: string) => u.includes("/coord/dossiers?");

/** Answers the list with `list`, and a record's text with `record`. */
function serve(
  list: unknown | ((url: string) => unknown),
  record: unknown = { findings: [] }
) {
  httpGet.mockImplementation(async (url: string) =>
    isList(url) ? (typeof list === "function" ? list(url) : list) : record
  );
}

function urls(): string[] {
  return httpGet.mock.calls.map((c) => String(c[0])).filter(isList);
}

function lastQuery(): URLSearchParams {
  return new URLSearchParams((urls().at(-1) ?? "").split("?")[1] ?? "");
}

function visit(search: string) {
  window.history.replaceState(null, "", `/admin/coord/dossiers${search}`);
}

const rowsShown = () => screen.findAllByTestId("coord-dossier-row");

async function openFirst() {
  const [row] = await rowsShown();
  await userEvent.click(within(row!).getByRole("button", { expanded: false }));
  return row!;
}

describe("CoordDossiersPage", () => {
  beforeEach(() => {
    httpGet.mockReset();
    spawnProps.mockReset();
    liveWork.value = { state: "pending" };
    liveWork.reads = 0;
    visit("");
  });

  it("opens on what nobody fixes and was seen lately, most counted first", async () => {
    serve(page([dossier()]));
    render(<CoordDossiersPage />);
    await rowsShown();

    expect(urls()).toHaveLength(1);
    expect([...lastQuery().entries()]).toEqual([
      ["limit", "50"],
      ["remediation_state", "none"],
      ["last_seen_since", daysBack(14)],
      ["sort", "recurrence_count"],
      ["order", "desc"],
    ]);
    expect(screen.getByTestId("coord-dossiers-health")).toHaveTextContent(
      "1 recurring problem seen in the last 14 days has no fix planned"
    );
    expect(screen.getByTestId("coord-dossiers-tab-none")).toHaveTextContent(
      "No fix planned1"
    );
    expect(screen.getByTestId("coord-dossiers-tab-all")).toHaveTextContent(
      "All3"
    );
    expect(screen.getByTestId("coord-dossiers-health")).toHaveAttribute(
      "data-health-level",
      "amber"
    );
    // The search stands above the tabs.
    expect(
      screen
        .getByTestId("coord-dossiers-q")
        .compareDocumentPosition(screen.getByTestId("coord-dossiers-tab-none"))
    ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    // The sessions are read only for the tab that shows them.
    expect(liveWork.reads).toBe(0);
  });

  it("says the list is of recent problems, and shows all dates in one press", async () => {
    serve(page([dossier()]));
    render(<CoordDossiersPage />);
    await rowsShown();
    expect(
      screen.getByText(/Only problems seen in the last 14 days/)
    ).toBeInTheDocument();

    await userEvent.click(screen.getByTestId("coord-dossiers-all-dates"));
    await waitFor(() => expect(lastQuery().has("last_seen_since")).toBe(false));
    expect(window.location.search).toBe("?seen=all");
    await rowsShown();
    expect(screen.queryByText(/Only problems seen/)).toBeNull();
  });

  it("a row is the count, the name in words, what is wrong, and when it was seen", async () => {
    serve(
      page([
        dossier({
          title:
            "DOSSIER worktree-sibling-build-dependency (HEAD 2026-09-25) — builds fail when a neighbour moves",
          last_seen: daysBack(3),
        }),
        dossier({
          finding_id: ID_B,
          slug: "other",
          title: "DOSSIER other",
          recurrence_count: null,
          readiness: null,
          last_seen: null,
        }),
      ])
    );
    render(<CoordDossiersPage />);
    const [first, second] = await rowsShown();

    expect(first).toHaveTextContent(
      "seen 27 timesWorktree sibling build dependency builds fail when a neighbour moves"
    );
    expect(first).toHaveTextContent("ready to fix");
    expect(first).toHaveTextContent("seen 3d ago");
    // UNKNOWN is said, never defaulted to 0.
    expect(second).toHaveTextContent("count unknownOther");
    expect(second).toHaveTextContent("date unknown");
    // The tab says it; the rows do not repeat it.
    expect(within(first!).queryByText("no fix planned")).toBeNull();
  });

  it("a tab asks for its states in its own order, and sits in the address", async () => {
    serve(page([dossier({ remediation_state: "shipped" })]));
    render(<CoordDossiersPage />);
    await rowsShown();

    await userEvent.click(screen.getByTestId("coord-dossiers-tab-shipped"));
    await waitFor(() =>
      expect(lastQuery().getAll("remediation_state")).toEqual(["shipped"])
    );
    expect(lastQuery().get("sort")).toBe("last_seen");
    expect(window.location.search).toBe("?tab=shipped");

    await userEvent.click(screen.getByTestId("coord-dossiers-tab-planned"));
    await waitFor(() =>
      expect(lastQuery().getAll("remediation_state")).toEqual([
        "draft",
        "vetted",
      ])
    );
    expect(lastQuery().get("sort")).toBe("recurrence_count");

    // The menu's own link to the bare page goes back to the first view.
    act(() => visit(""));
    await waitFor(() =>
      expect(lastQuery().getAll("remediation_state")).toEqual(["none"])
    );
  });

  it("every tab is there when coord counted nothing", async () => {
    serve(page([dossier()], { facets: null }));
    render(<CoordDossiersPage />);
    await rowsShown();
    for (const id of ["none", "dropped", "all"]) {
      expect(screen.getByTestId(`coord-dossiers-tab-${id}`)).toHaveTextContent(
        "–"
      );
    }
  });

  it("the tab counts stay while another tab loads", async () => {
    let answer: (v: unknown) => void = () => {};
    serve((url: string) =>
      url.includes("remediation_state=none")
        ? page([dossier()])
        : new Promise((resolve) => (answer = resolve))
    );
    render(<CoordDossiersPage />);
    await rowsShown();
    await userEvent.click(screen.getByTestId("coord-dossiers-tab-fixing"));
    await waitFor(() => expect(urls()).toHaveLength(2));
    expect(screen.getByTestId("coord-dossiers-tab-fixing")).toHaveTextContent(
      "Fix in progress2"
    );
    await act(async () => answer(page([])));
  });

  it("Ready to fix narrows to what can be started, and the top line opens it too", async () => {
    serve(page([dossier()]));
    render(<CoordDossiersPage />);
    await rowsShown();

    await userEvent.click(screen.getByTestId("coord-dossiers-see-ready"));
    await waitFor(() =>
      expect(lastQuery().getAll("readiness")).toEqual(["ready_for_pvi"])
    );
    expect(lastQuery().getAll("remediation_state")).toEqual(["none"]);
    const button = screen.getByTestId("coord-dossiers-ready");
    expect(button).toHaveAttribute("aria-pressed", "true");
    await userEvent.click(button);
    await waitFor(() => expect(lastQuery().has("readiness")).toBe(false));
    expect(window.location.search).toBe("");
  });

  it("the top line opens the problems seen although a fix shipped", async () => {
    const body = page([dossier()]);
    body.facets.remediation_state.shipped = 4;
    serve(body);
    render(<CoordDossiersPage />);
    await rowsShown();
    const link = screen.getByTestId("coord-dossiers-see-shipped");
    expect(link).toHaveTextContent("4 also seen that have a shipped fix");
    await userEvent.click(link);
    await waitFor(() => expect(window.location.search).toBe("?tab=shipped"));
  });

  it("a link to one problem is the first read, opens it, and can be left", async () => {
    visit("?slug=worktree-sibling-build-dependency");
    serve(page([dossier()]));
    render(<CoordDossiersPage />);
    await rowsShown();

    expect(urls()).toHaveLength(1);
    expect(lastQuery().get("slug")).toBe("worktree-sibling-build-dependency");
    // One problem by name: its state and its age do not hide it.
    expect(lastQuery().has("remediation_state")).toBe(false);
    expect(lastQuery().has("last_seen_since")).toBe(false);
    const permalink = await screen.findByTestId(
      `coord-dossier-permalink-${ID_A}`
    );
    expect(permalink.getAttribute("href")).toBe(
      "/admin/coord/dossiers?slug=worktree-sibling-build-dependency"
    );

    await userEvent.click(screen.getByTestId("coord-dossiers-slug-filter"));
    await waitFor(() => expect(lastQuery().get("slug")).toBeNull());
    expect(screen.queryByTestId("coord-dossiers-slug-filter")).toBeNull();
    expect(window.location.search).toBe("");
  });

  it("an older ?preset=no-plan link still opens what is ready and has no plan", async () => {
    visit("?preset=no-plan");
    serve(page([dossier()]));
    render(<CoordDossiersPage />);
    await rowsShown();

    expect(urls()).toHaveLength(1);
    const q = lastQuery();
    expect(q.getAll("readiness")).toEqual(["ready_for_pvi"]);
    expect(q.getAll("remediation_state")).toEqual(["none"]);
    expect(q.get("sort")).toBe("recurrence_count");
    expect(q.get("order")).toBe("desc");
    expect(q.has("last_seen_since")).toBe(false);
  });

  it("a row's own link narrows the list to that problem in place", async () => {
    serve(page([dossier()]));
    render(<CoordDossiersPage />);
    await openFirst();
    await userEvent.click(
      await screen.findByTestId(`coord-dossier-permalink-${ID_A}`)
    );
    await waitFor(() =>
      expect(lastQuery().get("slug")).toBe("worktree-sibling-build-dependency")
    );
    expect(window.location.search).toBe(
      "?slug=worktree-sibling-build-dependency"
    );
    expect(
      screen.getByTestId("coord-dossiers-slug-filter")
    ).toBeInTheDocument();
  });

  it("the order picker re-reads with that order", async () => {
    serve(page([dossier()]));
    render(<CoordDossiersPage />);
    await rowsShown();
    await userEvent.click(screen.getByTestId("coord-dossiers-sort"));
    await userEvent.click(
      await screen.findByRole("option", { name: "Name, Z to A" })
    );
    await waitFor(() => expect(lastQuery().get("sort")).toBe("slug"));
    expect(lastQuery().get("order")).toBe("desc");
    expect(window.location.search).toBe("?tab=none&sort=slug&order=desc");
  });

  it("the rarer filters are behind a press, and reach coord", async () => {
    serve(page([dossier()]));
    render(<CoordDossiersPage />);
    await rowsShown();
    expect(screen.queryByTestId("coord-dossiers-first-seen-since")).toBeNull();
    await userEvent.click(screen.getByTestId("coord-dossiers-more-filters"));

    const set = (id: string, v: string) => {
      const input = screen.getByTestId(id) as HTMLInputElement;
      // A date input takes its value whole, not keystroke by keystroke.
      fireEvent.change(input, { target: { value: v } });
    };
    set("coord-dossiers-first-seen-since", "2026-06-01");
    set("coord-dossiers-first-seen-until", "2026-07-01");
    set("coord-dossiers-updated-since", "2026-10-20");
    set("coord-dossiers-updated-until", "2026-10-25");
    await waitFor(() =>
      expect(lastQuery().get("updated_until")).toBe("2026-10-25")
    );
    let q = lastQuery();
    expect(q.get("first_seen_since")).toBe("2026-06-01");
    expect(q.get("first_seen_until")).toBe("2026-07-01");
    expect(q.get("updated_since")).toBe("2026-10-20");
    expect(q.get("last_seen_since")).toBe(daysBack(14));

    // A last-seen date of its own replaces the two weeks.
    set("coord-dossiers-last-seen-until", "2026-09-01");
    await waitFor(() =>
      expect(lastQuery().get("last_seen_until")).toBe("2026-09-01")
    );
    q = lastQuery();
    expect(q.has("last_seen_since")).toBe(false);

    await userEvent.click(screen.getByTestId("coord-dossiers-clear-extra"));
    await waitFor(() => expect(lastQuery().has("updated_until")).toBe(false));
  });

  it("a count that is not a number is flagged and not sent", async () => {
    serve(page([dossier()]));
    render(<CoordDossiersPage />);
    await rowsShown();
    await userEvent.click(screen.getByTestId("coord-dossiers-more-filters"));
    const input = screen.getByTestId("coord-dossiers-recurrence-min");
    await userEvent.type(input, "abc");
    expect(input).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByText(/so it is not applied/)).toBeInTheDocument();
    // A later filter reaches coord, so the junk had its time to.
    await userEvent.type(
      screen.getByTestId("coord-dossiers-recurrence-max"),
      "9"
    );
    await waitFor(() => expect(lastQuery().get("recurrence_max")).toBe("9"));
    expect(urls().some((u) => u.includes("recurrence_min"))).toBe(false);
  });

  it("typed filters do not follow into another list", async () => {
    serve(page([dossier()]));
    render(<CoordDossiersPage />);
    await rowsShown();
    await userEvent.click(screen.getByTestId("coord-dossiers-more-filters"));
    const until = () =>
      fireEvent.change(screen.getByTestId("coord-dossiers-last-seen-until"), {
        target: { value: "2026-09-01" },
      });
    until();
    await waitFor(() => expect(lastQuery().has("last_seen_until")).toBe(true));

    await openFirst();
    await userEvent.click(
      await screen.findByTestId(`coord-dossier-permalink-${ID_A}`)
    );
    await waitFor(() => expect(lastQuery().has("slug")).toBe(true));
    expect(lastQuery().has("last_seen_until")).toBe(false);
    await userEvent.click(screen.getByTestId("coord-dossiers-slug-filter"));
    await waitFor(() => expect(lastQuery().has("slug")).toBe(false));
    expect(lastQuery().has("last_seen_until")).toBe(false);
    expect(lastQuery().get("last_seen_since")).toBe(daysBack(14));

    // The menu's link, too.
    await rowsShown();
    await userEvent.click(screen.getByTestId("coord-dossiers-more-filters"));
    until();
    await waitFor(() => expect(lastQuery().has("last_seen_until")).toBe(true));
    act(() => visit(""));
    await waitFor(() => expect(lastQuery().has("last_seen_until")).toBe(false));
  });

  it("a record rewritten since the list was read is not called empty", async () => {
    serve(page([dossier()]), { findings: [] });
    render(<CoordDossiersPage />);
    await openFirst();
    await waitFor(() =>
      expect(screen.getByTestId("coord-dossier-text-note")).toHaveTextContent(
        "rewritten or removed"
      )
    );
  });

  it("a typed search asks once it settles, and the headline counts the matches", async () => {
    serve(page([dossier()]));
    render(<CoordDossiersPage />);
    await rowsShown();
    await userEvent.type(screen.getByTestId("coord-dossiers-q"), "sib");
    await waitFor(() => expect(lastQuery().get("q")).toBe("sib"));
    expect(urls().filter((u) => /[?&]q=s(&|$)/.test(u))).toEqual([]);
    await rowsShown();
    expect(screen.getByTestId("coord-dossiers-health")).toHaveTextContent(
      "1 recurring problem matches"
    );
  });

  it("Show more shows the rows at hand, then asks for the next page", async () => {
    const many = Array.from({ length: 20 }, (_, i) =>
      dossier({ finding_id: `id-${i}`, slug: `p-${i}` })
    );
    serve((url: string) =>
      url.includes("cursor=")
        ? page([
            // Rewritten since the first page: the same problem, a new id.
            dossier({ finding_id: "id-19-new", slug: "p-19" }),
            dossier({ finding_id: ID_B, slug: "second" }),
          ])
        : page(many, {
            truncated: true,
            bound_kind: "at_least",
            next_cursor: "c/1",
          })
    );
    render(<CoordDossiersPage />);
    expect(await rowsShown()).toHaveLength(15);
    const more = screen.getByTestId("coord-dossiers-load-more");
    expect(more).toHaveTextContent("Show 5 more");

    await userEvent.click(more);
    expect(await rowsShown()).toHaveLength(20);
    expect(urls()).toHaveLength(1);

    await userEvent.click(more);
    // The row served twice is shown once.
    await waitFor(() =>
      expect(screen.getAllByTestId("coord-dossier-row")).toHaveLength(21)
    );
    expect(lastQuery().get("cursor")).toBe("c/1");
    expect(lastQuery().get("sort")).toBe("recurrence_count");
    expect(screen.queryByTestId("coord-dossiers-load-more")).toBeNull();
  });

  it("a page that cannot say whether it is the last one says that", async () => {
    serve(page([dossier()], { bound_kind: "unknown", truncated: null }));
    render(<CoordDossiersPage />);
    await rowsShown();
    expect(screen.getByTestId("coord-dossiers-count")).toHaveTextContent(
      "Whether there are more is not known"
    );
  });

  it("the opened row shows what is wrong, the plans and the record's text", async () => {
    visit("?tab=planned");
    serve(
      page([
        dossier({
          remediation_state: "vetted",
          remediations: [
            { plan: "plans/2026-10-03-a.md", live_status: "draft" },
            { plan: "2026-10-04-b", live_status: "vetted", ledger_status: "x" },
            { plan: "2026-10-05-c", live_status: "" },
            { plan: "UNPLANNED - ask coord", live_status: null },
          ],
        }),
      ]),
      { findings: [{ finding_id: ID_A, body: "It **fails** every night." }] }
    );
    render(<CoordDossiersPage />);
    const row = await openFirst();

    const list = screen.getByTestId(`coord-dossier-remediations-${ID_A}`);
    expect(list).toHaveTextContent("To do, no plan yet: ask coord");
    expect(list).toHaveTextContent("Note in the record, may be older: x");
    // A unit with no status is there, so it has its page.
    expect(
      screen.getByTestId(`coord-dossier-live-${ID_A}-2`)
    ).toHaveTextContent("no status set");
    expect(
      within(list).getByRole("link", { name: "2026-10-05-c" })
    ).toHaveAttribute("href", "/admin/coord/work-units/2026-10-05-c");
    // The plan that is furthest along is the one to open.
    expect(screen.getByTestId("coord-dossier-open-plan")).toHaveAttribute(
      "href",
      "/admin/coord/work-units/2026-10-04-b"
    );
    expect(within(row).queryByTestId("coord-dossier-start")).toBeNull();
    expect(await screen.findByTestId("coord-dossier-text")).toHaveTextContent(
      "It fails every night."
    );
  });

  it("starting a fix opens the form filled in, copies nothing, and marks the row", async () => {
    const user = userEvent.setup();
    const write = vi
      .spyOn(navigator.clipboard, "writeText")
      .mockResolvedValue(undefined);
    serve(page([dossier()]));
    render(<CoordDossiersPage />);
    const [row] = await rowsShown();
    await user.click(within(row!).getByRole("button", { expanded: false }));
    const command = "/pvi dossier:worktree-sibling-build-dependency";
    await user.click(screen.getByTestId("coord-dossier-start"));
    expect(spawnProps).toHaveBeenLastCalledWith(
      expect.objectContaining({ instructions: command })
    );
    expect(write).not.toHaveBeenCalled();
    await user.click(await screen.findByTestId("spawn-modal"));
    expect(screen.getByTestId("coord-dossier-note")).toHaveTextContent(
      "Session requested"
    );

    // For a session that already runs, copying is still one press.
    await user.click(screen.getByTestId("coord-dossier-copy"));
    expect(write).toHaveBeenCalledWith(command);
  });

  it("Fix in progress names the session, or says none was reported", async () => {
    visit("?tab=fixing");
    liveWork.value = {
      state: "loaded",
      readAt: 0,
      refreshFailed: false,
      work: {
        complete: true,
        plans: [],
        bySlug: new Map<string, unknown>([
          [
            "2026-10-03-a",
            {
              kind: "working",
              sessions: [{ name: "fix the builds", id: null, lastSeen: null }],
            },
          ],
          ["2026-10-03-b", { kind: "no_session" }],
        ]),
      },
    };
    const fixing = (finding_id: string, plan: string) =>
      dossier({
        finding_id,
        remediation_state: "in_progress",
        remediations: [{ plan, live_status: "in_progress" }],
      });
    serve(page([fixing(ID_A, "2026-10-03-a"), fixing(ID_B, "2026-10-03-b")]));
    render(<CoordDossiersPage />);
    await rowsShown();
    await waitFor(() =>
      expect(
        screen.getAllByTestId("coord-dossier-note").map((n) => n.textContent)
      ).toEqual(["fix the builds", "No session reported"])
    );
  });

  it("a degraded answer reads as unknown, never as none", async () => {
    serve({
      available: false,
      count: 0,
      dossiers: [],
      facets: null,
      bound_kind: "unknown",
      unavailable: "coord's dossier door is not answering",
      unavailable_kind: "not_deployed",
    });
    render(<CoordDossiersPage />);

    expect(
      await screen.findByTestId("coord-dossiers-unavailable")
    ).toHaveTextContent("not answering");
    expect(screen.getByTestId("coord-dossiers-unknown")).toBeInTheDocument();
    expect(screen.queryByTestId("coord-dossiers-empty")).toBeNull();
    expect(screen.getByTestId("coord-dossiers-tab-none")).toHaveTextContent(
      "No fix planned–"
    );
    expect(screen.getByTestId("coord-dossiers-health")).toHaveAttribute(
      "data-health-level",
      "amber"
    );
  });

  it("a failed refresh keeps the rows and says they may be old", async () => {
    serve(page([dossier()]));
    render(<CoordDossiersPage />);
    await rowsShown();
    httpGet.mockRejectedValue(new Error("GET x failed: 504 - "));
    await userEvent.click(screen.getByTestId("coord-dossiers-refresh"));
    await screen.findByTestId("coord-dossiers-error");
    expect(screen.getAllByTestId("coord-dossier-row")).toHaveLength(1);
    expect(screen.getByTestId("coord-dossiers-health")).toHaveTextContent(
      "may be out of date"
    );
  });
});
