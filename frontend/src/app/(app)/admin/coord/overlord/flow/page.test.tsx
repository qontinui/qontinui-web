/**
 * `/admin/coord/overlord/flow` — coord's flow answer reaches the screen in plain
 * words, a `null` metric with the reason why it is not known, and every shape of
 * not-knowing as "not known" — never as a zero or an empty list.
 *
 * The derivations are pinned in `_lib/overlordFlowStatus.test.ts`; this file
 * proves the page WIRES them.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ACTIVE_TENANT_STORAGE_KEY } from "@/services/http-client";
import { WRITTEN_CODES, WRITTEN_STATES } from "./__fixtures__/codes";
import {
  FULL_FLOW,
  NULL_FLOW,
  PASS_DETAIL,
  PASS_LIST,
  RUNNERS_ALL_COVERED,
  RUNNERS_TWO_SHORT,
  SESSION_ID,
} from "./__fixtures__/flow";

// The page reads through the typed client; its request shape is pinned in
// `lib/api/operations/overlordFlow.test.ts`. The mock receives the query so
// the window assertions can read what the page asked for.
const fetchFlow = vi.fn();
const fetchPasses = vi.fn();
const fetchPass = vi.fn();
vi.mock("@/lib/api/operations/overlordFlow", () => ({
  fetchOverlordFlow: (...sent: unknown[]) => fetchFlow(...sent),
  fetchOverlordPasses: (...sent: unknown[]) => fetchPasses(...sent),
  fetchOverlordPass: (...sent: unknown[]) => fetchPass(...sent),
}));
const fetchTitles = vi.fn();
vi.mock("@/lib/api/operations/coordSubprojects", async (original) => ({
  ...(await original<object>()),
  fetchSubprojectsBySessions: (...sent: unknown[]) => fetchTitles(...sent),
}));

import { pinned } from "@/services/http-client";
import CoordOverlordFlowPage from "./page";

/** The project of the page. */
const PIN = { tenant: "t-page" };
const B = "/api/v1/operations/coord/overlord/flow";

function rejection(status: number, body: unknown): Error {
  return new Error(
    `GET ${B}?window_hours=168 failed: ${status} - ${JSON.stringify(body)}`
  );
}

async function strip() {
  return screen.findByTestId("coord-overlord-flow-health");
}

async function openPanel(testId: string, name: RegExp) {
  const user = userEvent.setup();
  const panel = await screen.findByTestId(testId);
  await user.click(within(panel).getByRole("button", { name }));
  return { user, panel };
}

/**
 * All that a reader can see, one line for each text and each title. Left out are
 * the raw lines of an opened row, which show a record as it is, and the title of
 * a row's time, which the browser words.
 */
function seenIn(container: HTMLElement): string {
  const copy = container.cloneNode(true) as HTMLElement;
  for (const el of copy.querySelectorAll(
    "[data-console-raw], [data-testid=row-time]"
  )) {
    el.remove();
  }
  const texts = (node: Node): string[] =>
    node instanceof Text
      ? [node.data]
      : Array.from(node.childNodes).flatMap(texts);
  const named = Array.from(copy.querySelectorAll("[title], [aria-label]"));
  return [
    ...texts(copy),
    ...named.map((el) => el.getAttribute("title") ?? ""),
    ...named.map((el) => el.getAttribute("aria-label") ?? ""),
  ].join("\n");
}

beforeEach(() => {
  fetchFlow.mockReset();
  fetchPasses.mockReset();
  fetchPass.mockReset();
  fetchTitles.mockReset();
  fetchTitles.mockResolvedValue({ items: {}, missing: [] });
  window.localStorage.clear();
  window.localStorage.setItem(ACTIVE_TENANT_STORAGE_KEY, "t-page");
});

describe("/admin/coord/overlord/flow", () => {
  it("renders full data: tiles, unchanged list and the histogram", async () => {
    fetchFlow.mockResolvedValue(FULL_FLOW);
    render(<CoordOverlordFlowPage />);

    await waitFor(() =>
      expect(screen.getByTestId("overlord-flow-ttc-median")).toHaveTextContent(
        "half of them within1 hour and 30 minutes"
      )
    );
    expect(fetchFlow).toHaveBeenCalledTimes(1);
    expect(fetchFlow).toHaveBeenCalledWith(
      "window_hours=168&unchanged_min_passes=3&group_by=overlord_version",
      PIN
    );

    // The unknown share is the LATEST pass's (5%), not the older one's (50%).
    for (const [id, words] of [
      ["ttc-p90", "nine of ten within5 hours and 33 minutes"],
      ["ttc-count", "closed4"],
      ["ttc-triage", "closed by a round3"],
      ["ttc-absent", "gone in a later round1"],
      ["ttc-absent-unproven", "gone after a restart2"],
      ["nudge-progress-rate", "went on40%"],
      ["nudge-counts", "messages with work after them4 of 10"],
      ["nudge-unmeasured", "not known if it went on3"],
      ["nudge-pending", "not looked at again yet1"],
      ["nudge-finish-rate", "finished25%"],
      ["nudge-finish-counts", "messages with a finish after them2 of 8"],
      ["nudge-finish-unproven", "gone after a restart2"],
      ["unknown-share", "could not be read5%"],
      ["unknown-rows", "tabs2 of 40"],
    ] as const) {
      expect(screen.getByTestId(`overlord-flow-${id}`).textContent).toBe(words);
    }

    // The strip: two sessions stayed the same → amber, never green.
    const s = await strip();
    expect(s).toHaveAttribute("data-health-level", "amber");
    expect(s).toHaveTextContent(
      "2 sessions have stayed the same in the last 3 rounds."
    );
    expect(s).toHaveTextContent("rounds 3");
    expect(s).toHaveTextContent("over all open tabs 2");
    expect(s).toHaveTextContent("unchanged 2");

    // The unchanged list: one row per session, the proven one linking to the
    // per-session console view, the unproven one named by its tab.
    const rows = screen.getAllByTestId("overlord-flow-unchanged-row");
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveTextContent("stopped");
    expect(rows[0]).toHaveTextContent("1234 fix the flaky gate");
    expect(rows[0]).toHaveTextContent("the same in 3 rounds");
    expect(rows[0]).toHaveTextContent(
      "The last message changed nothing, and the wait after it is over."
    );
    expect(rows[1]).toHaveTextContent("stopped by the usage limit");
    expect(rows[1]).toHaveTextContent("Tab term-9");
    expect(rows[1]).toHaveTextContent("No reason is recorded.");

    await userEvent.click(within(rows[0]!).getByRole("button"));
    expect(screen.getByTestId("overlord-flow-unchanged-open")).toHaveAttribute(
      "href",
      `/sessions/${SESSION_ID}`
    );
    expect(
      screen.getByTestId("overlord-flow-unchanged-judgment")
    ).toHaveTextContent(
      /^Last look by \/next-move .*: work left, and it told the session to go on\. The session went on\.$/
    );
    const judgment = screen.getByTestId("overlord-flow-unchanged-label");
    expect(judgment).toHaveTextContent("Open this look");
    expect(judgment).toHaveAttribute(
      "href",
      `/admin/coord/overlord?decision=0190aaaa-0000-7000-8000-000000000001&session=${SESSION_ID}`
    );
    expect(rows[0]).toHaveTextContent(
      "look 0190aaaa-0000-7000-8000-000000000001 (A, nudge, live)"
    );
    await userEvent.click(
      within(
        screen.getAllByTestId("overlord-flow-unchanged-row")[1]!
      ).getByRole("button")
    );
    expect(
      screen.getByTestId("overlord-flow-unchanged-no-session")
    ).toHaveTextContent("No session is known in this tab");
    expect(screen.queryByTestId("overlord-flow-unchanged-open")).toBeNull();
    expect(screen.queryByTestId("overlord-flow-unchanged-label")).toBeNull();

    // The histogram: one row per pass, oldest first, full breakdown.
    const passes = screen.getAllByTestId("overlord-flow-histogram-pass");
    expect(passes.map((p) => p.getAttribute("data-pass-id"))).toEqual([
      "p-old",
      "p-filtered",
      "p-new",
    ]);
    expect(passes[2]).toHaveTextContent(
      "33 counted as working · 3 stopped · 2 could not be read · 2 stopped by the usage limit"
    );
    expect(
      screen.getByTestId("overlord-flow-histogram-caption")
    ).toHaveTextContent("1 of the 3 rounds looked at some of the tabs only.");
  });

  it("says why a number is not known, and never 0", async () => {
    fetchFlow.mockResolvedValue(NULL_FLOW);
    render(<CoordOverlordFlowPage />);

    const median = await screen.findByTestId("overlord-flow-ttc-median");
    await waitFor(() =>
      expect(median).toHaveTextContent("not known: none closed")
    );
    for (const [id, why] of [
      ["ttc-p90", "none closed"],
      ["nudge-progress-rate", "no message was sent"],
      ["nudge-finish-rate", "no message was sent"],
      ["unknown-share", "the last round has no tabs"],
    ] as const) {
      expect(screen.getByTestId(`overlord-flow-${id}`).textContent).toMatch(
        new RegExp(`\\Dnot known: ${why}$`)
      );
    }
    // Counts coord DID measure stay numbers: zero closed is a real zero.
    expect(screen.getByTestId("overlord-flow-ttc-count")).toHaveTextContent(
      "closed0"
    );
  });

  it("divides finished by the rate's own denominator, nudged when coord sends no unproven count", async () => {
    const { finish_unproven: _dropped, ...olderNudge } = FULL_FLOW.nudge;
    fetchFlow.mockResolvedValue({
      ...FULL_FLOW,
      nudge: { ...olderNudge, finish_rate: 0.2 },
    });
    render(<CoordOverlordFlowPage />);

    const counts = await screen.findByTestId(
      "overlord-flow-nudge-finish-counts"
    );
    await waitFor(() => expect(counts).toHaveTextContent("after them2 of 10"));
    expect(
      screen.getByTestId("overlord-flow-nudge-finish-unproven")
    ).toHaveTextContent("gone after a restartnot known");
  });

  it("renders a 503 schema_migration_pending as not known everywhere", async () => {
    fetchFlow.mockRejectedValue(
      rejection(503, { error: "schema_migration_pending", detail: "42P01" })
    );
    render(<CoordOverlordFlowPage />);

    const s = await strip();
    await waitFor(() =>
      expect(s).toHaveTextContent("Not known: the records could not be read.")
    );
    expect(s).toHaveAttribute("data-health-level", "amber");
    expect(s).toHaveTextContent(
      "Coord's database is not ready for these records yet."
    );

    expect(screen.getByTestId("overlord-flow-unknown")).toHaveTextContent(
      "No number below is known. That does not mean zero."
    );
    for (const id of [
      "overlord-flow-ttc-median",
      "overlord-flow-ttc-count",
      "overlord-flow-nudge-progress-rate",
      "overlord-flow-nudge-counts",
      "overlord-flow-unknown-share",
    ]) {
      // Without a reason of its own: the strip gives the one that holds.
      expect(screen.getByTestId(id).textContent).toMatch(/\Dnot known$/);
    }
    expect(
      screen.getByTestId("overlord-flow-unchanged-unknown")
    ).toHaveTextContent("Not known: the records could not be read.");
    expect(screen.queryByTestId("overlord-flow-unchanged-empty")).toBeNull();
    expect(
      screen.getByTestId("overlord-flow-histogram-unknown")
    ).toBeInTheDocument();
  });

  it("treats a body that is not a flow answer as not known, not empty", async () => {
    fetchFlow.mockResolvedValue({ unexpected: true });
    render(<CoordOverlordFlowPage />);
    const s = await strip();
    await waitFor(() =>
      expect(s).toHaveTextContent("The answer has an unknown form.")
    );
    expect(
      screen.getByTestId("overlord-flow-unchanged-unknown")
    ).toBeInTheDocument();
  });

  it("says an empty unchanged list is a measured empty, in words", async () => {
    fetchFlow.mockResolvedValue({
      ...FULL_FLOW,
      full_passes_by_runner: RUNNERS_ALL_COVERED,
      unchanged: [],
    });
    render(<CoordOverlordFlowPage />);
    const empty = await screen.findByTestId("overlord-flow-unchanged-empty");
    expect(empty.textContent).toBe(
      "No session has stayed the same in the last 3 rounds."
    );
    expect(screen.queryAllByTestId("overlord-flow-unchanged-row")).toHaveLength(
      0
    );
    const s = await strip();
    expect(s).toHaveAttribute("data-health-level", "green");
    expect(s).toHaveTextContent("No session has stayed the same");
    expect(s).toHaveTextContent("unchanged 0");
  });

  it("says that there was no round to read a share from", async () => {
    fetchFlow.mockResolvedValue({ ...NULL_FLOW, unknown_share: [] });
    render(<CoordOverlordFlowPage />);
    const share = await screen.findByTestId("overlord-flow-unknown-share");
    await waitFor(() =>
      expect(share).toHaveTextContent("not known: no round in this time")
    );
    expect(screen.getByTestId("overlord-flow-unknown-rows")).toHaveTextContent(
      "tabsnot known"
    );
  });

  it.each([
    [
      "two runners with 2 full passes each (total 4)",
      { full_passes_considered: 4, full_passes_by_runner: RUNNERS_TWO_SHORT },
      "2 of 2 runners had fewer than 3 rounds over all open tabs.",
    ],
    [
      "absent per-runner counts",
      { full_passes_considered: 9, full_passes_by_runner: undefined },
      "It is not known how many rounds each runner had.",
    ],
  ])(
    "does not read an empty list over %s as good news",
    async (_label, body, sentence) => {
      fetchFlow.mockResolvedValue({ ...FULL_FLOW, ...body, unchanged: [] });
      render(<CoordOverlordFlowPage />);
      const slot = await screen.findByTestId(
        "overlord-flow-unchanged-not-confirmed"
      );
      expect(slot.textContent).toBe(
        `None is listed, but that does not mean that there is none. ${sentence}`
      );
      expect(screen.queryByTestId("overlord-flow-unchanged-empty")).toBeNull();
      const s = await strip();
      expect(s).toHaveAttribute("data-health-level", "amber");
      expect(s).toHaveTextContent(
        "It is not known whether a session has stayed the same."
      );
      expect(s).toHaveTextContent(sentence);
    }
  );

  it.each([
    [true, "Not all rounds could be read."],
    [undefined, "It is not known whether all rounds were read."],
  ])(
    "gives no good news over a read whose truncation is %s, even with every runner covered",
    async (truncated, sentence) => {
      fetchFlow.mockResolvedValue({
        ...FULL_FLOW,
        full_passes_by_runner: RUNNERS_ALL_COVERED,
        truncated,
        unchanged: [],
      });
      render(<CoordOverlordFlowPage />);
      const slot = await screen.findByTestId(
        "overlord-flow-unchanged-not-confirmed"
      );
      expect(slot.textContent).toBe(
        `None is listed, but that does not mean that there is none. ${sentence}`
      );
      expect(screen.queryByTestId("overlord-flow-unchanged-empty")).toBeNull();
      const s = await strip();
      expect(s).toHaveAttribute("data-health-level", "amber");
      expect(s).not.toHaveTextContent("No session has stayed the same");
    }
  );

  it("does not read an empty list over no round as good news", async () => {
    fetchFlow.mockResolvedValue({
      ...NULL_FLOW,
      passes_considered: 0,
      full_passes_considered: 0,
      unknown_share: [],
      verdict_series: [],
    });
    render(<CoordOverlordFlowPage />);
    const noPass = await screen.findByTestId("overlord-flow-unchanged-no-pass");
    expect(noPass).toHaveTextContent(
      "No round in the last 7 days, so nothing can be said."
    );
    expect(screen.queryByTestId("overlord-flow-unchanged-empty")).toBeNull();
  });

  it("does not take a scope it does not know for all open tabs", async () => {
    fetchFlow.mockResolvedValue({
      ...FULL_FLOW,
      verdict_series: [
        {
          pass_id: "p-odd",
          started_at: "2026-10-23T20:00:00Z",
          scope: "partial",
          mode: "dry-run",
          histogram: { BUSY: 2 },
        },
      ],
    });
    render(<CoordOverlordFlowPage />);
    const [pass] = await screen.findAllByTestId("overlord-flow-histogram-pass");
    const cells = within(pass!).getAllByRole("cell");
    expect(cells[0]).toHaveTextContent("not known which tabs");
    expect(cells[1]).toHaveTextContent("not known whether it acted");
    const caption = screen.getByTestId("overlord-flow-histogram-caption");
    expect(caption).toHaveTextContent(
      "For 1 of the 1 rounds it is not known which tabs were looked at."
    );
    expect(caption).not.toHaveTextContent(
      "Every round looked at all open tabs"
    );
  });

  it("goes on reading its own project after another tab switched", async () => {
    fetchFlow.mockResolvedValue(FULL_FLOW);
    render(<CoordOverlordFlowPage />);
    await screen.findAllByTestId("overlord-flow-unchanged-row");
    window.localStorage.setItem(ACTIVE_TENANT_STORAGE_KEY, "t-other");
    await userEvent.click(screen.getByTestId("overlord-flow-window-24h"));
    await waitFor(() => expect(fetchFlow).toHaveBeenCalledTimes(2));
    expect(fetchFlow.mock.calls[1]?.[1]).toEqual(PIN);
  });

  it("asks for each window's hours and drops the old numbers on a switch", async () => {
    fetchFlow.mockResolvedValueOnce(FULL_FLOW);
    render(<CoordOverlordFlowPage />);
    await screen.findAllByTestId("overlord-flow-unchanged-row");

    fetchFlow.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    await userEvent.click(screen.getByTestId("overlord-flow-window-24h"));
    await waitFor(() =>
      expect(fetchFlow).toHaveBeenLastCalledWith(
        "window_hours=24&unchanged_min_passes=3&group_by=overlord_version",
        PIN
      )
    );
    // The 7d rows must not survive as the 24h answer: the new read failed
    // before any 24h answer, so it is not known.
    await screen.findByTestId("overlord-flow-unchanged-unknown");
    expect(screen.queryAllByTestId("overlord-flow-unchanged-row")).toHaveLength(
      0
    );
    expect(screen.getByTestId("overlord-flow-unknown")).toBeInTheDocument();
    expect(await strip()).toHaveTextContent("No connection to the server.");

    fetchFlow.mockResolvedValueOnce(NULL_FLOW);
    await userEvent.click(screen.getByTestId("overlord-flow-window-30d"));
    await waitFor(() =>
      expect(fetchFlow).toHaveBeenLastCalledWith(
        "window_hours=720&unchanged_min_passes=3&group_by=overlord_version",
        PIN
      )
    );
    // What renders for 30d is the 30d answer, in 30d words.
    expect(screen.getByTestId("overlord-flow-window-30d")).toHaveAttribute(
      "aria-pressed",
      "true"
    );
    await waitFor(() =>
      expect(screen.getByTestId("overlord-flow-ttc-median")).toHaveTextContent(
        "not known: none closed"
      )
    );
    expect(screen.queryByTestId("overlord-flow-unknown")).toBeNull();
    // NULL_FLOW's one runner ran 2 full passes: too few to see one.
    expect(
      screen.getByTestId("overlord-flow-unchanged-not-confirmed")
    ).toHaveTextContent("1 of 1 runner had fewer than 3 rounds");
    expect(screen.getByTestId("overlord-flow-histogram")).toHaveTextContent(
      "1 round in the last 30 days"
    );
    expect(await strip()).toHaveTextContent(
      "It is not known whether a session has stayed the same."
    );
  });

  it("keeps the last good numbers on a failed refresh, and says they are stale", async () => {
    fetchFlow.mockResolvedValueOnce(FULL_FLOW);
    render(<CoordOverlordFlowPage />);
    await screen.findAllByTestId("overlord-flow-unchanged-row");

    fetchFlow.mockRejectedValueOnce(
      rejection(503, { error: "db_unavailable" })
    );
    await userEvent.click(screen.getByTestId("overlord-flow-refresh"));
    const s = await strip();
    await waitFor(() =>
      expect(s).toHaveTextContent(
        "The last refresh failed: this is how it stood"
      )
    );
    expect(s).toHaveAttribute("data-health-level", "amber");
    expect(s).toHaveTextContent("Coord's database did not answer.");
    expect(screen.getAllByTestId("overlord-flow-unchanged-row")).toHaveLength(
      2
    );
    expect(screen.getByTestId("overlord-flow-ttc-median")).toHaveTextContent(
      "1 hour and 30 minutes"
    );
  });

  it("never turns a not-confirmed empty list into old good news on a failed refresh", async () => {
    // The last good read was empty but NOT confirmed (runners short).
    fetchFlow.mockResolvedValueOnce({
      ...FULL_FLOW,
      full_passes_by_runner: RUNNERS_TWO_SHORT,
      unchanged: [],
    });
    render(<CoordOverlordFlowPage />);
    await screen.findByTestId("overlord-flow-unchanged-not-confirmed");

    fetchFlow.mockRejectedValueOnce(
      rejection(503, { error: "db_unavailable" })
    );
    await userEvent.click(screen.getByTestId("overlord-flow-refresh"));
    const s = await strip();
    await waitFor(() => expect(s).toHaveTextContent("The last refresh failed"));
    const slot = screen.getByTestId("overlord-flow-unchanged-not-confirmed");
    expect(slot).toHaveTextContent("that does not mean that there is none");
    expect(slot).toHaveTextContent(
      "The last refresh failed, so this may no longer hold."
    );
    expect(
      screen.queryByTestId("overlord-flow-unchanged-stale-empty")
    ).toBeNull();
  });

  it("says a confirmed empty list is stale on a failed refresh", async () => {
    fetchFlow.mockResolvedValueOnce({
      ...FULL_FLOW,
      full_passes_by_runner: RUNNERS_ALL_COVERED,
      unchanged: [],
    });
    render(<CoordOverlordFlowPage />);
    await screen.findByTestId("overlord-flow-unchanged-empty");

    fetchFlow.mockRejectedValueOnce(
      rejection(503, { error: "db_unavailable" })
    );
    await userEvent.click(screen.getByTestId("overlord-flow-refresh"));
    expect(
      await screen.findByTestId("overlord-flow-unchanged-stale-empty")
    ).toHaveTextContent("The last refresh failed, so this may no longer hold.");
    expect(screen.queryByTestId("overlord-flow-unchanged-empty")).toBeNull();
  });

  it("shows no reason code and no word in capitals in any row, closed or opened", async () => {
    const rows = [
      ...WRITTEN_STATES.map((verdict, i) => ({
        verdict,
        reason_codes: WRITTEN_CODES.filter(
          (_code, n) => n % WRITTEN_STATES.length === i
        ),
      })),
      // What a later version of the scripts may write.
      { verdict: "PARKED", reason_codes: ["parked.by_hand"] },
    ].map((row, i) => ({
      ...row,
      key: `terminal:t${i}`,
      terminal_id: `t${i}`,
    }));
    const histogram = Object.fromEntries(rows.map((r) => [r.verdict, 1]));
    const [unchanged] = FULL_FLOW.unchanged;
    const [closed] = FULL_FLOW.time_to_close.sessions;
    const [pass] = PASS_LIST.passes;
    fetchFlow.mockResolvedValue({
      ...FULL_FLOW,
      unchanged: rows.map((row) => ({ ...unchanged, ...row })),
      verdict_series: [{ ...FULL_FLOW.verdict_series[0], histogram }],
      time_to_close: {
        ...FULL_FLOW.time_to_close,
        sessions: ["triage", "absent", "EVICTED"].map((closed_by, i) => ({
          ...closed,
          key: `terminal:t${i}`,
          closed_by,
        })),
      },
    });
    fetchPasses.mockResolvedValue({
      ...PASS_LIST,
      passes: [{ ...pass, verdict_histogram: histogram }],
    });
    const actions = [
      ["none", null],
      ["close", "done"],
      ["limit_handoff", "sent_unconfirmed"],
      ["name", "skipped"],
      ["nudge", "failed"],
      ["layout", "unknown"],
      ["MERGE", "HALF_DONE"],
    ];
    fetchPass.mockResolvedValue({
      ok: true,
      pass: {
        ...pass,
        skipped_steps: ["close", "limit", "name", "layout", "nudge", "DANCE"],
        rows: rows.map((row, i) => ({
          ...PASS_DETAIL.pass.rows[0],
          ...row,
          action: actions[i % actions.length]![0],
          action_outcome: actions[i % actions.length]![1],
        })),
      },
    });
    const { container } = render(<CoordOverlordFlowPage />);
    const expectPlainWords = () => {
      const seen = seenIn(container);
      expect(seen).toContain("in another state");
      expect(seen).not.toMatch(/\b[A-Z]{2,}\b/);
      expect(seen).not.toMatch(/[a-z]\.[a-z]|_/);
    };

    const { user } = await openPanel("overlord-flow-closed", /closed/i);
    await openPanel("overlord-flow-passes", /rounds/i);
    await screen.findByTestId("overlord-flow-pass");
    expectPlainWords();
    for (const [testId, many] of [
      ["overlord-flow-unchanged-row", rows.length],
      ["overlord-flow-closed-row", 3],
      ["overlord-flow-pass", 1],
    ] as const) {
      const list = screen.getAllByTestId(testId);
      expect(list).toHaveLength(many);
      for (const row of list) {
        await user.click(within(row).getByRole("button"));
        expectPlainWords();
      }
    }
    expect(await screen.findAllByTestId("overlord-flow-pass-row")).toHaveLength(
      rows.length
    );
    expectPlainWords();
  });

  it("shows a state and a code without words in the opened row, as they are", async () => {
    fetchFlow.mockResolvedValue({
      ...FULL_FLOW,
      unchanged: [
        {
          ...FULL_FLOW.unchanged[0],
          verdict: "PARKED",
          reason_codes: ["busy.tool_shell", "parked.by_hand"],
        },
      ],
    });
    render(<CoordOverlordFlowPage />);
    const row = await screen.findByTestId("overlord-flow-unchanged-row");
    expect(row).toHaveTextContent("in another state");
    expect(
      screen.getByTestId("overlord-flow-unchanged-reasons").textContent
    ).toBe("A command is running in it.");
    await userEvent.click(within(row).getByRole("button"));
    expect(row).toHaveTextContent("recorded as PARKED, parked.by_hand");
  });

  it("calls a session by its name, else by its title on the Activity page, else by its id", async () => {
    const [OWN, TITLED, NEITHER] = ["a", "b", "c"].map(
      (c) => `${c.repeat(8)}-4b5a-4978-8a9b-0c1d2e3f4a5b`
    ) as [string, string, string];
    fetchTitles.mockResolvedValue({
      items: Object.fromEntries(
        [OWN, TITLED].map((id) => [
          id,
          { id: "s", title: "replay the merge", headline: "unknown" },
        ])
      ),
      missing: [NEITHER],
    });
    fetchFlow.mockResolvedValue({
      ...FULL_FLOW,
      unchanged: [OWN, TITLED, NEITHER].map((id) => ({
        ...FULL_FLOW.unchanged[0],
        key: id,
        claude_session_id: id,
        session_name: id === OWN ? "fix the gate" : null,
      })),
      time_to_close: {
        ...FULL_FLOW.time_to_close,
        sessions: [{ ...FULL_FLOW.time_to_close.sessions[0], key: TITLED }],
      },
    });
    fetchPasses.mockResolvedValue(PASS_LIST);
    fetchPass.mockResolvedValue({
      ok: true,
      pass: {
        ...PASS_DETAIL.pass,
        rows: [
          {
            ...PASS_DETAIL.pass.rows[0],
            claude_session_id: TITLED,
            session_name: null,
          },
        ],
      },
    });
    render(<CoordOverlordFlowPage />);
    const rows = await screen.findAllByTestId("overlord-flow-unchanged-row");
    await waitFor(() => expect(rows[1]).toHaveTextContent("replay the merge"));
    expect(rows[0]).toHaveTextContent("fix the gate");
    expect(rows[2]).toHaveTextContent("Session cccccccc");

    const { user } = await openPanel("overlord-flow-closed", /closed/i);
    await waitFor(() =>
      expect(screen.getByTestId("overlord-flow-closed-row")).toHaveTextContent(
        "replay the merge"
      )
    );
    await openPanel("overlord-flow-passes", /rounds/i);
    const [pass] = await screen.findAllByTestId("overlord-flow-pass");
    await user.click(within(pass!).getByRole("button"));
    expect(
      await screen.findByRole("link", { name: "replay the merge" })
    ).toHaveAttribute("href", `/sessions/${TITLED}`);
    // Every panel asks in the project of the page.
    for (const [, options] of fetchTitles.mock.calls) {
      expect(options).toMatchObject(pinned(PIN));
    }
  });

  it("names a session by its id when the titles cannot be read", async () => {
    fetchTitles.mockRejectedValue(rejection(503, { error: "db_unavailable" }));
    fetchFlow.mockResolvedValue({
      ...FULL_FLOW,
      unchanged: [{ ...FULL_FLOW.unchanged[0], session_name: null }],
    });
    render(<CoordOverlordFlowPage />);
    const row = await screen.findByTestId("overlord-flow-unchanged-row");
    await waitFor(() => expect(fetchTitles).toHaveBeenCalled());
    expect(row).toHaveTextContent("Session 6f1c2d3e");
  });

  describe("what the first read left unread", () => {
    it("traces the time-to-close tile to its sessions, newest close first", async () => {
      fetchFlow.mockResolvedValue(FULL_FLOW);
      render(<CoordOverlordFlowPage />);
      await waitFor(() =>
        expect(
          screen.getByTestId("overlord-flow-closed-summary")
        ).toHaveTextContent("4 in the last 7 days")
      );
      const { user } = await openPanel(
        "overlord-flow-closed",
        /closed sessions/i
      );
      const rows = screen.getAllByTestId("overlord-flow-closed-row");
      expect(rows[0]).toHaveTextContent("Tab term-3");
      expect(rows[0]).toHaveTextContent("30 minutes");
      await user.click(within(rows[0]).getByRole("button"));
      expect(
        screen.getByTestId("overlord-flow-closed-no-session")
      ).toBeInTheDocument();
      await user.click(within(rows[1]).getByRole("button"));
      expect(screen.getByTestId("overlord-flow-closed-open")).toHaveAttribute(
        "href",
        `/sessions/${SESSION_ID}`
      );
      expect(
        screen.getByTestId("overlord-flow-closed-later-stop")
      ).toHaveTextContent("it may not have stood still all this time");
      expect(
        screen.getByTestId("overlord-flow-closed-caption")
      ).toHaveTextContent("the first stop that a round saw in the last 7 days");
    });

    it("says a cut closed list is cut, and how many the tile counted", async () => {
      fetchFlow.mockResolvedValue({
        ...FULL_FLOW,
        time_to_close: {
          ...FULL_FLOW.time_to_close,
          count: 10,
          sessions_truncated: true,
        },
      });
      render(<CoordOverlordFlowPage />);
      await waitFor(() =>
        expect(
          screen.getByTestId("overlord-flow-closed-summary")
        ).toHaveTextContent("at least 4 in")
      );
      await openPanel("overlord-flow-closed", /closed sessions/i);
      expect(screen.getByTestId("overlord-flow-closed-cut")).toHaveTextContent(
        "Only the 4 of 10 that stopped last are listed."
      );
    });

    it("renders an unreadable closed list as unknown, not empty", async () => {
      fetchFlow.mockResolvedValue({
        ...FULL_FLOW,
        time_to_close: { ...FULL_FLOW.time_to_close, sessions: [{}] },
      });
      render(<CoordOverlordFlowPage />);
      await waitFor(() =>
        expect(
          screen.getByTestId("overlord-flow-closed-summary")
        ).toHaveTextContent("not known")
      );
      await openPanel("overlord-flow-closed", /closed sessions/i);
      expect(
        screen.getByTestId("overlord-flow-closed-unknown")
      ).toBeInTheDocument();
    });

    it("compares the numbers per overlord version from the one payload", async () => {
      fetchFlow.mockResolvedValue(FULL_FLOW);
      render(<CoordOverlordFlowPage />);
      const rows = await screen.findAllByTestId("overlord-flow-versions-row");
      expect(rows).toHaveLength(2);
      expect(rows[0]).toHaveTextContent("9f86d08188");
      expect(rows[0]).toHaveTextContent("the oldest here");
      expect(rows[1].textContent).toMatch(/^not knownnot known/);
      expect(rows[1]).toHaveTextContent("1 hour and 30 minutes");
      expect(fetchFlow).toHaveBeenCalledTimes(1);
    });

    it("renders absent groups as unknown, not as no versions", async () => {
      fetchFlow.mockResolvedValue({ ...FULL_FLOW, groups: null });
      render(<CoordOverlordFlowPage />);
      expect(
        await screen.findByTestId("overlord-flow-versions-unknown")
      ).toBeInTheDocument();
    });

    it("says that no message was sent only when none was", async () => {
      fetchFlow.mockResolvedValue({
        ...NULL_FLOW,
        nudge: { ...NULL_FLOW.nudge, nudged: 3, unmeasured_progress: 3 },
      });
      render(<CoordOverlordFlowPage />);
      const rate = await screen.findByTestId(
        "overlord-flow-nudge-progress-rate"
      );
      await waitFor(() =>
        expect(rate).toHaveTextContent("not known: no later round measured it")
      );
    });

    it("says reading, not unreadable, while the first read is in flight", async () => {
      fetchFlow.mockReturnValue(new Promise(() => {}));
      render(<CoordOverlordFlowPage />);
      expect(
        await screen.findByTestId("overlord-flow-versions-reading")
      ).toBeInTheDocument();
      expect(
        screen.queryByTestId("overlord-flow-versions-unknown")
      ).not.toBeInTheDocument();
      expect(
        screen.getByTestId("overlord-flow-histogram-reading")
      ).toBeInTheDocument();
      expect(
        screen.getByTestId("overlord-flow-closed-summary")
      ).toHaveTextContent("reading…");
      expect(screen.getByTestId("overlord-flow-ttc-median").textContent).toBe(
        "half of them within–"
      );
    });

    it("says unreadable once a first read has failed", async () => {
      fetchFlow.mockRejectedValue(rejection(503, { error: "db_unavailable" }));
      render(<CoordOverlordFlowPage />);
      expect(
        await screen.findByTestId("overlord-flow-versions-unknown")
      ).toBeInTheDocument();
    });

    it("carries a capped read's caveat into every list derived from it", async () => {
      fetchFlow.mockResolvedValue({ ...FULL_FLOW, truncated: true });
      render(<CoordOverlordFlowPage />);
      expect(
        await screen.findByTestId("overlord-flow-versions-capped")
      ).toHaveTextContent("There were too many rounds to read them all.");
      expect(
        screen.getByTestId("overlord-flow-histogram-caption")
      ).toHaveTextContent("There were too many rounds to read them all.");
      await openPanel("overlord-flow-closed", /closed sessions/i);
      expect(
        screen.getByTestId("overlord-flow-closed-capped")
      ).toBeInTheDocument();
    });

    it("marks a version's cut unchanged count as a floor", async () => {
      fetchFlow.mockResolvedValue({
        ...FULL_FLOW,
        groups: [{ ...FULL_FLOW.groups[1], unchanged_truncated: true }],
      });
      render(<CoordOverlordFlowPage />);
      const [row] = await screen.findAllByTestId("overlord-flow-versions-row");
      expect(row).toHaveTextContent("at least 1");
    });

    it("shows a cut version count with no rows as not known, not as at least 0", async () => {
      fetchFlow.mockResolvedValue({
        ...FULL_FLOW,
        groups: [
          { ...FULL_FLOW.groups[1], unchanged: [], unchanged_truncated: true },
        ],
      });
      render(<CoordOverlordFlowPage />);
      const [row] = await screen.findAllByTestId("overlord-flow-versions-row");
      expect(Array.from(row.children).at(-2)?.textContent).toBe("not known");
    });

    it("does not read a version too short to show one as zero unchanged", async () => {
      fetchFlow.mockResolvedValue(FULL_FLOW);
      render(<CoordOverlordFlowPage />);
      const [short, long] = await screen.findAllByTestId(
        "overlord-flow-versions-row"
      );
      const cells = (row: HTMLElement) =>
        Array.from(row.children).map((c) => c.textContent);
      // census 1, threshold 3: `unchanged` is the second-last column.
      expect(cells(short).at(-2)).toBe("not known");
      expect(cells(long).at(-2)).toBe("1");
    });

    it("keeps a version's zero unknown when its census count did not arrive", async () => {
      const { census_passes_considered: _gone, ...group } = FULL_FLOW.groups[0];
      fetchFlow.mockResolvedValue({ ...FULL_FLOW, groups: [group] });
      render(<CoordOverlordFlowPage />);
      const [row] = await screen.findAllByTestId("overlord-flow-versions-row");
      expect(Array.from(row.children).at(-2)?.textContent).toBe("not known");
    });

    it("marks the closed count a floor when coord did not say the list is whole", async () => {
      const { sessions_truncated: _gone, ...ttc } = FULL_FLOW.time_to_close;
      fetchFlow.mockResolvedValue({ ...FULL_FLOW, time_to_close: ttc });
      render(<CoordOverlordFlowPage />);
      await waitFor(() =>
        expect(
          screen.getByTestId("overlord-flow-closed-summary")
        ).toHaveTextContent("at least 4 in")
      );
    });

    it("says it does not know whether an unchanged list with rows was cut", async () => {
      const body = { ...FULL_FLOW } as Record<string, unknown>;
      delete body.unchanged_truncated;
      fetchFlow.mockResolvedValue(body);
      render(<CoordOverlordFlowPage />);
      expect(
        await screen.findByTestId("overlord-flow-unchanged-cut-unknown")
      ).toBeInTheDocument();
    });

    it("does not call an unreadable list cut down to zero", async () => {
      fetchFlow.mockResolvedValue({
        ...FULL_FLOW,
        unchanged: [{}],
        unchanged_truncated: true,
      });
      render(<CoordOverlordFlowPage />);
      expect(
        await screen.findByTestId("overlord-flow-unchanged-absent")
      ).toBeInTheDocument();
      expect(
        screen.queryByTestId("overlord-flow-unchanged-cut")
      ).not.toBeInTheDocument();
    });

    it("says a cut unchanged list is cut", async () => {
      fetchFlow.mockResolvedValue({ ...FULL_FLOW, unchanged_truncated: true });
      render(<CoordOverlordFlowPage />);
      expect(
        await screen.findByTestId("overlord-flow-unchanged-cut")
      ).toHaveTextContent("These 2 have stayed the same longest.");
    });

    it("says a cut verdict series is cut", async () => {
      fetchFlow.mockResolvedValue({
        ...FULL_FLOW,
        verdict_series_truncated: true,
      });
      render(<CoordOverlordFlowPage />);
      await waitFor(() =>
        expect(
          screen.getByTestId("overlord-flow-histogram-caption")
        ).toHaveTextContent("Only the newest 3 rounds are drawn.")
      );
    });

    it("reads passes only on opening, then a pass's rows on opening it", async () => {
      fetchFlow.mockResolvedValue(FULL_FLOW);
      fetchPasses.mockResolvedValue(PASS_LIST);
      fetchPass.mockResolvedValue(PASS_DETAIL);
      render(<CoordOverlordFlowPage />);
      await screen.findAllByTestId("overlord-flow-versions-row");
      expect(fetchPasses).not.toHaveBeenCalled();

      const { user } = await openPanel("overlord-flow-passes", /rounds/i);
      await waitFor(() => expect(fetchPasses).toHaveBeenCalledTimes(1));
      expect(fetchPasses.mock.calls[0][1]).toEqual(PIN);
      expect(fetchPasses.mock.calls[0][0]).toMatch(/^since=.*&limit=200$/);
      const passes = await screen.findAllByTestId("overlord-flow-pass");
      expect(passes).toHaveLength(2);
      expect(passes[0]).toHaveTextContent("3 tabs");
      expect(fetchPass).not.toHaveBeenCalled();

      await user.click(within(passes[0]).getByRole("button"));
      await waitFor(() => expect(fetchPass).toHaveBeenCalledWith("p-new", PIN));
      const rows = await screen.findAllByTestId("overlord-flow-pass-row");
      // The tabs that the round could not read lead.
      expect(rows[0]).toHaveTextContent("could not be read");
      expect(rows[0]).toHaveTextContent("Tab term-2");
      const busy = rows.find((r) => r.textContent?.includes("working"));
      expect(within(busy as HTMLElement).getByRole("link")).toHaveAttribute(
        "href",
        `/sessions/${SESSION_ID}`
      );
      // The round's own notes stand behind a control of their own.
      expect(within(busy as HTMLElement).getByRole("group")).toHaveTextContent(
        "as recordedinput prompt not found on screen"
      );
      const nudged = rows.find((r) => r.textContent?.includes("stuck one"));
      expect(nudged).toHaveTextContent("send a message: sent, not confirmed");
    });

    it("renders a failed list of rounds as not known, and leaves the strip alone", async () => {
      fetchFlow.mockResolvedValue(FULL_FLOW);
      fetchPasses.mockRejectedValue(
        rejection(503, { error: "db_unavailable" })
      );
      render(<CoordOverlordFlowPage />);
      const s = await strip();
      await waitFor(() =>
        expect(s).toHaveTextContent("2 sessions have stayed the same")
      );
      await openPanel("overlord-flow-passes", /rounds/i);
      expect(
        await screen.findByTestId("overlord-flow-passes-unknown")
      ).toHaveTextContent(
        "Not known: the rounds could not be read. Coord's database did not answer."
      );
      expect(s).toHaveTextContent("2 sessions have stayed the same");
    });

    it("keeps the last good pass list on a failed refresh, and says so", async () => {
      fetchFlow.mockResolvedValue(FULL_FLOW);
      fetchPasses.mockResolvedValueOnce(PASS_LIST);
      fetchPasses.mockRejectedValueOnce(
        rejection(503, { error: "db_unavailable" })
      );
      render(<CoordOverlordFlowPage />);
      const { user } = await openPanel("overlord-flow-passes", /rounds/i);
      await screen.findAllByTestId("overlord-flow-pass");
      await user.click(screen.getByTestId("overlord-flow-refresh"));
      expect(
        await screen.findByTestId("overlord-flow-passes-stale")
      ).toHaveTextContent("The last refresh failed");
      expect(screen.getAllByTestId("overlord-flow-pass")).toHaveLength(2);
    });

    it("drops a pass list from the old window when it lands late", async () => {
      fetchFlow.mockResolvedValue(FULL_FLOW);
      let landOld: (v: unknown) => void = () => {};
      fetchPasses.mockReturnValueOnce(
        new Promise((resolve) => {
          landOld = resolve;
        })
      );
      fetchPasses.mockResolvedValueOnce({
        ...PASS_LIST,
        passes: [PASS_LIST.passes[1]],
        total_matching: 1,
      });
      render(<CoordOverlordFlowPage />);
      const { user } = await openPanel("overlord-flow-passes", /rounds/i);
      await waitFor(() => expect(fetchPasses).toHaveBeenCalledTimes(1));
      await user.click(screen.getByTestId("overlord-flow-window-24h"));
      await waitFor(() =>
        expect(screen.getAllByTestId("overlord-flow-pass")).toHaveLength(1)
      );
      landOld(PASS_LIST);
      await new Promise((r) => setTimeout(r, 0));
      expect(screen.getAllByTestId("overlord-flow-pass")).toHaveLength(1);
    });

    it("drops a pass's rows when they land after it was closed", async () => {
      fetchFlow.mockResolvedValue(FULL_FLOW);
      fetchPasses.mockResolvedValue(PASS_LIST);
      let land: (v: unknown) => void = () => {};
      fetchPass.mockReturnValueOnce(
        new Promise((resolve) => {
          land = resolve;
        })
      );
      fetchPass.mockReturnValueOnce(new Promise(() => {}));
      render(<CoordOverlordFlowPage />);
      const { user } = await openPanel("overlord-flow-passes", /rounds/i);
      const [first] = await screen.findAllByTestId("overlord-flow-pass");
      const toggle = within(first).getAllByRole("button")[0];
      await user.click(toggle);
      await waitFor(() => expect(fetchPass).toHaveBeenCalledTimes(1));
      await user.click(toggle);
      await user.click(toggle);
      await waitFor(() => expect(fetchPass).toHaveBeenCalledTimes(2));
      land(PASS_DETAIL);
      await new Promise((r) => setTimeout(r, 0));
      expect(
        screen.queryByTestId("overlord-flow-pass-row")
      ).not.toBeInTheDocument();
      expect(
        screen.getByTestId("overlord-flow-pass-reading")
      ).toBeInTheDocument();
    });

    it("keeps the newer pass list when an older refresh lands after it", async () => {
      fetchFlow.mockResolvedValue(FULL_FLOW);
      let landOlder: (v: unknown) => void = () => {};
      fetchPasses.mockReturnValueOnce(
        new Promise((resolve) => {
          landOlder = resolve;
        })
      );
      fetchPasses.mockResolvedValueOnce(PASS_LIST);
      render(<CoordOverlordFlowPage />);
      const { user } = await openPanel("overlord-flow-passes", /rounds/i);
      await waitFor(() => expect(fetchPasses).toHaveBeenCalledTimes(1));
      await user.click(screen.getByTestId("overlord-flow-refresh"));
      await waitFor(() =>
        expect(screen.getAllByTestId("overlord-flow-pass")).toHaveLength(2)
      );
      landOlder({ ...PASS_LIST, passes: [PASS_LIST.passes[1]] });
      await new Promise((r) => setTimeout(r, 0));
      expect(screen.getAllByTestId("overlord-flow-pass")).toHaveLength(2);
    });

    it("keeps an open pass's newer rows when an older refresh lands after them", async () => {
      fetchFlow.mockResolvedValue(FULL_FLOW);
      fetchPasses.mockResolvedValue(PASS_LIST);
      let landOlder: (v: unknown) => void = () => {};
      fetchPass.mockReturnValueOnce(
        new Promise((resolve) => {
          landOlder = resolve;
        })
      );
      fetchPass.mockResolvedValueOnce(PASS_DETAIL);
      render(<CoordOverlordFlowPage />);
      const { user } = await openPanel("overlord-flow-passes", /rounds/i);
      const [first] = await screen.findAllByTestId("overlord-flow-pass");
      await user.click(within(first).getAllByRole("button")[0]);
      await waitFor(() => expect(fetchPass).toHaveBeenCalledTimes(1));
      await user.click(screen.getByTestId("overlord-flow-refresh"));
      expect(
        await screen.findAllByTestId("overlord-flow-pass-row")
      ).toHaveLength(3);
      landOlder({
        ok: true,
        pass: { ...PASS_DETAIL.pass, rows: PASS_DETAIL.pass.rows.slice(0, 1) },
      });
      await new Promise((r) => setTimeout(r, 0));
      expect(screen.getAllByTestId("overlord-flow-pass-row")).toHaveLength(3);
    });

    it("lets a refresh recover an open pass that failed to read", async () => {
      fetchFlow.mockResolvedValue(FULL_FLOW);
      fetchPasses.mockResolvedValue(PASS_LIST);
      fetchPass.mockRejectedValueOnce(
        rejection(503, { error: "db_unavailable" })
      );
      fetchPass.mockResolvedValueOnce(PASS_DETAIL);
      render(<CoordOverlordFlowPage />);
      const { user } = await openPanel("overlord-flow-passes", /rounds/i);
      const [first] = await screen.findAllByTestId("overlord-flow-pass");
      await user.click(within(first).getAllByRole("button")[0]);
      await screen.findByTestId("overlord-flow-pass-unknown");
      await user.click(screen.getByTestId("overlord-flow-refresh"));
      expect(
        await screen.findAllByTestId("overlord-flow-pass-row")
      ).toHaveLength(3);
      expect(
        screen.queryByTestId("overlord-flow-pass-unknown")
      ).not.toBeInTheDocument();
    });

    it("keeps an open pass's last good rows on a failed refresh, and says so", async () => {
      fetchFlow.mockResolvedValue(FULL_FLOW);
      fetchPasses.mockResolvedValue(PASS_LIST);
      fetchPass.mockResolvedValueOnce(PASS_DETAIL);
      fetchPass.mockRejectedValueOnce(
        rejection(503, { error: "db_unavailable" })
      );
      render(<CoordOverlordFlowPage />);
      const { user } = await openPanel("overlord-flow-passes", /rounds/i);
      const [first] = await screen.findAllByTestId("overlord-flow-pass");
      await user.click(within(first).getAllByRole("button")[0]);
      await screen.findAllByTestId("overlord-flow-pass-row");
      await user.click(screen.getByTestId("overlord-flow-refresh"));
      expect(
        await screen.findByTestId("overlord-flow-pass-stale")
      ).toHaveTextContent("The last refresh failed");
      expect(screen.getAllByTestId("overlord-flow-pass-row")).toHaveLength(3);
    });

    it("renders a failed read of one round as not known, not as no tabs", async () => {
      fetchFlow.mockResolvedValue(FULL_FLOW);
      fetchPasses.mockResolvedValue(PASS_LIST);
      fetchPass.mockRejectedValue(rejection(404, { error: "pass_not_found" }));
      render(<CoordOverlordFlowPage />);
      const { user } = await openPanel("overlord-flow-passes", /rounds/i);
      const passes = await screen.findAllByTestId("overlord-flow-pass");
      await user.click(within(passes[0]).getByRole("button"));
      expect(
        await screen.findByTestId("overlord-flow-pass-unknown")
      ).toHaveTextContent(
        "Not known: the tabs of this round could not be read. Coord does not hold this round any more."
      );
    });
  });
});
