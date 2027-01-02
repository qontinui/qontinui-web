import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  testPageGuard,
  withPageGuard,
} from "../../../prompt-documents/__fixtures__/pageWriteGuard";
import { entry } from "../__fixtures__/documents";
import { coord, httpError } from "../__fixtures__/fakeCoord";
import { RULES_DOCUMENT } from "../_lib/ruleModel";
import type { Entry } from "../_lib/ruleModel";
import { useEntryAtVersion, useEntryHistory } from "./useEntryHistory";

vi.mock("@/lib/api/operations/coordPromptDocuments", async () => {
  const { routes } = await import("../__fixtures__/fakeCoord");
  return routes;
});

/** A project of its own for each test: versions are kept once they were read. */
let project = 0;
const wrapper = () =>
  withPageGuard(testPageGuard({ pin: { tenant: `t-${(project += 1)}` } }));

const history = (shown: Entry | null) =>
  renderHook(({ shown }) => useEntryHistory(RULES_DOCUMENT, shown), {
    wrapper: wrapper(),
    initialProps: { shown },
  });

const one = entry("a", { action: "one" });
const three = entry("a", {
  action: "three",
  bounds: "Changed 2027-01-03 by the operator: shorter",
});

beforeEach(() => {
  coord.serve("", [one.clause]);
  coord.edit("a", { action: "two" }, { by: "agent:one", note: "clearer" });
  coord.edit("a", { action: "three", bounds: three.clause.bounds });
});

describe("useEntryHistory", () => {
  it("gives the text before the last change, and who changed it when and why", async () => {
    const { result } = history(three);
    expect(result.current).toMatchObject({ state: "loading", before: null });
    await waitFor(() => expect(result.current.state).toBe("ready"));
    expect(result.current).toMatchObject({
      error: null,
      what: "changed",
      before: { then: "two" },
      after: { then: "three" },
      changedAt: "2027-01-03T10:00:00.000Z",
      by: "the operator",
      note: "shorter",
      version: 3,
    });
  });

  it("goes back change by change, until there is none before", async () => {
    const { result } = history(three);
    await waitFor(() => expect(result.current.state).toBe("ready"));
    act(() => result.current.older());
    await waitFor(() => expect(result.current.version).toBe(2));
    expect(result.current).toMatchObject({
      state: "ready",
      before: { then: "one" },
      after: { then: "two" },
      by: "an agent",
      note: "clearer",
    });
    act(() => result.current.older());
    await waitFor(() => expect(result.current.state).toBe("none"));
    expect(result.current).toMatchObject({ before: null, version: null });
  });

  it("starts again at the last change once the entry reads differently", async () => {
    const { result, rerender } = history(three);
    await waitFor(() => expect(result.current.state).toBe("ready"));
    act(() => result.current.older());
    await waitFor(() => expect(result.current.version).toBe(2));

    coord.edit("a", { action: "four" });
    rerender({ shown: entry("a", { ...three.clause, action: "four" }) });
    await waitFor(() => expect(result.current.version).toBe(4));
    expect(result.current.before?.then).toBe("three");
  });

  it("asks nothing before somebody wants to know", () => {
    const asked = coord.requests().length;
    expect(history(null).result.current.state).toBe("idle");
    expect(coord.requests()).toHaveLength(asked);
  });

  it("says so when it could not be read, and reads again when told to", async () => {
    coord.failOnce("versions", httpError(503, { detail: "coord is busy" }));
    const { result } = history(three);
    await waitFor(() => expect(result.current.state).toBe("failed"));
    expect(result.current.error).toContain("coord is busy");
    await act(() => result.current.again());
    expect(result.current).toMatchObject({
      state: "ready",
      error: null,
      before: { then: "two" },
    });
  });
});

describe("useEntryAtVersion", () => {
  const at = (id: string | null, version: number | null) =>
    renderHook(({ id }) => useEntryAtVersion(RULES_DOCUMENT, id, version), {
      wrapper: wrapper(),
      initialProps: { id },
    });

  it("shows an entry as a version held it, and says when that was", async () => {
    const { result, rerender } = at("a", 2);
    await waitFor(() => expect(result.current.state).toBe("ready"));
    expect(result.current).toMatchObject({
      entry: { then: "two" },
      writtenAt: "2027-01-02T10:00:00.000Z",
    });
    rerender({ id: "b" });
    expect(result.current).toMatchObject({ state: "ready", entry: null });
  });

  it("asks nothing without an entry or a version", () => {
    expect(at(null, 2).result.current.state).toBe("idle");
    expect(at("a", null).result.current.state).toBe("idle");
  });

  it("fails for a version that does not exist", async () => {
    const { result } = at("a", 99);
    await waitFor(() => expect(result.current.state).toBe("failed"));
    expect(result.current.entry).toBeNull();
  });
});
