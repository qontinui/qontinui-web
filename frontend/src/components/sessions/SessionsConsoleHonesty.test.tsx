/**
 * SessionsConsole — what it may not claim: nothing measured before the first
 * read, no numbers under a question they do not answer, no whole fleet where
 * coord's read stopped at its limit, and no name cut without a way to read it.
 *
 * Plans `2026-11-08-sessions-console-hides-its-columns-and-paints-a-green-empty-fleet-before-the-first-read`
 * (U1–U5) and `2027-01-01-ux-operator-pages-batch-1` Phase 9, which kept those
 * properties and changed the words and places that carry them. A DOM test
 * cannot measure CSS, so the layout is pinned by its class contract only.
 */

import { describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import type { BoundedReadMeta } from "@/components/admin/coord/cursorPager";
import { SessionsConsole } from "./SessionsConsole";
import type {
  ConsolidatedSessionRow,
  ConsolidatedSessionsResponse,
} from "./sessionConsoleStatus";

const NOW = Date.parse("2026-11-08T12:00:00.000Z");
const ago = (ms: number) => new Date(NOW - ms).toISOString();

/** A live, linked session on `device`. */
function linked(
  n: number,
  device: string,
  purpose = `job ${n}`
): ConsolidatedSessionRow {
  const id = `aaaaaaaa-0000-0000-0000-${String(n).padStart(12, "0")}`;
  return {
    id,
    device_id: device,
    row_class: "linked",
    session_kind: "terminal_claude",
    provider: "claude",
    state: "active",
    started_at: ago(600_000),
    last_heartbeat_at: ago(5_000),
    intent: { purpose },
    agent_session: { id: `agent-${n}`, status: "live", last_seen: ago(5_000) },
  };
}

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
      linked: sessions.length,
      lifecycle_only: 0,
      agent_only: 0,
      unknown: 0,
    },
    agent_half: { read: "ok" },
    ...over,
  };
}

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
    revalidation: { subscribe: vi.fn(() => () => {}) },
  };
}

function mount(
  fetcher: (args: {
    q?: string;
    status?: string;
  }) => Promise<ConsolidatedSessionsResponse>,
  props: Partial<React.ComponentProps<typeof SessionsConsole>> = {}
) {
  const fn = vi.fn(fetcher);
  render(
    <SessionsConsole
      pollEnabled={false}
      now={NOW}
      fetcher={fn as never}
      hostnameFor={(id) => id}
      {...(stubReaders() as never)}
      {...props}
    />
  );
  return fn;
}

/** 31 sessions over three machines — the Bauhaus fleet the plan measured. */
const FLEET: ConsolidatedSessionRow[] = [
  ...Array.from({ length: 20 }, (_, i) => linked(i + 1, "dev-a")),
  ...Array.from({ length: 10 }, (_, i) => linked(i + 21, "dev-b")),
  linked(31, "dev-c", "the outgoing one"),
];

// ---------------------------------------------------------------------------
// Phase 2 — U2: nothing is painted as measured before the first read lands
// ---------------------------------------------------------------------------

describe("U2 — before the first read lands", () => {
  it("says it is reading, claims nothing, and dashes every count", () => {
    mount(() => new Promise<ConsolidatedSessionsResponse>(() => {}));
    const health = screen.getByTestId("sessions-console-health");
    expect(health).toHaveTextContent("Reading sessions…");
    expect(health).not.toHaveAttribute("data-health-level", "green");
    expect(health.textContent).not.toMatch(/\d|No session/);
    for (const tab of screen.getAllByTestId(/^sessions-console-status-/)) {
      expect(tab).toHaveTextContent(/–$/);
    }
    expect(screen.queryByTestId("sessions-console-empty")).toBeNull();
    expect(screen.queryByTestId("sessions-console-stats")).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Phase 2 — U3: the strip names the question coord answered, and only that
// ---------------------------------------------------------------------------

describe("U3 — the strip and the tabs count coord's answer; the filters narrow only the list", () => {
  const strip = () => screen.getByTestId("sessions-console-health");
  const all = () => screen.getByTestId("sessions-console-status-all");

  it("a computer filter narrows the list, not the strip or the tabs, and says so", async () => {
    mount(async () => envelope(FLEET));
    await waitFor(() =>
      expect(screen.getAllByTestId("sessions-console-row")).toHaveLength(31)
    );
    expect(screen.queryByTestId("sessions-console-scope")).toBeNull();

    await userEvent.click(screen.getByTestId("sessions-console-machine-dev-c"));
    expect(screen.getAllByTestId("sessions-console-row")).toHaveLength(1);
    expect(strip()).toHaveTextContent("31 working on 3 computers");
    expect(all()).toHaveTextContent(/^All31$/);
    expect(screen.getByTestId("sessions-console-scope")).toHaveTextContent(
      "1 of 31 shown — computer: dev-c"
    );

    await userEvent.click(screen.getByTestId("sessions-console-clear-filters"));
    expect(screen.getAllByTestId("sessions-console-row")).toHaveLength(31);
    expect(screen.queryByTestId("sessions-console-scope")).toBeNull();
  });

  it("a search is what the numbers answer: the strip names it and the tabs count it", async () => {
    const outgoing = FLEET[30]!;
    const fn = mount(async ({ q }) =>
      q === "outgoing" ? envelope([outgoing]) : envelope(q ? [] : FLEET)
    );
    await waitFor(() =>
      expect(screen.getAllByTestId("sessions-console-row")).toHaveLength(31)
    );
    await userEvent.type(
      screen.getByTestId("sessions-console-query"),
      "outgoing"
    );
    await waitFor(() =>
      expect(screen.getAllByTestId("sessions-console-row")).toHaveLength(1)
    );
    expect(fn.mock.calls.some(([a]) => a.q === "outgoing")).toBe(true);
    expect(strip()).toHaveTextContent(
      "No session matching “outgoing” needs you"
    );
    // Exact: a bare "1" also passes on "All31".
    expect(all()).toHaveTextContent(/^All1$/);

    await userEvent.type(screen.getByTestId("sessions-console-query"), "zzz");
    expect(
      await screen.findByTestId("sessions-console-empty")
    ).toHaveTextContent(/clear the search or a filter/);
    expect(strip()).toHaveTextContent("No sessions matching “outgoingzzz”");
  });

  it("numbers stay under the search they answer while the next one is out", async () => {
    mount(({ q }) =>
      q ? new Promise(() => {}) : Promise.resolve(envelope(FLEET))
    );
    await waitFor(() => expect(all()).toHaveTextContent(/^All31$/));
    await userEvent.type(screen.getByTestId("sessions-console-query"), "new");
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(strip()).not.toHaveTextContent(/new/);
  });

  it("a `?device=` link is named too", async () => {
    mount(async () => envelope([FLEET[30]!]), { initialDevice: "dev-c" });
    await screen.findAllByTestId("sessions-console-row");
    expect(strip()).toHaveTextContent("No session on dev-c needs you");
  });
});

// ---------------------------------------------------------------------------
// Phase 1 — U5: a facet row that can never narrow anything is not rendered
// ---------------------------------------------------------------------------

describe("U5 — a facet with no option beside `all` is hidden", () => {
  it("renders no provider row when no session carries a provider", async () => {
    mount(async () => envelope(FLEET.map((r) => ({ ...r, provider: null }))));
    await waitFor(() =>
      expect(screen.getAllByTestId("sessions-console-row")).toHaveLength(31)
    );
    expect(screen.queryByTestId("sessions-console-provider")).toBeNull();
    // A facet that DOES offer a choice keeps its testid.
    expect(screen.getByTestId("sessions-console-machine")).toBeInTheDocument();
  });
});

// ---------------------------------------------------------------------------
// Phase 1 — U1: the class contract a DOM test can encode
// ---------------------------------------------------------------------------

async function rowById(id: string): Promise<HTMLElement> {
  const row = (await screen.findAllByTestId("sessions-console-row")).find(
    (r) => r.getAttribute("data-row-key") === id
  );
  if (!row) throw new Error(`no row for ${id}`);
  return row;
}

describe("U1 — the console sizes to its column, not to its widest row", () => {
  it("is a container-query root, so its columns answer to its own width", async () => {
    mount(async () => envelope(FLEET));
    await waitFor(() =>
      expect(screen.getAllByTestId("sessions-console-row")).toHaveLength(31)
    );
    const root = document.querySelector(
      '[data-ui-bridge-id="sessions.console"]'
    );
    expect(root).not.toBeNull();
    expect(root!.className).toMatch(/(^|\s)@container(\/\S+)?(\s|$)/);
  });

  it("reveals no row column on a VIEWPORT breakpoint", async () => {
    mount(async () => envelope(FLEET));
    const rows = await screen.findAllByTestId("sessions-console-row");
    const cells = within(rows[0]).getAllByTestId(/^sessions-console-row-/);
    expect(cells.length).toBeGreaterThan(0);
    for (const cell of cells) {
      expect(cell.className).not.toMatch(
        /(^|\s)(sm|md|lg|xl|2xl):inline(\s|$)/
      );
    }
  });

  it("shows the computer and the account at every width, and gives the name its own line on a narrow one", async () => {
    mount(async () => envelope(FLEET));
    const row = await rowById(FLEET[30]!.id);
    for (const name of ["machine", "account"]) {
      expect(
        within(row).getByTestId(`sessions-console-row-${name}`).className
      ).not.toMatch(/(^|\s)hidden(\s|$)/);
    }
    expect(row.outerHTML).toContain("@max-[36rem]/record-row");
    const purpose = within(row).getByTestId("sessions-console-row-purpose");
    expect(purpose).toHaveTextContent("the outgoing one");
    // Cut where it must be, with the whole of it in the tooltip.
    expect(purpose.className).toMatch(/(^|\s)truncate(\s|$)/);
    expect(purpose.title).toContain("the outgoing one");
  });
});

// ---------------------------------------------------------------------------
// Phase 1 — U1: whatever a narrow row hides, its expansion still names
// ---------------------------------------------------------------------------

describe("U1 — every identity column a narrow row hides stays reachable in its expansion", () => {
  async function expand(id: string) {
    const row = await rowById(id);
    await userEvent.click(within(row).getByRole("button"));
    const identity = await within(row).findByTestId(
      "sessions-console-expansion-identity"
    );
    return { row, identity };
  }

  const item = (identity: HTMLElement, name: string) =>
    within(identity).getByTestId(`sessions-console-expansion-identity-${name}`);

  const dashTitle = (el: HTMLElement) =>
    within(el).getByTestId("sessions-console-unknown").getAttribute("title");

  it("names the machine, the Claude account, the session kind and the heartbeat", async () => {
    const session: ConsolidatedSessionRow = {
      ...linked(1, "dev-a"),
      agent_session: {
        id: "agent-1",
        status: "live",
        last_seen: ago(5_000),
        account: "qontinui",
        config_dir: "C:/claude/.claude-qontinui",
      },
    };
    mount(async () => envelope([session]));
    const { row, identity } = await expand(session.id);

    expect(item(identity, "machine")).toHaveTextContent("dev-a");
    // The raw device id rides in the title, as on the row's machine cell.
    expect(item(identity, "machine")).toHaveAttribute("title", "dev-a");
    expect(item(identity, "account")).toHaveTextContent("qontinui");
    expect(item(identity, "account")).toHaveAttribute(
      "title",
      within(row)
        .getByTestId("sessions-console-row-account")
        .getAttribute("title")!
    );
    expect(item(identity, "kind")).toHaveTextContent("terminal claude");
    expect(item(identity, "heartbeat")).toHaveTextContent("5s ago");
  });

  it("dashes what is not known, each with a sentence that says why", async () => {
    const agentOnly: ConsolidatedSessionRow = {
      ...AGENT_ONLY,
      device_id: null,
    };
    const shell: ConsolidatedSessionRow = {
      ...linked(2, "dev-a", "plain shell"),
      row_class: "lifecycle_only",
      session_kind: "terminal_shell",
      provider: null,
      agent_session: null,
    };
    const starting: ConsolidatedSessionRow = {
      ...linked(3, "dev-b", "warming up"),
      last_heartbeat_at: null,
    };
    mount(async () => envelope([agentOnly, shell, starting]));
    const cases: Array<[ConsolidatedSessionRow, string[]]> = [
      [agentOnly, ["machine", "kind", "heartbeat"]],
      [shell, ["account"]],
      [starting, ["heartbeat"]],
    ];
    for (const [session, names] of cases) {
      const { identity } = await expand(session.id);
      for (const name of names) {
        const value = item(identity, name);
        expect(value, `${session.id} ${name}`).toHaveTextContent("–");
        expect(dashTitle(value), `${session.id} ${name}`).toBeTruthy();
      }
    }
  });
});

// ---------------------------------------------------------------------------
// Phase 3 — U4: a read that stopped at coord's ceiling says so
// ---------------------------------------------------------------------------

/**
 * One half's `bound` exactly as the backend serves it — `bounded_read.unknown`
 * for a full page (nothing fetched past it, so `truncated` and `total` are
 * null; `shown` is what coord served, which may pass the 500 asked for),
 * `bounded_read.complete` below the ceiling.
 */
function atCeiling(shown = 500): BoundedReadMeta {
  return {
    available: true,
    bound_kind: "unknown",
    count: shown,
    enumerate_via: null,
    filter_narrowed: null,
    limit: 500,
    next_cursor: null,
    shown,
    total: null,
    truncated: null,
  };
}

/**
 * The route's THIRD arm: `bounded_read.unknown(0, 500)` for a coord body that
 * carried no `sessions` list — not complete, and not a full page either.
 */
function unanswered(): BoundedReadMeta {
  return { ...atCeiling(0), count: 0, shown: 0 };
}

function belowCeiling(shown: number): BoundedReadMeta {
  return {
    available: true,
    bound_kind: "complete",
    count: shown,
    enumerate_via: null,
    filter_narrowed: null,
    limit: 500,
    next_cursor: null,
    shown,
    total: null,
    truncated: false,
  };
}

/** No coord.sessions row bridges it — among the rows coord served. */
const AGENT_ONLY: ConsolidatedSessionRow = {
  id: "cccccccc-0000-0000-0000-000000000003",
  device_id: "dev-c",
  row_class: "agent_only",
  agent_session: {
    id: "cccccccc-0000-0000-0000-000000000003",
    status: "live",
    last_seen: ago(20_000),
  },
};

/** One badge of the stat cluster, by its label. */
function statBadge(label: string): HTMLElement {
  const badge = [
    ...screen
      .getByTestId("sessions-console-stats")
      .querySelectorAll<HTMLElement>("[data-slot=badge]"),
  ].find((b) => b.firstElementChild?.textContent?.trim() === label);
  if (!badge) throw new Error(`no stat badge "${label}"`);
  return badge;
}

/** What every floor says in its title, whatever its slot. */
const COUNTS_ONLY_ROWS_READ = "counts only the rows read";

describe("U4 — the 500-row limit is said once, and every count is a floor past it", () => {
  const tab = (id: string) =>
    screen.getByTestId(`sessions-console-status-${id}`);

  it("says both limits in one sentence and floors the tabs", async () => {
    mount(async () =>
      envelope(FLEET, {
        lifecycle_half: { read: "ok", bound: atCeiling() },
        agent_half: { read: "ok", bound: atCeiling() },
      })
    );
    const note = await screen.findByTestId("sessions-console-truncated");
    expect(note).toHaveTextContent(
      "This list holds the 500 sessions started last and the 500 agents seen last. Older ones may be missing"
    );
    expect(tab("working")).toHaveTextContent(/^Working≥31$/);
    // A floor of zero is a bare 0 whose title says what it counted.
    expect(tab("needs-you")).toHaveTextContent(/^Needs you0$/);
    expect(tab("needs-you").title).toContain(COUNTS_ONLY_ROWS_READ);
    // "in this list", never "no session needs you" of a fleet half read, and
    // no green light.
    const health = screen.getByTestId("sessions-console-health");
    expect(health).toHaveTextContent("No session in this list needs you");
    expect(health).toHaveAttribute("data-health-level", "neutral");
    expect(statBadge("sessions")).toHaveTextContent(/^sessions ≥31$/);
  });

  it("a half whose read carried nothing countable leaves every total unknown", async () => {
    mount(async () =>
      envelope([AGENT_ONLY], {
        lifecycle_half: { read: "ok", bound: unanswered() },
        agent_half: { read: "ok", bound: belowCeiling(1) },
      })
    );
    const note = await screen.findByTestId("sessions-console-truncated");
    expect(note).toHaveTextContent("How many sessions there are is not known");
    expect(note).not.toHaveTextContent(/500/);
    expect(tab("all")).toHaveTextContent(/^All–$/);
    expect(statBadge("sessions")).toHaveTextContent(/^sessions –$/);
    expect(screen.getByTestId("sessions-console-health")).toHaveAttribute(
      "data-health-level",
      "amber"
    );
  });

  it("follows the read it describes: a complete one, or a backend that reports no limit, says nothing", async () => {
    const answers: ConsolidatedSessionsResponse[] = [
      envelope(FLEET, {
        lifecycle_half: { read: "ok", bound: atCeiling() },
        agent_half: { read: "ok", bound: atCeiling() },
      }),
      envelope(FLEET, {
        lifecycle_half: { read: "ok", bound: belowCeiling(31) },
        agent_half: { read: "ok", bound: belowCeiling(31) },
      }),
      envelope(FLEET),
    ];
    let call = 0;
    mount(async () => answers[Math.min(call++, answers.length - 1)]!);
    await screen.findByTestId("sessions-console-truncated");
    for (let next = 1; next < answers.length; next++) {
      await userEvent.click(screen.getByTestId("sessions-console-refresh"));
      await waitFor(() =>
        expect(screen.queryByTestId("sessions-console-truncated")).toBeNull()
      );
      expect(tab("all")).toHaveTextContent(/^All31$/);
    }
    expect(call).toBe(3);
  });
});

// ---------------------------------------------------------------------------
// A FAILED agent read is not a complete one
// ---------------------------------------------------------------------------

/**
 * A lifecycle row as the route serves it once the agent read FAILED: every
 * row's class is withheld (`row_class: null`) — bridged rows and shells alike,
 * because with no agent payload the route classifies nothing.
 */
function unclassified(
  n: number,
  device: string,
  bridged = true
): ConsolidatedSessionRow {
  return {
    ...linked(n, device),
    row_class: null,
    agent_session: null,
    claude_code_session_id: bridged ? `bridge-${n}` : null,
    ...(bridged ? {} : { session_kind: "terminal_shell", provider: null }),
  };
}

const FAILED_AGENT_HALF = {
  read: "failed",
  detail: "502: coord is not reachable",
} as const;

describe("a FAILED agent read is not a complete one", () => {
  it("keeps the rows and their states, floors the counts and leaves the join unknown", async () => {
    mount(async () =>
      envelope([unclassified(1, "dev-a"), unclassified(2, "dev-b", false)], {
        lifecycle_half: { read: "ok", bound: belowCeiling(2) },
        agent_half: FAILED_AGENT_HALF,
      })
    );
    await waitFor(() =>
      expect(screen.getAllByTestId("sessions-console-row")).toHaveLength(2)
    );
    const health = screen.getByTestId("sessions-console-health");
    expect(health).toHaveAttribute("data-health-level", "amber");
    expect(health).toHaveTextContent(/part of the list could not be read/);
    expect(screen.getByTestId("sessions-console-status-all")).toHaveTextContent(
      /^All≥2$/
    );
    for (const label of ["in both records", "no agent", "agent record only"]) {
      const stat = statBadge(label);
      expect(stat, label).toHaveTextContent(new RegExp(`^${label} –$`));
      expect(stat.title, label).toBe(
        "the agent half did not answer — unknown, not zero"
      );
    }
    // Exact: these are the rows of THIS read.
    expect(statBadge("agent record not found")).toHaveTextContent(/2$/);
  });
});

describe("the composition counts are exact wherever no unread row could raise them", () => {
  it("beside a FULL agent half, when every session record was read and matched", async () => {
    mount(async () =>
      envelope(
        [
          linked(1, "dev-a"),
          {
            ...linked(2, "dev-a", "shell"),
            row_class: "lifecycle_only",
            session_kind: "terminal_shell",
            agent_session: null,
          },
        ],
        {
          lifecycle_half: { read: "ok", bound: belowCeiling(2) },
          agent_half: { read: "ok", bound: atCeiling() },
        }
      )
    );
    await screen.findAllByTestId("sessions-console-row");
    expect(statBadge("sessions")).toHaveTextContent(/^sessions ≥2$/);
    expect(statBadge("in both records")).toHaveTextContent(/records 1$/);
    expect(statBadge("no agent")).toHaveTextContent(/^no agent 1$/);
  });
});
