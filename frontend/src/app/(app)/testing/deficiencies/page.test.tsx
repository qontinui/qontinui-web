/** The deficiencies of a project on the page, opened by its address. */

import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";

import { api, renderWithQueries } from "@/test/executionApiFixture";

const toast = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn() }));

vi.mock(
  "@/services/service-factory",
  () => import("@/test/executionApiFixture")
);
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
  useSearchParams: () => new URLSearchParams("project=project-1"),
}));
vi.mock("sonner", () => ({ toast }));
vi.mock("@/hooks/use-projects", () => ({
  useProjects: () => ({
    data: [{ id: "project-1" }],
    isLoading: false,
    error: null,
  }),
}));
vi.mock("@/contexts/automation-context", () => ({
  useAutomation: () => ({ projectId: null, states: [] }),
}));

import DeficienciesPage from "./page";

it("lists the deficiencies, and says when they cannot be exported", async () => {
  api.record({}, [], [{ title: "Cart is empty" }]);
  renderWithQueries(<DeficienciesPage />);
  await screen.findByText("Cart is empty");
  api.failsWith = () => 500;

  await userEvent.click(screen.getByRole("button", { name: "Export" }));

  await waitFor(() =>
    expect(toast.error).toHaveBeenCalledExactlyOnceWith(
      "Couldn't export the deficiencies.",
      expect.anything()
    )
  );
});
