/**
 * `objective-checkpoints` in a document (plan
 * `2026-11-07-interactive-stakeholder-reports-in-the-project-overview` D3,
 * D9): "not available yet" ONLY for a 404 — a backend that predates the
 * objectives read — and "can't be read right now" for every other failure;
 * when the read serves, the measure's checkpoints with their tallies.
 */

import {
  act,
  render,
  screen,
  waitFor,
} from "@/components/overview/__fixtures__/renderInTeamView";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  fetchObjectives: vi.fn(),
  fetchPageBacklinks: vi.fn(async () => []),
}));
/** The project on screen, as a store the mocked hook subscribes to. */
const project = vi.hoisted(() => {
  let id = "p1";
  const listeners = new Set<() => void>();
  return {
    get: () => id,
    set(next: string) {
      id = next;
      listeners.forEach((l) => l());
    },
    subscribe(l: () => void) {
      listeners.add(l);
      return () => listeners.delete(l);
    },
  };
});
vi.mock("@/app/(app)/overview/_hooks/useOverviewProject", async () => {
  const React = await import("react");
  return {
    useOverviewProject: () => ({
      projectId: React.useSyncExternalStore(
        project.subscribe,
        project.get,
        project.get
      ),
      hold: false,
      tenantsError: null,
      viewerId: "u1",
    }),
  };
});
vi.mock("@/components/overview/editing/api", async (original) => ({
  ...(await original<object>()),
  fetchPageBacklinks: mocks.fetchPageBacklinks,
}));
vi.mock("@/app/(app)/overview/_lib/objectives-api", async (original) => ({
  ...(await original<object>()),
  fetchObjectives: mocks.fetchObjectives,
}));

import { objectives } from "./__fixtures__/objectives";
import { InPageBody, fence } from "./__fixtures__/render";

/** The error `httpClient.get` throws for a non-2xx answer. */
const failed = (status: number, body = "x") =>
  new Error(`GET /api/v1/overview/objectives failed: ${status} - ${body}`);

const BLOCK = fence("objective-checkpoints", "metric: review-scorecard");

const NOT_AVAILABLE = "Checkpoint results are not available yet";
const CANT_READ = "Checkpoint results can't be read right now.";

beforeEach(() => {
  mocks.fetchObjectives.mockReset();
  project.set("p1");
});

describe("objective-checkpoints when the read fails", () => {
  it("says 'not available yet' for a 404, from a backend that predates the read", async () => {
    mocks.fetchObjectives.mockRejectedValue(failed(404, "Not Found"));
    render(<InPageBody body={BLOCK} />);
    expect(await screen.findByText(NOT_AVAILABLE)).toBeTruthy();
    expect(screen.queryByText(CANT_READ)).toBeNull();
  });

  it.each([
    ["a server error", () => failed(500, "boom")],
    ["a refusal", () => failed(403, "no")],
    ["a dropped connection", () => new Error("Failed to fetch")],
  ])(
    "says 'can't be read right now' for %s — never 'not available yet'",
    async (_what, error) => {
      mocks.fetchObjectives.mockRejectedValue(error());
      render(<InPageBody body={BLOCK} />);
      expect(await screen.findByText(CANT_READ)).toBeTruthy();
      expect(screen.queryByText(NOT_AVAILABLE)).toBeNull();
    }
  );

  it("says 'can't be read right now' for an answer it cannot read", async () => {
    mocks.fetchObjectives.mockResolvedValue({ metrics: "not a list" });
    render(<InPageBody body={BLOCK} />);
    expect(await screen.findByText(CANT_READ)).toBeTruthy();
    expect(screen.queryByText(NOT_AVAILABLE)).toBeNull();
  });
});

describe("objective-checkpoints when the read serves", () => {
  it("reads afresh when the reader comes back to a project", async () => {
    mocks.fetchObjectives.mockResolvedValue(objectives());
    render(<InPageBody body={BLOCK} />);
    await screen.findByText("Review scorecard: checkpoints");
    for (const [id, reads] of [
      ["p2", 2],
      ["p1", 3],
    ] as const) {
      act(() => project.set(id));
      await waitFor(() =>
        expect(mocks.fetchObjectives).toHaveBeenCalledTimes(reads)
      );
    }
  });

  it("shows each checkpoint with its due date and tally, and the read's source and as-of", async () => {
    mocks.fetchObjectives.mockResolvedValue(objectives());
    render(<InPageBody body={BLOCK} />);
    expect(
      await screen.findByText("Review scorecard: checkpoints")
    ).toBeTruthy();
    const one = document.querySelector(
      '[data-ui-bridge-id="overview.block.objective-checkpoints.review-scorecard.checkpoint.cp1"]'
    )!;
    expect(one.textContent).toBe(
      "Checkpoint 1due 29 Oct 20262 met, 1 missed, 1 not measured"
    );
    const two = document.querySelector(
      '[data-ui-bridge-id="overview.block.objective-checkpoints.review-scorecard.checkpoint.cp2"]'
    )!;
    expect(two.textContent).toMatch(
      /^Checkpoint 2no due date given0 met, 0 missed, 4 not measured/
    );
    expect(two.textContent).toMatch(/Not measured yet: it is due later\./);
    const block = document.querySelector(
      '[data-overview-block="objective-checkpoints"]'
    )!;
    expect(block.querySelector("[data-provenance]")?.textContent).toMatch(
      /^source: the project's success measures · as of /
    );
  });

  it("says there is no such measure only when the read's list is complete", async () => {
    mocks.fetchObjectives.mockResolvedValue(objectives({ metrics: [] }));
    render(<InPageBody body={BLOCK} />);
    expect(await screen.findByText(/No measure named/)).toBeTruthy();
    expect(screen.getByText(/in this project/)).toBeTruthy();
  });

  it("says a measure the read did not return may still exist when its list is incomplete", async () => {
    mocks.fetchObjectives.mockResolvedValue(
      objectives({ metrics: [], document_list_complete: false })
    );
    render(<InPageBody body={BLOCK} />);
    expect(await screen.findByText(/may be incomplete right now/)).toBeTruthy();
    expect(screen.queryByText(/in this project/)).toBeNull();
  });
});

describe("objective-checkpoints in one document", () => {
  it("makes one read for every block of the document", async () => {
    mocks.fetchObjectives.mockResolvedValue(objectives());
    render(
      <InPageBody
        body={`${BLOCK}

${BLOCK}`}
      />
    );
    await waitFor(() =>
      expect(screen.getAllByText("Review scorecard: checkpoints")).toHaveLength(
        2
      )
    );
    expect(mocks.fetchObjectives).toHaveBeenCalledTimes(1);
  });

  it("never shows the previous project's checkpoints after a switch, not even for a frame", async () => {
    let answerB: (v: unknown) => void = () => {};
    mocks.fetchObjectives.mockResolvedValueOnce(objectives());
    render(<InPageBody body={BLOCK} />);
    expect(
      await screen.findByText("Review scorecard: checkpoints")
    ).toBeTruthy();

    mocks.fetchObjectives.mockImplementationOnce(
      () => new Promise((resolve) => (answerB = resolve))
    );
    act(() => project.set("p2"));
    // Synchronously after the switch: loading, not project p1's rows.
    expect(screen.queryByText("Review scorecard: checkpoints")).toBeNull();
    expect(
      document.querySelector('[data-ui-bridge-id$=".loading"]')
    ).not.toBeNull();
    await act(async () => answerB(objectives({ metrics: [] })));
    expect(await screen.findByText(/No measure named/)).toBeTruthy();
  });

  it("falls back to a plain 'Checkpoint N', never the raw id, and serves a withheld label as the notice", async () => {
    mocks.fetchObjectives.mockResolvedValue(
      objectives({
        metrics: [
          {
            ...objectives().metrics[0]!,
            checkpoint_results: [
              {
                ...objectives().metrics[0]!.checkpoint_results[0]!,
                id: "cp-raw-id",
                label: null,
              },
              {
                ...objectives().metrics[0]!.checkpoint_results[0]!,
                id: "cp2",
                label: "[withheld]",
              },
            ],
          },
        ],
      })
    );
    render(<InPageBody body={BLOCK} />);
    await screen.findByText("Review scorecard: checkpoints");
    const text = document.body.textContent ?? "";
    expect(text).toMatch(/Checkpoint 1/);
    expect(text).not.toMatch(/cp-raw-id/);
    expect(text).not.toMatch(/\[withheld\]/);
    expect(document.querySelector("[data-withheld]")).not.toBeNull();
  });

  it("announces loading as a status, and a failed read as a live notice — a static notice is not live", async () => {
    mocks.fetchObjectives.mockImplementation(() => new Promise(() => {}));
    const first = render(<InPageBody body={BLOCK} />);
    await waitFor(() =>
      expect(
        document
          .querySelector('[data-ui-bridge-id$=".loading"]')
          ?.getAttribute("role")
      ).toBe("status")
    );
    first.unmount();
    mocks.fetchObjectives.mockRejectedValue(failed(500));
    render(<InPageBody body={BLOCK} />);
    expect(
      (await screen.findByText(CANT_READ))
        .closest("[role]")
        ?.getAttribute("role")
    ).toBe("status");
  });

  it("does not make the 'not available yet' notice a live region", async () => {
    mocks.fetchObjectives.mockRejectedValue(failed(404, "Not Found"));
    render(<InPageBody body={BLOCK} />);
    const notice = (await screen.findByText(NOT_AVAILABLE)).parentElement!;
    expect(notice.getAttribute("role")).toBeNull();
  });
});
