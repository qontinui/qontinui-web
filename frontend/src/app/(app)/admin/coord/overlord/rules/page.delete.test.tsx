/** /admin/coord/overlord/rules: a rule is deleted, and comes back. */

import { screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  address,
  button,
  FOUR_ANSWERS,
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
  RESTART_LEFT,
  TWICE,
} from "../_rules/__fixtures__/documents";
import { httpError } from "../_rules/__fixtures__/fakeCoord";
import { takeOver } from "../_rules/_lib/suggestions";
import { coord } from "../_shared/__fixtures__/twoDocuments";

beforeEach(setUp);
afterEach(tearDown);

const ONCE_ID = ONCE.clause_id;
const PROOF_ID = PROOF.clause_id;
const TWICE_ID = TWICE.clause_id;
const WHY = "Why do you delete it? (optional)";

async function askToDelete(id: string) {
  const user = await visit(`?rule=${id}`);
  await user.click(part("delete"));
  return user;
}

describe("“Delete”", () => {
  it("says from when on it counts and what holds as before, and deletes with your reason", async () => {
    const user = await askToDelete(PROOF_ID);
    const question = part("delete-form");
    expect(question).toHaveFocus();
    expect(question).toHaveTextContent(
      "Delete this rule?" +
        "From the next run on it counts no more. You can restore it." +
        "Your comments on such cases count as before:Only a restart was left" +
        "These limits hold as before:A session with work left is never closed." +
        "What the runner checks stays as it is. Where no rule fits, the run decides by its own judgement."
    );
    expect(coord.rules.sent()).toEqual([]);

    await user.type(screen.getByLabelText(WHY), "the runner does it");
    await user.click(part("delete-confirm"));
    await waitFor(() =>
      expect(linesUnder("When is a session finished?")).toEqual([
        "A session is finished only when every item has proof deleted on 4 January",
      ])
    );
    expect(coord.rules.sent()).toEqual([
      expect.objectContaining({ id: PROOF_ID, status: "retired" }),
    ]);
    expect(opened(PROOF_ID)).toHaveTextContent(
      "Deleted on 4 January by you: the runner does it."
    );
    expect(opened(PROOF_ID)).toHaveTextContent(
      "Deleted. No run follows it from now on. You can restore it."
    );
    expect(part("restore")).toBeVisible();
  });

  it("promises no more than it knows when nothing else speaks of such cases", async () => {
    coord.rules.serve(INTRODUCTION, [FOUR_ANSWERS]);
    coord.comments.serve("The comments.", [
      { ...RESTART_LEFT, status: "retired" },
      // Without your words it only illustrates the rule.
      { ...RESTART_LEFT, clause_id: "only-an-example", bounds: "" },
    ]);
    await askToDelete(FOUR_ANSWERS.clause_id);
    expect(part("delete-form")).toHaveTextContent(
      "You can restore it.Where no rule fits, the run decides by its own judgement.Why do you delete it?"
    );
  });

  it("does not take unread comments for none", async () => {
    coord.comments.failOnce("read", httpError(503));
    await askToDelete(PROOF_ID);
    expect(part("delete-form")).toHaveTextContent(
      "Your comments could not be read, so it is not known which of them are on such cases."
    );
  });

  it("names rules with similar words, and does not say that they decide then", async () => {
    coord.rules.serve(INTRODUCTION, [
      TWICE,
      { ...TWICE, clause_id: "the-same-again" },
    ]);
    const user = await askToDelete(TWICE_ID);
    expect(part("delete-form")).toHaveTextContent(
      "Rules with similar words:It writes at most twice about the same thing"
    );
    expect(part("delete-form")).not.toHaveTextContent(/these rules decide/i);
    await user.click(part("delete-cancel"));
    expect(maybe("delete-form")).toBeNull();
    expect(coord.rules.sent()).toEqual([]);
  });

  it("does not say that nothing was deleted when only the answer was lost", async () => {
    const user = await askToDelete(TWICE_ID);
    loseTheAnswer("update");
    await user.click(part("delete-confirm"));
    expect(await screen.findByText(/^It may have been saved\./)).toBeVisible();
    await user.click(part("delete-confirm"));
    expect(await screen.findByText(/^Deleted\. No run follows/)).toBeVisible();
    expect(coord.rules.sent()).toHaveLength(1);
  });
});

describe("“Restore”", () => {
  const deleted = (why: string, more = {}) => ({
    ...TWICE,
    status: "retired" as const,
    bounds: `Changed 2027-01-02 by the operator: ${why}`,
    ...more,
  });

  it("puts a rule back in force from “Deleted”, and shows it in its place", async () => {
    coord.rules.serve(INTRODUCTION, [FOUR_ANSWERS, deleted("too long")]);
    const user = await visit("?heading=deleted");
    await user.click(row(TWICE_ID));
    expect(opened(TWICE_ID)).toHaveTextContent(
      "Deleted on 2 January by you: too long."
    );
    expect(button("Restore")).toHaveAttribute(
      "title",
      "Puts the rule back in force. The next run reads it."
    );
    await user.click(part("restore"));
    await waitFor(() => expect(linesUnder("Not sorted yet")).toHaveLength(1));
    expect(opened(TWICE_ID)).toHaveTextContent(
      "In force. The next run reads it."
    );
    expect(opened(TWICE_ID)).toHaveTextContent("Restored on 4 January by you.");
    expect(address()).toBe(`?heading=other&rule=${TWICE_ID}`);
  });

  it("does so also when its reason begins like a rejection", async () => {
    coord.rules.serve(INTRODUCTION, [deleted("rejected: too long")]);
    const user = await visit(`?rule=${TWICE_ID}`);
    expect(opened(TWICE_ID)).toHaveTextContent(
      "Deleted on 2 January by you: rejected: too long."
    );
    await user.click(part("restore"));
    await waitFor(() =>
      expect(coord.rules.sent()).toMatchObject([{ status: "active" }])
    );
  });

  it("says no more that it is deleted as soon as you press it", async () => {
    const user = await askToDelete(TWICE_ID);
    await user.click(part("delete-confirm"));
    await screen.findByText(/^Deleted\. No run follows it/);
    const release = coord.rules.hold("update");
    await user.click(part("restore"));
    expect(screen.queryByText(/^Deleted\. No run follows it/)).toBeNull();
    release();
    await waitFor(() =>
      expect(opened(TWICE_ID)).toHaveTextContent("In force. The next run")
    );
  });

  it("makes a suggestion of what would contradict the rule in force", async () => {
    coord.rules.serve(INTRODUCTION, [
      TWICE,
      { ...ONCE, status: "retired", bounds: "Changed 2027-01-02 by me: old" },
    ]);
    const user = await visit(`?rule=${ONCE_ID}`);
    expect(part("restore")).toHaveAttribute(
      "title",
      "Brings it back as a suggestion. No run follows it until you say yes."
    );
    await user.click(part("restore"));
    await waitFor(() => expect(part("accept")).toBeVisible());
    expect(opened(ONCE_ID)).toHaveTextContent(
      "It is a suggestion now. No run follows it."
    );
  });

  it("offers a suggestion again that went into a rule, and says into which", async () => {
    coord.rules.serve(INTRODUCTION, [
      TWICE,
      {
        ...ONCE,
        status: "retired",
        bounds: `Changed 2027-01-02 by the operator: ${takeOver(TWICE_ID)}`,
      },
    ]);
    const user = await visit("?heading=deleted");
    expect(row(ONCE_ID)).toHaveTextContent(
      "used on 2 January in “It writes at most twice about the same thing”"
    );
    await user.click(row(ONCE_ID));
    const entry = opened(ONCE_ID);
    expect(entry).toHaveTextContent(
      "Taken over into a rule on 2 January by you."
    );
    expect(button("Suggest it again")).toBeVisible();
    await user.click(
      within(entry).getByRole("button", {
        name: "It writes at most twice about the same thing",
      })
    );
    expect(opened(TWICE_ID)).toBeVisible();
  });

  it("says why it did not come back", async () => {
    coord.rules.serve(INTRODUCTION, [deleted("too long")]);
    const user = await visit(`?rule=${TWICE_ID}`);
    coord.rules.failOnce("update", httpError(403));
    await user.click(part("restore"));
    expect(
      await screen.findByText(/^Nothing was saved: only an administrator/)
    ).toBeVisible();
    expect(part("restore")).toBeEnabled();
  });
});
