/**
 * `/admin/coord/subprojects/<a plan's name>` as the operator sees it: the
 * whole page, over a stand-in for the web server.
 */

import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  answer,
  daysAgo,
  DID_START,
  gate,
  inDays,
  landing,
  NOW,
  record,
  SLUG,
  STARTS,
} from "./testData";
import {
  Fails,
  httpClientOf,
  pageOfWidth,
  planAnswer,
  testServer,
  WAITS,
} from "./testServer";
import { NOT_READ, read } from "./types";

let server = testServer();
vi.mock("@/services/service-factory", async () => ({
  httpClient: httpClientOf(() => server),
}));

let isCoordAdmin = true;
vi.mock("@/contexts/auth-context", () => ({
  useAuth: () => ({ isCoordAdmin }),
}));

vi.mock("@/components/admin/coord/SpawnModal", () => ({
  SpawnModal: ({ onSuccess, onClose }: Record<string, () => void>) => (
    <div role="dialog">
      <button onClick={onClose}>Close the form</button>
      <button
        onClick={() => {
          onSuccess?.();
          onClose?.();
        }}
      >
        Start it
      </button>
    </div>
  ),
}));

import { PlanPage } from "./PlanPage";

const part = (name: string) => screen.getByTestId(`coord-plan-${name}`);
const parts = (name: string) => screen.queryAllByTestId(`coord-plan-${name}`);
const textOf = (node: Element) => node.textContent ?? "";
const press = (name: string | RegExp) =>
  fireEvent.click(screen.getByRole("button", { name }));

/** The page once nothing is on its way any more. */
async function page() {
  const view = render(<PlanPage slug={SLUG} />);
  await waitFor(() =>
    expect(textOf(part("state"))).not.toContain("Reading the plan…")
  );
  return view;
}

/** A plan whose phases are these; the first `confirmed` of them are. */
function withPhases(phases: { index: number; name: string }[], confirmed = 0) {
  return planAnswer(
    { record: read(record({ metadata: { phases } })) },
    {
      delivery: {
        phases_declared_indices: phases.map((p) => p.index),
        phases_delivered: phases.slice(0, confirmed).map((p) => p.index),
        phases_attested: [],
      },
    }
  );
}

const manyPhases = (n: number, confirmed: number) =>
  withPhases(
    Array.from({ length: n }, (_, i) => ({
      index: i + 1,
      name: `Phase ${i + 1} — Part ${i + 1}`,
    })),
    confirmed
  );

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  server = testServer();
  isCoordAdmin = true;
});

afterEach(() => {
  vi.useRealTimers();
});

describe("the page of one plan", () => {
  it("says how far the plan got, what it waits for and whether it goes on by itself", async () => {
    server.gates = {
      gates: [
        gate({ ...DID_START, phase_name: "Phase 2 — The second part" }),
        gate({ ...STARTS, phase_name: "Phase 3 — The third part" }),
        gate({
          predicate: {
            kind: "time_elapsed",
            since: inDays(27),
            duration_secs: 0,
          },
          phase_name: "Phase 4",
        }),
      ],
    };
    await page();

    expect(textOf(part("title"))).toBe("A plan with four phases");
    expect(textOf(part("state"))).toContain(
      "Waiting. The next session is set to start when #4760 lands in qontinui-coord."
    );
    expect(textOf(part("state"))).toContain("1 of 4 phases is confirmed.");
    expect(part("state")).toHaveAttribute("data-health-level", "amber");

    expect(parts("phase").map(textOf)).toEqual([
      expect.stringMatching(/^Phase 1The first part✓ Confirmed/),
      expect.stringMatching(/^Phase 2The second partWorked on/),
      expect.stringMatching(/^Phase 3The third partWaiting/),
      expect.stringMatching(/^Phase 4The last partWaiting/),
    ]);

    expect(screen.getByRole("heading", { name: "Waits for 2" })).toBeVisible();
    const [first, second] = parts("wait").map(textOf);
    expect(first).toMatch(/^Pull request#4760 lands in qontinui-coord/);
    // Once for a wide row and once for a narrow one.
    expect(first?.split("then a session starts · phase 3")).toHaveLength(3);
    expect(second).toMatch(/^Date29 January 2027, 12:00/);
    expect(second).toContain("no session starts after it");
    expect(second).toContain("in 27 days");
    expect(screen.queryByTestId("coord-plan-ask")).toBeNull();
  });

  it("puts the answer first, then phases, waits and what is behind them", async () => {
    server.progress = answer({
      sessions: {
        state: "read",
        total: 1,
        unresolved: 0,
        items: [
          {
            session_id: "s-1",
            name: "build the second part",
            computer: "node3",
            via: "gate",
            gate_id: null,
            phase_name: "Phase 2",
            started_at: daysAgo(17),
            last_report_at: daysAgo(16),
            ended_at: daysAgo(16),
            end: "finished",
            closing_line: null,
          },
        ],
      },
    });
    server.text = "# A plan\n\nSummary: It makes one thing plain.\n\nMore.";
    const { container } = await page();
    await waitFor(() => part("summary"));
    const seen = [
      ...container.querySelectorAll("[data-testid^=coord-plan-]"),
    ].map((node) => node.getAttribute("data-testid"));
    const order = [
      "title",
      "start-session",
      "refresh",
      "state",
      "summary",
      "last-session",
      "phases",
      "waits",
      "sessions",
      "pull-requests",
      "changes",
    ].map((name) => seen.indexOf(`coord-plan-${name}`));
    expect(order).not.toContain(-1);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(textOf(part("last-session"))).toContain("build the second part");
  });

  it("does not say the same word twice", async () => {
    const shipped = record(
      { status: "shipped" },
      {
        history: [
          {
            from_status: "in_progress",
            to_status: "shipped",
            transitioned_at: daysAgo(28),
            reason: null,
          },
        ],
      }
    );
    server.plan = planAnswer({ record: read(shipped) });
    await page();
    expect(textOf(part("state"))).toMatch(
      /^Marked shipped 28 days ago, but 3 of 4 phases are not confirmed\./
    );
  });

  it("says at once that it is reading, and shows no number yet", () => {
    server = testServer({
      plan: WAITS,
      gates: WAITS,
      progress: WAITS,
      text: WAITS,
    });
    render(<PlanPage slug={SLUG} />);
    expect(textOf(part("title"))).toBe(SLUG);
    expect(part("state")).toHaveAttribute("data-health-level", "neutral");
    expect(textOf(part("page"))).toContain("Reading the plan…");
    expect(textOf(part("page"))).toContain("Reading its phases…");
    expect(textOf(part("waits"))).toBe(
      "What it waits forReading what it waits for…"
    );
    for (const closed of ["sessions", "pull-requests", "changes"])
      expect(textOf(part(closed))).toContain("Reading…");
    expect(textOf(part("page"))).not.toMatch(/not known|could not|\b0\b/i);
    expect(screen.queryByTestId("coord-plan-start-session")).toBeNull();
  });

  it("says that no plan has this address, and looks for it in Plans", async () => {
    // Coord answers the same for the gates of a plan it does not know.
    server.gates = new Fails(404);
    server.plan = new Fails(404);
    render(<PlanPage slug={SLUG} />);
    await waitFor(() =>
      expect(textOf(part("unknown"))).toContain(
        "There is no plan with this address in this project."
      )
    );
    expect(
      screen.getByRole("link", { name: "Look for it in Plans" })
    ).toHaveAttribute("href", `/admin/coord/plans?q=${SLUG}`);
    expect(screen.queryByTestId("coord-plan-state")).toBeNull();
    expect(screen.queryByTestId("coord-plan-phases")).toBeNull();
  });
});

describe("a part that could not be read", () => {
  it("is the plan itself: what it waits for still stands there", async () => {
    server.plan = new Fails(502);
    server.gates = { gates: [gate(STARTS)] };
    await page();
    expect(textOf(part("state"))).toContain("Not known.");
    expect(textOf(part("phases"))).toContain("Its phases could not be read.");
    expect(textOf(part("changes"))).toContain("Not known");
    expect(parts("wait")).toHaveLength(1);
  });

  it("is what it waits for: the phases still stand there", async () => {
    server.gates = new Fails(502);
    await page();
    expect(textOf(part("waits"))).toBe(
      "What it waits forWhat it waits for could not be read."
    );
    expect(parts("phase")).toHaveLength(4);
    const [confirmed, ...others] = parts("phase").map(textOf);
    expect(confirmed).toContain("Confirmed");
    // Nothing is claimed about the others.
    expect(others).toEqual([
      "Phase 2The second part",
      "Phase 3The third part",
      "Phase 4The last part",
    ]);
    expect(textOf(part("phases"))).toContain(
      "Only whether they are confirmed could be read, not what holds the others."
    );
  });

  it("is named once: by the state, or else as a part that is missing", async () => {
    server.liveSessions = new Fails(500);
    server.plan = planAnswer({}, { document_status_read: false });
    const first = await page();
    const said = textOf(part("state"));
    expect(said).toContain("Whether a session works on it now");
    expect(said).not.toContain("who works on it now");
    expect(said).toContain("the status in its own text");
    first.unmount();

    server = testServer({ gates: new Fails(500) });
    await page();
    expect(textOf(part("state"))).toContain(
      "What it waits for could not be read."
    );
    expect(textOf(part("state"))).not.toContain("Could not be read: ");
  });

  it("is the plan's text", async () => {
    server.text = new Fails(500);
    await page();
    press("Read the plan");
    await waitFor(() =>
      expect(textOf(part("phases"))).toContain(
        "The plan's text could not be read."
      )
    );
  });

  it("is a refresh: the last answers stay, with their age", async () => {
    server.gates = { gates: [gate(STARTS)] };
    await page();
    expect(textOf(part("state"))).toContain("Read just now.");
    server.gates = new Fails(502);
    fireEvent.click(part("refresh"));
    await waitFor(() =>
      expect(textOf(part("state"))).toContain(
        "This may be out of date: the last refresh failed. Everything here was read today at 12:00 or later."
      )
    );
    expect(parts("wait")).toHaveLength(1);
  });
});

describe("answers that grow old", () => {
  it("are not shown as good when they could not be read again", async () => {
    server.progress = answer({
      class: { state: "read", class: "working", rule: "" },
      working_now: {
        state: "read",
        items: [
          { session_id: "s-1", name: "build it", reported_at: daysAgo(0) },
        ],
      },
    });
    await page();
    const level = () => part("state").getAttribute("data-health-level");
    expect(level()).toBe("neutral");
    server.progress = new Fails(502);
    vi.setSystemTime(NOW + 11 * 60_000);
    await act(async () => {
      fireEvent.click(part("refresh"));
    });
    await waitFor(() =>
      expect(textOf(part("state"))).toContain("This may be out of date")
    );
    expect(level()).toBe("amber");
  });

  it("are read again with the plan's text", async () => {
    await page();
    press("Read the plan");
    await waitFor(() =>
      expect(textOf(part("phases"))).toContain("holds no text")
    );
    server.text = "# A plan\n\nIt has a text now.";
    fireEvent.click(part("refresh"));
    await waitFor(() =>
      expect(textOf(part("phases"))).toContain("It has a text now.")
    );
    server.text = new Fails(500);
    await act(async () => {
      fireEvent.click(part("refresh"));
    });
    expect(textOf(part("phases"))).toContain("It has a text now.");
    expect(textOf(part("state"))).toContain(
      "The plan's text is from an earlier read: the last one failed."
    );
  });

  it("say that the plan's text is missing when it was never read", async () => {
    server.text = new Fails(500);
    await page();
    await waitFor(() =>
      expect(textOf(part("state"))).toContain(
        "Could not be read: the plan's text."
      )
    );
  });
});

describe("a list that shows its last lines", () => {
  it("gives the focus to the first new one, also where it is only text", async () => {
    const history = Array.from({ length: 14 }, (_, i) => ({
      from_status: i % 2 ? "blocked" : "in_progress",
      to_status: i % 2 ? "in_progress" : "blocked",
      transitioned_at: daysAgo(i + 1),
      reason: null,
    }));
    server.plan = planAnswer({ record: read(record({}, { history })) });
    await page();
    fireEvent.click(
      within(part("changes")).getAllByRole("button")[0] as HTMLElement
    );
    const before = within(part("changes")).getAllByRole("listitem").length;
    press(/^Show \d+ more changes/);
    const lines = within(part("changes")).getAllByRole("listitem");
    expect(lines.length).toBeGreaterThan(before);
    expect(lines[before]).toHaveFocus();
  });
});

describe("somebody who is no administrator", () => {
  it("is told who may start a session, and is offered no change", async () => {
    isCoordAdmin = false;
    server.plan = planAnswer({ record: read(record({ status: "vetted" })) });
    await page();
    expect(screen.queryByTestId("coord-plan-start-session")).toBeNull();
    expect(
      screen.getByText("Only an administrator can start a session")
    ).toBeVisible();
    expect(
      screen.getByRole("link", { name: "Its record and its proof" })
    ).toBeVisible();
    expect(screen.queryByText("Change its status or add proof")).toBeNull();
  });
});

describe("a part that is empty", () => {
  it("says what that means", async () => {
    server.plan = withPhases([]);
    await page();
    expect(textOf(part("phases"))).toContain(
      "This plan has no phases, so this page cannot say how far it is."
    );
    expect(screen.queryByTestId("coord-plan-confirmed")).toBeNull();
    expect(
      screen.getByRole("heading", { name: "Waits for nothing" })
    ).toBeVisible();
    expect(textOf(part("pull-requests"))).toContain(
      "None names this plan. One may exist that does not."
    );
    expect(textOf(part("sessions"))).toContain(
      "Its gates started none. Others are not known."
    );
    press("Read the plan");
    await waitFor(() =>
      expect(textOf(part("phases"))).toContain(
        "The plan library holds no text for this plan."
      )
    );
  });
});

describe("its phases", () => {
  it("are parted and folded when there are many", async () => {
    server.plan = manyPhases(142, 40);
    await page();
    expect(textOf(part("confirmed"))).toBe("40 of 142 confirmed");
    expect(part("phases-left")).toHaveAttribute("aria-pressed", "true");
    expect(textOf(part("phases-left"))).toMatch(/Not confirmed\s*102/);
    expect(parts("phase")).toHaveLength(6);
    expect(textOf(parts("phase")[0] as Element)).toContain("Phase 41");
    expect(textOf(part("phases"))).toContain("6 of 102 phases shown");

    press("Show 20 more phases");
    expect(parts("phase")).toHaveLength(26);

    fireEvent.click(part("phases-confirmed"));
    expect(parts("phase")).toHaveLength(6);
    expect(textOf(parts("phase")[0] as Element)).toContain("Phase 1");
  });

  it("all stand there when there are few, in the order of the plan", async () => {
    server.plan = manyPhases(8, 3);
    await page();
    expect(parts("phase")).toHaveLength(8);
    expect(screen.queryByTestId("coord-plan-phases-left")).toBeNull();
  });

  it("may have letters and no names", async () => {
    server.plan = planAnswer(
      {
        record: read(
          record({
            metadata: {
              phase_labels: [{ label: "A", name: "Phase A — Measure" }],
            },
          })
        ),
      },
      {
        delivery: {
          phases_declared_indices: [],
          phases_declared_labels: ["A", "3b"],
          phases_delivered_labels: ["3b"],
        },
      }
    );
    await page();
    const [first, second] = parts("phase").map(textOf);
    expect(first).toMatch(/^Phase AMeasure/);
    expect(second).toMatch(/^Phase 3bNo name is recorded for it/);
  });

  it("carry no marks when nothing is recorded for any", async () => {
    server.plan = manyPhases(3, 0);
    await page();
    expect(textOf(part("phases"))).toContain("No phase is confirmed yet.");
    expect(textOf(part("phases"))).not.toContain("Nothing recorded");
  });

  it("say what 'confirmed' means at a press", async () => {
    await page();
    expect(textOf(part("phases"))).not.toContain("recorded proof");
    fireEvent.click(part("confirmed"));
    expect(textOf(part("phases"))).toContain(
      "Confirmed: a landed pull request names the phase, or someone recorded proof. Not confirmed does not mean not done."
    );
  });

  it("open to what is known about them", async () => {
    server.gates = {
      gates: [gate({ ...STARTS, phase_name: "Phase 3" })],
    };
    await page();
    fireEvent.click(
      within(parts("phase")[2] as HTMLElement).getByRole("button")
    );
    expect(textOf(parts("phase")[2] as Element)).toContain(
      "It waits for this: #4760 lands in qontinui-coord."
    );
  });

  it("open to what they waited for when it can no longer happen", async () => {
    server.gates = {
      gates: [
        gate({
          ...STARTS,
          phase_name: "Phase 3",
          verdict: "failed",
          verdict_reason: "PR closed unmerged",
        }),
      ],
    };
    await page();
    const third = parts("phase")[2] as HTMLElement;
    fireEvent.click(within(third).getByRole("button"));
    expect(textOf(third)).toContain("It waited for this: ");
    expect(textOf(third)).not.toContain("It waits for this: ");
    expect(textOf(parts("wait")[0] as HTMLElement)).toContain(
      "Cannot happenno session starts after it"
    );
  });

  it("name what replaced a closed pull request", async () => {
    server.progress = answer({
      pull_requests: {
        state: "read",
        items: [
          {
            repo: "qontinui-web",
            number: 7,
            title: "feat: the second part",
            state: "closed",
            landed_at: null,
            replaced_by: { repo: "qontinui-web", number: 9 },
            phases: ["2"],
            whole_plan: false,
            cited: true,
          },
        ],
      },
    });
    await page();
    const second = parts("phase")[1] as HTMLElement;
    fireEvent.click(within(second).getByRole("button"));
    expect(textOf(second)).toMatch(
      /Pull requests for it: #7 in qontinui-web \([^)]*replaced by #9 in qontinui-web/
    );
  });

  it("name the open pull request that is for the whole plan", async () => {
    server.progress = answer({
      pull_requests: {
        state: "read",
        items: [
          {
            repo: "qontinui-web",
            number: 7,
            title: "feat: all of it",
            state: "open",
            landed_at: null,
            replaced_by: null,
            phases: [],
            whole_plan: true,
            cited: true,
          },
        ],
      },
    });
    await page();
    const second = parts("phase")[1] as HTMLElement;
    fireEvent.click(within(second).getByRole("button"));
    expect(textOf(second)).toContain(
      "Pull requests for it: #7 in qontinui-web (open, for the whole plan)."
    );
  });

  it("stay open when an earlier one is confirmed meanwhile", async () => {
    server.plan = manyPhases(9, 2);
    await page();
    const row = (name: string) =>
      within(
        parts("phase").find((r) => textOf(r).startsWith(name)) as HTMLElement
      ).getByRole("button", { expanded: true });
    fireEvent.click(
      within(parts("phase")[1] as HTMLElement).getByRole("button")
    );
    expect(row("Phase 4")).toBeVisible();
    server.plan = manyPhases(9, 3);
    fireEvent.click(part("refresh"));
    await waitFor(() =>
      expect(textOf(part("confirmed"))).toBe("3 of 9 confirmed")
    );
    expect(row("Phase 4")).toBeVisible();
  });

  it("have no count when only a part of them could be read", async () => {
    server.plan = planAnswer(
      {
        record: read(
          record({
            metadata: {
              phases: [
                { index: 1, name: "Phase 1 — The first" },
                { name: "The reader" },
              ],
            },
          })
        ),
      },
      { delivery: { phases_declared_indices: null, phases_delivered: [1] } }
    );
    await page();
    expect(textOf(part("confirmed"))).toBe("– of 2 confirmed");
    expect(textOf(part("phases"))).toContain(
      "Not all of its phases could be read, so how many are confirmed is not known."
    );
    const [first, second] = parts("phase").map(textOf);
    expect(first).toMatch(/^Phase 1The first.*Confirmed/);
    expect(second).toMatch(/^PhaseThe reader/);
  });
});

describe("what is behind the answer", () => {
  const rows = (name: string) => parts(name).map(textOf);
  const cited = (more: Record<string, unknown> = {}) => ({
    repo: "qontinui/qontinui-web",
    pr_number: 2401,
    merged: true,
    observed: true,
    closed_unmerged: false,
    ...more,
  });

  it("names a pull request by its number while nothing else is known", async () => {
    server.plan = planAnswer(
      {},
      { citations: [cited(), cited({ pr_number: 2436 })] }
    );
    await page();
    press(/^Pull requests/);
    expect(rows("pull-request").sort()).toEqual([
      expect.stringMatching(/^#2401 in qontinui-weblanded/),
      expect.stringMatching(/^#2436 in qontinui-weblanded/),
    ]);
    expect(
      textOf(part("pull-requests")).split(
        "Where only a number stands, the title and what it delivers are not known."
      )
    ).toHaveLength(2);
  });

  it("names it by what it delivers, and best by its title", async () => {
    const served = (number: number, more: Record<string, unknown>) => ({
      repo: "qontinui-web",
      number,
      title: null,
      state: "landed" as const,
      landed_at: daysAgo(4),
      replaced_by: null,
      phases: ["3"],
      whole_plan: false,
      cited: true,
      ...more,
    });
    server.progress = answer({
      pull_requests: {
        state: "read",
        items: [served(1, { title: "feat: the third part" }), served(2, {})],
      },
    });
    await page();
    press(/^Pull requests/);
    expect(rows("pull-request").sort()).toEqual([
      "qontinui-web#1feat: the third partlanded 4d ago",
      "qontinui-web#2Says that it delivers phase 3landed 4d ago",
    ]);
    expect(textOf(part("pull-requests"))).not.toContain("is not known");
  });

  it("says that coord names only the newest 100 sessions", async () => {
    const one = {
      session_id: "s-1",
      name: "build the second part",
      computer: "node3",
      via: "declared" as const,
      gate_id: null,
      phase_name: null,
      started_at: daysAgo(17),
      last_report_at: daysAgo(16),
      ended_at: null,
      end: "finished" as const,
      closing_line: null,
    };
    const serve = (total: number) => {
      server.progress = answer({
        sessions: { state: "read", total, unresolved: 0, items: [one] },
      });
    };
    serve(41);
    await page();
    press(/^Sessions/);
    expect(textOf(part("sessions"))).toContain(
      "Up to 41 sessions. All of the newest 1 have ended."
    );
    expect(textOf(part("sessions"))).toContain(
      "40 older ones are not listed here."
    );
    serve(1);
    await act(async () => {
      fireEvent.click(part("refresh"));
    });
    await waitFor(() =>
      expect(textOf(part("sessions"))).not.toContain("not listed")
    );
  });

  it.each([
    ["finished", "It finished."],
    ["open", "It has not ended yet."],
    [null, "Whether it has ended is not known."],
  ] as const)(
    "says in an opened session that it ended: %s",
    async (end, words) => {
      server.progress = answer({
        sessions: {
          state: "read",
          total: 1,
          unresolved: 0,
          items: [
            {
              session_id: "s-1",
              name: "build the second part",
              computer: "node3",
              via: "declared",
              gate_id: null,
              phase_name: null,
              started_at: daysAgo(17),
              last_report_at: daysAgo(16),
              ended_at: null,
              end,
              closing_line: null,
            },
          ],
        },
      });
      await page();
      press(/^Sessions/);
      press(/^build the second part/);
      expect(rows("session")[0]).toContain(words);
    }
  );

  it("says what a session's time stands for", async () => {
    server.gates = { gates: [gate({ ...DID_START, phase_name: "Phase 2" })] };
    await page();
    press(/^Sessions/);
    expect(rows("session")).toEqual([
      expect.stringMatching(/^Started for phase 2.*started 3d ago$/),
    ]);
  });
});

describe("on a wide page", () => {
  beforeEach(() => pageOfWidth(1600));
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("16 phases and 12 waits stand there without a fold", async () => {
    server.plan = manyPhases(16, 4);
    server.gates = {
      gates: Array.from({ length: 12 }, (_, i) =>
        gate({ predicate: landing(4760 + i) })
      ),
    };
    await page();
    await waitFor(() => expect(parts("phase")).toHaveLength(16));
    expect(screen.queryByTestId("coord-plan-phases-left")).toBeNull();
    expect(parts("wait")).toHaveLength(12);
    expect(screen.queryByRole("button", { name: /^Show \d+ more/ })).toBeNull();
  });

  it("more of them are folded there as well", async () => {
    server.plan = manyPhases(60, 20);
    await page();
    await waitFor(() => expect(parts("phase")).toHaveLength(16));
    expect(textOf(part("phases-left"))).toMatch(/Not confirmed\s*40/);
  });

  it("the parts behind the answer are open", async () => {
    await page();
    await waitFor(() =>
      expect(
        screen.getByText("Its gates started none. Others are not known.")
      ).toBeVisible()
    );
    for (const name of ["Sessions", "Pull requests", "What happened"])
      expect(
        screen.getByRole("button", { name: new RegExp(`^${name}`) })
      ).toHaveAttribute("aria-expanded", "true");
  });
});

it("the parts behind the answer are closed on an ordinary page", async () => {
  await page();
  for (const name of ["Sessions", "Pull requests", "What happened"])
    expect(
      screen.getByRole("button", { name: new RegExp(`^${name}`) })
    ).toHaveAttribute("aria-expanded", "false");
});

describe("what the operator can do", () => {
  const asked = gate({
    clearance_audience: "operator",
    predicate: { kind: "question_answered", question_id: "q-1" },
  });

  it("answers what only he can answer, and nothing starts for him", async () => {
    server.gates = { gates: [asked] };
    server.questions = {
      "q-1": {
        question_id: "q-1",
        question: "Which of the two is right?",
        audience: "operator",
        responded_at: null,
        withdrawn_at: null,
      },
    };
    await page();
    expect(part("state")).toHaveAttribute("data-health-level", "red");
    expect(textOf(part("state"))).toContain("Needs you.");
    expect(screen.getByRole("link", { name: "Answer" })).toHaveAttribute(
      "href",
      "/admin/coord/questions/q-1"
    );
    expect(screen.queryByTestId("coord-plan-start-session")).toBeNull();
  });

  it("stands first, the longest wait above the others", async () => {
    server.gates = {
      gates: [
        gate({ ...STARTS, phase_name: "Phase 2" }),
        { ...asked, phase_name: "Phase 3", created_at: daysAgo(3) },
        gate({
          clearance_audience: "agent",
          predicate: { kind: "operator_approval", prompt: "Is it fast?" },
          created_at: daysAgo(90),
        }),
        gate({
          clearance_audience: "operator",
          predicate: { kind: "operator_approval", prompt: "May it go live?" },
          phase_name: "Phase 4",
          created_at: daysAgo(8),
        }),
      ],
    };
    server.questions = {
      "q-1": {
        question_id: "q-1",
        question: "Which of the two is right?",
        audience: "operator",
        responded_at: null,
        withdrawn_at: null,
      },
    };
    await page();
    expect(textOf(part("state"))).toContain("May it go live?");
    // The first is the button, and each other has a link of its own.
    expect(
      within(part("ask"))
        .getAllByRole("link")
        .slice(0, 2)
        .map((a) => textOf(a))
    ).toEqual(["Open the approval", "Answer: Which of the two is right?"]);
    expect(parts("wait").map(textOf)).toEqual([
      expect.stringMatching(/^ApprovalYou approve “May it go live\?”/),
      expect.stringMatching(
        /^QuestionYou answer “Which of the two is right\?”/
      ),
      expect.stringMatching(/^Pull request#4760 lands/),
      expect.stringMatching(/^ApprovalAn agent approves “Is it fast\?”/),
    ]);
    const [, , third, fourth] = parts("phase").map(textOf);
    expect(third).toContain("Needs youwaits for your answer");
    expect(fourth).toContain("Needs youwaits for you");
    expect(fourth).not.toContain("your answer");
  });

  it("starts a session where a plan has stopped, through a form", async () => {
    await page();
    expect(textOf(part("state"))).toContain("Stopped.");
    expect(textOf(part("start-session"))).toBe("Start a session…");
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(part("start-session"));
    expect(screen.getByRole("dialog")).toBeVisible();

    press("Close the form");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByTestId("coord-plan-started")).toBeNull();
    expect(part("start-session")).toBeVisible();
    await waitFor(() => expect(part("start-session")).toHaveFocus());
  });

  it("is told why the button rests while the plan's text is read", async () => {
    server.text = WAITS;
    await page();
    expect(part("start-session")).toBeDisabled();
    expect(part("start-session")).toHaveAttribute(
      "title",
      "The plan's text is still being read. The form needs it."
    );
  });

  it("sees that he started one, and gets the button back when it stays silent", async () => {
    await page();
    fireEvent.click(part("start-session"));
    press("Start it");
    expect(textOf(part("started"))).toBe("Started just now, no report yet");
    expect(screen.queryByTestId("coord-plan-start-session")).toBeNull();

    vi.setSystemTime(NOW + 11 * 60_000);
    await act(async () => {
      fireEvent.click(part("refresh"));
    });
    await waitFor(() => expect(part("start-session")).toBeVisible());
    expect(textOf(part("started"))).toBe(
      "Started 11 minutes ago, no report yet"
    );
  });

  it("sees no more that he started one once a session has reported", async () => {
    await page();
    fireEvent.click(part("start-session"));
    press("Start it");
    vi.setSystemTime(NOW + 60_000);
    server.liveSessions = [
      {
        updated_at: new Date(NOW + 50_000).toISOString(),
        custody: { state: "sole", session_id: "s-1", session_name: "go on" },
      },
    ];
    await act(async () => {
      fireEvent.click(part("refresh"));
    });
    await waitFor(() =>
      expect(textOf(part("state"))).toContain("go on reported work on it")
    );
    expect(screen.queryByTestId("coord-plan-started")).toBeNull();
  });

  it("starts nothing without the right to", async () => {
    isCoordAdmin = false;
    await page();
    expect(textOf(part("state"))).toContain("Stopped.");
    expect(screen.queryByTestId("coord-plan-start-session")).toBeNull();
  });

  it("is not pressed to start one while the plan still waits", async () => {
    server.gates = { gates: [gate()] };
    await page();
    const button = part("start-session");
    expect(textOf(button)).toBe("Start a session anyway…");
    expect(button.className).not.toContain("bg-primary");
  });
});

describe("the words that only some plans show", () => {
  const withStatus = (status: string, metadata: Record<string, unknown>) =>
    planAnswer({ record: read(record({ status, metadata })) });

  it("say why a plan is marked as blocked", async () => {
    server.plan = withStatus("blocked", { blocked_on: "No licence yet" });
    await page();
    expect(textOf(part("state"))).toContain("Coord's note: “No licence yet”");
  });

  it("say what follows a wait, and since when it stands there", async () => {
    server.gates = {
      gates: [
        gate({ ...STARTS, phase_name: "Phase 2", created_at: daysAgo(12) }),
      ],
    };
    await page();
    const [wait] = parts("wait") as HTMLElement[];
    fireEvent.click(within(wait as HTMLElement).getByRole("button"));
    expect(textOf(wait as HTMLElement)).toContain(
      "After it, a session for phase 2 is set to start."
    );
    expect(textOf(wait as HTMLElement)).toContain("Set on 21 December.");
    expect(textOf(wait as HTMLElement)).toMatch(/set 12d ago/);
  });

  it("say that a start is due, or that one did not happen", async () => {
    const ended = { ...STARTS, verdict: "cleared" };
    server.gates = {
      gates: [
        gate({
          ...ended,
          cleared_at: new Date(NOW - 30 * 60_000).toISOString(),
        }),
      ],
    };
    const first = await page();
    expect(textOf(part("state"))).toContain("Start is due.");
    expect(textOf(part("state"))).toContain(
      "A session has been due since 11:30. Coord starts it when a computer has room."
    );
    first.unmount();

    server.gates = {
      gates: [
        gate({
          ...ended,
          cleared_at: daysAgo(20),
          continuation_will_dispatch: false,
          continuation_state: "expired",
        }),
      ],
    };
    await page();
    expect(textOf(part("state"))).toContain(
      "A session was due on 13 December, but"
    );
    expect(textOf(part("start-session"))).toBe("Start a session…");
  });
});

describe("what stays out of sight", () => {
  const RAW = `HTTP 403 {"message":"API rate limit exceeded"} ${"x".repeat(4000)}`;

  it("is the raw text of a check, but for the last line of an opened row", async () => {
    server.gates = {
      gates: [gate({ ...STARTS, last_eval_error: RAW, verdict_reason: RAW })],
    };
    const { container } = await page();
    expect(textOf(container)).not.toContain("API rate limit");
    fireEvent.click(
      within(parts("wait")[0] as HTMLElement).getByRole("button")
    );
    // All of it, one press away.
    const raw = screen.getByTestId("coord-raw");
    expect(raw).not.toHaveAttribute("open");
    expect(textOf(raw)).toMatch(/^Details.*API rate limit/);
    expect(textOf(raw)).toContain("x".repeat(4000));
    expect(textOf(container).split("API rate limit")).toHaveLength(2);
  });

  it("are the marks of a title", async () => {
    server.plan = planAnswer({
      record: read(record({ title: "Plan: `lane.sh` says **who** waits" })),
    });
    await page();
    expect(textOf(part("title"))).toBe("lane.sh says who waits");
  });

  it("is nothing of a long title", async () => {
    const title = `${"A long name of a plan ".repeat(14)}`.trim();
    server.plan = planAnswer({ record: read(record({ title })) });
    vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(90);
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(60);
    await page();
    expect(textOf(part("title"))).toBe(title);
    expect(part("title").className).toContain("line-clamp-3");
    press(/^Show all of it: /);
    expect(part("title").className).not.toContain("line-clamp-3");
    vi.restoreAllMocks();
  });
});

describe("the plan's own words", () => {
  it("are its summary, and its text at a press", async () => {
    server.text =
      "# Plan: A plan\n\n> Summary: It makes `one` thing plain.\n\nThe rest of the text.";
    await page();
    await waitFor(() =>
      expect(textOf(part("summary"))).toBe("It makes one thing plain.")
    );
    expect(screen.queryByTestId("coord-plan-text")).toBeNull();
    press("Read the plan");
    expect(textOf(part("text"))).toContain("The rest of the text.");
    press("Close the plan's text");
    expect(screen.queryByTestId("coord-plan-text")).toBeNull();
  });
});

describe("a mark and a name that say no more than is known", () => {
  const shipped = { record: read(record({ status: "shipped" })) };

  it("is green only while everything was read and is fresh", async () => {
    const all = {
      delivery: {
        phases_declared_indices: [1, 2, 3, 4],
        phases_delivered: [1, 2, 3, 4],
        phases_attested: [],
      },
    };
    server.plan = planAnswer(shipped, all);
    const view = await page();
    expect(part("state")).toHaveAttribute("data-health-level", "green");
    view.unmount();
    server.plan = planAnswer({ ...shipped, citations: NOT_READ }, all);
    await page();
    expect(part("state")).toHaveAttribute("data-health-level", "amber");
  });

  it("is not green after a refresh that failed", async () => {
    server.plan = planAnswer(shipped, {
      delivery: {
        phases_declared_indices: [1, 2, 3, 4],
        phases_delivered: [1, 2, 3, 4],
        phases_attested: [],
      },
    });
    await page();
    expect(part("state")).toHaveAttribute("data-health-level", "green");
    server.gates = new Fails(502);
    await act(async () => {
      fireEvent.click(part("refresh"));
    });
    await waitFor(() =>
      expect(part("state")).toHaveAttribute("data-health-level", "amber")
    );
  });

  it("says when it was read that no plan has this address", async () => {
    server.gates = { gates: [] };
    server.plan = new Fails(404);
    render(<PlanPage slug={SLUG} />);
    await waitFor(() =>
      expect(textOf(part("unknown"))).toContain("Read just now.")
    );
  });

  it("gives each thing that it asks a name, also without a text", async () => {
    const approval = (gate_id: string) =>
      gate({
        gate_id,
        clearance_audience: "operator",
        predicate: { kind: "operator_approval", prompt: null },
      });
    server.gates = { gates: [approval("a"), approval("b")] };
    await page();
    expect(
      within(part("ask"))
        .getAllByRole("link")
        .map((a) => textOf(a))
    ).toEqual([
      "Open the approval",
      expect.stringMatching(/^Open the approval: \S/),
    ]);
  });

  it("says of a phase why its wait can never end", async () => {
    server.gates = {
      gates: [
        gate({
          ...STARTS,
          phase_name: "Phase 3",
          verdict: "failed",
          verdict_reason: "PR closed unmerged",
        }),
      ],
    };
    await page();
    const third = parts("phase")[2] as HTMLElement;
    fireEvent.click(within(third).getByRole("button"));
    expect(textOf(third)).toMatch(/It waited for this: .*, but \S/);
  });
});
