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
import { useChangesSince } from "./useChangesSince";

vi.mock("@/lib/api/operations/coordPromptDocuments", async () => {
  const { routes } = await import("../__fixtures__/fakeCoord");
  return routes;
});

/** A project of its own for each test: versions are kept once they were read. */
let project = 0;

/** What the page shows somebody who looks now, and looked before at `since`. */
async function changes(since: string | null) {
  const pin = { tenant: `t-hook-${(project += 1)}` };
  const now = await readDocument(RULES_DOCUMENT, pin);
  if (now === null) throw new Error("no document");
  const asked = coord.requests().length;
  const { result } = renderHook(
    () => useChangesSince(RULES_DOCUMENT, now, since),
    { wrapper: withPageGuard(testPageGuard({ pin })) }
  );
  return { result, askedFor: () => coord.requests().slice(asked) };
}

const SINCE = "2027-01-01T12:00:00Z";

beforeEach(() => {
  coord.serve("", [clause("a")]);
  coord.edit("a", { action: "another" }, { by: "agent:one" });
});

describe("useChangesSince", () => {
  it("lists nothing until the answer is there", async () => {
    const { result } = await changes(SINCE);
    expect(result.current).toMatchObject({
      state: "loading",
      error: null,
      changes: [],
      writtenDown: null,
    });
    await waitFor(() => expect(result.current.state).toBe("ready"));
    expect(result.current.changes).toMatchObject([
      { id: "a", what: "changed", by: "an agent" },
    ]);
  });

  it("asks nothing on a first visit", async () => {
    const { result, askedFor } = await changes(null);
    expect(result.current.state).toBe("idle");
    expect(askedFor()).toEqual([]);
  });

  it("says why it is not known, and asks again when told to", async () => {
    coord.failOnce("versions", httpError(503, { detail: "coord is busy" }));
    const { result } = await changes(SINCE);
    await waitFor(() => expect(result.current.state).toBe("failed"));
    expect(result.current.error).toContain("coord is busy");
    await act(() => result.current.again());
    expect(result.current).toMatchObject({
      state: "ready",
      error: null,
      changes: [{ id: "a" }],
    });
  });
});
