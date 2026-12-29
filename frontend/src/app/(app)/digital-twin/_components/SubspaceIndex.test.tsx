/**
 * "All parts": the index of every sub-space, opened from the page's tab row.
 * It lists each manifest row once, by name, with the status the matrix shows;
 * a press opens that part's reading, and closing gives the focus back (plan
 * `2026-12-23-digital-twin-first-screen-reachability`). The dialogs are real.
 */

import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  expectPresentationSafe,
  renderInPresentationMode,
} from "@/test/presentation";
import type { SubspacesProbeResponse } from "../_lib/types";

const state = vi.hoisted(() => ({
  probe: {} as Record<string, unknown>,
  /** How often the probe's hook was called. */
  probeCalls: 0,
}));

vi.mock("../_hooks/useDigitalTwinSubspaces", () => ({
  useDigitalTwinSubspaces: () => {
    state.probeCalls += 1;
    return state.probe;
  },
}));
vi.mock("../_hooks/useTwinCatalog", () => ({
  useTwinCatalog: () => ({ data: undefined }),
}));
vi.mock("../_hooks/useSubspaceRaw", () => ({
  useSubspaceRaw: () => ({
    data: undefined,
    isLoading: false,
    isError: false,
    error: null,
  }),
}));
vi.mock("@qontinui/ui-bridge/react", () => ({
  useUIElement: () => ({ ref: () => {} }),
}));

import { manifest, resolveSubspaces } from "../_lib/resolve";
import { presentStatus } from "../_lib/status-presentation";
import { MANIFEST_SNAPSHOT_IDS } from "../_lib/test-catalog";
import { partName } from "../_lib/twin-aspects";
import { SubspaceIndex } from "./SubspaceIndex";

const ANSWER: SubspacesProbeResponse = {
  subspaces: MANIFEST_SNAPSHOT_IDS.map((id) => ({
    id,
    status: id === "deps" ? "blind" : "implemented",
  })),
  probed: MANIFEST_SNAPSHOT_IDS.length,
  restricted: false,
};

function setProbe(overrides: Record<string, unknown> = {}) {
  state.probe = {
    data: ANSWER,
    isLoading: false,
    isError: false,
    error: null,
    dataUpdatedAt: Date.now(),
    errorUpdatedAt: 0,
    ...overrides,
  };
}

beforeEach(() => {
  setProbe();
  state.probeCalls = 0;
});

const trigger = () => screen.getByTestId("digital-twin-open-index");

async function openIndex() {
  const user = userEvent.setup();
  render(<SubspaceIndex />);
  await user.click(trigger());
  return user;
}

/** The ids of the listed entries, in the order shown. */
function listed(): string[] {
  return [
    ...document.querySelectorAll('li [data-testid^="digital-twin-index-"]'),
  ].map((el) => el.getAttribute("data-testid")!.slice(19));
}

const entry = (id: string) => screen.getByTestId(`digital-twin-index-${id}`);

describe("the index of all parts", () => {
  it("lists every manifest row once, by its name", async () => {
    await openIndex();
    const ids = listed();
    expect([...ids].sort()).toEqual(manifest.subspaces.map((s) => s.id).sort());
    const names = ids.map(partName);
    expect(names).toEqual([...names].sort((a, b) => a.localeCompare(b, "en")));
    expect(screen.getByRole("dialog")).toHaveAccessibleDescription(
      `All ${manifest.subspaces.length} parts this page lists, its sub-spaces, by name.`
    );
  });

  it("shows each part's name whole, with the status word and meaning the matrix gives it", async () => {
    await openIndex();
    const rows = resolveSubspaces(ANSWER.subspaces, false);
    expect(rows).toHaveLength(manifest.subspaces.length);
    for (const row of rows) {
      const style = presentStatus(row);
      expect(entry(row.id), row.id).toHaveAccessibleName(
        `${partName(row.id)} ${style.label}`
      );
      expect(entry(row.id), row.id).toHaveAttribute("title", style.meaning);
      expect(entry(row.id).querySelector(".truncate"), row.id).toBeNull();
    }
  });

  it("opens a part's own reading in its place, one dialog at a time", async () => {
    const user = await openIndex();
    await user.click(entry("scheduler_trace"));
    await waitFor(() => expect(listed()).toEqual([]));
    expect(
      within(screen.getByRole("dialog")).getByRole("heading", {
        name: /scheduler trace/i,
      })
    ).toBeInTheDocument();
  });

  it("reads the probe only while it, or a part opened from it, is open", async () => {
    const user = userEvent.setup();
    const view = render(<SubspaceIndex />);
    await user.click(trigger());
    expect(state.probeCalls).toBeGreaterThan(0);
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    /** The reads one more render of the control makes. */
    const readsOnRender = () => {
      state.probeCalls = 0;
      view.rerender(<SubspaceIndex />);
      return state.probeCalls;
    };
    expect(readsOnRender()).toBe(0);

    await user.click(trigger());
    await user.click(entry("scheduler_trace"));
    await waitFor(() => expect(listed()).toEqual([]));
    expect(readsOnRender()).toBeGreaterThan(0);
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(readsOnRender()).toBe(0);
  });

  it("reads no probe at all until it is opened", () => {
    render(<SubspaceIndex />);
    expect(trigger()).toHaveAccessibleName("All parts");
    expect(state.probeCalls).toBe(0);
  });

  it("dates its list, and says nothing more over a current answer", async () => {
    await openIndex();
    expect(
      screen.getByRole("dialog").querySelector("[data-provenance]")
    ).toHaveTextContent("source: coord's live twin probe");
    expect(screen.queryByTestId("digital-twin-index-unread")).toBeNull();
    expect(screen.queryByTestId("digital-twin-index-held")).toBeNull();
  });
});

describe("the index when the probe does not give a current answer", () => {
  const live = new Set(MANIFEST_SNAPSHOT_IDS);

  /** Every live-probed entry reads UNKNOWN; the others keep their status. */
  function expectLiveUnknown() {
    for (const id of listed()) {
      if (live.has(id)) expect(entry(id), id).toHaveTextContent(/UNKNOWN$/);
      else expect(entry(id), id).not.toHaveTextContent(/UNKNOWN$/);
    }
    // A row no observer is built for still says so.
    expect(entry("flow")).toHaveTextContent(/Not built$/);
  }

  it("reads UNKNOWN with the reason, live-probed rows only, when coord refuses every reading", async () => {
    setProbe({
      data: {
        subspaces: MANIFEST_SNAPSHOT_IDS.map((id) => ({
          id,
          status: "restricted",
        })),
        probed: MANIFEST_SNAPSHOT_IDS.length,
        restricted: true,
      },
    });
    await openIndex();
    expect(screen.getByTestId("digital-twin-index-unread")).toHaveTextContent(
      /UNKNOWN.*every live-probed part below is UNKNOWN/
    );
    expectLiveUnknown();
  });

  it("reads UNKNOWN with the failure's status when nothing was ever read", async () => {
    setProbe({
      data: undefined,
      isError: true,
      error: new Error(
        "GET /api/v1/digital-twin/subspaces failed: 502 - secret upstream text"
      ),
      dataUpdatedAt: 0,
      errorUpdatedAt: Date.now(),
    });
    await openIndex();
    const notice = screen.getByTestId("digital-twin-index-unread");
    expect(notice).toHaveTextContent("502");
    expect(notice).not.toHaveTextContent("secret upstream text");
    expectLiveUnknown();
  });

  it("says that a kept answer is not a current reading, and dates it by its own time", async () => {
    setProbe({
      isError: true,
      error: new Error("GET /api/v1/digital-twin/subspaces failed: 502 - down"),
      dataUpdatedAt: Date.now() - 180_000,
      errorUpdatedAt: Date.now(),
    });
    await openIndex();
    expect(screen.getByTestId("digital-twin-index-held")).toHaveTextContent(
      "not a current reading"
    );
    expect(entry("deps")).toHaveTextContent(/Blind$/);
    expect(
      screen.getByRole("dialog").querySelector("[data-provenance]")
    ).toHaveTextContent(/3\s?m/);
  });
});

describe("the focus after the index", () => {
  it("is back on the control when the index is closed", async () => {
    const user = await openIndex();
    await user.click(screen.getByTestId("digital-twin-close-index"));
    await waitFor(() => expect(trigger()).toHaveFocus());
  });

  it("goes into the part's reading, and back to the control when that is closed", async () => {
    const user = await openIndex();
    await user.click(entry("scheduler_trace"));
    await waitFor(() => expect(listed()).toEqual([]));
    await waitFor(() =>
      expect(screen.getByRole("dialog")).toContainElement(
        document.activeElement as HTMLElement
      )
    );
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(trigger()).toHaveFocus());
  });
});

describe("the index in presentation mode", () => {
  it("is offered, complete and safe to show", async () => {
    const user = userEvent.setup();
    const view = renderInPresentationMode(<SubspaceIndex />, {
      uiBridge: {
        unobservable: "SubspaceIndex.test.tsx mocks @qontinui/ui-bridge/react",
      },
    });
    await user.click(trigger());
    expect(listed()).toHaveLength(manifest.subspaces.length);
    expectPresentationSafe(view);
  });
});
