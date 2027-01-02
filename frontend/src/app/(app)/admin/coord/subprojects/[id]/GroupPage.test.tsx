/**
 * `/admin/coord/subprojects/<an id>` as the operator sees it: how far the
 * plans of a session group got, and what it holds besides them.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import {
  ask,
  daysAgo,
  NOW,
  row,
} from "@/components/admin/coord/plan-progress/testData";
import { pageOfWidth } from "@/components/admin/coord/plan-progress/testServer";
import {
  fetchPlansProgress,
  type PlansProgressAnswer,
} from "@/lib/api/operations/coordPlanProgress";
import {
  fetchSubproject,
  updateSubproject,
} from "@/lib/api/operations/coordSubprojects";
import {
  because,
  FIRST_SESSION,
  gateOfGroup,
  group,
  GROUP_ID as ID,
  member,
  pullRequest,
  start,
  unit,
  unreadPart,
} from "@/components/admin/coord/subprojects/testGroup";

vi.mock("@/lib/api/operations/coordSubprojects", async (original) => ({
  ...(await original<object>()),
  fetchSubproject: vi.fn(),
  updateSubproject: vi.fn(),
  fetchSubprojects: vi.fn(() => new Promise(() => {})),
}));
vi.mock("@/lib/api/operations/coordPlanProgress", async (original) => ({
  ...(await original<object>()),
  fetchPlansProgress: vi.fn(),
}));

let mockAdmin = false;
vi.mock("@/contexts/auth-context", () => ({
  useAuth: () => ({ isCoordAdmin: mockAdmin }),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));
vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() },
}));

import { GroupPage } from "./GroupPage";

const fetched = vi.mocked(fetchSubproject);
const saved = vi.mocked(updateSubproject);
const asked = vi.mocked(fetchPlansProgress);

type Row = ReturnType<typeof row>;
type Parts = NonNullable<Parameters<typeof group>[0]>;

/** What coord's list by name answers for these plans. */
function named(
  rows: readonly Row[],
  names: readonly string[]
): PlansProgressAnswer {
  const plans = names.flatMap((n) => rows.find((r) => r.slug === n) ?? []);
  const n = plans.length;
  return {
    generated_at: new Date(NOW).toISOString(),
    view: null,
    counts: { stopped: null, ends_without_restart: null, needs_operator: null },
    groups: null,
    rule: null,
    progress_known: { plans: n, known: n, reading: false },
    left_out: null,
    total: n,
    shown: n,
    truncated: false,
    not_found: names.filter((name) => !plans.some((p) => p.slug === name)),
    plans,
  };
}

const serve = (rows: readonly Row[]) =>
  asked.mockImplementation(async (query) =>
    named(rows, "slugs" in query ? query.slugs : [])
  );

const httpError = (status: number, body: string) =>
  new Error(
    `GET /api/v1/operations/subprojects/${ID} failed: ${status} - ${body}`
  );
const NO_SUCH_GROUP = httpError(404, '{"error":"subproject_not_found"}');
const NO_ANSWER = httpError(502, '{"error":"BAD_GATEWAY"}');
const NO_ROUTE = httpError(404, '{"error":"no_such_route"}');

const part = (name: string) => screen.getByTestId(`coord-subproject-${name}`);
const maybe = (name: string) =>
  screen.queryByTestId(`coord-subproject-${name}`);
const parts = (name: string) =>
  screen.queryAllByTestId(`coord-subproject-${name}`);
const press = (name: string | RegExp) =>
  fireEvent.click(screen.getByRole("button", { name }));
const openPart = (name: string) =>
  fireEvent.click(within(part(name)).getAllByRole("button")[0]!);
const minute = () => act(() => vi.advanceTimersByTimeAsync(65_000));

/** The page once the group and its plans were read. */
async function page(detail?: ReturnType<typeof group>) {
  if (detail) fetched.mockResolvedValue(detail);
  const view = render(<GroupPage id={ID} />);
  await waitFor(() => expect(part("state").textContent).not.toMatch(/Reading/));
  return view;
}

const FIRST = "2026-11-26-the-acceptance-results";
const HIS = "2026-12-01-needs-him";

/** The operator's example: seven plans, and named after an eighth. */
const ROWS: Row[] = [
  row({
    slug: "2026-11-28-follow-ups",
    title: "Plan: Follow-ups",
    status: "shipped",
    class: "shipped",
    phases: {
      read_at: daysAgo(0),
      declared: 2,
      confirmed: 2,
      left_count: 0,
      left: [],
      partial: false,
    },
  }),
  ...["a", "b", "c", "d"].map((x) =>
    row({
      slug: `2026-12-02-waits-${x}`,
      title: `Plan: Waits ${x}`,
      class: "waiting_on_gate",
      starts_next: true,
      waits_count: 1,
    })
  ),
  row({
    slug: "2026-12-03-waits-then-stops",
    title: "Plan: Waits, then stops",
    class: "waiting_on_gate",
    waits_count: 1,
  }),
  row({
    slug: HIS,
    title: "Plan: Needs him",
    class: "waiting_on_gate",
    asks: [
      ask({
        kind: "question",
        text: "Which of the two doors shall stay?",
        question_id: "q-1",
        gate_id: null,
        since: daysAgo(3),
      }),
    ],
  }),
];
const OUTSIDE = row({ slug: FIRST, title: "Plan: The acceptance results" });
const unitsOf = (rows: readonly Row[]) =>
  rows.map((r) =>
    unit(r.slug, { title: r.title, project_state_class: r.class })
  );
const example = ({ subproject, ...more }: Parts = {}) =>
  group({
    subproject: {
      title: `${FIRST}: Phase 5, the scr…`,
      sessions: { live: 0, total: 64 },
      ...subproject,
    },
    sessions: [
      member({ name: `${FIRST}: Phase 5, the script` }),
      member({ agent_session_id: "s-2", name: "Repair", joined_via: "anchor" }),
    ],
    work_units: unitsOf(ROWS),
    verdict: { headline: "stalled" },
    members_read: 25,
    members_total: 64,
    ...more,
  });

const calledOff = because(
  "continuation_not_running",
  "gate `x` cleared but its continuation is not running: cancelled — withdrawn",
  {
    refs: [{ type: "gate", id: "g-9", label: "raw" }],
    detail: { continuation_state: "cancelled" },
  }
);

beforeEach(() => {
  fetched.mockReset();
  saved.mockReset();
  asked.mockReset();
  serve([...ROWS, OUTSIDE]);
  vi.useFakeTimers({ shouldAdvanceTime: true, now: NOW });
  mockAdmin = false;
  return () => {
    vi.useRealTimers();
  };
});

describe("a group with plans", () => {
  it("says which of them needs him, and lists the most urgent first", async () => {
    await page(example());
    expect(part("title").textContent).toBe("“Follow-ups” and 6 more plans");
    expect(part("size").textContent).toBe(
      `64 sessions since 26 November. Also called “${FIRST}: Phase 5, the scr…”.`
    );
    const state = part("state");
    expect(state).toHaveAttribute("data-health-level", "red");
    expect(state).toHaveTextContent(/^✕ 1 of its 7 plans needs you\./);
    expect(state).toHaveTextContent(
      "1 waits and then stops, 4 wait, 1 is shipped. The group was read just now."
    );
    const rows = parts("unit-row").map((r) => r.textContent ?? "");
    expect(rows).toHaveLength(7);
    expect(rows[0]).toMatch(/^Needs him/);
    expect(rows[1]).toMatch(/^Waits, then stops/);
    expect(rows[6]).toMatch(/^Follow-ups/);
  });

  it("asks him in place, with the way to answer", async () => {
    await page(example());
    const asks = within(part("asks"));
    expect(asks.getByRole("link", { name: "Needs him" })).toHaveAttribute(
      "href",
      `/admin/coord/subprojects/${HIS}`
    );
    expect(
      asks.getByText("Which of the two doors shall stay?")
    ).toBeInTheDocument();
    expect(
      asks.getByRole("link", { name: "Answer: Needs him" })
    ).toHaveAttribute("href", "/admin/coord/questions/q-1");
  });

  it("asks him three things at first, and says how many more there are", async () => {
    const rows = Array.from({ length: 6 }, (_, i) =>
      row({
        slug: `asks-${i}`,
        title: `Plan: Asks ${i}`,
        asks: Array.from({ length: i === 0 ? 3 : 1 }, (_, n) =>
          ask({
            kind: "question",
            text: `Question ${n}?`,
            question_id: `q-${i}-${n}`,
            since: daysAgo(20 - i),
          })
        ),
      })
    );
    serve(rows);
    await page(group({ work_units: unitsOf(rows) }));
    const asks = within(part("asks"));
    expect(asks.getAllByRole("link", { name: /^Answer: / })).toHaveLength(3);
    expect(asks.getByText("waiting for 20 days · 2 more")).toBeInTheDocument();
    expect(asks.getByText("3 of 6 waiting for you shown")).toBeInTheDocument();
    fireEvent.click(asks.getByRole("button", { name: /^Show 3 more / }));
    expect(asks.getAllByRole("link", { name: /^Answer: / })).toHaveLength(6);
  });

  it("gives the plan that it is named after its own line", async () => {
    await page(example());
    const outside = part("outside-plan");
    expect(outside).toHaveTextContent(
      "Its first session was named after a plan that does not belong to it:"
    );
    expect(outside).toHaveTextContent("The acceptance results");
  });

  it("opens a plan's line in place, with the way to its page", async () => {
    await page(example());
    const [first] = parts("unit-row");
    fireEvent.click(within(first!).getByRole("button"));
    expect(
      within(first!).getByRole("link", { name: "Open the plan" })
    ).toHaveAttribute("href", `/admin/coord/subprojects/${HIS}`);
  });

  it("keeps the rest closed, each line with its number", async () => {
    await page(
      example({
        gates: [gateOfGroup(), gateOfGroup({ gate_id: "g2" })],
        prs: [pullRequest(4099), pullRequest(4101, { state: "open" })],
        history: [{ at: daysAgo(2), event: "created", detail: {} }],
        subproject: {
          next_steps_note: "Repair #4099.",
          next_steps_note_at: daysAgo(4),
        },
      })
    );
    expect(part("sessions")).toHaveTextContent("64 sessions. All have ended.");
    expect(part("prs")).toHaveTextContent("2 pull requests: 1 open, 1 landed.");
    expect(part("gates")).toHaveTextContent(
      "2 still wait. Only 25 of its 64 sessions were read, so there may be more."
    );
    expect(part("note")).toHaveTextContent("Written 4 days ago");
    expect(part("history")).toHaveTextContent("Last 2 days ago: It was made.");
    expect(part("actions")).toHaveTextContent(
      "The automatic check calls this group stalled. It read the gates of 25 of its 64 sessions."
    );
    expect(parts("session-row")).toHaveLength(0);
    expect(screen.queryByText("Repair #4099.")).toBeNull();
  });

  it("has the sentences of its one plan", async () => {
    const only = row({ slug: HIS, title: "Plan: One" });
    serve([only]);
    await page(group({ work_units: unitsOf([only]) }));
    expect(part("title").textContent).toBe("“One”");
    expect(part("state").textContent).toMatch(
      /^✕ Its one plan has stopped\.Nothing has changed for 28 days, and nothing is set to start it\./
    );
  });

  it("has the name that a person gave it, its goal, and when it was done", async () => {
    await page(
      example({
        subproject: {
          title: "One lifecycle",
          title_source: "explicit",
          goal: "Every session ends the same way.",
          status: "done",
          closed_at: daysAgo(1),
        },
      })
    );
    expect(part("title").textContent).toBe("One lifecycle");
    expect(part("size").textContent).toBe("64 sessions since 26 November.");
    expect(part("goal")).toHaveTextContent(
      "Goal: Every session ends the same way."
    );
    expect(part("declared").textContent).toBe(
      "Marked as done yesterday at 12:00."
    );
  });

  it("says that the one that was opened became part of it", async () => {
    await page(example({ resolved_from: "an-older-id" }));
    expect(part("resolved-from").textContent).toBe(
      "The group you opened was merged into this one."
    );
  });
});

describe("a group with 153 plans", () => {
  const many = Array.from({ length: 153 }, (_, i) =>
    row({
      slug: `plan-${i}`,
      title: `Plan: Number ${i}`,
      class: "waiting_on_gate",
      starts_next: true,
      waits_count: 1,
    })
  );
  const detail = group({ work_units: unitsOf(many) });

  it("shows twelve, and twenty more with each press", async () => {
    serve(many);
    await page(detail);
    expect(part("state")).toHaveTextContent("All its 153 plans wait.");
    expect(parts("unit-row")).toHaveLength(12);
    expect(screen.getByText("12 of 153 plans shown")).toBeInTheDocument();
    press(/^Show 20 more /);
    expect(parts("unit-row")).toHaveLength(32);
  });

  it("does not call all of them unknown when one of two reads fails", async () => {
    asked.mockImplementation(async (query) => {
      const names = "slugs" in query ? query.slugs : [];
      if (names.length < 100) throw NO_ANSWER;
      return named(many, names);
    });
    await page(detail);
    expect(part("state")).toHaveAttribute("data-health-level", "amber");
    expect(part("state")).toHaveTextContent(
      "Not known whether a plan here needs you: 53 of its 153 plans could not be read."
    );
    expect(part("state")).toHaveTextContent("100 wait.");
  });
});

describe("the states of a group's plans", () => {
  it("are on their way at first, and no line contradicts them", async () => {
    asked.mockReturnValue(new Promise(() => {}));
    fetched.mockResolvedValue(example());
    render(<GroupPage id={ID} />);
    await screen.findAllByTestId("coord-subproject-unit-row");
    expect(part("state")).toHaveAttribute("data-health-level", "neutral");
    expect(part("state")).toHaveTextContent("Reading how far its 7 plans got…");
    for (const line of parts("unit-row"))
      expect(line).toHaveTextContent("Reading how far it got…");
  });

  it("are not known here where coord answers their list with a 404", async () => {
    asked.mockRejectedValue(NO_ROUTE);
    await page(example());
    const state = part("state");
    expect(state).toHaveAttribute("data-health-level", "amber");
    expect(state).toHaveTextContent("6 of its 7 plans wait.");
    expect(state).toHaveTextContent(
      "Whether one of them needs you, or will not start, is not known here. Open a plan to see."
    );
    expect(parts("unit-row")[0]).toHaveTextContent(
      "Waiting · phases 2, 4 left"
    );
    expect(maybe("asks")).toBeNull();
    expect(maybe("outside-plan")).toBeNull();
  });

  it("stay when a later read fails, and say so", async () => {
    await page(example());
    asked.mockRejectedValue(NO_ANSWER);
    await minute();
    await waitFor(() =>
      expect(part("state")).toHaveTextContent(
        "How far some of its plans got may be out of date: the last refresh failed."
      )
    );
    expect(part("state")).toHaveTextContent("1 of its 7 plans needs you.");
  });

  it("are amber when nobody could read them for more than ten minutes", async () => {
    const [shipped] = ROWS;
    serve([shipped!]);
    await page(group({ work_units: unitsOf([shipped!]) }));
    expect(part("state")).toHaveAttribute("data-health-level", "green");
    asked.mockRejectedValue(NO_ANSWER);
    await minute();
    await waitFor(() =>
      expect(part("state")).toHaveTextContent(
        "the last refresh failed. They were last read today at 12:00."
      )
    );
    expect(part("state")).toHaveAttribute("data-health-level", "green");
    for (let i = 0; i < 11; i++) await minute();
    expect(part("state")).toHaveAttribute("data-health-level", "amber");
  });

  it("are asked for together, and again after a minute", async () => {
    await page(example());
    expect(asked).toHaveBeenCalledTimes(1);
    expect(asked.mock.calls[0]?.[0]).toEqual({
      slugs: [...ROWS.map((r) => r.slug), FIRST].sort(),
    });
    await minute();
    expect(asked).toHaveBeenCalledTimes(2);
  });

  it("are read again with the group when he asks for it", async () => {
    await page(example());
    expect(asked).toHaveBeenCalledTimes(1);
    fireEvent.click(part("refresh"));
    await waitFor(() => expect(asked).toHaveBeenCalledTimes(2));
    expect(fetched).toHaveBeenCalledTimes(2);
  });

  it("are not asked for when the group has no plan", async () => {
    await page(group());
    expect(asked).not.toHaveBeenCalled();
  });
});

describe("a group without a plan", () => {
  const alone = ({ verdict, ...more }: Parts = {}) =>
    group({
      verdict: { headline: "stalled", reasons: [calledOff], ...verdict },
      ...more,
    });

  it("says why nothing moves it, and that it has no plan", async () => {
    await page(alone());
    expect(part("title").textContent).toBe("gallant-straw-chipmunk");
    expect(part("size").textContent).toBe("1 session since 26 November.");
    const state = part("state");
    expect(state).toHaveAttribute("data-health-level", "red");
    expect(state).toHaveTextContent(
      "✕ Nothing moves this group: a session that should have gone on with it was called off."
    );
    expect(state).toHaveTextContent(
      "The last activity was 12 days ago. It belongs to no plan."
    );
    expect(parts("unit-row")).toHaveLength(0);
  });

  it("shows its note and its open gates without a press", async () => {
    await page(
      alone({
        gates: [
          gateOfGroup({ phase_name: "Phase 5: the lane" }),
          gateOfGroup({ gate_id: "g-2", verdict: "cleared" }),
        ],
        subproject: {
          next_steps_note: "Repair #4099.\nThen close it.",
          next_steps_note_by: `session:${FIRST_SESSION}`,
          next_steps_note_at: daysAgo(4),
        },
      })
    );
    expect(part("note")).toHaveTextContent("Repair #4099. Then close it.");
    expect(
      within(part("note")).getByRole("link", { name: "gallant-straw-chipmunk" })
    ).toHaveAttribute("href", `/sessions/${FIRST_SESSION}`);
    const gates = parts("gate-row");
    expect(gates).toHaveLength(2);
    expect(gates[0]).toHaveTextContent("Pull request");
    expect(gates[0]).toHaveTextContent("Phase 5: the lane");
    expect(gates[0]).toHaveTextContent(/waits/);
    fireEvent.click(within(gates[0]!).getByRole("button"));
    expect(gates[0]).toHaveTextContent("Waits until a pull request lands.");
    expect(
      within(gates[0]!).getByText("open; run_skill is armed").closest("details")
    ).toBeInTheDocument();
    expect(
      within(gates[0]!).getByRole("link", { name: "Open the gate" })
    ).toHaveAttribute(
      "href",
      "/admin/coord/gates?gate=132fc978-0000-4000-8000-000000000001"
    );
  });

  it("says who set a gate and who wrote the note, and not a date that is not known", async () => {
    await page(
      alone({
        gates: [gateOfGroup({ registered_by_session: "somebody-else" })],
        subproject: {
          next_steps_note: "Repair #4099.",
          next_steps_note_by: "session:somebody-else",
          next_steps_note_at: null,
        },
      })
    );
    const other = { name: "another session" };
    expect(part("note")).toHaveTextContent("When it was written is not known.");
    expect(within(part("note")).getByRole("link", other)).toHaveAttribute(
      "href",
      "/sessions/somebody-else"
    );
    const gate = within(part("gate-row"));
    fireEvent.click(gate.getByRole("button"));
    expect(part("gate-row")).toHaveTextContent("Set by another session.");
  });

  it("says only that it is not known when nothing but checks failed", async () => {
    await page(
      alone({
        verdict: {
          reasons: [because("source_unreadable", '{"error": "deadline"}')],
        },
        members_read: 25,
        members_total: 64,
        subproject: { sessions: { live: 0, total: 64 } },
      })
    );
    expect(part("state")).toHaveAttribute("data-health-level", "amber");
    expect(part("state")).toHaveTextContent(
      "Whether anything moves it is not known."
    );
    expect(part("state")).toHaveTextContent(
      "Only the gates of 25 of its 64 sessions were read."
    );
  });
});

describe("what a group holds besides its plans", () => {
  it("is its sessions, those that have not ended first", async () => {
    await page(
      example({
        sessions: [
          member({ name: "Repair", finish_reason: "All landed." }),
          start(daysAgo(0)),
        ],
      })
    );
    openPart("sessions");
    const rows = parts("session-row");
    expect(rows[0]).toHaveTextContent("Started by one of its gates");
    expect(rows[0]).toHaveTextContent("not reported yet");
    expect(rows[1]).toHaveTextContent("Repair");
    fireEvent.click(within(rows[1]!).getByRole("button"));
    expect(rows[1]).toHaveTextContent("It said at the end: “All landed.”");
    expect(
      within(rows[1]!).getByRole("link", { name: "Open the session" })
    ).toHaveAttribute("href", `/sessions/${FIRST_SESSION}`);
  });

  it("links what made a session come here", async () => {
    await page(
      example({
        sessions: [
          member({
            agent_session_id: "a",
            joined_via: "gate_continuation",
            via_ref: "g-1",
          }),
          member({
            agent_session_id: "b",
            joined_via: "anchor",
            via_ref: "claim:pr:qontinui/qontinui-coord#4071",
          }),
          // It never reported, so there is no page for it.
          member({
            agent_session_id: null,
            coord_session_id: "c",
            joined_via: "gate_continuation",
            via_ref: "g-2",
          }),
        ],
      })
    );
    openPart("sessions");
    const links = (i: number) => {
      const session = within(parts("session-row")[i]!);
      fireEvent.click(session.getByRole("button"));
      return session
        .getAllByRole("link")
        .map((a) => [a.textContent, a.getAttribute("href")]);
    };
    expect(links(0)).toEqual([
      ["Open the session", "/sessions/a"],
      ["Open its gate", "/admin/coord/gates?gate=g-1"],
    ]);
    expect(links(1)).toEqual([
      ["Open the session", "/sessions/b"],
      [
        "Open #4071 in qontinui-coord",
        "https://github.com/qontinui/qontinui-coord/pull/4071",
      ],
    ]);
    expect(links(2)).toEqual([
      ["Open its gate", "/admin/coord/gates?gate=g-2"],
    ]);
  });

  it("is its pull requests, each with who wrote it", async () => {
    await page(
      example({
        prs: [
          pullRequest(4099, { state: "closed" }),
          pullRequest(4101, { state: "draft", author_agent_session_id: null }),
        ],
      })
    );
    openPart("prs");
    const [first, second] = parts("pr-row");
    expect(first).toHaveTextContent("#4101 in qontinui-coord");
    expect(first).toHaveTextContent("open, a draft");
    expect(second).toHaveTextContent("closed");
    expect(
      within(second!).getByRole("link", { name: "#4099 in qontinui-coord" })
    ).toHaveAttribute(
      "href",
      "https://github.com/qontinui/qontinui-coord/pull/4099"
    );
    expect(
      within(second!).getByRole("link", { name: /The acceptance|acceptance/ })
    ).toHaveAttribute("href", `/sessions/${FIRST_SESSION}`);
    expect(part("prs")).toHaveTextContent(
      "“Closed” does not say whether the change landed."
    );
  });

  it("says nothing about “closed” when none of them is", async () => {
    await page(example({ prs: [pullRequest(1), pullRequest(2)] }));
    openPart("prs");
    expect(parts("pr-row")).toHaveLength(2);
    expect(part("prs")).not.toHaveTextContent("“Closed” does not say");
  });

  it("never ends a long list without a word", async () => {
    const reason = because("gate_unsatisfiable", "waits on o/r#7, closed", {
      refs: [1, 2, 3, 4, 5].map((n) => ({
        type: "pr",
        id: `qontinui/qontinui-coord#${n}`,
        label: "raw",
      })),
    });
    await page(
      example({
        prs: Array.from({ length: 11 }, (_, i) => pullRequest(i + 1)),
        gates: Array.from({ length: 12 }, (_, i) =>
          gateOfGroup({ gate_id: `g-${i}` })
        ),
        verdict: { headline: "stalled", reasons: [reason] },
      })
    );
    for (const name of ["prs", "gates", "actions"]) openPart(name);
    expect(part("prs")).toHaveTextContent("8 of 11 pull requests shown");
    expect(part("gates")).toHaveTextContent("8 of 12 gates shown");
    expect(part("actions")).toHaveTextContent("3 of 5 links shown");
    fireEvent.click(
      within(part("prs")).getByRole("button", { name: /^Show 3 more / })
    );
    expect(parts("pr-row")).toHaveLength(11);
  });

  it("is why the automatic check says what it says", async () => {
    await page(
      example({
        verdict: {
          reasons: [
            calledOff,
            because("gate_dependency_unowned", "…", {
              refs: [{ type: "subproject", id: "other-id", label: "Profiles" }],
              detail: {
                other_subproject: "other-id",
                other_headline: "stalled",
              },
            }),
          ],
        },
      })
    );
    openPart("actions");
    const reasons = within(part("reasons"));
    expect(
      reasons.getByText(
        /^A session that should have gone on with it was called off\./
      )
    ).toBeInTheDocument();
    expect(reasons.getByRole("link", { name: "the gate" })).toHaveAttribute(
      "href",
      "/admin/coord/gates?gate=g-9"
    );
    expect(reasons.getByRole("link", { name: "Profiles" })).toHaveAttribute(
      "href",
      "/admin/coord/subprojects/other-id"
    );
    expect(part("other-headline").textContent).toBe("stalled");
  });

  it("is not called empty when coord could not read it", async () => {
    await page(
      group({
        sessions: [],
        verdict: {
          headline: "unknown",
          sources: ["sessions", "gates", "work_units"].map(unreadPart),
        },
      })
    );
    expect(part("sessions")).toHaveTextContent(
      "Which sessions it has could not be read."
    );
    expect(part("gates")).toHaveTextContent(
      "None is known. Not all of its gates could be read."
    );
    expect(part("state")).toHaveTextContent(
      "Whether it has a plan could not be read."
    );
    expect(part("state")).not.toHaveTextContent("It belongs to no plan.");
  });

  it("stays as it was when coord cannot read it again, and says so", async () => {
    await page(example({ gates: [gateOfGroup()] }));
    fetched.mockResolvedValue(
      example({
        work_units: [],
        gates: [],
        verdict: { sources: ["work_units", "gates"].map(unreadPart) },
      })
    );
    fireEvent.click(part("refresh"));
    await waitFor(() =>
      expect(part("state")).toHaveTextContent(
        "From an earlier read, because the last one did not get it: which plans it has and which gates it has."
      )
    );
    expect(parts("unit-row")).toHaveLength(7);
    expect(part("gates")).toHaveTextContent("1 still waits.");
    // A read that gets them ends it.
    fetched.mockResolvedValue(example({ work_units: unitsOf([ROWS[0]!]) }));
    fireEvent.click(part("refresh"));
    await waitFor(() => expect(parts("unit-row")).toHaveLength(1));
    expect(part("state")).not.toHaveTextContent("From an earlier read");
  });

  it("is more than twelve sessions and changes, each list with its end", async () => {
    await page(
      example({
        sessions: Array.from({ length: 30 }, (_, i) =>
          member({ agent_session_id: `s-${i}`, name: `Session ${i}` })
        ),
        history: Array.from({ length: 30 }, (_, i) => ({
          at: daysAgo(i + 1),
          event: "note_written",
          detail: {},
        })),
      })
    );
    openPart("sessions");
    openPart("history");
    expect(parts("session-row")).toHaveLength(8);
    expect(part("sessions")).toHaveTextContent("8 of 30 sessions shown");
    fireEvent.click(
      within(part("sessions")).getByRole("button", {
        name: "Show 20 more sessions",
      })
    );
    expect(parts("session-row")).toHaveLength(28);
    const changes = parts("history-row").length;
    expect(part("history")).toHaveTextContent(`${changes} of 30`);
    expect(changes).toBeLessThan(30);
  });

  it("is the next steps, for everybody and with what they are about", async () => {
    await page(
      example({
        next_steps: [
          {
            source: "gate",
            remedy_kind: "rearm_gate",
            text: "gate x is stuck",
            refs: [{ type: "gate", id: "g-9", label: "raw" }],
          },
        ],
      })
    );
    expect(part("next")).toHaveTextContent(
      "1 step that a new session would be told."
    );
    openPart("next");
    expect(part("step")).toHaveTextContent("Set the gate again");
    expect(part("step")).toHaveTextContent("gate x is stuck");
    expect(within(part("step")).getByRole("link")).toHaveAttribute(
      "href",
      "/admin/coord/gates?gate=g-9"
    );
  });

  it("is not called empty when coord did not send it", async () => {
    const unsent = example({
      sessions: undefined,
      prs: undefined,
      gates: undefined,
      history: undefined,
      next_steps: undefined,
    });
    mockAdmin = true;
    await page(unsent);
    expect(part("sessions")).toHaveTextContent(
      "Which sessions it has could not be read."
    );
    expect(part("prs")).toHaveTextContent("They could not be read.");
    expect(part("gates")).toHaveTextContent(
      "Which gates it has could not be read."
    );
    expect(part("history")).toHaveTextContent("Not known");
    expect(part("next")).toHaveTextContent("They could not be read.");
    openPart("actions");
    expect(part("next-steps")).toHaveTextContent(
      "What it would be told could not be read."
    );
  });
});

describe("where what a group holds stands", () => {
  const PARTS = [
    "sessions",
    "prs",
    "next",
    "gates",
    "note",
    "history",
    "actions",
  ];
  const isOpen = (name: string) =>
    within(part(name)).getAllByRole("button")[0]!.getAttribute("aria-expanded");
  /** The parts in the order of the page. */
  const inOrder = () =>
    ["plans", ...PARTS].sort((a, b) =>
      part(a).compareDocumentPosition(part(b)) &
      Node.DOCUMENT_POSITION_FOLLOWING
        ? -1
        : 1
    );
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("is below the plans, closed, on an ordinary page", async () => {
    pageOfWidth(1000);
    await page(example({ subproject: { next_steps_note: "Repair #4099." } }));
    expect(inOrder()).toEqual(["plans", ...PARTS]);
    expect(PARTS.map(isOpen)).toEqual(PARTS.map(() => "false"));
  });

  it("is open on a wide one, and what happened fills the room under the plans", async () => {
    pageOfWidth(1600);
    await page(example({ subproject: { next_steps_note: "Repair #4099." } }));
    expect(inOrder()).toEqual([
      "plans",
      "history",
      "actions",
      "sessions",
      "prs",
      "next",
      "gates",
      "note",
    ]);
    expect(PARTS.map(isOpen)).toEqual(PARTS.map(() => "true"));
  });

  it("keeps note and gates first when a group has no plan", async () => {
    pageOfWidth(1600);
    await page(group({ subproject: { next_steps_note: "Repair #4099." } }));
    const first = part("note").compareDocumentPosition(part("sessions"));
    expect(first & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const last = part("sessions").compareDocumentPosition(part("history"));
    expect(last & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});

describe("the texts of coord", () => {
  it("end with the id of the group", async () => {
    await page(example());
    expect(part("raw").textContent).toBe(ID);
  });

  it("stand as machine data only under “Details”", async () => {
    const json = '{"error": {"code": 7}}';
    const raw = { type: "gate", id: "g", label: json };
    await page(
      group({
        verdict: {
          headline: "stalled",
          reasons: [
            because("brand_new", json, { refs: [raw], detail: { a: 1 } }),
            because("source_unreadable", json),
          ],
          sources: [
            {
              source: "gates",
              state: "could_not_read",
              as_of: null,
              error: json,
            },
          ],
        },
        gates: [
          gateOfGroup({ mover: { state: "odd", summary: json } }),
          gateOfGroup({ gate_id: "2", predicate_kind: "odd", verdict: "odd" }),
        ],
        prs: [pullRequest(1, { state: "odd" })],
        next_steps: [
          { source: "gate", remedy_kind: null, text: "Go on.", refs: [] },
        ],
        history: [
          { at: daysAgo(1), event: "odd", detail: { a: { b: 1 } } },
          { at: daysAgo(1), event: "created", detail: { origin: "odd" } },
        ],
      })
    );
    for (const name of ["sessions", "prs", "next", "history", "actions"])
      openPart(name);
    expect(part("history")).toHaveTextContent("It was made.");
    const outside = () => {
      const copy = part("detail-page").cloneNode(true) as HTMLElement;
      copy.querySelectorAll("details").forEach((node) => node.remove());
      return copy.textContent;
    };
    expect(outside()).not.toMatch(/[{}]/);
    expect(part("reasons").querySelectorAll("details")).toHaveLength(2);
    // A list opens one line at a time.
    const gates = parts("gate-row");
    expect(gates).toHaveLength(2);
    for (const gate of gates) {
      fireEvent.click(within(gate).getAllByRole("button")[0]!);
      expect(gate).toHaveTextContent(/Waits (or waited )?until|Waited until/);
      expect(outside()).not.toMatch(/[{}]/);
    }
  });
});

describe("a group that could not be read", () => {
  it("is being read at first, and says so at once", () => {
    fetched.mockReturnValue(new Promise(() => {}));
    render(<GroupPage id={ID} />);
    expect(part("title").textContent).toBe("Session group");
    expect(part("state")).toHaveAttribute("data-health-level", "neutral");
    expect(part("state")).toHaveTextContent("Reading this session group…");
  });

  it("does not exist on a 404, which is an answer and not an outage", async () => {
    fetched.mockRejectedValue(NO_SUCH_GROUP);
    render(<GroupPage id={ID} />);
    await waitFor(() => expect(part("not-found")).toBeInTheDocument());
    expect(part("not-found")).toHaveTextContent(
      "There is no session group with this address in this project."
    );
    expect(part("not-found")).not.toHaveTextContent("archived");
    expect(
      within(part("not-found")).getByRole("link", {
        name: "All session groups",
      })
    ).toHaveAttribute("href", "/admin/coord/subprojects?tab=all");
    expect(maybe("unknown")).toBeNull();
    expect(maybe("state")).toBeNull();
  });

  it("is not known, and not missing, when the read never lands", async () => {
    fetched.mockRejectedValue(NO_ANSWER);
    render(<GroupPage id={ID} />);
    await waitFor(() => expect(part("unknown")).toBeInTheDocument());
    expect(part("unknown")).toHaveAttribute("data-health-level", "amber");
    expect(part("unknown")).toHaveTextContent(
      /^This session group could not be read\./
    );
    expect(part("unknown").querySelector("details")).toHaveTextContent(
      "coord did not answer (HTTP 502"
    );
    expect(part("unknown")).toHaveTextContent(
      "Whether it exists, and how it stands, is not known."
    );
    expect(maybe("not-found")).toBeNull();
  });

  it("tells a read that is not deployed yet from a missing group", async () => {
    fetched.mockRejectedValue(NO_ROUTE);
    render(<GroupPage id={ID} />);
    await waitFor(() =>
      expect(part("unknown")).toHaveTextContent(
        "does not serve subprojects yet"
      )
    );
  });

  it("keeps the last good read when a later one fails, and says so", async () => {
    await page(example());
    fetched.mockRejectedValue(new TypeError("Failed to fetch"));
    fireEvent.click(part("refresh"));
    await waitFor(() => expect(part("stale")).toBeInTheDocument());
    expect(part("stale")).toHaveTextContent(
      /^This may be out of date: the last refresh failed\. The group was read today at 12:00\.$/
    );
    expect(part("state").querySelector("details")).toHaveTextContent(
      "coord did not answer"
    );
    expect(
      part("state").textContent?.match(/The group was read/g)
    ).toHaveLength(1);
    expect(parts("unit-row")).toHaveLength(7);
    expect(maybe("unknown")).toBeNull();
  });

  it("is not calm any more when nothing came for more than ten minutes", async () => {
    const only = ROWS[0]!;
    await page(group({ work_units: unitsOf([only]) }));
    expect(part("state")).toHaveAttribute("data-health-level", "green");
    fetched.mockRejectedValue(NO_ANSWER);
    await minute();
    await waitFor(() => expect(part("stale")).toBeInTheDocument());
    expect(part("state")).toHaveAttribute("data-health-level", "green");
    await act(() => vi.advanceTimersByTimeAsync(11 * 60_000));
    expect(part("state")).toHaveAttribute("data-health-level", "amber");
    vi.setSystemTime(NOW + 26 * 3_600_000);
    await minute();
    expect(part("stale")).toHaveTextContent(
      "The group was read yesterday at 12:00."
    );
  });

  it("dates the answer that there is none once a later read fails", async () => {
    fetched.mockRejectedValueOnce(NO_SUCH_GROUP);
    render(<GroupPage id={ID} />);
    await waitFor(() => expect(part("not-found")).toBeInTheDocument());
    expect(maybe("not-found-stale")).toBeNull();
    fetched.mockRejectedValue(NO_ANSWER);
    fireEvent.click(part("refresh"));
    await waitFor(() => expect(part("not-found-stale")).toBeInTheDocument());
    expect(part("not-found-stale")).toHaveTextContent(
      /^Coord said so today at 12:00\. The last refresh failed, so whether it exists now is not known\./
    );
    expect(part("not-found")).toBeInTheDocument();
  });
});

describe("what an administrator can change", () => {
  const LEVERS = [
    "continue",
    "rename",
    "goal-action",
    "note-action",
    "done-toggle",
    "merge",
    "move",
  ];

  it("is seven things, and nobody else is offered them", async () => {
    const { unmount } = await page(example());
    openPart("actions");
    for (const name of LEVERS) expect(maybe(name)).toBeNull();
    expect(part("actions")).toHaveTextContent(/administrator only/i);
    unmount();
    mockAdmin = true;
    await page(example());
    openPart("actions");
    for (const name of LEVERS)
      expect(
        within(part("actions")).getByTestId(`coord-subproject-${name}`)
      ).toBeInTheDocument();
  });

  it("starts with the start button beside the title when no plan is open", async () => {
    mockAdmin = true;
    const { unmount } = await page(example());
    expect(maybe("continue")).toBeNull();
    unmount();

    const next = await page(group());
    expect(part("header")).toContainElement(part("continue"));
    next.unmount();

    const [shipped] = ROWS;
    await page(group({ work_units: unitsOf([shipped!]) }));
    expect(part("header")).toContainElement(part("continue"));
    openPart("actions");
    expect(parts("continue")).toHaveLength(1);
    expect(part("actions")).toHaveTextContent(
      "“Start a session anyway…” at the top starts one"
    );
  });

  it("makes starting the main button only where that is the next step", async () => {
    mockAdmin = true;
    const isMain = async (verdict: Parts["verdict"]) => {
      const { unmount } = await page(group({ verdict }));
      const { className, textContent } = part("continue");
      unmount();
      const isMainButton = className.includes("bg-primary");
      expect(textContent).toBe(
        isMainButton ? "Start a session…" : "Start a session anyway…"
      );
      return isMainButton;
    };
    const question = because(
      "needs_operator",
      "an operator question is waiting: Which one?",
      { refs: [{ type: "question", id: "q-9", label: "Which…" }] }
    );
    expect(await isMain({ headline: "stalled", reasons: [calledOff] })).toBe(
      true
    );
    expect(await isMain({ headline: "working" })).toBe(false);
    expect(await isMain({ headline: "needs_you" })).toBe(false);
    expect(await isMain({ headline: "needs_you", reasons: [question] })).toBe(
      false
    );
  });

  it("says what a new session would be told", async () => {
    mockAdmin = true;
    const step = { source: "gate", remedy_kind: null, text: "x", refs: [] };
    const whole = { members_read: 64 };
    const { unmount } = await page(
      example({ ...whole, next_steps: [step, step] })
    );
    openPart("actions");
    expect(part("next-steps")).toHaveTextContent(
      /^“Start a session anyway…” starts one with 2 next steps that coord takes from the note, the gates and the plans\. Its form shows them before anything starts\.$/
    );
    unmount();
    const all = await page(example(whole));
    openPart("actions");
    expect(part("next-steps-empty")).toHaveTextContent(
      "“Start a session anyway…” starts one. Coord has no next step for it."
    );
    all.unmount();
    await page(example());
    openPart("actions");
    expect(part("next-steps-empty")).toHaveTextContent(
      "No next step for it is known, and not everything they come from could be read."
    );
    expect(part("next")).toHaveTextContent("None is known.");
  });

  it("starts there as well when its only plan was closed", async () => {
    mockAdmin = true;
    const closed = row({ slug: HIS, status: "superseded" });
    serve([closed]);
    await page(group({ work_units: unitsOf([closed]) }));
    expect(part("state")).toHaveTextContent(/^Its one plan is closed\./);
    expect(part("header")).toContainElement(part("continue"));
  });

  it("fills each form with what the group holds", async () => {
    mockAdmin = true;
    await page(
      example({
        prs: [pullRequest(4099)],
        next_steps: [
          { source: "note", text: "Repair it", refs: [], remedy_kind: null },
        ],
        subproject: {
          title: "the stored name",
          goal: "One lifecycle",
          next_steps_note: "Repair #4099.",
        },
      })
    );
    openPart("actions");
    const dialog = () => screen.getByRole("dialog");
    const filled = (lever: string) => {
      fireEvent.click(part(lever));
      const [field] =
        within(dialog()).getAllByRole<HTMLInputElement>("textbox");
      fireEvent.keyDown(dialog(), { key: "Escape" });
      return field?.value;
    };
    expect(filled("rename")).toBe("the stored name");
    expect(filled("goal-action")).toBe("One lifecycle");
    expect(filled("note-action")).toBe("Repair #4099.");
    fireEvent.click(part("continue"));
    expect(dialog()).toHaveTextContent("Repair it");
    expect(dialog()).toHaveTextContent("+ qontinui-coord");
  });

  it("calls the group in each form what the page calls it", async () => {
    mockAdmin = true;
    await page(example());
    openPart("actions");
    const headed = (lever: string) => {
      fireEvent.click(part(lever));
      const dialog = screen.getByRole("dialog");
      const words = within(dialog).getByRole("heading").textContent;
      expect(dialog).not.toHaveTextContent(/subproject|work unit|uuid|slug/i);
      fireEvent.keyDown(dialog, { key: "Escape" });
      return words;
    };
    const name = "“Follow-ups” and 6 more plans";
    expect(headed("merge")).toBe(`Merge ${name} into…`);
    expect(headed("move")).toBe(`Bring a plan or a session into ${name}`);
    expect(headed("continue")).toBe(`Start a session for ${name}`);
  });

  it("marks the group as done and reads it again", async () => {
    mockAdmin = true;
    saved.mockResolvedValue({ id: ID, status: "done" } as never);
    await page(example());
    openPart("actions");
    expect(fetched).toHaveBeenCalledTimes(1);
    fireEvent.click(part("done-toggle"));
    await waitFor(() =>
      expect(saved).toHaveBeenCalledWith(ID, { status: "done" })
    );
    await waitFor(() => expect(fetched).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(part("done-toggle")).toBeEnabled());
  });

  it("takes no second press before the group was read again", async () => {
    mockAdmin = true;
    saved.mockResolvedValue({ id: ID, status: "done" } as never);
    await page(example());
    openPart("actions");
    fetched.mockReturnValue(new Promise(() => {}));
    fireEvent.click(part("done-toggle"));
    await waitFor(() => expect(fetched).toHaveBeenCalledTimes(2));
    expect(part("done-toggle")).toBeDisabled();
  });

  it("takes one press at a time, and forgets a refusal at the next one", async () => {
    mockAdmin = true;
    saved.mockRejectedValueOnce(new Error("PATCH failed: 503 - later"));
    await page(example());
    openPart("actions");
    fireEvent.click(part("done-toggle"));
    await waitFor(() => expect(part("done-error")).toBeInTheDocument());
    saved.mockReturnValue(new Promise(() => {}));
    fireEvent.click(part("done-toggle"));
    expect(maybe("done-error")).toBeNull();
    expect(part("done-toggle")).toBeDisabled();
    expect(part("done-toggle")).toHaveTextContent("Saving…");
  });

  it("opens an archived group again, and never marks it as done", async () => {
    mockAdmin = true;
    saved.mockResolvedValue({ id: ID, status: "open" } as never);
    await page(
      example({ subproject: { status: "archived", closed_at: daysAgo(1) } })
    );
    expect(part("declared").textContent).toBe("Archived yesterday at 12:00.");
    openPart("actions");
    expect(part("done-toggle")).toHaveTextContent("Reopen");
    fireEvent.click(part("done-toggle"));
    await waitFor(() =>
      expect(saved).toHaveBeenCalledWith(ID, { status: "open" })
    );
  });

  it("keeps a refused change in view", async () => {
    mockAdmin = true;
    saved.mockRejectedValue(
      new Error(
        `PATCH /api/v1/operations/subprojects/${ID} failed: 403 - {"error":"not_coord_tenant_admin","message":"not_coord_tenant_admin"}`
      )
    );
    await page(example());
    openPart("actions");
    fireEvent.click(part("done-toggle"));
    await waitFor(() => expect(part("done-error")).toBeInTheDocument());
  });

  it("offers nobody else to move a plan or a session, or to go on", async () => {
    const { unmount } = await page(example());
    fireEvent.click(within(parts("unit-row")[0]!).getByRole("button"));
    openPart("sessions");
    fireEvent.click(within(parts("session-row")[0]!).getByRole("button"));
    expect(
      screen.getByRole("link", { name: "Open the session" })
    ).toBeInTheDocument();
    expect(maybe("unit-move")).toBeNull();
    expect(maybe("session-move")).toBeNull();
    unmount();
    await page(group());
    expect(maybe("continue")).toBeNull();
  });

  it("names a session that it moves, also one without a name", async () => {
    mockAdmin = true;
    await page(example({ sessions: [member({ name: null })] }));
    openPart("sessions");
    fireEvent.click(within(part("session-row")).getByRole("button"));
    fireEvent.click(part("session-move"));
    expect(screen.getByRole("dialog")).toHaveTextContent(
      "Move the session without a name on spaceship, started 26 November"
    );
  });

  it("includes where a plan and a session belong", async () => {
    mockAdmin = true;
    await page(example());
    const [plan] = parts("unit-row");
    fireEvent.click(within(plan!).getByRole("button"));
    fireEvent.click(part("unit-move"));
    expect(screen.getByRole("dialog")).toHaveTextContent("Needs him");
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    openPart("sessions");
    const session = parts("session-row").find((r) =>
      r.textContent?.includes("Repair")
    );
    fireEvent.click(within(session!).getByRole("button"));
    fireEvent.click(part("session-move"));
    expect(screen.getByRole("dialog")).toHaveTextContent("Repair");
  });
});
