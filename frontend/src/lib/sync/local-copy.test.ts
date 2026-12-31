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
  it.each([
    ["no copy", null, "server", 5, false, false],
    ["same base, clean", [5, false], "copy", 5, false, false],
    ["same base, dirty", [5, true], "copy", 5, true, false],
    ["older and clean", [4, false], "server", 5, false, false],
    ["older and dirty", [4, true], "copy", 4, true, true],
    ["base unknown, different", [null, true], "copy", null, true, true],
  ] as const)("%s", (_name, copy, source, baseVersion, dirty, conflict) => {
    expect(
      decideOpen(
        server,
        copy && { baseVersion: copy[0], dirty: copy[1], configuration: mine }
      )
    ).toEqual({ source, baseVersion, dirty, conflict });
  });

  it("base unknown and the server's empty: the copy, to be saved", () => {
    for (const configuration of [null, {}, { workflows: [], states: [] }]) {
      expect(
        decideOpen(
          { version: 1, configuration },
          { baseVersion: null, dirty: true, configuration: mine }
        )
      ).toEqual({
        source: "copy",
        baseVersion: 1,
        dirty: true,
        conflict: false,
      });
    }
  });

  it("the same content is no conflict, whatever the base", () => {
    for (const baseVersion of [4, null]) {
      expect(
        decideOpen(server, { baseVersion, dirty: true, configuration: theirs })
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

  it("sees an order that means something, except in legacy rows", () => {
    const a = { workflows: [{ id: "1" }, { id: "2" }] };
    const b = { workflows: [{ id: "2", projectName: "P" }, { id: "1" }] };
    expect(sameConfiguration(a, b)).toBe(false);
    expect(sameConfiguration(a, b, { legacy: true })).toBe(true);
  });

  it("knows an empty configuration", () => {
    expect(isEmptyConfiguration(null)).toBe(true);
    expect(isEmptyConfiguration({ workflows: [] })).toBe(true);
    expect(isEmptyConfiguration(mine)).toBe(false);
  });
});
