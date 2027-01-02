/** /admin/coord/overlord/rules: what an agent suggests, and your yes or no to it. */

import { screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  button,
  field,
  headings,
  INTRODUCTION,
  linesUnder,
  loseTheAnswer,
  maybe,
  opened,
  part,
  row,
  setUp,
  tearDown,
  visit,
} from "./__fixtures__/rulesPage";
import {
  ONCE,
  PROOF,
  TAB_CLOSES,
  TWICE,
} from "../_rules/__fixtures__/documents";
import { httpError } from "../_rules/__fixtures__/fakeCoord";
import { coord } from "../_shared/__fixtures__/twoDocuments";

beforeEach(setUp);
afterEach(tearDown);

const ONCE_ID = ONCE.clause_id;
const PROOF_ID = PROOF.clause_id;
const TAB_ID = TAB_CLOSES.clause_id;
const TWICE_ID = TWICE.clause_id;
const WANTED = "What should it do instead?";
const REPLACED = "Replaced. The next run reads the new text.";
const openIt = (id = ONCE_ID) => visit(`?rule=${id}`);

describe("a suggestion for a rule", () => {
  it("stands beside today's rule, and the page says what your yes does", async () => {
    await openIt();
    const both = opened(ONCE_ID);
    expect(both).toHaveTextContent("Suggested on 27 December by an agent.");
    expect(both).toHaveTextContent(
      "Today's ruleIt writes at most twice about the same thingSuggestedIt writes only once about the same thing"
    );
    expect(both).toHaveTextContent(
      "Today's ruleA third message never helped.SuggestedMost second messages did not help."
    );
    expect(both).toHaveTextContent(
      "Your words changedToday's ruleNothingSuggested“once is enough” (28 December)"
    );
    expect(both).toHaveTextContent(
      "With your yes its text goes into today's rule, and the suggestion stands under “Deleted” as used. “Undo” takes both back."
    );
    expect(button("Replace today's rule")).toHaveAttribute(
      "title",
      "Writes the suggested text into today's rule. The next run reads it."
    );
  });

  it("goes into the rule, and “Undo” takes both back", async () => {
    const user = await openIt();
    await user.click(button("Replace today's rule"));
    await waitFor(() => expect(opened(TWICE_ID)).toHaveTextContent(REPLACED));
    await waitFor(() =>
      expect(linesUnder("Not sorted yet")).toEqual([
        "It writes only once about the same thing not in use yet",
      ])
    );
    expect(headings()).not.toContain("Suggested1");
    expect(coord.rules.sent()).toMatchObject([
      { id: TWICE_ID },
      { id: ONCE_ID, status: "retired" },
    ]);

    await user.click(part("heading-deleted"));
    expect(row(ONCE_ID)).toHaveTextContent(
      "used on 4 January in “It writes only once about the same thing”"
    );
    await user.click(part("heading-other"));
    await user.click(row(TWICE_ID));
    await user.click(part("undo"));
    await waitFor(() =>
      expect(opened(TWICE_ID)).toHaveTextContent(
        "The text before is back. The next run reads it. The suggestion waits for your yes or no again."
      )
    );
    expect(opened(TWICE_ID)).toHaveTextContent(
      "It writes no third message and tells the operator."
    );
    expect(headings()).toContain("Suggested1");
    await user.click(part("heading-suggested"));
    await user.click(row(ONCE_ID));
    expect(opened(ONCE_ID)).toHaveTextContent(
      "Suggested on 27 December by an agent."
    );
  });

  it("is not denied when only the answer to your yes was lost", async () => {
    const user = await openIt();
    loseTheAnswer("update");
    await user.click(part("accept"));
    expect(await screen.findByText(/^It may have been saved\./)).toBeVisible();
    await user.click(part("accept"));
    await waitFor(() => expect(opened(TWICE_ID)).toHaveTextContent(REPLACED));
    // The second press wrote only what was missing: the end of the suggestion.
    expect(coord.rules.sent()).toMatchObject([
      { id: TWICE_ID },
      { id: ONCE_ID, status: "retired" },
    ]);
    expect(headings()).not.toContain("Suggested1");
  });

  it("can be taken off the list when the rule has its text and it is still listed", async () => {
    const user = await openIt();
    coord.rules.failOnce("update", httpError(403), { after: 1 });
    await user.click(part("accept"));
    await waitFor(() =>
      expect(opened(TWICE_ID)).toHaveTextContent(
        "The rule is replaced, and the next run reads the new text. Its suggestion is still listed: open it under “Suggested” and press “Take it off the list”."
      )
    );
    await user.click(part("heading-suggested"));
    expect(row(ONCE_ID)).toHaveTextContent("taken over already");
    await user.click(row(ONCE_ID));
    expect(opened(ONCE_ID)).toHaveTextContent(
      "The rule already reads like this. Only the suggestion is still listed."
    );
    expect(maybe("reject")).toBeNull();
    await user.click(button("Take it off the list"));
    await waitFor(() =>
      expect(opened(ONCE_ID)).toHaveTextContent(
        "Taken over into a rule on 4 January by you."
      )
    );
    expect(opened(ONCE_ID)).toHaveTextContent(
      "It is off the list. The rule stays as it is."
    );
  });

  it("is no rule's text yet when only its reason is another", async () => {
    coord.rules.serve(INTRODUCTION, [
      TWICE,
      {
        ...TWICE,
        clause_id: ONCE_ID,
        status: "proposed",
        bounds: "Why: The second one seldom helped.",
        links: [...TWICE.links, "agent 2026-12-27", `replaces ${TWICE_ID}`],
      },
    ]);
    const user = await openIt();
    expect(row(ONCE_ID)).toHaveTextContent("would replace a rule");
    await user.click(button("Replace today's rule"));
    await waitFor(() => expect(opened(TWICE_ID)).toHaveTextContent(REPLACED));
    expect(opened(TWICE_ID)).toHaveTextContent(
      "WhyThe second one seldom helped."
    );
  });

  it("says for which pull request it waits", async () => {
    coord.rules.serve(INTRODUCTION, [
      TWICE,
      { ...ONCE, links: [...ONCE.links, "pr qontinui/qontinui-web#42"] },
    ]);
    await openIt();
    expect(row(ONCE_ID)).toHaveTextContent("waits for a pull request");
    expect(opened(ONCE_ID)).toHaveTextContent(
      "Waits for pull request qontinui/qontinui-web#42. Until it has landed, the commands and programs do not work like this yet: say yes only then."
    );
    expect(
      within(opened(ONCE_ID)).getByRole("link", {
        name: "qontinui/qontinui-web#42",
      })
    ).toHaveAttribute(
      "href",
      "https://github.com/qontinui/qontinui-web/pull/42"
    );
  });
});

describe("a suggestion for a new rule", () => {
  beforeEach(() =>
    coord.rules.serve(INTRODUCTION, [
      { ...ONCE, links: ["question:close", "agent 2026-12-29"] },
    ])
  );

  it("comes into force itself, and “Undo” makes it a suggestion again", async () => {
    const user = await openIt();
    expect(opened(ONCE_ID)).toHaveTextContent(
      "Suggested on 29 December by an agent. It would be a new rule."
    );
    expect(opened(ONCE_ID)).toHaveTextContent(
      "With your yes it is a rule like any other. “Undo” makes it a suggestion again."
    );
    expect(button("Use this rule")).toHaveAttribute(
      "title",
      "Puts this rule in force. The next run reads it."
    );
    await user.click(button("Use this rule"));
    await waitFor(() =>
      expect(linesUnder("When does its tab close?")).toHaveLength(1)
    );
    expect(opened(ONCE_ID)).toHaveTextContent(
      "In force. The next run reads it."
    );

    await user.click(part("undo"));
    await waitFor(() =>
      expect(opened(ONCE_ID)).toHaveTextContent(
        "It is a suggestion again. No run follows it."
      )
    );
    expect(part("heading-suggested")).toHaveAttribute("aria-current", "true");
    expect(part("accept")).toBeVisible();
  });
});

describe("“Reject”", () => {
  it("keeps your reason, and the suggestion can come back as one", async () => {
    const user = await visit(`?heading=suggested&rule=${ONCE_ID}`);
    expect(part("heading-suggested")).toHaveTextContent(/^Suggested1$/);
    await user.click(part("reject"));
    await user.type(field("Why? (optional)"), "twice is right");
    await user.click(part("reject-confirm"));
    await waitFor(() =>
      expect(row(ONCE_ID)).toHaveTextContent("rejected on 4 January")
    );
    expect(opened(ONCE_ID)).toHaveTextContent(
      "Rejected on 4 January by you: twice is right."
    );
    expect(opened(ONCE_ID)).toHaveTextContent(
      "Rejected. It is kept under “Deleted”, and you can restore it."
    );
    // It stays where it stood while it is open, and waits for nothing any more.
    expect(part("heading-suggested")).not.toHaveTextContent("1");
    expect(part("state")).not.toHaveTextContent("yes or no");

    await user.click(part("restore"));
    await waitFor(() =>
      expect(row(ONCE_ID)).toHaveTextContent("would replace a rule")
    );
    expect(opened(ONCE_ID)).toHaveTextContent(
      "Suggested on 27 December by an agent, restored on 4 January."
    );
    expect(maybe("reject-form")).toBeNull();
    expect(coord.rules.sent()).toMatchObject([
      { status: "retired" },
      { status: "proposed" },
    ]);
  });

  it("closes without a word when you keep it", async () => {
    const user = await openIt();
    await user.click(part("reject"));
    await user.click(part("reject-cancel"));
    expect(maybe("reject-form")).toBeNull();
    expect(coord.rules.sent()).toEqual([]);
  });
});

describe("a suggestion for a rule that a program carries out", () => {
  beforeEach(() =>
    coord.rules.serve(INTRODUCTION, [
      TAB_CLOSES,
      {
        ...ONCE,
        trigger: "The tab stays open for an hour",
        action: "The tab stays open for an hour",
        bounds:
          "Why: Ten minutes are short.\nChanged 2027-01-02 by an agent: it happened twice",
        links: [`replaces ${TAB_ID}`, "agent 2027-01-02"],
      },
    ])
  );

  it("becomes a request, which has its reason once", async () => {
    const user = await openIt();
    expect(maybe("accept")).toBeNull();
    expect(opened(ONCE_ID)).toHaveTextContent(
      "A program carries this rule out, so a new text alone changes nothing. Ask for a change; the suggestion stays on the list until you reject it."
    );
    await user.click(part("ask"));
    expect(opened(TAB_ID)).toBeVisible();
    expect(field(WANTED)).toHaveValue(
      "The tab stays open for an hour\nWhy: Ten minutes are short."
    );
    // Why an agent suggested it is another thing than why the rule reads so.
    expect(field("Why? (optional)")).toHaveValue("it happened twice");
  });

  it("does not give your own “Restore” as the reason", async () => {
    const user = await openIt();
    await user.click(part("reject"));
    await user.click(part("reject-confirm"));
    await user.click(await screen.findByTestId("overlord-rules-restore"));
    await user.click(await screen.findByTestId("overlord-rules-ask"));
    expect(field("Why? (optional)")).toHaveValue("");
  });

  it("does not take the place of a request that you began to write", async () => {
    const user = await visit(`?rule=${TAB_ID}`);
    await user.click(part("ask"));
    await user.type(field(WANTED), "It waits");
    await user.click(part("heading-suggested"));
    await user.click(row(ONCE_ID));
    await user.click(part("ask"));
    expect(field(WANTED)).toHaveValue("It waits");
    expect(part("ask-form")).toHaveTextContent(
      "This is what you began before. Save it or drop it first."
    );
  });
});

describe("a suggestion for a rule that a program also checks", () => {
  beforeEach(() =>
    coord.rules.serve(INTRODUCTION, [
      PROOF,
      { ...ONCE, links: [`replaces ${PROOF_ID}`, "question:finished"] },
    ])
  );

  it("goes into it after you say that it refuses the same or more", async () => {
    const user = await openIt();
    await user.click(part("accept"));
    expect(coord.rules.sent()).toEqual([]);
    await user.click(button("No, it refuses the same or more"));
    await waitFor(() => expect(opened(PROOF_ID)).toHaveTextContent(REPLACED));
  });

  it("becomes a request when it allows more", async () => {
    const user = await openIt();
    await user.click(part("accept"));
    await user.click(button("Yes, it allows more"));
    expect(opened(PROOF_ID)).toBeVisible();
    expect((field(WANTED) as HTMLTextAreaElement).value).toMatch(
      /^It writes only once about the same thing\n/
    );
    expect(coord.rules.sent()).toEqual([]);
  });

  it("stays as it is with “Back”", async () => {
    const user = await openIt();
    await user.click(part("accept"));
    await user.click(button("Back"));
    expect(part("accept")).toBeVisible();
    expect(coord.rules.sent()).toEqual([]);
  });
});
