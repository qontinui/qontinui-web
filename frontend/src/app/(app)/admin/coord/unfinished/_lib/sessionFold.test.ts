import { describe, expect, it } from "vitest";
import { hoursAgo, session, sessions } from "../__tests__/leftOpen";
import type { LeftOpenSession } from "./leftOpenRead";
import {
  foldedText,
  foldSessions,
  SHOWN_AT_ONCE,
  withClosed,
} from "./sessionFold";

const names = (rows: readonly LeftOpenSession[]) =>
  rows.map(({ name }) => name);
const textOf = (
  shown: LeftOpenSession[],
  folded: LeftOpenSession[],
  over: Partial<Parameters<typeof foldedText>[1]> = {}
) =>
  foldedText(
    { shown, folded },
    { runnerReports: true, isOver: () => false, ...over }
  ).replaceAll("\u00a0", " ");
const fold = (
  rows: LeftOpenSession[],
  over: Partial<Parameters<typeof foldSessions>[1]> = {}
) =>
  foldSessions(rows, {
    asksReader: true,
    keepOpen: () => false,
    isOver: () => false,
    ...over,
  });

describe("which sessions stand open", () => {
  const asking = sessions(5, "nawa", ["unsent_text"]);
  const running = sessions(4, "nawa", ["background_work"]);

  it("are those that need the reader, at most three", () => {
    const { shown, folded } = fold([...asking, ...running]);
    expect(shown).toHaveLength(SHOWN_AT_ONCE);
    expect(names(shown)).toEqual([
      "unsent_text 1",
      "unsent_text 2",
      "unsent_text 3",
    ]);
    expect(folded).toHaveLength(6);
  });

  it("leave room for the next one when one of them has ended", () => {
    const { shown } = fold([...asking, ...running], {
      isOver: ({ name }) => name === "unsent_text 2",
    });
    expect(names(shown)).toEqual([
      "unsent_text 1",
      "unsent_text 2",
      "unsent_text 3",
      "unsent_text 4",
    ]);
  });

  it("are none on a computer that can ask nothing of the reader", () => {
    expect(fold([...asking, ...running], { asksReader: false }).shown).toEqual(
      []
    );
  });

  it("include one that is being closed, whatever holds it", () => {
    const { shown } = fold(running, {
      keepOpen: ({ name }) => name === "background_work 3",
    });
    expect(names(shown)).toEqual(["background_work 3"]);
  });

  it("never hide a single one: the fold would take the same room", () => {
    const [one, two] = running as [LeftOpenSession, LeftOpenSession];
    expect(fold([one])).toEqual({ shown: [one], folded: [] });
    expect(fold([...asking.slice(0, 1), two]).folded).toEqual([]);
  });
});

describe("the line for the folded ones", () => {
  it("counts them by what decides, the most common first", () => {
    const folded = [
      ...sessions(1, "nawa", ["repeating_schedule", "unsent_text"]),
      ...sessions(2, "nawa", ["background_work"]),
    ];
    const shown = sessions(1, "nawa", ["dialog_open"]);
    expect(textOf(shown, folded)).toBe(
      "3 more: 2 still running a command, an agent or a monitor · 1 running a repeating job"
    );
    expect(textOf([], folded)).toMatch(/^3 sessions: /);
  });

  it("is one phrase when the same thing holds them all", () => {
    const folded = sessions(6, "nawa", null);
    expect(textOf([], folded, { runnerReports: false })).toBe(
      "6 sessions with no reason: the runner there is too old to say why"
    );
    expect(textOf([], folded)).toBe("6 sessions with no reason reported yet");
  });

  it("shows a word this page does not know", () => {
    const folded = sessions(2, "nawa", ["solar_flare"]);
    expect(textOf([], folded)).toBe("2 sessions held by “solar_flare”");
  });

  it("does not count a tab that has closed among those that run", () => {
    const folded = sessions(3, "nawa", ["background_work"]);
    expect(
      textOf([], folded, {
        isOver: ({ name }) => name === "background_work 2",
      })
    ).toBe(
      "3 sessions: 2 still running a command, an agent or a monitor · 1 no longer left open"
    );
  });
});

describe("a tab that was ordered to close from here", () => {
  const listed = [
    session("nawa", "first", ["background_work"], { statusSince: hoursAgo(9) }),
    session("nawa", "third", ["background_work"], { statusSince: hoursAgo(4) }),
  ];
  const second = session("nawa", "second", ["background_work"], {
    statusSince: hoursAgo(6),
  });
  const attempt = (kind: "closing" | "closed" | "unclear" | "not_closed") =>
    new Map([
      [
        second.sessionId,
        {
          session: second,
          state: kind === "closing" ? { kind } : { kind, text: "…" },
        },
      ],
    ]);

  it.each(["closing", "closed", "unclear"] as const)(
    "keeps its place when it reads %s and coord no longer lists it",
    (kind) => {
      expect(names(withClosed(listed, attempt(kind), "id-of-nawa"))).toEqual([
        "first",
        "second",
        "third",
      ]);
    }
  );

  it("is not kept when it was not closed: coord knows better", () => {
    expect(
      names(withClosed(listed, attempt("not_closed"), "id-of-nawa"))
    ).toEqual(["first", "third"]);
  });

  it("is listed once, and only under its own computer", () => {
    const all = [...listed, second];
    expect(withClosed(all, attempt("closed"), "id-of-nawa")).toHaveLength(3);
    expect(withClosed([], attempt("closed"), "id-of-nilan")).toEqual([]);
  });
});
