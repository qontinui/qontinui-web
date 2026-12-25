import { describe, expect, it } from "vitest";
import { heldReason, reasonsAreKnown, whatHolds, whoEnds } from "./heldReasons";

/** Every reason word the runner can report. */
const RUNNER_WORDS = [
  "background_work",
  "dialog_open",
  "unsent_text",
  "wake_up_pending",
  "person_present",
  "repeating_schedule",
  "first_ci_result",
  "own_unsaved_work",
  "finish_taken_back",
  "activity_unreadable",
  "exit_refused",
  "exit_stuck",
  "coord_unreadable",
  "coord_not_finished",
  "closing_off",
  "closing_paused",
  "overlord_exempt",
  "overlord_exemption_unreadable",
];

const held = (...reasons: string[]) => ({ reasons });

describe("the words the runner reports", () => {
  it.each(RUNNER_WORDS)("%s has a sentence of its own", (word) => {
    expect(heldReason(word).says).not.toContain(word);
    expect(reasonsAreKnown(held(word))).toBe(true);
  });

  it("reads as the page writes it", () => {
    expect(heldReason("background_work")).toMatchObject({
      says: "A command, an agent or a monitor is still running",
      endedBy:
        "It ends by itself; after three hours the hourly job asks the session about it.",
    });
    expect(heldReason("first_ci_result")).toMatchObject({
      says: "Its pull request has no first CI result yet",
      endedBy: "It ends by itself, at most two hours after the finish.",
    });
  });

  it("asks a person only for what only a person can end", () => {
    const asking = RUNNER_WORDS.filter((word) => heldReason(word).needsPerson);
    expect(asking).toEqual(["dialog_open", "unsent_text"]);
  });

  it("names nothing as lost where only a file or a switch holds the tab", () => {
    const nothingLost = RUNNER_WORDS.filter(
      (word) => heldReason(word).endsWithTab === null
    );
    expect(nothingLost).toEqual([
      "own_unsaved_work",
      "coord_unreadable",
      "coord_not_finished",
      "closing_off",
      "closing_paused",
      "overlord_exempt",
      "overlord_exemption_unreadable",
    ]);
  });
});

describe("a tab that its user keeps open", () => {
  it("says so to them, and to everybody else", () => {
    const kept = heldReason("overlord_exempt");
    expect(whoEnds(kept, true)).toBe(
      "It stays open until you close it or press “Hands off” again."
    );
    expect(whoEnds(kept, false)).toBe(
      "It stays open until its user closes it or presses “Hands off” again."
    );
  });
});

describe("a word this page does not know", () => {
  it("is shown as it is, and warned about in the dialog", () => {
    const reason = heldReason("solar_flare");
    expect(reason.says).toBe("Held by “solar_flare”");
    expect(reason.endedBy).toContain("does not know that word");
    expect(reason.endsWithTab).toContain("solar_flare");
    expect(reasonsAreKnown(held("unsent_text", "solar_flare"))).toBe(false);
  });

  it.each(["toString", "constructor", "__proto__"])(
    "%s is a word like any other",
    (word) => {
      expect(heldReason(word).says).toBe(`Held by “${word}”`);
    }
  );
});

describe("closing_off:<source>", () => {
  it("names what switched it off", () => {
    expect(heldReason("closing_off:setting").says).toContain("saved setting");
    expect(heldReason("closing_off:machine_switch").says).toContain(
      "the computer's own switch"
    );
  });

  it("does not ask the owner when only the settings file is broken", () => {
    const broken = heldReason("closing_off:settings_unreadable");
    expect(broken.says).toContain("settings file cannot be read");
    expect(whoEnds(broken, true)).toBe("The hourly job ends this.");
    expect(whoEnds(broken, false)).toBe("The hourly job ends this.");
  });

  it("says what paused it when it was no close", () => {
    const paused = heldReason("closing_paused:memory_unreadable");
    expect(paused.says).toBe(
      "Closing is paused: the runner's memory of its finished sessions could not be read"
    );
    expect(whoEnds(paused, true)).toBe(
      "The hourly job ends this, once it has the cause."
    );
  });

  it("shows a source it does not know", () => {
    expect(heldReason("closing_off:moon").says).toBe("Closing is off (moon)");
  });

  it("does not say who switched it off when nothing names it", () => {
    const off = heldReason("closing_off");
    expect(off.says).toBe("Closing is off");
    expect(whoEnds(off, true)).toBe(
      "Unless you switched it off yourself, the hourly job ends this."
    );
    expect(whoEnds(off, false)).toBe(
      "Unless its owner switched it off, the hourly job ends this."
    );
  });
});

describe("whatHolds", () => {
  const says = (...args: Parameters<typeof whatHolds>) =>
    whatHolds(...args).map((reason) => reason.says);

  it("keeps the deciding reason first and names every other one", () => {
    expect(says(held("first_ci_result", "unsent_text"), true)).toEqual([
      "Its pull request has no first CI result yet",
      "There is unsent text in it",
    ]);
  });

  it("says the same thing once", () => {
    expect(says(held("exit_refused", "exit_stuck"), true)).toEqual([
      "It did not exit when asked",
    ]);
  });

  it("has different words for each kind of silence", () => {
    expect(says(null, false)).toEqual([
      "The runner there is too old to say why",
    ]);
    expect(says(null, true)).toEqual(["The runner there has not said why"]);
    expect(says(undefined, true)).toEqual(["What holds it could not be read"]);
    expect(reasonsAreKnown(null)).toBe(false);
    expect(reasonsAreKnown(undefined)).toBe(false);
  });
});

describe("whoEnds", () => {
  const unsent = heldReason("unsent_text");

  it("says “you” only to the owner of the computer", () => {
    expect(whoEnds(unsent, true)).toBe("Only you can end this, in the tab.");
    expect(whoEnds(unsent, false)).toBe(
      "Only somebody at that computer can end this, in the tab."
    );
    expect(whoEnds(unsent, null)).not.toContain("you ");
  });
});
