/**
 * /admin/coord/overlord/rules: what changed since your last visit, and the cases
 * for which no rule was there.
 */

import { screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  address,
  field,
  headings,
  maybe,
  noRuleFor,
  opened,
  part,
  readAgain,
  serveActivity,
  setUp,
  setWidth,
  tearDown,
  TITLE,
  visit,
  wasHere,
  write,
} from "./__fixtures__/rulesPage";
import { fetchOverlordActivity } from "@/lib/api/operations/overlordActivity";
import { minutesAgo, sessionId } from "../__fixtures__/activity";
import {
  clause,
  PROOF,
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
const state = () => part("state");
const changed = () =>
  screen.findByRole("region", { name: "Changed since 13:05" });
/** An hour ago you were here; five minutes ago somebody changed a rule. */
function changedSince(
  id: string,
  fields: Parameters<typeof coord.rules.edit>[1]
) {
  wasHere(60);
  coord.rules.edit(id, fields, { at: minutesAgo(5) });
}

describe("what changed since your last visit", () => {
  it("shows a changed rule under its title, the old text beside the new one", async () => {
    changedSince(TWICE_ID, {
      action: "It stops.",
      bounds: "Changed 2027-01-04 by an agent: too long",
    });
    const user = await visit("?heading=changed");
    const list = await changed();
    expect(
      await within(list).findByRole("heading", {
        name: "It writes at most twice about the same thing",
      })
    ).toBeVisible();
    expect(list).toHaveTextContent(
      "Changed on 4 January at 14:00 by an agent: too long."
    );
    expect(list).toHaveTextContent(
      "Then changedBeforeIt writes no third message and tells the operator.NowIt stops."
    );
    // The title stands above it already.
    expect(list).not.toHaveTextContent("In one sentence");
    await user.click(part(`changed-open-${TWICE_ID}`));
    expect(address()).toBe(`?heading=other&rule=${TWICE_ID}`);
  });

  it("shows what a deleted rule said, under its title", async () => {
    changedSince(TWICE_ID, {
      status: "retired",
      bounds: "Changed 2027-01-04 by an agent: too long",
    });
    await visit("?heading=changed");
    const list = await changed();
    expect(
      await within(list).findByRole("heading", {
        name: "It writes at most twice about the same thing",
      })
    ).toBeVisible();
    expect(list).toHaveTextContent(
      "Deleted on 4 January at 14:00 by an agent: too long.WhenA session stopped again after a message.ThenIt writes no third message"
    );
    expect(part(`changed-restore-${TWICE_ID}`)).toBeVisible();
    expect(maybe(`changed-put-back-${TWICE_ID}`)).toBeNull();
  });

  it("brings a deleted rule back, and shows it in its place", async () => {
    changedSince(TWICE_ID, { status: "retired" });
    const user = await visit("?heading=changed");
    await user.click(
      await screen.findByTestId(`overlord-rules-changed-restore-${TWICE_ID}`)
    );
    await waitFor(() =>
      expect(opened(TWICE_ID)).toHaveTextContent(
        "In force. The next run reads it."
      )
    );
    expect(address()).toBe(`?heading=other&rule=${TWICE_ID}`);
  });

  it("says in the list why one could not be taken back", async () => {
    changedSince(TWICE_ID, { status: "retired" });
    const user = await visit("?heading=changed");
    coord.rules.failOnce("update", httpError(403));
    await user.click(
      await screen.findByTestId(`overlord-rules-changed-restore-${TWICE_ID}`)
    );
    expect(
      await within(await changed()).findByText(
        /^Nothing was saved: only an administrator/
      )
    ).toBeVisible();
  });

  it("has nothing to compare with on your first visit", async () => {
    await visit("?heading=changed");
    expect(
      screen.getByText(
        "This is your first visit. From the next one on, what changed in between stands here."
      )
    ).toBeVisible();
  });

  it("does not say that nothing changed while it still looks", async () => {
    wasHere(60);
    const release = coord.rules.hold("versions");
    await visit("?heading=changed");
    expect(await screen.findByText("Looking for what changed…")).toBeVisible();
    expect(screen.queryByText("No rule changed.")).toBeNull();
    release();
    expect(await screen.findByText("No rule changed.")).toBeVisible();
  });

  it("can be asked for again when it could not be read", async () => {
    wasHere(60);
    coord.rules.failOnce("versions", httpError(503));
    const user = await visit("?heading=changed");
    expect(
      await screen.findByText("What changed could not be read.")
    ).toBeVisible();
    expect(state()).toHaveTextContent("What changed since 13:05 is not known.");
    expect(state()).toHaveAttribute("data-health-level", "amber");
    await user.click(part("changes-again"));
    await waitFor(() =>
      expect(state()).toHaveTextContent("No rule changed since 13:05.")
    );
  });

  it("is asked for again with the rules when it could not be read", async () => {
    wasHere(60);
    coord.rules.failOnce("versions", httpError(503));
    const user = await visit();
    await waitFor(() =>
      expect(state()).toHaveTextContent(
        "What changed since 13:05 is not known."
      )
    );
    await readAgain(user);
    await waitFor(() =>
      expect(state()).toHaveTextContent("No rule changed since 13:05.")
    );
  });

  it("goes back no further than the day on which the rules were written down", async () => {
    wasHere(30 * 24 * 60);
    await routes.createPromptDocumentClause(
      "policy",
      "overlord-rules",
      clause("new", {
        trigger: "A new rule",
        bounds: "Changed 2027-01-02 by an agent: it happened twice",
      }),
      undefined
    );
    await visit("?heading=changed");
    const since = "since the rules were written down on 1 January";
    expect(
      await screen.findByRole("region", { name: `Changed ${since}` })
    ).toHaveTextContent(/A new rule/);
    expect(state()).toHaveTextContent(`1 rule changed ${since}, by an agent.`);
  });

  it("offers the earlier text with its time, and writes it again", async () => {
    changedSince(TWICE_ID, { action: "It stops." });
    const user = await visit("?heading=changed");
    const back = await screen.findByTestId(
      `overlord-rules-changed-put-back-${TWICE_ID}`
    );
    expect(back).toHaveTextContent(
      /^Put back the text that stood until 4 January at 14:00$/
    );
    await user.click(back);
    await waitFor(() =>
      expect(opened(TWICE_ID)).toHaveTextContent(
        "Last changed on 4 January by you: put back the text that stood until 4 January at 14:00."
      )
    );
    expect(coord.rules.sent()).toMatchObject([{ action: TWICE.action }]);
  });

  it("offers no earlier text of a rule that only a program carries out", async () => {
    changedSince(TAB_ID, { action: "It closes after five minutes." });
    await visit("?heading=changed");
    expect(
      await screen.findByTestId(`overlord-rules-changed-open-${TAB_ID}`)
    ).toBeVisible();
    expect(maybe(`changed-put-back-${TAB_ID}`)).toBeNull();
  });

  it("does not take the place of what you wrote for the rule", async () => {
    changedSince(TWICE_ID, { action: "It stops." });
    const user = await visit(`?rule=${TWICE_ID}`);
    await user.click(part("edit"));
    await write(user, "Then", "It waits.");
    await user.click(part("heading-changed"));
    await user.click(part(`changed-put-back-${TWICE_ID}`));
    expect(field("Then")).toHaveValue("It waits.");
    expect(part("form")).toHaveTextContent(
      "This is what you began before. Save it or drop it first."
    );
    expect(coord.rules.sent()).toEqual([]);
  });

  it("says once what became of a rule that is also open below it", async () => {
    setWidth(360);
    changedSince(TWICE_ID, { action: "It asks." });
    const user = await visit("?heading=changed");
    await user.click(
      await screen.findByTestId(`overlord-rules-changed-open-${TWICE_ID}`)
    );
    await user.click(part("edit"));
    await write(user, "Then", "It stops.");
    await user.click(part("save"));
    await waitFor(() =>
      expect(screen.getAllByText(/^Saved\./)).toHaveLength(1)
    );
  });
});

describe("the cases without a rule", () => {
  const BRANCH = noRuleFor("the-case", "Two sessions own one branch.");

  it("are listed with their sessions and their times", async () => {
    serveActivity({ no_rule: [BRANCH] });
    await visit("?heading=no-rule");
    const list = screen.getByRole("region", { name: "Cases without a rule" });
    await waitFor(() =>
      expect(list).toHaveTextContent(
        "No rule fitted these cases, so a run decided them by its own judgement.Two sessions own one branch.Clean the disks, 12:35"
      )
    );
    expect(
      within(list).getByRole("link", { name: "Clean the disks" })
    ).toHaveAttribute("href", `/sessions/${sessionId(7)}`);
  });

  it("go from the list with the rule that you write for them, whatever it says", async () => {
    serveActivity({
      no_rule: [BRANCH, noRuleFor("another", "A session waits for nobody.")],
    });
    const user = await visit("?heading=no-rule");
    await user.click(
      await screen.findByTestId("overlord-rules-write-the-case")
    );
    expect(field("When")).toHaveValue("Two sessions own one branch.");
    await write(user, "When", "Two sessions work on the same branch.");
    await user.type(field(TITLE), "The older session keeps the branch");
    await user.click(part("save"));
    await waitFor(() =>
      expect(opened("the-older-session-keeps-the-branch")).toBeVisible()
    );
    expect(coord.rules.sent()).toMatchObject([
      { links: expect.arrayContaining(["decision the-case"]) },
    ]);
    expect(headings()).toContain("Cases without a rule1");
    await user.click(part("heading-no-rule"));
    expect(maybe("write-the-case")).toBeNull();
    expect(part("write-another")).toBeVisible();
  });

  it("do not take the place of a new rule that you began to write", async () => {
    serveActivity({ no_rule: [BRANCH] });
    const user = await visit("?heading=no-rule&add=new");
    await user.type(field(TITLE), "It asks first");
    await user.click(
      await screen.findByTestId("overlord-rules-write-the-case")
    );
    expect(field(TITLE)).toHaveValue("It asks first");
    expect(field("When")).toHaveValue("");
    expect(
      screen.getByText(/^This is what you began before\. Save it or drop it/)
    ).toBeVisible();
  });

  it("are not taken for none when they could not be read", async () => {
    vi.mocked(fetchOverlordActivity).mockRejectedValue(httpError(503));
    await visit("?heading=no-rule");
    expect(
      await screen.findByText("The cases without a rule could not be read.")
    ).toBeVisible();
  });
});

describe("a rule that a program also checks", () => {
  it("is put back without a question when only you changed it since, on a page", async () => {
    wasHere(60);
    coord.rules.edit(
      PROOF_ID,
      { action: "It checks each item twice." },
      { at: minutesAgo(5), by: "operator:one" }
    );
    const user = await visit("?heading=changed");
    await user.click(
      await screen.findByTestId(`overlord-rules-changed-put-back-${PROOF_ID}`)
    );
    await waitFor(() =>
      expect(opened(PROOF_ID)).toHaveTextContent(
        /Saved\. The next run reads it/
      )
    );
    expect(coord.rules.sent()).toMatchObject([{ action: PROOF.action }]);
  });

  it("is put back with the question when an agent changed it since", async () => {
    setWidth(360);
    changedSince(PROOF_ID, { action: "It trusts the session." });
    const user = await visit("?heading=changed");
    await user.click(
      await screen.findByTestId(`overlord-rules-changed-put-back-${PROOF_ID}`)
    );
    expect(field("Then")).toHaveValue(PROOF.action);
    expect(coord.rules.sent()).toEqual([]);
    await user.click(part("save"));
    await user.click(part("stricter"));
    await waitFor(() =>
      expect(opened(PROOF_ID)).toHaveTextContent(
        /Saved\. The next run reads it/
      )
    );
  });
});
