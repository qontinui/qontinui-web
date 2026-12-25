/**
 * The Explorer's tab contract, walked by Spec CI's own ids.
 *
 * Like the sibling `page.specSelectors.test.tsx` files, this READS the
 * committed `specs/pages/digital-twin/state-machine.derived.json` at test time
 * and holds no copy of its ids: it resolves every `id` criterion of the
 * initial-render states, then walks every transition in spec order — on one
 * page load, as Spec CI does — with the spec's own route-stub bodies as the
 * data. The two `role: heading` criteria are not checked here: they resolve
 * through content discovery rather than an id, and one of them is the Ask the
 * Twin panel, which this file mocks out.
 *
 * The UI Bridge is modelled as the registry Spec CI's matcher reads: an id
 * resolves to the element its `useUIElement` ref is attached to, and only while
 * that element is mounted. Two mounted elements registering one id fail the
 * test, because the real registry cannot tell them apart. That is what makes
 * the Lifecycle tab's contract checkable: switching to it mounts the stage
 * pipeline while UNMOUNTING the matrix (Radix Tabs unmounts inactive content),
 * so the two views register different ids for the same row and never collide.
 *
 * The Twin map (the default tab since plan
 * `2026-10-23-console-presentation-spaces` Phase 5) reads the work-unit list;
 * its mock answers with the spec's own `/operations/plans` stub, walked to its
 * one page — exactly what `useTwinWorkUnits` returns for that body.
 *
 * A jsdom render is not a browser and is not the Spec CI executor; Spec CI's
 * own run stays the authoritative check.
 */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { useEffect } from "react";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CoordPlanRow } from "@/components/admin/coord/planStatus";
import type { WalkOutcome } from "@/app/(app)/admin/coord/work-units/planWalk";
import type { SubspacesProbeResponse, TwinCatalogResponse } from "./_lib/types";

const state = vi.hoisted(() => ({
  /** The work-unit walk the Twin map reads (`useTwinWorkUnits`). */
  workUnits: undefined as unknown,
  probe: {
    data: undefined as SubspacesProbeResponse | undefined,
    isLoading: false,
    isError: false,
    error: null as unknown,
  },
  /** coord's served catalog — the declaration the matrix joins to. */
  catalog: undefined as TwinCatalogResponse | undefined,
  /** Raw verdict bodies by sub-space id (the drawer's `useSubspaceRaw`). */
  rawById: {} as Record<string, unknown>,
  /** The delivery verdict body a submitted lookup resolves to. */
  delivery: undefined as unknown,
  /** The UI Bridge registry: the mounted element per id. */
  registry: new Map<string, HTMLElement>(),
  /** Ids registered by two mounted elements at once. */
  duplicates: [] as string[],
  /** Every draft the page handed the (mocked) Ask the Twin panel. */
  askDrafts: [] as string[],
  /** How often the (mocked) panel took up a request to bring the focus to it. */
  askFocusRequests: 0,
}));

vi.mock("./_hooks/useDigitalTwinSubspaces", () => ({
  useDigitalTwinSubspaces: () => state.probe,
}));
vi.mock("./_hooks/useTwinCatalog", () => ({
  useTwinCatalog: () => ({
    data: state.catalog,
    isLoading: false,
    isError: false,
    error: null,
  }),
}));
vi.mock("./_hooks/useSubspaceRaw", () => ({
  useSubspaceRaw: (id: string | null, enabled: boolean) => ({
    data: enabled && id ? state.rawById[id] : undefined,
    isLoading: false,
    isError: false,
    error: null,
  }),
}));
vi.mock("./_hooks/useTwinWorkUnits", () => ({
  useTwinWorkUnits: () => ({
    data: state.workUnits,
    isLoading: false,
    isError: false,
    error: null,
    dataUpdatedAt: Date.parse("2026-10-23T12:00:00Z"),
    errorUpdatedAt: 0,
  }),
}));
// Spec CI runs with no connected runner, so the app twin has no device.
vi.mock("./_hooks/useAppTwin", () => {
  const idle = {
    data: undefined,
    isLoading: false,
    isError: false,
    error: null,
    dataUpdatedAt: 0,
    errorUpdatedAt: 0,
  };
  return {
    useAppTwin: () => ({
      deviceId: null,
      online: true,
      apps: idle,
      graph: idle,
    }),
  };
});
vi.mock("./_hooks/useDeliveryVerdict", () => ({
  useDeliveryVerdict: (slug: string) => ({
    data: slug.trim() ? state.delivery : undefined,
    isLoading: false,
    isError: false,
    error: null,
    isFetching: false,
  }),
}));
vi.mock("@qontinui/ui-bridge/react", () => ({
  useUIElement: ({ id }: { id: string }) => ({
    ref: (el: HTMLElement | null) => {
      if (!el) {
        state.registry.delete(id);
        return;
      }
      const prior = state.registry.get(id);
      if (prior && prior !== el && prior.isConnected) {
        state.duplicates.push(id);
      }
      state.registry.set(id, el);
    },
  }),
}));
// Panels no transition drives and no `id` criterion names: coord's catalog,
// and the runner-only Ask the Twin and UI Bridge panels (Spec CI runs with no
// connected runner).
vi.mock("./_components/TwinCatalog", () => ({
  TwinCatalog: () => <div data-testid="catalog-stand-in" />,
}));
vi.mock("./_components/AskTheTwin", () => ({
  AskTheTwin: function AskTheTwinStandIn({
    draft,
    focusRequested,
    onFocusHandled,
  }: {
    draft?: string | null;
    focusRequested?: boolean;
    onFocusHandled?: () => void;
  }) {
    if (draft) state.askDrafts.push(draft);
    // One-shot, as the real panel takes it up.
    useEffect(() => {
      if (!focusRequested) return;
      state.askFocusRequests += 1;
      onFocusHandled?.();
    }, [focusRequested, onFocusHandled]);
    return <div data-testid="ask-stand-in" />;
  },
}));
vi.mock("./_components/UiBridgePanel", () => ({ UiBridgePanel: () => null }));

import DigitalTwinPage from "./page";

interface SpecAction {
  type: string;
  target: { id: string };
  params?: { text?: string };
  waitAfter?: { type: string; query?: { id: string } };
}
interface DerivedSpec {
  states: {
    id: string;
    assertions: { id: string; target?: { criteria?: { id?: string } } }[];
  }[];
  transitions: { id: string; actions: SpecAction[] }[];
  metadata: { routeStubs: { urlPattern: string; body: unknown }[] };
}

const SPEC: DerivedSpec = JSON.parse(
  readFileSync(
    resolve(
      __dirname,
      "../../../../specs/pages/digital-twin/state-machine.derived.json"
    ),
    "utf-8"
  )
);

/** The body the spec stubs `urlPattern` with. */
function stubBody(urlPattern: string): unknown {
  const stub = SPEC.metadata.routeStubs.find(
    (s) => s.urlPattern === urlPattern
  );
  if (!stub) throw new Error(`the spec stubs no route ${urlPattern}`);
  return stub.body;
}

/** Every `id` criterion the initial-render states assert. */
function initialRenderIds(stateId?: string): string[] {
  return SPEC.states
    .filter((s) => stateId === undefined || s.id === stateId)
    .flatMap((s) => s.assertions)
    .map((a) => a.target?.criteria?.id)
    .filter((id): id is string => id !== undefined);
}

function isMounted(id: string): boolean {
  return state.registry.get(id)?.isConnected === true;
}

/** The mounted element the registry holds for `id`; throws when none is. */
function registered(id: string): HTMLElement {
  const el = state.registry.get(id);
  if (!el?.isConnected) throw new Error(`no mounted UI Bridge element ${id}`);
  return el;
}

/** Perform one spec action, then wait for its `waitAfter` element to come or go. */
async function perform(
  user: ReturnType<typeof userEvent.setup>,
  action: SpecAction
): Promise<void> {
  const target = registered(action.target.id);
  if (action.type === "click") {
    await user.click(target);
  } else if (action.type === "type") {
    await user.type(target, action.params?.text ?? "");
  } else {
    throw new Error(`this walker does not perform "${action.type}" actions`);
  }
  const wait = action.waitAfter;
  // An idle wait lets React flush, which `user` already did.
  if (!wait || wait.type === "idle") return;
  const awaited = wait.query?.id;
  if (!awaited || (wait.type !== "element" && wait.type !== "vanish")) {
    throw new Error(`this walker does not wait for "${wait.type}"`);
  }
  await waitFor(() =>
    expect(isMounted(awaited), awaited).toBe(wait.type === "element")
  );
}

beforeEach(() => {
  state.probe = {
    data: stubBody(
      "**/api/v1/digital-twin/subspaces"
    ) as SubspacesProbeResponse,
    isLoading: false,
    isError: false,
    error: null,
  };
  state.catalog = stubBody(
    "**/api/v1/digital-twin/catalog"
  ) as TwinCatalogResponse;
  state.rawById = {
    schema: stubBody("**/api/v1/digital-twin/subspace/schema/raw"),
  };
  state.delivery = stubBody("**/api/v1/digital-twin/delivery/verdict**");
  // One page with no next_cursor: the walk reads it and stops, complete.
  const plans = stubBody("**/api/v1/operations/plans**") as {
    work_units: CoordPlanRow[];
    next_cursor: unknown;
  };
  expect(plans.next_cursor).toBeNull();
  state.workUnits = {
    kind: "complete",
    rows: plans.work_units,
    bodySignal: null,
    pages: 1,
  } satisfies WalkOutcome;
  state.registry.clear();
  state.duplicates = [];
  state.askDrafts = [];
  state.askFocusRequests = 0;
});

/** The page's one scrolling element, which holds the open tab's content. */
function scrollPane(): HTMLElement {
  const panes = document.querySelectorAll<HTMLElement>(
    '[data-slot="scroll-area-viewport"]'
  );
  expect(panes).toHaveLength(1);
  return panes[0]!;
}

const TAB_IDS = [
  "digital-twin-tab-twin-map",
  "digital-twin-tab-completeness",
  "digital-twin-tab-lifecycle",
  "digital-twin-tab-delivery",
  "digital-twin-tab-ui-bridge",
];

/** The matrix cell ids mounted right now (`digital-twin-cell-<id>`). */
function mountedMatrixCells(): string[] {
  return Array.from(state.registry.keys()).filter(
    (id) => /^digital-twin-cell-/.test(id) && isMounted(id)
  );
}

describe("DigitalTwinPage tabs", () => {
  it("orders the tabs Twin map, Completeness, Lifecycle, Delivery, UI Bridge", () => {
    render(<DigitalTwinPage />);
    expect(screen.getAllByRole("tab").map((t) => t.textContent)).toEqual([
      "Twin map",
      "Completeness",
      "Lifecycle",
      "Delivery",
      "UI Bridge",
    ]);
  });

  it("opens on the Twin map, with the matrix one click away", async () => {
    const user = userEvent.setup();
    render(<DigitalTwinPage />);
    expect(screen.getByRole("tab", { name: "Twin map" })).toHaveAttribute(
      "aria-selected",
      "true"
    );
    expect(isMounted("digital-twin-aspect-environment")).toBe(true);
    expect(mountedMatrixCells()).toEqual([]);

    await user.click(registered("digital-twin-tab-completeness"));
    await waitFor(() =>
      expect(isMounted("digital-twin-cell-schema")).toBe(true)
    );
    expect(isMounted("digital-twin-aspect-environment")).toBe(false);
  });

  it("registers every id the spec's initial-render states assert", () => {
    render(<DigitalTwinPage />);
    const ids = initialRenderIds();
    expect(ids.length).toBeGreaterThan(0);
    expect(ids.filter((id) => !isMounted(id))).toEqual([]);
    expect(state.duplicates).toEqual([]);
  });

  it("walks every Spec CI transition in spec order, by the spec's own ids", async () => {
    // Opening an aspect runs first, on the initial render; the Lifecycle
    // tab's transition is one of the tab switches, all ahead of the drawer.
    const order = SPEC.transitions.map((t) => t.id);
    expect(order[0]).toBe("digital-twin-aspect-open");
    expect(order).toContain("digital-twin-lifecycle-view");
    expect(order.indexOf("digital-twin-lifecycle-view")).toBeLessThan(
      order.indexOf("digital-twin-open-drawer")
    );
    expect(order.at(-1)).toBe("digital-twin-open-drawer");

    const user = userEvent.setup();
    render(<DigitalTwinPage />);
    for (const transition of SPEC.transitions) {
      for (const action of transition.actions) {
        await perform(user, action);
      }
    }
    expect(state.duplicates).toEqual([]);
  });

  it("unmounts the matrix while Lifecycle is open, so no row's id is registered twice", async () => {
    const lifecycle = SPEC.transitions.find(
      (t) => t.id === "digital-twin-lifecycle-view"
    )!;
    const user = userEvent.setup();
    render(<DigitalTwinPage />);

    // The matrix mounts on the Completeness tab: note its cells' ids.
    await user.click(registered("digital-twin-tab-completeness"));
    await waitFor(() =>
      expect(isMounted("digital-twin-cell-schema")).toBe(true)
    );
    const matrixIds = mountedMatrixCells();
    expect(matrixIds.length).toBeGreaterThan(0);

    // The transition's first action switches to the Lifecycle tab.
    await perform(user, lifecycle.actions[0]!);
    for (const id of matrixIds) {
      // The matrix cell is gone, and its row is present under stage-scoped ids.
      expect(isMounted(id), id).toBe(false);
      const row = id.replace(/^digital-twin-cell-/, "");
      const scoped = Array.from(state.registry.keys()).filter((key) =>
        new RegExp(`^digital-twin-stage-[a-z]+-cell-${row}$`).test(key)
      );
      expect(scoped.length, row).toBeGreaterThan(0);
    }
    expect(state.duplicates).toEqual([]);
  });
});

describe("DigitalTwinPage's scrolling pane", () => {
  it("lays every tab's content out at its own width, so nothing is cut off beside it", async () => {
    const user = userEvent.setup();
    render(<DigitalTwinPage />);
    for (const id of TAB_IDS) {
      await user.click(registered(id));
      expect(scrollPane(), id).toHaveClass("[&>div]:!block");
    }
  });

  it("opens each tab at its top, however far the last one was scrolled", async () => {
    const user = userEvent.setup();
    render(<DigitalTwinPage />);
    for (const id of [...TAB_IDS.slice(1), TAB_IDS[0]!]) {
      scrollPane().scrollTop = 400;
      expect(scrollPane().scrollTop).toBe(400);
      await user.click(registered(id));
      expect(scrollPane().scrollTop, id).toBe(0);
    }
  });

  it("puts Ask the Twin before the catalogue on the Completeness tab", async () => {
    const user = userEvent.setup();
    render(<DigitalTwinPage />);
    await user.click(registered("digital-twin-tab-completeness"));
    expect(
      screen
        .getByTestId("ask-stand-in")
        .compareDocumentPosition(screen.getByTestId("catalog-stand-in")) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).not.toBe(0);
  });
});

describe("DigitalTwinPage's controls beside the tabs", () => {
  it("are on every tab, outside the scrolling pane and outside the tablist", async () => {
    const user = userEvent.setup();
    render(<DigitalTwinPage />);
    for (const id of TAB_IDS) {
      await user.click(registered(id));
      for (const [control, name] of [
        ["digital-twin-open-index", "All parts"],
        ["digital-twin-open-ask-the-twin", "Ask the Twin"],
      ] as const) {
        const el = registered(control);
        expect(el, id).toHaveAccessibleName(name);
        expect(scrollPane().contains(el), id).toBe(false);
        expect(screen.getByRole("tablist").contains(el), id).toBe(false);
      }
    }
  });

  it("opens the index from the Delivery tab, and one part's reading from it", async () => {
    const user = userEvent.setup();
    render(<DigitalTwinPage />);
    await user.click(registered("digital-twin-tab-delivery"));
    await user.click(registered("digital-twin-open-index"));
    await user.click(
      await waitFor(() => registered("digital-twin-index-scheduler_trace"))
    );
    await waitFor(() =>
      expect(isMounted("digital-twin-index-scheduler_trace")).toBe(false)
    );
    expect(
      within(screen.getByRole("dialog")).getByRole("heading", {
        name: /scheduler trace/i,
      })
    ).toBeInTheDocument();
    expect(isMounted("digital-twin-delivery-input")).toBe(true);
    expect(state.duplicates).toEqual([]);
  });

  it("opens Ask the Twin from every tab, and again from the tab it is on, with no question filled in", async () => {
    const user = userEvent.setup();
    render(<DigitalTwinPage />);
    let presses = 0;
    for (const id of [...TAB_IDS, "digital-twin-tab-completeness"]) {
      await user.click(registered(id));
      await user.click(registered("digital-twin-open-ask-the-twin"));
      presses += 1;
      expect(state.askFocusRequests, id).toBe(presses);
      expect(screen.getByRole("tab", { name: "Completeness" })).toHaveAttribute(
        "aria-selected",
        "true"
      );
    }
    expect(state.askDrafts).toEqual([]);
  });

  it("asks for no focus when the Completeness tab is opened by hand", async () => {
    const user = userEvent.setup();
    render(<DigitalTwinPage />);
    await user.click(registered("digital-twin-tab-completeness"));
    expect(screen.getByTestId("ask-stand-in")).toBeInTheDocument();
    expect(state.askFocusRequests).toBe(0);
  });
});

describe("DigitalTwinPage drawer navigation", () => {
  it("opens Completeness with a question for an Ask-the-Twin row, from the Lifecycle tab", async () => {
    const user = userEvent.setup();
    render(<DigitalTwinPage />);

    await user.click(registered("digital-twin-tab-lifecycle"));
    const gatesCell = await waitFor(() => {
      const id = Array.from(state.registry.keys()).find((key) =>
        /^digital-twin-stage-[a-z]+-cell-gates$/.test(key)
      );
      expect(id).toBeDefined();
      return registered(id!);
    });
    await user.click(gatesCell);
    await user.click(registered("digital-twin-drawer-ask"));

    // The drawer closed, the matrix is back, and the question was handed over.
    await waitFor(() =>
      expect(isMounted("digital-twin-cell-schema")).toBe(true)
    );
    expect(isMounted("digital-twin-drawer-ask")).toBe(false);
    expect(state.askDrafts.at(-1)).toMatch(/gates sub-space/);
    expect(state.askDrafts.at(-1)).toMatch(/coord_/);
    expect(state.duplicates).toEqual([]);
  });

  it("opens the Delivery tab for the delivery row", async () => {
    const user = userEvent.setup();
    render(<DigitalTwinPage />);

    await user.click(registered("digital-twin-tab-completeness"));
    await user.click(
      await waitFor(() => registered("digital-twin-cell-delivery"))
    );
    expect(isMounted("digital-twin-drawer-ask")).toBe(false);
    await user.click(registered("digital-twin-drawer-open-delivery"));

    await waitFor(() =>
      expect(isMounted("digital-twin-delivery-input")).toBe(true)
    );
    expect(state.askDrafts).toEqual([]);
    // The pressed button went with the drawer: the focus is on the tab it
    // opened, also after Radix's timer that hands the focus back.
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.getByRole("tab", { name: "Delivery" })).toHaveFocus();
  });

  it("offers no action for a row this page cannot ask, or a live-probed one", async () => {
    const user = userEvent.setup();
    render(<DigitalTwinPage />);

    await user.click(registered("digital-twin-tab-completeness"));
    await waitFor(() =>
      expect(isMounted("digital-twin-cell-schema")).toBe(true)
    );
    for (const id of ["ast", "schema"]) {
      await user.click(registered(`digital-twin-cell-${id}`));
      await waitFor(() => expect(screen.getByRole("dialog")).toBeTruthy());
      expect(isMounted("digital-twin-drawer-ask"), id).toBe(false);
      expect(isMounted("digital-twin-drawer-open-delivery"), id).toBe(false);
      await user.keyboard("{Escape}");
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    }
  });
});

describe("DigitalTwinPage title — the presentation lens (plan 2026-10-23-console-presentation-spaces)", () => {
  it("is its caption: the heading Spec CI asserts, and the one-liner, for the operator", () => {
    render(<DigitalTwinPage />);
    expect(
      screen.getByRole("heading", { level: 1, name: "Digital Twin" })
    ).toBeInTheDocument();
    const caption = document.querySelector(
      '[data-presentation-caption="digital-twin.page"]'
    );
    expect(caption).not.toBeNull();
    expect(
      caption?.querySelector('[data-caption-part="one-liner"]')
    ).not.toBeNull();
    expect(
      caption?.querySelector('[data-caption-part="why-it-matters"]')
    ).toBeNull();
    // No lens is mounted above a bare page render, so there is no toggle.
    expect(screen.queryByText("Presentation mode")).not.toBeInTheDocument();
  });
});
