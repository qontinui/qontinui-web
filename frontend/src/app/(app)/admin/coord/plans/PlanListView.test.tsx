/**
 * The plan list on `/admin/coord/plans`: which store answers which tab, what a
 * failed or unfinished read says, paging, search, and opening a row.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const { answer, get, listeners, spawnProps, search } = vi.hoisted(() => {
  const answer = {
    live: (_qs: URLSearchParams): unknown => ({}),
    library: (_qs: URLSearchParams): unknown => ({}),
    detail: (_id: string): unknown => ({}),
  };
  return {
    answer,
    listeners: new Set<() => void>(),
    spawnProps: vi.fn(),
    search: { value: "" },
    get: vi.fn(async (url: string) => {
      const { pathname, searchParams } = new URL(url, "http://x");
      if (pathname.endsWith("/plan-library"))
        return answer.library(searchParams);
      if (pathname.endsWith("/plan-library/difficulty"))
        return { items: [], model_tiers: {} };
      if (pathname.endsWith("/operations/plans/throughput"))
        return { count: 0, buckets: [] };
      if (pathname.endsWith("/operations/plans"))
        return answer.live(searchParams);
      return answer.detail(pathname.split("/").pop() ?? "");
    }),
  };
});

vi.mock("@/services/service-factory", () => ({
  httpClient: {
    get,
    fetch: async (url: string) =>
      new Response(JSON.stringify(await get(url)), { status: 200 }),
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
    usePathname: () => "/admin/coord/plans",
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
vi.mock("@/components/admin/coord/SpawnModal", () => ({
  SpawnModal: (props: unknown) => {
    spawnProps(props);
    return <div data-testid="spawn-modal" />;
  },
}));
vi.mock("./RecordCheckView", () => ({
  RecordCheckView: () => <div data-testid="records-view" />,
}));

import CoordPlansPage from "./page";

const artifact = (slug: string, status = "draft", title = `Plan: ${slug}`) => ({
  id: `id-${slug}`,
  kind: "plan",
  slug,
  title,
  status,
  work_unit_slug: slug,
  repos: [],
  authored_at: null,
  created_at: "2027-01-01T08:00:00Z",
});

const libraryBody = (items: unknown[], over = {}) => ({
  items,
  total: items.length,
  truncated: false,
  next_cursor: null,
  bound_kind: "exact",
  corpus_health: { newest_updated_at: new Date().toISOString() },
  ...over,
});

const unit = (slug: string, live_sessions: unknown, over = {}) => ({
  slug,
  title: `Title ${slug}`,
  status: "in_progress",
  has_body: true,
  live_sessions,
  ...over,
});

const session = (name: string | null, id: string | null = "s-1") => ({
  device_id: "d",
  updated_at: new Date().toISOString(),
  custody: { state: "declared", session_name: name, session_id: id },
});

beforeEach(() => {
  get.mockClear();
  spawnProps.mockClear();
  window.localStorage.clear();
  window.history.replaceState(null, "", "/admin/coord/plans");
  answer.live = () => ({
    work_units: [
      unit("2026-12-31-busy", [session("fix the gate")]),
      unit("2026-12-30-stopped", []),
      unit("land-queue-entry", [], { has_body: false }),
    ],
  });
  answer.library = (qs) =>
    qs.get("work_unit_slug") || qs.get("status") === "blocked"
      ? libraryBody([])
      : qs.get("slug")
        ? libraryBody([artifact(qs.get("slug") as string)])
        : libraryBody([
            artifact("2027-01-01-new"),
            artifact("2026-12-31-busy", "vetted"),
          ]);
  answer.detail = (id) => ({
    ...artifact(id.replace(/^id-/, "")),
    id,
    body: "## What it does\n\nReadable text.",
    versions: [],
    edges: [],
    coord: {
      linked_prs_state: "available",
      linked_prs: [
        { repo: "qontinui/qontinui-web", pr_number: 7, state: "open" },
      ],
    },
  });
});

const list = () => screen.findAllByTestId("coord-plan-row");
/** The page on "In progress, no session reported", and its list. */
const openIdle = async () => {
  window.history.replaceState(null, "", "?tab=idle");
  render(<CoordPlansPage />);
  return screen.findByTestId("coord-plans-list");
};

describe("the line on top", () => {
  it("counts plans with and without a session, and only plans", async () => {
    render(<CoordPlansPage />);
    const strip = screen.getByTestId("coord-plans-work");
    await waitFor(() =>
      expect(strip).toHaveTextContent("1 plan has a session reported")
    );
    expect(strip).toHaveTextContent("1 in progress with no session reported");
  });

  it("says unknown, and shows no zero, when the sessions could not be read", async () => {
    answer.live = () => {
      throw new Error("504");
    };
    render(<CoordPlansPage />);
    const strip = screen.getByTestId("coord-plans-work");
    await waitFor(() =>
      expect(strip).toHaveTextContent("Unknown which plans are being worked on")
    );
    expect(screen.getByTestId("coord-plans-tab-idle")).toHaveTextContent("–");
    expect(screen.queryByTestId("coord-plans-working")).toBeNull();
  });

  it("never files a plan whose sessions were not served under 'no session'", async () => {
    answer.live = () => ({
      work_units: [unit("2026-12-30-unread", undefined)],
    });
    render(<CoordPlansPage />);
    await waitFor(() =>
      expect(screen.getByTestId("coord-plans-work")).toHaveTextContent(
        "Unknown which plans are being worked on"
      )
    );
    expect(screen.getByTestId("coord-plans-tab-idle")).toHaveTextContent("–");
    expect(screen.getByTestId("coord-plans-tab-working")).toHaveTextContent(
      "–"
    );
  });

  it("calls its counts a minimum when some sessions were not served", async () => {
    answer.live = () => ({
      work_units: [
        unit("2026-12-31-busy", [session("a")]),
        unit("2026-12-30-unread", undefined),
      ],
    });
    render(<CoordPlansPage />);
    await waitFor(() =>
      expect(screen.getByTestId("coord-plans-work")).toHaveTextContent(
        "At least 1 plan has a session reported"
      )
    );
    expect(screen.getByTestId("coord-plans-tab-idle")).toHaveTextContent("0+");
    await userEvent.setup().click(screen.getByTestId("coord-plans-tab-idle"));
    expect(await screen.findByTestId("coord-plans-empty")).toHaveTextContent(
      "Plans whose sessions were not read: 1."
    );
  });

  it("marks the session tab when the refresh after a good read fails", async () => {
    const user = userEvent.setup();
    window.history.replaceState(null, "", "?tab=idle");
    render(<CoordPlansPage />);
    await screen.findByText("Title 2026-12-30-stopped");
    answer.live = () => {
      throw new Error("504");
    };
    await user.click(screen.getByTestId("coord-plans-refresh"));
    expect(await screen.findByTestId("coord-plans-failed")).toHaveTextContent(
      "may be out of date"
    );
    expect(screen.getByText("Title 2026-12-30-stopped")).toBeInTheDocument();
    expect(screen.getByTestId("coord-plans-tab-idle")).toHaveTextContent("1*");
  });
});

describe("the list", () => {
  it("shows what is being worked on and what is blocked above the new plans", async () => {
    answer.library = (qs) =>
      qs.get("status") === "blocked"
        ? libraryBody([artifact("2026-11-01-stuck", "blocked")], { total: 8 })
        : libraryBody([artifact("2027-01-01-new")]);
    render(<CoordPlansPage />);
    const working = await screen.findByTestId("coord-plans-working");
    expect(
      await within(working).findByText("Title 2026-12-31-busy")
    ).toBeInTheDocument();
    expect(within(working).queryByText(/stopped/)).toBeNull();
    const blocked = screen.getByTestId("coord-plans-blocked");
    expect(
      await within(blocked).findByText("2026-11-01-stuck")
    ).toBeInTheDocument();
    await screen.findByText("2027-01-01-new");
    const first = get.mock.calls
      .map(([u]) => String(u))
      .find(
        (u) =>
          u.includes("/plan-library?") &&
          u.endsWith("limit=3") &&
          !u.includes("status=")
      );
    expect(first).toContain("kind=plan");
    await userEvent
      .setup()
      .click(within(blocked).getByRole("button", { name: /See all 8/ }));
    expect(window.location.search).toBe("?tab=blocked");
  });

  it("says a failed read of the blocked plans is not 'none'", async () => {
    answer.library = (qs) => {
      if (qs.get("status") === "blocked") throw new Error("502");
      return libraryBody([artifact("2027-01-01-new")]);
    };
    render(<CoordPlansPage />);
    await waitFor(() =>
      expect(screen.getByTestId("coord-plans-blocked")).toHaveTextContent(
        "could not be read"
      )
    );
  });

  it("marks both groups when the refresh after a good read fails", async () => {
    const user = userEvent.setup();
    render(<CoordPlansPage />);
    const working = await screen.findByTestId("coord-plans-working");
    await within(working).findByText("Title 2026-12-31-busy");
    const blocked = screen.getByTestId("coord-plans-blocked");
    await waitFor(() =>
      expect(blocked).toHaveTextContent("No plan's document says blocked.")
    );
    answer.live = answer.library = () => {
      throw new Error("504");
    };
    await user.click(screen.getByTestId("coord-plans-refresh"));
    await waitFor(() => expect(working).toHaveTextContent("out of date"));
    expect(working).toHaveTextContent("Title 2026-12-31-busy");
    await waitFor(() =>
      expect(blocked).toHaveTextContent("None at the last good read.")
    );
  });

  describe("coord's list over several pages", () => {
    const next = (after_slug: string, after_authored_at: string | null) => ({
      after_slug,
      after_authored_at,
    });
    const strip = () => screen.getByTestId("coord-plans-work");

    it("is a minimum when it does not end within the pages read", async () => {
      let n = 0;
      answer.live = () => {
        n += 1;
        return {
          work_units: [unit(`2026-01-0${n}-x`, [session("s")])],
          next_cursor: next(`2026-01-0${n}-x`, null),
        };
      };
      render(<CoordPlansPage />);
      await waitFor(() =>
        expect(strip()).toHaveTextContent("At least 4 plans have")
      );
      const second = get.mock.calls
        .map(([u]) => String(u))
        .find((u) => u.includes("after_slug=2026-01-01-x"));
      expect(second).not.toContain("after_authored_at");
    });

    it("counts a unit served on two pages once, and stops on a repeated cursor", async () => {
      answer.live = () => ({
        work_units: [unit("2026-01-01-x", [session("s")])],
        next_cursor: next("2026-01-01-x", "2026-01-01T00:00:00Z"),
      });
      render(<CoordPlansPage />);
      await waitFor(() =>
        expect(strip()).toHaveTextContent("At least 1 plan has")
      );
      const reads = get.mock.calls.filter(([u]) =>
        String(u).includes("/operations/plans?")
      );
      expect(reads).toHaveLength(2);
    });

    it("is unknown when a later page fails", async () => {
      answer.live = (qs) => {
        if (qs.get("after_slug")) throw new Error("504");
        return {
          work_units: [unit("2026-01-01-x", [session("s")])],
          next_cursor: next("2026-01-01-x", "2026-01-01T00:00:00Z"),
        };
      };
      render(<CoordPlansPage />);
      await waitFor(() => expect(strip()).toHaveTextContent("Unknown which"));
    });
  });

  it("follows coord's list to its end before it counts", async () => {
    answer.live = (qs) =>
      qs.get("after_slug") === "2026-12-31-busy"
        ? { work_units: [unit("2026-01-01-old", [session("late")])] }
        : {
            work_units: [unit("2026-12-31-busy", [session("fix the gate")])],
            next_cursor: {
              after_slug: "2026-12-31-busy",
              after_authored_at: "2026-12-31T00:00:00Z",
            },
          };
    render(<CoordPlansPage />);
    await waitFor(() =>
      expect(screen.getByTestId("coord-plans-work")).toHaveTextContent(
        "2 plans have a session reported"
      )
    );
    expect(screen.getByTestId("coord-plans-work")).not.toHaveTextContent(
      /at least/i
    );
  });

  it("names the session on a row, and both statuses where they differ", async () => {
    render(<CoordPlansPage />);
    await screen.findByText("2027-01-01-new");
    const row = (await screen.findByText("2026-12-31-busy")).closest(
      "[data-testid=coord-plan-row]"
    ) as HTMLElement;
    await waitFor(() =>
      expect(
        within(row).getByTestId("coord-plan-row-session")
      ).toHaveTextContent("fix the gate")
    );
    expect(row).toHaveTextContent("In progress");
    expect(row).toHaveTextContent("document says Vetted");
  });

  it("sends a status tab to the server and keeps it in the address", async () => {
    const user = userEvent.setup();
    render(<CoordPlansPage />);
    await list();
    await user.click(screen.getByTestId("coord-plans-tab-blocked"));
    await waitFor(() =>
      expect(
        get.mock.calls.some(
          ([u]) =>
            String(u).includes("status=blocked") &&
            String(u).includes("limit=50")
        )
      ).toBe(true)
    );
    expect(window.location.search).toBe("?tab=blocked");
  });

  it("opens on the tab and search the address names", async () => {
    window.history.replaceState(null, "", "?tab=shipped&q=gate");
    render(<CoordPlansPage />);
    await list();
    expect(
      get.mock.calls.some(
        ([u]) =>
          String(u).includes("status=shipped") && String(u).includes("q=gate")
      )
    ).toBe(true);
  });

  it("pages by the server's cursor", async () => {
    const user = userEvent.setup();
    answer.library = (qs) =>
      qs.get("cursor") === "c2"
        ? libraryBody([artifact("2026-01-01-old")], { total: 1 })
        : libraryBody([artifact("2027-01-01-new")], {
            total: 2,
            truncated: true,
            next_cursor: "c2",
          });
    window.history.replaceState(null, "", "?tab=all");
    render(<CoordPlansPage />);
    expect(await screen.findByTestId("coord-plans-window")).toHaveTextContent(
      "1–1 of 2"
    );
    await user.click(screen.getByTestId("coord-plans-next"));
    expect(await screen.findByText("2026-01-01-old")).toBeInTheDocument();
    expect(screen.getByTestId("coord-plans-window")).toHaveTextContent(
      "2–2 of 2"
    );
  });

  it("starts a new tab and a new search at their first page", async () => {
    const user = userEvent.setup();
    answer.library = () =>
      libraryBody([artifact("2027-01-01-new")], {
        total: 2,
        truncated: true,
        next_cursor: "c2",
      });
    window.history.replaceState(null, "", "?tab=all");
    render(<CoordPlansPage />);
    const older = async () => {
      await screen.findByTestId("coord-plans-window");
      await user.click(screen.getByTestId("coord-plans-next"));
      await waitFor(() =>
        expect(screen.getByTestId("coord-plans-window")).toHaveTextContent(
          "2–2 of 3"
        )
      );
    };
    const asked = (part: string) =>
      get.mock.calls.map(([u]) => String(u)).filter((u) => u.includes(part));

    await older();
    await user.click(screen.getByTestId("coord-plans-tab-blocked"));
    await waitFor(() =>
      expect(screen.getByTestId("coord-plans-window")).toHaveTextContent("1–1")
    );
    expect(asked("status=blocked").join()).not.toContain("cursor=");

    await older();
    await user.type(screen.getByTestId("coord-plans-search"), "gate");
    await waitFor(() => expect(asked("q=gate")).not.toHaveLength(0));
    expect(asked("q=gate").join()).not.toContain("cursor=");
  });

  it("opens on a few of each group; a search and a link with one go to every plan", async () => {
    const user = userEvent.setup();
    render(<CoordPlansPage />);
    await list();
    expect(screen.getByTestId("coord-plans-tab-overview")).toHaveAttribute(
      "aria-pressed",
      "true"
    );
    await user.type(screen.getByTestId("coord-plans-search"), "gate");
    await waitFor(() => expect(window.location.search).toBe("?tab=all&q=gate"));
    expect(screen.queryByTestId("coord-plans-blocked")).toBeNull();

    // As other pages link here.
    act(() => window.history.replaceState(null, "", "?q=new"));
    expect(screen.getByTestId("coord-plans-tab-all")).toHaveAttribute(
      "aria-pressed",
      "true"
    );
  });

  it("says the read failed instead of 'no plans'", async () => {
    answer.library = () => {
      throw new Error("500");
    };
    render(<CoordPlansPage />);
    expect(await screen.findByTestId("coord-plans-failed")).toHaveTextContent(
      "could not be read"
    );
    expect(screen.queryByTestId("coord-plans-empty")).toBeNull();
    expect(screen.getByTestId("coord-plans-tab-all")).toHaveTextContent("–");
  });

  it("warns when nothing has reached the library for hours", async () => {
    answer.library = () =>
      libraryBody([artifact("2026-12-01-x")], {
        corpus_health: { newest_updated_at: "2026-12-01T00:00:00Z" },
      });
    render(<CoordPlansPage />);
    expect(
      await screen.findByTestId("coord-plans-library-stale")
    ).toBeInTheDocument();
  });
});

describe("an opened row", () => {
  it("shows the text, the pull request and the session, in one press", async () => {
    const user = userEvent.setup();
    render(<CoordPlansPage />);
    await list();
    await user.click(await screen.findByText("2026-12-31-busy"));
    const detail = await screen.findByTestId("coord-plan-detail");
    expect(await within(detail).findByText("Readable text.")).toBeVisible();
    expect(
      within(detail).getByRole("link", { name: "qontinui-web #7" })
    ).toHaveAttribute(
      "href",
      "https://github.com/qontinui/qontinui-web/pull/7"
    );
    expect(
      within(detail).getByRole("link", { name: "Open session" })
    ).toHaveAttribute("href", "/sessions/s-1");
  });

  it("warns on a blocked plan before the start button", async () => {
    const user = userEvent.setup();
    answer.library = (qs) =>
      libraryBody(
        qs.get("status") === "blocked"
          ? [artifact("2026-11-01-stuck", "blocked")]
          : []
      );
    render(<CoordPlansPage />);
    await user.click(await screen.findByText("2026-11-01-stuck"));
    expect(await screen.findByTestId("coord-plan-detail")).toHaveTextContent(
      "The plan says it is blocked."
    );
  });

  it("warns too when only the document says blocked", async () => {
    const user = userEvent.setup();
    const plain = answer.detail;
    answer.detail = (id) => ({ ...(plain(id) as object), status: "blocked" });
    const stopped = await openIdle();
    await user.click(
      await within(stopped).findByText("Title 2026-12-30-stopped")
    );
    await waitFor(() =>
      expect(stopped).toHaveTextContent("The plan says it is blocked.")
    );
  });

  it("finds the document of a stopped plan by its name, and offers a session for it", async () => {
    const user = userEvent.setup();
    const stopped = await openIdle();
    await user.click(
      await within(stopped).findByText("Title 2026-12-30-stopped")
    );
    expect(await within(stopped).findByText("Readable text.")).toBeVisible();
    await user.click(within(stopped).getByTestId("coord-plan-start-session"));
    expect(screen.getByTestId("spawn-modal")).toBeInTheDocument();
    expect(spawnProps.mock.lastCall?.[0]).toMatchObject({
      planSlug: "2026-12-30-stopped",
      workUnit: { has_body: true, status: "in_progress" },
      instructions: expect.stringMatching(
        /Plan: 2026-12-30-stopped\n[\s\S]*Find out first what is already built/
      ),
    });
  });

  it("finds a document tied to the unit under another name", async () => {
    const user = userEvent.setup();
    answer.library = (qs) =>
      qs.get("work_unit_slug")
        ? libraryBody([artifact("another-name")])
        : libraryBody([]);
    const stopped = await openIdle();
    await user.click(
      await within(stopped).findByText("Title 2026-12-30-stopped")
    );
    expect(await within(stopped).findByText("Readable text.")).toBeVisible();
  });

  it("keeps the unit's page for a coord row whose document names no unit", async () => {
    const user = userEvent.setup();
    answer.detail = (id) => ({
      ...artifact("x"),
      id,
      body: "Readable text.",
      versions: [],
      edges: [],
      coord: {
        work_unit_state: "unlinked",
        linked_prs_state: "unlinked",
        linked_prs: [],
      },
    });
    const stopped = await openIdle();
    await user.click(
      await within(stopped).findByText("Title 2026-12-30-stopped")
    );
    await within(stopped).findByText("Readable text.");
    expect(
      within(stopped).getByRole("link", { name: "Full page" })
    ).toHaveAttribute("href", "/admin/coord/work-units/2026-12-30-stopped");
    expect(
      within(stopped).getByRole("link", { name: "How far it got" })
    ).toHaveAttribute("href", "/admin/coord/subprojects/2026-12-30-stopped");
    expect(stopped).toHaveTextContent("pull requests were not looked up");

    await user.click(screen.getByTestId("coord-plans-tab-all"));
    await user.click(await screen.findByText("2027-01-01-new"));
    const opened = (await screen.findAllByTestId("coord-plan-detail")).at(-1);
    await within(opened as HTMLElement).findByText("Readable text.");
    for (const name of ["Full page", "How far it got"])
      expect(
        within(opened as HTMLElement).queryByRole("link", { name })
      ).toBeNull();
  });

  it("keeps the start form open when a refresh drops the row", async () => {
    const user = userEvent.setup();
    const stopped = await openIdle();
    await user.click(
      await within(stopped).findByText("Title 2026-12-30-stopped")
    );
    await within(stopped).findByText("Readable text.");
    await user.click(within(stopped).getByTestId("coord-plan-start-session"));
    answer.live = () => ({ work_units: [] });
    await user.click(screen.getByTestId("coord-plans-refresh"));
    await waitFor(() =>
      expect(screen.queryByText("Title 2026-12-30-stopped")).toBeNull()
    );
    expect(screen.getByTestId("spawn-modal")).toBeInTheDocument();
  });

  it("asks for a check first when a session starts on a draft", async () => {
    const user = userEvent.setup();
    render(<CoordPlansPage />);
    await user.click(await screen.findByText("2027-01-01-new"));
    await user.click(await screen.findByTestId("coord-plan-start-session"));
    expect(spawnProps).toHaveBeenLastCalledWith(
      expect.objectContaining({
        instructions: expect.stringMatching(
          /2027-01-01-new[\s\S]*Check it against the current code before you build/
        ),
      })
    );
  });

  it("goes back to every plan when the address loses its tab", async () => {
    window.history.replaceState(null, "", "?tab=blocked");
    render(<CoordPlansPage />);
    await screen.findByTestId("coord-plans-empty");
    act(() => window.history.replaceState(null, "", "/admin/coord/plans"));
    expect(await screen.findByTestId("coord-plans-blocked")).toBeVisible();
  });

  it("says so when the plan could not be loaded", async () => {
    const user = userEvent.setup();
    answer.detail = () => {
      throw new Error("502");
    };
    render(<CoordPlansPage />);
    await list();
    await user.click(await screen.findByText("2027-01-01-new"));
    expect(
      await screen.findByTestId("coord-plan-document-note")
    ).toHaveTextContent("could not be loaded");
  });
});

it("opens the record check behind ?view=records", () => {
  window.history.replaceState(null, "", "?view=records");
  render(<CoordPlansPage />);
  expect(screen.getByTestId("records-view")).toBeInTheDocument();
  expect(screen.queryByTestId("coord-plans-work")).toBeNull();
});
