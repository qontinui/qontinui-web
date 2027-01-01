import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { VERSION } from "./figures";
import { BEST, TAPPED, type Decisions } from "./game";
import { TYPICAL } from "./fixtures/typical";
import { forget, remember, remembered } from "./memory";

const KEY = "qontinui:play";
const keep = (value: unknown) =>
  sessionStorage.setItem(
    KEY,
    typeof value === "string" ? value : JSON.stringify(value)
  );

beforeEach(() => sessionStorage.clear());
afterEach(() => vi.restoreAllMocks());

describe("the game of this tab", () => {
  it.each(
    Object.entries<Decisions>({
      ...TYPICAL,
      tapped: TAPPED,
      best: BEST,
      started: [[0, ["six"]]],
    })
  )("comes back as it was: %s", (_, decisions) => {
    expect(remember(decisions)).toBe(true);
    expect(remembered()).toEqual({ kind: "game", decisions });
    // Nothing but the decisions and the version.
    expect(JSON.parse(sessionStorage.getItem(KEY) ?? "")).toEqual({
      version: VERSION,
      decisions,
    });
  });
  it("is not played again with other figures than it was played with", () => {
    keep({ version: VERSION - 1, decisions: TYPICAL.four });
    expect(remembered()).toEqual({ kind: "older" });
    // Reading changes nothing: React may read twice before the page is drawn.
    expect(remembered()).toEqual({ kind: "older" });
  });
  it.each<[string, unknown]>([
    ["no JSON", "{"],
    ["nothing", "null"],
    ["no list", { version: VERSION, decisions: "0 four" }],
    ["no team", { version: VERSION, decisions: [[0, []]] }],
    ["two teams", { version: VERSION, decisions: [[0, ["two", "four"]]] }],
    ["a start on another day", { version: VERSION, decisions: [[14, []]] }],
    [
      "a day without a stop",
      {
        version: VERSION,
        decisions: [
          [0, ["four"]],
          [15, []],
        ],
      },
    ],
    [
      "a change that nobody can press",
      {
        version: VERSION,
        decisions: [
          [0, ["four"]],
          [14, ["take:pilot"]],
        ],
      },
    ],
    [
      "days that go back",
      {
        version: VERSION,
        decisions: [
          [0, ["two"]],
          [42, []],
          [14, []],
        ],
      },
    ],
  ])("is a new one when what is kept is %s", (_, value) => {
    keep(value);
    expect(remembered()).toEqual({ kind: "nothing" });
  });
  it("is gone after it was forgotten", () => {
    remember(TYPICAL.four);
    forget();
    expect(remembered()).toEqual({ kind: "nothing" });
  });
  it("is a new one, without an error, when the browser keeps nothing", () => {
    for (const method of ["getItem", "setItem", "removeItem"] as const) {
      vi.spyOn(Storage.prototype, method).mockImplementation(() => {
        throw new DOMException("switched off", "SecurityError");
      });
    }
    expect(remembered()).toEqual({ kind: "nothing" });
    expect(remember(TYPICAL.four)).toBe(false);
    expect(forget).not.toThrow();
  });
});
