/**
 * The drawer's navigation buttons: each closes the drawer and hands off to the
 * page — Ask the Twin with a question about the row, or the Delivery tab — and
 * only rows that are really askable that way get one. The Dialog is stubbed
 * to a plain open/closed switch; the page-level walk in `page.test.tsx`
 * drives the real one.
 */

import { useState } from "react";
import type { ReactNode } from "react";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { ProbeAttempt } from "../_lib/probe-read";
import manifest from "../_lib/subspaces.manifest.json";
import {
  TwinNavigationContext,
  type TwinNavigation,
} from "../_lib/twin-navigation";
import type { ResolvedSubspace, SubspaceManifestEntry } from "../_lib/types";

vi.mock("@/components/ui/dialog", () => ({
  Dialog: ({ open, children }: { open: boolean; children: ReactNode }) =>
    open ? <>{children}</> : null,
  DialogContent: ({ children }: { children: ReactNode }) => (
    <div role="dialog">{children}</div>
  ),
  DialogClose: ({ children }: { children: ReactNode }) => (
    <button type="button">{children}</button>
  ),
  DialogHeader: ({ children }: { children: ReactNode }) => <>{children}</>,
  DialogTitle: ({ children }: { children: ReactNode }) => <h2>{children}</h2>,
  DialogDescription: ({ children }: { children: ReactNode }) => (
    <p>{children}</p>
  ),
}));
vi.mock("@qontinui/ui-bridge/react", () => ({
  useUIElement: () => ({ ref: () => {} }),
}));
vi.mock("../_hooks/useSubspaceRaw", () => ({
  useSubspaceRaw: () => ({
    data: undefined,
    isLoading: false,
    isError: false,
    error: null,
  }),
}));

import { SubspaceDetail } from "./SubspaceDetail";

function rowFor(
  id: string,
  overrides: Partial<ResolvedSubspace> = {}
): ResolvedSubspace {
  const entry = (manifest.subspaces as SubspaceManifestEntry[]).find(
    (r) => r.id === id
  );
  if (!entry) throw new Error(`no manifest row ${id}`);
  return { ...entry, cellStatus: "interactive", ...overrides };
}

/** The probe the rows answer from: current, nothing failed. */
const PROBE: ProbeAttempt = {
  failed: false,
  refreshFailed: false,
  error: null,
  degraded: null,
  unanswered: null,
  asOf: Date.parse("2026-10-23T12:00:00Z"),
  failedAt: null,
};

function Harness({
  rowId,
  navigation,
  overrides,
}: {
  rowId: string;
  navigation: TwinNavigation;
  /** Fields where the resolved row differs from a manifest claim. */
  overrides?: Partial<ResolvedSubspace>;
}) {
  const [row, setRow] = useState<ResolvedSubspace | null>(null);
  return (
    <TwinNavigationContext.Provider value={navigation}>
      <button onClick={() => setRow(rowFor(rowId, overrides))}>
        open cell
      </button>
      <SubspaceDetail
        row={row}
        probe={PROBE}
        onOpenChange={(open) => !open && setRow(null)}
      />
    </TwinNavigationContext.Provider>
  );
}

function nav(overrides: Partial<TwinNavigation> = {}): TwinNavigation {
  return { askTheTwin: vi.fn(), openTab: vi.fn(), ...overrides };
}

describe("SubspaceDetail navigation", () => {
  it("closes the drawer and hands a question about the row to Ask the Twin", async () => {
    const navigation = nav();
    const user = userEvent.setup();
    render(<Harness rowId="gates" navigation={navigation} />);

    await user.click(screen.getByRole("button", { name: "open cell" }));
    await user.click(
      screen.getByRole("button", { name: /ask the twin about this/i })
    );

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(navigation.askTheTwin).toHaveBeenCalledWith(
      expect.stringMatching(/gates sub-space.*coord_gate_list/)
    );
  });

  it("says where Ask the Twin answers a row coord grants only the system tenant's devices, and keeps its ask", async () => {
    // Read off the manifest, whose first such row is git in 2.4.0.
    const scoped = (manifest.subspaces as SubspaceManifestEntry[]).find(
      (r) => r.ask_scope === "system-tenant"
    );
    if (!scoped) {
      throw new Error("the manifest has no row with ask_scope system-tenant");
    }
    const navigation = nav();
    const user = userEvent.setup();
    render(<Harness rowId={scoped.id} navigation={navigation} />);

    await user.click(screen.getByRole("button", { name: "open cell" }));
    expect(screen.getByText("On this page").parentElement?.textContent).toBe(
      "On this pageAsk the Twin (Completeness tab), only from a runner registered to Qontinui's own tenant"
    );
    expect(screen.getByText("Status").parentElement?.textContent).toBe(
      "StatusBuilt · ask it"
    );
    expect(
      screen.getByTestId("digital-twin-drawer-status-meaning").textContent
    ).toBe(
      "Built — a coord tool answers it; ask it in Ask the Twin (Completeness tab), only from a runner registered to Qontinui's own tenant. Ask the Twin runs on your connected runner's device session, and coord withholds that tool from the devices of every other tenant. Not probed on this page."
    );
    // A runner of Qontinui's own tenant can ask it, and the page does not see
    // the tenant of the runner Ask the Twin uses: the button stays.
    await user.click(
      screen.getByRole("button", { name: /ask the twin about this/i })
    );
    expect(navigation.askTheTwin).toHaveBeenCalledWith(
      expect.stringContaining(`Use ${scoped.coord_query_tool}.`)
    );
  });

  it("still says where Ask the Twin answers twin_fidelity once coord's catalog makes it live-probed", async () => {
    // coord serves twin_fidelity as a snapshot probe on a report door, so once
    // its catalog is read the row is live-probed. The drawer keeps its Ask
    // button, so "On this page" keeps the row's scope.
    const navigation = nav();
    const user = userEvent.setup();
    render(
      <Harness
        rowId="twin_fidelity"
        navigation={navigation}
        overrides={{
          cellStatus: "served",
          liveProbed: true,
          doorShape: "report",
        }}
      />
    );

    await user.click(screen.getByRole("button", { name: "open cell" }));
    expect(screen.getByText("On this page").parentElement?.textContent).toBe(
      "On this pageLive-probed; Ask the Twin (Completeness tab), only from a runner registered to Qontinui's own tenant"
    );
    await user.click(
      screen.getByRole("button", { name: /ask the twin about this/i })
    );
    expect(navigation.askTheTwin).toHaveBeenCalledWith(
      expect.stringContaining("Use coord_query_twin_fidelity.")
    );
  });

  it("offers no button for a row this page cannot ask, or a claim-only one", async () => {
    const user = userEvent.setup();
    for (const id of ["ast", "fs"]) {
      const { unmount } = render(<Harness rowId={id} navigation={nav()} />);
      await user.click(screen.getByRole("button", { name: "open cell" }));
      expect(screen.getByRole("dialog")).toBeTruthy();
      expect(
        screen.queryByRole("button", { name: /ask the twin about this/i }),
        id
      ).toBeNull();
      expect(
        screen.queryByRole("button", { name: /open the delivery tab/i }),
        id
      ).toBeNull();
      unmount();
    }
  });

  it("opens the Delivery tab for the delivery row", async () => {
    const navigation = nav();
    const user = userEvent.setup();
    render(<Harness rowId="delivery" navigation={navigation} />);

    await user.click(screen.getByRole("button", { name: "open cell" }));
    await user.click(
      screen.getByRole("button", { name: /open the delivery tab/i })
    );

    expect(navigation.openTab).toHaveBeenCalledWith("delivery");
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("SubspaceDetail — Planned in (plan 2026-10-23-console-presentation-spaces Phase 5)", () => {
  it("links the plan building a row to its work unit's page", async () => {
    const user = userEvent.setup();
    // `flow` is built by an explicit manifest plan slug.
    const flow = rowFor("flow");
    expect(flow.plan).toBeTruthy();
    render(<Harness rowId="flow" navigation={nav()} />);
    await user.click(screen.getByRole("button", { name: "open cell" }));

    const link = screen.getByRole("link", { name: flow.plan! });
    expect(link).toHaveAttribute(
      "href",
      `/admin/coord/work-units/${encodeURIComponent(flow.plan!)}`
    );
    expect(link).toHaveAttribute(
      "data-testid",
      "digital-twin-drawer-plan-link"
    );
  });

  it("shows no Planned in line for a row no plan is building", async () => {
    const user = userEvent.setup();
    render(<Harness rowId="schema" navigation={nav()} />);
    await user.click(screen.getByRole("button", { name: "open cell" }));
    expect(screen.queryByText("Planned in")).toBeNull();
    expect(screen.queryByTestId("digital-twin-drawer-plan-link")).toBeNull();
  });
});
