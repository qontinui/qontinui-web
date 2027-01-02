/**
 * /admin/coord/overlord/training: what an opened comment says, where it leads, and
 * what the page knows about it beside its text.
 */

import { screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  maybe,
  opened,
  part,
  records,
  row,
  serveActivity,
  serveComments,
  setUp,
  tearDown,
  visit,
} from "./__fixtures__/trainingPage";
import {
  decisionId,
  minutesAgo,
  ruleUse,
  sessionId,
} from "../__fixtures__/activity";
import { wireDecision, wirePage } from "../__fixtures__/record";
import {
  comment,
  DELETED,
  NO_WORDS,
  NOT_YOURS,
  RED_TESTS,
  RESTART,
} from "../_rules/__fixtures__/comments";
import { PROOF, TAB_CLOSES } from "../_rules/__fixtures__/documents";
import { httpError } from "../_rules/__fixtures__/fakeCoord";
import type { Entry } from "../_rules/_lib/ruleModel";
import type { Clause } from "../../prompt-documents/types";
import { coord } from "../_shared/__fixtures__/twoDocuments";

beforeEach(setUp);
afterEach(tearDown);

const open = (of: Pick<Entry, "id">) => visit(`?comment=${of.id}`);
const link = (name: string | RegExp) => screen.getByRole("link", { name });

describe("a comment that waits for your yes or no", () => {
  it("asks whether it is right, says where it comes from, and what each answer does", async () => {
    await visit();
    expect(
      within(opened(NOT_YOURS)).getByRole("region", { name: "Is this right?" })
    ).toHaveTextContent(
      "“no pushes on Fridays”An agent noted these words as yours on 1 January, and nothing shows that they are. " +
        "No run follows it until you say yes."
    );
    expect(part("yes")).toHaveTextContent("Yes, judge like this");
    expect(part("no")).toHaveTextContent("No, forget it");
    expect(part("does")).toHaveTextContent(
      "“Yes” puts it in force: from the next run on, every run is told to judge like this." +
        "“No” deletes it. The text stays under “Deleted”, and you can restore it."
    );
    expect(link("Open the agent’s note")).toHaveAttribute(
      "href",
      "/admin/coord/findings?id=1b2c3d4e-0000-4000-8000-000000000001"
    );
    expect(opened(NOT_YOURS)).not.toHaveTextContent("Your words");
    expect(maybe("edit")).toBeNull();
  });

  it("asks about the sentence itself when no words were noted, and says that a yes keeps it", async () => {
    const wordless = { ...NOT_YOURS.clause, bounds: "" };
    serveComments([{ ...NOT_YOURS, clause: wordless }]);
    await visit();
    expect(
      screen.getByRole("region", { name: "Is this right?" })
    ).toHaveTextContent(
      "Nothing is pushed on a FridayAn agent wrote this down on 1 January, and noted no words of yours."
    );
    expect(part("does")).toHaveTextContent(
      "“Yes” puts it in force, and keeps the sentence as your words of today:"
    );
  });
});

describe("an opened comment", () => {
  it("tells what happened, what is right, your words, and the rule it belongs to", async () => {
    await open(RESTART);
    const all = opened(RESTART);
    expect(all).toHaveTextContent("What happenedIt answered “work left”.");
    expect(all).toHaveTextContent(
      "What is rightThe right answer was “needs the operator”. Ask once."
    );
    expect(all).toHaveTextContent(
      "Your words“this one waits for me” (3 December)"
    );
    expect(all).toHaveTextContent("RulesIt belongs to this rule already:");
    expect(
      link("A session is finished only when every item has proof")
    ).toHaveAttribute(
      "href",
      "/admin/coord/overlord/rules?rule=finished-only-with-proof"
    );
    expect(all).toHaveTextContent("A comment counts more than a rule");
    expect(all).toHaveTextContent(
      "Last changeNot changed since it was written down."
    );
    expect(maybe("make-rule")).toBeNull();
  });

  it("leads to its session and to its decision", async () => {
    await open(RESTART);
    expect(link("Open session")).toHaveAttribute("href", "/sessions/one");
    expect(link("Open decision")).toHaveAttribute(
      "href",
      "/admin/coord/overlord?decision=two&session=one"
    );
  });

  it("offers to make a rule of it as long as it has none", async () => {
    await open(RED_TESTS);
    expect(part("make-rule")).toHaveAttribute(
      "href",
      "/admin/coord/overlord/rules?add=red-tests-are-work-left"
    );
    expect(opened(RED_TESTS)).not.toHaveTextContent("It belongs to");
  });

  it("says once what counts when nothing shows that you said it", async () => {
    await open(NO_WORDS);
    expect(opened(NO_WORDS)).toHaveTextContent(
      "Your words were not kept. It only shows an example; a rule counts more."
    );
    expect(opened(NO_WORDS)).not.toHaveTextContent("counts more than a rule");
  });

  it("says which of two things counts when your words were kept", async () => {
    await open(RED_TESTS);
    expect(opened(RED_TESTS)).toHaveTextContent(
      "A comment counts more than a rule, but never against the fixed limits. Of two comments on the same thing the newer one counts."
    );
  });

  it("says how often runs used it, with the way to the last and to the wrong decisions", async () => {
    serveActivity({
      comments_used: {
        [RESTART.id]: ruleUse({
          wrong: 2,
          wrong_ones: [8, 9].map((n) => ({
            id: decisionId(n),
            session: sessionId(n),
          })),
        }),
      },
    });
    await open(RESTART);
    expect(opened(RESTART)).toHaveTextContent(
      "Used by runsUsed 3 times in the last 30 days: 1 finished, 2 kept open, 2 found wrong."
    );
    const at = (n: number) =>
      `/admin/coord/overlord?decision=${decisionId(n)}&session=${sessionId(n)}`;
    expect(link("Open the last one")).toHaveAttribute("href", at(5));
    expect(
      screen
        .getAllByRole("link", { name: /^decision / })
        .map((wrong) => wrong.getAttribute("href"))
    ).toEqual([at(8), at(9)]);
  });

  it.each([
    ["in force", RED_TESTS, ["edit", "delete"]],
    ["that asks whether it is right", NOT_YOURS, ["yes", "no", "does"]],
    ["that was deleted", DELETED, ["restore", "does"]],
  ])(
    "can only be read when the comments are stored as one text: one %s",
    async (_, of, parts) => {
      coord.comments.dropRows();
      await open(of);
      expect(opened(of)).toHaveTextContent(
        "This comment is stored as one block of text, so it can only be read here."
      );
      for (const one of parts) expect(maybe(one)).toBeNull();
    }
  );
});

describe("what the overlord had answered", () => {
  const ABOUT = comment("about-a-decision", "2027-01-04", {
    links: [
      "kind:finished",
      "operator 2027-01-04",
      `session ${sessionId(1)}`,
      `decision ${decisionId(4)}`,
    ],
  });
  const OTHER = { stop_class: "B", mapped_class: "B", verb: "ask" };

  it("is read from the records of its session, and is the decision that it names", async () => {
    serveComments([ABOUT]);
    records.mockResolvedValue(
      wirePage([wireDecision(2, OTHER), wireDecision(4)])
    );
    await open(ABOUT);
    expect(records).toHaveBeenCalledTimes(1);
    expect(opened(ABOUT)).toHaveTextContent(
      "What it had answered14:01: marked finishedBoth changes are in the product, and nothing else was open."
    );
    expect(opened(ABOUT)).not.toHaveTextContent("14:03");
  });

  it("is every look up to that day when it names only the session", async () => {
    const session = { ...ABOUT.clause, links: ABOUT.clause.links.slice(0, 3) };
    serveComments([{ ...ABOUT, clause: session }]);
    records.mockResolvedValue(
      wirePage([wireDecision(2, OTHER), wireDecision(4)])
    );
    await open(ABOUT);
    expect(opened(ABOUT)).toHaveTextContent(
      "What it had answeredThe comment names only the session: these are the looks at it up to that day.14:03:"
    );
    expect(opened(ABOUT)).toHaveTextContent("14:01: marked finished");
  });

  it("is not known when the record is not there any more", async () => {
    await open(RESTART);
    expect(opened(RESTART)).toHaveTextContent(
      "What it had answeredNot known: the records do not hold it."
    );
  });

  it("is not known when the comment names a decision without its session", async () => {
    const links = ABOUT.clause.links.filter((l) => !l.startsWith("session"));
    serveComments([{ ...ABOUT, clause: { ...ABOUT.clause, links } }]);
    await open(ABOUT);
    expect(opened(ABOUT)).toHaveTextContent(
      "What it had answeredNot known: the comment does not say which session it was."
    );
    expect(records).not.toHaveBeenCalled();
  });

  it("can be asked for again when the records cannot be read", async () => {
    serveComments([ABOUT]);
    records.mockRejectedValueOnce(httpError(502));
    const user = await open(ABOUT);
    expect(opened(ABOUT)).toHaveTextContent("The records could not be read.");
    records.mockResolvedValue(wirePage([wireDecision(4)]));
    await user.click(part("answered-again"));
    await waitFor(() =>
      expect(opened(ABOUT)).toHaveTextContent("14:01: marked finished")
    );
  });

  it("has no place where the comment is about no case", async () => {
    await open(NO_WORDS);
    expect(opened(NO_WORDS)).not.toHaveTextContent("What it had answered");
  });
});

describe("a comment and a rule that disagree", () => {
  /** Seven minutes ago the comment counted more than this rule. */
  const disagreesWith = ({ clause_id: rule }: Clause) =>
    serveActivity({
      overruled: [
        {
          decision: { id: decisionId(7), session: null },
          rule,
          comment: RESTART.id,
          at: minutesAgo(7),
        },
      ],
    });

  it("are both named, with the decision and what to do", async () => {
    disagreesWith(PROOF);
    await open(RESTART);
    expect(row(RESTART)).toHaveTextContent("disagrees with a rule");
    expect(part("disagrees")).toHaveTextContent(
      "It says something else than the rule “A session is finished only when every item has proof”, " +
        "and a comment counts more. So it was decided by this comment at 13:58. " +
        "Edit the rule, or delete the comment."
    );
    expect(link("decided by this comment at 13:58")).toHaveAttribute(
      "href",
      `/admin/coord/overlord?decision=${decisionId(7)}`
    );
  });

  it("do not ask you to edit a rule that only a program can change", async () => {
    disagreesWith(TAB_CLOSES);
    await open(RESTART);
    expect(part("disagrees")).toHaveTextContent(
      "Ask for a change of the rule, or delete the comment."
    );
  });

  it("disagree no longer once the rule was changed", async () => {
    disagreesWith(PROOF);
    const change = "Changed 2027-01-04 by the operator: as the comment says";
    coord.rules.edit(PROOF.clause_id, { bounds: `${PROOF.bounds}\n${change}` });
    await open(RESTART);
    await waitFor(() => expect(maybe("disagrees")).toBeNull());
    expect(row(RESTART)).not.toHaveTextContent("disagrees with a rule");
  });
});

describe("the last change", () => {
  it("is told with the text before it, and the change before that one", async () => {
    const changed = (day: number, why: string) =>
      [
        'The operator, 2027-01-02: "red is never done"',
        `Changed 2027-01-0${day} by the operator: ${why}`,
      ].join("\n");
    coord.comments.edit(RED_TESTS.id, {
      action: "Red tests come first.",
      bounds: changed(2, "shorter"),
    });
    coord.comments.edit(RED_TESTS.id, {
      action: "Red tests come first, always.",
      bounds: changed(3, "to be clear"),
    });
    const user = await open(RED_TESTS);
    const all = opened(RED_TESTS);
    expect(all).toHaveTextContent(
      "Last changed on 3 January by you: to be clear."
    );
    await user.click(part("history"));
    await waitFor(() =>
      expect(all).toHaveTextContent(/Changed on 3 January at .* to be clear\./)
    );
    expect(all).toHaveTextContent(
      /What is right changedUntil 3 January at [\d:]+Red tests come first\.From 3 January at [\d:]+ onRed tests come first, always\./
    );
    await user.click(part("older"));
    await waitFor(() =>
      expect(all).toHaveTextContent("The right answer was “work left”.")
    );
    expect(all).toHaveTextContent(/Changed on 2 January at .* shorter\./);
  });

  it("says when it left the text as it was", async () => {
    const note = "Changed 2027-01-02 by an agent: a rule says it";
    coord.comments.edit(RED_TESTS.id, {
      status: "retired",
      bounds: `${RED_TESTS.clause.bounds}\n${note}`,
    });
    const user = await open(RED_TESTS);
    await user.click(part("history"));
    await waitFor(() =>
      expect(opened(RED_TESTS)).toHaveTextContent(
        /Deleted on 2 January at [\d:]+ by an agent: a rule says it\. Its text did not change\.Show one change further back/
      )
    );
  });

  it("can be asked for again when the earlier text cannot be read", async () => {
    const user = await open(DELETED);
    coord.comments.failOnce("versions", httpError(502));
    await user.click(part("history"));
    expect(
      await screen.findByText("The earlier text could not be read.")
    ).toBeVisible();
    await user.click(part("history-again"));
    expect(
      await screen.findByText("There is no earlier text of this comment.")
    ).toBeVisible();
  });

  it("has nothing to show where the comment never changed", async () => {
    await open(RED_TESTS);
    expect(maybe("history")).toBeNull();
  });
});
