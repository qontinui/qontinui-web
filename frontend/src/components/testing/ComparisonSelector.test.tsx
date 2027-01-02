import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it, vi } from "vitest";

import {
  api,
  OTHER_RUN_ID,
  renderWithQueries,
  RUN_ID,
} from "@/test/executionApiFixture";

vi.mock(
  "@/services/service-factory",
  () => import("@/test/executionApiFixture")
);

import { ComparisonSelector } from "./ComparisonSelector";

beforeEach(() => api.reset());

it("offers each run by its name and its start, and compares the two chosen", async () => {
  api.record({ run_name: "Order a book" });
  api.record({ id: OTHER_RUN_ID, run_name: "Order a lamp" });
  const onCompare = vi.fn();
  renderWithQueries(
    <ComparisonSelector
      projectId="project-1"
      comparedRun1Id={null}
      comparedRun2Id={null}
      onCompare={onCompare}
    />
  );
  await screen.findByRole("button", { name: "Compare with Previous" });

  const [baseline, comparison] = screen.getAllByRole("combobox");
  for (const [picker, name] of [
    [baseline!, "Order a book"],
    [comparison!, "Order a lamp"],
  ] as const) {
    await userEvent.click(picker);
    // The list answer holds no coverage, so none is named.
    await userEvent.click(
      screen.getByRole("option", {
        name: new RegExp(
          `^${name} - [A-Z][a-z]{2} \\d\\d, \\d{4} \\d\\d:\\d\\d$`
        ),
      })
    );
  }
  await userEvent.click(screen.getByRole("button", { name: "Compare Runs" }));

  expect(onCompare).toHaveBeenCalledExactlyOnceWith(RUN_ID, OTHER_RUN_ID);
});
