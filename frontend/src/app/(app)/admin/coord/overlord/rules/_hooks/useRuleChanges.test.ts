import { renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  testPageGuard,
  withPageGuard,
} from "../../../prompt-documents/__fixtures__/pageWriteGuard";
import { clause } from "../../_rules/__fixtures__/documents";
import { coord, httpError } from "../../_rules/__fixtures__/fakeCoord";
import { readDocument } from "../../_rules/_lib/documentRead";
import { RULES_DOCUMENT } from "../../_rules/_lib/ruleModel";
import { useRuleChanges } from "./useRuleChanges";

vi.mock("@/lib/api/operations/coordPromptDocuments", async () => {
  const { routes } = await import("../../_rules/__fixtures__/fakeCoord");
  return routes;
});

const BEFORE_ALL = "2026-12-31T12:00:00Z";
let project = 0;

/** What changed since the first version, in a project of its own. */
async function mount() {
  const pin = { tenant: `rule-changes-${(project += 1)}` };
  const read = async () => {
    const document = await readDocument(RULES_DOCUMENT, pin);
    if (document === null) throw new Error("no document");
    return document;
  };
  const { result, rerender } = renderHook(
    (rules) => useRuleChanges(rules, BEFORE_ALL),
    {
      initialProps: await read(),
      wrapper: withPageGuard(testPageGuard({ pin })),
    }
  );
  return {
    result,
    ids: () => result.current.changes.map(({ id }) => id),
    readAgain: async () => rerender(await read()),
  };
}

beforeEach(() =>
  coord.serve("", [
    clause("a"),
    clause("b"),
    clause("idea", { status: "proposed" }),
  ])
);

describe("useRuleChanges", () => {
  it("lists rules that changed, came or went, and no suggestion", async () => {
    coord.edit("a", { action: "another" });
    coord.edit("b", { status: "retired" });
    coord.edit("idea", { action: "a better idea" });
    const { result, ids } = await mount();
    await waitFor(() => expect(result.current.state).toBe("ready"));
    expect(ids()).toEqual(["a", "b"]);
  });

  it("keeps the last answer while it is asked again after a change", async () => {
    coord.edit("a", { action: "another" });
    const { result, ids, readAgain } = await mount();
    await waitFor(() => expect(ids()).toEqual(["a"]));

    coord.edit("b", { action: "another" });
    await readAgain();
    expect(result.current.state).toBe("ready");
    expect(ids()).toEqual(["a"]);
    await waitFor(() => expect(ids()).toEqual(["a", "b"]));
  });

  it("does not pass an old answer off as a new one that could not be read", async () => {
    coord.edit("a", { action: "another" });
    const { result, ids, readAgain } = await mount();
    await waitFor(() => expect(ids()).toEqual(["a"]));

    coord.edit("b", { action: "another" });
    coord.failOnce("versions", httpError(503));
    await readAgain();
    await waitFor(() => expect(result.current.state).toBe("failed"));
    expect(ids()).toEqual([]);
  });
});
