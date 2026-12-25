import { describe, expect, it } from "vitest";
import { paletteDisagreements } from "@/components/console";
import {
  alarm,
  at,
  computer,
  hoursAgo,
  NOW,
  sessions,
} from "../__tests__/leftOpen";
import {
  CLOSING_ATTENTION_BY_KIND,
  CLOSING_PALETTE,
  closingNote,
  closingStatus,
  isPile,
  othersInPile,
  repairNote,
  takenUpBy,
} from "./closingStatus";
import type { Computer, LeftOpenSession } from "./leftOpenRead";

const status = (
  over: Partial<Computer>,
  rows: LeftOpenSession[] = [],
  own: boolean | null = true
) => closingStatus(computer("nawa", over), rows, own, NOW);

describe("whether closing works there", () => {
  const kindOf = (over: Partial<Computer>, rows?: LeftOpenSession[]) =>
    status(over, rows).kind;

  it("works while few are left open", () => {
    expect(kindOf({ leftOpen: 0 })).toBe("works");
    expect(kindOf({ leftOpen: 5 })).toBe("works");
  });

  it("is a pile above five, as in coord's alarm", () => {
    const old = sessions(6, "nawa", ["background_work"], {
      statusSince: hoursAgo(8),
    });
    expect(kindOf({ leftOpen: 6, lastClosedAt: hoursAgo(1) }, old)).toBe(
      "piled_up"
    );
  });

  it("counts everybody's sessions there, as coord's alarm does", () => {
    expect(kindOf({ leftOpen: 2, otherOrganisations: 3 })).toBe("works");
    // Whether others' tabs still close is not known, so it is no more than a pile.
    expect(
      kindOf({ leftOpen: 2, otherOrganisations: 4, lastClosedAt: null })
    ).toBe("piled_up");
  });

  it("makes no pile of what a silent computer had", () => {
    const pile = (over: Partial<Computer>) => {
      const there = computer("nawa", { otherOrganisations: 4, ...over });
      return [isPile(there), othersInPile(there)];
    };
    expect(pile({ leftOpen: 2 })).toEqual([true, 4]);
    expect(pile({ leftOpen: 1 })).toEqual([false, 0]);
    expect(pile({ leftOpen: 2, heard: "stale" })).toEqual([false, 0]);
    expect(pile({ leftOpen: 2, heard: "never" })).toEqual([false, 0]);
  });

  it("has stopped when none of a pile closed although others finished", () => {
    const rows = sessions(6, "nawa", ["background_work"], {
      statusSince: hoursAgo(8),
    });
    expect(kindOf({ leftOpen: 6, lastClosedAt: hoursAgo(9) }, rows)).toBe(
      "stopped"
    );
    expect(kindOf({ leftOpen: 6, lastClosedAt: null }, rows)).toBe("stopped");
  });

  it("does not claim that it stopped when the last close was not read", () => {
    expect(kindOf({ leftOpen: 6, lastClosedAt: undefined })).toBe("piled_up");
  });

  it.each([
    [{ closing: "paused" }, "paused"],
    [{ closing: "off" }, "off"],
    [{ closing: "not_reported", leftOpen: 1 }, "too_old"],
    [{ closing: "not_reported", leftOpen: 0 }, "silent"],
    // Only "works" can be proved wrong by the count.
    [{ closing: "paused", leftOpen: undefined }, "paused"],
    [{ closing: "off", leftOpen: undefined }, "off"],
    [{ closing: "not_reported", leftOpen: undefined }, "silent"],
    [{ heard: "stale" }, "not_heard"],
    [{ heard: "never" }, "not_heard"],
    [{ heard: undefined }, "unread"],
    [{ closing: undefined }, "unread"],
    [{ leftOpen: undefined }, "unread"],
  ] as [Partial<Computer>, string][])("%j reads as %s", (over, kind) => {
    expect(kindOf(over)).toBe(kind);
  });

  it("does not call a finish taken back a finish", () => {
    const rows = sessions(6, "nawa", ["finish_taken_back"], {
      finished: false,
      statusSince: hoursAgo(8),
    });
    expect(kindOf({ leftOpen: 6, lastClosedAt: hoursAgo(9) }, rows)).toBe(
      "piled_up"
    );
  });

  it.each([
    ["setting", "switched_off"],
    ["machine_switch", "switched_off"],
    ["settings_unreadable", "settings_unreadable"],
    // A runner that is newer than this page, one that named nothing, unread.
    ["solar_flare", "off"],
    [null, "off"],
    [undefined, "off"],
  ])("is off by %j, which reads as %s", (closingSource, kind) => {
    expect(kindOf({ closing: "off", closingSource })).toBe(kind);
  });

  it("does not let a computer that is not heard from look fine", () => {
    expect(status({ heard: "stale", closing: "works" })).toMatchObject({
      kind: "not_heard",
      label: "UNKNOWN",
    });
  });
});

describe("the badge", () => {
  it("agrees with the attention of its kind", () => {
    expect(
      paletteDisagreements(CLOSING_ATTENTION_BY_KIND, CLOSING_PALETTE)
    ).toEqual([]);
  });

  it("explains itself on the line when its words are not enough", () => {
    expect(closingNote(status({ leftOpen: 0 }))).toBeNull();
    const off = { closing: "off", closingSince: at(8) } as const;
    const byHand = { ...off, closingSource: "setting" };
    expect(closingNote(status(byHand))).toBe(
      "Switched off since 08:00. Only you can switch it on again."
    );
    expect(closingNote(status(byHand, [], null))).toBe(
      "Switched off since 08:00. Only its owner can switch it on again."
    );
    expect(closingNote(status(off))).toBe(
      "Off since 08:00. Unless you switched it off yourself, the hourly job ends this."
    );
    expect(closingNote(status(off, [], false))).toBe(
      "Off since 08:00. Unless its owner switched it off, the hourly job ends this."
    );
    expect(closingNote(status({ closing: "not_reported", leftOpen: 1 }))).toBe(
      "The runner there is too old to close tabs. Restart it when it suits you."
    );
    expect(closingNote(status({ heard: "never" }))).toBe(
      "What is open there now is not known."
    );
    expect(closingNote(status({ leftOpen: undefined }))).toBe(
      "Whether closing works there could not be read."
    );
  });
});

describe("whether the hourly job is on it", () => {
  const note = (over: Partial<Computer>) =>
    repairNote(computer("nawa", over), NOW);
  const NOBODY = "The hourly job is not on it right now.";

  it("says since when", () => {
    expect(note({ leftOpen: 6, alarm: alarm({ claimedAt: at(14, 27) }) })).toBe(
      "The hourly job has been on it since 14:27."
    );
  });

  it("does not take a person for the hourly job", () => {
    const claim = { claimedAt: at(14, 27), claimedBy: "operator:somebody" };
    expect(note({ leftOpen: 6, alarm: alarm(claim) })).toBe(
      "Somebody has been on it since 14:27."
    );
  });

  it("says when nobody is on it, with and without an alarm", () => {
    expect(note({ leftOpen: 6, alarm: alarm() })).toBe(NOBODY);
    expect(note({ leftOpen: 6, alarm: null })).toBe(NOBODY);
  });

  it("says when the alarm is over a day old, whoever is on it", () => {
    const old = { openSince: hoursAgo(30) };
    expect(note({ leftOpen: 6, alarm: alarm(old) })).toBe(
      "The alarm is more than a day old, and the hourly job is not on it right now."
    );
    expect(
      note({ leftOpen: 6, alarm: alarm({ ...old, claimedAt: at(14, 11) }) })
    ).toBe(
      "The hourly job has been on it since 14:11, and the alarm is more than a day old."
    );
  });

  it("counts everybody's sessions, as the alarm does", () => {
    const others = (n: number) =>
      note({ leftOpen: 2, otherOrganisations: n, alarm: alarm() });
    expect(others(4)).toBe(NOBODY);
    expect(others(3)).toBeNull();
  });

  it("does not guess when the alarm, or who is on it, was not read", () => {
    const text = "Whether the hourly job is on it could not be read.";
    expect(note({ leftOpen: 6, alarm: undefined })).toBe(text);
    expect(note({ leftOpen: 6, alarm: alarm({ claimedAt: undefined }) })).toBe(
      text
    );
  });

  it("is silent while there is no pile", () => {
    expect(note({ leftOpen: 5, alarm: null })).toBeNull();
    expect(note({ leftOpen: 5, alarm: undefined })).toBeNull();
    expect(
      note({ leftOpen: 5, alarm: alarm({ openSince: hoursAgo(30) }) })
    ).toBeNull();
  });

  it("asks nothing of the job on a computer nobody hears from", () => {
    expect(note({ heard: "stale", leftOpen: 6, alarm: null })).toBeNull();
    expect(
      note({
        heard: "stale",
        leftOpen: 6,
        alarm: alarm({ claimedAt: at(9) }),
      })
    ).toBe("The hourly job has been on it since 09:00.");
  });

  it.each([
    [
      "agent:01234567-89ab-4cde-8f01-23456789abcd",
      "Taken up by agent 01234567.",
    ],
    [
      "device:89abcdef-0123-4567-89ab-cdef01234567:session:01234567-89ab-4cde-8f01-23456789abcd",
      "Taken up by session 01234567.",
    ],
    ["device:89abcdef-0123-4567-89ab-cdef01234567", null],
    ["operator:01234567-89ab-4cde-8f01-23456789abcd", null],
    [null, null],
  ])("names the session that is, where coord says which: %s", (by, text) => {
    const claim = alarm({ claimedAt: at(14), claimedBy: by });
    expect(takenUpBy(computer("nawa", { alarm: claim }))).toBe(text);
  });

  it("names nobody without an alarm", () => {
    expect(takenUpBy(computer("nawa"))).toBeNull();
    expect(takenUpBy(computer("nawa", { alarm: undefined }))).toBeNull();
  });
});
