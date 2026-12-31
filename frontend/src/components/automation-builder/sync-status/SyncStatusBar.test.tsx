import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LoadingContext } from "@/lib/project";
import type { SyncStatus } from "@/lib/sync";
import { SyncStatusBar } from "./SyncStatusBar";

const SAVED_AT = new Date(2026, 11, 31, 14, 32);

const h = vi.hoisted(() => ({
  status: {} as Record<string, unknown>,
  context: {} as Record<string, unknown>,
  onStatus: new Set<(status: never) => void>(),
  onContext: new Set<(context: never) => void>(),
  push: vi.fn(),
  path: "/automation-builder",
  query: "project=p1",
  sync: {
    saveNow: vi.fn(),
    keepLocally: vi.fn(),
    keepLocalEdits: vi.fn(),
    loadServerVersion: vi.fn(),
  },
  load: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: h.push }),
  usePathname: () => h.path,
  useSearchParams: () => new URLSearchParams(h.query),
}));
vi.mock("@/lib/sync", () => ({
  syncCoordinator: {
    ...h.sync,
    getStatus: () => h.status,
    subscribe: (listener: (status: never) => void) => {
      h.onStatus.add(listener);
      return () => h.onStatus.delete(listener);
    },
  },
}));
vi.mock("@/lib/project", () => {
  const loader = {
    load: h.load,
    getContext: () => h.context,
    subscribe: (listener: (context: never) => void) => {
      h.onContext.add(listener);
      return () => h.onContext.delete(listener);
    },
  };
  return { getProjectLoader: () => loader };
});
vi.mock("@/stores/automation", () => ({
  useAutomationStore: (select: (state: unknown) => unknown) =>
    select({ projectName: "My project", projectId: null }),
}));

function set(
  status: Partial<SyncStatus>,
  context: Partial<LoadingContext> = {}
) {
  h.status = { ...h.status, ...status };
  h.context = { ...h.context, ...context };
  act(() => {
    h.onStatus.forEach((listener) => listener(h.status as never));
    h.onContext.forEach((listener) => listener(h.context as never));
  });
}

const failure = (kind: string, reason: string) =>
  ({
    state: "error",
    hasUnsavedEdits: true,
    failure: { kind, reason },
  }) as Partial<SyncStatus>;

const bar = () =>
  document.querySelector(
    '[data-ui-bridge-id="automation-builder-sync-status"]'
  ) as HTMLElement;
/** What is seen: the bar without the line for screen readers. */
const seen = () => {
  const copy = bar().cloneNode(true) as HTMLElement;
  copy.querySelector('[role="status"]')?.remove();
  return copy.textContent;
};
const heard = () => screen.getByRole("status").textContent;
const button = (name: string) => screen.getByRole("button", { name });

beforeEach(() => {
  vi.useFakeTimers({ now: new Date(2026, 11, 31, 18, 0), toFake: ["Date"] });
  h.path = "/automation-builder";
  h.query = "project=p1";
  h.status = {
    projectId: "p1",
    state: "idle",
    hasUnsavedEdits: false,
    keptLocally: true,
    lastSavedAt: SAVED_AT,
    failure: null,
  };
  h.context = { state: "loaded", projectId: "p1" };
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.resetAllMocks();
});

describe("the save line", () => {
  it("says when it was saved, with the date when that was not today", () => {
    render(<SyncStatusBar />);
    expect(seen()).toBe("Saved 14:32");
    set({ lastSavedAt: new Date(2026, 11, 30, 9, 5) });
    expect(seen()).toBe("Saved 30 Dec 09:05");
    set({ lastSavedAt: new Date(2025, 11, 30, 9, 5) });
    expect(seen()).toBe("Saved 30 Dec 2025 09:05");
  });

  it("says Saving… and Not saved yet", () => {
    render(<SyncStatusBar />);
    set({ state: "editing", hasUnsavedEdits: true });
    expect(seen()).toBe("Not saved yet");
    set({ state: "saving" });
    expect(seen()).toBe("Saving…");
  });

  it("names the project on the pages that do not", () => {
    h.path = "/automation-builder/states";
    render(<SyncStatusBar />);
    expect(seen()).toBe("My projectSaved 14:32");
  });
});

describe("without a loaded project", () => {
  beforeEach(() => {
    h.status = { ...h.status, projectId: null, lastSavedAt: null };
  });

  it("Loading project…, from before the load starts", () => {
    h.context = { state: "idle", projectId: null };
    render(<SyncStatusBar />);
    expect(seen()).toBe("Loading project…");
    set({}, { state: "fetching", projectId: "p1" });
    expect(seen()).toBe("Loading project…");
  });

  it("No project open.", () => {
    h.query = "";
    h.context = { state: "idle", projectId: null };
    render(<SyncStatusBar />);
    expect(seen()).toBe("No project open. Changes here are not saved.");
  });

  it("could not be loaded, with Load again", () => {
    h.context = { state: "error", projectId: "p1", error: "x" };
    render(<SyncStatusBar />);
    expect(seen()).toBe(
      "This project could not be loaded. Changes here will not be saved." +
        "Load again"
    );
    fireEvent.click(button("Load again"));
    expect(h.load).toHaveBeenCalledWith("p1", { force: true });
  });
});

describe("when a save failed", () => {
  it.each([
    [
      failure("offline", "you are offline"),
      "Not saved: you are offline.Saves when you are back online.",
    ],
    [
      failure("server", "the server had a problem"),
      "Not saved: the server had a problem.Try again",
    ],
    [
      failure("locked", "someone else has locked this project"),
      "Not saved: someone else has locked this project.Try again",
    ],
    [
      failure("signed_out", "you are signed out"),
      "Not saved: you are signed out.Sign in",
    ],
  ])("says why, what helps, and whether the edits are safe", (status, text) => {
    render(<SyncStatusBar />);
    set({ ...status, keptLocally: true });
    expect(seen()).toBe(text + "Your changes are kept on this computer.");
    set({ keptLocally: false });
    expect(seen()).toBe(
      text + "These changes are only in this tab. Keep it open."
    );
  });

  it("Try again saves", () => {
    render(<SyncStatusBar />);
    set(failure("server", "the server had a problem"));
    h.sync.saveNow.mockResolvedValue(true);
    fireEvent.click(button("Try again"));
    expect(h.sync.saveNow).toHaveBeenCalledTimes(1);
  });

  it("Sign in keeps the edits, and comes back here", async () => {
    h.path = "/automation-builder/states";
    render(<SyncStatusBar />);
    set(failure("signed_out", "you are signed out"));
    h.sync.keepLocally.mockResolvedValue(true);
    fireEvent.click(button("Sign in"));
    await waitFor(() =>
      expect(h.push).toHaveBeenCalledWith(
        "/login?next=%2Fautomation-builder%2Fstates%3Fproject%3Dp1"
      )
    );
    expect(h.sync.keepLocally).toHaveBeenCalled();
  });

  it("Sign in asks first when the edits could not be kept", async () => {
    render(<SyncStatusBar />);
    set({ ...failure("signed_out", "you are signed out"), keptLocally: false });
    h.sync.keepLocally.mockResolvedValue(false);
    fireEvent.click(button("Sign in"));
    fireEvent.click(await screen.findByRole("button", { name: "Stay" }));
    await act(async () => {});
    expect(h.push).not.toHaveBeenCalled();
  });

  it("tells a screen reader of the failure and the recovery only", () => {
    render(<SyncStatusBar />);
    set({ state: "editing", hasUnsavedEdits: true });
    set({ state: "saving" });
    set({ state: "idle", hasUnsavedEdits: false });
    expect(heard()).toBe("");
    set(failure("server", "the server had a problem"));
    expect(heard()).toBe("Not saved: the server had a problem.");
    set({ state: "saving", failure: null });
    expect(heard()).toBe("Not saved: the server had a problem.");
    set({ state: "idle", hasUnsavedEdits: false });
    expect(heard()).toBe("Saved 14:32");
  });
});

describe("a 409", () => {
  const conflict = { state: "conflict", hasUnsavedEdits: true } as const;

  it("409 shows the choice", () => {
    render(<SyncStatusBar />);
    set(conflict);
    expect(seen()).toBe(
      "This project changed elsewhere.Keep mineLoad the other version"
    );
    h.sync.keepLocalEdits.mockResolvedValue("done");
    fireEvent.click(button("Keep mine"));
    expect(h.sync.keepLocalEdits).toHaveBeenCalledTimes(1);
  });

  it("asks before it drops the edits", async () => {
    render(<SyncStatusBar />);
    set(conflict);
    h.sync.loadServerVersion.mockResolvedValue("done");
    fireEvent.click(button("Load the other version"));
    expect(h.sync.loadServerVersion).not.toHaveBeenCalled();
    const dialog = screen.getByRole("alertdialog");
    expect(dialog.textContent).toContain(
      "Your unsaved edits in “My project” are lost."
    );
    fireEvent.click(button("Load the other version"));
    await waitFor(() =>
      expect(h.sync.loadServerVersion).toHaveBeenCalledTimes(1)
    );
  });
});

describe("leaving", () => {
  const link = (href: string) => {
    const anchor = document.createElement("a");
    anchor.href = href;
    document.body.append(anchor);
    const event = new MouseEvent("click", { bubbles: true, cancelable: true });
    anchor.dispatchEvent(event);
    anchor.remove();
    return event;
  };

  it("Saving before switching…", () => {
    render(<SyncStatusBar />);
    set({ hasUnsavedEdits: true }, { state: "saving-current" });
    expect(seen()).toBe("Saving before switching…");
  });

  it("saves first, and asks only when that fails", async () => {
    render(<SyncStatusBar />);
    set(failure("server", "the server had a problem"));

    h.sync.saveNow.mockResolvedValueOnce(true);
    expect(link("/library").defaultPrevented).toBe(true);
    await waitFor(() => expect(h.push).toHaveBeenCalledWith("/library"));

    h.push.mockClear();
    h.sync.saveNow.mockResolvedValue(false);
    link("/library");
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog.textContent).toContain(
      "Your latest changes in “My project” are not saved."
    );
    fireEvent.click(button("Stay"));
    await act(async () => {});
    expect(h.push).not.toHaveBeenCalled();

    link("/library");
    fireEvent.click(
      await screen.findByRole("button", { name: "Leave without saving" })
    );
    await waitFor(() => expect(h.push).toHaveBeenCalledWith("/library"));
  });

  it("does not ask between the pages of the builder", () => {
    render(<SyncStatusBar />);
    set(failure("server", "the server had a problem"));
    link("/automation-builder/states");
    expect(h.sync.saveNow).not.toHaveBeenCalled();
  });
});
