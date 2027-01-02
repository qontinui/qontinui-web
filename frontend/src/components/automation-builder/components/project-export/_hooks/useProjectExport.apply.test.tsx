/**
 * "Apply" in the dialog for missing monitors: the project is checked and
 * exported as it was just written. The validator and the dialog are the real
 * ones, and the store renders again after a write, as the real one does.
 */
import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
} from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { create } from "zustand";
import type { State } from "@/contexts/automation-context/types";

const size = { width: 1920, height: 1080 };
vi.mock("@/hooks/useRunnerMonitors", () => ({
  useRunnerMonitors: () => ({
    monitors: [
      { index: 0, x: 0, y: 0, ...size },
      { index: 1, x: 1920, y: 100, ...size },
    ],
    isRunnerConnected: true,
  }),
}));
const toast = vi.hoisted(() => ({
  success: vi.fn(),
  warning: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
  dismiss: vi.fn(),
}));
vi.mock("sonner", () => ({ toast }));

interface Project {
  states: State[];
  workflows: object[];
  updateState: (state: State) => void;
}
const useProject = create<Project>((set) => ({
  states: [],
  workflows: [],
  updateState: (state) =>
    set(({ states }) => ({
      states: states.map((s) => (s.id === state.id ? state : s)),
    })),
}));
vi.mock("@/contexts/automation-context", () => ({
  useAutomation: () => ({
    projectName: "Project",
    images: [],
    transitions: [],
    categories: [],
    screenshots: [],
    settings: {},
    ...useProject(),
  }),
}));
const exporter = vi.hoisted(() => ({
  exportConfiguration: vi.fn(),
  downloadConfiguration: vi.fn(),
}));
vi.mock("@/lib/config-exporter", () => ({
  ConfigExporter: class {
    exportConfiguration = exporter.exportConfiguration;
    downloadConfiguration = exporter.downloadConfiguration;
  },
}));
const rag = vi.hoisted(() => ({
  isRunnerConnected: vi.fn(),
  startRAGSetup: vi.fn(),
}));
vi.mock("@/services/rag-setup-service", () => ({
  useRAGSetupService: () => rag,
}));
const runnerClient = vi.hoisted(() => ({ loadConfig: vi.fn() }));
vi.mock("@/lib/runner-client", () => ({
  useRunnerClient: () => runnerClient,
}));
vi.mock("@/lib/runner", () => ({
  useRunnerPoll: vi.fn(),
  useRunnerTarget: () => null,
}));
vi.mock("@/contexts/active-runner-context", () => ({
  useNewWorkRefusal: () => null,
}));

import {
  MissingMonitorsDialog,
  type MonitorUpdate,
} from "@/components/export/MissingMonitorsDialog";
import { useProjectExport } from "./useProjectExport";

const text = (id: string) => ({ id, name: `Text ${id}`, value: "" });
const region = (over = {}) => ({
  id: "menu",
  name: "Menu",
  x: 1930,
  y: 120,
  width: 40,
  height: 20,
  ...over,
});
const assign = (
  elementType: MonitorUpdate["elementType"],
  elementId: string,
  monitors = [1]
): MonitorUpdate => ({ stateId: "s", elementType, elementId, monitors });

function project(elements: object, workflows: object[] = []) {
  useProject.setState({
    workflows,
    states: [
      { id: "s", name: "State", stateImages: [], ...elements },
    ] as unknown as State[],
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  exporter.exportConfiguration.mockResolvedValue({ metadata: {} });
  rag.isRunnerConnected.mockResolvedValue(false);
});

/** Exports, which opens the dialog, and applies the updates one by one. */
async function exportAndApply(
  applied: MonitorUpdate[][],
  loadToRunner?: boolean
) {
  const { result } = renderHook(() => useProjectExport(true));
  await act(() => result.current.handleExport(loadToRunner));
  expect(result.current.showMonitorDialog).toBe(true);
  expect(exporter.exportConfiguration).not.toHaveBeenCalled();
  vi.clearAllMocks();
  for (const updates of applied) {
    await act(async () => {
      result.current.setShowMonitorDialog(false);
      result.current.handleApplyMonitorUpdates(updates);
      await new Promise((resolve) => setTimeout(resolve, 150));
    });
  }
  return result;
}

it("exports the project with the last missing display that it was given", async () => {
  project({ strings: [text("a")] });
  const result = await exportAndApply([[assign("string", "a")]]);

  expect(toast.warning).not.toHaveBeenCalled();
  expect(toast.success).toHaveBeenCalledWith(
    "All elements now have monitors assigned"
  );
  expect(result.current.showMonitorDialog).toBe(false);
  expect(exporter.exportConfiguration).toHaveBeenCalledTimes(1);
  const exported = exporter.exportConfiguration.mock.calls[0]![2] as State[];
  expect(exported[0]!.strings).toEqual([{ ...text("a"), monitors: [1] }]);
});

it("does not load what was only to be exported", async () => {
  project({ strings: [text("a")] });
  await exportAndApply([[assign("string", "a")]], false);
  expect(exporter.downloadConfiguration).toHaveBeenCalledTimes(1);
  expect(rag.isRunnerConnected).not.toHaveBeenCalled();
  expect(rag.startRAGSetup).not.toHaveBeenCalled();
  expect(runnerClient.loadConfig).not.toHaveBeenCalled();
});

it("starts the RAG setup if the export was to do that", async () => {
  project({ strings: [text("a")] });
  await exportAndApply([[assign("string", "a")]], true);
  expect(rag.isRunnerConnected).toHaveBeenCalledTimes(1);
});

it("still reports a region on all displays as invalid", async () => {
  project({ regions: [region()] });
  const result = await exportAndApply([[assign("region", "menu", [-1])]]);
  expect(result.current.monitorValidationErrors).toEqual([
    expect.objectContaining({ elementId: "menu", error: "invalid" }),
  ]);
  expect(result.current.showMonitorDialog).toBe(true);
  expect(exporter.exportConfiguration).not.toHaveBeenCalled();
});

it("does not export a project with another error", async () => {
  project({ strings: [text("a")] }, [
    {
      id: "w",
      name: "Workflow",
      actions: [{ id: "x", type: "FIND", config: {} }],
      connections: {},
    },
  ]);
  const result = await exportAndApply([[assign("string", "a")]]);
  expect(result.current.showMonitorDialog).toBe(false);
  expect(result.current.validationErrors).toContainEqual(
    expect.stringContaining("no target configured")
  );
  expect(toast.error).toHaveBeenCalledWith(
    "Validation failed",
    expect.anything()
  );
  expect(exporter.exportConfiguration).not.toHaveBeenCalled();
});

describe("a place that is to be checked first", () => {
  const expectHeldBack = (named: string) => {
    expect(toast.warning).toHaveBeenLastCalledWith(
      "Displays set. Not exported yet",
      {
        id: "displays-set-not-exported",
        description: `Check ${named}, then export.`,
        duration: Infinity,
        closeButton: true,
      }
    );
    expect(exporter.exportConfiguration).not.toHaveBeenCalled();
  };
  const notExported = async (applied: MonitorUpdate[][], named: string) => {
    const result = await exportAndApply(applied);
    expect(result.current.showMonitorDialog).toBe(false);
    expectHeldBack(named);
    return result;
  };

  it("is named and not exported after its first display", async () => {
    project({ regions: [region()] });
    const result = await notExported(
      [[assign("region", "menu")]],
      "Menu (State)"
    );
    expect(toast.warning).toHaveBeenCalledWith(
      "1 region was given a display for the first time",
      { description: expect.stringContaining("Check the place of Menu.") }
    );

    // The user has checked it and exports again
    toast.dismiss.mockClear();
    await act(() => result.current.handleExport());
    expect(toast.dismiss).toHaveBeenCalledWith("displays-set-not-exported");
    expect(exporter.exportConfiguration).toHaveBeenCalledTimes(1);
  });

  it("is told apart from one of the same name in another state", async () => {
    const regions = [region({ name: "Region 1" })];
    useProject.setState({
      workflows: [],
      states: ["Login", "Home"].map((name) => ({
        id: name,
        name,
        stateImages: [],
        regions,
      })) as unknown as State[],
    });
    await notExported(
      [
        ["Login", "Home"].map((stateId) => ({
          ...assign("region", "menu"),
          stateId,
        })),
      ],
      "Region 1 (Login), Region 1 (Home)"
    );
  });

  it("is not forgotten when another display is given last", async () => {
    project({ regions: [region()], strings: [text("a")] });
    await notExported(
      [[assign("region", "menu")], [assign("string", "a")]],
      "Menu (State)"
    );
  });

  it("is not forgotten when the user cancels in between", async () => {
    project({ regions: [region()], strings: [text("a")] });
    const result = await exportAndApply([[assign("region", "menu")]]);
    act(() => result.current.setShowMonitorDialog(false));
    await act(() => result.current.handleExport());
    await act(async () =>
      result.current.handleApplyMonitorUpdates([assign("string", "a")])
    );
    expectHeldBack("Menu (State)");

    await act(() => result.current.handleExport());
    expect(exporter.exportConfiguration).toHaveBeenCalledTimes(1);
  });

  it("holds back the export for a search region off its display", async () => {
    project({
      stateImages: [
        {
          id: "image",
          name: "Image",
          patterns: [],
          searchRegions: [region({ x: 5, y: 5 })],
        },
      ],
    });
    await notExported([[assign("image", "image")]], "Image (State)");
  });

  it("names the StateImage whose pixels got their first display", async () => {
    project({
      stateImages: [
        {
          id: "image",
          name: "Image",
          patterns: [
            {
              id: "p",
              searchRegions: [region({ x: 100, frameUnknown: true })],
            },
          ],
        },
      ],
    });
    await notExported([[assign("image", "image")]], "Image (State)");
    expect(toast.warning).toHaveBeenCalledWith(
      "1 search region was given a display for the first time",
      {
        description: expect.stringContaining(
          'now count from Display 1, because the display of the screenshot is not known. Check the place of "Menu" on "Image".'
        ),
      }
    );
    const [image] = useProject.getState().states[0]!.stateImages;
    expect(image!.patterns[0]!.searchRegions[0]!.x).toBe(100);
  });

  it("converts and exports an absolute region of web extraction", async () => {
    project({
      stateImages: [
        {
          id: "image",
          name: "Image",
          patterns: [],
          searchRegions: [region()],
        },
      ],
    });
    await exportAndApply([[assign("image", "image")]]);
    const [image] = useProject.getState().states[0]!.stateImages;
    expect(image!.searchRegions![0]).toMatchObject({ x: 10, y: 20 });
    expect(exporter.exportConfiguration).toHaveBeenCalledTimes(1);
  });

  it("does not hold back a place that was converted", async () => {
    project({ regions: [region({ monitors: [] })] });
    await exportAndApply([[assign("region", "menu")]]);
    expect(exporter.exportConfiguration).toHaveBeenCalledTimes(1);
  });
});

it("keeps the dialog open with the one element that is still missing", async () => {
  project({ strings: [text("a"), text("b")] });
  function Export() {
    const hook = useProjectExport(true);
    return (
      <>
        <button onClick={() => void hook.handleExport()}>Export</button>
        <MissingMonitorsDialog
          open={hook.showMonitorDialog}
          onOpenChange={hook.setShowMonitorDialog}
          errors={hook.monitorValidationErrors}
          onApply={hook.handleApplyMonitorUpdates}
        />
      </>
    );
  }
  render(<Export />);
  await act(async () => fireEvent.click(screen.getByText("Export")));
  expect(screen.getByText("Text b")).toBeVisible();

  // No display is chosen yet
  expect(screen.getByText("NO HARDWARE SELECTED")).toBeVisible();
  await act(async () =>
    fireEvent.click(screen.getByRole("button", { name: /Primary|Display 0/ }))
  );
  await act(async () => fireEvent.click(screen.getByText("Text a")));
  await act(async () => fireEvent.click(screen.getByText(/Apply to 1/)));
  expect(screen.getByText("Monitor Assignment Required")).toBeVisible();
  expect(screen.queryByText("Text a")).toBeNull();
  expect(screen.getByText("Text b")).toBeVisible();
  expect(toast.success).toHaveBeenCalledWith(
    "Applied monitors to 1 element(s)",
    {
      description: "Display 0",
    }
  );

  await act(async () =>
    fireEvent.click(screen.getByRole("button", { name: /Primary|Display 0/ }))
  );
  await act(async () => fireEvent.click(screen.getByText("Text b")));
  await act(async () => fireEvent.click(screen.getByText(/Apply to 1/)));
  expect(screen.queryByText("Monitor Assignment Required")).toBeNull();
  expect(exporter.exportConfiguration).toHaveBeenCalledTimes(1);
});

it("gives only the display that is chosen in the dialog", async () => {
  const onApply = vi.fn();
  render(
    <MissingMonitorsDialog
      open
      onOpenChange={vi.fn()}
      errors={[
        {
          stateId: "s",
          stateName: "State",
          elementType: "image",
          elementId: "image",
          elementName: "Image",
          error: "missing",
        },
      ]}
      onApply={onApply}
    />
  );
  await act(async () => fireEvent.click(screen.getByText("Image")));
  const apply = screen.getByRole("button", { name: /Apply to 1/ });
  expect(apply).toBeDisabled();
  await act(async () =>
    fireEvent.click(screen.getByRole("button", { name: /Display 1/ }))
  );
  await act(async () => fireEvent.click(apply));
  expect(onApply).toHaveBeenCalledWith([
    expect.objectContaining({ monitors: [1] }),
  ]);
});
