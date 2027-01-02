import type { ReactNode } from "react";
import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  PINNED_PAGE,
  testPageGuard,
} from "../../../prompt-documents/__fixtures__/pageWriteGuard";
import { PageWriteGuardContext } from "../../../prompt-documents/_hooks/usePageWriteGuardContext";
import { clause, PREAMBLE, RULES, TWICE } from "../__fixtures__/documents";
import { coord, httpError } from "../__fixtures__/fakeCoord";
import { RULES_DOCUMENT } from "../_lib/ruleModel";
import { useOverlordDocument } from "./useOverlordDocument";
import type { WriteResult } from "./useOverlordDocument";

vi.mock("@/lib/api/operations/coordPromptDocuments", async () => {
  const { routes } = await import("../__fixtures__/fakeCoord");
  return routes;
});

const OTHER_PROJECT = {
  ...PINNED_PAGE,
  pageTenant: "t-other",
  pin: { tenant: "t-other" },
};
let guard = PINNED_PAGE;
const wrapper = ({ children }: { children: ReactNode }) => (
  <PageWriteGuardContext.Provider value={guard}>
    {children}
  </PageWriteGuardContext.Provider>
);
const mount = () =>
  renderHook(() => useOverlordDocument(RULES_DOCUMENT), { wrapper });

async function opened() {
  const page = mount();
  await waitFor(() => expect(page.result.current.state).toBe("ready"));
  const rule = (id: string) => {
    const found = page.result.current.entries.find((e) => e.id === id);
    if (!found) throw new Error(`no ${id}`);
    return found;
  };
  return { ...page, rule };
}

beforeEach(() => {
  guard = PINNED_PAGE;
  coord.serve(PREAMBLE, RULES);
});

describe("reading", () => {
  it("is loading first, and then gives the document of the page's project", async () => {
    const { result } = mount();
    expect(result.current).toMatchObject({
      state: "loading",
      error: null,
      entries: [],
      layout: { limits: [], headings: [], words: [] },
      version: null,
      changedAt: null,
      readAt: null,
      busy: false,
    });
    await waitFor(() => expect(result.current.state).toBe("ready"));
    expect(result.current).toMatchObject({
      error: null,
      version: 1,
      changedAt: "2027-01-01T10:00:00.000Z",
    });
    expect(result.current.entries.map((e) => e.id)).toEqual(
      RULES.map((row) => row.clause_id)
    );
    expect(result.current.layout.limits).toHaveLength(2);
    expect(result.current.readAt).not.toBeNull();
    expect(new Set(coord.requests().map((r) => r.tenant))).toEqual(
      new Set(["t-page"])
    );
  });

  it("says so when it failed, and reads again when asked", async () => {
    coord.failOnce("clauses", httpError(503, { detail: "coord is busy" }));
    const { result } = mount();
    await waitFor(() => expect(result.current.state).toBe("failed"));
    expect(result.current.error).toContain("coord is busy");
    expect(result.current.entries).toEqual([]);

    await act(() => result.current.refresh());
    expect(result.current).toMatchObject({ state: "ready", error: null });
  });

  it("keeps the entries that were read when a later read fails", async () => {
    const { result } = await opened();
    const { readAt } = result.current;
    coord.failOnce("clauses", httpError(503, { detail: "coord is busy" }));
    await act(() => result.current.refresh());
    expect(result.current).toMatchObject({
      state: "ready",
      error: expect.stringContaining("coord is busy"),
      readAt,
    });
    expect(result.current.entries).toHaveLength(RULES.length);
  });

  it("knows a project without such a document", async () => {
    coord.serveNothing();
    const { result } = mount();
    await waitFor(() => expect(result.current.state).toBe("absent"));
    expect(result.current).toMatchObject({ error: null, entries: [] });
  });

  it("says when the document is stored as one text, which takes no new entry", async () => {
    const { result } = await opened();
    expect(result.current.textOnly).toBe(false);
    coord.dropRows();
    await act(() => result.current.refresh());
    expect(result.current).toMatchObject({ state: "ready", textOnly: true });
  });

  it("reads nothing as long as the project is not known", () => {
    guard = testPageGuard();
    const { result, rerender } = mount();
    expect(result.current.state).toBe("loading");

    guard = testPageGuard({ tenantContext: PINNED_PAGE.tenantContext });
    rerender();
    expect(result.current).toMatchObject({
      state: "failed",
      error:
        "This page does not know which project to read. Select a project, or reload the page.",
    });
    expect(coord.requests()).toEqual([]);
  });

  it("is not ready before it is known whether you may change something", async () => {
    const reading = { ...PINNED_PAGE.tenantContext!, loading: true };
    guard = { ...PINNED_PAGE, tenantContext: { ...reading, tenants: [] } };
    const { result, rerender } = mount();
    await act(async () => void (await result.current.refresh()));
    expect(coord.requests()).not.toEqual([]);
    expect(result.current).toMatchObject({ state: "loading", entries: [] });

    guard = PINNED_PAGE;
    rerender();
    expect(result.current.state).toBe("ready");

    // It stays so while the same list is read once more.
    guard = { ...PINNED_PAGE, tenantContext: reading };
    rerender();
    expect(result.current.state).toBe("ready");
  });

  it("drops the entries of one project when the page turns to another", async () => {
    const { result, rerender } = await opened();
    const answerLate = coord.hold("read");
    act(() => void result.current.refresh());

    coord.serve(PREAMBLE, [clause("only-here")]);
    guard = OTHER_PROJECT;
    rerender();
    expect(result.current).toMatchObject({ state: "loading", entries: [] });
    await waitFor(() => expect(result.current.state).toBe("ready"));
    expect(result.current.entries.map((e) => e.id)).toEqual(["only-here"]);

    await act(async () => answerLate());
    expect(result.current.entries.map((e) => e.id)).toEqual(["only-here"]);
  });

  it("keeps the failure of this project when the one before answers late", async () => {
    const answerLate = coord.hold("read");
    const { result, rerender } = mount();
    coord.failOnce("clauses", httpError(503, { detail: "coord is busy" }));
    guard = OTHER_PROJECT;
    rerender();
    const failed = {
      state: "failed",
      error: expect.stringContaining("coord is busy"),
    };
    await waitFor(() => expect(result.current).toMatchObject(failed));

    await act(async () => answerLate());
    expect(result.current).toMatchObject(failed);
  });
});

describe("writing", () => {
  it("shows the change at once, and is busy until it is saved", async () => {
    const { result, rule } = await opened();
    let saved: Promise<WriteResult> | undefined;
    act(() => {
      saved = result.current.writes.setState(
        rule(TWICE.clause_id),
        "retired",
        "never used"
      );
    });
    expect(result.current.busy).toBe(true);
    await act(async () => void (await saved));
    expect(result.current.busy).toBe(false);
    await expect(saved).resolves.toMatchObject({ ok: true });
    expect(rule(TWICE.clause_id).state).toBe("deleted");
    expect(result.current.version).toBe(2);
  });

  it("saves one change at a time", async () => {
    const { result, rule } = await opened();
    const { writes } = result.current;
    const twice = rule(TWICE.clause_id);
    let answers: WriteResult[] = [];
    await act(async () => {
      answers = await Promise.all([
        writes.setState(twice, "retired", ""),
        writes.setState(twice, "proposed", ""),
      ]);
    });
    expect(answers[0]).toMatchObject({ ok: true });
    expect(answers[1]).toEqual({
      ok: false,
      why: "refused",
      message: "Nothing was saved: another change is still being saved.",
      now: null,
    });
    expect(coord.sent()).toHaveLength(1);
  });

  it("ends in the project in which it began, and leaves the page to the one that it shows", async () => {
    const { result, rerender, rule } = await opened();
    const answerLate = coord.hold("update");
    let saved: Promise<WriteResult> | undefined;
    act(() => {
      saved = result.current.writes.setState(
        rule(TWICE.clause_id),
        "retired",
        "never used"
      );
    });
    await waitFor(() => expect(coord.sent()).toHaveLength(1));
    guard = OTHER_PROJECT;
    rerender();
    await waitFor(() => expect(result.current.state).toBe("ready"));
    const { readAt } = result.current;
    const asked = coord.requests().length;

    await act(async () => {
      answerLate();
      await expect(saved).resolves.toMatchObject({ ok: true });
    });
    const since = coord.requests().slice(asked);
    expect(since.map((r) => r.tenant)).toEqual(["t-page", "t-page"]);
    expect(rule(TWICE.clause_id).state).toBe("in_force");
    expect(result.current).toMatchObject({ state: "ready", readAt });
  });

  it("asks the page's guard, and sends nothing when it says no", async () => {
    const { result, rerender, rule } = await opened();
    guard = { ...PINNED_PAGE, writeAllowed: () => false };
    rerender();
    await act(async () => {
      await expect(
        result.current.writes.setState(rule(TWICE.clause_id), "retired", "")
      ).resolves.toMatchObject({ why: "refused" });
    });
    expect(coord.sent()).toEqual([]);
  });

  it("writes the day of the person's own clock into the entry", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(2027, 0, 5, 23, 50) });
    try {
      const { result, rule } = await opened();
      await act(async () => {
        await result.current.writes.setState(
          rule(TWICE.clause_id),
          "retired",
          ""
        );
      });
      expect(rule(TWICE.clause_id).changed?.date).toBe("2027-01-05");
    } finally {
      vi.useRealTimers();
    }
  });
});
