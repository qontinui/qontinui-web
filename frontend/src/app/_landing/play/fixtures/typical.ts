import { BEST, type Decisions } from "../game";

/** The games that the tests and the pictures use. */
export const TYPICAL = {
  /** The simulated first game closest to the middle in day and bill, among those on time. */
  first: [
    [0, ["four"]],
    [14, ["take:developer"]],
    [42, ["agent:check"]],
    [70, ["take:developer"]],
    [98, ["agent:build"]],
  ],
  /** The two developers alone, and nothing more decided. */
  two: [
    [0, ["two"]],
    [14, []],
    [42, []],
    [70, []],
    [98, []],
    [126, []],
  ],
  /** The cheapest games on time with four and with six people. */
  four: [
    [0, ["four"]],
    [14, ["agent:build"]],
    [42, ["agent:check"]],
  ],
  six: [
    [0, ["six"]],
    [14, ["agent:check"]],
    [42, ["agent:build"]],
    [70, ["agent:test"]],
  ],
  /** The cheapest one that the page can play with several decisions at one stop. */
  skilled: BEST,
} satisfies Record<string, Decisions>;
