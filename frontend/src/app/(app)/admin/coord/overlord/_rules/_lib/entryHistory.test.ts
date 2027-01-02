import { beforeEach, describe, expect, it, vi } from "vitest";
import type {
  Clause,
  PromptDocumentVersionMeta,
} from "../../../prompt-documents/types";
import { clause, entry } from "../__fixtures__/documents";
import { coord } from "../__fixtures__/fakeCoord";
import { creditOf, findEdit, lastChange } from "./entryHistory";
import { RULES_DOCUMENT } from "./ruleModel";

vi.mock("@/lib/api/operations/coordPromptDocuments", async () => {
  const { routes } = await import("../__fixtures__/fakeCoord");
  return routes;
});

function version(
  number: number,
  fields: Partial<PromptDocumentVersionMeta> = {}
): PromptDocumentVersionMeta {
  return {
    id: `version-${number}`,
    version_number: number,
    description: null,
    edited_by: null,
    created_at: `2027-01-01T00:00:${String(number % 60).padStart(2, "0")}Z`,
    ...fields,
  };
}

describe("creditOf", () => {
  const plain = entry("a");
  const signed = entry("a", {
    bounds: "Changed 2027-01-04 by the operator: too strict",
  });
  const noon = { created_at: "2027-01-05T12:00:00Z" };

  it("takes the line that the change left in the entry, and the time of its version", () => {
    const agents = version(2, { ...noon, edited_by: "agent:one" });
    const line = { by: "the operator", note: "too strict" };
    expect(creditOf(plain, signed, agents)).toEqual({
      on: "2027-01-05T12:00:00Z",
      ...line,
    });
    // Several versions could have brought it: then the line alone is known.
    expect(creditOf(plain, signed, null)).toEqual({
      on: "2027-01-04",
      ...line,
    });
  });

  it("does not take the line of an earlier change", () => {
    const again = { ...signed, title: "b" };
    expect(creditOf(signed, again, null)).toEqual({
      on: null,
      by: null,
      note: null,
    });
    expect(
      creditOf(
        signed,
        again,
        version(3, { ...noon, edited_by: "agent:one", description: "shorter" })
      )
    ).toEqual({
      on: "2027-01-05T12:00:00Z",
      by: "an agent",
      note: "shorter",
    });
  });

  it.each([
    ["operator:one:somebody@example.com", "the operator"],
    ["session:one", "an agent"],
    ["device:one", "an agent"],
    ["importer", null],
    [null, null],
  ])("calls the author %s by what they are: %s", (edited_by, by) => {
    expect(creditOf(plain, null, version(2, { edited_by })).by).toBe(by);
  });

  it("does not show a count of entries as a reason", () => {
    const description = "recompiled from 166 clause(s)";
    expect(creditOf(plain, null, version(2, { description })).note).toBeNull();
  });
});

describe("lastChange", () => {
  /** 300 versions; the entry was added in 40 and changed in 73 and 200. */
  const versions = Array.from({ length: 300 }, (_, i) => version(300 - i));
  const read = vi.fn(async (number: number) => {
    if (number < 40) return null;
    return entry("a", {
      action: number < 73 ? "one" : number < 200 ? "two" : "three",
    });
  });
  beforeEach(() => void read.mockClear());

  const from = (newest: number) =>
    lastChange(
      versions.filter((v) => v.version_number <= newest),
      read
    );

  it("finds the version that brought the present text, and the text before it", async () => {
    await expect(from(300)).resolves.toMatchObject({
      version: 200,
      before: { then: "two" },
      after: { then: "three" },
    });
    await expect(from(200)).resolves.toMatchObject({ version: 200 });
    await expect(from(199)).resolves.toMatchObject({
      version: 73,
      before: { then: "one" },
    });
  });

  it("finds the version that added it", async () => {
    await expect(from(72)).resolves.toMatchObject({
      version: 40,
      before: null,
      after: { then: "one" },
    });
  });

  it("finds none when it reads the same since the first version", async () => {
    await expect(from(39)).resolves.toBeNull();
    await expect(
      lastChange([version(1)], async () => entry("a"))
    ).resolves.toBeNull();
    await expect(lastChange([], async () => null)).resolves.toBeNull();
  });

  it("reads few of the versions, and only the two newest for a fresh change", async () => {
    await from(300);
    expect(new Set(read.mock.calls.map(([n]) => n)).size).toBeLessThan(18);
    read.mockClear();
    await from(200);
    expect(new Set(read.mock.calls.map(([n]) => n))).toEqual(
      new Set([200, 199])
    );
  });

  it.each<[string, Partial<Clause>]>([
    ["title", { trigger: "another\nwhen" }],
    ["case", { trigger: "a\nanother" }],
    ["action", { action: "another" }],
    ["exception", { anti_triggers: ["another"] }],
    ["reason", { bounds: "Why: another" }],
    ["sentence of yours", { bounds: 'The operator, 2027-01-04: "another"' }],
    ["built-in part", { bounds: "Built in: another" }],
    ["program that holds it", { links: ["enforced-by:coord"] }],
    ["reach", { links: ["change-by:program"] }],
    ["question", { links: ["question:another"] }],
    ["kind", { links: ["kind:general"] }],
    ["rule", { depends_on: ["another"] }],
    ["state", { status: "retired" }],
    ["note on it", { bounds: "Changed 2027-01-04 by the operator: another" }],
  ])("sees another %s", async (_what, fields) => {
    const then = { trigger: "a\nwhen", action: "then" };
    await expect(
      lastChange([version(2), version(1)], async (number) =>
        entry("a", number === 2 ? { ...then, ...fields } : then)
      )
    ).resolves.toMatchObject({ version: 2 });
  });

  it("does not call a request for a change a change", async () => {
    const asked = async (number: number) =>
      entry("a", { bounds: number === 2 ? "Asked 2027-01-05: shorter" : "" });
    await expect(
      lastChange([version(2), version(1)], asked)
    ).resolves.toBeNull();
  });
});

describe("findEdit", () => {
  const find = (steps: number, tenant: string) =>
    findEdit(RULES_DOCUMENT, "a", steps, { tenant });

  it("goes back change by change, over versions that changed another rule", async () => {
    coord.serve("", [clause("a", { action: "one" }), clause("b")]);
    coord.edit("a", { action: "two" }, { by: "agent:one", note: "clearer" });
    coord.edit("b", { action: "other" });
    coord.edit("a", {
      action: "three",
      bounds: "Changed 2027-01-04 by the operator: shorter",
    });
    coord.edit("b", { action: "another" });
    coord.edit("a", { status: "retired" });

    await expect(find(1, "t-steps")).resolves.toMatchObject({
      version: 6,
      what: "deleted",
      before: { state: "in_force" },
      after: { state: "deleted" },
    });
    await expect(find(2, "t-steps")).resolves.toMatchObject({
      version: 4,
      what: "changed",
      before: { then: "two" },
      after: { then: "three" },
      changedAt: "2027-01-04T10:00:00.000Z",
      by: "the operator",
      note: "shorter",
    });
    await expect(find(3, "t-steps")).resolves.toMatchObject({
      version: 2,
      before: { then: "one" },
      after: { then: "two" },
      by: "an agent",
      note: "clearer",
    });
    await expect(find(4, "t-steps")).resolves.toBeNull();
  });

  it("knows whether you made the change, and all after it, on a page", async () => {
    const onPage = { by: "operator:one:somebody@example.com" };
    coord.serve("", [clause("a", { action: "one" })]);
    // An agent stores what you ordered, once the program does it.
    const ordered = "Changed 2027-01-02 by the operator: as ordered";
    coord.edit("a", { action: "two", bounds: ordered }, { by: "agent:one" });
    coord.edit("a", { action: "three" }, onPage);
    coord.edit("a", { action: "four" }, onPage);
    await expect(find(2, "t-page-1")).resolves.toMatchObject({
      version: 3,
      onlyOnPage: true,
    });
    await expect(find(3, "t-page-1")).resolves.toMatchObject({
      by: "the operator",
      onlyOnPage: false,
    });

    coord.edit("a", { action: "five" }, { by: "agent:one" });
    await expect(find(2, "t-page-2")).resolves.toMatchObject({
      version: 4,
      onlyOnPage: false,
    });
  });
});
