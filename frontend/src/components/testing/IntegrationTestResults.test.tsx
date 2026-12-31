/** The heading of a result, which takes the focus when the result has come. */

import { createRef } from "react";
import { render } from "@testing-library/react";
import { expect, it } from "vitest";

import type { IntegrationTestResponse } from "@/types/integration-testing";

import { IntegrationTestResults } from "./IntegrationTestResults";
import { VisualPlayback } from "./VisualPlayback";

const run = {
  workflow_name: "Order a book",
  status: "completed",
  duration_ms: 1200,
  steps: [],
  summary: { successful_actions: 0, total_actions: 0 },
} as unknown as IntegrationTestResponse;

it("is the name of the workflow in the details", () => {
  const heading = createRef<HTMLDivElement>();
  render(<IntegrationTestResults run={run} headingRef={heading} />);

  expect(heading.current).toHaveTextContent("Order a book");
});

it("is the title of the playback in the visual view", () => {
  const heading = createRef<HTMLHeadingElement>();
  render(<VisualPlayback run={run} headingRef={heading} />);

  expect(heading.current).toHaveTextContent("Visual Playback");
});
