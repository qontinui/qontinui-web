/**
 * The Completeness tab's "Twin self-fidelity" header says UNKNOWN until coord
 * serves the report — never a zero that was never measured — says
 * "Qontinui-internal" to a tenant coord refuses, and shows the report's
 * numbers (with `null` fields UNKNOWN) once one is served. In presentation
 * mode (plan `2026-10-23-console-presentation-spaces`) the refusal is a
 * labelled UNKNOWN naming why — an outsider must not read an access decision
 * as a fact about the product — and the numbers carry their source and age.
 */

import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  expectPresentationSafe,
  renderInPresentationMode,
} from "@/test/presentation";
import type { RawVerdictResponse } from "../_lib/types";

const state = vi.hoisted(() => ({
  raw: {
    data: undefined as RawVerdictResponse | undefined,
    isLoading: false,
    isError: false,
    error: null as unknown,
    errorUpdatedAt: 0,
    dataUpdatedAt: 0 as number | undefined,
  },
  /** The sub-space id the header asked for. */
  askedFor: [] as (string | null)[],
}));

vi.mock("../_hooks/useSubspaceRaw", () => ({
  useSubspaceRaw: (id: string | null) => {
    state.askedFor.push(id);
    return state.raw;
  },
}));

import { TwinFidelityHeader } from "./TwinFidelityHeader";

/** When a failed read was attempted (the query's `errorUpdatedAt`). */
const FAILED_AT = Date.parse("2026-10-23T11:59:00Z");

function failWith(status: number) {
  state.raw = {
    data: undefined,
    isLoading: false,
    isError: true,
    error: new Error(
      `GET /api/v1/digital-twin/subspace/twin_fidelity/raw failed: ${status} - {}`
    ),
    errorUpdatedAt: FAILED_AT,
  };
}

function header(): HTMLElement {
  return screen.getByTestId("digital-twin-fidelity-header");
}

beforeEach(() => {
  state.raw = {
    data: undefined,
    isLoading: false,
    isError: false,
    error: null,
    errorUpdatedAt: 0,
  };
  state.askedFor = [];
});

describe("TwinFidelityHeader", () => {
  it("reads the twin_fidelity sub-space's raw verdict", () => {
    render(<TwinFidelityHeader />);
    expect(state.askedFor).toContain("twin_fidelity");
    expect(header()).toHaveTextContent("Twin self-fidelity");
  });

  it("says UNKNOWN, with no number, while coord serves no fidelity read (404)", () => {
    failWith(404);
    render(<TwinFidelityHeader />);
    expect(header()).toHaveTextContent("UNKNOWN");
    expect(header()).toHaveTextContent(
      "coord serves no twin-fidelity read on the twin door yet"
    );
    expect(header().textContent).not.toMatch(/\d+%/);
  });

  it("says UNKNOWN when coord answers with no report", () => {
    state.raw = {
      data: {
        subspace: "twin_fidelity",
        tool: "coord_query_twin_fidelity",
        verdict: { observed: false, reason: "the fidelity watcher is off" },
      },
      isLoading: false,
      isError: false,
      error: null,
      errorUpdatedAt: 0,
    };
    render(<TwinFidelityHeader />);
    expect(header()).toHaveTextContent("UNKNOWN");
    expect(header()).toHaveTextContent("the fidelity watcher is off");
  });

  it("says Qontinui-internal to a tenant coord refuses (403)", () => {
    failWith(403);
    render(<TwinFidelityHeader />);
    expect(header()).toHaveTextContent("Qontinui-internal");
    expect(header()).not.toHaveTextContent("UNKNOWN");
  });

  it("shows the report's numbers, its age, and UNKNOWN for an unsampled field", () => {
    state.raw = {
      data: {
        subspace: "twin_fidelity",
        tool: "coord_query_twin_fidelity",
        verdict: {
          total: 13,
          observed_count: 10,
          blind_count: 3,
          honesty_violations: 2,
          stale_evidence_violations: 1,
          stale_at_decision_violations: null,
          observability_rate: 0.77,
          age_seconds: 120,
        },
      },
      isLoading: false,
      isError: false,
      error: null,
      errorUpdatedAt: 0,
    };
    render(<TwinFidelityHeader />);
    const el = header();
    // Each stat is a dt (label) then a dd (value) in DOM order.
    expect(el).toHaveTextContent("observability rate77%");
    expect(el).toHaveTextContent("blind, of 13 self-checked3");
    expect(el).toHaveTextContent("honesty violations2");
    expect(el).toHaveTextContent("stale-evidence violations1");
    // Phase 4b serves an unsampled decision class as null, never 0.
    expect(el).toHaveTextContent("stale-at-decision violationsUNKNOWN");
    // As of its read, not "now": the number does not grow while the page
    // stays open. And it is coord's own number.
    const age = screen.getByTestId("digital-twin-fidelity-age");
    expect(age).toHaveTextContent(
      "report 2m old as of its read (age served by coord)"
    );
    expect(age).toHaveAttribute("data-age-source", "served");
  });

  it("dates a report with no age_seconds from its computed_at at the read's time, and says so", () => {
    const READ_AT = Date.parse("2026-10-23T12:00:00Z");
    state.raw = {
      data: {
        subspace: "twin_fidelity",
        tool: "coord_query_twin_fidelity",
        verdict: {
          total: 13,
          observability_rate: 0.77,
          computed_at: new Date(READ_AT - 3 * 60_000).toISOString(),
        },
      },
      isLoading: false,
      isError: false,
      error: null,
      errorUpdatedAt: 0,
      dataUpdatedAt: READ_AT,
    } as typeof state.raw;
    render(<TwinFidelityHeader />);
    const age = screen.getByTestId("digital-twin-fidelity-age");
    // 3m before the READ, not before this render (days later).
    expect(age).toHaveTextContent(
      "report 3m old as of its read (from its computed_at)"
    );
    expect(age).toHaveAttribute("data-age-source", "computed_at");
  });
});

/** A served report with `verdict`'s fields. */
function serve(verdict: Record<string, unknown>) {
  state.raw = {
    data: {
      subspace: "twin_fidelity",
      tool: "coord_query_twin_fidelity",
      verdict: { total: 13, observability_rate: 0.77, ...verdict },
    },
    isLoading: false,
    isError: false,
    error: null,
    errorUpdatedAt: 0,
  } as typeof state.raw;
}

/** The label of the stat whose label starts with `start`. */
function statLabel(start: string): string {
  const found = [...header().querySelectorAll("dt")]
    .map((dt) => dt.textContent ?? "")
    .filter((text) => text.startsWith(start));
  expect(found).toHaveLength(1);
  return found[0]!;
}

describe("TwinFidelityHeader names what is behind its counts", () => {
  it("names the parts behind the honesty violations, in the report's order", () => {
    serve({
      honesty_violations: 3,
      subspaces: [
        { subspace: "schema", honest: true },
        { subspace: "merge_train", honest: false },
        { subspace: "config", honest: false },
        // coord's decision sample counts there too.
        { subspace: "decision", honest: false },
        // Not judged, so no violation, whatever its `honest` says.
        { subspace: "deps", honest: false, honesty_evaluated: false },
      ],
    });
    render(<TwinFidelityHeader />);
    expect(statLabel("honesty")).toBe(
      "honesty violations: merge train, config, decision"
    );
  });

  it("names the one violation and no honest part", () => {
    serve({
      honesty_violations: 1,
      subspaces: [
        { subspace: "config", honest: false },
        { subspace: "schema", honest: true },
      ],
    });
    render(<TwinFidelityHeader />);
    expect(statLabel("honesty")).toBe("honesty violations: config");
    expect(header()).not.toHaveTextContent(/schema/i);
  });

  it("names none when the report's rows do not add up to its count, or there are no violations", () => {
    const subspaces = [{ subspace: "config", honest: false }];
    for (const honesty_violations of [2, 0]) {
      serve({ honesty_violations, subspaces });
      const { unmount } = render(<TwinFidelityHeader />);
      expect(statLabel("honesty")).toBe("honesty violations");
      unmount();
    }
  });

  it("names the parts behind the self-check's blind count to an operator, and only the count while presenting", () => {
    serve({
      blind_count: 2,
      subspaces: [
        { subspace: "infra", observed: false },
        { subspace: "schema", observed: true },
        { subspace: "scheduler_trace", observed: false },
        // Not said either way, so not named blind.
        { subspace: "deps" },
        // coord's decision sample is in no blind count, unobserved or not.
        { subspace: "decision", observed: false },
      ],
    });
    const { unmount } = render(<TwinFidelityHeader />);
    expect(statLabel("blind")).toBe(
      "blind, of 13 self-checked: infra, scheduler trace"
    );
    unmount();
    renderInPresentationMode(<TwinFidelityHeader />);
    expect(statLabel("of the 13 parts")).toBe(
      "of the 13 parts this check covers could not be read"
    );
  });

  it("names no blind part when the rows do not add up to the count", () => {
    serve({
      blind_count: 2,
      subspaces: [{ subspace: "infra", observed: false }],
    });
    render(<TwinFidelityHeader />);
    expect(statLabel("blind")).toBe("blind, of 13 self-checked");
  });

  it("says what the blind count covers when the report gives no total", () => {
    serve({ total: undefined, blind_count: 3 });
    render(<TwinFidelityHeader />);
    expect(statLabel("blind")).toBe("blind in the self-check");
  });

  it("holds no trend line, which it had nothing to say in", () => {
    serve({ blind_count: 3 });
    const { unmount } = render(<TwinFidelityHeader />);
    expect(header()).not.toHaveTextContent(/trend/i);
    unmount();
    renderInPresentationMode(<TwinFidelityHeader />);
    expect(header()).not.toHaveTextContent(/trend/i);
  });
});

describe("TwinFidelityHeader in presentation mode", () => {
  it("names a refused report (403) as a labelled UNKNOWN — never the Qontinui-internal notice", () => {
    failWith(403);
    const view = renderInPresentationMode(<TwinFidelityHeader />);
    expect(header()).toHaveTextContent("UNKNOWN");
    expect(header()).toHaveTextContent(
      "the self-check is shared only with Qontinui's own workspace"
    );
    expect(header()).not.toHaveTextContent(
      /Qontinui-internal|readable only by Qontinui/
    );
    // The UNKNOWN carries where it was sought and when the attempt was made.
    const chip = header().querySelector("[data-provenance]");
    expect(chip).toHaveTextContent(
      "source: the coordination service's self-check of the twin"
    );
    expect(chip).toHaveAttribute("data-provenance-known", "true");
    expectPresentationSafe(view);
  });

  it("puts the report's source and computed-at time beside its numbers", () => {
    state.raw = {
      data: {
        subspace: "twin_fidelity",
        tool: "coord_query_twin_fidelity",
        verdict: {
          total: 13,
          observed_count: 10,
          blind_count: 3,
          honesty_violations: 0,
          stale_evidence_violations: 0,
          stale_at_decision_violations: 0,
          observability_rate: 0.77,
          computed_at: "2026-10-23T11:50:00Z",
        },
      },
      isLoading: false,
      isError: false,
      error: null,
      errorUpdatedAt: 0,
    };
    const view = renderInPresentationMode(<TwinFidelityHeader />);
    expect(header()).toHaveTextContent(
      "of the parts this check covers could be read77%"
    );
    const chip = header().querySelector("[data-provenance]");
    expect(chip).toHaveTextContent(
      "source: the coordination service's self-check of the twin"
    );
    expect(chip).toHaveAttribute("data-provenance-known", "true");
    expect(chip?.getAttribute("title")).toMatch(/As of .*2026/);
    expectPresentationSafe(view);
  });

  it("says UNKNOWN for a report coord does not serve, with no number", () => {
    failWith(404);
    const view = renderInPresentationMode(<TwinFidelityHeader />);
    expect(header()).toHaveTextContent("UNKNOWN");
    expect(header().textContent).not.toMatch(/\d+%/);
    expectPresentationSafe(view);
  });
});
