/**
 * SessionsConsole — the consolidated `/sessions` list.
 *
 * Plan `2026-08-26-sessions-console-consolidation.md` Phase 1, §8's
 * unit/render bar: *"all three D1 row classes render `–` and never `0`/`false`
 * for a missing half"*.
 *
 * The list poll is disabled and the fetcher injected, so no timer runs and no
 * network is touched. The clock is injected too, so the heartbeat bands and
 * every relative timestamp are deterministic.
 */

import { describe, expect, it, vi } from "vitest";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { SessionsApiError } from "@/lib/api/operations/sessions";
import { SessionsConsole, parseStatusTab } from "./SessionsConsole";
import type {
  ConsolidatedSessionRow,
  ConsolidatedSessionsResponse,
} from "./sessionConsoleStatus";

const NOW = Date.parse("2026-08-26T12:00:00.000Z");
const ago = (ms: number) => new Date(NOW - ms).toISOString();

const LINKED: ConsolidatedSessionRow = {
  id: "aaaaaaaa-0000-0000-0000-000000000001",
  device_id: "dev-a",
  row_class: "linked",
  session_kind: "terminal_claude",
  provider: "claude",
  state: "active",
  started_at: ago(600_000),
  last_heartbeat_at: ago(5_000),
  intent: { purpose: "ship the console" },
  agent_session: { id: "agent-1", status: "live", last_seen: ago(5_000) },
};

const LIFECYCLE_ONLY: ConsolidatedSessionRow = {
  id: "bbbbbbbb-0000-0000-0000-000000000002",
  device_id: "dev-a",
  row_class: "lifecycle_only",
  session_kind: "terminal_shell",
  provider: null,
  state: "active",
  started_at: ago(600_000),
  last_heartbeat_at: ago(5_000),
  intent: { purpose: "plain shell" },
  agent_session: null,
};

// The lifecycle keys are ABSENT, not null — that is exactly what the backend
// emits for a row with no `coord.sessions` half.
const AGENT_ONLY: ConsolidatedSessionRow = {
  id: "cccccccc-0000-0000-0000-000000000003",
  device_id: "dev-b",
  row_class: "agent_only",
  agent_session: {
    id: "cccccccc-0000-0000-0000-000000000003",
    status: "live",
    name: "brave-otter",
    last_seen: ago(20_000),
  },
};

/** Said its work is done, and is still open. */
const FINISHED_LIVE: ConsolidatedSessionRow = {
  ...LINKED,
  id: "eeeeeeee-0000-0000-0000-000000000005",
  intent: { purpose: "shipped the console" },
  session_status: "finished",
};

/** Closed without ever finishing. */
const CLOSED_UNFINISHED: ConsolidatedSessionRow = {
  ...LINKED,
  id: "ffffffff-0000-0000-0000-000000000006",
  intent: { purpose: "died mid-task" },
  state: "closed",
  session_status: "working",
};

function envelope(
  sessions: ConsolidatedSessionRow[],
  over: Partial<ConsolidatedSessionsResponse> = {}
): ConsolidatedSessionsResponse {
  return {
    count: sessions.length,
    scope: "all",
    shape: "consolidated",
    sessions,
    row_class_counts: {
      linked: 0,
      lifecycle_only: 0,
      agent_only: 0,
      unknown: 0,
    },
    agent_half: { read: "ok" },
    ...over,
  };
}

/**
 * The reads an OPEN row makes. Stubbed by default so a collapsed-row test
 * never touches the network, and so the "nothing fetches while shut" assertion
 * has something to count.
 */
function stubReaders() {
  return {
    coordinationReaders: {
      claims: vi.fn(async () => ({ claims: [], count: 0 })),
      agents: vi.fn(async () => ({ agents: [], count: 0 })),
      lineage: vi.fn(async () => ({ session_id: "s", actions: [] })),
    },
    readOutput: vi.fn(async () => ({
      session_id: "s",
      tier: "warm",
      chunks: [],
      count: 0,
    })),
    listArtifacts: vi.fn(async () => ({
      items: [],
      total: 0,
      offset: 0,
      limit: 10,
    })),
    // Phase 4: an OPEN row follows the session's SSE stream. Stubbed so a test
    // that expands a row still touches no network — and so "nothing fetches
    // while shut" can also count subscriptions.
    revalidation: { subscribe: vi.fn(() => () => {}) },
    // The page's one subproject lookup (plan 2026-11-08 subprojects).
    lookupSubprojects: vi.fn(async () => ({ items: {}, missing: [] })),
  };
}

function mount(
  response: ConsolidatedSessionsResponse | Error,
  props: Partial<React.ComponentProps<typeof SessionsConsole>> = {}
) {
  const fetcher = vi.fn(async () => {
    if (response instanceof Error) throw response;
    return response;
  });
  const stubs = stubReaders();
  render(
    <SessionsConsole
      pollEnabled={false}
      now={NOW}
      fetcher={fetcher as never}
      hostnameFor={(id) => (id === "dev-a" ? "alpha" : "beta")}
      {...(stubs as never)}
      {...props}
    />
  );
  return fetcher;
}

async function rowFor(id: string) {
  const rows = await screen.findAllByTestId("sessions-console-row");
  const row = rows.find((r) => r.getAttribute("data-row-key") === id);
  if (!row) throw new Error(`no row for ${id}`);
  return row;
}

// ---------------------------------------------------------------------------
// D1 — all three row classes render
// ---------------------------------------------------------------------------

describe("D1 — the three row classes", () => {
  it("renders one line per session for linked, lifecycle_only and agent_only", async () => {
    mount(envelope([LINKED, LIFECYCLE_ONLY, AGENT_ONLY]));
    await waitFor(async () =>
      expect(await screen.findAllByTestId("sessions-console-row")).toHaveLength(
        3
      )
    );
  });

  it("renders the machine as a COLUMN, not a grouping container", async () => {
    mount(envelope([LINKED, AGENT_ONLY]));
    const linkedRow = await rowFor(LINKED.id);
    expect(
      within(linkedRow).getByTestId("sessions-console-row-machine")
    ).toHaveTextContent("alpha");
    const agentRow = await rowFor(AGENT_ONLY.id);
    expect(
      within(agentRow).getByTestId("sessions-console-row-machine")
    ).toHaveTextContent("beta");
  });
});

// ---------------------------------------------------------------------------
// D2 — absence is not zero
// ---------------------------------------------------------------------------

describe("D2 — a missing half is said, never filled in", () => {
  async function open(row: ConsolidatedSessionRow) {
    mount(envelope([row]));
    const el = await rowFor(row.id);
    await userEvent.click(within(el).getByRole("button"));
    await screen.findByTestId("sessions-console-detail");
    return el;
  }

  it("a terminal without an agent says it has no history — not that history is empty", async () => {
    await open(LIFECYCLE_ONLY);
    expect(
      screen.getByTestId("sessions-console-detail-lineage-na")
    ).toHaveTextContent("No agent ran in this session, so it has no history.");
  });

  it("an agent_only row dashes its heartbeat and kind, and is not called ended", async () => {
    const row = await open(AGENT_ONLY);
    for (const name of ["heartbeat", "kind"]) {
      const cell = screen.getByTestId(
        `sessions-console-expansion-identity-${name}`
      );
      expect(cell).toHaveTextContent("–");
      expect(
        within(cell).getByTestId("sessions-console-unknown")
      ).toHaveAttribute("title");
    }
    expect(row.querySelector("[data-status-kind]")).toHaveAttribute(
      "data-status-kind",
      "working"
    );
    expect(screen.getByTestId("sessions-console-detail")).toHaveTextContent(
      /its last heartbeat is not known/
    );
  });

  it("an unresolved row shows the state coord served on it, and says what is missing", async () => {
    const unresolved: ConsolidatedSessionRow = {
      ...LINKED,
      id: "dddddddd-0000-0000-0000-000000000004",
      row_class: null,
      agent_session: null,
    };
    const row = await open(unresolved);
    expect(row.querySelector("[data-status-kind]")).toHaveAttribute(
      "data-status-kind",
      "working"
    );
    expect(
      screen.getByTestId("sessions-console-expansion-identity-heartbeat")
    ).toHaveTextContent("5s ago");
    expect(screen.getByTestId("sessions-console-detail")).toHaveTextContent(
      /its account is not known/
    );
  });
});

// ---------------------------------------------------------------------------
// The READ axis (readFailure.ts) is not the JOIN axis
// ---------------------------------------------------------------------------

describe("the read axis vs the join axis", () => {
  it("a failed FIRST read is UNKNOWN — the empty state refuses to claim zero", async () => {
    mount(new Error("GET /sessions failed: 502 - coord is not reachable"));
    const state = await screen.findByTestId("sessions-console-unknown-state");
    expect(state).toHaveTextContent(/could not be read/i);
    expect(state).toHaveTextContent(/There may still be sessions/i);
  });

  it("a landed read over an empty list says so — and how a session gets here", async () => {
    mount(envelope([]));
    const empty = await screen.findByTestId("sessions-console-empty");
    expect(screen.getByTestId("sessions-console-health")).toHaveTextContent(
      "No sessions"
    );
    expect(empty).toHaveTextContent(/Start one from any runner/);
  });

  it("a failed AGENT half keeps the rows and says sessions may be missing", async () => {
    // The read landed. `readIsUnknown(loaded=true, readFailed=false)` is false
    // for exactly this case, which is why the join axis needs its own spelling.
    mount(
      envelope([{ ...LINKED, row_class: null, agent_session: null }], {
        agent_half: { read: "failed", detail: "502: coord is not reachable" },
      })
    );
    expect(await screen.findAllByTestId("sessions-console-row")).toHaveLength(
      1
    );
    const health = screen.getByTestId("sessions-console-health");
    expect(health).toHaveTextContent(/part of the list could not be read/);
    expect(health).toHaveAttribute("data-health-level", "amber");
  });
});

// ---------------------------------------------------------------------------
// R6 — counts
// ---------------------------------------------------------------------------

describe("R6 — an unfetched count is a dash, a measured zero is a zero", () => {
  const tabText = (id: string) =>
    screen.getByTestId(`sessions-console-status-${id}`).textContent;

  it("counts every tab from the one answer — no tab waits to be opened", async () => {
    mount(
      envelope([
        LINKED,
        LIFECYCLE_ONLY,
        FINISHED_LIVE,
        CLOSED_UNFINISHED,
        { ...LINKED, id: "asked", session_status: "waiting_human" },
      ])
    );
    await screen.findAllByTestId("sessions-console-row");
    expect(tabText("all")).toBe("All5");
    expect(tabText("needs-you")).toBe("Needs you1");
    expect(tabText("stuck")).toBe("Stuck0");
    expect(tabText("working")).toBe("Working1");
    expect(tabText("stopped")).toBe("Stopped unfinished1");
    expect(tabText("finished")).toBe("Finished1");
    expect(tabText("ended")).toBe("Ended0");
    expect(tabText("terminals")).toBe("Terminals1");
    // A tab for a rare state is there only while something is in it.
    expect(screen.queryByTestId("sessions-console-status-unknown")).toBeNull();
  });

  it("an unknown read dashes every tab", async () => {
    mount(new Error("GET /sessions failed: 502 - down"));
    await screen.findByTestId("sessions-console-unknown-state");
    for (const tab of screen.getAllByTestId(/^sessions-console-status-/)) {
      expect(tab).toHaveTextContent(/–$/);
    }
    expect(screen.queryByTestId("sessions-console-stats")).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// R6 — FilterChips: empty selection means NO filter
// ---------------------------------------------------------------------------

describe("the facets", () => {
  it("start with an empty selection, which is NO filter — no synthetic 'any'", async () => {
    mount(envelope([LINKED, LIFECYCLE_ONLY, AGENT_ONLY]));
    await screen.findAllByTestId("sessions-console-row");
    const kind = screen.getByTestId("sessions-console-kind");
    expect(kind).toHaveAttribute("data-selected", "");
    // The `all` chip is a CLEAR action, not a member of the vocabulary.
    expect(screen.getByTestId("sessions-console-kind-all")).toHaveAttribute(
      "aria-pressed",
      "true"
    );
    expect(within(kind).queryByTestId("sessions-console-kind-any")).toBeNull();
  });

  it("selecting a kind narrows the list, and deselecting widens it back", async () => {
    mount(envelope([LINKED, LIFECYCLE_ONLY, AGENT_ONLY]));
    await screen.findAllByTestId("sessions-console-row");
    const chip = screen.getByTestId("sessions-console-kind-terminal_shell");
    await userEvent.click(chip);
    await waitFor(() =>
      expect(screen.getAllByTestId("sessions-console-row")).toHaveLength(1)
    );
    await userEvent.click(chip);
    await waitFor(() =>
      expect(screen.getAllByTestId("sessions-console-row")).toHaveLength(3)
    );
  });
});

// ---------------------------------------------------------------------------
// The tabs: one state per session (plan
// 2027-01-01-ux-operator-pages-batch-1 Phase 9). They replace the three
// `?status=` tabs and the finished/unfinished filter.
// ---------------------------------------------------------------------------

describe("the tabs", () => {
  const keys = () =>
    screen
      .queryAllByTestId("sessions-console-row")
      .map((r) => r.getAttribute("data-row-key"));
  const openTab = (id: string) =>
    userEvent.click(screen.getByTestId(`sessions-console-status-${id}`));

  it("narrow the list to one state, and All widens it back", async () => {
    mount(envelope([FINISHED_LIVE, CLOSED_UNFINISHED, LINKED]));
    await screen.findAllByTestId("sessions-console-row");
    // What is getting on first, what is over last.
    expect(keys()).toEqual([LINKED.id, CLOSED_UNFINISHED.id, FINISHED_LIVE.id]);
    await openTab("stopped");
    expect(keys()).toEqual([CLOSED_UNFINISHED.id]);
    // Who continues it is not in this list, so the tab says where it is.
    expect(
      screen.getByTestId("sessions-console-unfinished-link")
    ).toHaveAttribute("href", "/admin/coord/unfinished");
    await openTab("finished");
    expect(keys()).toEqual([FINISHED_LIVE.id]);
    await openTab("all");
    expect(keys()).toHaveLength(3);
  });

  it("a session that never reported on its work is not called finished or unfinished", async () => {
    mount(envelope([LINKED]));
    const row = await rowFor(LINKED.id);
    expect(row.textContent).not.toMatch(/finished/i);
  });

  it("an emptied tab says it is the tab, not the fleet, that is empty", async () => {
    mount(envelope([LINKED]));
    await screen.findAllByTestId("sessions-console-row");
    await openTab("stuck");
    expect(screen.getByTestId("sessions-console-empty")).toHaveTextContent(
      /Try another tab/
    );
  });

  it("Ended also asks coord for closed sessions, and counts them", async () => {
    const older = (n: number): ConsolidatedSessionRow => ({
      ...LINKED,
      id: `older-${n}`,
      state: "closed",
      session_status: "finished",
    });
    const fetcher = vi.fn(async ({ status }: { status?: string }) =>
      status === "closed"
        ? envelope([older(1), older(2)])
        : envelope([LINKED, older(1)])
    );
    mount(envelope([]), { fetcher: fetcher as never });
    await screen.findAllByTestId("sessions-console-row");
    expect(fetcher.mock.calls.every(([a]) => a.status === undefined)).toBe(
      true
    );
    await openTab("ended");
    await waitFor(() => expect(keys()).toEqual(["older-1", "older-2"]));
    expect(
      screen.getByTestId("sessions-console-status-ended")
    ).toHaveTextContent(/^Ended2$/);
    // The strip and the other tabs still answer for the whole list.
    expect(screen.getByTestId("sessions-console-status-all")).toHaveTextContent(
      /^All2$/
    );
    expect(screen.getByTestId("sessions-console-health")).toHaveTextContent(
      "1 working on 1 computer"
    );
  });
});

describe("answers that arrive late or not at all", () => {
  const text = (id: string) => screen.getByTestId(id).textContent;

  it("a slow older answer never replaces a newer one", async () => {
    const pending: Array<(r: ConsolidatedSessionsResponse) => void> = [];
    mount(envelope([]), {
      fetcher: (() => new Promise((resolve) => pending.push(resolve))) as never,
    });
    await waitFor(() => expect(pending).toHaveLength(1));
    fireEvent.click(screen.getByTestId("sessions-console-refresh"));
    await waitFor(() => expect(pending).toHaveLength(2));
    pending[1]!(envelope([LINKED, FINISHED_LIVE]));
    await waitFor(() =>
      expect(text("sessions-console-status-all")).toBe("All2")
    );
    await act(async () => pending[0]!(envelope([LINKED])));
    expect(text("sessions-console-status-all")).toBe("All2");
  });

  it("a failed read of older ended sessions is said there, and does not age the strip", async () => {
    const fetcher = async ({ status }: { status?: string }) => {
      if (status === "closed") throw new Error("502");
      return envelope([LINKED]);
    };
    mount(envelope([]), { fetcher: fetcher as never });
    await screen.findAllByTestId("sessions-console-row");
    await userEvent.click(screen.getByTestId("sessions-console-status-ended"));
    expect(
      await screen.findByTestId("sessions-console-closed-failed")
    ).toBeInTheDocument();
    expect(screen.queryByTestId("sessions-console-stale")).toBeNull();
  });

  it("the Ended count goes back to the refreshed list when the tab is left", async () => {
    const ended = { ...LINKED, state: "closed", session_status: "finished" };
    const fetcher = async ({ status }: { status?: string }) =>
      envelope(
        status === "closed"
          ? [ended, { ...ended, id: "e-2" }]
          : [LINKED, { ...ended, id: "e-2" }]
      );
    mount(envelope([]), { fetcher: fetcher as never });
    await screen.findAllByTestId("sessions-console-row");
    await userEvent.click(screen.getByTestId("sessions-console-status-ended"));
    await waitFor(() =>
      expect(text("sessions-console-status-ended")).toBe("Ended2")
    );
    await userEvent.click(screen.getByTestId("sessions-console-status-all"));
    expect(text("sessions-console-status-ended")).toBe("Ended1");
  });
});

describe("a `?device=` link", () => {
  it("says the list is one computer's, and how to see the rest", async () => {
    mount(envelope([]), { initialDevice: "dev-a" });
    expect(
      await screen.findByTestId("sessions-console-empty")
    ).not.toHaveTextContent(/No sessions yet/);
    const note = screen.getByTestId("sessions-console-device");
    expect(note).toHaveTextContent("Only sessions on alpha.");
    expect(within(note).getByRole("link")).toHaveAttribute("href", "/sessions");
  });

  it("keeps one computer's answer under that computer until every computer's is in", async () => {
    let answer: (r: ConsolidatedSessionsResponse) => void = () => {};
    const fetcher = ({ device }: { device?: string }) =>
      device
        ? Promise.resolve(envelope([]))
        : new Promise<ConsolidatedSessionsResponse>((resolve) => {
            answer = resolve;
          });
    const at = (initialDevice?: string) => (
      <SessionsConsole
        pollEnabled={false}
        now={NOW}
        fetcher={fetcher as never}
        hostnameFor={() => "alpha"}
        initialDevice={initialDevice}
        {...(stubs as never)}
      />
    );
    const stubs = stubReaders();
    const { rerender } = render(at("dev-a"));
    await screen.findByTestId("sessions-console-empty");
    rerender(at(undefined));
    const health = screen.getByTestId("sessions-console-health");
    expect(health).toHaveTextContent("No sessions on alpha");
    expect(screen.getByTestId("sessions-console-empty")).not.toHaveTextContent(
      /No sessions yet/
    );
    await act(async () => answer(envelope([LINKED])));
    expect(health).not.toHaveTextContent(/alpha/);
    expect(screen.getAllByTestId("sessions-console-row")).toHaveLength(1);
  });
});

describe("the row", () => {
  it("shows one state, and a reason only where it adds something", async () => {
    mount(envelope([FINISHED_LIVE, CLOSED_UNFINISHED]));
    const done = await rowFor(FINISHED_LIVE.id);
    expect(done.querySelectorAll("[data-status-kind]")).toHaveLength(1);
    expect(done).toHaveTextContent("✓ finished");
    expect(done).not.toHaveTextContent(/still open/);
    expect(await rowFor(CLOSED_UNFINISHED.id)).toHaveTextContent(
      "did not say it was finished"
    );
  });

  it("says in the open row what is wanted, and where to answer", async () => {
    // A narrow row has no room for the reason, and a phone has no tooltip.
    mount(envelope([{ ...LINKED, session_status: "waiting_human" }]));
    const row = await rowFor(LINKED.id);
    await userEvent.click(within(row).getByRole("button"));
    const reason = await screen.findByTestId("sessions-console-detail-reason");
    // The state does not prove that a question was sent, so none is promised.
    expect(reason).toHaveTextContent(
      "needs you: asked you a question. If it sent the question here, it is under Questions. If not, answer in the session itself."
    );
    expect(within(reason).getByRole("link")).toHaveAttribute(
      "href",
      "/admin/coord/questions"
    );
  });

  it("keeps the id in the name's tooltip, and names a session by more than a placeholder", async () => {
    mount(
      envelope([
        {
          ...LINKED,
          intent: { purpose: "Claude Code session (transcript bind)" },
          agent_session: { ...LINKED.agent_session!, name: "brave-otter" },
        },
      ])
    );
    const name = within(await rowFor(LINKED.id)).getByTestId(
      "sessions-console-row-purpose"
    );
    expect(name).toHaveTextContent("brave-otter");
    expect(name.getAttribute("title")).toContain(LINKED.id);
  });
});

describe("a long list", () => {
  it("draws 100 rows, says how many there are, and adds more on request", async () => {
    const many = Array.from({ length: 130 }, (_, i) => ({
      ...LINKED,
      id: `many-${String(i).padStart(3, "0")}`,
    }));
    mount(envelope(many));
    expect(await screen.findAllByTestId("sessions-console-row")).toHaveLength(
      100
    );
    expect(screen.getByTestId("sessions-console-page")).toHaveTextContent(
      "100 of 130 shown"
    );
    const more = screen.getByTestId("sessions-console-more");
    expect(more).toHaveTextContent("Show 30 more");
    fireEvent.click(more);
    expect(screen.getAllByTestId("sessions-console-row")).toHaveLength(130);
    expect(screen.queryByTestId("sessions-console-more")).toBeNull();
    // A refresh is the same question: what was shown stays shown.
    fireEvent.click(screen.getByTestId("sessions-console-refresh"));
    await waitFor(() =>
      expect(screen.getAllByTestId("sessions-console-row")).toHaveLength(130)
    );
  });
});

// ---------------------------------------------------------------------------
// The wire params the redirected routes bring with them
// ---------------------------------------------------------------------------

describe("the request", () => {
  it("forwards ?device= verbatim as a SERVER filter", async () => {
    const fetcher = mount(envelope([]), { initialDevice: "dev-b" });
    await waitFor(() => expect(fetcher).toHaveBeenCalled());
    expect(fetcher.mock.calls[0][0]).toMatchObject({ device: "dev-b" });
  });

  it("sends no status on the `all` tab — an empty filter is not a value", async () => {
    const fetcher = mount(envelope([]));
    await waitFor(() => expect(fetcher).toHaveBeenCalled());
    expect(fetcher.mock.calls[0][0].status).toBeUndefined();
  });

  // Phase 3: `/admin/agent-sessions?live=true` 308s to `/sessions?status=live`.
  // Without `initialStatus` the mapped param would land on a page that ignores
  // it — a redirect that LOOKS like it carried the filter over and did not.
  it("opens on the tab the redirect asked for", async () => {
    mount(envelope([LINKED, FINISHED_LIVE]), {
      initialStatus: parseStatusTab("live") ?? undefined,
    });
    expect(await screen.findAllByTestId("sessions-console-row")).toHaveLength(
      1
    );
    expect(screen.getByTestId("sessions-console-row")).toHaveAttribute(
      "data-row-key",
      LINKED.id
    );
  });
});

describe("parseStatusTab", () => {
  it("accepts the tab ids, and the words older links use", () => {
    expect(parseStatusTab("all")).toBe("all");
    expect(parseStatusTab("needs-you")).toBe("needs-you");
    expect(parseStatusTab("live")).toBe("working");
    expect(parseStatusTab("stale")).toBe("stopped");
    expect(parseStatusTab("closed")).toBe("ended");
  });

  it("returns null for anything else rather than widening to `all`", () => {
    // Widening would make a typo'd deep link render as a working one.
    expect(parseStatusTab("LIVE")).toBeNull();
    expect(parseStatusTab("running")).toBeNull();
    expect(parseStatusTab("toString")).toBeNull();
    expect(parseStatusTab("")).toBeNull();
    expect(parseStatusTab(null)).toBeNull();
    expect(parseStatusTab(undefined)).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Phase 2 — D3: the detail expands IN PLACE, with all five slots
// ---------------------------------------------------------------------------

describe("D3 — the expansion", () => {
  it("renders BELOW the row it belongs to, not as a slide-over", async () => {
    mount(envelope([LINKED]));
    const row = await rowFor(LINKED.id);
    await userEvent.click(within(row).getByRole("button"));
    const detail = await screen.findByTestId("sessions-console-detail");
    // R5: the panel is a CHILD of the row, sharing its border. A sheet would
    // be a sibling of the list, portalled to the document body.
    expect(row.contains(detail)).toBe(true);
  });

  it("fills all five RecordDetail slots — why, problems, actions, history, raw", async () => {
    mount(envelope([LINKED]));
    const row = await rowFor(LINKED.id);
    await userEvent.click(within(row).getByRole("button"));
    const detail = await screen.findByTestId("sessions-console-detail");

    expect(
      within(detail).getByTestId("sessions-console-expansion-identity")
    ).toBeInTheDocument(); // why
    expect(
      within(detail).getByTestId("sessions-console-detail-coordination")
    ).toBeInTheDocument(); // problems
    expect(
      within(detail).getByTestId("sessions-console-open-full")
    ).toHaveAttribute("href", `/sessions/${LINKED.id}`);
    expect(
      within(detail).getByTestId("session-transcript-stores")
    ).toBeInTheDocument(); // actions
    expect(
      within(detail).getByTestId("sessions-console-detail-lineage")
    ).toBeInTheDocument(); // history
    expect(detail).toHaveTextContent("row_class"); // raw
  });

  it("makes NO coordination read while the row is shut", async () => {
    const stubs = stubReaders();
    render(
      <SessionsConsole
        pollEnabled={false}
        now={NOW}
        fetcher={(async () => envelope([LINKED])) as never}
        {...(stubs as never)}
      />
    );
    await screen.findAllByTestId("sessions-console-row");
    expect(stubs.coordinationReaders.claims).not.toHaveBeenCalled();
    expect(stubs.readOutput).not.toHaveBeenCalled();
    expect(stubs.listArtifacts).not.toHaveBeenCalled();
  });

  it("says the locks are those of every session on the computer, with no made-up age", async () => {
    const stubs = stubReaders();
    stubs.coordinationReaders.claims = vi.fn(async () => ({
      claims: [
        {
          id: "branch_name:agent/a-neighbour",
          kind: "branch_name",
          resource_key: "agent/a-neighbour",
          machine_id: LINKED.device_id,
          // The backend puts the time of the READ here, not of the lock.
          acquired_at: new Date(NOW).toISOString(),
        },
      ],
      count: 1,
    })) as never;
    render(
      <SessionsConsole
        pollEnabled={false}
        now={NOW}
        fetcher={(async () => envelope([LINKED])) as never}
        {...(stubs as never)}
      />
    );
    const row = await rowFor(LINKED.id);
    await userEvent.click(within(row).getByRole("button"));

    const block = await screen.findByTestId(
      "sessions-console-detail-coordination"
    );
    await waitFor(() => expect(block).toHaveTextContent("1 lock found"));
    expect(block).toHaveTextContent(/All sessions on /);
    expect(block).toHaveTextContent("agent/a-neighbour");
    expect(block).not.toHaveTextContent(/held .* ago/);
  });

  it("distinguishes 'coord answered none' from 'the read did not land'", async () => {
    const stubs = stubReaders();
    stubs.coordinationReaders.agents = vi.fn(async () => {
      throw new SessionsApiError("GET /agent-status failed: 502", 502);
    }) as never;
    render(
      <SessionsConsole
        pollEnabled={false}
        now={NOW}
        fetcher={(async () => envelope([LINKED])) as never}
        {...(stubs as never)}
      />
    );
    const row = await rowFor(LINKED.id);
    await userEvent.click(within(row).getByRole("button"));

    // The claims read ANSWERED with an empty list — that is data.
    const claims = await screen.findByTestId("sessions-console-detail-claims");
    await waitFor(() => expect(claims).toHaveTextContent("No locks found."));
    // The status read did NOT land, and says so.
    const agents = screen.getByTestId("sessions-console-detail-agent-status");
    await waitFor(() =>
      expect(agents).toHaveTextContent(
        "The reported statuses could not be read."
      )
    );
    expect(agents.textContent).not.toMatch(/^0$|\bfalse\b/i);
  });
});

// ---------------------------------------------------------------------------
// Phase 2 — BOTH transcript stores, and the per-row indicator
// ---------------------------------------------------------------------------

describe("the two transcript stores", () => {
  it("reports the coord tier once the row is opened", async () => {
    const readOutput = vi.fn(async () => ({
      session_id: "s",
      tier: "warm",
      chunks: [{ chunk_offset: 0, payload_b64: "aGk=" }],
      count: 1,
    }));
    mount(envelope([LINKED]), { readOutput: readOutput as never });
    const row = await rowFor(LINKED.id);
    await userEvent.click(within(row).getByRole("button"));
    await waitFor(() =>
      expect(
        within(row).getByTestId("session-transcript-live")
      ).toHaveTextContent("warm")
    );
  });

  it("links the PERMANENT copy — the forward half of the round trip", async () => {
    const stubs = stubReaders();
    stubs.listArtifacts = vi.fn(async () => ({
      items: [
        {
          id: "artifact-9",
          claude_session_id: "agent-1",
          account_label: "work",
          coord_session_id: LINKED.id,
          body_source: "disk_verbatim",
          content_sha256: "abc",
          turn_count: 12,
          byte_count: 99,
          last_activity_at: null,
        },
      ],
      total: 1,
      offset: 0,
      limit: 10,
    })) as never;
    render(
      <SessionsConsole
        pollEnabled={false}
        now={NOW}
        fetcher={(async () => envelope([LINKED])) as never}
        {...(stubs as never)}
      />
    );
    const row = await rowFor(LINKED.id);
    await userEvent.click(within(row).getByRole("button"));

    const links = await screen.findByTestId("session-transcript-archive-links");
    expect(within(links).getByRole("link")).toHaveAttribute(
      "href",
      "/sessions/repository/artifact-9"
    );
    // It is looked up by the archive's OWN identity column, not the coord id.
    expect(stubs.listArtifacts).toHaveBeenCalledWith(
      expect.objectContaining({ claudeSessionId: "agent-1" })
    );
  });

  it("a session with no archived row renders –, NOT 'no transcript'", async () => {
    mount(envelope([LINKED]));
    const row = await rowFor(LINKED.id);
    await userEvent.click(within(row).getByRole("button"));

    const state = await screen.findByTestId("session-transcript-archive-state");
    await waitFor(() => expect(state).toHaveTextContent("–"));
    expect(state.textContent).not.toMatch(/closed|false|^0$/i);
    expect(state).toHaveAttribute(
      "title",
      expect.stringContaining("holds no row")
    );
    expect(screen.queryByTestId("session-transcript-archive-links")).toBeNull();
  });

  it("keeps the two stores as TWO — coord's stream is not the archive", async () => {
    mount(envelope([LINKED]));
    const row = await rowFor(LINKED.id);
    await userEvent.click(within(row).getByRole("button"));
    const stores = await screen.findByTestId("session-transcript-stores");
    expect(
      within(stores).getByTestId("session-transcript-live")
    ).toHaveTextContent(/coord/i);
    expect(
      within(stores).getByTestId("session-transcript-archive")
    ).toHaveTextContent(/qontinui-web/i);
    expect(stores).toHaveTextContent(/7 days/i);
  });
});

// ---------------------------------------------------------------------------
// The Account column, the account facet, and search by name / id / trailer —
// plan `2026-10-19-session-lookup-by-name-shows-claude-account-in-web` Phase 3
// ---------------------------------------------------------------------------

const SID = "86e2b721-8270-49fe-bb15-6c8b33b000c8";

function withAgent(
  base: ConsolidatedSessionRow,
  id: string,
  agent: Partial<NonNullable<ConsolidatedSessionRow["agent_session"]>>
): ConsolidatedSessionRow {
  return {
    ...base,
    id,
    agent_session: {
      ...(base.agent_session ?? { id }),
      device_id: base.device_id ?? null,
      ...agent,
    },
  };
}

async function accountCellFor(id: string) {
  return within(await rowFor(id)).getByTestId("sessions-console-row-account");
}

describe("the Account column — never blank, three UNKNOWNs kept apart", () => {
  it("renders the stamped account label", async () => {
    const row = withAgent(LINKED, "acc-1", {
      account: "qontinui",
      config_dir: "C:/claude/.claude-qontinui",
    });
    mount(envelope([row]));
    const cell = await accountCellFor("acc-1");
    expect(cell).toHaveTextContent("qontinui");
    expect(cell).toHaveAttribute("data-account-state", "known");
  });

  it("renders `default` with its config dir", async () => {
    const row = withAgent(LINKED, "acc-2", {
      account: "default",
      config_dir: "/home/spinak/.claude",
    });
    mount(envelope([row]));
    expect(await accountCellFor("acc-2")).toHaveTextContent(
      "default (/home/spinak/.claude)"
    );
  });

  it("agent half read, account null → not known: not yet reported by <device>", async () => {
    const row = withAgent(LINKED, "acc-3", { account: null });
    mount(envelope([row]));
    const cell = await accountCellFor("acc-3");
    // dev-a is `alpha` through the console's own machine label.
    expect(cell).toHaveTextContent(/^– account not known$/);
    expect(cell.title).toMatch(/not yet reported by alpha/);
    expect(cell).toHaveAttribute("data-account-state", "unknown");
  });

  it("row_class null → not known: agent half unread (<detail>)", async () => {
    const row: ConsolidatedSessionRow = {
      ...LINKED,
      id: "acc-4",
      row_class: null,
      agent_session: null,
    };
    mount(
      envelope([row], {
        agent_half: { read: "failed", detail: "502: coord is not reachable" },
      })
    );
    const cell = await accountCellFor("acc-4");
    expect(cell).toHaveAttribute("data-account-state", "unknown");
    expect(cell.title).toContain("502: coord is not reachable");
  });

  it("the field ABSENT from coord's row → not known: coord does not report the account yet", async () => {
    // LINKED's agent half carries no `account` key: the deployed coord's shape.
    mount(envelope([LINKED]));
    const cell = await accountCellFor(LINKED.id);
    expect(cell).toHaveAttribute("data-account-state", "unknown");
    expect(cell.title).toMatch(/does not report/);
    expect(cell.textContent).not.toMatch(/not yet reported by|none/i);
  });

  it("a lifecycle_only row is a not-applicable dash, never 'none'", async () => {
    mount(envelope([LIFECYCLE_ONLY]));
    const cell = await accountCellFor(LIFECYCLE_ONLY.id);
    expect(cell).toHaveTextContent("–");
    expect(cell).toHaveAttribute("data-account-state", "not-applicable");
    expect(
      within(cell).getByTestId("sessions-console-unknown")
    ).toHaveAttribute("title", expect.stringContaining("not applicable"));
  });

  it("carries the full sentence in a title, so a narrow column hides nothing", async () => {
    const row = withAgent(LINKED, "acc-5", { account: null });
    mount(envelope([row]));
    expect(await accountCellFor("acc-5")).toHaveAttribute(
      "title",
      expect.stringContaining("not yet reported by alpha")
    );
  });

  it("no row's account cell is ever empty", async () => {
    mount(envelope([LINKED, LIFECYCLE_ONLY, AGENT_ONLY]));
    await screen.findAllByTestId("sessions-console-row");
    const cells = screen.getAllByTestId("sessions-console-row-account");
    expect(cells).toHaveLength(3);
    for (const cell of cells) expect(cell.textContent?.trim()).not.toBe("");
  });
});

describe("the account facet", () => {
  it("narrows to one account, with one UNKNOWN chip and no chip for shells", async () => {
    const q = withAgent(LINKED, "f-1", { account: "qontinui" });
    const g = withAgent(LINKED, "f-2", { account: "gmail" });
    mount(envelope([q, g, LINKED, LIFECYCLE_ONLY]));
    await screen.findAllByTestId("sessions-console-row");
    const unknownChip = screen.getByTestId("sessions-console-account-unknown");
    expect(unknownChip).toHaveTextContent("not known");
    expect(unknownChip).toHaveTextContent("1");

    await userEvent.click(
      screen.getByTestId("sessions-console-account-qontinui")
    );
    await waitFor(() =>
      expect(screen.getAllByTestId("sessions-console-row")).toHaveLength(1)
    );
    expect(screen.getByTestId("sessions-console-row")).toHaveAttribute(
      "data-row-key",
      "f-1"
    );
  });

  it("a list emptied by the account facet says a FILTER emptied it", async () => {
    mount(
      envelope([
        withAgent(LINKED, "f-3", { account: "qontinui" }),
        LIFECYCLE_ONLY,
      ])
    );
    await screen.findAllByTestId("sessions-console-row");
    await userEvent.click(
      screen.getByTestId("sessions-console-account-qontinui")
    );
    await userEvent.click(
      screen.getByTestId("sessions-console-kind-terminal_shell")
    );
    expect(
      await screen.findByTestId("sessions-console-empty")
    ).toHaveTextContent(/clear the search or a filter/);
  });
});

describe("search by name, session id, or a pasted trailer line", () => {
  it("a pasted `Session-Id:` line goes on the wire as the bare id", async () => {
    const fetcher = mount(envelope([]));
    await waitFor(() => expect(fetcher).toHaveBeenCalled());
    await userEvent.click(screen.getByTestId("sessions-console-query"));
    await userEvent.paste(`Session-Id: ${SID}`);
    await waitFor(() =>
      expect(fetcher.mock.calls.some((c) => c[0]?.q === SID)).toBe(true)
    );
    expect(
      fetcher.mock.calls.some((c) => /Session-Id/i.test(c[0]?.q ?? ""))
    ).toBe(false);
    expect(
      screen.getByTestId("sessions-console-query-trailer")
    ).toHaveTextContent(`Searching for ${SID} from the Session-Id line.`);
  });

  it("a pasted `Session-Name:` line goes on the wire as the name", async () => {
    const fetcher = mount(envelope([]));
    await waitFor(() => expect(fetcher).toHaveBeenCalled());
    await userEvent.click(screen.getByTestId("sessions-console-query"));
    await userEvent.paste("Session-Name: spaceship-latency");
    await waitFor(() =>
      expect(
        fetcher.mock.calls.some((c) => c[0]?.q === "spaceship-latency")
      ).toBe(true)
    );
  });

  it("a plain name goes on the wire unchanged, with no trailer note", async () => {
    const fetcher = mount(envelope([]));
    await waitFor(() => expect(fetcher).toHaveBeenCalled());
    await userEvent.click(screen.getByTestId("sessions-console-query"));
    await userEvent.paste("spaceship-latency");
    await waitFor(() =>
      expect(
        fetcher.mock.calls.some((c) => c[0]?.q === "spaceship-latency")
      ).toBe(true)
    );
    expect(screen.queryByTestId("sessions-console-query-trailer")).toBeNull();
  });

  it("a name matching several sessions renders EVERY match, each with its own account", async () => {
    // Names are not unique (a reused `merge-train-steward`, a resumed session
    // under another account) — collapsing to one would hide the others.
    const first = withAgent(LINKED, "m-1", {
      tag_name: "spaceship-latency",
      account: "qontinui",
      config_dir: "C:/claude/.claude-qontinui",
    });
    const second = withAgent(AGENT_ONLY, "m-2", {
      id: "m-2",
      tag_name: "spaceship-latency",
      account: "default",
      config_dir: "/home/spinak/.claude",
    });
    mount(envelope([first, second]));
    const rows = await screen.findAllByTestId("sessions-console-row");
    expect(rows.map((r) => r.getAttribute("data-row-key")).sort()).toEqual([
      "m-1",
      "m-2",
    ]);
    expect(await accountCellFor("m-1")).toHaveTextContent("qontinui");
    expect(await accountCellFor("m-2")).toHaveTextContent(
      "default (/home/spinak/.claude)"
    );
  });
});

describe("matches hidden by a server filter are counted, never silent", () => {
  // Only a SERVER filter can hide one: a `?device=` link, or Ended's own read.
  it("says how many, above the list, empty or not", async () => {
    mount(envelope([], { withheld_by_filter: 2 }), { initialDevice: "dev-a" });
    await screen.findByTestId("sessions-console-empty");
    expect(screen.getByTestId("sessions-console-withheld")).toHaveTextContent(
      "2 more sessions are not shown here"
    );
  });

  it("says nothing when nothing was hidden, or the backend did not report it", async () => {
    mount(envelope([LINKED], { withheld_by_filter: 0 }));
    await screen.findAllByTestId("sessions-console-row");
    expect(screen.queryByTestId("sessions-console-withheld")).toBeNull();
  });
});

describe("the subproject chip (plan 2026-11-08 subprojects, Phase 6)", () => {
  it("asks for the page's subprojects in ONE lookup, by Claude Code session id", async () => {
    const lookupSubprojects = vi.fn(async (_ids: readonly string[]) => ({
      items: {
        "agent-1": { id: "sp-1", title: "console work", headline: "working" },
      },
      missing: ["cccccccc-0000-0000-0000-000000000003"],
    }));
    mount(envelope([LINKED, LIFECYCLE_ONLY, AGENT_ONLY]), {
      lookupSubprojects: lookupSubprojects as never,
    });
    const linked = await rowFor(LINKED.id);
    await waitFor(() =>
      expect(
        within(linked).getByTestId("sessions-console-row-subproject")
      ).toHaveTextContent("console work")
    );
    expect(lookupSubprojects).toHaveBeenCalledTimes(1);
    expect(lookupSubprojects.mock.calls[0]?.[0]).toEqual([
      "agent-1",
      "cccccccc-0000-0000-0000-000000000003",
    ]);
    // A shell has no Claude Code session id: not applicable, said as a dash.
    const shell = await rowFor(LIFECYCLE_ONLY.id);
    expect(
      within(shell)
        .getByTestId("sessions-console-row-subproject")
        .querySelector("[data-chip]")
    ).toHaveAttribute("data-chip", "not_applicable");
    // No live membership is "none" — a dash that says so, never a guess.
    const agentOnly = await rowFor(AGENT_ONLY.id);
    expect(
      within(agentOnly)
        .getByTestId("sessions-console-row-subproject")
        .querySelector("[data-chip]")
    ).toHaveAttribute("data-chip", "none");
  });

  it("looks a row up by its bridge column when the agent half did not answer, and says unknown when there is no id at all", async () => {
    const bridged: ConsolidatedSessionRow = {
      ...LIFECYCLE_ONLY,
      id: "dddddddd-0000-0000-0000-000000000004",
      row_class: null,
      session_kind: "terminal_claude",
      claude_code_session_id: "agent-9",
    };
    const unknown: ConsolidatedSessionRow = {
      ...LIFECYCLE_ONLY,
      id: "eeeeeeee-0000-0000-0000-000000000005",
      row_class: null,
      session_kind: "terminal_claude",
      claude_code_session_id: null,
    };
    const lookupSubprojects = vi.fn(async (_ids: readonly string[]) => ({
      items: {
        "agent-9": { id: "sp-9", title: "bridged work", headline: "waiting" },
      },
      missing: [],
    }));
    mount(envelope([bridged, unknown]), {
      lookupSubprojects: lookupSubprojects as never,
    });
    const bridgedRow = await rowFor(bridged.id);
    await waitFor(() =>
      expect(
        within(bridgedRow).getByTestId("sessions-console-row-subproject")
      ).toHaveTextContent("bridged work")
    );
    expect(lookupSubprojects.mock.calls[0]?.[0]).toEqual(["agent-9"]);
    // No id at all and an agent half that did not answer: unknown — not
    // "no session id", which would be a positive claim.
    const unknownRow = await rowFor(unknown.id);
    expect(
      within(unknownRow)
        .getByTestId("sessions-console-row-subproject")
        .querySelector("[data-chip]")
    ).toHaveAttribute("data-chip", "agent_unknown");
  });

  it("links the subproject from the expanded row, never from inside the row's button", async () => {
    const lookupSubprojects = vi.fn(async () => ({
      items: {
        "agent-1": { id: "sp-1", title: "console work", headline: "working" },
      },
      missing: [],
    }));
    mount(envelope([LINKED]), {
      lookupSubprojects: lookupSubprojects as never,
    });
    const row = await rowFor(LINKED.id);
    await waitFor(() =>
      expect(
        within(row).getByTestId("sessions-console-row-subproject")
      ).toHaveTextContent("console work")
    );
    const line = row.querySelector("[data-console-row]") as HTMLElement;
    expect(line.querySelector("a")).toBeNull();
    fireEvent.click(line);
    expect(
      await screen.findByTestId("sessions-console-detail-subproject")
    ).toHaveAttribute("href", "/admin/coord/subprojects/sp-1");
  });
});
