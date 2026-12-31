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
    restoreDropped: vi.fn(),
    countDropped: vi.fn(),
    deleteDropped: vi.fn(),
    useLeftover: vi.fn(),
    declineLeftover: vi.fn(),
    checkVersion: vi.fn(),
  },
  load: vi.fn(),
  toast: vi.fn(),
}));

vi.mock("sonner", () => ({ toast: { error: h.toast } }));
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
/** Let the time pass after which a missing copy is said. */
const waitForCopy = () =>
  act(async () => {
    vi.advanceTimersByTime(1_000);
  });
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
    storageRefused: false,
    lastSavedAt: SAVED_AT,
    failure: null,
    lock: null,
    updatedElsewhereAt: null,
    reloadFailed: false,
    unownedWork: false,
    leftoverWork: false,
    dropped: null,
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

  it("warns while edits are unsaved when the browser stores nothing", () => {
    const warning = "These changes are only in this tab. Keep it open.";
    render(<SyncStatusBar />);
    set({ state: "editing", hasUnsavedEdits: true, keptLocally: false });
    expect(seen()).toBe("Not saved yet");
    set({ storageRefused: true });
    expect(seen()).toBe(`Not saved yet${warning}`);
    set({ state: "saving" });
    expect(seen()).toBe(`Saving…${warning}`);
    set({ state: "idle", hasUnsavedEdits: false, keptLocally: true });
    expect(seen()).toBe("Saved 14:32");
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

describe("when unsaved work on this computer cannot be read", () => {
  it("opens the server's version only after it said what may be lost", async () => {
    h.status = { ...h.status, projectId: null, lastSavedAt: null };
    h.context = { state: "error", projectId: "p1", localUnreadable: true };
    render(<SyncStatusBar />);
    expect(seen()).toBe(
      "This project could not be loaded: this computer may hold unsaved work of it, which cannot be read. " +
        "Changes here will not be saved.Load againOpen the server's version"
    );
    fireEvent.click(button("Open the server's version"));
    expect(h.load).not.toHaveBeenCalled();
    expect(screen.getByRole("alertdialog").textContent).toContain(
      "If you open the server's version, that work may be lost."
    );
    fireEvent.click(button("Open the server's version"));
    expect(h.load).toHaveBeenCalledWith("p1", {
      force: true,
      withoutLocalWork: true,
    });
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
      failure("signed_out", "you are signed out"),
      "Not saved: you are signed out.Sign in",
    ],
  ])(
    "says why, what helps, and whether the edits are safe",
    async (status, text) => {
      vi.useFakeTimers({ now: new Date(2026, 11, 31, 18, 0) });
      render(<SyncStatusBar />);
      set({ ...status, keptLocally: true });
      expect(seen()).toBe(text + "Your changes are kept on this computer.");
      // Every edit is without a copy for a moment.
      set({ keptLocally: false });
      expect(seen()).toBe(text + "Your changes are kept on this computer.");
      await waitForCopy();
      expect(seen()).toBe(
        text + "These changes are only in this tab. Keep it open."
      );
    }
  );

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

describe("a conflict", () => {
  const conflict = { state: "conflict", hasUnsavedEdits: true } as const;
  const CONFLICT = "Changed elsewhere. The version you do not choose is kept.";

  it("shows the choice, and never Saved", () => {
    render(<SyncStatusBar />);
    set(conflict);
    expect(seen()).toBe(
      `Not saved yet${CONFLICT}Keep mineLoad the other version`
    );
    expect(heard()).toBe(CONFLICT);
  });

  it.each([
    ["Keep mine", h.sync.keepLocalEdits, "The other version"],
    ["Load the other version", h.sync.loadServerVersion, "Your version"],
  ])(
    "%s: at once, and asks only when the other cannot be kept",
    async (name, action, lost) => {
      render(<SyncStatusBar />);
      set(conflict);
      action.mockResolvedValueOnce("not-kept");
      fireEvent.click(button(name));
      expect(action).toHaveBeenLastCalledWith(undefined);
      const dialog = await screen.findByRole("alertdialog");
      expect(dialog.textContent).toContain(
        `${lost} of “My project” could not be kept on this computer. If you go on, it is lost.`
      );
      expect(h.toast).not.toHaveBeenCalled();

      action.mockResolvedValueOnce("done");
      fireEvent.click(button(`${name} anyway`));
      await waitFor(() =>
        expect(action).toHaveBeenLastCalledWith({ withoutCopy: true })
      );
      await act(async () => {});
      expect(h.toast).not.toHaveBeenCalled();
    }
  );

  it("says so when the choice came to nothing", async () => {
    render(<SyncStatusBar />);
    set(conflict);
    h.sync.keepLocalEdits.mockResolvedValue("failed");
    fireEvent.click(button("Keep mine"));
    await waitFor(() =>
      expect(h.toast).toHaveBeenCalledWith(
        "Your version is not saved yet",
        expect.anything()
      )
    );
    h.sync.loadServerVersion.mockResolvedValue("failed");
    fireEvent.click(button("Load the other version"));
    await waitFor(() =>
      expect(h.toast).toHaveBeenCalledWith(
        "The other version could not be loaded",
        expect.anything()
      )
    );
  });

  it("does not go on about a change that was heard of before", () => {
    render(<SyncStatusBar />);
    set({ ...conflict, updatedElsewhereAt: SAVED_AT });
    expect(seen()).toBe(
      `Not saved yet${CONFLICT}Keep mineLoad the other version`
    );
  });

  it("warns when the edits are only in this tab", async () => {
    vi.useFakeTimers({ now: new Date(2026, 11, 31, 18, 0) });
    render(<SyncStatusBar />);
    set({ ...conflict, keptLocally: false });
    expect(seen()).not.toContain("only in this tab");
    await waitForCopy();
    expect(seen()).toContain("These changes are only in this tab.");
  });

  it("work that names no project has its own words", () => {
    render(<SyncStatusBar />);
    set({ ...conflict, unownedWork: true });
    expect(seen()).toBe(
      "Not saved yetThis computer has work saved under this project's name." +
        "Use itKeep the server's version"
    );
    h.sync.keepLocalEdits.mockResolvedValue("done");
    fireEvent.click(button("Use it"));
    expect(h.sync.keepLocalEdits).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["mine", "Your version is kept on this computer."],
    ["theirs", "The other version is kept on this computer."],
  ] as const)("after the choice, Restore (%s)", async (whose, text) => {
    render(<SyncStatusBar />);
    set(conflict);
    set({
      state: "idle",
      hasUnsavedEdits: false,
      dropped: { id: "d", whose },
    });
    expect(seen()).toBe(`Saved 14:32${text}RestoreDelete it`);
    expect(heard()).toBe(`Saved 14:32. ${text}`);
    h.sync.restoreDropped.mockResolvedValue("failed");
    fireEvent.click(button("Restore"));
    await waitFor(() => expect(h.toast).toHaveBeenCalledTimes(1));
    expect(h.sync.restoreDropped).toHaveBeenCalledTimes(1);
  });

  it.each([
    [1, "Delete it", "1 version of “My project” is kept on this computer."],
    [3, "Delete all 3", "3 versions of “My project” are kept on this computer"],
  ])("Delete it asks first: %i kept", async (count, label, text) => {
    render(<SyncStatusBar />);
    set({ dropped: { id: "d", whose: "mine" } });
    h.sync.countDropped.mockResolvedValue({ upTo: "d", count });
    h.sync.deleteDropped.mockResolvedValue(true);
    fireEvent.click(button("Delete it"));
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog.textContent).toContain(text);
    expect(dialog.textContent).toContain("This cannot be undone.");
    fireEvent.click(button("Cancel"));
    await waitFor(() => expect(button("Delete it")).toBeEnabled());
    expect(h.sync.deleteDropped).not.toHaveBeenCalled();

    fireEvent.click(button("Delete it"));
    await screen.findByRole("alertdialog");
    fireEvent.click(button(label));
    await waitFor(() => expect(h.sync.deleteDropped).toHaveBeenCalledWith("d"));
    expect(h.toast).not.toHaveBeenCalled();
  });
});

describe("work another tab left", () => {
  const QUESTION = "Another tab left unsaved work in this project.";
  const CHOICES = "Use itKeep the current version";

  it("is asked about, unless something else has to end first", () => {
    render(<SyncStatusBar />);
    set({ leftoverWork: true });
    expect(seen()).toBe(`Saved 14:32${QUESTION}${CHOICES}`);
    expect(heard()).toBe(QUESTION);
    set({ state: "conflict" });
    expect(seen()).not.toContain(QUESTION);
  });

  it.each([
    ["Use it", h.sync.useLeftover, "The version that is open now"],
    [
      "Keep the current version",
      h.sync.declineLeftover,
      "The other tab's work",
    ],
  ])(
    "%s: does it, and asks before anything is lost",
    async (label, choose, lost) => {
      render(<SyncStatusBar />);
      set({ leftoverWork: true });
      choose.mockResolvedValueOnce("not-kept").mockResolvedValueOnce("done");
      fireEvent.click(button(label));
      await waitFor(() => screen.getByRole("alertdialog"));
      expect(screen.getByRole("alertdialog").textContent).toContain(
        `${lost} of “My project” could not be kept`
      );
      fireEvent.click(screen.getByRole("button", { name: /anyway$/ }));
      await waitFor(() =>
        expect(choose).toHaveBeenLastCalledWith({ withoutCopy: true })
      );
    }
  );
});

describe("a lock", () => {
  const lock = (operation: string) => ({
    lock: { operation, expiresAt: new Date(2026, 11, 31, 18, 40) },
  });
  const KEPT =
    " until about 18:40. Your edits are kept. They are saved when it ends, or you are asked.";

  it("says once, and not for a moment only, that no copy is kept", async () => {
    vi.useFakeTimers({ now: new Date(2026, 11, 31, 18, 0) });
    render(<SyncStatusBar />);
    set({ ...lock("import_states"), hasUnsavedEdits: true });
    for (let edit = 0; edit < 5; edit++) {
      set({ keptLocally: false });
      await act(async () => {
        vi.advanceTimersByTime(500);
      });
      expect(seen()).toBe(`Not saved yetAn import is running${KEPT}`);
      set({ keptLocally: true });
    }
    set({ keptLocally: false });
    await waitForCopy();
    expect(seen()).toBe(
      "Not saved yetAn import is running until about 18:40. " +
        "These changes are only in this tab. Keep it open."
    );
  });

  it("says what is running and until when, and hides what must wait", () => {
    render(<SyncStatusBar />);
    set(lock("import_states"));
    expect(seen()).toBe(`Saved 14:32An import is running${KEPT}`);
    expect(heard()).toBe(`An import is running${KEPT}`);
    for (const waiting of [
      { state: "conflict", hasUnsavedEdits: true } as const,
      failure("server", "the server had a problem"),
    ]) {
      set({ ...waiting, ...lock("restore_version") });
      expect(seen()).toBe(`Not saved yetAnother change is running${KEPT}`);
    }
  });

  it("423: says so, and Try again saves", () => {
    render(<SyncStatusBar />);
    set(failure("locked", "someone else has locked this project"));
    expect(seen()).toBe(
      "Not saved yetSomeone else has locked this project. Your edits are kept.Try again"
    );
    h.sync.saveNow.mockResolvedValue(true);
    fireEvent.click(button("Try again"));
    expect(h.sync.saveNow).toHaveBeenCalledTimes(1);
  });
});

describe("a version made elsewhere", () => {
  it("says when it was loaded", () => {
    render(<SyncStatusBar />);
    set({ updatedElsewhereAt: SAVED_AT });
    const text = "Updated: changed elsewhere at 14:32";
    expect(seen()).toBe(`Saved 14:32${text}`);
    expect(heard()).toBe(text);
  });

  it("says when it could not be loaded, with Try again", () => {
    render(<SyncStatusBar />);
    set({ reloadFailed: true });
    expect(seen()).toBe(
      "Saved 14:32Changed elsewhere. The newer version could not be loaded.Try again"
    );
    fireEvent.click(button("Try again"));
    expect(h.sync.checkVersion).toHaveBeenCalledTimes(1);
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
