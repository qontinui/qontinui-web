import { describe, expect, it } from "vitest";
import type { TerminalEndAnswer } from "@/lib/api/deviceTerminalEnd";
import { computer, hoursAgo, NOW, session } from "../__tests__/leftOpen";
import { closeOutcome, objectionToClosing } from "./closeOutcome";
import type { LeftOpenRead, LeftOpenSession } from "./leftOpenRead";

const TAB = session("nawa", "the tab", ["background_work"]);
const THERE = "Close the tab on nawa, on the runner page “web”.";

const said = (answer: TerminalEndAnswer, tab: LeftOpenSession = TAB) => {
  const state = closeOutcome(answer, tab, NOW);
  if (state.kind === "closing") throw new Error("no outcome");
  return state;
};

describe("what an answer of the runner reads as", () => {
  it("closed, with the time", () => {
    expect(said({ kind: "ended" })).toEqual({
      kind: "closed",
      text: "Closed 14:31.",
    });
  });

  it.each([
    [
      { kind: "refused", code: "operator_stamp_required", message: null },
      `Not closed: the runner on nawa did not take this for its owner's order. ${THERE}`,
    ],
    [
      { kind: "refused", code: "remote_block_required", message: null },
      `Not closed: the runner on nawa is too old to close tabs from here. ${THERE}`,
    ],
    [
      { kind: "refused", code: "busy", message: "a turn is running" },
      `Not closed: it was refused (a turn is running). ${THERE}`,
    ],
    [
      { kind: "refused", code: "busy", message: null },
      `Not closed: it was refused (busy). ${THERE}`,
    ],
    [
      { kind: "refused", code: null, message: null },
      `Not closed: it was refused. ${THERE}`,
    ],
    [
      { kind: "not_sent", reason: "not_connected" },
      `Not closed: the runner on nawa is not connected. ${THERE}`,
    ],
    [
      { kind: "not_sent", reason: "unreachable" },
      `Not closed: the server could not be reached. ${THERE}`,
    ],
    [
      { kind: "not_sent", reason: "not_signed_in" },
      `Not closed: you are no longer signed in. Sign in again, or close the tab on nawa, on the runner page “web”.`,
    ],
    [
      { kind: "not_sent", reason: "sign_in_unchecked" },
      `Not closed: your sign-in could not be checked just now. Try again, or close the tab on nawa, on the runner page “web”.`,
    ],
  ] as [TerminalEndAnswer, string][])(
    "%j tells what to do next",
    (answer, text) => {
      expect(said(answer)).toEqual({ kind: "not_closed", text });
    }
  );

  it.each([
    [
      { kind: "still_open", message: null },
      `Still open: it did not exit when asked. ${THERE}`,
    ],
    [
      {
        kind: "still_open",
        message: "the tab is gone, and its Claude Code still runs ([4711])",
      },
      "Not ended. The runner on nawa says: the tab is gone, and its Claude Code still runs ([4711]). End it there.",
    ],
    [
      { kind: "unknown", message: null },
      "No answer from nawa, so it may or may not have closed. If it is still open, close the tab on nawa, on the runner page “web”.",
    ],
    [
      {
        kind: "unknown",
        message: "the tab is gone, and its Claude Code perhaps not.",
      },
      "It may or may not have closed. The runner on nawa says: the tab is gone, and its Claude Code perhaps not. If it is still open, close the tab on nawa, on the runner page “web”.",
    ],
  ] as [TerminalEndAnswer, string][])(
    "%j leaves it to coord's list whether anything is left there",
    (answer, text) => {
      expect(said(answer)).toEqual({ kind: "unclear", text });
    }
  );

  it("sends nobody to a computer that is not theirs", () => {
    expect(said({ kind: "not_sent", reason: "not_owner" }).text).toBe(
      "Not closed: only the owner of nawa can close tabs there."
    );
  });

  it("offers no second try for a tab that the runner does not have", () => {
    expect(said({ kind: "gone" })).toEqual({
      kind: "closed",
      text: "The runner on nawa has no such tab any more. If you still see it there, close it there.",
    });
  });

  it("names the computer alone when the page of the tab is not known", () => {
    expect(
      said({ kind: "still_open", message: null }, { ...TAB, page: null }).text
    ).toContain("Close the tab on nawa.");
  });
});

describe("looking once more before the order goes out", () => {
  const fresh = (
    now: Partial<LeftOpenSession> | null,
    complete = true
  ): LeftOpenRead => ({
    kind: "ok",
    computers: [computer("nawa")],
    sessions: now === null ? [] : [{ ...TAB, ...now }],
    complete,
  });
  const held = (...reasons: string[]) => ({ reasons, since: hoursAgo(1) });

  it("lets it go when nothing has changed", () => {
    expect(objectionToClosing(fresh({}), TAB)).toBeNull();
  });

  it("lets it go when something in the tab has ended meanwhile", () => {
    expect(objectionToClosing(fresh({ held: null }), TAB)).toBeNull();
  });

  it("lets it go when only a switch was added to the reasons", () => {
    expect(
      objectionToClosing(
        fresh({ held: held("background_work", "closing_paused") }),
        TAB
      )
    ).toBeNull();
  });

  it.each([
    ["the read failed", null],
    ["that coord no longer knows the question", { kind: "too_old" }],
    ["it was not among the part that was read", fresh(null, false)],
  ] as [string, LeftOpenRead | null][])(
    "holds it back when %s",
    (_why, read) => {
      expect(objectionToClosing(read, TAB)).toEqual({
        kind: "not_closed",
        text: `Not closed: whether the session is still finished could not be checked. ${THERE}`,
      });
    }
  );

  it("holds it back when the session has left the list", () => {
    expect(objectionToClosing(fresh(null), TAB)).toEqual({
      kind: "unclear",
      text: "No longer left open: it has closed, it went back to work, or its user keeps it open now. Nothing was sent.",
    });
  });

  it("holds it back when its status is missing from the answer", () => {
    expect(
      objectionToClosing(fresh({ finished: undefined, statusSince: null }), TAB)
    ).toMatchObject({
      kind: "not_closed",
      text: expect.stringContaining("could not be checked"),
    });
  });

  it("holds it back when the session has worked and finished again", () => {
    expect(
      objectionToClosing(fresh({ statusSince: hoursAgo(3.5) }), TAB)
    ).toMatchObject({
      kind: "not_closed",
      text: expect.stringContaining("it has worked again since then"),
    });
  });

  it("holds it back when the session has moved to another computer", () => {
    for (const finished of [true, undefined]) {
      expect(
        objectionToClosing(fresh({ deviceId: "id-of-nilan", finished }), TAB)
      ).toMatchObject({
        kind: "not_closed",
        text: expect.stringContaining("it is no longer on "),
      });
    }
  });

  it("holds it back when the session has taken its finish back", () => {
    expect(
      objectionToClosing(
        fresh({ finished: false, statusSince: hoursAgo(0.1) }),
        TAB
      )
    ).toMatchObject({
      kind: "not_closed",
      text: expect.stringContaining("it has worked again since then"),
    });
  });

  it("lets it go when the dialog already showed that it had", () => {
    const back = { ...TAB, finished: false, statusSince: hoursAgo(6) };
    expect(objectionToClosing(fresh(back), back)).toBeNull();
  });

  it("holds it back for something the dialog did not name", () => {
    expect(
      objectionToClosing(
        fresh({ held: held("background_work", "unsent_text") }),
        TAB
      )
    ).toEqual({
      kind: "not_closed",
      text: "Not closed: something new is in the tab. There is unsent text in it. Look again before you close it.",
    });
  });

  it("takes another word for the same thing for nothing new", () => {
    const refusing = { ...TAB, held: held("exit_refused") };
    expect(
      objectionToClosing(fresh({ held: held("exit_stuck") }), refusing)
    ).toBeNull();
  });

  it("holds it back when what holds it can no longer be read", () => {
    expect(objectionToClosing(fresh({ held: undefined }), TAB)).toMatchObject({
      kind: "not_closed",
      text: expect.stringContaining("could not be read"),
    });
  });
});
