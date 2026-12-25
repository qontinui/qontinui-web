import { describe, expect, it } from "vitest";
import {
  alarm,
  at,
  computer,
  hoursAgo,
  NOW,
  session,
  sessions,
  waitingSession,
} from "../__tests__/leftOpen";
import { viewComputers } from "./computerView";
import {
  firstSentence,
  type ClosedWorkState,
  type FirstSentenceInput,
  type LeftOpenState,
} from "./firstSentence";
import type { Computer, LeftOpenSession } from "./leftOpenRead";

const closed = (
  count: number,
  over: Partial<Extract<ClosedWorkState, { kind: "read" }>> = {}
): ClosedWorkState => ({
  kind: "read",
  count,
  atLeast: false,
  staleSince: null,
  ...over,
});

interface Scene {
  computers: Computer[];
  sessions?: LeftOpenSession[];
  /** Host names of the reader's own computers; null = not read. Default all. */
  mine?: string[] | null;
  leftOpen?: Partial<Extract<LeftOpenState, { kind: "read" }>>;
  input?: Partial<FirstSentenceInput>;
}

function sentence({
  computers,
  sessions: rows = [],
  mine = computers.map(({ hostname }) => hostname),
  leftOpen,
  input,
}: Scene) {
  const owned =
    mine === null ? null : new Set(mine.map((host) => `id-of-${host}`));
  const { level, headline, detail } = firstSentence({
    leftOpen: {
      kind: "read",
      computers: viewComputers({ computers, sessions: rows }, owned, NOW),
      complete: true,
      last30Days: null,
      staleSince: null,
      ...leftOpen,
    },
    closedWork: closed(0),
    resuming: "on",
    ownership: mine === null ? "failed" : "read",
    now: NOW,
    ...input,
  });
  return { level, headline, all: detail ? `${headline} ${detail}` : headline };
}

const good = () => [
  computer("merytshost"),
  computer("nilan"),
  computer("spaceship"),
];

describe("the sentences of the plan", () => {
  it("a good day", () => {
    expect(
      sentence({ computers: good(), input: { closedWork: closed(2) } })
    ).toEqual({
      level: "green",
      headline: "Finished sessions close by themselves on all 3 computers.",
      all: "Finished sessions close by themselves on all 3 computers. Nothing needs you. 2 closed sessions have work left.",
    });
  });

  it("a bad day", () => {
    const { level, all } = sentence({
      computers: [
        computer("spaceship", {
          leftOpen: 12,
          lastClosedAt: at(9, 0, 23),
          alarm: alarm({ claimedAt: at(14, 27) }),
        }),
      ],
      sessions: sessions(12, "spaceship", ["background_work"]),
    });
    expect(all).toMatch(
      /^Closing has stopped on spaceship: 12 sessions that finished more than three hours ago are still open\. The hourly job has been on it since 14:27\./
    );
    expect(level).toBe("amber");
  });

  it("what only the operator can do comes first", () => {
    const { level, headline } = sentence({
      computers: [
        computer("nawa", { leftOpen: 7, lastClosedAt: at(9, 0, 23) }),
        computer("spaceship", { leftOpen: 1, closing: "not_reported" }),
      ],
      sessions: [
        ...sessions(7, "nawa", ["background_work"]),
        session("spaceship", "one", null),
      ],
    });
    expect(headline).toBe(
      "Restart the runner on spaceship: it is too old to close tabs."
    );
    expect(level).toBe("red");
  });

  it("a pile that is over a day old, with what ends it", () => {
    const { headline, level } = sentence({
      computers: [
        computer("nawa", {
          leftOpen: 12,
          closing: "not_reported",
          overADay: 12,
        }),
      ],
      sessions: sessions(12, "nawa", null),
    });
    expect(headline).toBe(
      "12 sessions that finished over a day ago are still open on nawa. The runner there is too old to close them. Restart it when it suits you."
    );
    expect(level).toBe("red");
  });
});

describe("the order", () => {
  it("is: what only you can do, what has stopped, what is not known, the counts", () => {
    const { all, level } = sentence({
      computers: [
        computer("spaceship", {
          leftOpen: 12,
          lastClosedAt: at(9, 0, 23),
          waitingForAnswer: [waitingSession("a question", hoursAgo(2))],
        }),
        computer("nawa", {
          heard: "stale",
          heardAt: at(3, 12),
          leftOpen: 4,
        }),
        computer("nilan"),
      ],
      sessions: [
        ...sessions(11, "spaceship", ["background_work"]),
        session("spaceship", "typed", ["unsent_text"]),
      ],
      input: { closedWork: closed(2) },
    });
    expect(all).toBe(
      [
        "1 tab on spaceship has unsent text or an open dialog. Only you can end that, in the tab.",
        "1 session waits for your answer.",
        "Closing has stopped on spaceship: 12 sessions that finished more than three hours ago are still open.",
        "The hourly job is not on it right now.",
        "nawa has not been heard from since 03:12; 4 sessions were left open there then.",
        "2 closed sessions have work left.",
      ].join(" ")
    );
    expect(level).toBe("red");
  });

  it("says first that all of it is old when coord could not be read again", () => {
    const { headline, all, level } = sentence({
      computers: good(),
      leftOpen: { staleSince: new Date(at(14, 2)).getTime() },
    });
    expect(headline).toBe(
      "Coord could not be read again; this is what it said at 14:02."
    );
    expect(level).toBe("amber");
    expect(all).not.toContain("Nothing needs you");
  });
});

describe("“Nothing needs you”", () => {
  const CLAIM = "Nothing needs you.";

  it("is said on a good day, with a few sessions left open", () => {
    const { all, level } = sentence({
      computers: [computer("spaceship", { leftOpen: 2 })],
      sessions: sessions(2, "spaceship", ["background_work"]),
    });
    expect(all).toBe(
      "Finished sessions close by themselves on spaceship. Nothing needs you. 2 sessions that finished more than three hours ago are still open. No closed session has work left."
    );
    expect(level).toBe("green");
  });

  it("is said about a pause that the hourly job still has time for", () => {
    const { all } = sentence({
      computers: [
        computer("nawa", { closing: "paused", closingSince: at(12, 5) }),
      ],
    });
    expect(all).toContain(CLAIM);
  });

  const notKnownOrOverdue: [string, Scene][] = [
    [
      "a computer has not been heard from",
      {
        computers: [computer("nawa", { heard: "stale" }), computer("nilan")],
      },
    ],
    [
      "a computer was never heard from",
      {
        computers: [computer("nawa", { heard: "never" }), computer("nilan")],
      },
    ],
    [
      "a runner has never reported about closing",
      {
        computers: [computer("nawa", { closing: "not_reported" })],
      },
    ],
    [
      "coord did not say whether closing works",
      {
        computers: [computer("nawa", { closing: undefined })],
      },
    ],
    [
      "who waits for an answer was not read",
      {
        computers: [computer("nawa", { waitingForAnswer: undefined })],
      },
    ],
    [
      "closing is off and nothing says who switched it off",
      {
        computers: [computer("nawa", { closing: "off" })],
      },
    ],
    [
      "the sessions on a computer were not counted",
      {
        computers: [
          computer("nawa", {
            closing: "paused",
            closingSince: at(12, 5),
            leftOpen: undefined,
          }),
        ],
      },
    ],
    [
      "nobody has lifted a pause for a day",
      {
        computers: [
          computer("nawa", { closing: "paused", closingSince: at(9, 0, 23) }),
        ],
      },
    ],
    [
      "nobody has repaired a settings file for a day",
      {
        computers: [
          computer("nawa", {
            leftOpen: 1,
            closing: "off",
            closingSource: "settings_unreadable",
            closingSince: at(9, 0, 23),
          }),
        ],
        sessions: [session("nawa", "one", ["closing_off:settings_unreadable"])],
      },
    ],
    [
      "a pile is over a day old, although the hourly job is on it",
      {
        computers: [
          computer("nawa", {
            leftOpen: 6,
            overADay: 6,
            overADayTopReason: "own_unsaved_work",
            alarm: alarm({ claimedAt: at(14) }),
          }),
        ],
        sessions: sessions(6, "nawa", ["own_unsaved_work"]),
      },
    ],
    [
      "the alarm is over a day old, although the hourly job is on it",
      {
        computers: [
          computer("nawa", {
            leftOpen: 7,
            overADay: 2,
            alarm: alarm({ openSince: hoursAgo(30), claimedAt: at(14, 11) }),
          }),
        ],
        sessions: sessions(7, "nawa", ["background_work"]),
      },
    ],
    [
      "one of a computer's figures was not read",
      {
        computers: [computer("nawa", { overADay: undefined })],
      },
    ],
    [
      "coord counts more of them than it lists",
      {
        computers: [computer("nawa", { leftOpen: 3 })],
        sessions: sessions(2, "nawa", ["background_work"]),
      },
    ],
    [
      "the reason of a tab was not read",
      {
        computers: [computer("nawa", { leftOpen: 1 })],
        sessions: [session("nawa", "one", undefined)],
      },
    ],
    [
      "no reason was reported for a tab",
      {
        computers: [computer("nawa", { leftOpen: 1 })],
        sessions: [session("nawa", "one", null)],
      },
    ],
    [
      "the reason of a tab is a word this page does not know",
      {
        computers: [computer("nawa", { leftOpen: 1 })],
        sessions: [session("nawa", "one", ["solar_flare"])],
      },
    ],
    [
      "there are more sessions than were read",
      {
        computers: good(),
        leftOpen: { complete: false },
      },
    ],
    [
      "the closed sessions could not be read",
      {
        computers: good(),
        input: { closedWork: { kind: "unknown" } },
      },
    ],
    [
      "the closed sessions are still being read",
      {
        computers: good(),
        input: { closedWork: { kind: "reading" } },
      },
    ],
    [
      "the closed sessions are old",
      {
        computers: good(),
        input: { closedWork: closed(1, { staleSince: NOW - 60_000 }) },
      },
    ],
    [
      "whether closed sessions are resumed was not read",
      {
        computers: good(),
        input: { closedWork: closed(1), resuming: "unknown" },
      },
    ],
    [
      "whether closed sessions are resumed is still being read",
      {
        computers: good(),
        input: { closedWork: closed(1), resuming: "reading" },
      },
    ],
    [
      "nobody has taken up a pile",
      {
        computers: [computer("nawa", { leftOpen: 6 })],
        sessions: sessions(6, "nawa", ["background_work"]),
      },
    ],
    [
      "whose computer it is could not be read, and its owner may be needed",
      {
        computers: [computer("nawa", { leftOpen: 1 })],
        sessions: [session("nawa", "one", ["unsent_text"])],
        mine: null,
      },
    ],
    [
      "it is still being read whose computer it is, and its owner may be needed",
      {
        computers: [computer("nawa", { leftOpen: 1 })],
        sessions: [session("nawa", "one", ["unsent_text"])],
        mine: null,
        input: { ownership: "reading" },
      },
    ],
    ["coord knows no computer", { computers: [] }],
  ];
  it.each(notKnownOrOverdue)("is not said when %s", (_why, scene) => {
    const { all } = sentence(scene);
    expect(all).not.toContain(CLAIM);
  });

  it.each(notKnownOrOverdue)(
    "leaves the light other than green when %s",
    (_why, scene) => {
      expect(sentence(scene).level).not.toBe("green");
    }
  );

  it("is said when coord does not say what another organisation left open", () => {
    const { all, level } = sentence({
      computers: [computer("nawa", { otherOrganisations: null })],
    });
    expect(all).toContain(CLAIM);
    expect(level).toBe("green");
  });

  it("needs no answer about ownership when no computer has anything", () => {
    expect(sentence({ computers: good(), mine: null }).all).toContain(CLAIM);
  });

  it("is said about a pile the hourly job is working on", () => {
    const { all } = sentence({
      computers: [
        computer("nawa", {
          leftOpen: 6,
          alarm: alarm({ claimedAt: at(14) }),
        }),
      ],
      sessions: sessions(6, "nawa", ["background_work"]),
    });
    expect(all).toBe(
      "6 sessions that finished more than three hours ago are still open on nawa. The hourly job has been on it since 14:00. Nothing needs you. No closed session has work left."
    );
  });
});

describe("“on all computers” is said only of all of them", () => {
  it("names those where it works when one is not known", () => {
    const { headline, all, level } = sentence({
      computers: [
        computer("nawa", { heard: "stale", heardAt: at(3), leftOpen: 4 }),
        computer("nilan"),
        computer("spaceship"),
      ],
    });
    expect(headline).toBe("Closing works on nilan and spaceship.");
    expect(all).toContain(
      "nawa has not been heard from since 03:00; 4 sessions were left open there then."
    );
    expect(level).toBe("amber");
  });

  it("counts them when there are many, with all there are", () => {
    const others = ["a", "b", "c", "d"].map((name) => computer(name));
    expect(
      sentence({
        computers: [
          computer("nawa", { heard: "stale", heardAt: at(3), leftOpen: 4 }),
          ...others,
        ],
      }).headline
    ).toBe("Closing works on 4 of 5 computers.");
  });

  it("is not said of a computer with a pile that is partly another organisation's", () => {
    const pile = (leftOpen: number) =>
      sentence({
        computers: [
          computer("nawa", { leftOpen, otherOrganisations: 6 - leftOpen }),
          computer("nilan"),
        ],
        sessions: sessions(leftOpen, "nawa", ["background_work"]),
      });
    expect(pile(2)).toMatchObject({
      level: "amber",
      headline:
        "6 sessions that finished more than three hours ago are still open on nawa, 4 of them in another organisation. The hourly job is not on it right now.",
    });
    expect(pile(0).headline).toContain(
      "6 sessions that finished more than three hours ago are still open on nawa, all of them in another organisation."
    );
    expect(pile(2).all).not.toContain("Nothing needs you");
  });

  it("counts a pile as coord's alarm does", () => {
    const { headline } = sentence({
      computers: [
        computer("nawa", {
          leftOpen: 12,
          otherOrganisations: 2,
          lastClosedAt: null,
        }),
      ],
      sessions: sessions(12, "nawa", ["background_work"]),
    });
    expect(headline).toMatch(
      /^Closing has stopped on nawa: 14 sessions that finished more than three hours ago are still open, 2 of them in another organisation\./
    );
  });

  it("says “both” of two", () => {
    expect(
      sentence({ computers: [computer("a"), computer("b")] }).headline
    ).toBe("Finished sessions close by themselves on both computers.");
  });

  it("does not repeat where it works once something has stopped", () => {
    const { all } = sentence({
      computers: [
        computer("nawa", { leftOpen: 7, lastClosedAt: null }),
        computer("nilan"),
      ],
      sessions: sessions(7, "nawa", ["background_work"]),
    });
    expect(all).toContain("Closing has stopped on nawa");
    expect(all).not.toMatch(/closing works/i);
  });
});

describe("a computer", () => {
  const only = (over: Partial<Computer>, mine?: string[]) =>
    sentence({ computers: [computer("nawa", over)], mine });

  it("on which closing is paused", () => {
    const { all, level } = only({
      closing: "paused",
      closingSource: "false_close",
      closingSince: at(12, 5),
    });
    expect(all).toMatch(
      /^Closing is paused on nawa since 12:05, because a tab was closed there with work left\. The hourly job lifts the pause once it has the cause\./
    );
    expect(level).toBe("amber");
  });

  it("on which closing is paused because the runner's memory is gone", () => {
    const { all } = only({
      closing: "paused",
      closingSource: "memory_unreadable",
      closingSince: at(12, 5),
    });
    expect(all).toMatch(
      /^Closing is paused on nawa since 12:05, because the runner's memory of its finished sessions could not be read\. The hourly job lifts the pause once it has the cause\./
    );
  });

  it("does not name a cause that its runner has not named", () => {
    for (const [closingSource, why] of [
      [null, "something that is not known here"],
      [undefined, "something that is not known here"],
      ["something_new", "“something_new”"],
    ] as const) {
      const { all } = only({
        closing: "paused",
        closingSource,
        closingSince: at(12, 5),
      });
      expect(all).toContain(
        `Closing is paused on nawa since 12:05, because of ${why}. `
      );
    }
  });

  it("says so when nobody has lifted the pause for a day", () => {
    expect(
      only({
        closing: "paused",
        closingSource: "false_close",
        closingSince: at(9, 0, 23),
      })
    ).toMatchObject({
      level: "amber",
      headline:
        "Closing has been paused on nawa since 23 Dec, 09:00, because a tab was closed there with work left. In a day the hourly job has not lifted the pause.",
    });
  });

  it("on which closing is paused says so although nothing there was counted", () => {
    const { headline, all } = only({
      closing: "paused",
      closingSince: at(12, 5),
      leftOpen: undefined,
      waitingForAnswer: undefined,
    });
    expect(headline).toMatch(/^Closing is paused on nawa since 12:05/);
    expect(all).toContain(
      "How many sessions are left open on nawa could not be read. Whether sessions on nawa wait for your answer could not be read."
    );
  });

  it("with a pile is news also where nothing is known about closing itself", () => {
    const { headline, all } = only({ closing: undefined, leftOpen: 7 });
    expect(headline).toBe(
      "7 sessions that finished more than three hours ago are still open on nawa. The hourly job is not on it right now."
    );
    expect(all).toContain("Whether closing works on nawa could not be read.");
    const others = { closing: "not_reported", otherOrganisations: 7 } as const;
    expect(only(others).headline).toContain(
      "are still open on nawa, all of them in another organisation."
    );
    // How many of the reader's own there are is not known here.
    expect(only({ ...others, leftOpen: undefined }).headline).toContain(
      "are still open on nawa, 7 of them in another organisation."
    );
  });

  it("on which somebody switched closing off", () => {
    const off = (mine?: string[]) =>
      sentence({
        computers: [
          computer("nawa", {
            leftOpen: 1,
            closing: "off",
            closingSource: "setting",
            closingSince: at(8),
          }),
        ],
        sessions: [session("nawa", "one", ["closing_off:setting"])],
        mine,
      });
    expect(off()).toMatchObject({
      level: "red",
      headline:
        "Closing is switched off on nawa since 08:00. Only you can switch it on again.",
    });
    expect(off([])).toMatchObject({
      level: "amber",
      headline:
        "Closing is switched off on nawa since 08:00. Only its owner can switch it on again.",
    });
  });

  it("on which closing is off is not blamed on anybody without a word for it", () => {
    const off = { closing: "off", closingSince: at(8) } as const;
    expect(only(off)).toMatchObject({
      level: "amber",
      headline:
        "Closing is off on nawa since 08:00. Unless you switched it off yourself, the hourly job ends this.",
    });
    expect(only(off, []).headline).toBe(
      "Closing is off on nawa since 08:00. Unless its owner switched it off, the hourly job ends this."
    );
  });

  it("that is silent asks nothing of the reader: nobody knows what is open now", () => {
    const { all, level } = sentence({
      computers: [
        computer("nawa", { heard: "stale", heardAt: at(3), leftOpen: 1 }),
        computer("nilan"),
      ],
      sessions: [session("nawa", "typed", ["unsent_text"])],
    });
    expect(all).not.toContain("unsent text");
    expect(all).toContain(
      "nawa has not been heard from since 03:00; 1 session was left open there then."
    );
    expect(level).toBe("amber");
  });

  it("that is silent and has no numbers is not known in one sentence", () => {
    const { all } = only({
      heard: "never",
      heardAt: null,
      leftOpen: undefined,
      waitingForAnswer: undefined,
    });
    expect(all).toBe(
      "nawa has never been heard from, so what is open there is not known. No closed session has work left."
    );
  });

  it("whose settings file is broken does not ask its owner", () => {
    const broken = (closingSince: string) =>
      sentence({
        computers: [
          computer("nawa", {
            leftOpen: 1,
            closing: "off",
            closingSource: "settings_unreadable",
            closingSince,
          }),
        ],
        sessions: [session("nawa", "one", ["closing_off:settings_unreadable"])],
      });
    expect(broken(at(8))).toMatchObject({
      level: "amber",
      headline:
        "Closing has stopped on nawa since 08:00: the settings file there cannot be read. The hourly job ends this.",
    });
    expect(broken(at(8, 0, 23)).headline).toBe(
      "Closing has stopped on nawa since 23 Dec, 08:00: the settings file there cannot be read. In a day the hourly job has not repaired it."
    );
  });

  it("of somebody else never asks the reader for a restart", () => {
    const { all, level } = sentence({
      computers: [computer("nawa", { leftOpen: 1, closing: "not_reported" })],
      sessions: [session("nawa", "one", null)],
      mine: [],
    });
    expect(all).toContain(
      "The runner on nawa is too old to close tabs. Its owner can restart it."
    );
    expect(all).not.toContain("Restart the runner");
    expect(level).toBe("amber");
  });

  it("that was read only in part, or lists less than it counts, says so", () => {
    const { all } = sentence({
      computers: [
        computer("nawa", { overADay: undefined, lastClosedAt: undefined }),
        computer("nilan", { leftOpen: 3 }),
        // How old its figures are is all there is to say about this one.
        computer("merytshost", {
          heard: "stale",
          leftOpen: 3,
          overADay: undefined,
        }),
      ],
      sessions: sessions(2, "nilan", ["background_work"]),
    });
    expect(all).toContain("Not everything about nawa could be read.");
    expect(all).toContain(
      "Coord counts more of these sessions on nilan than it lists."
    );
  });

  it("that has never been heard from has no number", () => {
    const { all } = only({ heard: "never", heardAt: null, leftOpen: 0 });
    expect(all).toContain(
      "nawa has never been heard from, so what is open there is not known."
    );
    expect(all).not.toMatch(/\b0\b/);
  });
});

describe("a pile that is over a day old", () => {
  const pile = (over: Partial<Computer>, mine?: string[]) =>
    sentence({
      computers: [computer("nawa", { leftOpen: 8, overADay: 6, ...over })],
      sessions: sessions(8, "nawa", ["own_unsaved_work"]),
      mine,
    });

  it("names the reason that holds most of it, and who ends that", () => {
    expect(pile({ overADayTopReason: "own_unsaved_work" })).toMatchObject({
      level: "amber",
      headline:
        "6 sessions that finished over a day ago are still open on nawa. The most common reason: sessions with work that exists only on that computer. The hourly job ends this.",
    });
  });

  it("is red when only the reader can end what holds most of it", () => {
    expect(pile({ overADayTopReason: "unsent_text" })).toMatchObject({
      level: "red",
      headline:
        "6 sessions that finished over a day ago are still open on nawa. The most common reason: sessions with unsent text. Only you can end this, in the tab.",
    });
    expect(
      sentence({
        computers: [
          computer("nawa", {
            leftOpen: 8,
            overADay: 6,
            overADayTopReason: "background_work",
            closing: "off",
            closingSource: "setting",
            closingSince: at(8),
          }),
        ],
        sessions: sessions(8, "nawa", [
          "background_work",
          "closing_off:setting",
        ]),
      })
    ).toMatchObject({
      level: "red",
      headline:
        "6 sessions that finished over a day ago are still open on nawa. Closing is switched off there since 08:00. Only you can switch it on again.",
    });
  });

  it("comes before what stopped today, wherever coord lists it", () => {
    const { headline, all } = sentence({
      computers: [
        computer("spaceship", { leftOpen: 12, lastClosedAt: null }),
        computer("nawa", {
          leftOpen: 8,
          overADay: 6,
          overADayTopReason: "own_unsaved_work",
        }),
      ],
      sessions: [
        ...sessions(12, "spaceship", ["background_work"]),
        ...sessions(8, "nawa", ["own_unsaved_work"]),
      ],
    });
    expect(headline).toMatch(/^6 sessions that finished over a day ago/);
    expect(all).toContain("Closing has stopped on spaceship: 12 sessions");
  });

  it("says when no reason was reported, or it was not read", () => {
    expect(pile({ overADayTopReason: null }).headline).toContain(
      "No reason was reported."
    );
    expect(pile({ overADayTopReason: undefined }).headline).toContain(
      "The most common reason could not be read."
    );
  });

  it("is not red for somebody who does not own the computer", () => {
    const { level, headline } = pile({ overADayTopReason: "unsent_text" }, []);
    expect(level).toBe("amber");
    expect(headline).toContain(
      "Only somebody at that computer can end this, in the tab."
    );
  });

  it("starts above five", () => {
    expect(
      pile({ overADay: 5, overADayTopReason: "own_unsaved_work" }).all
    ).not.toContain("over a day ago");
  });
});

describe("closed sessions with work left", () => {
  const withClosed = (
    state: ClosedWorkState,
    resuming: FirstSentenceInput["resuming"] = "on"
  ) => sentence({ computers: good(), input: { closedWork: state, resuming } });

  it("need the reader while nothing resumes them", () => {
    expect(withClosed(closed(2), "off")).toMatchObject({
      level: "amber",
      headline:
        "2 closed sessions have work left, and nothing resumes them: automatic resuming is off.",
    });
  });

  it("do not when there are none, whatever the switch says", () => {
    expect(withClosed(closed(0), "off")).toMatchObject({ level: "green" });
  });

  it("are at least so many when coord cut the list off", () => {
    expect(withClosed(closed(200, { atLeast: true })).all).toContain(
      "At least 200 closed sessions have work left."
    );
  });

  it("are not known when the read failed, and never none", () => {
    const { all, level } = withClosed({ kind: "unknown" });
    expect(all).toContain(
      "Whether closed sessions have work left is not known."
    );
    expect(all).not.toContain("No closed session");
    expect(level).toBe("amber");
  });
});

describe("without an answer about the open tabs", () => {
  const without = (kind: "reading" | "failed" | "too_old") =>
    firstSentence({
      leftOpen: { kind },
      closedWork: closed(2),
      resuming: "on",
      ownership: "read",
      now: NOW,
    });

  it.each([
    ["reading", "Reading which finished sessions are still open…"],
    [
      "failed",
      "Which finished sessions are still open is UNKNOWN: the read failed.",
    ],
    [
      "too_old",
      "Coord is too old to tell which finished sessions are still open. It can after its next update.",
    ],
  ] as const)("%s has words of its own", (kind, headline) => {
    expect(without(kind)).toEqual({
      level: "amber",
      headline,
      detail: "2 closed sessions have work left.",
    });
  });
});
