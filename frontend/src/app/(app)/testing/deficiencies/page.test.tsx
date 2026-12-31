/** The deficiencies of a project on the page, opened by its address. */

import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it, vi } from "vitest";

import {
  api,
  OTHER_RUN_ID,
  renderWithQueries,
} from "@/test/executionApiFixture";

const toast = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn() }));
const address = vi.hoisted(() => ({ query: "" }));

vi.mock(
  "@/services/service-factory",
  () => import("@/test/executionApiFixture")
);
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
  useSearchParams: () => new URLSearchParams(address.query),
  useParams: () => ({ projectId: "project-1" }),
}));
vi.mock("sonner", () => ({ toast }));
vi.mock("@/hooks/use-projects", () => ({
  useProjects: () => ({
    data: [{ id: "project-1" }, { id: "project-2" }],
    isLoading: false,
    error: null,
  }),
}));
// Imported data open the gate also where no project is known.
vi.mock("@/contexts/automation-context", () => ({
  useAutomation: () => ({ projectId: null, states: [{}] }),
}));

import DeficienciesPage from "./page";
import ProjectDeficienciesPage from "../../projects/[projectId]/testing/deficiencies/page";

beforeEach(() => {
  api.reset();
  address.query = "project=project-1";
});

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

it("says whose deficiencies they are", () => {
  renderWithQueries(<DeficienciesPage />);

  expect(screen.getByText("Deficiencies of this project.")).toBeInTheDocument();
  expect(document.body).not.toHaveTextContent(/all\s+projects/);
});

it.each([
  ["/testing/deficiencies", DeficienciesPage, "?project=project-1"],
  ["/projects/project-1/testing/deficiencies", ProjectDeficienciesPage, ""],
])("%s says when they are those of one run", (path, Page, query) => {
  address.query = `project=project-1&run=${OTHER_RUN_ID}`;
  renderWithQueries(<Page />);

  expect(screen.getByText(/^Deficiencies of one run\./)).toBeInTheDocument();
  expect(
    screen.getByRole("link", { name: "All deficiencies of this project" })
  ).toHaveAttribute("href", `${path}${query}`);
  expect(
    screen.queryByText("Deficiencies of this project.")
  ).not.toBeInTheDocument();
});

it("shows no row of the old project when another one is chosen", async () => {
  api.record({}, [], [{ title: "Cart is empty" }]);
  api.record(
    { id: OTHER_RUN_ID, project_id: "project-2" },
    [],
    [{ title: "Other fault" }]
  );
  const { rerender } = renderWithQueries(<DeficienciesPage />);
  await screen.findByText("Cart is empty");

  address.query = "project=project-2";
  rerender(<DeficienciesPage />);

  expect(screen.queryByText("Cart is empty")).not.toBeInTheDocument();
  expect(await screen.findByText("Other fault")).toBeInTheDocument();
});

it("asks nothing while no project is known, and says so", () => {
  address.query = "";
  renderWithQueries(<DeficienciesPage />);

  expect(
    screen.getByText("Choose a project to see its deficiencies.")
  ).toBeInTheDocument();
  expect(api.requests).toHaveLength(0);
});
