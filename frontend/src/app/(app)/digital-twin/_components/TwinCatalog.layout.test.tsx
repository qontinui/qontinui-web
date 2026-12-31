/**
 * The catalogue's seven columns fit the page body at every supported width:
 * the table's layout is fixed, its widths add up to the whole, and what is
 * longer than its column wraps inside it. An automatic layout grew to its
 * widest texts and pushed the last column, Observed, out of sight at 1280 px
 * (plan `2026-12-23-digital-twin-first-screen-reachability`).
 */

import { render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

const TOOL = "coord_query_client_telemetry_drift_by_surface";

vi.mock("../_hooks/useTwinCatalog", () => ({
  useTwinCatalog: () => ({
    data: {
      total: 1,
      entries: [
        {
          id: "client_telemetry",
          subspace: "client_telemetry",
          description: "What the clients report about themselves.",
          query_tool: TOOL,
          params: ["window_hours", "surface"],
          kind: "parameterized",
          declared_status: "live",
          observed: null,
        },
      ],
    },
    isLoading: false,
    isError: false,
    error: null,
  }),
}));

import { TwinCatalog } from "./TwinCatalog";

describe("TwinCatalog's columns", () => {
  it("have fixed widths that add up to the table's", () => {
    render(<TwinCatalog />);
    expect(screen.getByRole("table")).toHaveClass("table-fixed");
    const widths = screen.getAllByRole("columnheader").map((th) => {
      const width = /(?:^|\s)w-\[(\d+)%\]/.exec(th.className);
      expect(width, th.textContent ?? "").not.toBeNull();
      return Number(width![1]);
    });
    expect(widths).toHaveLength(7);
    expect(widths.reduce((a, b) => a + b, 0)).toBe(100);
  });

  it("wrap a name longer than they are", () => {
    render(<TwinCatalog />);
    const row = screen.getByTestId("catalog-row-client_telemetry");
    for (const text of [TOOL, "window_hours, surface"]) {
      expect(within(row).getByText(text)).toHaveClass("wrap-anywhere");
    }
    // The name and the id beneath it wrap by the cell they stand in.
    for (const text of ["client telemetry", "client_telemetry"]) {
      expect(within(row).getByText(text).closest("td")).toHaveClass(
        "wrap-anywhere"
      );
    }
    for (const cell of within(row).getAllByRole("cell")) {
      expect(cell).toHaveClass("px-2");
    }
  });
});
