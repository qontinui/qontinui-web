import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import { useBuilderState } from "./useBuilderState";
import { SharingInfo } from "../components/_components/SharingInfo";
import { TypeBadge } from "../components/_components/TypeBadge";

const automation = vi.hoisted(() => ({
  states: [],
  workflows: [],
  transitions: [],
  images: [],
  projectId: "mine" as string | null,
}));
const getProjectAccessLevel = vi.hoisted(() => vi.fn());
const getCollaborators = vi.hoisted(() => vi.fn());

vi.mock("@/contexts/automation-context", () => ({
  useAutomation: () => automation,
}));
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/contexts/active-runner-context", () => ({
  useDispatchRunnerTarget: () => ({ target: null, refusal: null }),
}));
vi.mock("@/lib/runner-client", () => ({ createRunnerClient: () => ({}) }));
vi.mock("@/services/service-factory", () => ({
  projectCollaborationService: { getProjectAccessLevel, getCollaborators },
  organizationService: {},
}));
vi.mock("../index", () => ({
  isLinearWorkflow: () => true,
  useItemManagement: () => ({}),
  useModeDetection: () => ({ handleItemSelection: () => true }),
  useFormatConversion: () => ({}),
}));

function Badge() {
  const { myPermission } = useBuilderState();
  return (
    <TypeBadge
      currentViewMode="sequential"
      isLinear
      currentPermission={myPermission}
    />
  );
}

beforeEach(() => {
  automation.projectId = "mine";
  getProjectAccessLevel.mockReset().mockResolvedValue("owner");
  getCollaborators.mockReset().mockResolvedValue([]);
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("the permission badge", () => {
  it.each([
    ["owner", "Owner"],
    ["view", "View"],
    ["none", "No Access"],
  ])("shows %s as %s", async (permission, label) => {
    getProjectAccessLevel.mockResolvedValue(permission);
    render(<Badge />);
    expect(await screen.findByText(label)).toBeInTheDocument();
  });

  it("shows no badge when the level could not be read", async () => {
    getProjectAccessLevel.mockRejectedValue(new Error("500"));
    const { container } = render(<Badge />);
    await waitFor(() => expect(console.error).toHaveBeenCalled());
    expect(container).toHaveTextContent(/^Sequential Workflow$/);
  });

  it("does not show one project's level on the next project", async () => {
    let answerFirst: (level: string) => void = () => {};
    getProjectAccessLevel.mockImplementation((id: string) =>
      id === "mine"
        ? new Promise((resolve) => (answerFirst = resolve))
        : Promise.resolve("view")
    );
    const { result, rerender } = renderHook(() => useBuilderState());
    automation.projectId = "theirs";
    rerender();
    await waitFor(() => expect(result.current.myPermission).toBe("view"));
    await act(async () => answerFirst("owner"));
    expect(result.current.myPermission).toBe("view");
  });
});

function Sharing() {
  const { myPermission, collaboratorCount } = useBuilderState();
  return (
    <SharingInfo
      currentPermission={myPermission}
      collaboratorCount={collaboratorCount}
    />
  );
}

describe("who a project is shared with", () => {
  it.each([
    [[{ id: "ann" }], "1 collaborator"],
    [[], "Not shared"],
  ])("is read when the project opens", async (collaborators, words) => {
    getCollaborators.mockResolvedValue(collaborators);
    render(<Sharing />);
    expect(await screen.findByText(words)).toBeInTheDocument();
  });

  it("is not called unshared when it could not be read", async () => {
    getCollaborators.mockRejectedValue(new Error("500"));
    render(<Sharing />);
    expect(await screen.findByText("Sharing")).toBeInTheDocument();
    expect(screen.queryByText("Not shared")).toBeNull();
  });

  it("does not show one project's people on the next project", async () => {
    let answerFirst: (people: unknown[]) => void = () => {};
    getCollaborators.mockImplementation((id: string) =>
      id === "mine"
        ? new Promise((resolve) => (answerFirst = resolve))
        : Promise.resolve([{ id: "bo" }])
    );
    const { result, rerender } = renderHook(() => useBuilderState());
    automation.projectId = "theirs";
    rerender();
    await waitFor(() => expect(result.current.collaboratorCount).toBe(1));
    await act(async () => answerFirst([{ id: "ann" }, { id: "cy" }]));
    expect(result.current.collaborators).toEqual([{ id: "bo" }]);
  });
});
