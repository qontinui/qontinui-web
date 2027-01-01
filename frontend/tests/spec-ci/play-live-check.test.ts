import { describe, expect, it } from "vitest";

import { TITLE } from "../../src/app/_landing/play/words";
import {
  PLAY_HEADING,
  judgePlay,
  smokeExitCode,
  type PlaySeen,
} from "./play-live-check";

const CASES: Array<[string, PlaySeen, string, number]> = [
  ["on", { status: 200, hasHeading: true, isLinked: true }, "on", 0],
  [
    "switched off: 404, and no link on the landing page",
    { status: 404, hasHeading: false, isLinked: false },
    "off",
    0,
  ],
  [
    "404 while the landing page still links to it",
    { status: 404, hasHeading: false, isLinked: true },
    "missing",
    2,
  ],
  [
    "the heading is missing, as on the sign-in page",
    { status: 200, hasHeading: false, isLinked: true },
    "missing",
    2,
  ],
];

describe("the live check of /play", () => {
  it.each(CASES)("%s", (_name, seen, state, exit) => {
    const verdict = judgePlay(seen);
    expect(verdict.state).toBe(state);
    expect(smokeExitCode(0, verdict)).toBe(exit);
    // An error found in the same run decides first, whatever the page does.
    expect(smokeExitCode(1, verdict)).toBe(1);
  });

  it("does not take what it could not read for a page that is switched off", () => {
    for (const seen of [
      { status: 404, hasHeading: false, isLinked: null },
      { status: null, hasHeading: false, isLinked: false },
    ]) {
      expect(smokeExitCode(0, judgePlay(seen))).toBe(2);
    }
  });

  it("looks for the heading that the page has", () => {
    expect(PLAY_HEADING).toBe(TITLE);
  });
});
