/**
 * The open canvas shows the workflow that is open, and an edit on either side
 * of it survives the other: the real builder, the real store and the real
 * React Flow. Only the surroundings of the page are stubbed.
 */

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AutomationContext } from "@/contexts/automation-context/context";
import type { AutomationContextType } from "@/contexts/automation-context/types";
import { createAction, type Workflow } from "@/lib/action-schema/action-types";
import { resetStore, useAutomationStore } from "@/stores/automation";
import { canvasNode, moveNode, settle, stubCanvasLayout } from "@/test/canvas";
import { AutomationBuilder } from "./AutomationBuilder";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  usePathname: () => "/automation-builder",
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/lib/runner-client", () => ({
  createRunnerClient: () => ({}),
  useRunnerClient: () => ({}),
}));
const sharing = vi.hoisted(() => ({
  collaborators: [],
  organizations: [],
  getMyPermission: async () => undefined,
}));
vi.mock("./hooks/useProjectSharing", () => ({
  useProjectSharing: () => sharing,
}));
const toast = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
}));
vi.mock("sonner", () => ({ toast, Toaster: () => null }));

beforeEach(() => {
  resetStore();
  toast.error.mockClear();
  stubCanvasLayout();
  // jsdom has no hit testing; React Flow asks it what lies under the pointer.
  document.elementFromPoint = () => null;
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  resetStore();
});

/** A workflow of TYPE actions `<id>-a`, `<id>-b`, ... at the given places. */
function workflow(
  id: string,
  name: string,
  places: Array<[number, number]>,
  connections: Workflow["connections"] = {}
): Workflow {
  return {
    id,
    name,
    version: "1.0.0",
    format: "graph",
    category: "Main",
    actions: places.map((place, i) => {
      const letter = "abcd"[i];
      return createAction("TYPE", { text: `text ${letter}` }, place, {
        id: `${id}-${letter}`,
      });
    }),
    connections,
    metadata: { viewMode: "graph" },
  };
}

const to = (...targets: string[]) => ({
  main: [
    targets.map((action) => ({ action, type: "main" as const, index: 0 })),
  ],
});

const first = () => workflow("wf-1", "First", [[100, 100]]);
const second = () => workflow("wf-2", "Second", [[400, 100]]);
/** a to b, with c beside them. */
const pair = () =>
  workflow(
    "wf-1",
    "First",
    [
      [100, 100],
      [400, 100],
      [400, 300],
    ],
    { "wf-1-a": to("wf-1-b") }
  );

/** The page's provider hands the builder the store. */
function Builder() {
  const store = useAutomationStore() as unknown as AutomationContextType;
  return (
    <AutomationContext.Provider value={store}>
      <AutomationBuilder />
    </AutomationContext.Provider>
  );
}

/** Open the builder on the first workflow, as a graph. */
async function openGraph(workflows: Workflow[] = [first(), second()]) {
  useAutomationStore.getState().setWorkflows(workflows);
  const { container } = render(
    <QueryClientProvider client={new QueryClient()}>
      <Builder />
    </QueryClientProvider>
  );
  fireEvent.click(await screen.findByText("First"));
  fireEvent.click(
    screen.getByTitle("Graph mode - Visual workflows with branching and loops")
  );
  await waitFor(() => expect(canvasNode(container, "wf-1-a")).not.toBeNull());
  return container;
}

const nodes = (container: HTMLElement) => [
  ...container.querySelectorAll<HTMLElement>(".react-flow__node"),
];

const stored = (id = "wf-1") =>
  useAutomationStore.getState().workflows.find((w) => w.id === id);

const storedAction = (id: string) =>
  stored()?.actions.find((action) => action.id === id);

const lines = (id: string) => stored()?.connections[id]?.main?.[0];

function typeText(before: string, after: string) {
  fireEvent.change(screen.getByDisplayValue(before), {
    target: { value: after },
  });
}

describe("the open canvas", () => {
  it("keeps an edit of the side panel when a node is moved", async () => {
    const container = await openGraph([pair()]);
    await moveNode(container, "wf-1-a");

    typeText("text a", "typed anew");
    await moveNode(container, "wf-1-b");

    expect(storedAction("wf-1-a")?.config).toMatchObject({
      text: "typed anew",
    });
  });

  it("keeps a moved node in place when its side panel is edited", async () => {
    const container = await openGraph();
    fireEvent.click(canvasNode(container, "wf-1-a")!);
    await moveNode(container, "wf-1-a");

    typeText("text a", "typed anew");
    await settle();

    expect(storedAction("wf-1-a")).toMatchObject({
      config: { text: "typed anew" },
      position: [120, 100],
    });
    expect(canvasNode(container, "wf-1-a")).toHaveClass("selected");
  });

  it("draws an action added after a move, and the next move keeps it", async () => {
    const container = await openGraph();
    await moveNode(container, "wf-1-a");

    fireEvent.click(
      screen.getByText("Click", {
        selector: ".palette-node-label, h4, span, div",
      })
    );
    await settle();
    expect(nodes(container)).toHaveLength(2);
    await moveNode(container, "wf-1-a");

    expect(stored()?.actions.map((a) => a.type)).toEqual(["TYPE", "CLICK"]);
  });

  it("shows another workflow after a move, and a move there stays there", async () => {
    const container = await openGraph();
    await moveNode(container, "wf-1-a");

    fireEvent.click(screen.getByText("Second"));
    await settle();
    expect(nodes(container).map((n) => n.dataset.id)).toEqual(["wf-2-a"]);
    await moveNode(container, "wf-2-a");

    expect(stored("wf-2")?.actions.map((a) => a.id)).toEqual(["wf-2-a"]);
  });

  it("closes the panel of a line when another workflow is opened", async () => {
    const container = await openGraph([pair(), second()]);
    fireEvent.click(line(container, "wf-1-a", "wf-1-b"));
    expect(screen.getByText("Edge Properties")).toBeInTheDocument();

    fireEvent.click(screen.getByText("Second"));
    await settle();

    expect(screen.queryByText("Edge Properties")).toBeNull();
  });

  it("redraws what Auto Layout moved, and the next move keeps it", async () => {
    const container = await openGraph([
      workflow("wf-1", "First", [
        [900, 100],
        [900, 900],
      ]),
    ]);
    const place = () => canvasNode(container, "wf-1-a")!.style.transform;
    const before = place();

    fireEvent.click(screen.getByTitle("Auto layout (Ctrl+L)"));
    await settle();
    const laidOut = storedAction("wf-1-a")!.position;
    expect(laidOut).not.toEqual([900, 100]);
    expect(place()).not.toBe(before);
    expect(place()).toBe(`translate(${laidOut[0]}px,${laidOut[1]}px)`);
    await moveNode(container, "wf-1-b");

    expect(storedAction("wf-1-a")?.position).toEqual(laidOut);
  });

  it("writes a drag once, when it ends", async () => {
    const container = await openGraph();
    let writes = 0;
    const unsubscribe = useAutomationStore.subscribe((state, previous) => {
      if (state.workflows !== previous.workflows) writes += 1;
    });
    const element = canvasNode(container, "wf-1-a")!;

    await act(async () => {
      fireEvent.mouseDown(element, pointer(100, 100));
      fireEvent.mouseMove(page(), pointer(160, 100));
    });
    await settle();
    await act(async () => {
      fireEvent.mouseMove(page(), pointer(220, 100));
    });
    await settle();
    expect(writes).toBe(0);
    await act(async () => {
      fireEvent.mouseUp(page(), pointer(220, 100));
    });
    await settle();

    unsubscribe();
    expect(writes).toBe(1);
    expect(storedAction("wf-1-a")?.position[0]).toBeGreaterThan(100);
  });
});

// ---------------------------------------------------------------------------
// Keys
// ---------------------------------------------------------------------------

/** Press `key` on `element`; false when the page kept the browser from acting. */
async function press(element: Element, key: string, ctrlKey = false) {
  let acted = true;
  await act(async () => {
    acted = fireEvent.keyDown(element, { key, ctrlKey });
  });
  await act(async () => {
    fireEvent.keyUp(element, { key, ctrlKey });
  });
  await settle();
  return acted;
}

const selected = (container: HTMLElement) =>
  nodes(container).filter((n) => n.classList.contains("selected"));

describe("a key in the graph editor", () => {
  it.each(["Backspace", "Delete"])(
    "%s in a field is the field's, and deletes no node",
    async (key) => {
      const container = await openGraph();
      fireEvent.click(canvasNode(container, "wf-1-a")!);

      const acted = await press(screen.getByDisplayValue("text a"), key);

      expect(acted).toBe(true);
      expect(nodes(container)).toHaveLength(1);
      expect(stored()?.actions).toHaveLength(1);
    }
  );

  it.each(["a", "f", "l"])("Ctrl+%s in a field is the field's", async (key) => {
    const container = await openGraph([pair()]);
    fireEvent.click(canvasNode(container, "wf-1-a")!);

    const acted = await press(screen.getByDisplayValue("text a"), key, true);

    expect(acted).toBe(true);
    expect(selected(container)).toHaveLength(1);
    expect(storedAction("wf-1-c")?.position).toEqual([400, 300]);
  });

  it.each(["Backspace", "Delete"])(
    "%s on the canvas deletes the selected node and its lines",
    async (key) => {
      const container = await openGraph([pair()]);
      fireEvent.click(canvasNode(container, "wf-1-b")!);
      expect(screen.getByText("Selected: TYPE")).toBeInTheDocument();

      await press(document.body, key);

      expect(stored()?.actions.map((a) => a.id)).toEqual(["wf-1-a", "wf-1-c"]);
      expect(stored()?.connections).toEqual({});
      expect(screen.queryByText("Selected: TYPE")).toBeNull();
    }
  );

  it("Ctrl+A on the canvas selects every node", async () => {
    const container = await openGraph([pair()]);

    await press(document.body, "a", true);

    expect(selected(container)).toHaveLength(3);
  });
});

// ---------------------------------------------------------------------------
// Lines
// ---------------------------------------------------------------------------

function line(container: HTMLElement, source: string, target: string): Element {
  const found = container.querySelector(
    `.react-flow__edge[aria-label="Edge from ${source} to ${target}"]`
  );
  if (!found) throw new Error(`no line ${source} to ${target}`);
  return found;
}

// d3-drag listens on `event.view`, which jsdom takes only as its own Window.
const page = () =>
  (globalThis as unknown as { jsdom: { window: Window } }).jsdom.window;

const pointer = (clientX: number, clientY: number) => ({
  clientX,
  clientY,
  button: 0,
  buttons: 1,
  view: page(),
});

/** Draw a line by clicking its two handles. */
async function connect(
  container: HTMLElement,
  source: string,
  target: string,
  output = "main-0"
) {
  const handle = (id: string, handleId: string) =>
    container.querySelector(
      `.react-flow__handle[data-nodeid="${id}"][data-handleid="${handleId}"]`
    )!;
  await act(async () => {
    fireEvent.click(handle(source, output));
    fireEvent.click(handle(target, "input-0"));
  });
  await settle();
}

/** Drag the target end of a line from the node at `from` onto the one at `to`. */
async function reconnect(
  container: HTMLElement,
  edge: Element,
  from: [number, number],
  to: [number, number]
) {
  // Every element measures 200 by 80, so a handle's middle is there. Read at
  // each event: React Flow pans while a line is dragged.
  const at = ([fx, fy]: [number, number]) => {
    const { transform } = container.querySelector<HTMLElement>(
      ".react-flow__viewport"
    )!.style;
    const [x = 0, y = 0, zoom = 1] = (transform.match(/-?[\d.]+/g) ?? []).map(
      Number
    );
    return pointer((fx + 100) * zoom + x, (fy + 40) * zoom + y);
  };
  const end = edge.querySelector(".react-flow__edgeupdater-target")!;
  await act(async () => {
    fireEvent.mouseDown(end, at(from));
  });
  await act(async () => {
    fireEvent.mouseMove(page().document, at([from[0] + 50, from[1]]));
  });
  await act(async () => {
    fireEvent.mouseMove(page().document, at(to));
  });
  await act(async () => {
    fireEvent.mouseUp(page().document, at(to));
  });
  await settle();
}

function typeLabel(text: string) {
  fireEvent.change(
    screen.getByPlaceholderText("e.g., Success, Login Failed, Retry"),
    { target: { value: text } }
  );
  fireEvent.click(screen.getByRole("button", { name: "Save Changes" }));
}

const WORDS = { label: "kept", description: "why", weight: 40 };

/** `pair`, whose one line has words. */
function worded() {
  const workflow = pair();
  Object.assign(workflow.connections["wf-1-a"]!.main![0]![0]!, WORDS);
  return workflow;
}

describe("a line of the canvas", () => {
  it("takes words when it was loaded in the second place of its output", async () => {
    const two = pair();
    two.connections = { "wf-1-a": to("wf-1-b", "wf-1-c") };
    const container = await openGraph([two]);

    fireEvent.click(line(container, "wf-1-a", "wf-1-c"));
    typeLabel("second");

    expect(lines("wf-1-a")?.map((c) => c.label)).toEqual([undefined, "second"]);
  });

  it("takes words when it was just drawn", async () => {
    const container = await openGraph([pair()]);
    await connect(container, "wf-1-b", "wf-1-c");

    fireEvent.click(line(container, "wf-1-b", "wf-1-c"));
    typeLabel("new words");

    expect(lines("wf-1-b")).toEqual([
      { action: "wf-1-c", type: "main", index: 0, label: "new words" },
    ]);
  });

  const moveLine = (container: HTMLElement) =>
    reconnect(
      container,
      line(container, "wf-1-a", "wf-1-b"),
      [400, 100],
      [400, 300]
    );

  it("keeps its words when it is moved", async () => {
    const container = await openGraph([worded()]);

    await moveLine(container);

    expect(lines("wf-1-a")).toEqual([
      { action: "wf-1-c", type: "main", index: 0, ...WORDS },
    ]);
  });

  it("opens its panel and takes words after it was moved", async () => {
    const container = await openGraph([worded()]);
    await moveLine(container);

    fireEvent.click(line(container, "wf-1-a", "wf-1-c"));
    typeLabel("new words");

    expect(lines("wf-1-a")).toEqual([
      expect.objectContaining({ action: "wf-1-c", label: "new words" }),
    ]);
  });

  const two = () => {
    const workflow = pair();
    workflow.connections = { "wf-1-a": to("wf-1-b", "wf-1-c") };
    return workflow;
  };
  const panel = () => screen.queryByText("Edge Properties");

  it("closes its panel when it is deleted, and its neighbour stays", async () => {
    const container = await openGraph([two()]);
    fireEvent.click(line(container, "wf-1-a", "wf-1-b"));
    expect(panel()).toBeInTheDocument();

    await press(document.body, "Delete");

    expect(panel()).toBeNull();
    expect(lines("wf-1-a")?.map((c) => c.action)).toEqual(["wf-1-c"]);
  });

  it("closes its panel when it is moved", async () => {
    const container = await openGraph([worded()]);
    fireEvent.click(line(container, "wf-1-a", "wf-1-b"));

    await moveLine(container);

    expect(panel()).toBeNull();
  });

  it("keeps its panel when its neighbour is deleted, and takes the words", async () => {
    const container = await openGraph([two()]);
    fireEvent.click(line(container, "wf-1-a", "wf-1-c"));

    // The button on a line, which does not select it
    act(() => {
      window.dispatchEvent(
        new CustomEvent("delete-edge", {
          detail: { edgeId: "wf-1-a-main-0-wf-1-b-0" },
        })
      );
    });
    await settle();
    typeLabel("mine");

    expect(lines("wf-1-a")?.map((c) => [c.action, c.label])).toEqual([
      ["wf-1-c", "mine"],
    ]);
  });

  it("takes words twice in the same panel", async () => {
    const container = await openGraph([two()]);
    fireEvent.click(line(container, "wf-1-a", "wf-1-c"));

    typeLabel("first");
    typeLabel("second");

    expect(lines("wf-1-a")?.map((c) => c.label)).toEqual([undefined, "second"]);
  });

  it("may be dropped where it was", async () => {
    const container = await openGraph([worded()]);

    await reconnect(
      container,
      line(container, "wf-1-a", "wf-1-b"),
      [400, 100],
      [400, 100]
    );

    expect(toast.error).not.toHaveBeenCalled();
    expect(lines("wf-1-a")).toEqual([
      { action: "wf-1-b", type: "main", index: 0, ...WORDS },
    ]);
  });

  const labels = (container: HTMLElement) =>
    container.querySelector(".react-flow__edgelabel-renderer")!.textContent;

  it("out of a loop says whether it repeats or leaves", async () => {
    const looped = pair();
    looped.actions[0] = {
      ...looped.actions[0]!,
      type: "LOOP",
      config: { loopType: "FOR", iterations: 2, actions: [] },
    };
    looped.connections = {
      "wf-1-a": {
        main: [...to("wf-1-b").main, ...to("wf-1-c").main],
      },
    };

    expect(labels(await openGraph([looped]))).toBe("loopexit");
  });

  it("can be drawn out of a loop's exit", async () => {
    const looped = pair();
    looped.actions[0] = {
      ...looped.actions[0]!,
      type: "LOOP",
      config: { loopType: "FOR", iterations: 2, actions: [] },
    };
    const container = await openGraph([looped]);

    await connect(container, "wf-1-a", "wf-1-c", "main-1");

    expect(toast.error).not.toHaveBeenCalled();
    expect(stored()?.connections["wf-1-a"]?.main?.[1]).toEqual([
      { action: "wf-1-c", type: "main", index: 0 },
    ]);
  });

  it("out of a switch names its case, loaded or drawn", async () => {
    const switched = pair();
    switched.actions[0] = {
      ...switched.actions[0]!,
      type: "SWITCH",
      config: { expression: "x", cases: [{ value: 0, actions: [] }] },
    };
    const container = await openGraph([switched]);
    expect(labels(container)).toBe("0");

    await connect(container, "wf-1-a", "wf-1-c");

    expect(labels(container)).toBe("00");
  });
});
