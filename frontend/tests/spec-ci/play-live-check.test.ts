import { describe, expect, it } from "vitest";

import { TITLE } from "../../src/app/_landing/play/words";
import {
  PLAY_HEADING,
  endOfSmoke,
  judgePlay,
  lookAtPlay,
  type PlayLook,
  type PlaySeen,
} from "./play-live-check";

const CASES: Array<[string, PlaySeen, string]> = [
  ["on", { status: 200, hasHeading: true, isLinked: true }, "on"],
  [
    "switched off: 404, and no link on the landing page",
    { status: 404, hasHeading: false, isLinked: false },
    "off",
  ],
  [
    "404 while the landing page still links to it",
    { status: 404, hasHeading: false, isLinked: true },
    "missing",
  ],
  [
    "the heading is missing, as on the sign-in page",
    { status: 200, hasHeading: false, isLinked: true },
    "missing",
  ],
  // What could not be read is no page that is switched off.
  [
    "404, and the landing page could not be read",
    { status: 404, hasHeading: false, isLinked: null },
    "missing",
  ],
  [
    "the page could not be opened",
    { status: null, hasHeading: false, isLinked: false },
    "missing",
  ],
];

describe("the live check of /play", () => {
  it.each(CASES)("%s", (_name, seen, state) => {
    const verdict = judgePlay(seen);
    expect(verdict.state).toBe(state);
    // Only an error that a page threw is a finding, which is rolled back.
    expect(endOfSmoke(0, verdict).code).toBe(0);
    expect(endOfSmoke(1, verdict).code).toBe(1);
    // The workflow's last step reads these two lines.
    const outputs =
      state === "missing" ? `play_missing=true\nplay_why=${verdict.why}\n` : "";
    expect(endOfSmoke(0, verdict).outputs).toBe(outputs);
    expect(verdict.why).not.toMatch(/[\r\n]/);
  });

  const ON: PlayLook = { status: 200, hasHeading: true };
  const BARE: PlayLook = { status: 200, hasHeading: false };
  const SHUT: PlayLook = { status: null, hasHeading: false };
  const GONE: PlayLook = { status: 404, hasHeading: false };
  it.each<[string, PlayLook[], PlayLook]>([
    ["looks again at a page that could not be opened", [SHUT, ON], ON],
    ["looks again at a page without its heading", [BARE, ON], ON],
    ["looks no third time", [SHUT, SHUT], SHUT],
    ["looks once at a page that is there", [ON], ON],
    ["looks once at a page that answers 404", [GONE], GONE],
  ])("%s", async (_name, looks, result) => {
    const left = [...looks];
    const look = () => Promise.resolve(left.shift() ?? GONE);
    expect(await lookAtPlay(look)).toEqual(result);
    expect(left).toEqual([]);
  });

  it("looks for the heading that the page has", () => {
    expect(PLAY_HEADING).toBe(TITLE);
  });
});
