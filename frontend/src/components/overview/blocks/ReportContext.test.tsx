/**
 * The in-app report source (`ReportContext.tsx`): a report is loaded once per
 * project, never served under another project after a switch, a load still in
 * flight for the old project is discarded, and a failed load is retried by the
 * next block that asks while a success stays cached.
 */

import {
  act,
  fireEvent,
  render as rtlRender,
  screen,
  waitFor,
} from "@testing-library/react";
import {
  StrictMode,
  useSyncExternalStore,
  type ReactElement,
  type ReactNode,
} from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  listResource: vi.fn(),
  fetchReportView: vi.fn(),
  fetchPageBacklinks: vi.fn(async () => []),
}));
vi.mock("@/components/overview/editing/api", async (original) => ({
  ...(await original<object>()),
  ...api,
}));

/** The active project, as a store the page's view follows. */
const project = vi.hoisted(() => {
  let id: string | null = "project-a";
  const listeners = new Set<() => void>();
  return {
    get: () => id,
    set(next: string | null) {
      id = next;
      listeners.forEach((l) => l());
    },
    subscribe(l: () => void) {
      listeners.add(l);
      return () => listeners.delete(l);
    },
  };
});
/** How the project list's own read stands. */
const tenants = vi.hoisted(() => {
  let state = { loading: false, error: null as string | null };
  const listeners = new Set<() => void>();
  return {
    get: () => state,
    set(next: typeof state) {
      state = next;
      listeners.forEach((l) => l());
    },
    subscribe(l: () => void) {
      listeners.add(l);
      return () => listeners.delete(l);
    },
  };
});

import { renderInPresentationMode } from "@/test/presentation";
import { ResourceError } from "@/components/overview/editing/api";
import { ReportProvider, landLoad, type ReportLoad } from "./ReportContext";
import { OverviewViewProvider, teamOverviewView } from "../view-context";
import { InPageBody, fence } from "./__fixtures__/render";
import {
  OTHER_SLUG,
  SLUG,
  reportRead,
  reportView,
} from "./__fixtures__/reportView";

/** The console, on the project and project list the stores hold. */
function InConsole({ children }: { children: ReactNode }) {
  const list = useSyncExternalStore(
    tenants.subscribe,
    tenants.get,
    tenants.get
  );
  const id = useSyncExternalStore(project.subscribe, project.get, project.get);
  return (
    <OverviewViewProvider
      view={teamOverviewView(
        { ...list, tenants: [], activeTenantId: id },
        null
      )}
    >
      {children}
    </OverviewViewProvider>
  );
}
const render = (ui: ReactElement) => rtlRender(ui, { wrapper: InConsole });

const BLOCK = fence("report-items", `report: ${SLUG}`);
const viewTitled = (title: string) =>
  reportView({ report: reportRead({ title }) });
const shows = (title: string) =>
  document.body.textContent?.includes(title) ?? false;

/** Serve `view` as the one report of the project, at once. */
function serve(view: ReturnType<typeof viewTitled>) {
  api.listResource.mockImplementation(async () => ({
    items: [view.report],
    total: 1,
    can_edit: false,
    degraded: null,
  }));
  api.fetchReportView.mockImplementation(async () => view);
}

beforeEach(() => {
  vi.clearAllMocks();
  tenants.set({ loading: false, error: null });
  project.set("project-a");
  window.history.replaceState({}, "", "/overview/documents/doc-1");
});

describe("a project switch inside one document", () => {
  it("never shows project A's report under project B", async () => {
    serve(viewTitled("Alpha review"));
    render(<InPageBody body={BLOCK} />);
    await waitFor(() => expect(shows("Alpha review")).toBe(true));

    serve(viewTitled("Beta review"));
    act(() => project.set("project-b"));
    // At once, before B's read lands: not A's report.
    expect(shows("Alpha review")).toBe(false);
    await waitFor(() => expect(shows("Beta review")).toBe(true));
    expect(shows("Alpha review")).toBe(false);
  });

  it("discards a load still in flight for the old project", async () => {
    let answerA: (v: unknown) => void = () => {};
    api.listResource.mockImplementationOnce(
      () => new Promise((resolve) => (answerA = resolve))
    );
    render(<InPageBody body={BLOCK} />);
    await waitFor(() => expect(api.listResource).toHaveBeenCalledTimes(1));

    serve(viewTitled("Beta review"));
    act(() => project.set("project-b"));
    await waitFor(() => expect(shows("Beta review")).toBe(true));

    // A's list answers late, and its view read would be made under B.
    const alpha = viewTitled("Alpha review");
    api.fetchReportView.mockResolvedValue(alpha);
    await act(async () => {
      answerA({ items: [alpha.report], total: 1, degraded: null });
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(shows("Alpha review")).toBe(false);
    expect(shows("Beta review")).toBe(true);
  });
});

describe("a failed load", () => {
  it("is retried by the next block that asks, and a success stays cached", async () => {
    api.listResource.mockRejectedValueOnce(
      new Error("GET /api/v1/overview/reports failed: 503 - down")
    );
    const view = viewTitled("Alpha review");
    api.listResource.mockImplementation(async () => ({
      items: [view.report],
      total: 1,
      can_edit: false,
      degraded: null,
    }));
    api.fetchReportView.mockResolvedValue(view);

    const { rerender } = render(<InPageBody body={BLOCK} />);
    await waitFor(() =>
      expect(
        document.querySelector('[data-overview-block="report-items"]')
          ?.textContent
      ).toMatch(/can.t be read/i)
    );
    expect(api.listResource).toHaveBeenCalledTimes(1);

    // A second block asks for the same report: it reads again.
    rerender(<InPageBody body={`${BLOCK}\n\n${BLOCK}`} />);
    await waitFor(() => expect(shows("Alpha review")).toBe(true));
    expect(api.listResource).toHaveBeenCalledTimes(2);

    // Success stays cached: a third block makes no further read.
    rerender(<InPageBody body={`${BLOCK}\n\n${BLOCK}\n\n${BLOCK}`} />);
    await waitFor(() =>
      expect(
        document.querySelectorAll('[data-overview-block="report-items"]')
      ).toHaveLength(3)
    );
    expect(api.listResource).toHaveBeenCalledTimes(2);
  });
});

const ITEM = '[data-overview-block="report-items"]';
const blockIds = () =>
  [...document.querySelectorAll(ITEM)].map((el) =>
    el.getAttribute("data-ui-bridge-id")
  );
const allIds = () =>
  [...document.querySelectorAll("[data-ui-bridge-id]")].map((el) =>
    el.getAttribute("data-ui-bridge-id")
  );
const duplicates = (ids: (string | null)[]) =>
  ids.filter((id, i) => ids.indexOf(id) !== i);
const PLAIN = `overview.report.${SLUG}.items.all`;

async function blocks(count: number) {
  await waitFor(() =>
    expect(document.querySelectorAll(ITEM)).toHaveLength(count)
  );
  await waitFor(() => expect(shows("Alpha review")).toBe(true));
}

describe("identical blocks in one document", () => {
  it("get distinct UI Bridge ids, one keeping the plain id", async () => {
    serve(viewTitled("Alpha review"));
    render(<InPageBody body={[BLOCK, BLOCK].join("\n\n")} />);
    await blocks(2);
    expect(new Set(blockIds()).size).toBe(2);
    expect(blockIds()).toContain(PLAIN);
    expect(duplicates(allIds())).toEqual([]);
  });

  it("stay unique when a live edit inserts an identical fence above, and when one is removed", async () => {
    serve(viewTitled("Alpha review"));
    const { rerender } = render(
      <InPageBody body={[BLOCK, BLOCK].join("\n\n")} />
    );
    await blocks(2);

    rerender(<InPageBody body={[BLOCK, BLOCK, BLOCK].join("\n\n")} />);
    await blocks(3);
    expect(new Set(blockIds()).size).toBe(3);
    expect(duplicates(allIds())).toEqual([]);

    rerender(<InPageBody body={BLOCK} />);
    await blocks(1);
    expect(blockIds()).toEqual([PLAIN]);
    expect(duplicates(allIds())).toEqual([]);

    // The numbers a removed block gave back are handed out again.
    rerender(<InPageBody body={[BLOCK, BLOCK].join("\n\n")} />);
    await blocks(2);
    expect([...blockIds()].sort()).toEqual([PLAIN, `${PLAIN}#2`].sort());
  });

  it("keeps the plain id for a lone block under StrictMode", async () => {
    serve(viewTitled("Alpha review"));
    render(
      <StrictMode>
        <InPageBody body={BLOCK} />
      </StrictMode>
    );
    await blocks(1);
    expect(blockIds()).toEqual([PLAIN]);
  });

  it("do not collide across two documents under one provider", async () => {
    serve(viewTitled("Alpha review"));
    render(
      <ReportProvider views={[]}>
        <InPageBody body={BLOCK} />
        <InPageBody body={BLOCK} />
      </ReportProvider>
    );
    await blocks(2);
    expect(new Set(blockIds()).size).toBe(2);
    expect(
      duplicates(allIds().filter((id) => id?.startsWith("overview.report.")))
    ).toEqual([]);
  });
});

describe("a project visited again", () => {
  it("reads afresh on A -> B -> A and drops the first visit's late answer", async () => {
    let answerFirstA: (v: unknown) => void = () => {};
    api.listResource.mockImplementationOnce(
      () => new Promise((resolve) => (answerFirstA = resolve))
    );
    render(<InPageBody body={BLOCK} />);
    await waitFor(() => expect(api.listResource).toHaveBeenCalledTimes(1));

    serve(viewTitled("Beta review"));
    act(() => project.set("project-b"));
    await waitFor(() => expect(shows("Beta review")).toBe(true));

    serve(viewTitled("Alpha again"));
    act(() => project.set("project-a"));
    await waitFor(() => expect(shows("Alpha again")).toBe(true));
    // A new visit: a fresh read, not the first visit's.
    expect(api.listResource).toHaveBeenCalledTimes(3);

    const stale = viewTitled("Alpha first visit");
    api.fetchReportView.mockResolvedValue(stale);
    await act(async () => {
      answerFirstA({ items: [stale.report], total: 1, degraded: null });
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(shows("Alpha first visit")).toBe(false);
    expect(shows("Alpha again")).toBe(true);
  });
});

describe("a report that failed to load", () => {
  it("offers Try again, which reads it again", async () => {
    api.listResource.mockRejectedValueOnce(
      new Error("GET /api/v1/overview/reports failed: 503 - down")
    );
    serveAfterFailure();
    render(<InPageBody body={BLOCK} />);
    const button = await screen.findByRole("button", { name: "Try again" });
    expect(button.getAttribute("data-ui-bridge-id")).toBe(`${PLAIN}.retry`);
    expect(api.listResource).toHaveBeenCalledTimes(1);
    fireEvent.click(button);
    await waitFor(() => expect(shows("Alpha review")).toBe(true));
    expect(api.listResource).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });
});

describe("a report the page does not hold, inside a ReportProvider", () => {
  const settle = () =>
    act(async () => {
      await new Promise((r) => setTimeout(r, 50));
    });
  const page = (slug: string) => (
    <ReportProvider views={[viewTitled("Alpha review")]} bound={SLUG}>
      <InPageBody body={fence("report-items", `report: ${slug}`)} />
    </ReportProvider>
  );

  it("is read once when its read fails, however often the page renders", async () => {
    api.listResource.mockRejectedValue(
      new Error("GET /api/v1/overview/reports failed: 500 - boom")
    );
    const { rerender } = render(page(OTHER_SLUG));
    await screen.findByRole("button", { name: "Try again" });
    await settle();
    expect(api.listResource).toHaveBeenCalledTimes(1);
    rerender(page(OTHER_SLUG));
    await settle();
    expect(api.listResource).toHaveBeenCalledTimes(1);
  });

  it("is not read again when the page's own report arrives", async () => {
    api.listResource.mockRejectedValue(
      new Error("GET /api/v1/overview/reports failed: 500 - boom")
    );
    const body = (
      <InPageBody body={fence("report-items", `report: ${OTHER_SLUG}`)} />
    );
    const { rerender } = render(
      <ReportProvider
        views={[]}
        bound={SLUG}
        owned={{
          slug: SLUG,
          load: { state: "loading" },
          retry: async () => {},
        }}
      >
        {body}
      </ReportProvider>
    );
    await screen.findByRole("button", { name: "Try again" });
    rerender(
      <ReportProvider views={[viewTitled("Alpha review")]} bound={SLUG}>
        {body}
      </ReportProvider>
    );
    await settle();
    expect(api.listResource).toHaveBeenCalledTimes(1);
  });

  it("is read once when the providers are nested", async () => {
    api.listResource.mockRejectedValue(
      new Error("GET /api/v1/overview/reports failed: 500 - boom")
    );
    render(<ReportProvider views={[]}>{page(OTHER_SLUG)}</ReportProvider>);
    await screen.findByRole("button", { name: "Try again" });
    await settle();
    expect(api.listResource).toHaveBeenCalledTimes(1);
  });

  it("is asked for once the page stops holding it", async () => {
    serve(viewTitled("Alpha read again"));
    const { rerender } = render(page(SLUG));
    await settle();
    expect(api.listResource).not.toHaveBeenCalled();
    rerender(
      <ReportProvider views={[]} bound={SLUG}>
        <InPageBody body={BLOCK} />
      </ReportProvider>
    );
    await waitFor(() => expect(shows("Alpha read again")).toBe(true));
    expect(api.listResource).toHaveBeenCalledTimes(1);
  });
});

describe("a refused or unanswered report", () => {
  const text = () => document.querySelector(ITEM)?.textContent ?? "";

  it("says the server's own reason for a refusal, and offers no Try again", async () => {
    api.listResource.mockRejectedValue(
      new ResourceError(
        403,
        "not_shared_with_you",
        "This part of the overview isn't shared with you."
      )
    );
    render(<InPageBody body={BLOCK} />);
    await screen.findByText("You can't open this report.");
    expect(text()).toContain(
      "This part of the overview isn't shared with you."
    );
    expect(text()).not.toMatch(/Try again/);
  });

  it.each([
    [401, /Your session has expired/],
    [503, /isn't responding right now/],
  ])("words a %i by its status", async (status, words) => {
    api.listResource.mockRejectedValue(
      new ResourceError(status, null, "The server's sentence.")
    );
    render(<InPageBody body={BLOCK} />);
    await screen.findByRole("button", { name: "Try again" });
    expect(text()).toMatch(words);
  });
});

describe("before the project list has resolved", () => {
  it("reads nothing, then reads once it has", async () => {
    serve(viewTitled("Alpha review"));
    tenants.set({ loading: true, error: null });
    render(<InPageBody body={BLOCK} />);
    await waitFor(() =>
      expect(
        document.querySelector('[aria-label="Loading the report"]')
      ).not.toBeNull()
    );
    expect(api.listResource).not.toHaveBeenCalled();
    // The project itself does not change: only its list has landed.
    act(() => tenants.set({ loading: false, error: null }));
    await waitFor(() => expect(shows("Alpha review")).toBe(true));
    expect(api.listResource).toHaveBeenCalledTimes(1);
  });

  it("shows no report while the list has failed, and offers no Try again", async () => {
    serve(viewTitled("Alpha review"));
    tenants.set({ loading: false, error: "GET /x failed: 503 - down" });
    render(<InPageBody body={BLOCK} />);
    await screen.findByText("This report can't be read right now.");
    expect(api.listResource).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });
});

describe("a report named as a writer types it", () => {
  it("finds the report by the server's own slug rule", async () => {
    serve(viewTitled("Alpha review"));
    render(
      <InPageBody body={fence("report-items", "report: Plátform-Review")} />
    );
    await waitFor(() => expect(shows("Alpha review")).toBe(true));
    expect(api.listResource).toHaveBeenCalledWith(
      "reports",
      { slug: SLUG },
      { pin: undefined }
    );
  });
});

function serveAfterFailure() {
  const view = viewTitled("Alpha review");
  api.listResource.mockImplementation(async () => ({
    items: [view.report],
    total: 1,
    can_edit: false,
    degraded: null,
  }));
  api.fetchReportView.mockResolvedValue(view);
}

/** The ids the UI Bridge registry holds, read from the registry itself. */
function registered(view: ReturnType<typeof renderInPresentationMode>) {
  const bridge = view.uiBridge;
  if (!("registry" in bridge)) throw new Error("no registry to read");
  return bridge.registry.getAllComponents().map((c) => c.id);
}

describe("Try again's UI Bridge registration", () => {
  it("never replaces or removes another block's, and leaves no private id behind", async () => {
    api.listResource.mockRejectedValue(
      new Error("GET /api/v1/overview/reports failed: 503 - down")
    );
    const view = renderInPresentationMode(<InPageBody body={BLOCK} />, {
      wrapper: InConsole,
    });
    await screen.findByRole("button", { name: "Try again" });
    await waitFor(() => expect(registered(view)).toContain(`${PLAIN}.retry`));

    // An identical block mounts while the first is registered.
    view.rerender(<InPageBody body={[BLOCK, BLOCK].join("\n\n")} />);
    await waitFor(() =>
      expect(screen.getAllByRole("button", { name: "Try again" })).toHaveLength(
        2
      )
    );
    await waitFor(() => expect(registered(view)).toContain(`${PLAIN}#2.retry`));
    const ids = registered(view).filter((id) => id.includes(".retry"));
    expect(ids).toContain(`${PLAIN}.retry`);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.filter((id) => id.includes(".pending."))).toEqual([]);
  });
});

describe("Try again while a read is outstanding", () => {
  it("is busy and issues no second read, and says so when the read fails again", async () => {
    api.listResource.mockRejectedValueOnce(
      new Error("GET /api/v1/overview/reports failed: 503 - down")
    );
    render(<InPageBody body={BLOCK} />);
    const button = await screen.findByRole("button", { name: "Try again" });
    expect(api.listResource).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(/Still can.t be read/)).toBeNull();

    let fail: (e: Error) => void = () => {};
    api.listResource.mockImplementationOnce(
      () => new Promise((_, reject) => (fail = reject))
    );
    fireEvent.click(button);
    fireEvent.click(button);
    await waitFor(() => expect(api.listResource).toHaveBeenCalledTimes(2));
    expect(button.hasAttribute("disabled")).toBe(true);
    expect(button.getAttribute("aria-busy")).toBe("true");
    expect(api.listResource).toHaveBeenCalledTimes(2);

    await act(async () => fail(new Error("GET /x failed: 503 - still down")));
    await waitFor(() =>
      expect(screen.getByText(/Still can.t be read/).textContent).toMatch(
        /tried again\)/
      )
    );
    const again = screen.getByRole("button", { name: "Try again" });
    expect(again.hasAttribute("disabled")).toBe(false);

    // A second failure changes the announced text again.
    api.listResource.mockRejectedValueOnce(new Error("failed: 503 - down"));
    fireEvent.click(again);
    await waitFor(() =>
      expect(screen.getByText(/Still can.t be read/).textContent).toMatch(
        /tried again 2 times/
      )
    );
  });
});

describe("landLoad", () => {
  const ready = (title: string): ReportLoad => ({
    state: "error",
    message: title,
  });
  it("drops an answer from an older visit than the one held, and applies a newer one", () => {
    const held = { visit: 2, loads: { a: ready("current") } };
    expect(landLoad(held, 1, "a", ready("stale"))).toBe(held);
    const next = landLoad(held, 3, "b", ready("newer"));
    expect(next).toEqual({ visit: 3, loads: { b: ready("newer") } });
    const same = landLoad(held, 2, "b", ready("same visit"));
    expect(same.loads).toEqual({
      a: ready("current"),
      b: ready("same visit"),
    });
  });
});
