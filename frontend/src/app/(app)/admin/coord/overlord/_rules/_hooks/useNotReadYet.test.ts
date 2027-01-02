import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  testPageGuard,
  withPageGuard,
} from "../../../prompt-documents/__fixtures__/pageWriteGuard";
import { clause } from "../__fixtures__/documents";
import { coord, httpError } from "../__fixtures__/fakeCoord";
import { readDocument } from "../_lib/documentRead";
import { RULES_DOCUMENT } from "../_lib/ruleModel";
import { useNotReadYet } from "./useNotReadYet";

vi.mock("@/lib/api/operations/coordPromptDocuments", async () => {
  const { routes } = await import("../__fixtures__/fakeCoord");
  return routes;
});

/** A project of its own for each test: versions are kept once they were read. */
let project = 0;

/** The page with the rules as they stand now, when a run has read `lastRead`. */
async function page(lastRead: number | null | undefined) {
  const pin = { tenant: `t-${(project += 1)}` };
  const now = await readDocument(RULES_DOCUMENT, pin);
  if (now === null) throw new Error("no document");
  const asked = coord.requests().length;
  const { result } = renderHook(
    () => useNotReadYet(RULES_DOCUMENT, now, lastRead),
    { wrapper: withPageGuard(testPageGuard({ pin })) }
  );
  return { result, askedFor: () => coord.requests().slice(asked) };
}

beforeEach(() => {
  coord.serve("", [clause("a"), clause("b"), clause("c")]);
  coord.edit("a", { action: "another" });
  coord.edit("b", { status: "retired" });
});

describe("useNotReadYet", () => {
  it("names what changed after the version that a run read last, deletions too", async () => {
    const { result } = await page(1);
    expect(result.current).toMatchObject({ state: "loading", error: null });
    expect(result.current.ids).toEqual(new Set());
    await waitFor(() => expect(result.current.state).toBe("ready"));
    expect(result.current.ids).toEqual(new Set(["a", "b"]));
  });

  it("knows without asking that a run has read the newest version", async () => {
    const { result, askedFor } = await page(3);
    expect(result.current).toMatchObject({ state: "ready", ids: new Set() });
    expect(askedFor()).toEqual([]);
  });

  it("says that nothing is known when no run recorded a version", async () => {
    const { result, askedFor } = await page(null);
    expect(result.current.state).toBe("none");
    expect(askedFor()).toEqual([]);
  });

  it("waits until it is known what the runs have read", async () => {
    const { result } = await page(undefined);
    expect(result.current.state).toBe("idle");
  });

  it("says why it is not known, and asks again when told to", async () => {
    coord.failOnce("version", httpError(503, { detail: "coord is busy" }));
    const { result } = await page(2);
    await waitFor(() => expect(result.current.state).toBe("failed"));
    expect(result.current.error).toContain("coord is busy");
    expect(result.current.ids).toEqual(new Set());
    await act(() => result.current.again());
    expect(result.current).toMatchObject({
      state: "ready",
      error: null,
      ids: new Set(["b"]),
    });
  });
});
