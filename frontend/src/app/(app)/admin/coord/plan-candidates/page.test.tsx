/**
 * `/admin/coord/plan-candidates`: the plans to start next reach the screen with
 * their reason, can be started from there, and a failed read claims nothing.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const { answer, asked, spawnProps, search } = vi.hoisted(() => ({
  answer: {
    plans: (_qs: URLSearchParams): unknown => ({}),
    plan: (_slug: string): unknown => ({}),
    difficulty: (): unknown => ({ items: [], model_tiers: {} }),
  },
  asked: [] as string[],
  spawnProps: vi.fn(),
  search: { value: "", tell: new Set<() => void>() },
}));

vi.mock("@/services/service-factory", () => {
  const get = async (url: string) => {
    asked.push(url);
    const { pathname, searchParams } = new URL(url, "http://x");
    if (pathname.endsWith("/plan-library/difficulty"))
      return answer.difficulty();
    if (pathname.endsWith("/plan-library")) return { items: [] };
    if (pathname.endsWith("/operations/plans"))
      return answer.plans(searchParams);
    return answer.plan(decodeURIComponent(pathname.split("/").pop() ?? ""));
  };
  return {
    httpClient: {
      get,
      fetch: async (url: string) =>
        new Response(JSON.stringify(await get(url)), { status: 200 }),
    },
  };
});
// Next follows `history.replaceState`; so does this stand-in.
const nativeReplace = window.history.replaceState.bind(window.history);
window.history.replaceState = (state, unused, url) => {
  nativeReplace(state, unused, url);
  search.value = window.location.search;
  search.tell.forEach((tell) => tell());
};
vi.mock("next/navigation", async () => {
  const { useSyncExternalStore } = await import("react");
  return {
    usePathname: () => "/admin/coord/plan-candidates",
    useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
    useSearchParams: () =>
      new URLSearchParams(
        useSyncExternalStore(
          (tell) => {
            search.tell.add(tell);
            return () => search.tell.delete(tell);
          },
          () => search.value
        )
      ),
  };
});
vi.mock("@/components/admin/coord/SpawnModal", () => ({
  SpawnModal: (props: {
    onSuccess: (a: object) => void;
    onClose: () => void;
  }) => {
    spawnProps(props);
    return (
      <button
        onClick={() => {
          props.onSuccess({});
          props.onClose();
        }}
      >
        confirm
      </button>
    );
  },
}));

import CoordPlanCandidatesPage from "./page";

const unit = (slug: string, metadata: object = {}, over: object = {}) => ({
  slug,
  title: `Plan: title of ${slug}`,
  status: "vetted",
  has_body: true,
  live_sessions: [],
  metadata,
  ...over,
});
/** `vetted` answers with these rows, `ready` with none. */
const serve = (rows: object[]) => {
  answer.plans = (qs) => ({
    work_units: qs.get("status") === "vetted" ? rows : [],
    next_cursor: null,
  });
};
const headline = () => screen.getByTestId("coord-plan-candidates-health");
const open = async () => {
  render(<CoordPlanCandidatesPage />);
  await waitFor(() =>
    expect(headline()).not.toHaveTextContent("Reading which plans")
  );
};
const rowsIn = (testId: string) =>
  within(screen.getByTestId(testId)).getAllByTestId("coord-candidate-row");

beforeEach(() => {
  asked.length = 0;
  spawnProps.mockClear();
  window.history.replaceState(null, "", "/admin/coord/plan-candidates");
  answer.plan = () => {
    throw new Error("503");
  };
  answer.difficulty = () => ({ items: [], model_tiers: {} });
  serve([]);
});

describe("what to start next", () => {
  it("opens on the plans with a reason, and counts only what can start", async () => {
    serve([
      unit("2026-12-20-new", { area: "merge-train" }),
      unit("2026-12-01-goal", { initiative_item: "trust-instruments" }),
      unit("2026-12-02-after", { depends_on: ["2026-09-01-before"] }),
    ]);
    await open();
    expect(headline()).toHaveTextContent("2 checked plans are ready to start");
    expect(headline()).toHaveTextContent("1 more name another plan first");
    // Nothing waits for the operator: information only.
    expect(headline()).toHaveTextContent(
      "agents may start some by themselves, which ones is not known here"
    );
    expect(headline()).toHaveAttribute("data-health-level", "neutral");
    const [first] = rowsIn("coord-candidates-first");
    expect(first).toHaveTextContent(/^Title of 2026-12-01-goal/);
    expect(first).toHaveTextContent("written 2026-12-01");
    expect(first).toHaveTextContent("Goal: Trust instruments");
    expect(rowsIn("coord-candidates-rest")).toHaveLength(1);
  });

  it("asks coord for both words that mean checked and not started", async () => {
    await open();
    const statuses = asked
      .filter((u) => u.includes("/operations/plans?"))
      .map((u) => new URL(u, "http://x").searchParams.get("status"));
    expect(statuses.sort()).toEqual(["ready", "vetted"]);
    expect(headline()).toHaveTextContent("No checked plan is ready to start");
  });

  it("follows the list to its end", async () => {
    answer.plans = (qs) =>
      qs.get("status") !== "vetted"
        ? { work_units: [] }
        : qs.get("after_slug") === null
          ? {
              work_units: [unit("2026-12-02-a")],
              next_cursor: {
                after_slug: "2026-12-02-a",
                after_authored_at: null,
              },
            }
          : { work_units: [unit("2026-12-01-b")], next_cursor: null };
    await open();
    expect(headline()).toHaveTextContent("2 checked plans are ready to start");
  });

  it("shows more only when asked", async () => {
    serve(
      Array.from({ length: 12 }, (_, i) =>
        unit(`2026-12-${String(i + 1).padStart(2, "0")}-p`)
      )
    );
    await open();
    expect(rowsIn("coord-candidates-rest")).toHaveLength(10);
    await userEvent.click(screen.getByText("Show 2 more"));
    expect(rowsIn("coord-candidates-rest")).toHaveLength(12);
  });
});

describe("starting one", () => {
  it("opens the form for the plan, then says a session was requested", async () => {
    serve([unit("2026-12-01-goal", { initiative_item: "x", phases: [1, 2] })]);
    await open();
    await userEvent.click(
      within(screen.getByTestId("coord-candidate-row")).getByRole("button")
    );
    expect(screen.getByTestId("coord-candidate-why")).toHaveTextContent(
      "Goal: X · 2 steps"
    );
    // The shared panel's sentence for a plan in progress does not fit here.
    expect(screen.queryByText(/No session has reported/)).toBeNull();
    const start = await screen.findByTestId("coord-plan-start-session");
    await waitFor(() => expect(start).toBeEnabled());
    await userEvent.click(start);
    expect(spawnProps).toHaveBeenLastCalledWith(
      expect.objectContaining({
        planSlug: "2026-12-01-goal",
        workUnit: expect.objectContaining({ has_body: true }),
        instructions: expect.stringContaining("Plan: 2026-12-01-goal"),
      })
    );
    await userEvent.click(screen.getByText("confirm"));
    expect(screen.getByTestId("coord-candidate-note")).toHaveTextContent(
      "Session requested"
    );
  });
});

describe("a plan that names another first", () => {
  it("is looked up only once the group is opened", async () => {
    serve([
      unit("2026-12-02-after", { depends_on: ["2026-09-01-before"] }),
      unit("2026-12-01-lost", { depends_on: ["2026-09-02-unread"] }),
      unit(
        "2026-11-30-moved",
        { depends_on: ["2026-09-01-before"] },
        { vet_state: "moved" }
      ),
    ]);
    answer.plan = (slug) => {
      if (slug === "2026-09-02-unread") throw new Error("503");
      return { work_unit: { slug, status: "shipped" } };
    };
    await open();
    expect(asked.some((u) => u.includes("2026-09-01-before"))).toBe(false);
    await userEvent.click(screen.getByText("Check if those are done"));
    await waitFor(() => {
      const [after, lost, moved] = rowsIn("coord-candidates-waiting");
      expect(after).toHaveTextContent("Nothing in the way any more");
      expect(lost).toHaveTextContent("What comes first was not read");
      expect(moved).toHaveTextContent("Code changed since it was checked");
    });
  });
});

describe("what comes first is asked again", () => {
  const waiting = (n: number) =>
    Array.from({ length: n }, (_, i) =>
      unit(`2026-12-02-w${i}`, { depends_on: [`2026-09-01-before${i}`] })
    );
  const lookups = () => asked.filter((u) => u.includes("2026-09-01-before"));

  it("when the list was read again, and the old answer stays meanwhile", async () => {
    serve(waiting(1));
    answer.plan = () => ({ work_unit: { status: "in_progress" } });
    await open();
    await userEvent.click(screen.getByText("Check if those are done"));
    await screen.findByText("Waits for 1 plan", { selector: "span.truncate" });

    let finish = (_: unknown) => {};
    answer.plan = () => new Promise((resolve) => (finish = resolve));
    await userEvent.click(screen.getByTestId("coord-candidates-refresh"));
    await waitFor(() => expect(lookups()).toHaveLength(2));
    expect(screen.getByTestId("coord-candidate-note")).toHaveTextContent(
      "Waits for 1 plan"
    );
    await act(async () => finish({ work_unit: { status: "shipped" } }));
    await waitFor(() =>
      expect(screen.getByTestId("coord-candidate-note")).toHaveTextContent(
        "Nothing in the way any more"
      )
    );
  });

  it("starting with those a cut short round left out", async () => {
    serve(waiting(6));
    const finish: ((v: unknown) => void)[] = [];
    answer.plan = () => new Promise((resolve) => finish.push(resolve));
    await open();
    await userEvent.click(screen.getByText("Check if those are done"));
    await waitFor(() => expect(lookups()).toHaveLength(4));
    // One is answered, so the fifth is asked; then the list is read again.
    await act(async () => finish[0]!({ work_unit: { status: "shipped" } }));
    await waitFor(() => expect(lookups()).toHaveLength(5));
    await userEvent.click(screen.getByTestId("coord-candidates-refresh"));
    await waitFor(() => expect(lookups()).toHaveLength(9));
    expect(lookups().slice(5).join()).not.toContain("before0");
  });

  it("but not once the page is left", async () => {
    serve(waiting(6));
    const finish: ((v: unknown) => void)[] = [];
    answer.plan = () => new Promise((resolve) => finish.push(resolve));
    const { unmount } = render(<CoordPlanCandidatesPage />);
    await userEvent.click(await screen.findByText("Check if those are done"));
    await waitFor(() => expect(lookups()).toHaveLength(4));
    unmount();
    await act(async () =>
      finish.forEach((f) => f({ work_unit: { status: "shipped" } }))
    );
    expect(lookups()).toHaveLength(4);
  });
});

describe("filters", () => {
  it("narrow the list, stay in the address, and can be cleared", async () => {
    serve([unit("2026-12-02-apple"), unit("2026-12-01-pear")]);
    await open();
    await userEvent.type(screen.getByTestId("coord-candidates-search"), "pear");
    await waitFor(() =>
      expect(screen.getAllByTestId("coord-candidate-row")).toHaveLength(1)
    );
    expect(window.location.search).toBe("?q=pear");
    await userEvent.type(screen.getByTestId("coord-candidates-search"), "x");
    await screen.findByTestId("coord-candidates-empty");
    await userEvent.click(screen.getByText("Clear the filters"));
    expect(screen.getAllByTestId("coord-candidate-row")).toHaveLength(2);
    expect(window.location.search).toBe("");
  });

  it("says so when the difficulty in the address cannot be applied", async () => {
    window.history.replaceState(null, "", "?difficulty=low");
    answer.difficulty = () => {
      throw new Error("503");
    };
    serve([unit("2026-12-02-a")]);
    await open();
    expect(
      await screen.findByText(/ratings could not be read/)
    ).toBeInTheDocument();
    expect(screen.queryByTestId("coord-candidates-empty")).toBeNull();
  });

  it("follow a link that changes the address", async () => {
    serve([unit("2026-12-02-apple"), unit("2026-12-01-pear")]);
    await open();
    const box = screen.getByTestId("coord-candidates-search");
    await userEvent.type(box, "pear");
    await waitFor(() => expect(window.location.search).toBe("?q=pear"));
    act(() =>
      window.history.replaceState(null, "", "/admin/coord/plan-candidates")
    );
    expect(box).toHaveValue("");
    expect(screen.getAllByTestId("coord-candidate-row")).toHaveLength(2);
  });
});

describe("a read that is not whole", () => {
  it("says at least, and how many plans have unread sessions", async () => {
    answer.plans = (qs) => ({
      work_units:
        qs.get("status") === "vetted"
          ? [unit("2026-12-02-a", {}, { live_sessions: null })]
          : [],
      next_cursor: { after_slug: "x", after_authored_at: null },
    });
    await open();
    expect(headline()).toHaveTextContent("At least 1 checked plan is ready");
    expect(headline()).toHaveTextContent("sessions not read for 1");
    expect(screen.getByTestId("coord-candidate-note")).toHaveTextContent(
      "Sessions not read"
    );
  });
});

describe("a failed read", () => {
  it("claims no number when nothing was ever read", async () => {
    answer.plans = () => {
      throw new Error("504");
    };
    await open();
    expect(headline()).toHaveTextContent("Unknown which plans are ready");
    expect(screen.queryByTestId("coord-candidate-row")).toBeNull();
    expect(screen.queryByText(/No checked plan/)).toBeNull();
  });

  it("keeps the last good list, marked", async () => {
    serve([unit("2026-12-02-a")]);
    await open();
    answer.plans = () => {
      throw new Error("504");
    };
    await userEvent.click(screen.getByTestId("coord-candidates-refresh"));
    await waitFor(() =>
      expect(headline()).toHaveTextContent("the last refresh failed")
    );
    expect(screen.getAllByTestId("coord-candidate-row")).toHaveLength(1);
  });
});
