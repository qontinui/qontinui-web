import type { ComponentProps } from "react";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { RESTART_LEFT, TWICE } from "../__fixtures__/documents";
import {
  COMMENTS_DOCUMENT,
  draftOf,
  entryOf,
  RULES_DOCUMENT,
} from "../_lib/ruleModel";
import type { Entry } from "../_lib/ruleModel";
import { Conflict } from "./Conflict";

const NOW = new Date(2027, 0, 5, 12).getTime();
const opened = entryOf(TWICE);
/** Somebody gave the rule another reason and another question since. */
const theirs: Entry = entryOf({
  ...TWICE,
  bounds: [
    "Why: A third message only annoys.",
    "Changed 2027-01-04 by an agent: clearer",
  ].join("\n"),
  links: ["question:close"],
});
const yours = { ...draftOf(opened), then: "It stops after two messages." };

function show(over: Partial<ComponentProps<typeof Conflict>> = {}) {
  const asked = { onGoOn: vi.fn(), onKeep: vi.fn() };
  render(
    <Conflict
      document={RULES_DOCUMENT}
      opened={opened}
      theirs={theirs}
      yours={yours}
      names={(id) => `“${id}”`}
      now={NOW}
      busy={false}
      {...asked}
      {...over}
    />
  );
  return asked;
}
const parts = () =>
  screen
    .getAllByRole("term")
    .map((term) => [
      term.textContent,
      (term.parentElement as HTMLElement).textContent,
    ]);

describe("Conflict", () => {
  it("says who changed it and when, and shows their changes and yours, and nothing else", () => {
    show();
    const panel = screen.getByTestId("overlord-rules-conflict");
    expect(panel).toHaveTextContent(
      "Changed on 4 January by an agent: clearer."
    );
    expect(parts()).toEqual([
      [
        "Why changed",
        "Why changedWhen you began to writeA third message never helped.As it reads nowA third message only annoys.",
      ],
      [
        "Heading changed",
        "Heading changedWhen you began to write“messages”As it reads now“close”",
      ],
      [
        "Then changed",
        "Then changedAs it reads nowIt writes no third message and tells the operator.What you wroteIt stops after two messages.",
      ],
    ]);
  });

  it("shows a part once that both of you changed: their text and yours", () => {
    show({ yours: { ...draftOf(opened), why: "Twice is enough." } });
    expect(parts().filter(([label]) => label === "Why changed")).toEqual([
      [
        "Why changed",
        "Why changedAs it reads nowA third message only annoys.What you wroteTwice is enough.",
      ],
    ]);
  });

  it("goes on with your text where you changed something, and with theirs elsewhere", async () => {
    const { onGoOn, onKeep } = show();
    await userEvent.click(
      screen.getByRole("button", { name: "Go on with mine" })
    );
    expect(onGoOn).toHaveBeenCalledWith({
      ...draftOf(theirs),
      then: yours.then,
    });
    await userEvent.click(screen.getByRole("button", { name: "Keep theirs" }));
    expect(onKeep).toHaveBeenCalledOnce();
  });

  it("shows the words that you wrote beside it", () => {
    show({
      theirs: opened,
      yours: draftOf(opened),
      words: " twice is enough ",
    });
    expect(parts()).toEqual([
      [
        "Your words changed",
        "Your words changedAs it reads nowNothingWhat you wrote“twice is enough”",
      ],
    ]);
  });

  it("says what follows when somebody deleted it meanwhile", () => {
    show({
      theirs: entryOf({
        ...TWICE,
        status: "retired",
        bounds: "Changed 2027-01-04 by the operator: never used",
      }),
    });
    const panel = screen.getByTestId("overlord-rules-conflict");
    expect(panel).toHaveTextContent("Deleted on 4 January by you: never used.");
    expect(panel).toHaveTextContent(
      "If you go on and save your text, it is in force again."
    );
  });

  it("is the same for a comment, and waits while something is being saved", () => {
    const comment = entryOf(RESTART_LEFT);
    show({
      document: COMMENTS_DOCUMENT,
      opened: comment,
      // Somebody wrote your new words into it, and what follows from them.
      theirs: {
        ...comment,
        kind: "finished",
        rules: [],
        words: [{ date: "2027-01-04", text: "no, it was finished" }],
      },
      yours: { ...draftOf(comment), title: "A restart is work left" },
      busy: true,
    });
    const panel = screen.getByTestId("overlord-training-conflict");
    expect(parts().map(([label]) => label)).toEqual([
      "Kind changed",
      "Rules changed",
      "Your words changed",
      "In one sentence changed",
    ]);
    expect(panel).toHaveTextContent("“no, it was finished” (4 January)");
    for (const button of within(panel).getAllByRole("button")) {
      expect(button).toBeDisabled();
    }
  });
});
