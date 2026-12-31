/**
 * The dashboard of projects when their list is missing: not read is not empty.
 * The real hook and service run here, over a stand-in for the network.
 */

import { onlineManager } from "@tanstack/react-query";
import { act, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { projectKeys } from "@/hooks/use-projects";
import { NO_CONNECTION_MESSAGE } from "@/services/http-client";
import { renderWithQueries } from "@/test/executionApiFixture";

const network = vi.hoisted(() => ({ fetch: vi.fn() }));
const toast = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn() }));
const chosen = vi.hoisted(() => ({
  projectId: null as string | null,
  setProjectId: vi.fn(),
}));

vi.mock("@/services/service-factory", async () => {
  const { HttpClient } = await import("@/services/http-client");
  const { ProjectService } = await import("@/services/project-service");
  const client = Object.create(HttpClient.prototype);
  client.fetch = network.fetch;
  return { projectService: new ProjectService(client) };
});
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/contexts/automation-context", () => ({
  useAutomation: () => ({
    ...chosen,
    setProjectName: vi.fn(),
  }),
}));
vi.mock("@/lib/project", () => ({ getProjectLoader: vi.fn() }));
vi.mock("sonner", () => ({ toast }));

import VisualAutomationDashboard from "./page";

const project = (n: number) => ({
  id: `project-${n}`,
  name: `Project ${n}`,
  configuration: {},
  owner_id: "7d1f2a34-5b6c-4d7e-8f90-a1b2c3d4e5f6",
  created_at: "2026-12-29T08:00:00Z",
  updated_at: "2026-12-29T08:00:00Z",
});

/** Every read of the list ends like this from now on. */
const listIs = (answer: () => Response | Promise<Response>) =>
  network.fetch.mockImplementation(async (_url, options?: RequestInit) =>
    options?.method === "POST"
      ? Response.json(project(7), { status: 201 })
      : options?.method === "DELETE"
        ? new Response(null, { status: 204 })
        : answer()
  );
const answers = (projects: unknown[]) => listIs(() => Response.json(projects));
const refuses = (status: number) =>
  listIs(() => Response.json({ error: "REFUSED" }, { status, statusText: "" }));

const show = () => renderWithQueries(<VisualAutomationDashboard />);

/** The number in the head, or `null` when the head shows none. */
const count = () =>
  screen.queryByText("Projects")?.nextElementSibling?.textContent ?? null;
const tryAgain = () => screen.findByRole("button", { name: "Try again" });

function expectNoClaimAboutProjects() {
  expect(count()).toBeNull();
  expect(screen.queryByText("No projects yet")).not.toBeInTheDocument();
  expect(
    screen.queryByRole("button", { name: /Create First Project/ })
  ).not.toBeInTheDocument();
}

beforeEach(() => {
  network.fetch.mockReset();
  toast.success.mockReset();
  chosen.projectId = null;
  chosen.setProjectId.mockReset();
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  onlineManager.setOnline(true);
  vi.restoreAllMocks();
});

it("shows no number of projects before the list was read", async () => {
  let answer: (response: Response) => void = () => {};
  listIs(() => new Promise((resolve) => (answer = resolve)));
  show();
  expect(screen.getByText("Loading projects...")).toBeInTheDocument();
  expectNoClaimAboutProjects();

  await act(async () => answer(Response.json([])));

  expect(await screen.findByText("No projects yet")).toBeInTheDocument();
  expect(count()).toBe("0");
});

it.each([
  [403, /Your account isn't allowed to see the list of projects\./],
  [500, /isn't responding right now/],
])(
  "says why the list could not be read (%i), and claims nothing about it",
  async (status, cause) => {
    refuses(status);
    show();

    expect(
      await screen.findByText("Couldn’t load your projects.")
    ).toBeInTheDocument();
    expect(screen.getByText(cause)).toBeInTheDocument();
    expectNoClaimAboutProjects();
  }
);

it("creates a project although the list could not be read", async () => {
  refuses(500);
  show();
  await tryAgain();

  await userEvent.click(screen.getByRole("button", { name: "New Project" }));
  await userEvent.type(screen.getByLabelText("Project Name"), "Fresh");
  await userEvent.click(screen.getByRole("button", { name: "Create Project" }));

  await waitFor(() =>
    expect(toast.success).toHaveBeenCalledWith("Project created")
  );
});

it("keeps the projects under the message when a later read fails", async () => {
  answers([project(1), project(2)]);
  const { client } = show();
  await screen.findByText("Project 1");
  refuses(500);

  await act(() => client.refetchQueries({ queryKey: projectKeys.lists() }));

  const message = await screen.findByText("Couldn’t load your projects.");
  expect(message.compareDocumentPosition(screen.getByText("Project 1"))).toBe(
    Node.DOCUMENT_POSITION_FOLLOWING
  );
  expect(count()).toBe("2");
});

it('"Try again" brings the projects, and moves the focus to their heading', async () => {
  refuses(500);
  show();
  const button = await tryAgain();
  answers([project(1)]);

  await userEvent.click(button);

  expect(await screen.findByText("Project 1")).toBeInTheDocument();
  await waitFor(() =>
    expect(screen.getByRole("heading", { name: "Your Projects" })).toHaveFocus()
  );
});

it("names a missing connection, and reads the list when it is back", async () => {
  listIs(() => Promise.reject(new Error(NO_CONNECTION_MESSAGE)));
  act(() => onlineManager.setOnline(false));
  show();
  expect(await screen.findByText(/no internet connection/)).toBeInTheDocument();
  expectNoClaimAboutProjects();

  answers([project(1)]);
  act(() => onlineManager.setOnline(true));

  expect(await screen.findByText("Project 1")).toBeInTheDocument();
});

it("offers a new project and an import to the keyboard, too", async () => {
  answers([project(1)]);
  show();

  const create = await screen.findByRole("button", {
    name: /^New Project Create/,
  });
  expect(
    screen.getByRole("button", { name: /^Import Configuration/ })
  ).toBeInTheDocument();
  create.focus();
  await userEvent.keyboard("{Enter}");
  expect(await screen.findByLabelText("Project Name")).toBeInTheDocument();
});

it.each([
  ["project-1", 1],
  ["project-2", 0],
])(
  "forgets the project that was chosen last when it is deleted (%s)",
  async (projectId, times) => {
    chosen.projectId = projectId;
    answers([project(1), project(2)]);
    show();
    await userEvent.click(
      await screen.findByRole("button", { name: "Delete Project 1" })
    );
    await userEvent.click(
      await screen.findByRole("button", { name: "Delete" })
    );

    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith("Project deleted")
    );
    expect(chosen.setProjectId.mock.calls).toEqual(Array(times).fill([null]));
  }
);
