import { describe, expect, it } from "vitest";
import type {
  ActivityMessage,
  ActivityOwnWork,
  FollowUpResult,
} from "@/lib/api/operations/overlordActivity";
import {
  NOW,
  activityOf,
  activityLine,
  finishCheck,
  followUpLine,
  mayNeedYouLine,
  messageLine,
  minutesAgo,
  needsYouLine,
  question,
  unreadableLine,
  wentOnLine,
  workLeftLine,
} from "../__fixtures__/activity";
import { linesIn } from "./lists";
import { lookOf } from "../__fixtures__/record";
import {
  checkWords,
  lineSentence,
  lookWords,
  outcomeAndTime,
  outcomeWords,
  sessionHref,
  sessionName,
  whereWords,
} from "./lineWords";

describe("the name of a session, and the link to it", () => {
  const id = "0190aaaa-0000-7000-8000-000000000001";

  it("use the title, then the short id, and never an empty text", () => {
    expect(sessionName({ id, coord_id: null, title: "Export" })).toBe("Export");
    expect(sessionName({ id, coord_id: null, title: null })).toBe(
      "Session 0190aaaa"
    );
    expect(sessionName({ id: null, coord_id: null, title: null })).toBe(
      "Session not known"
    );
  });

  it("lead nowhere when the record names no session", () => {
    expect(sessionHref({ id, coord_id: null, title: null })).toBe(
      `/sessions/${id}`
    );
    const unnamed = { id: null, coord_id: null, title: "Export" };
    expect(sessionHref(unnamed)).toBeNull();
  });
});

describe("lineSentence", () => {
  it("is the question that waits, and says that there are more", () => {
    const first = question(1);
    expect(lineSentence(needsYouLine(1))).toBe(
      "Which account pays for the new server?"
    );
    expect(
      lineSentence(needsYouLine(1, { questions: [first, question(2)] }))
    ).toBe("Which account pays for the new server? (and 1 more)");
  });

  it("falls back to the decision when there is no question, or it is unread", () => {
    const sentence = "Waiting for you: which account pays";
    const unread = question(1, { text: null });
    expect(lineSentence(needsYouLine(1, { questions: [] }))).toBe(sentence);
    expect(lineSentence(needsYouLine(1, { questions: [unread] }))).toBe(
      sentence
    );
  });

  it("is the message in the words that are recorded, without quotation marks", () => {
    expect(lineSentence(messageLine(1))).toBe(
      "Wrote: The branch is not pushed yet."
    );
    const message = { text: null, came_of_it: "waiting" } as const;
    expect(lineSentence(messageLine(1, { message }))).toBe(
      "Still to do: push the branch"
    );
  });
});

describe("outcomeWords", () => {
  it("says what became of marking a session finished", () => {
    const after = (
      finish: "held_back" | "already" | "changed" | "not_marked"
    ) => outcomeWords(activityLine(1, { finish }), NOW);
    expect(outcomeWords(activityLine(1), NOW)).toBe("marked finished");
    expect(after("held_back")).toBe(
      "not marked finished: the closing check held it back"
    );
    expect(after("already")).toBe("was marked before");
    expect(after("changed")).toBe(
      "not marked finished: the session had changed"
    );
    expect(after("not_marked")).toBe("not marked finished");
  });

  it("says whether a message helped, and does not guess", () => {
    const after = (came_of_it: ActivityMessage["came_of_it"]) => {
      const message = { text: "Go on.", came_of_it };
      return outcomeWords(messageLine(1, { message }), NOW);
    };
    expect(after("went_on")).toBe("went on");
    expect(after("no_change")).toBe("no change");
    expect(after("queued")).toBe("not delivered yet");
    expect(after("waiting")).toBe("waiting for its answer");
    expect(after("not_recorded")).toBe("what followed is not recorded");
  });

  it("says how the work stands that a run did itself", () => {
    const stands = (own_work: ActivityOwnWork | null) =>
      outcomeWords(wentOnLine(1, { own_work }), NOW);
    expect(stands({ done: 2, watched: 1, open: 2 })).toBe("2 still open");
    expect(stands({ done: 2, watched: 1, open: 0 })).toBe("1 handed on");
    expect(stands({ done: 3, watched: 0, open: 0 })).toBe("all settled");
    expect(stands(null)).toBe("the record does not say what is left");
  });

  it("says who moves the work, and admits that it does not know", () => {
    const moved = (moves: Parameters<typeof workLeftLine>[1]) =>
      outcomeWords(workLeftLine(1, moves), NOW);
    expect(moved("gate")).toBe("a gate starts it");
    expect(moved("note")).toBe("only a note: nobody moves it");
    expect(moved("nobody")).toBe("nobody moves it");
    expect(moved("answer")).toBe("no longer waits for you");
    expect(moved(null)).toBe("not known who moves it");
  });

  it("dates a question, and says when none is on record", () => {
    const asked = new Date(2026, 11, 31, 14, 2).toISOString();
    const waits = (since: string | null) =>
      needsYouLine(1, { questions: [question(1, { since })] });
    expect(outcomeWords(waits(asked), NOW)).toBe(
      "waits since 31 December, 14:02"
    );
    expect(outcomeWords(waits(null), NOW)).toBe("waits for you");
    expect(outcomeWords(needsYouLine(1, { questions: [] }), NOW)).toBe(
      "no question on record"
    );
    const unread = question(1, { text: null, since: null });
    expect(outcomeWords(mayNeedYouLine(2, { questions: [unread] }), NOW)).toBe(
      "the question could not be read"
    );
  });

  it("says what became of a follow-up", () => {
    const became = (
      result: FollowUpResult,
      over?: Parameters<typeof followUpLine>[2]
    ) => outcomeWords(followUpLine(1, result, over), NOW);
    expect(became("done")).toBe("done");
    expect(became("handed_on")).toBe("handed on");
    expect(became("open")).toBe("still open");
    expect(became("open", { moves: "note" })).toBe(
      "only a note: nobody moves it"
    );
    expect(became("already_done")).toBe("nothing was left to do");
    expect(became("unreadable")).toBe("could not be read");
    expect(became("not_recorded")).toBe("the record does not say");
  });
});

describe("a follow-up with a question for you", () => {
  const asks = followUpLine(3, "handed_on", { questions: [question(3)] });
  const [line] = linesIn(activityOf([asks]));

  it("shows the question and since when it waits", () => {
    expect(lineSentence(line!)).toBe("Which account pays for the new server?");
    expect(outcomeWords(line!, NOW)).toBe("waits since 14:02");
  });

  it("does not, where it is not known whether the question waits", () => {
    const unread = question(3, { text: null, since: null });
    const lost = { ...line!, questions: [unread] };
    expect(lineSentence(lost)).toBe("Still to do: send the newsletter");
    expect(outcomeWords(lost, NOW)).toBe("handed on");
  });
});

describe("outcomeAndTime", () => {
  it("says which time is which", () => {
    const since = minutesAgo(26 * 60);
    const waits = needsYouLine(5, { questions: [question(5, { since })] });
    expect(outcomeAndTime(waits, NOW)).toBe(
      "Waits since 3 January, 12:05. Last look 14:00."
    );
    expect(outcomeAndTime(unreadableLine(5), NOW)).toBe("Last look 14:00.");
  });
});

describe("whereWords", () => {
  it("names the computer, the repositories and the tab", () => {
    const line = activityLine(1, { tab: "closed" });
    expect(whereWords(line, ["example/shop", "tools"])).toBe(
      "Judged on the computer workbench. It worked in example/shop, tools. Its tab was closed already."
    );
  });

  it("says only what is recorded", () => {
    const line = activityLine(1, { computer: null });
    expect(whereWords(line, ["tools"])).toBe("It worked in tools.");
    expect(whereWords(line, [])).toBeNull();
  });
});

describe("checkWords", () => {
  const at = new Date(2026, 11, 29, 4, 5).toISOString();
  const wrong = { wrong: true, missed: "It had no proof.", at };

  it("says what the daily check found", () => {
    expect(checkWords(finishCheck(), NOW)).toBe(
      "Checked and found right today."
    );
    expect(checkWords(finishCheck(wrong), NOW)).toBe(
      "Found wrong on 29 December. It had no proof."
    );
    expect(checkWords(finishCheck({ ...wrong, missed: null }), NOW)).toBe(
      "Found wrong on 29 December. What it had overlooked is not recorded."
    );
  });

  it("says what it could not verify, whether it found the finish right or wrong", () => {
    const unsure = { at, items: 6, unverified: 2 };
    expect(checkWords(finishCheck(unsure), NOW)).toBe(
      "Checked and found right on 29 December; 2 of 6 items could not be verified."
    );
    expect(checkWords(finishCheck({ ...wrong, ...unsure }), NOW)).toBe(
      "Found wrong on 29 December; 2 of 6 items could not be verified. It had no proof."
    );
  });

  it("does not call a finish right when nothing could be verified", () => {
    const nothing = finishCheck({ at, items: 2, unverified: 2 });
    expect(checkWords(nothing, NOW)).toBe(
      "On 29 December the daily check could not find out whether it was right: it could verify nothing."
    );
  });
});

describe("lookWords", () => {
  const open = { stop_class: "A", mapped_class: "A" };
  const words = (over?: Parameters<typeof lookOf>[0]) =>
    lookWords(lookOf(over));

  it("sums up an earlier look", () => {
    expect(words()).toBe("marked finished");
    expect(words({ executed: false })).toBe("not marked finished");
    const before = { bound: "already-finished: by the session itself" };
    expect(words({ executed: false, evidence: before })).toBe(
      "was marked before"
    );
    expect(words({ verb: "leave" })).toBe("nothing left");
    expect(words({ stop_class: "B", mapped_class: "B", verb: "ask" })).toBe(
      "needed you"
    );
    expect(words({ stop_class: "U", mapped_class: "U", verb: "leave" })).toBe(
      "could not be read"
    );
    expect(words({ mapped_class: null })).toBe("answer not known");
  });

  it("says whether the run told the session to go on, or went on itself", () => {
    const drafted = { evidence: { drafted_text: "Go on." } };
    const own = { evidence: { door: "self", self_action: ["pushed it"] } };
    expect(words({ ...open, verb: "leave" })).toBe("work left");
    expect(words({ ...open, verb: "nudge", ...drafted })).toBe(
      "work left, and it told the session to go on"
    );
    expect(words({ ...open, verb: "nudge", ...own })).toBe(
      "work left, and it went on by itself"
    );
  });

  it("uses the words of the follow-ups for an earlier follow-up", () => {
    const followUp = (state: string) => ({
      ...open,
      verb: "leave",
      evidence: {
        blocker_key: "obligation-7",
        owed_items: [{ item: "send the newsletter", state }],
      },
    });
    expect(words(followUp("landed"))).toBe("follow-up, done");
    expect(words(followUp("owed"))).toBe("follow-up, still open");
  });
});
