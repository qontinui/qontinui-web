/**
 * /admin/coord/overlord/rules: what the page says of one opened rule, and how it
 * read before.
 */

import { screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  address,
  button,
  FOUR_ANSWERS,
  INTRODUCTION,
  linesUnder,
  maybe,
  ONLY_STOPPED,
  opened,
  part,
  row,
  serveActivity,
  setUp,
  tearDown,
  visit,
} from "./__fixtures__/rulesPage";
import { minutesAgo } from "../__fixtures__/activity";
import {
  clause,
  compile,
  ONCE,
  PROOF,
  RESTART_LEFT,
  TAB_CLOSES,
  TWICE,
} from "../_rules/__fixtures__/documents";
import { httpError } from "../_rules/__fixtures__/fakeCoord";
import { coord, routes } from "../_shared/__fixtures__/twoDocuments";

beforeEach(setUp);
afterEach(tearDown);

const PROOF_ID = PROOF.clause_id;
const TAB_ID = TAB_CLOSES.clause_id;
const TWICE_ID = TWICE.clause_id;
const comment = (id: string, over = {}) => ({
  ...RESTART_LEFT,
  clause_id: id,
  trigger: id,
  ...over,
});

describe("an opened rule", () => {
  it("says what it does, who carries it out, and how often runs used it", async () => {
    const user = await visit();
    await user.click(row(PROOF_ID));
    const text = opened(PROOF_ID);
    for (const said of [
      "It checks each item against its proof.",
      "A session that only answered a question needs no proof.",
      "“never call it done without proof” (17 October)",
      "Every run is told to follow it, and the runner also checks it: a new text can only make it stricter. A change of the runner reaches a computer with its next runner update.",
      "From your words. Not changed since it was written down.",
    ]) {
      expect(text).toHaveTextContent(said);
    }
    await waitFor(() =>
      expect(text).toHaveTextContent(
        "Used 41 times in the last 30 days: 12 finished, 23 kept open, 2 found wrong."
      )
    );
    expect(part("edit")).toBeEnabled();
    expect(part("delete")).toBeEnabled();
    expect(maybe("ask")).toBeNull();
    expect(maybe("history")).toBeNull();
  });

  it.each([
    [ONLY_STOPPED, "Added by an agent on 24 December. Not changed since"],
    [FOUR_ANSWERS, "From the commands. Not changed since"],
  ])("says whose idea it was: $clause_id", async (rule, words) => {
    await visit(`?rule=${rule.clause_id}`);
    expect(opened(rule.clause_id)).toHaveTextContent(words);
    expect(opened(rule.clause_id)).toHaveTextContent(
      "Every run is told to follow it."
    );
  });

  it("offers no change of a text that only a program carries out", async () => {
    await visit(`?rule=${TAB_ID}`);
    expect(opened(TAB_ID)).toHaveTextContent(
      "Built into the runner. A new text changes nothing until the runner changes. A change of the runner reaches a computer with its next runner update."
    );
    expect(maybe("edit")).toBeNull();
    expect(maybe("delete")).toBeNull();
    expect(part("ask")).toBeEnabled();
  });

  it.each([
    [
      "",
      true,
      "Not in use yet: no run has read it like this.",
      "not in use yet",
    ],
    [
      ", as far as it could be read",
      false,
      "Not in use yet: no run has read it like this, in what could be read.",
      "perhaps not in use yet",
    ],
  ])(
    "says when no run has read it as it stands now%s",
    async (_, complete, words, mark) => {
      serveActivity({ complete });
      coord.rules.edit(TWICE_ID, { action: "It asks." });
      await visit(`?rule=${TWICE_ID}`);
      await waitFor(() => expect(opened(TWICE_ID)).toHaveTextContent(words));
      expect(row(TWICE_ID)).toHaveTextContent(`about the same thing ${mark}`);
    }
  );
});

describe("your comments on such cases", () => {
  it("stand below the rule, with your words alone, and open beside the page", async () => {
    coord.comments.serve("The comments.", [
      RESTART_LEFT,
      comment("only-an-example", { bounds: "" }),
      comment("deleted", { status: "retired" }),
      comment("on-another-rule", { depends_on: [TWICE_ID] }),
    ]);
    await visit(`?rule=${PROOF_ID}`);
    const rule = opened(PROOF_ID);
    expect(rule).toHaveTextContent(
      "Your comments on such cases count more than this rule:"
    );
    const links = within(rule).getAllByRole("link");
    expect(links.map((link) => link.textContent)).toEqual([
      "Only a restart was left",
    ]);
    expect(links[0]).toHaveAttribute(
      "href",
      `/admin/coord/overlord/training?comment=${RESTART_LEFT.clause_id}`
    );
    expect(links[0]).toHaveAttribute("target", "_blank");
  });

  it("are not taken for none when they could not be read", async () => {
    coord.comments.failOnce("read", httpError(503));
    await visit(`?rule=${PROOF_ID}`);
    expect(opened(PROOF_ID)).toHaveTextContent(
      "Your comments could not be read, so it is not known which of them are on such cases. They count more than a rule."
    );
  });

  it("stand beside the rule when a run followed one against it", async () => {
    serveActivity({
      overruled: [
        {
          decision: { id: "the-decision", session: null },
          rule: FOUR_ANSWERS.clause_id,
          comment: RESTART_LEFT.clause_id,
          at: minutesAgo(60),
        },
      ],
    });
    const user = await visit();
    await waitFor(() =>
      expect(linesUnder("What do the answers mean?")).toEqual([
        "Every look ends in one of four answers your comment overrules it",
      ])
    );
    await user.click(row(FOUR_ANSWERS.clause_id));
    const both = within(part("overruled"));
    expect(
      both.getByText("this one waits for me", { exact: false })
    ).toBeVisible();
    expect(both.getByText(/^It answers: work left/)).toBeVisible();
    expect(
      both.getByRole("link", { name: "a run followed the comment" })
    ).toHaveAttribute("href", "/admin/coord/overlord?decision=the-decision");
  });

  it("do not overrule it any more once you changed the comment or the rule since", async () => {
    coord.comments.edit(RESTART_LEFT.clause_id, {
      bounds: `${RESTART_LEFT.bounds}\nChanged 2027-01-04 by the operator: the rule is right`,
    });
    serveActivity({
      overruled: [
        {
          decision: { id: "the-decision", session: null },
          rule: FOUR_ANSWERS.clause_id,
          comment: RESTART_LEFT.clause_id,
          at: minutesAgo(3 * 24 * 60),
        },
      ],
    });
    await visit(`?rule=${FOUR_ANSWERS.clause_id}`);
    await waitFor(() =>
      expect(opened(FOUR_ANSWERS.clause_id)).toHaveTextContent(
        "No decision has named it in the last 30 days."
      )
    );
    expect(maybe("overruled")).toBeNull();
    expect(row(FOUR_ANSWERS.clause_id)).toHaveTextContent("from the commands");
  });
});

describe("the earlier text", () => {
  it("is shown before the last change, and before the change before that one", async () => {
    coord.rules.edit(TWICE_ID, {
      action: "It tells the operator.",
      bounds: "Changed 2027-01-02 by an agent: shorter",
    });
    coord.rules.edit(TWICE_ID, {
      action: "It asks the operator.",
      bounds: "Changed 2027-01-03 by the operator: it has to ask",
    });
    const user = await visit(`?rule=${TWICE_ID}`);
    const rule = opened(TWICE_ID);
    expect(rule).toHaveTextContent(
      "Last changed on 3 January by you: it has to ask."
    );
    await user.click(button("Show the earlier text"));
    expect(
      await within(rule).findByText(
        /^Changed on 3 January at \d\d:\d\d by you: it has to ask\.$/
      )
    ).toBeVisible();
    const before = within(rule).getByText(/^Until 3 January at \d\d:\d\d$/);
    expect(before.parentElement).toHaveTextContent("It tells the operator.");
    const since = within(rule).getByText(/^From 3 January at \d\d:\d\d on$/);
    expect(since.parentElement).toHaveTextContent("It asks the operator.");

    await user.click(button("Show one change further back"));
    expect(
      await within(rule).findByText(
        /^Changed on 2 January at .* by an agent: shorter\.$/
      )
    ).toBeVisible();
    await user.click(part("older"));
    expect(
      await within(rule).findByText("There is no earlier text of this rule.")
    ).toBeVisible();
  });

  it("is not shown twice when the rule was only deleted and restored", async () => {
    coord.rules.edit(TWICE_ID, {
      status: "retired",
      bounds: "Changed 2027-01-02 by an agent: too long",
    });
    coord.rules.edit(TWICE_ID, {
      status: "active",
      bounds: "Changed 2027-01-03 by the operator: restored",
    });
    const user = await visit(`?rule=${TWICE_ID}`);
    const rule = opened(TWICE_ID);
    expect(rule).toHaveTextContent("Restored on 3 January by you.");
    await user.click(part("history"));
    expect(
      await within(rule).findByText(
        /^Restored on 3 January at \d\d:\d\d by you\. Until then it was deleted\. Its text did not change\.$/
      )
    ).toBeVisible();
    expect(rule).not.toHaveTextContent(/Until 3 January/);
    expect(maybe("put-back")).toBeNull();
  });

  it("goes back to the day on which an agent suggested the rule", async () => {
    await routes.createPromptDocumentClause(
      "policy",
      "overlord-rules",
      clause("it-was-suggested", {
        status: "proposed",
        bounds: "Changed 2027-01-02 by an agent: it happened twice",
      }),
      undefined
    );
    coord.rules.edit("it-was-suggested", {
      status: "active",
      bounds: "Changed 2027-01-03 by the operator: no reason given",
    });
    const user = await visit("?rule=it-was-suggested");
    const rule = opened("it-was-suggested");
    await user.click(part("history"));
    expect(
      await within(rule).findByText(
        /^Put in force on 3 January at .* by you\. Until then it was only a suggestion\./
      )
    ).toBeVisible();
    await user.click(part("older"));
    expect(
      await within(rule).findByText(
        /^Suggested on 2 January at .* by an agent: it happened twice\.$/
      )
    ).toBeVisible();
  });

  it("can be asked for again when it could not be read", async () => {
    coord.rules.edit(TWICE_ID, {
      action: "It stops.",
      bounds: "Changed 2027-01-02 by an agent: shorter",
    });
    const user = await visit(`?rule=${TWICE_ID}`);
    coord.rules.failOnce("versions", httpError(503));
    await user.click(part("history"));
    expect(
      await screen.findByText("The earlier text could not be read.")
    ).toBeVisible();
    await user.click(part("history-again"));
    await waitFor(() =>
      expect(opened(TWICE_ID)).toHaveTextContent(
        "It writes no third message and tells the operator."
      )
    );
  });
});

describe("the version that the address names", () => {
  it("is shown beside the rule as it reads now", async () => {
    coord.rules.edit(TWICE_ID, {
      trigger: "It writes at most once about the same thing",
    });
    await visit(`?rule=${TWICE_ID}&version=1`);
    const heading = await within(opened(TWICE_ID)).findByRole("heading", {
      name: /^How it read on 1 January at \d\d:\d\d$/,
    });
    expect(heading.parentElement).toHaveTextContent(
      /On 1 January at \d\d:\d\dIt writes at most twice about the same thingNowIt writes at most once about the same thing/
    );
  });

  it("is shown also when the rule was deleted since", async () => {
    coord.rules.edit(TWICE_ID, { action: "It stops." });
    coord.rules.edit(TWICE_ID, { status: "retired" });
    await visit(`?rule=${TWICE_ID}&version=1`);
    const rule = opened(TWICE_ID);
    const heading = await within(rule).findByRole("heading", {
      name: /^How it read on 1 January/,
    });
    expect(heading.parentElement).toHaveTextContent(
      "It writes no third message and tells the operator."
    );
    expect(rule).toHaveTextContent("It stops.");
    expect(part("restore")).toBeVisible();
  });

  it("is shown also when the rule was removed since", async () => {
    coord.rules.remove(TWICE_ID);
    await visit(`?rule=${TWICE_ID}&version=1`);
    const gone = screen.getByRole("group", {
      name: "The rule that this address names is not here any more.",
    });
    const heading = await within(gone).findByRole("heading", {
      name: /^How it read on 1 January/,
    });
    expect(heading.parentElement).toHaveTextContent(
      "It writes at most twice about the same thingWhenA session stopped again after a message."
    );
  });

  it("is not shown when the rule read the same then", async () => {
    coord.rules.edit("nothing", {});
    await visit(`?rule=${TWICE_ID}&version=1`);
    expect(
      await screen.findByText(
        /^On 1 January at \d\d:\d\d it already read like this\.$/
      )
    ).toBeVisible();
  });

  it("says so when that version did not have the rule", async () => {
    await routes.createPromptDocumentClause(
      "policy",
      "overlord-rules",
      clause("new-since"),
      undefined
    );
    await visit("?rule=new-since&version=1");
    expect(
      await screen.findByText(/^On 1 January at \d\d:\d\d it was not there\.$/)
    ).toBeVisible();
  });

  it("can be asked for again when it could not be read", async () => {
    coord.rules.edit(TWICE_ID, { action: "It stops." });
    coord.rules.failOnce("version", httpError(503));
    const user = await visit(`?rule=${TWICE_ID}&version=1`);
    expect(
      await screen.findByText("How it read then could not be read.")
    ).toBeVisible();
    await user.click(part("version-again"));
    expect(
      await screen.findByRole("heading", { name: /^How it read on 1 January/ })
    ).toBeVisible();
  });

  it("goes from the address with the rule that it belongs to", async () => {
    const user = await visit(`?rule=${TWICE_ID}&version=1`);
    await user.click(part("heading-verdicts"));
    await user.click(row(PROOF_ID));
    expect(address()).toBe(`?heading=verdicts&rule=${PROOF_ID}`);
  });
});

describe("a rule that is gone", () => {
  it("is not taken for another one: the page says so and shows the lists", async () => {
    await visit("?rule=long-gone");
    expect(
      screen.getByText("The rule that this address names is not here any more.")
    ).toBeVisible();
    expect(part("heading-verdicts")).toHaveAttribute("aria-current", "true");
  });
});

describe("a rule that is stored as one block of text", () => {
  const block = (id: string, status: "active" | "proposed" | "retired") => {
    const text = compile("", [
      clause(id, {
        status,
        action: "It reads the session first.",
        bounds: "Asked 2027-01-03: Read it twice.",
      }),
    ]);
    return clause(id, { body: text.slice(text.indexOf("## clause:")) });
  };

  it.each(["active", "proposed", "retired"] as const)(
    "can only be read while it is %s",
    async (status) => {
      coord.rules.serve(INTRODUCTION, [
        block("one-block", status),
        ONCE,
        TWICE,
      ]);
      await visit("?rule=one-block");
      const rule = opened("one-block");
      expect(rule).toHaveTextContent(
        /It reads the session first\..*This rule is stored as one block of text, so it can only be read here\./
      );
      expect(within(rule).queryAllByRole("button")).toEqual([]);
    }
  );

  it("still shows the change that you asked for", async () => {
    coord.rules.serve(INTRODUCTION, [block("one-block", "active")]);
    await visit("?rule=one-block");
    expect(part("request")).toHaveTextContent("“Read it twice.”");
    expect(maybe("withdraw")).toBeNull();
  });
});
