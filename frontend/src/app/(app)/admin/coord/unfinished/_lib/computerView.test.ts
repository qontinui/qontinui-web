import { describe, expect, it } from "vitest";
import {
  at,
  computer,
  hoursAgo,
  NOW,
  session,
  waitingSession,
} from "../__tests__/leftOpen";
import {
  canAskReader,
  computerFacts,
  isPartlyRead,
  sessionOrder,
  viewComputers,
  type ComputerView,
} from "./computerView";
import type { Computer, LeftOpenSession } from "./leftOpenRead";

const OWNED = new Set(["id-of-nawa"]);

function view(
  over: Partial<Computer>,
  rows: LeftOpenSession[] = [],
  owned: ReadonlySet<string> | null = OWNED
): ComputerView {
  const [only] = viewComputers(
    { computers: [computer("nawa", over)], sessions: rows },
    owned,
    NOW
  );
  if (!only) throw new Error("no computer");
  return only;
}

const facts = (over: Partial<Computer>) =>
  computerFacts(computer("nawa", over), NOW).map(({ text }) => text);

describe("what the line of a computer says", () => {
  it("gives every number its unit", () => {
    expect(
      facts({
        leftOpen: 12,
        waitingForAnswer: [waitingSession("a question", hoursAgo(1))],
        finishedRecently: 3,
        lastClosedAt: at(9, 5, 23),
      })
    ).toEqual([
      "12 left open",
      "1 waits for your answer",
      "3 finished less than three hours ago",
      "last tab closed 23 Dec, 09:05",
    ]);
  });

  it("adds up to what coord's alarm counts when there is a pile", () => {
    expect(facts({ leftOpen: 2, otherOrganisations: 4 })).toEqual([
      "2 left open",
      "4 more in another organisation",
      "last tab closed 14:00",
    ]);
    expect(facts({ leftOpen: 6, otherOrganisations: 1 })).toEqual([
      "6 left open",
      "1 more in another organisation",
      "last tab closed 14:00",
    ]);
  });

  it("is short when there is nothing to say", () => {
    expect(facts({})).toEqual(["0 left open", "last tab closed 14:00"]);
  });

  it("keeps the last numbers of a silent computer, and says so", () => {
    expect(facts({ heard: "stale", heardAt: at(3, 12), leftOpen: 4 })).toEqual([
      "not heard from since 03:12",
      "4 left open then",
      "last tab closed 14:00",
    ]);
  });

  it("has no number for a computer that was never heard from", () => {
    expect(
      facts({ heard: "never", heardAt: null, leftOpen: 0, lastClosedAt: null })
    ).toEqual([
      "never heard from",
      "how many are left open there is not known",
      "no closed tab known there",
    ]);
  });

  it("says once that nothing is known when coord kept no numbers either", () => {
    const gone = { leftOpen: undefined, waitingForAnswer: undefined };
    expect(facts({ ...gone, heard: "stale", heardAt: at(9, 0, 1) })).toEqual([
      "not heard from since 1 Dec, 09:00",
      "how many are left open there is not known",
      "last tab closed 14:00",
    ]);
  });

  it("says what was not read instead of leaving it out", () => {
    expect(
      facts({
        leftOpen: undefined,
        waitingForAnswer: undefined,
        finishedRecently: undefined,
        lastClosedAt: undefined,
      })
    ).toEqual([
      "how many are left open there is not known",
      "whether any waits for your answer is not known",
      "how many finished less than three hours ago is not known",
      "when a tab last closed there is not known",
    ]);
  });
});

describe("whether all of its figures were read", () => {
  it.each([
    "finishedRecently",
    "otherOrganisations",
    "lastClosedAt",
    "overADay",
  ] as const)("not without %s", (figure) => {
    expect(isPartlyRead(computer("nawa", { [figure]: undefined }))).toBe(true);
  });

  it("yes when coord says that there is none, or that it does not say", () => {
    const said = { lastClosedAt: null, otherOrganisations: null };
    expect(isPartlyRead(computer("nawa", said))).toBe(false);
  });
});

describe("computers with their sessions", () => {
  it("keeps coord's order and puts each session under its computer", () => {
    const views = viewComputers(
      {
        computers: [computer("spaceship"), computer("nawa")],
        sessions: [
          session("nawa", "n1", ["background_work"]),
          session("spaceship", "s1", ["background_work"]),
        ],
      },
      OWNED,
      NOW
    );
    expect(
      views.map(({ computer: { hostname }, sessions: rows, own }) => [
        hostname,
        rows.map(({ name }) => name),
        own,
      ])
    ).toEqual([
      ["spaceship", ["s1"], false],
      ["nawa", ["n1"], true],
    ]);
  });

  it("never hides a session whose computer coord did not list", () => {
    const views = viewComputers(
      { computers: [], sessions: [session("nilan", "lost", null)] },
      OWNED,
      NOW
    );
    expect(views).toHaveLength(1);
    expect(views[0]?.closing.kind).toBe("unread");
    expect(views[0]?.sessions.map(({ name }) => name)).toEqual(["lost"]);
  });

  it("counts those that coord counts there and does not list", () => {
    const rows = [session("nawa", "n1", ["background_work"])];
    expect(view({ leftOpen: 4 }, rows).unlisted).toBe(3);
    expect(view({ leftOpen: 0 }, rows).unlisted).toBe(0);
    expect(view({ leftOpen: undefined }, rows).unlisted).toBe(0);
  });

  it("does not know whose computer it is when that was not read", () => {
    expect(view({}, [], null).own).toBeNull();
  });

  it("asks the reader only on a computer that may be theirs and is heard from", () => {
    expect(canAskReader(view({}))).toBe(true);
    expect(canAskReader(view({}, [], null))).toBe(true);
    expect(canAskReader(view({}, [], new Set()))).toBe(false);
    expect(canAskReader(view({ heard: "stale" }))).toBe(false);
    expect(canAskReader(view({ heard: "never" }))).toBe(false);
  });

  it("gives sessions that finished together the same order every time", () => {
    const [a, b, c] = ["a", "b", "c"].map((name) =>
      session("nawa", name, ["background_work"])
    ) as [LeftOpenSession, LeftOpenSession, LeftOpenSession];
    expect([a, b, c].sort(sessionOrder)).toEqual([a, b, c]);
    expect([c, a, b].sort(sessionOrder)).toEqual([a, b, c]);
  });

  it("orders what a person must end first, then what was done first", () => {
    const row = (name: string, over: Partial<LeftOpenSession>) =>
      session("nawa", name, ["background_work"], over);
    const rows = [
      row("no time", { statusSince: null, held: null }),
      row("new", { statusSince: hoursAgo(4) }),
      row("took it back", {
        finished: false,
        statusSince: hoursAgo(20),
        held: { reasons: ["finish_taken_back"], since: hoursAgo(3.8) },
      }),
      row("old", { statusSince: hoursAgo(9) }),
      session("nawa", "typed", ["background_work", "unsent_text"], {
        statusSince: hoursAgo(3.5),
      }),
      row("older than four", { statusSince: hoursAgo(4.5) }),
    ];
    expect(rows.sort(sessionOrder).map(({ name }) => name)).toEqual([
      "typed",
      "old",
      "older than four",
      "new",
      "took it back",
      "no time",
    ]);
  });
});
