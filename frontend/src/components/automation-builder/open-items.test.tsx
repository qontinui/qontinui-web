/**
 * An open editor shows the project's item, not a copy of its own: a colleague's
 * save, a reload and another project all replace the items under it.
 */

import { act, fireEvent, render, screen } from "@testing-library/react";
import { renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Connection, Workflow } from "@/lib/action-schema/action-types";
import type { EdgeInfo } from "@/components/workflow-canvas";
import { useAutomationStore } from "@/stores/automation";

const toastInfo = vi.hoisted(() => vi.fn());
vi.mock("sonner", () => ({
  toast: Object.assign(vi.fn(), {
    info: toastInfo,
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
  }),
}));
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/contexts/automation-context", () => ({
  useAutomation: () => useAutomationStore(),
}));
vi.mock("@/contexts/active-runner-context", () => ({
  useDispatchRunnerTarget: () => ({ target: null, refusal: null }),
  useRunnerTarget: () => null,
}));
vi.mock("@/lib/runner-client", () => ({ createRunnerClient: () => ({}) }));
vi.mock("./hooks/useProjectSharing", () => ({
  useProjectSharing: () => ({
    collaborators: [],
    organizations: [],
    getMyPermission: getMyPermission,
  }),
}));
vi.mock("@/hooks/useRunnerMonitors", () => ({
  useRunnerMonitors: () => ({ monitors: [], isRunnerConnected: false }),
}));
const getMyPermission = async () => undefined;

import { useBuilderState } from "./hooks/useBuilderState";
import { ItemMetadataPanel } from "./components/ItemMetadataPanel";
import { EdgePropertiesPanel } from "./components/EdgePropertiesPanel";
import { useContextsManager } from "@/components/_hooks/useContextsManager";
import { useImageActions } from "@/components/images-manager/_hooks/use-image-actions";
import { useBatchMonitorSettings } from "@/components/batch-monitor-settings-dialog/_hooks/useBatchMonitorSettings";
import { useScreenshotAnnotationState } from "@/components/screenshot-annotation/_hooks/use-screenshot-annotation-state";

const workflow = (id: string, over: Partial<Workflow> = {}): Workflow => ({
  id,
  name: id,
  description: "",
  category: "Main",
  version: "1.0.0",
  format: "graph",
  actions: [],
  connections: {},
  ...over,
});
const store = () => useAutomationStore.getState();
const workflowNow = (id: string) => store().workflows.find((w) => w.id === id)!;

/** What a colleague's save does: every item is a new object. */
const load = (fields: object) => {
  act(() => useAutomationStore.setState(structuredClone(fields)));
  act(() => vi.advanceTimersByTime(10));
};

beforeEach(() => {
  vi.useFakeTimers();
  toastInfo.mockClear();
  useAutomationStore.setState({
    projectId: "p1",
    workflows: [workflow("a"), workflow("b")],
    states: [],
    images: [],
    contexts: [],
    screenshots: [],
  });
});
afterEach(() => {
  vi.useRealTimers();
});

function Builder() {
  const builder = useBuilderState();
  const { handleDeleteItem: takeAway } = builder;
  return (
    <>
      <button onClick={() => builder.handleSelectItem(workflowNow("a"))}>
        open a
      </button>
      <p>open: {builder.selectedItem?.name ?? "nothing"}</p>
      <p>action: {builder.selectedAction?.name ?? "none"}</p>
      <button
        onClick={() =>
          builder.handleSelectAction(workflowNow("a").actions[0] ?? null)
        }
      >
        open action
      </button>
      <button onClick={() => takeAway(workflowNow("a"))}>delete a</button>
      {builder.selectedItem && (
        <ItemMetadataPanel
          item={builder.selectedItem}
          onUpdate={builder.handleUpdateItem}
        />
      )}
    </>
  );
}
const field = (name: string) =>
  document.querySelector<HTMLInputElement>(`#item-${name}`)!;
const click = (name: string) =>
  fireEvent.click(screen.getByRole("button", { name }));

function openA() {
  render(<Builder />);
  click("open a");
  expect(screen.getByText("open: a")).toBeTruthy();
}
const edit = () =>
  fireEvent.click(screen.getAllByText("No description").at(-1)!);
const type = (name: string, value: string) =>
  fireEvent.change(field(name), { target: { value } });
const save = () =>
  fireEvent.click(screen.getByRole("button", { name: /save/i }));

describe("the workflow editor", () => {
  it("shows a colleague's new name, and does not save the old one back", () => {
    openA();
    load({ workflows: [workflow("a", { name: "renamed" }), workflow("b")] });
    expect(screen.getByText("open: renamed")).toBeTruthy();
    edit();
    type("description", "mine");
    save();
    expect(workflowNow("a")).toMatchObject({
      name: "renamed",
      description: "mine",
    });
  });

  it("keeps half-typed text when another workflow changes", () => {
    openA();
    edit();
    type("description", "half-ty");
    load({ workflows: [workflow("a"), workflow("b", { name: "other" })] });
    expect(field("description").value).toBe("half-ty");
    save();
    expect(workflowNow("a").description).toBe("half-ty");
  });

  it("saves only what was typed when the same workflow changes", () => {
    openA();
    edit();
    type("description", "mine");
    load({ workflows: [workflow("a", { name: "renamed" })] });
    save();
    expect(workflowNow("a")).toMatchObject({
      name: "renamed",
      description: "mine",
    });
  });

  it("closes a workflow that is deleted elsewhere, and says so", () => {
    openA();
    load({ workflows: [workflow("b")] });
    expect(screen.getByText("open: nothing")).toBeTruthy();
    expect(toastInfo).toHaveBeenCalledTimes(1);
    expect(toastInfo.mock.calls[0]![0]).toBe('The workflow "a" was removed');
  });

  it("closes a workflow that is deleted here without a word", () => {
    openA();
    click("delete a");
    act(() => vi.advanceTimersByTime(10));
    expect(screen.getByText("open: nothing")).toBeTruthy();
    expect(toastInfo).not.toHaveBeenCalled();
  });

  it("closes with the project, also when the next one has the same id", () => {
    openA();
    act(() => {
      // As the loader does it: the content first, the project's id after.
      store().setWorkflows([workflow("a", { name: "of p2" })]);
      store().setProjectId("p2");
    });
    act(() => vi.advanceTimersByTime(10));
    expect(screen.getByText("open: nothing")).toBeTruthy();
    expect(toastInfo).not.toHaveBeenCalled();
  });

  it("stays open when an unsaved project gets its id", () => {
    useAutomationStore.setState({ projectId: null });
    openA();
    load({ projectId: "p1" });
    expect(screen.getByText("open: a")).toBeTruthy();
  });

  it("shows the action as it is now", () => {
    const action = (name: string) =>
      ({ id: "x", type: "CLICK", name, config: {}, position: [0, 0] }) as never;
    load({ workflows: [workflow("a", { actions: [action("one")] })] });
    openA();
    click("open action");
    expect(screen.getByText("action: one")).toBeTruthy();
    load({ workflows: [workflow("a", { actions: [action("two")] })] });
    expect(screen.getByText("action: two")).toBeTruthy();
    load({ workflows: [workflow("a")] });
    expect(screen.getByText("action: none")).toBeTruthy();
    expect(toastInfo.mock.calls[0]![0]).toBe('The action "two" was removed');
  });
});

it("the connection panel keeps what was typed, and shows the rest anew", () => {
  const onUpdate = vi.fn();
  const edge = (over: Partial<Connection>): EdgeInfo => ({
    sourceId: "x",
    sourceName: "x",
    targetId: "y",
    targetName: "y",
    connection: { action: "y", type: "main", index: 0, ...over },
    outputType: "main",
    outputIndex: 0,
    connectionIndex: 0,
  });
  const panel = (over: Partial<Connection>) => (
    <EdgePropertiesPanel
      edge={edge(over)}
      onUpdate={onUpdate}
      onClose={() => {}}
    />
  );
  const { rerender } = render(panel({ label: "old" }));
  fireEvent.change(screen.getByPlaceholderText(/Optional notes/), {
    target: { value: "mine" },
  });
  rerender(panel({ label: "theirs" }));
  fireEvent.click(screen.getByRole("button", { name: "Save Changes" }));
  expect(onUpdate.mock.calls[0]![0]).toMatchObject({
    label: "theirs",
    description: "mine",
  });
});

describe("other editors", () => {
  const context = (over: object = {}) => ({
    id: "c",
    name: "c",
    content: "text",
    category: null,
    tags: [],
    autoInclude: null,
    createdAt: "",
    modifiedAt: "",
    ...over,
  });

  it("a context keeps a colleague's change beside the user's own", () => {
    load({ contexts: [context()] });
    const { result } = renderHook(useContextsManager);
    act(() => result.current.handleOpenEdit(store().contexts[0]!));
    act(() =>
      result.current.setFormData({ ...result.current.formData, name: "mine" })
    );
    load({ contexts: [context({ content: "theirs" })] });
    act(() => result.current.handleSave());
    expect(store().contexts[0]).toMatchObject({
      name: "mine",
      content: "theirs",
    });
  });

  it("a context that is gone closes, and says so", () => {
    load({ contexts: [context()] });
    const { result } = renderHook(useContextsManager);
    act(() => result.current.handleOpenEdit(store().contexts[0]!));
    load({ contexts: [] });
    expect(result.current.editingContext).toBeNull();
    expect(toastInfo).toHaveBeenCalledTimes(1);
  });

  it("a mask is applied to the image as it is now", () => {
    const image = (over: object = {}) => ({
      id: "i",
      name: "i",
      url: "u",
      ...over,
    });
    load({ images: [image()] });
    const { result } = renderHook(useImageActions);
    act(() => result.current.handleEditMask(store().images[0]!));
    load({ images: [image({ name: "renamed" })] });
    act(() => result.current.handleSaveMask("masked", "mask"));
    expect(store().images[0]).toMatchObject({
      name: "renamed",
      url: "masked",
      mask: "mask",
    });
    expect(result.current.showMaskEditor).toBe(false);
  });

  it("chosen monitors survive a colleague's save", async () => {
    const states = (first: number) =>
      ["s1", "s2"].map((id) => ({
        id,
        name: id,
        stateImages: [{ monitors: [first] }],
      })) as never;
    const apply = vi.fn(async () => {});
    const { result, rerender } = renderHook(
      ({ shown }) => useBatchMonitorSettings(true, shown, apply, () => {}),
      { initialProps: { shown: states(0) } }
    );
    act(() => result.current.handleStateMonitorsChange("s1", [2]));
    rerender({ shown: states(1) });
    expect(result.current.stateMonitors).toEqual({ s1: [2], s2: [1] });
    await act(() => result.current.handleApply());
    expect(apply.mock.calls).toEqual([[["s1"], [2]]]);
  });

  it("an annotation is added to the screenshot as it is now", async () => {
    vi.stubGlobal(
      "Image",
      class {
        width = 10;
        height = 10;
        onload = () => {};
        set src(_: string) {
          setTimeout(() => this.onload(), 1);
        }
      }
    );
    const region = (id: string) => ({ id, name: id, bounds: {} });
    const shot = (...ids: string[]) => ({
      id: "shot",
      name: "shot",
      url: "u",
      regions: ids.map(region),
      locations: [],
    });
    load({ screenshots: [shot("r1")] });
    const { result } = renderHook(() => useScreenshotAnnotationState([]));
    act(() => vi.advanceTimersByTime(10));
    expect(result.current.selectedScreenshot?.id).toBe("shot");
    load({ screenshots: [shot("r1", "theirs")] });
    expect(result.current.openRegions.map(({ id }) => id)).toEqual([
      "r1",
      "theirs",
    ]);
    await act(() => result.current.handleRegionCreate(region("mine") as never));
    expect(store().screenshots[0]!.regions?.map(({ id }) => id)).toEqual([
      "r1",
      "theirs",
      "mine",
    ]);
    vi.unstubAllGlobals();
  });
});
