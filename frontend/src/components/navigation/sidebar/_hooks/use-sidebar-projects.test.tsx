/** What the address keeps when another project is chosen in the sidebar. */

import { act, renderHook } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";

const push = vi.hoisted(() => vi.fn());
const load = vi.hoisted(() => vi.fn());

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push }),
  usePathname: () => window.location.pathname,
  useSearchParams: () => new URLSearchParams(window.location.search),
}));
vi.mock("@/contexts/automation-context", () => ({
  useAutomation: () => ({
    projectId: "project-1",
    setProjectId: vi.fn(),
    setProjectName: vi.fn(),
  }),
}));
vi.mock("@/hooks/use-projects", () => ({
  useProjects: () => ({
    data: [
      { id: "project-1", name: "One" },
      { id: "project-2", name: "Two" },
    ],
    isLoading: false,
  }),
  useCreateProject: () => ({ mutateAsync: vi.fn() }),
}));
vi.mock("@/lib/project", () => ({ getProjectLoader: () => ({ load }) }));
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

import { useSidebarProjects } from "./use-sidebar-projects";

beforeEach(() => {
  push.mockReset();
  load.mockResolvedValue(true);
});

async function choose(projectId: string, address: string) {
  window.history.replaceState({}, "", address);
  const { result } = renderHook(() => useSidebarProjects());
  await act(() => result.current.handleProjectChange(projectId));
  return push.mock.lastCall?.[0];
}

it.each([
  [
    "/testing/compare?project=project-1&automation=flow-1&run1=a&run2=b",
    "/testing/compare?project=project-2",
  ],
  // The runs say themselves which project they belong to.
  ["/testing/compare?run1=a&run2=b", "/testing/compare?project=project-2"],
  [
    "/integration-testing?project=project-1&run=a",
    "/integration-testing?project=project-2",
  ],
  [
    "/testing/deficiencies?project=project-1&run=a",
    "/testing/deficiencies?project=project-2",
  ],
  [
    "/execution-history?workflow=flow-1&runId=a",
    "/execution-history?project=project-2",
  ],
  [
    "/monitor?tab=logs&project=project-1",
    "/monitor?tab=logs&project=project-2",
  ],
])("another project turns %s into %s", async (before, after) => {
  expect(await choose("project-2", before)).toBe(after);
});

it.each([
  ["/testing/runs/a", "/testing/runs?project=project-2"],
  [
    "/projects/project-1/testing/runs/a",
    "/projects/project-2/testing/runs?project=project-2",
  ],
  [
    "/projects/project-1/testing/integration?run=a",
    "/projects/project-2/testing/integration?project=project-2",
  ],
])("another project leaves the page %s for %s", async (before, after) => {
  expect(await choose("project-2", before)).toBe(after);
});

it("the project of the address, chosen again, keeps everything", async () => {
  const address = "/testing/compare?project=project-1&run1=a&run2=b";
  expect(await choose("project-1", address)).toBe(address);
  const run = "/projects/project-1/testing/runs/a";
  expect(await choose("project-1", run)).toBe(`${run}?project=project-1`);
});

// The run may be of any project, also when the page names the one chosen last.
it.each([
  ["/testing/runs/a", "/testing/runs?project=project-1"],
  ["/testing/compare?run1=a&run2=b", "/testing/compare?project=project-1"],
  ["/monitor?tab=logs", "/monitor?tab=logs&project=project-1"],
])("the project chosen last turns %s into %s", async (before, after) => {
  expect(await choose("project-1", before)).toBe(after);
});

it.each([
  ["/projects/project-2/testing", "project-2"],
  ["/testing?project=project-2", "project-2"],
  ["/testing", "project-1"],
])("at %s it shows and links to %s", (address, projectId) => {
  window.history.replaceState({}, "", address);
  const { result } = renderHook(() => useSidebarProjects());

  expect(result.current.projectId).toBe(projectId);
  expect(result.current.currentProject?.id).toBe(projectId);
});
