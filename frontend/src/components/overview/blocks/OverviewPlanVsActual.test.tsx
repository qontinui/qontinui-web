/**
 * `overview-plan-vs-actual` on the Summary (plan
 * `2026-09-19-project-overview-for-business-leaders` Phase 9; plan
 * `2026-11-07-interactive-stakeholder-reports-in-the-project-overview` D3):
 * each phase's planned end against what happened, from the Timeline's own
 * schedule read; the slip in words — never a bare negative number — and "not
 * measured — <reason>" wherever coord could not give a figure.
 */

import {
  render,
  screen,
  waitFor,
} from "@/components/overview/__fixtures__/renderInTeamView";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  fetchSchedule: vi.fn(),
  fetchChangeLog: vi.fn(async () => ({ entries: [], truncated: false })),
}));
vi.mock("@/app/(app)/overview/_hooks/useOverviewProject", () => ({
  useOverviewProject: () => ({
    projectId: "p1",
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
vi.mock("@/components/overview/editing/permissions", () => ({
  useResourceDescriptor: () => null,
}));

import { known, unknown } from "@/app/(app)/overview/_lib/schedule-fixtures";
import type {
  ForecastValue,
  PhaseView,
} from "@/app/(app)/overview/_lib/schedule-api";
import { InIntentSection, fence } from "./__fixtures__/render";
import { FORECAST_VALUE, knownSchedule } from "./__fixtures__/schedule";

const ID = "overview.block.plan-vs-actual";
const bridge = (id: string) =>
  document.querySelector(`[data-ui-bridge-id="${id}"]`) as HTMLElement | null;
const cell = (code: string, part: string) =>
  bridge(`${ID}.phase.${code}.${part}`)?.textContent;
const block = () =>
  document.querySelector('[data-overview-block="overview-plan-vs-actual"]')!;

async function shown() {
  render(<InIntentSection body={fence("overview-plan-vs-actual")} />);
  await waitFor(() => expect(bridge(`${ID}.phase.F3`)).not.toBeNull());
}

function withSlip(slip_days: number | null) {
  mocks.fetchSchedule.mockResolvedValue(
    knownSchedule({
      forecast: known<ForecastValue>({ ...FORECAST_VALUE, slip_days }),
    })
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.fetchSchedule.mockResolvedValue(knownSchedule());
});

describe("overview-plan-vs-actual", () => {
  it("sets each phase's planned end against what happened, in words, with provenance", async () => {
    await shown();
    expect(cell("F1", "state")).toBe("Done");
    expect(cell("F1", "planned-end")).toBe("13 Nov 2026");
    expect(cell("F1", "actual")).toBe("Ran 19 Oct 2026 – 13 Nov 2026");
    expect(cell("F2", "state")).toBe("In progress");
    expect(cell("F2", "planned-end")).toBe("18 Dec 2026");
    expect(cell("F2", "actual")).toBe("Started 16 Nov 2026, still running");
    expect(cell("F3", "state")).toBe("Not confirmed");
    expect(bridge(`${ID}.slip`)?.textContent).toBe(
      "Against plan: 3 weeks late"
    );
    expect(block().querySelector("[data-provenance]")?.textContent).toMatch(
      /^source: the project record, as the Timeline shows it · as of /
    );
  });

  it("says a phase with no declared start is not measured, and why", async () => {
    await shown();
    // F3's start is not declared by the project record.
    expect(cell("F3", "actual")).toBe(
      "not measured — the project record does not say"
    );
  });

  it.each([
    [
      "with no start",
      unknown<string>("not_declared"),
      "Confirmed done on 13 Nov 2026; the start is not measured — the project record does not say",
    ],
    [
      "with a start",
      known("2026-10-19"),
      "Started 19 Oct 2026 · Confirmed done on 13 Nov 2026",
    ],
  ])(
    "words an attested end %s as the day it was confirmed, never as the end of the work",
    async (_case, actual_start, words) => {
      const [done] = knownSchedule().phases.value!;
      mocks.fetchSchedule.mockResolvedValue(
        knownSchedule({
          phases: known<PhaseView[]>([
            { ...done!, actual_start, actual_end_basis: "attested" },
          ]),
        })
      );
      render(<InIntentSection body={fence("overview-plan-vs-actual")} />);
      await waitFor(() => expect(bridge(`${ID}.phase.F1`)).not.toBeNull());
      expect(cell("F1", "actual")).toBe(words);
    }
  );

  it("says an unrecorded planned end and run are not measured, never zero", async () => {
    const [done] = knownSchedule().phases.value!;
    mocks.fetchSchedule.mockResolvedValue(
      knownSchedule({
        phases: known<PhaseView[]>([
          {
            ...done!,
            code: "F9",
            actual_start: unknown("not_recorded"),
            actual_end: unknown("not_recorded"),
            planned_end: unknown("not_declared"),
          },
        ]),
      })
    );
    render(<InIntentSection body={fence("overview-plan-vs-actual")} />);
    await waitFor(() => expect(bridge(`${ID}.phase.F9`)).not.toBeNull());
    expect(cell("F9", "planned-end")).toBe(
      "not measured — the project record does not say"
    );
    expect(cell("F9", "actual")).toBe("not measured — it was not recorded");
    expect(bridge(`${ID}.phase.F9`)!.textContent).not.toMatch(/\b0\b/);
  });

  it("words an early finish and an on-plan finish, never a signed number", async () => {
    withSlip(-4);
    render(<InIntentSection body={fence("overview-plan-vs-actual")} />);
    await waitFor(() => expect(bridge(`${ID}.slip`)).not.toBeNull());
    expect(bridge(`${ID}.slip`)!.textContent).toBe(
      "Against plan: 4 days early"
    );
  });

  it("says 'On plan' for no slip", async () => {
    withSlip(0);
    render(<InIntentSection body={fence("overview-plan-vs-actual")} />);
    await waitFor(() => expect(bridge(`${ID}.slip`)).not.toBeNull());
    expect(bridge(`${ID}.slip`)!.textContent).toBe("Against plan: On plan");
  });

  it("says 'not measured' with the reason when the forecast is unknown — never 0 or a blank", async () => {
    mocks.fetchSchedule.mockResolvedValue(
      knownSchedule({ forecast: unknown("phase_dates_missing") })
    );
    render(<InIntentSection body={fence("overview-plan-vs-actual")} />);
    await waitFor(() => expect(bridge(`${ID}.slip`)).not.toBeNull());
    const slip = bridge(`${ID}.slip`)!.textContent;
    expect(slip).toBe(
      "Against plan: not measured — the phases have no planned dates to forecast from"
    );
    expect(slip).not.toMatch(/\b0\b/);
  });

  it("says 'not measured' when the forecast is known but gives no slip", async () => {
    withSlip(null);
    render(<InIntentSection body={fence("overview-plan-vs-actual")} />);
    await waitFor(() => expect(bridge(`${ID}.slip`)).not.toBeNull());
    expect(bridge(`${ID}.slip`)!.textContent).toBe(
      "Against plan: not measured — the forecast gives no slip yet"
    );
  });

  it("says the phases are not measured when coord could not give them — not that there are none", async () => {
    mocks.fetchSchedule.mockResolvedValue(
      knownSchedule({ phases: unknown<PhaseView[]>("no_programme") })
    );
    render(<InIntentSection body={fence("overview-plan-vs-actual")} />);
    await waitFor(() => expect(bridge(`${ID}.phases-unknown`)).not.toBeNull());
    expect(bridge(`${ID}.phases-unknown`)!.textContent).toBe(
      "Phases: not measured — no delivery programme is recorded for this project"
    );
    expect(bridge(`${ID}.empty`)).toBeNull();
  });

  it("says a schedule that declares no phases has none", async () => {
    mocks.fetchSchedule.mockResolvedValue(
      knownSchedule({ phases: known<PhaseView[]>([]) })
    );
    render(<InIntentSection body={fence("overview-plan-vs-actual")} />);
    await waitFor(() => expect(bridge(`${ID}.empty`)).not.toBeNull());
    expect(block().textContent).toMatch(/declares no phases yet/);
  });

  it("shows that it is loading — never 'not measured' before the schedule has answered", async () => {
    mocks.fetchSchedule.mockImplementation(() => new Promise(() => {}));
    render(<InIntentSection body={fence("overview-plan-vs-actual")} />);
    await waitFor(() => expect(bridge(`${ID}.loading`)).not.toBeNull());
    expect(block().textContent).not.toMatch(/not measured/);
    expect(bridge(`${ID}.error`)).toBeNull();
  });

  it("says the schedule can't be read when the read fails — not 'no phases'", async () => {
    mocks.fetchSchedule.mockRejectedValue(
      new Error("GET /api/v1/overview/schedule failed: 503 - down")
    );
    render(<InIntentSection body={fence("overview-plan-vs-actual")} />);
    expect(
      await screen.findByText("The schedule can't be read right now.")
    ).toBeTruthy();
    expect(bridge(`${ID}.empty`)).toBeNull();
    expect(block().textContent).not.toMatch(/not measured/);
  });
});
