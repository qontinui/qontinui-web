/**
 * `overview-timeline` in a document (plan
 * `2026-09-19-project-overview-for-business-leaders` Phase 9; plan
 * `2026-11-07-interactive-stakeholder-reports-in-the-project-overview` D3):
 * the Timeline's own schedule section over the Timeline's own read of
 * `GET /overview/schedule`, read-only, with its provenance — and loading, a
 * failed read and figures coord could not give each said apart.
 */

import {
  render,
  screen,
  waitFor,
} from "@/components/overview/__fixtures__/renderInTeamView";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  fetchSchedule: vi.fn(),
  fetchPageBacklinks: vi.fn(async () => []),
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
  fetchPageBacklinks: mocks.fetchPageBacklinks,
}));
vi.mock("@/app/(app)/overview/_lib/schedule-api", async (original) => ({
  ...(await original<object>()),
  fetchSchedule: mocks.fetchSchedule,
}));

import { unknown } from "@/app/(app)/overview/_lib/schedule-fixtures";
import type { PhaseView } from "@/app/(app)/overview/_lib/schedule-api";
import { InPageBody, fence } from "./__fixtures__/render";
import { knownSchedule } from "./__fixtures__/schedule";

const block = () =>
  document.querySelector('[data-overview-block="overview-timeline"]')!;
const bridge = (id: string) =>
  document.querySelector(`[data-ui-bridge-id="${id}"]`);

beforeEach(() => {
  vi.clearAllMocks();
  mocks.fetchSchedule.mockResolvedValue(knownSchedule());
});

describe("overview-timeline", () => {
  it("renders the Timeline's schedule section, with its provenance line", async () => {
    render(<InPageBody body={fence("overview-timeline")} />);
    await waitFor(() =>
      expect(bridge("overview.schedule.header")).not.toBeNull()
    );
    expect(bridge("overview.schedule.phases")).not.toBeNull();
    expect(block().textContent).toMatch(/F2 First release/);
    expect(block().textContent).toMatch(/Release readiness/);
    expect(block().textContent).toMatch(/Launch review/);
    expect(bridge("overview.schedule.provenance.line")?.textContent).toMatch(
      /^From the project record, as of /
    );
    expect(mocks.fetchSchedule).toHaveBeenCalled();
  });

  it("is read-only: nothing in it is a control", async () => {
    render(<InPageBody body={fence("overview-timeline")} />);
    await waitFor(() =>
      expect(bridge("overview.schedule.header")).not.toBeNull()
    );
    expect(block().querySelector("input, select, textarea, button")).toBeNull();
  });

  it("says a figure coord could not give, with its reason — never 0 or a blank", async () => {
    mocks.fetchSchedule.mockResolvedValue(
      knownSchedule({ forecast: unknown("phase_dates_missing") })
    );
    render(<InPageBody body={fence("overview-timeline")} />);
    await waitFor(() =>
      expect(bridge("overview.schedule.header.forecast.unknown")).not.toBeNull()
    );
    const finish = bridge("overview.schedule.header.forecast.unknown")!;
    expect(finish.textContent).toBe(
      "Not available — the phases have no planned dates to forecast from"
    );
    expect(finish.getAttribute("data-unknown")).toBe("true");
  });

  it("says the phases are not available when coord could not give them, not that there are none", async () => {
    mocks.fetchSchedule.mockResolvedValue(
      knownSchedule({ phases: unknown<PhaseView[]>("coord_unreachable") })
    );
    render(<InPageBody body={fence("overview-timeline")} />);
    await waitFor(() =>
      expect(bridge("overview.schedule.phases.unknown")).not.toBeNull()
    );
    expect(bridge("overview.schedule.phases.unknown")!.textContent).toMatch(
      /the project record could not be reached/
    );
    expect(bridge("overview.schedule.phases.none")).toBeNull();
  });

  it("shows that it is loading, not a schedule and not a failure", async () => {
    mocks.fetchSchedule.mockImplementation(() => new Promise(() => {}));
    render(<InPageBody body={fence("overview-timeline")} />);
    await waitFor(() =>
      expect(bridge("overview.block.timeline.loading")).not.toBeNull()
    );
    expect(bridge("overview.schedule")).toBeNull();
    expect(bridge("overview.block.timeline.error")).toBeNull();
  });

  it("says the Timeline can't be read when the read fails — not 'no schedule'", async () => {
    mocks.fetchSchedule.mockRejectedValue(
      new Error("GET /api/v1/overview/schedule failed: 503 - down")
    );
    render(<InPageBody body={fence("overview-timeline")} />);
    expect(
      await screen.findByText("The Timeline can't be read right now.")
    ).toBeTruthy();
    expect(bridge("overview.schedule")).toBeNull();
    expect(block().textContent).not.toMatch(/no phases|no schedule/i);
  });

  it("refuses a malformed body as a failed read, not an empty schedule", async () => {
    mocks.fetchSchedule.mockResolvedValue({ phases: [] });
    render(<InPageBody body={fence("overview-timeline")} />);
    expect(
      await screen.findByText("The Timeline can't be read right now.")
    ).toBeTruthy();
    expect(bridge("overview.schedule")).toBeNull();
  });
});
