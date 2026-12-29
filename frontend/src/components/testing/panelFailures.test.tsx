/** What the panels below a run say when they cannot be read. */

import { screen } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";

import { api, renderWithQueries } from "@/test/executionApiFixture";

vi.mock(
  "@/services/service-factory",
  () => import("@/test/executionApiFixture")
);

import { CoverageSummaryCard } from "./CoverageSummaryCard";
import { StateCoverageHeatMap } from "./StateCoverageHeatMap";
import { StateGraphVisualization } from "./StateGraphVisualization";

beforeEach(() => api.reset());

it.each([
  ["the state graph", StateGraphVisualization],
  ["the coverage heat map", StateCoverageHeatMap],
  ["the coverage summary", CoverageSummaryCard],
])("says in plain words why it cannot show %s", async (what, Panel) => {
  api.failsWith = () => 500;
  renderWithQueries(<Panel projectId="project-1" workflowId="flow-1" />);

  expect(await screen.findByText(`Couldn’t load ${what}.`)).toBeInTheDocument();
  expect(screen.getByText(/isn't responding right now/)).toBeInTheDocument();
  // The address and the server's own answer are folded away.
  expect(screen.getByText(/failed: 500/).closest("details")).not.toBeNull();
});
