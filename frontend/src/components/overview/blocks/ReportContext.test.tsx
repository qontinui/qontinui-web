/**
 * The in-app report source (`ReportContext.tsx`): a report is loaded once per
 * project, never served under another project after a switch, a load still in
 * flight for the old project is discarded, and a failed load is retried by the
 * next block that asks while a success stays cached.
 */

import { act, render, waitFor } from "@testing-library/react";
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

/** The active project, as a store the mocked tenant hook subscribes to. */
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
vi.mock("@/contexts/tenant-context", async (original) => {
  const React = await import("react");
  return {
    ...(await original<object>()),
    useOptionalTenant: () => ({
      activeTenantId: React.useSyncExternalStore(
        project.subscribe,
        project.get,
        project.get
      ),
    }),
  };
});

import { InPageBody, fence } from "./__fixtures__/render";
import {
  REPORT_ID,
  SLUG,
  reportRead,
  reportView,
} from "./__fixtures__/reportView";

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
    expect(REPORT_ID).toBeTruthy();
  });
});

describe("two identical blocks in one document", () => {
  it("get distinct UI Bridge ids, the first keeping the plain one", async () => {
    serve(viewTitled("Alpha review"));
    render(
      <InPageBody
        body={`${BLOCK}

${BLOCK}`}
      />
    );
    await waitFor(() =>
      expect(
        document.querySelectorAll('[data-overview-block="report-items"]')
      ).toHaveLength(2)
    );
    await waitFor(() => expect(shows("Alpha review")).toBe(true));
    const ids = [
      ...document.querySelectorAll('[data-overview-block="report-items"]'),
    ].map((el) => el.getAttribute("data-ui-bridge-id"));
    expect(new Set(ids).size).toBe(2);
    expect(ids).toContain(`overview.report.${SLUG}.items.all`);
    // No id on the page is used twice.
    const all = [...document.querySelectorAll("[data-ui-bridge-id]")].map(
      (el) => el.getAttribute("data-ui-bridge-id")
    );
    expect(all.filter((id, i) => all.indexOf(id) !== i)).toEqual([]);
  });
});
