/**
 * `overview-kpi` on the Summary (plan
 * `2026-09-19-project-overview-for-business-leaders` Phase 9; plan
 * `2026-11-07-interactive-stakeholder-reports-in-the-project-overview` D3):
 * one headline figure, read the way the page that owns it reads it — the
 * Timeline's schedule through `useSchedule`, the work counts through the
 * Summary's own loader — with its source and as-of, and "not measured —
 * <reason>" for a figure that cannot be produced.
 */

import {
  act,
  render,
  screen,
  waitFor,
} from "@/components/overview/__fixtures__/renderInTeamView";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  project: { id: "p1" },
  fetchSchedule: vi.fn(),
  fetchChangeLog: vi.fn(async () => ({ entries: [], truncated: false })),
  fetchProjectState: vi.fn(),
}));
vi.mock("@/app/(app)/overview/_hooks/useOverviewProject", () => ({
  useOverviewProject: () => ({
    projectId: mocks.project.id,
    hold: false,
    tenantsError: null,
    viewerId: "u1",
  }),
}));
vi.mock("@/components/overview/editing/api", async (original) => ({
  ...(await original<object>()),
  fetchChangeLog: mocks.fetchChangeLog,
}));
vi.mock("@/app/(app)/overview/_lib/schedule-api", async (original) => ({
  ...(await original<object>()),
  fetchSchedule: mocks.fetchSchedule,
}));
vi.mock("@/lib/api/operations/projectState", async (original) => ({
  ...(await original<object>()),
  fetchProjectState: mocks.fetchProjectState,
}));
vi.mock("@/components/overview/editing/permissions", () => ({
  useResourceDescriptor: () => null,
}));

import { known, unknown } from "@/app/(app)/overview/_lib/schedule-fixtures";
import { SCHEDULE_POLL_MS } from "@/app/(app)/overview/_lib/schedule-api";
import type {
  ForecastValue,
  GateView,
  PhaseView,
} from "@/app/(app)/overview/_lib/schedule-api";
import { InIntentSection, fence } from "./__fixtures__/render";
import { FORECAST_VALUE, GATES, knownSchedule } from "./__fixtures__/schedule";

function kpi(figure: string) {
  return document.querySelector(
    `[data-ui-bridge-id="overview.block.kpi.${figure}"]`
  ) as HTMLElement | null;
}

async function value(figure: string) {
  // `?? null`: before the block has loaded there is no figure at all, and
  // `undefined` would pass a `not.toBeNull()`.
  await waitFor(() =>
    expect(
      kpi(figure)?.querySelector(
        `[data-ui-bridge-id="overview.block.kpi.${figure}.value"]`
      ) ?? null
    ).not.toBeNull()
  );
  return kpi(figure)!.querySelector(
    `[data-ui-bridge-id="overview.block.kpi.${figure}.value"]`
  )!;
}

const STATE = {
  schema: 1,
  generated_at: "2026-11-08T09:00:00Z",
  on_track: {
    state: "read",
    totals: {
      row_count: 16,
      classes: {
        shipped: 4,
        in_flight: 2,
        stalled: 1,
        blocked_on_dependency: 0,
        waiting_on_gate: 1,
        not_started: 3,
        closed_other: 5,
        off_vocabulary: 0,
        unset: 0,
      },
    },
  },
};

const SOURCE = /^source: the project record, as the Timeline shows it · as of /;
const NO_DATES =
  "not measured — the phases have no planned dates to forecast from";

function both(a: string, b: string): string {
  return [fence(`overview-kpi ${a}`), "", fence(`overview-kpi ${b}`)].join(
    "\n"
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.project.id = "p1";
  mocks.fetchSchedule.mockResolvedValue(knownSchedule());
  mocks.fetchProjectState.mockResolvedValue(STATE);
});

describe("overview-kpi — the Timeline's figures", () => {
  it("reads Phase 9's shorthand and shows the forecast finish with its source and as-of", async () => {
    render(<InIntentSection body={fence("overview-kpi forecast-finish")} />);
    expect((await value("forecast-finish")).textContent).toBe("12 Feb 2027");
    const block = kpi("forecast-finish")!;
    expect(block.textContent).toMatch(/^Expected to finish/);
    expect(block.querySelector("[data-provenance]")?.textContent).toMatch(
      SOURCE
    );
    expect(mocks.fetchSchedule).toHaveBeenCalled();
  });

  it("words a slip — never a bare signed number", async () => {
    render(<InIntentSection body={fence("overview-kpi", "figure: slip")} />);
    expect((await value("slip")).textContent).toBe("3 weeks late");
  });

  it("says where the project is now, and its next gate", async () => {
    render(<InIntentSection body={both("current-phase", "next-gate")} />);
    expect((await value("current-phase")).textContent).toBe("F2 First release");
    expect(kpi("current-phase")!.textContent).toMatch(
      /1 of 3 phases have no confirmed state yet\./
    );
    expect((await value("next-gate")).textContent).toBe("Release readiness");
  });

  it("says every gate is decided only when the record holds gates and none is pending", async () => {
    mocks.fetchSchedule.mockResolvedValue(
      knownSchedule({
        gates: {
          ...knownSchedule().gates,
          items: known<GateView[]>([GATES[0]!]),
        },
      })
    );
    render(<InIntentSection body={fence("overview-kpi next-gate")} />);
    expect((await value("next-gate")).textContent).toBe("All gates decided");
  });

  it.each([
    ["the gates it read are all decided", [GATES[0]!]],
    ["it read none", []],
  ])(
    "claims nothing about gates when some were not read and %s",
    async (_case, items) => {
      const { gates } = knownSchedule();
      mocks.fetchSchedule.mockResolvedValue(
        knownSchedule({
          gates: {
            ...gates,
            items: known<GateView[]>(items),
            read: { read: 12, total: null, truncated: true },
          },
        })
      );
      render(<InIntentSection body={fence("overview-kpi next-gate")} />);
      expect((await value("next-gate")).textContent).toBe(
        "not measured — some of the project's gates were not read"
      );
    }
  );

  it("says 'not measured' with the reason when the forecast is unknown — never 0 or a blank", async () => {
    mocks.fetchSchedule.mockResolvedValue(
      knownSchedule({ forecast: unknown("phase_dates_missing") })
    );
    render(<InIntentSection body={both("forecast-finish", "slip")} />);
    for (const figure of ["forecast-finish", "slip"]) {
      const shown = await value(figure);
      expect(shown.textContent).toBe(NO_DATES);
      expect(shown.textContent).not.toMatch(/\b0\b/);
    }
  });

  it("says 'not measured' when a known forecast carries no slip or finish", async () => {
    mocks.fetchSchedule.mockResolvedValue(
      knownSchedule({
        forecast: known<ForecastValue>({
          ...FORECAST_VALUE,
          slip_days: null,
          forecast_finish: null,
        }),
      })
    );
    render(<InIntentSection body={both("forecast-finish", "slip")} />);
    expect((await value("forecast-finish")).textContent).toBe(
      "not measured — the forecast gives no finish date"
    );
    expect((await value("slip")).textContent).toBe(
      "not measured — the forecast gives no slip yet"
    );
  });

  it("says 'not measured' for phases and gates the record does not hold, with the reason", async () => {
    mocks.fetchSchedule.mockResolvedValue(
      knownSchedule({
        phases: unknown<PhaseView[]>("no_programme"),
        gates: { ...knownSchedule().gates, items: known<GateView[]>([]) },
      })
    );
    render(<InIntentSection body={both("current-phase", "next-gate")} />);
    expect((await value("current-phase")).textContent).toBe(
      "not measured — no delivery programme is recorded for this project"
    );
    expect((await value("next-gate")).textContent).toBe(
      "not measured — no decision gates are recorded for this project"
    );
  });

  it("shows loading while the schedule is read — not a figure, not a failure", async () => {
    mocks.fetchSchedule.mockImplementation(() => new Promise(() => {}));
    render(<InIntentSection body={fence("overview-kpi slip")} />);
    await waitFor(() => expect(kpi("slip")).not.toBeNull());
    expect(kpi("slip")!.textContent).not.toMatch(/not measured/);
    expect(kpi("slip")!.textContent).not.toMatch(/can't be read/);
    expect(
      kpi("slip")!.querySelector('[data-ui-bridge-id$=".value"]')
    ).toBeNull();
  });

  it("says the figure can't be read when the schedule read fails — not 'not measured'", async () => {
    mocks.fetchSchedule.mockRejectedValue(
      new Error("GET /api/v1/overview/schedule failed: 503 - down")
    );
    render(<InIntentSection body={fence("overview-kpi slip")} />);
    expect(
      await screen.findByText("This figure can't be read right now.")
    ).toBeTruthy();
    expect(kpi("slip")!.textContent).not.toMatch(/not measured/);
  });
});

describe("overview-kpi — a schedule whose refresh failed", () => {
  afterEach(() => vi.useRealTimers());

  it("keeps the last figure and says the latest update can't be read", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    render(<InIntentSection body={fence("overview-kpi slip")} />);
    await value("slip");
    expect(kpi("slip")!.textContent).not.toMatch(/latest update/);
    mocks.fetchSchedule.mockRejectedValue(
      new Error("GET /api/v1/overview/schedule failed: 503 - down")
    );
    await act(() => vi.advanceTimersByTimeAsync(SCHEDULE_POLL_MS + 1000));
    await waitFor(() =>
      expect(kpi("slip")!.textContent).toMatch(
        /The latest update of the schedule can.t be read right now/
      )
    );
    expect((await value("slip")).textContent).toBe("3 weeks late");
  });
});

describe("overview-kpi — the work counts", () => {
  it("counts the work in the Summary's buckets and words, with coord as its source", async () => {
    render(
      <InIntentSection
        body={[
          fence("overview-kpi work-done"),
          fence("overview-kpi work-in-progress"),
          fence("overview-kpi work-planned"),
        ].join("\n\n")}
      />
    );
    expect((await value("work-done")).textContent).toBe("4");
    expect((await value("work-in-progress")).textContent).toBe("3");
    expect((await value("work-planned")).textContent).toBe("3");
    expect(kpi("work-done")!.textContent).toMatch(/^Done/);
    expect(kpi("work-in-progress")!.textContent).toMatch(/^In progress/);
    expect(kpi("work-planned")!.textContent).toMatch(/^Planned/);
    // Closed work counts toward nothing, exactly as on the Summary.
    expect(kpi("work-done")!.textContent).toMatch(
      /of 11 pieces of work counted/
    );
    expect(
      kpi("work-done")!.querySelector("[data-provenance]")?.textContent
    ).toMatch(/^source: coord's count of the project's work · as of /);
  });

  it("shares one read per request across the document's blocks", async () => {
    // Three work figures and two schedule figures: coord's project state is
    // read once and the schedule once — not once per block.
    render(
      <InIntentSection
        body={[
          fence("overview-kpi work-done"),
          fence("overview-kpi work-in-progress"),
          fence("overview-kpi work-planned"),
          fence("overview-kpi forecast-finish"),
          fence("overview-kpi slip"),
        ].join("\n\n")}
      />
    );
    expect((await value("work-done")).textContent).toBe("4");
    expect((await value("work-in-progress")).textContent).toBe("3");
    expect((await value("work-planned")).textContent).toBe("3");
    expect((await value("forecast-finish")).textContent).toBe("12 Feb 2027");
    expect((await value("slip")).textContent).toBe("3 weeks late");
    expect(mocks.fetchProjectState).toHaveBeenCalledTimes(1);
    expect(mocks.fetchSchedule).toHaveBeenCalledTimes(1);
  });

  it("reads afresh when the reader comes back to a project", async () => {
    const body = fence("overview-kpi work-done");
    const { rerender } = render(<InIntentSection body={body} />);
    await value("work-done");
    for (const [id, reads] of [
      ["p2", 2],
      ["p1", 3],
    ] as const) {
      mocks.project.id = id;
      rerender(<InIntentSection body={`${body}\n`} />);
      rerender(<InIntentSection body={body} />);
      await waitFor(() =>
        expect(mocks.fetchProjectState).toHaveBeenCalledTimes(reads)
      );
    }
  });

  it("says 'not measured' when the count could not be read — never zeros", async () => {
    mocks.fetchProjectState.mockResolvedValue({
      schema: 1,
      on_track: { state: "unknown" },
    });
    render(<InIntentSection body={fence("overview-kpi work-done")} />);
    expect((await value("work-done")).textContent).toBe(
      "not measured — the count could not be read"
    );
  });
});
