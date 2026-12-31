import { render } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { TestRunOverview } from "@/services/testing-service";

import { StillGoing } from "./StillGoing";

beforeEach(() => {
  vi.useFakeTimers({ now: new Date(2026, 11, 30, 0, 5) });
});
afterEach(() => vi.useRealTimers());

it.each([
  [new Date(2026, 11, 30, 0, 4, 30), "00:04:30"],
  // The reads have failed since midnight.
  [new Date(2026, 11, 29, 23, 59, 50), "29 Dec 23:59:50"],
])("says of %s that it was read at %s", (readAt, said) => {
  const run = { status: "running" } as TestRunOverview;
  const { container } = render(
    <StillGoing run={run} readAt={readAt.getTime()} />
  );

  expect(container).toHaveTextContent(`Still going. Last read at ${said}.`);
});
