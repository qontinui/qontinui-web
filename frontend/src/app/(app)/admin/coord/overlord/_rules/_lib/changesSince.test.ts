import { beforeEach, describe, expect, it, vi } from "vitest";
import { clause } from "../__fixtures__/documents";
import { coord } from "../__fixtures__/fakeCoord";
import { changesSince } from "./changesSince";
import { readDocument } from "./documentRead";
import { RULES_DOCUMENT } from "./ruleModel";

vi.mock("@/lib/api/operations/coordPromptDocuments", async () => {
  const { routes } = await import("../__fixtures__/fakeCoord");
  return routes;
});

/** A project of its own for each test: versions are kept once they were read. */
let project = 0;

/** What somebody finds changed who looks now, and looked before at `since`. */
async function changes(since: string) {
  const pin = { tenant: `t-${(project += 1)}` };
  const now = await readDocument(RULES_DOCUMENT, pin);
  if (now === null) throw new Error("no document");
  return changesSince(RULES_DOCUMENT, since, now, pin);
}

/** At noon; version n was written on day n at ten. */
const noonOf = (day: number) => `2027-01-0${day}T12:00:00Z`;
const tenOf = (day: number) => `2027-01-0${day}T10:00:00.000Z`;
const BY_AGENT = { by: "agent:one" };
const signed = (day: number, by: string, why: string) =>
  `Changed 2027-01-0${day} by ${by}: ${why}`;

beforeEach(() => coord.serve("", [clause("a"), clause("b"), clause("c")]));

describe("changesSince", () => {
  it("lists what reads differently, with who changed it, when and why", async () => {
    coord.edit("a", { action: "early" });
    coord.edit("b", {
      action: "late",
      bounds: signed(3, "the operator", "shorter"),
    });
    coord.remove("c", { ...BY_AGENT, note: "never used" });
    await expect(changes(noonOf(2))).resolves.toEqual({
      writtenDown: null,
      changes: [
        expect.objectContaining({
          id: "b",
          what: "changed",
          before: expect.objectContaining({ then: "" }),
          now: expect.objectContaining({ then: "late" }),
          on: tenOf(3),
          by: "the operator",
          note: "shorter",
          several: false,
          byAgent: false,
          until: tenOf(3),
        }),
        expect.objectContaining({
          id: "c",
          what: "deleted",
          now: null,
          on: tenOf(4),
          by: "an agent",
          note: "never used",
          byAgent: true,
        }),
      ],
    });
  });

  it("does not put an agent's change under your name when you changed it after that", async () => {
    coord.edit("a", {
      action: "theirs",
      bounds: signed(2, "an agent", "it happened twice"),
    });
    coord.edit("a", {
      trigger: "yours",
      bounds: signed(3, "the operator", "a clearer title"),
    });
    const { changes: found } = await changes(noonOf(1));
    expect(found).toMatchObject([
      {
        on: tenOf(3),
        by: "the operator",
        note: "a clearer title",
        several: true,
        byAgent: true,
        // The text of then stood until the first of the two.
        until: tenOf(2),
      },
    ]);
  });

  it("does not take the note of the change before for that of the last one", async () => {
    coord.edit("a", {
      action: "yours",
      bounds: signed(2, "the operator", "shorter"),
    });
    coord.edit("a", { action: "theirs" }, BY_AGENT);
    const { changes: found } = await changes(noonOf(1));
    expect(found).toMatchObject([
      { on: tenOf(3), by: "an agent", note: null, several: true },
    ]);
  });

  it("knows whether you made all changes of an entry on a page", async () => {
    const onPage = { by: "operator:one:somebody@example.com" };
    coord.edit("a", { action: "yours" }, onPage);
    coord.edit("a", { action: "yours again" }, onPage);
    coord.edit("b", { action: "yours" }, onPage);
    const ordered = signed(5, "the operator", "as ordered");
    coord.edit("b", { action: "theirs", bounds: ordered }, BY_AGENT);
    await expect(changes(noonOf(1))).resolves.toMatchObject({
      changes: [
        { id: "a", onlyOnPage: true },
        { id: "b", by: "the operator", onlyOnPage: false },
      ],
    });
  });

  it("does not list what reads as it did then, and reads nothing when nothing is newer", async () => {
    coord.edit("a", { action: "another" });
    coord.edit("a", { action: "a" });
    await expect(changes(noonOf(1))).resolves.toMatchObject({ changes: [] });
    const asked = coord.requests().length;
    await expect(changes(noonOf(3))).resolves.toMatchObject({ changes: [] });
    const routes = coord.requests().slice(asked);
    expect(routes.map(({ route }) => route)).not.toContain("version");
  });

  it("says since when the document exists when you were here before that", async () => {
    await expect(changes("2026-06-01T00:00:00Z")).resolves.toEqual({
      changes: [],
      writtenDown: tenOf(1),
    });
    coord.edit("a", { action: "another" });
    await expect(changes("2026-06-01T00:00:00Z")).resolves.toMatchObject({
      changes: [{ id: "a" }],
      writtenDown: tenOf(1),
    });
  });

  it("reads no more than the twenty newest versions, and does not guess about the others", async () => {
    coord.edit("a", { action: "long ago" }, BY_AGENT);
    for (let n = 0; n < 24; n += 1) coord.edit("b", { action: `b ${n}` });
    const asked = coord.requests().length;
    const { changes: found } = await changes(noonOf(1));
    const read = coord.requests().slice(asked);
    expect(read.filter(({ route }) => route === "version")).toHaveLength(21);
    expect(found).toMatchObject([
      { id: "a", on: null, by: null, until: null, several: true },
      { id: "b", several: true, until: null },
    ]);
  });
});
