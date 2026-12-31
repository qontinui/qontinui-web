import { describe, expect, it } from "vitest";
import {
  decideOpen,
  isEmptyConfiguration,
  sameConfiguration,
} from "./local-copy";

const mine = { workflows: [{ id: "mine" }] };
const theirs = { workflows: [{ id: "theirs" }] };
const server = { version: 5, configuration: theirs };

describe("which content an opened project shows", () => {
  const work = { unowned: false, configuration: mine };

  it.each([
    ["no unsaved work", null, "server", 5, false, false],
    ["built on the server's version", 5, "copy", 5, true, false],
    ["built on an older version", 4, "copy", 4, true, true],
  ] as const)("%s", (_name, base, source, baseVersion, dirty, conflict) => {
    expect(decideOpen(server, base && { ...work, baseVersion: base })).toEqual({
      source,
      baseVersion,
      dirty,
      conflict,
    });
  });

  it("built on an own save whose answer was not awaited: no conflict", () => {
    const older = { ...work, baseVersion: 4 };
    expect(decideOpen(server, { ...older, sent: [mine, theirs] })).toEqual({
      source: "copy",
      baseVersion: 5,
      dirty: true,
      conflict: false,
    });
    expect(decideOpen(server, { ...older, sent: [mine] }).conflict).toBe(true);
  });

  it("work that names no project: saved only for its one possible owner", () => {
    const unowned = { ...work, unowned: true, baseVersion: null };
    for (const configuration of [null, {}, { workflows: [], states: [] }]) {
      const empty = { version: 1, configuration };
      expect(decideOpen(empty, { ...unowned, onlyOwner: true })).toEqual({
        source: "copy",
        baseVersion: 1,
        dirty: true,
        conflict: false,
      });
      expect(decideOpen(empty, unowned).conflict).toBe(true);
    }
    expect(decideOpen(server, { ...unowned, onlyOwner: true })).toEqual({
      source: "copy",
      baseVersion: null,
      dirty: true,
      conflict: true,
    });
  });

  it("the same content is no conflict, whatever the base", () => {
    for (const baseVersion of [4, null]) {
      expect(
        decideOpen(server, { ...work, baseVersion, configuration: theirs })
      ).toMatchObject({ source: "server", dirty: false, conflict: false });
    }
  });
});

describe("comparing configurations", () => {
  it("ignores key order, dates as text, and absent defaults", () => {
    const at = new Date("2026-12-30T10:00:00Z");
    expect(
      sameConfiguration(
        { screenshots: [{ id: "s", uploadedAt: at, tags: undefined }] },
        {
          screenshots: [{ uploadedAt: at.toISOString(), id: "s" }],
          workflows: [],
        }
      )
    ).toBe(true);
  });

  it("sees an order that means something, except in browse rows", () => {
    const a = { workflows: [{ id: "1" }, { id: "2" }] };
    const b = { workflows: [{ id: "2", projectName: "P" }, { id: "1" }] };
    expect(sameConfiguration(a, b)).toBe(false);
    expect(sameConfiguration(a, b, { asRows: true })).toBe(true);
  });

  it("sees fields the editor does not know", () => {
    const rag = { ...mine, rag_config: { indexed: 3 } };
    expect(sameConfiguration(mine, rag)).toBe(false);
    expect(sameConfiguration(rag, { ...rag, version: "2.0.0" })).toBe(true);
  });

  it("knows an empty configuration", () => {
    expect(isEmptyConfiguration(null)).toBe(true);
    expect(isEmptyConfiguration({ workflows: [] })).toBe(true);
    expect(isEmptyConfiguration(mine)).toBe(false);
  });
});
