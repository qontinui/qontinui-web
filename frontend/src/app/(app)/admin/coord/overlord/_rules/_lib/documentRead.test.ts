import { beforeEach, describe, expect, it, vi } from "vitest";
import { clause, PREAMBLE, RULES } from "../__fixtures__/documents";
import { coord, httpError } from "../__fixtures__/fakeCoord";
import { listVersions, readDocument, readVersion } from "./documentRead";
import { RULES_DOCUMENT } from "./ruleModel";

vi.mock("@/lib/api/operations/coordPromptDocuments", async () => {
  const { routes } = await import("../__fixtures__/fakeCoord");
  return routes;
});

const PIN = { tenant: "t-page" };
const read = () => readDocument(RULES_DOCUMENT, PIN);

beforeEach(() => coord.serve(PREAMBLE, RULES));

describe("readDocument", () => {
  it("gives the entries, the layout and the version, all of one project", async () => {
    const document = await read();
    expect(document).toMatchObject({
      version: 1,
      changedAt: "2027-01-01T10:00:00.000Z",
      textOnly: false,
    });
    expect(document?.entries.map((e) => [e.id, e.editable])).toEqual(
      RULES.map((row) => [row.clause_id, true])
    );
    expect(document?.layout.headings).toHaveLength(2);
    expect(new Set(coord.requests().map((r) => r.tenant))).toEqual(
      new Set(["t-page"])
    );
  });

  it("is null when the project has no such document", async () => {
    coord.serveNothing();
    await expect(read()).resolves.toBeNull();
  });

  it("does not take 'I could not look' for 'there is none'", async () => {
    coord.failOnce("read", httpError(404, { degraded: "no such table" }));
    await expect(read()).rejects.toThrow("404");
    coord.failOnce("clauses", httpError(500));
    await expect(read()).rejects.toThrow("500");
  });

  it("shows a document that is only text, and marks its entries as fixed", async () => {
    coord.dropRows();
    const document = await read();
    expect(document?.textOnly).toBe(true);
    expect(document?.entries.map((e) => [e.id, e.editable])).toEqual(
      RULES.map((row) => [row.clause_id, false])
    );
  });

  it("is an empty document when coord wrote it without an entry", async () => {
    coord.serve(PREAMBLE, []);
    await expect(read()).resolves.toMatchObject({
      entries: [],
      textOnly: false,
    });
  });
});

describe("earlier versions", () => {
  it("are listed newest first", async () => {
    coord.edit("write-at-most-twice", { action: "x" });
    coord.edit("write-at-most-twice", { action: "y" });
    const versions = await listVersions(RULES_DOCUMENT, PIN);
    expect(versions.map((v) => v.version_number)).toEqual([3, 2, 1]);
  });

  it("read as they were, and are fetched once in each project", async () => {
    coord.serve("", [clause("a", { action: "before" })]);
    coord.edit("a", { action: "after" });
    const one = { tenant: "t-one" };
    const first = await readVersion(RULES_DOCUMENT, 1, one);
    expect(first.entries.map((e) => e.then)).toEqual(["before"]);
    expect(first.writtenAt).toBe("2027-01-01T10:00:00.000Z");
    await readVersion(RULES_DOCUMENT, 1, one);
    await readVersion(RULES_DOCUMENT, 1, { tenant: "t-two" });
    expect(coord.requests().map((r) => r.tenant)).toEqual(["t-one", "t-two"]);
  });

  it("are asked for again after a read that failed", async () => {
    const pin = { tenant: "t-failed-once" };
    coord.failOnce("version", httpError(503));
    await expect(readVersion(RULES_DOCUMENT, 1, pin)).rejects.toThrow("503");
    await expect(readVersion(RULES_DOCUMENT, 1, pin)).resolves.toMatchObject({
      entries: { length: RULES.length },
    });
  });
});
