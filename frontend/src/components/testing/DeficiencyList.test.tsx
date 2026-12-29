/** The export of the deficiency list: one at a time, and a failure is said. */

import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { api, renderWithQueries } from "@/test/executionApiFixture";

const toast = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn() }));

vi.mock(
  "@/services/service-factory",
  () => import("@/test/executionApiFixture")
);
vi.mock("sonner", () => ({ toast }));

import { DeficiencyList } from "./DeficiencyList";

/** The Export button, once the list is there. */
async function exportButton() {
  renderWithQueries(<DeficiencyList projectId="project-1" />);
  await screen.findByText("Cart is empty");
  return screen.getByRole("button", { name: "Export" });
}

beforeEach(() => {
  api.reset();
  vi.resetAllMocks();
  api.record({}, [], [{ title: "Cart is empty" }]);
});

describe("exporting the deficiencies", () => {
  it("cannot be started twice", async () => {
    const button = await exportButton();
    api.requests = [];
    api.waitsFor = () => new Promise(() => {});

    await userEvent.click(button);

    expect(button).toBeDisabled();
    expect(button).toHaveTextContent("Exporting…");
    await userEvent.click(button);
    expect(api.requests).toHaveLength(1);
  });

  it("says when it failed", async () => {
    const button = await exportButton();
    api.failsWith = () => 500;

    await userEvent.click(button);

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledExactlyOnceWith(
        "Couldn't export the deficiencies.",
        expect.objectContaining({
          description: expect.stringContaining("isn't responding right now"),
        })
      )
    );
    expect(button).toBeEnabled();
    expect(button).toHaveTextContent("Export");
  });
});
