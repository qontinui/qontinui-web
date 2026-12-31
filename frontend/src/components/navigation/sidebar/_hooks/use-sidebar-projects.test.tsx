import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useSidebarProjects } from "./use-sidebar-projects";

const h = vi.hoisted(() => ({
  push: vi.fn(),
  switchTo: vi.fn(),
  error: vi.fn(),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: h.push }),
  useSearchParams: () => new URLSearchParams("project=a"),
}));
vi.mock("sonner", () => ({ toast: { error: h.error, success: vi.fn() } }));
vi.mock("@/lib/project", () => ({
  getProjectLoader: () => ({ switchTo: h.switchTo }),
}));
vi.mock("@/hooks/use-projects", () => ({
  useProjects: () => ({ data: [], isLoading: false }),
  useCreateProject: () => ({ mutateAsync: vi.fn() }),
}));
vi.mock("@/contexts/automation-context", () => ({
  useAutomation: () => ({ projectId: "a" }),
}));

beforeEach(() => vi.clearAllMocks());

describe("the sidebar's project switch", () => {
  it("opens the address once the open project is saved", async () => {
    h.switchTo.mockResolvedValue({ ok: true });
    const { result } = renderHook(() => useSidebarProjects());
    await result.current.handleProjectChange("b");
    expect(h.switchTo).toHaveBeenCalledWith("b");
    expect(h.push).toHaveBeenCalledWith("/?project=b");
  });

  it("stays, with the reason, when it could not be saved", async () => {
    h.switchTo.mockResolvedValue({
      ok: false,
      reason: "Not saved: you are offline.",
    });
    const { result } = renderHook(() => useSidebarProjects());
    await result.current.handleProjectChange("b");
    expect(h.push).not.toHaveBeenCalled();
    expect(h.error).toHaveBeenCalledWith("The project was not switched", {
      description: "Not saved: you are offline.",
    });
  });

  it("goes to where the user can choose, when there is a choice", async () => {
    h.switchTo.mockResolvedValue({
      ok: false,
      reason: "Unreadable.",
      chooseAt: "/automation-builder?project=b",
    });
    const { result } = renderHook(() => useSidebarProjects());
    await result.current.handleProjectChange("b");
    expect(h.push).toHaveBeenCalledWith("/automation-builder?project=b");
    expect(h.error).not.toHaveBeenCalled();
  });
});
