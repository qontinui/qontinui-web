/**
 * /admin/coord/overlord/rules: the form for a rule, a new one or one that you
 * change: what it holds, what it says while you write, and what it saves.
 */

import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  address,
  button,
  edit,
  field,
  INTRODUCTION,
  linesUnder,
  loseTheAnswer,
  maybe,
  opened,
  part,
  readAgain,
  SAVED,
  setUp,
  slowComputer,
  spawned,
  tearDown,
  TITLE,
  visit,
  write,
} from "./__fixtures__/rulesPage";
import {
  ONCE,
  PROOF,
  RESTART_LEFT,
  TAB_CLOSES,
  TWICE,
} from "../_rules/__fixtures__/documents";
import { httpError } from "../_rules/__fixtures__/fakeCoord";
import { coord } from "../_shared/__fixtures__/twoDocuments";

beforeEach(setUp);
afterEach(tearDown);

const PROOF_ID = PROOF.clause_id;
const TAB_ID = TAB_CLOSES.clause_id;
const TWICE_ID = TWICE.clause_id;
const LIKE_THIS =
  "From the next run on, every run is told to decide such cases the way you say here.";

describe("a new rule", () => {
  it("is saved with one sentence, and stands in its group as coord kept it", async () => {
    const user = await visit("?from=menu&heading=close");
    await user.click(part("add"));
    expect(part("form")).toHaveFocus();
    expect(part("form")).toHaveTextContent(LIKE_THIS);
    await user.type(field(TITLE), "It asks before it closes a tab");
    await user.click(part("save"));

    await waitFor(() =>
      expect(linesUnder("When does its tab close?")).toEqual([
        "The tab of a finished session closes after ten minutes built into the runner",
        "It asks before it closes a tab not in use yet",
      ])
    );
    expect(coord.rules.sent()).toEqual([
      expect.objectContaining({
        clause_id: "it-asks-before-it-closes-a-tab",
        status: "active",
        trigger: "It asks before it closes a tab",
        action: "It asks before it closes a tab",
        links: ["operator 2027-01-04", "question:close"],
      }),
    ]);
    expect(opened("it-asks-before-it-closes-a-tab")).toHaveTextContent(SAVED);
    expect(address()).toBe(
      "?from=menu&heading=close&rule=it-asks-before-it-closes-a-tab"
    );
    expect(maybe("form")).toBeNull();
  });

  it.each([
    ["verdicts", "What do the answers mean?"],
    ["suggested", "None yet: it stands under “Not sorted yet”"],
  ])("begins under the heading that is open: %s", async (heading, question) => {
    const user = await visit(`?heading=${heading}`);
    await user.click(part("add"));
    expect(field("Heading")).toHaveDisplayValue(question);
  });

  it("needs a sentence", async () => {
    const user = await visit("?add=new");
    await user.click(part("save"));
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Write one sentence that says what it does."
    );
    expect(coord.rules.sent()).toEqual([]);
  });

  it("gets an id of its own when somebody takes the one that it had", async () => {
    const user = await visit("?add=new");
    await user.type(field(TITLE), "It asks first");
    coord.rules.serve(INTRODUCTION, [
      { ...ONCE, clause_id: "it-asks-first", links: [] },
    ]);
    await user.click(part("save"));
    await waitFor(() =>
      expect(opened("it-asks-first-2")).toHaveTextContent(SAVED)
    );
    expect(coord.rules.sent()).toMatchObject([{ status: "active" }]);
  });

  it("is not written twice when its answer was lost", async () => {
    const user = await visit("?add=new");
    await user.type(field(TITLE), "It asks first");
    loseTheAnswer("create");
    await user.click(part("save"));
    expect(
      await screen.findByText(
        "It may have been saved. You can press the button once more: nothing is written twice."
      )
    ).toBeVisible();
    expect(field(TITLE)).toHaveValue("It asks first");

    await user.click(part("save"));
    await waitFor(() =>
      expect(opened("it-asks-first")).toHaveTextContent(SAVED)
    );
    expect(coord.rules.sent()).toHaveLength(1);
  });
});

describe("a rule made from your comment", () => {
  const arrive = async () => {
    const user = await visit(`?add=${RESTART_LEFT.clause_id}`);
    await waitFor(() =>
      expect(field(TITLE)).toHaveValue("Only a restart was left")
    );
    return user;
  };

  it("has its text but not its case, and the comment then names the rule", async () => {
    const user = await arrive();
    expect(field("Then")).toHaveValue(
      "The right answer was “needs the operator”. Ask once."
    );
    // The comment tells what happened once; when the rule applies is yours to say.
    expect(field("When")).toHaveValue("");
    expect(field("When")).toHaveAccessibleDescription(
      "Your comment was on this case: It answered “work left”."
    );
    await user.click(part("save"));
    await waitFor(() =>
      expect(opened("only-a-restart-was-left")).toHaveTextContent(SAVED)
    );
    expect(coord.comments.sent()).toEqual([
      expect.objectContaining({
        id: RESTART_LEFT.clause_id,
        depends_on: [PROOF_ID, "only-a-restart-was-left"],
      }),
    ]);
  });

  it.each([
    [403, "Your comment does not name this rule yet."],
    [504, "It is not known whether your comment names this rule."],
  ])(
    "says what became of the comment when the answer to it was %i",
    async (status, sentence) => {
      const user = await arrive();
      coord.comments.failOnce("update", httpError(status));
      await user.click(part("save"));
      expect(await screen.findByText(`${SAVED} ${sentence}`)).toBeVisible();
    }
  );

  it("goes on from the same place when the saved rule could not be read back", async () => {
    const user = await arrive();
    coord.rules.failOnce("read", httpError(503), { after: 1 });
    await user.click(part("save"));
    expect(
      await screen.findByText(
        "Saved, but the rule could not be read back, and your comment does not name it yet. Press “Save” once more: nothing is written twice."
      )
    ).toBeVisible();
    expect(field(TITLE)).toHaveValue("Only a restart was left");
    await user.click(part("save"));
    await waitFor(() =>
      expect(opened("only-a-restart-was-left")).toHaveTextContent(SAVED)
    );
    expect(coord.rules.sent()).toHaveLength(1);
    expect(coord.comments.sent()).toHaveLength(1);
  });

  it("takes no more text while the comment is being written", async () => {
    const user = await arrive();
    const release = coord.comments.hold("update");
    await user.click(part("save"));
    await waitFor(() => expect(coord.comments.sent()).toHaveLength(1));
    expect(field("Then")).toBeDisabled();
    release();
    await waitFor(() =>
      expect(opened("only-a-restart-was-left")).toBeVisible()
    );
  });

  it("is empty, and says why, when that comment is gone", async () => {
    await visit("?add=long-gone");
    expect(
      await screen.findByText(
        "The comment that this rule should be made of is not here any more."
      )
    ).toBeVisible();
    expect(field(TITLE)).toHaveValue("");
  });

  it("is filled in later when the comment could not be read at first", async () => {
    coord.comments.failOnce("read", httpError(503));
    const user = await visit(`?add=${RESTART_LEFT.clause_id}`);
    expect(
      await screen.findByText(
        "Your comment could not be read, so the form is empty."
      )
    ).toBeVisible();
    await user.click(part("comment-again"));
    await waitFor(() =>
      expect(field(TITLE)).toHaveValue("Only a restart was left")
    );
  });

  it("keeps what you wrote when the comment is read only then", async () => {
    coord.comments.failOnce("read", httpError(503));
    const user = await visit(`?add=${RESTART_LEFT.clause_id}`);
    await screen.findByText(/^Your comment could not be read/);
    await user.type(field(TITLE), "It asks first");
    await readAgain(user);
    expect(
      await screen.findByText(/^This is what you began before\./)
    ).toBeVisible();
    expect(field(TITLE)).toHaveValue("It asks first");
  });
});

describe("a change", () => {
  it("is saved with its reason, and “Undo” puts the text before back", async () => {
    const user = await edit(TWICE_ID);
    expect(part("form")).toHaveTextContent(LIKE_THIS);
    await write(user, "Then", "It stops and tells the operator.");
    await user.type(field("Why do you change it? (optional)"), "clearer");
    await user.click(part("save"));
    await waitFor(() => expect(opened(TWICE_ID)).toHaveTextContent(SAVED));
    expect(coord.rules.sent()).toEqual([
      {
        id: TWICE_ID,
        action: "It stops and tells the operator.",
        bounds:
          "Why: A third message never helped.\nChanged 2027-01-04 by the operator: clearer",
      },
    ]);
    expect(opened(TWICE_ID)).toHaveTextContent(
      "Last changed on 4 January by you: clearer."
    );

    await user.click(part("undo"));
    await waitFor(() =>
      expect(opened(TWICE_ID)).toHaveTextContent(
        "The text before is back. The next run reads it."
      )
    );
    expect(opened(TWICE_ID)).toHaveTextContent(
      "It writes no third message and tells the operator."
    );
    expect(maybe("undo")).toBeNull();
  });

  it("writes nothing when the text is as it was", async () => {
    const user = await edit(TWICE_ID);
    await user.click(part("save"));
    await waitFor(() =>
      expect(opened(TWICE_ID)).toHaveTextContent("It already reads like this.")
    );
    expect(coord.rules.sent()).toEqual([]);
    expect(maybe("undo")).toBeNull();
  });

  it("makes an exception of each line of a pasted text", async () => {
    const user = await edit(TWICE_ID);
    fireEvent.change(field("Except"), {
      target: { value: "The session asked.\u2028It is another thing." },
    });
    await user.click(part("save"));
    await waitFor(() => expect(opened(TWICE_ID)).toHaveTextContent(SAVED));
    expect(coord.rules.sent()).toMatchObject([
      { anti_triggers: ["The session asked.", "It is another thing."] },
    ]);
  });

  it("gives the focus back to the buttons of the rule when the form closes", async () => {
    const buttons = () => part("edit").closest("[tabindex]");
    const user = await edit(TWICE_ID);
    await user.click(part("cancel"));
    expect(buttons()).toHaveFocus();
    await user.click(part("edit"));
    await write(user, "Then", "It stops.");
    await user.click(part("save"));
    await waitFor(() => expect(buttons()).toHaveFocus());
  });

  it("keeps the text when coord refuses it, and says why", async () => {
    const user = await edit(TWICE_ID);
    await write(user, "Then", "It stops.");
    coord.rules.failOnce("update", httpError(403));
    await user.click(part("save"));
    expect(
      await screen.findByText(
        "Nothing was saved: only an administrator of this project can change this."
      )
    ).toBeVisible();
    expect(field("Then")).toHaveValue("It stops.");
  });

  it("is not taken for another person's when its answer was lost", async () => {
    const user = await edit(TWICE_ID);
    await write(user, "Then", "It stops.");
    loseTheAnswer("update");
    await user.click(part("save"));
    expect(await screen.findByText(/^It may have been saved\./)).toBeVisible();
    await user.click(part("save"));
    await waitFor(() => expect(opened(TWICE_ID)).toHaveTextContent(SAVED));
    expect(coord.rules.sent()).toHaveLength(1);
  });

  it("does not stand beside the old text without a word when it could not be read back", async () => {
    const user = await edit(TWICE_ID);
    await write(user, "Then", "It stops.");
    coord.rules.failOnce("read", httpError(503), { after: 1 });
    await user.click(part("save"));
    await waitFor(() =>
      expect(opened(TWICE_ID)).toHaveTextContent(
        `${SAVED} It could not be read back: until the rules are read again, you see it as it was.`
      )
    );
    expect(opened(TWICE_ID)).toHaveTextContent("It writes no third message");
    await readAgain(user);
    await waitFor(() =>
      expect(opened(TWICE_ID)).toHaveTextContent("It stops.")
    );
  });

  it("loses the word on the last try as soon as you press “Save” again", async () => {
    const user = await edit(TWICE_ID);
    await write(user, "Then", "It stops.");
    coord.rules.failOnce("update", httpError(403));
    await user.click(part("save"));
    await screen.findByText(/^Nothing was saved/);
    const release = coord.rules.hold("update");
    await user.click(part("save"));
    expect(screen.queryByText(/^Nothing was saved/)).toBeNull();
    release();
    await waitFor(() => expect(opened(TWICE_ID)).toHaveTextContent(SAVED));
  });
});

describe("“Undo”", () => {
  const changeIt = async () => {
    const user = await edit(TWICE_ID);
    await write(user, "Then", "It stops.");
    await user.click(part("save"));
    await screen.findByTestId("overlord-rules-undo");
    return user;
  };

  it("does not say that it failed when only its answer was lost", async () => {
    const user = await changeIt();
    loseTheAnswer("update");
    await user.click(part("undo"));
    expect(await screen.findByText(/^It may have been saved\./)).toBeVisible();
    await user.click(part("undo"));
    expect(await screen.findByText(/^The text before is back\./)).toBeVisible();
  });

  it("takes nothing back once somebody else changed the rule", async () => {
    const user = await changeIt();
    coord.rules.edit(TWICE_ID, { action: "It asks the operator." });
    await user.click(part("undo"));
    expect(
      await screen.findByText(/somebody changed this after you opened the page/)
    ).toHaveTextContent(/You see it as it reads now\. 14:05$/);
    expect(opened(TWICE_ID)).toHaveTextContent("It asks the operator.");
    expect(maybe("undo")).toBeNull();
  });
});

describe("what the form says while you write", () => {
  it("is only what applies to the text", async () => {
    const user = await visit("?add=new&heading=verdicts");
    const form = part("form");
    for (const words of [
      "It will be stored like this",
      "Rules with similar words:",
      "These hold whatever you write here",
      "Your comments on such cases",
      "A program also checks this rule",
    ]) {
      expect(form).not.toHaveTextContent(words);
    }
    expect(form).toHaveTextContent(
      "Where no rule fits, the run decides by its own judgement."
    );

    await user.type(
      field(TITLE),
      "The tab of a finished session closes after one minute"
    );
    await user.type(field("Then"), "- **status:** retired");
    await user.selectOptions(field("Heading"), "When does its tab close?");
    expect(form).toHaveTextContent("Then: **status:** retired");
    expect(form).toHaveTextContent("Rules with similar words:");
    expect(button(TAB_CLOSES.trigger)).toBeVisible();
    expect(form).toHaveTextContent("A session with work left is never closed.");
    expect(form).not.toHaveTextContent(
      "Nothing is written to a session that works."
    );
  });

  it("warns when a program also checks the rule", async () => {
    await edit(PROOF_ID);
    expect(part("form")).toHaveTextContent(
      /A program also checks this rule.*the runner also checks it: a new text can only make it stricter\./
    );
  });

  it("asks you to look at “When” and “Then” when you changed the sentence alone", async () => {
    const user = await edit(TWICE_ID);
    const hint = "“When” and “Then” say what they said before";
    expect(part("form")).not.toHaveTextContent(hint);
    await write(user, TITLE, "It writes once about the same thing");
    expect(part("form")).toHaveTextContent(hint);
    await write(user, "Then", "It writes no second message.");
    expect(part("form")).not.toHaveTextContent(hint);
  });

  it("names your comments that count more than the rule", async () => {
    const example = { ...RESTART_LEFT, clause_id: "only-an-example" };
    coord.comments.serve("The comments.", [
      RESTART_LEFT,
      // Without your words it counts no more than the rule.
      { ...example, trigger: "Only an example", bounds: "" },
    ]);
    await edit(PROOF_ID);
    expect(part("form")).toHaveTextContent(
      "Your comments on such cases count more than the rule:Only a restart was left"
    );
    expect(within(part("form")).getAllByRole("link")).toHaveLength(1);
  });

  it("does not take unread comments for none", async () => {
    coord.comments.failOnce("read", httpError(503));
    await edit(PROOF_ID);
    expect(part("form")).toHaveTextContent(
      "Your comments could not be read, so it is not known which of them are on such cases."
    );
  });
});

describe("a rule that a program also checks", () => {
  const QUESTION = "Does the new text allow something that is refused today?";

  it("is saved after you say that the new text refuses the same or more", async () => {
    const user = await edit(PROOF_ID);
    await write(user, "Then", "It checks each item twice.");
    await user.click(part("save"));
    expect(screen.getByRole("group", { name: QUESTION })).toHaveFocus();
    expect(coord.rules.sent()).toEqual([]);
    const same = button("No, it refuses the same or more");
    expect(same).toHaveAttribute("title", "Saves the new text.");
    await user.click(same);
    await waitFor(() => expect(opened(PROOF_ID)).toHaveTextContent(SAVED));
    expect(coord.rules.sent()).toHaveLength(1);
  });

  it("stays as it is when the new text allows more, and goes on as a request", async () => {
    const user = await edit(PROOF_ID);
    await write(user, "Then", "It trusts what the session says.");
    await user.click(part("save"));
    await user.click(button("Yes, it allows more"));
    expect(part("ask-form")).toHaveFocus();
    expect(field("What should it do instead?")).toHaveValue(
      [
        "A session is finished only when every item has proof",
        "When: The overlord judges a session that stopped.",
        "Then: It trusts what the session says.",
        "Except: A session that only answered a question needs no proof.",
      ].join("\n")
    );
    expect(coord.rules.sent()).toEqual([]);
    await user.click(part("ask-cancel"));
    expect(field("Then")).toHaveValue("It trusts what the session says.");
  });

  it("goes back to the form with “Back”", async () => {
    const user = await edit(PROOF_ID);
    await write(user, "Then", "It trusts what the session says.");
    await user.click(part("save"));
    await user.click(button("Back"));
    expect(field("Then")).toHaveValue("It trusts what the session says.");
    expect(coord.rules.sent()).toEqual([]);
  });

  it("is saved without the question when only “Why” changes", async () => {
    const user = await edit(PROOF_ID);
    await write(user, "Why", "Another reason.");
    await user.click(part("save"));
    await waitFor(() => expect(opened(PROOF_ID)).toHaveTextContent(SAVED));
  });

  it("is saved without the question when only its heading changes", async () => {
    const user = await edit(PROOF_ID);
    await user.selectOptions(field("Heading"), "When does its tab close?");
    await user.click(part("save"));
    await waitFor(() => expect(opened(PROOF_ID)).toHaveTextContent(SAVED));
    expect(part("heading-close")).toHaveAttribute("aria-current", "true");
  });
});

describe("an earlier text", () => {
  it("is put back from the history of the rule", async () => {
    coord.rules.edit(TWICE_ID, {
      action: "It stops.",
      bounds: "Changed 2027-01-02 by an agent: shorter",
    });
    const user = await visit(`?rule=${TWICE_ID}`);
    await user.click(part("history"));
    const back = await screen.findByTestId("overlord-rules-put-back");
    expect(back).toHaveTextContent(
      /^Put back the text that stood until 2 January at \d\d:\d\d$/
    );
    await user.click(back);
    await waitFor(() => expect(opened(TWICE_ID)).toHaveTextContent(SAVED));
    expect(coord.rules.sent()).toMatchObject([{ action: TWICE.action }]);
    expect(opened(TWICE_ID)).toHaveTextContent(
      /Last changed on 4 January by you: put back the text that stood until 2 January at \d\d:\d\d\./
    );
  });

  it.each([
    [
      "reason",
      { bounds: "Why: It is better so.\nChanged 2027-01-02 by you: x" },
    ],
    ["heading", { links: ["question:close"] }],
  ])("is offered also when only the %s changed", async (_, fields) => {
    coord.rules.edit(TWICE_ID, {
      bounds: `${TWICE.bounds}\nChanged 2027-01-02 by an agent: better`,
      ...fields,
    });
    const user = await visit(`?rule=${TWICE_ID}`);
    await user.click(part("history"));
    await user.click(await screen.findByTestId("overlord-rules-put-back"));
    await waitFor(() => expect(opened(TWICE_ID)).toHaveTextContent(SAVED));
    expect(coord.rules.sent()).toHaveLength(1);
  });

  it("is not offered when the rule reads like it today", async () => {
    coord.rules.edit(TWICE_ID, {
      action: "It stops.",
      bounds: `${TWICE.bounds}\nChanged 2027-01-02 by an agent: shorter`,
    });
    coord.rules.edit(TWICE_ID, {
      action: TWICE.action,
      bounds: `${TWICE.bounds}\nChanged 2027-01-03 by an agent: longer`,
    });
    const user = await visit(`?rule=${TWICE_ID}`);
    await user.click(part("history"));
    expect(await screen.findByTestId("overlord-rules-put-back")).toBeEnabled();
    await user.click(part("older"));
    await screen.findByText(/^Until 2 January at /);
    expect(maybe("put-back")).toBeNull();
  });

  it("is only shown when a program carries the rule out", async () => {
    coord.rules.edit(TAB_ID, {
      action: "It closes after five minutes.",
      bounds: "Changed 2027-01-02 by an agent: shorter",
    });
    const user = await visit(`?rule=${TAB_ID}`);
    await user.click(part("history"));
    await screen.findByText(/^Until 2 January at /);
    expect(maybe("put-back")).toBeNull();
  });
});

describe("while something is being saved", () => {
  it("no other button writes, and only the one that you pressed says so", async () => {
    const start = slowComputer();
    const user = await edit(PROOF_ID);
    await write(user, "Why", "Another reason.");
    await user.click(part("heading-close"));
    await user.click(part(`row-${TAB_ID}`));
    await user.click(part("ask"));
    await user.type(field("What should it do instead?"), "It waits");
    await user.click(part("ask-send"));
    expect(part("ask-send")).toHaveTextContent("Asking…");
    await user.click(part("heading-verdicts"));
    await user.click(part(`row-${PROOF_ID}`));
    expect(part("save")).toBeDisabled();
    expect(part("save")).toHaveTextContent("Save");
    await waitFor(() => expect(spawned).toHaveBeenCalled());
    start();
    await waitFor(() => expect(part("save")).toBeEnabled());
  });
});
