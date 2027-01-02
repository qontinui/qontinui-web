/**
 * /admin/coord/overlord/rules with two administrators: somebody else changes,
 * deletes or removes what you are busy with. Nothing that you wrote is lost, and
 * nothing of theirs is written over without your word.
 */

import { screen, waitFor, within } from "@testing-library/react";
import type { UserEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  address,
  button,
  edit,
  field,
  INTRODUCTION,
  maybe,
  opened,
  part,
  readAgain,
  row,
  SAVED,
  setUp,
  spawned,
  tearDown,
  TITLE,
  visit,
  wasHere,
  write,
} from "./__fixtures__/rulesPage";
import { minutesAgo } from "../__fixtures__/activity";
import {
  ONCE,
  PROOF,
  TAB_CLOSES,
  TWICE,
} from "../_rules/__fixtures__/documents";
import { asksBeforeYouLeave } from "../_shared/__fixtures__/navigation";
import { coord } from "../_shared/__fixtures__/twoDocuments";

beforeEach(setUp);
afterEach(tearDown);

const ONCE_ID = ONCE.clause_id;
const PROOF_ID = PROOF.clause_id;
const TAB_ID = TAB_CLOSES.clause_id;
const TWICE_ID = TWICE.clause_id;
const GONE = "The rule that this address names is not here any more.";
const WANTED = "What should it do instead?";
const WHY_DELETE = "Why do you delete it? (optional)";

/** You are writing another "Then" for a rule. */
async function editing(id = TWICE_ID) {
  const user = await edit(id);
  await write(user, "Then", "It stops.");
  return user;
}

/** Saves, and waits for the two texts. */
async function collide(user: UserEvent) {
  await user.click(part("save"));
  const both = await screen.findByTestId("overlord-rules-conflict");
  expect(coord.rules.sent()).toEqual([]);
  return both;
}

const byAgent = (why: string) => `Changed 2027-01-04 by an agent: ${why}`;

describe("somebody changed the rule while you wrote", () => {
  it("shows both texts, and saves yours only when you press “Save” again", async () => {
    const user = await editing();
    coord.rules.edit(TWICE_ID, {
      action: "It asks the operator.",
      bounds: byAgent("it has to ask"),
    });
    const both = await collide(user);
    expect(both).toHaveTextContent(
      "Changed on 4 January by an agent: it has to ask."
    );
    expect(both).toHaveTextContent(
      "Then changedAs it reads nowIt asks the operator.What you wroteIt stops."
    );

    await user.click(button("Go on with mine"));
    expect(coord.rules.sent()).toEqual([]);
    expect(field("Then")).toHaveValue("It stops.");
    expect(asksBeforeYouLeave()).toBe(true);
    await user.click(part("save"));
    await waitFor(() => expect(opened(TWICE_ID)).toHaveTextContent(SAVED));
    expect(coord.rules.sent()).toMatchObject([{ action: "It stops." }]);
  });

  it("drops yours when you keep theirs", async () => {
    const user = await editing();
    coord.rules.edit(TWICE_ID, { action: "It asks the operator." });
    await collide(user);
    await user.click(button("Keep theirs"));
    expect(maybe("conflict")).toBeNull();
    expect(maybe("form")).toBeNull();
    expect(opened(TWICE_ID)).toHaveTextContent("It asks the operator.");
    expect(asksBeforeYouLeave()).toBe(false);
    expect(coord.rules.sent()).toEqual([]);
  });

  it("leaves as it is what only the other person changed", async () => {
    const user = await edit(TWICE_ID);
    await write(user, "Why", "Mine.");
    coord.rules.edit(TWICE_ID, { action: "It asks the operator." });
    const both = await collide(user);
    expect(both).toHaveTextContent(
      "Then changedWhen you began to writeIt writes no third message and tells the operator.As it reads nowIt asks the operator."
    );
    await user.click(part("use-mine"));
    expect(field("Then")).toHaveValue("It asks the operator.");
    expect(field("Why")).toHaveValue("Mine.");
    await user.click(part("save"));
    await waitFor(() => expect(opened(TWICE_ID)).toHaveTextContent(SAVED));
    expect(coord.rules.sent()).toEqual([
      { id: TWICE_ID, bounds: expect.stringContaining("Why: Mine.") },
    ]);
  });

  it("asks once more when they change it again before you save", async () => {
    const user = await editing();
    coord.rules.edit(TWICE_ID, { action: "It asks the operator." });
    await collide(user);
    await user.click(part("use-mine"));
    coord.rules.edit(TWICE_ID, { action: "It asks another session." });
    expect(await collide(user)).toHaveTextContent("It asks another session.");
  });

  it("does not ask when both of you wrote the same", async () => {
    const user = await editing();
    coord.rules.edit(TWICE_ID, {
      action: "It stops.",
      bounds: `${TWICE.bounds}\nChanged 2027-01-04 by the operator: no reason given`,
    });
    await user.click(part("save"));
    await waitFor(() => expect(opened(TWICE_ID)).toHaveTextContent(SAVED));
    expect(coord.rules.sent()).toEqual([]);
  });
});

describe("somebody changed who carries the rule out", () => {
  it("asks whether yours allows more when a program checks the rule now", async () => {
    const user = await editing();
    coord.rules.edit(TWICE_ID, {
      action: "It asks the operator.",
      links: [...TWICE.links, "enforced-by:runner", "change-by:tighter-only"],
    });
    expect(await collide(user)).toHaveTextContent(
      "Carried out by changedWhen you began to writeevery runAs it reads nowevery run, and checked by the runner"
    );
    await user.click(part("use-mine"));
    await user.click(part("save"));
    expect(coord.rules.sent()).toEqual([]);
    await user.click(part("stricter"));
    await waitFor(() => expect(opened(TWICE_ID)).toHaveTextContent(SAVED));
  });

  it("does not ask when you changed only “Why” and their stricter text stays", async () => {
    const user = await edit(PROOF_ID);
    await write(user, "Why", "Mine.");
    coord.rules.edit(PROOF_ID, { action: "It checks each item twice." });
    await collide(user);
    await user.click(part("use-mine"));
    expect(field("Then")).toHaveValue("It checks each item twice.");
    await user.click(part("save"));
    await waitFor(() => expect(opened(PROOF_ID)).toHaveTextContent(SAVED));
    expect(coord.rules.sent()).toMatchObject([
      { bounds: expect.stringContaining("Why: Mine.") },
    ]);
  });

  it("shows what they changed also after you answered the question on yours", async () => {
    const user = await editing(PROOF_ID);
    await user.click(part("save"));
    coord.rules.edit(PROOF_ID, { action: "It checks each item twice." });
    await user.click(part("stricter"));
    expect(
      await screen.findByTestId("overlord-rules-conflict")
    ).toHaveTextContent("It checks each item twice.");
    await user.click(part("use-mine"));
    await user.click(part("save"));
    // It is another text now: so the question comes again.
    expect(part("stricter")).toBeVisible();
    expect(coord.rules.sent()).toEqual([]);
  });

  it("goes on as a request when only a program carries the rule out now", async () => {
    const user = await editing();
    await user.type(field("Why do you change it? (optional)"), "clearer");
    coord.rules.edit(TWICE_ID, {
      links: [...TWICE.links, "enforced-by:runner", "change-by:program"],
    });
    await collide(user);
    await user.click(part("use-mine"));
    expect(maybe("form")).toBeNull();
    expect((field(WANTED) as HTMLTextAreaElement).value).toContain(
      "Then: It stops."
    );
    expect(field("Why? (optional)")).toHaveValue("clearer");
    expect(asksBeforeYouLeave()).toBe(true);
    expect(coord.rules.sent()).toEqual([]);
  });
});

describe("somebody made a suggestion of the rule while you wrote", () => {
  const suggest = () =>
    coord.rules.edit(TWICE_ID, {
      status: "proposed",
      bounds: byAgent("the operator has to say"),
    });

  it("keeps your form, which says that no run will follow it", async () => {
    const user = await editing();
    suggest();
    await readAgain(user);
    await waitFor(() =>
      expect(part("heading-suggested")).toHaveTextContent(/2$/)
    );
    expect(field("Then")).toHaveValue("It stops.");
    await collide(user);
    await user.click(part("use-mine"));
    expect(part("form")).toHaveTextContent(
      "It stays a suggestion: no run follows it until you say yes to it."
    );
    expect(part("save")).toHaveAttribute(
      "title",
      "Writes the text into the rule."
    );
    await user.click(part("save"));
    expect(
      await screen.findByText(
        /^Saved\. It is still a suggestion: no run follows it\./
      )
    ).toBeVisible();
    await user.click(part("undo"));
    expect(
      await screen.findByText(
        /^The text before is back\. It is still a suggestion: no run follows it\./
      )
    ).toBeVisible();
  });

  it("keeps why you wanted to delete it, also when you say yes to it", async () => {
    const user = await visit(`?rule=${TWICE_ID}`);
    await user.click(part("delete"));
    await user.type(field(WHY_DELETE), "nobody needs it");
    suggest();
    await readAgain(user);
    await waitFor(() =>
      expect(opened(TWICE_ID)).toHaveTextContent(
        "What you wrote before is kept here: “nobody needs it”"
      )
    );
    await user.click(part("accept"));
    await waitFor(() =>
      expect(field(WHY_DELETE)).toHaveValue("nobody needs it")
    );
    expect(opened(TWICE_ID)).toHaveTextContent(
      "In force. The next run reads it."
    );
  });
});

describe("somebody deleted the rule while you wrote", () => {
  const remove = () =>
    coord.rules.edit(
      TWICE_ID,
      {
        status: "retired",
        bounds: `${TWICE.bounds}\n${byAgent("too long")}`,
      },
      { at: minutesAgo(5) }
    );

  it("says that it was deleted, and that saving puts it back in force", async () => {
    const user = await editing();
    remove();
    const both = await collide(user);
    expect(both).toHaveTextContent(
      "Deleted on 4 January by an agent: too long."
    );
    expect(both).toHaveTextContent(
      "If you go on and save your text, it is in force again."
    );
    await user.click(part("use-mine"));
    expect(part("form")).toHaveTextContent(
      "This rule is deleted. Once you save your text, it is in force again. From the next run on,"
    );
    await user.click(part("save"));
    await waitFor(() =>
      expect(opened(TWICE_ID)).toHaveTextContent(
        "Saved, and in force again. The next run reads it."
      )
    );
    expect(coord.rules.sent()).toMatchObject([
      { status: "active", action: "It stops." },
    ]);
  });

  it("shows your form in its place, and the way back when you cancel it", async () => {
    const user = await editing();
    remove();
    await readAgain(user);
    await waitFor(() =>
      expect(part("state")).toHaveTextContent("last changed on 4 January")
    );
    expect(row(TWICE_ID)).toHaveTextContent("not saved yet");
    expect(field("Then")).toHaveValue("It stops.");
    await user.click(part("cancel"));
    await waitFor(() =>
      expect(opened(TWICE_ID)).toHaveTextContent(
        "Deleted on 4 January by an agent: too long."
      )
    );
    await user.click(part("restore"));
    await waitFor(() =>
      expect(opened(TWICE_ID)).toHaveTextContent(
        "In force. The next run reads it."
      )
    );
  });

  it.each([
    ["before you pressed “Save”", readAgain],
    [
      "after you went on from the deleted rule",
      async (user: UserEvent) => {
        await collide(user);
        await user.click(part("use-mine"));
      },
    ],
  ])(
    "does not take your own “Restore” for another person's, %s",
    async (_, until) => {
      wasHere(60);
      const user = await editing();
      remove();
      await until(user);
      await user.click(
        await screen.findByTestId("overlord-rules-heading-changed")
      );
      await user.click(
        await screen.findByTestId(`overlord-rules-changed-restore-${TWICE_ID}`)
      );
      await waitFor(() => expect(field("Then")).toHaveValue("It stops."));
      expect(part("form")).not.toHaveTextContent("This rule is deleted.");
      await user.click(part("save"));
      await waitFor(() => expect(opened(TWICE_ID)).toHaveTextContent(SAVED));
      expect(maybe("conflict")).toBeNull();
      expect(coord.rules.sent()).toMatchObject([
        { status: "active" },
        { action: "It stops." },
      ]);
    }
  );
});

describe("somebody removed the rule for good while you wrote", () => {
  it.each([
    ["you save", (user: UserEvent) => user.click(part("save"))],
    ["the page reads the rules again", readAgain],
  ])("keeps your text as a new rule when %s", async (_, press) => {
    const user = await editing();
    coord.rules.remove(TWICE_ID);
    await press(user);
    const gone = await screen.findByRole("group", { name: GONE });
    const form = within(gone).getByTestId("overlord-rules-form");
    expect(form).toHaveTextContent(/^Add a rule/);
    expect(field("Then")).toHaveValue("It stops.");
    expect(asksBeforeYouLeave()).toBe(true);
    expect(coord.rules.sent()).toEqual([]);

    await user.click(part("save"));
    const id = "it-writes-at-most-twice-about-the-same-thing";
    expect(
      await screen.findByTestId(`overlord-rules-opened-${id}`)
    ).toHaveTextContent(SAVED);
    expect(coord.rules.sent()).toMatchObject([
      { clause_id: id, action: "It stops." },
    ]);
    expect(address()).toBe(`?rule=${id}&heading=other`);
    expect(asksBeforeYouLeave()).toBe(false);
  });

  it("does not say that something is kept when you wrote nothing", async () => {
    const user = await edit(TWICE_ID);
    coord.rules.remove(TWICE_ID);
    await readAgain(user);
    const gone = await screen.findByRole("group", { name: GONE });
    expect(gone).toHaveTextContent(new RegExp(`^${GONE}$`));
    expect(maybe("form")).toBeNull();
    expect(maybe("go-on")).toBeNull();
    expect(asksBeforeYouLeave()).toBe(false);
  });

  it("shows a half-written request, with a button to drop it", async () => {
    const user = await visit(`?rule=${TAB_ID}`);
    await user.click(part("ask"));
    await user.type(field(WANTED), "It waits an hour.");
    coord.rules.remove(TAB_ID);
    await readAgain(user);
    const gone = await screen.findByRole("group", { name: GONE });
    expect(gone).toHaveTextContent(
      "What you wrote before is kept here: “It waits an hour.”"
    );
    await user.click(part("drop"));
    expect(gone).not.toHaveTextContent("It waits an hour.");
    expect(asksBeforeYouLeave()).toBe(false);
  });

  it("does not mix it with another new rule that you began", async () => {
    const user = await editing();
    await user.click(part("add"));
    await user.type(field(TITLE), "It asks first");
    await user.click(row(TWICE_ID));
    coord.rules.remove(TWICE_ID);
    await readAgain(user);
    await screen.findByRole("group", { name: GONE });
    expect(field("Then")).toHaveValue("It stops.");
    await user.click(part("go-on"));
    expect(field(TITLE)).toHaveValue("It asks first");
    expect(field("Then")).toHaveValue("");
  });

  it("leads nobody away who looks at another rule by then", async () => {
    const user = await editing();
    await user.click(part("heading-verdicts"));
    await user.click(row(PROOF_ID));
    coord.rules.remove(TWICE_ID);
    await readAgain(user);
    expect(opened(PROOF_ID)).toBeVisible();
    await user.click(await screen.findByText("Go on with what you wrote"));
    expect(field("Then")).toHaveValue("It stops.");
  });
});

describe("somebody was faster with what you press", () => {
  it("deletes nothing that reads otherwise than what you saw", async () => {
    const user = await visit(`?rule=${TWICE_ID}`);
    await user.click(part("delete"));
    await user.type(field(WHY_DELETE), "too long");
    coord.rules.edit(TWICE_ID, { action: "It asks the operator." });
    await user.click(part("delete-confirm"));
    expect(
      await within(part("delete-form")).findByText(
        /somebody changed this after you opened the page\. You see it as it reads now\./
      )
    ).toBeVisible();
    expect(opened(TWICE_ID)).toHaveTextContent("It asks the operator.");
    expect(field(WHY_DELETE)).toHaveValue("too long");
    expect(coord.rules.sent()).toEqual([]);
    await user.click(part("delete-confirm"));
    await waitFor(() =>
      expect(opened(TWICE_ID)).toHaveTextContent(
        "Deleted on 4 January by you: too long."
      )
    );
  });

  it("says so when the rule that you delete is gone for good", async () => {
    const user = await visit(`?rule=${TWICE_ID}`);
    await user.click(part("delete"));
    await user.type(field(WHY_DELETE), "too long");
    coord.rules.remove(TWICE_ID);
    await user.click(part("delete-confirm"));
    const gone = await screen.findByRole("group", { name: GONE });
    expect(gone).toHaveTextContent(
      "Nothing was saved: somebody removed this after you opened the page."
    );
    expect(gone).toHaveTextContent(
      "What you wrote before is kept here: “too long”"
    );
    await waitFor(() => expect(gone).toHaveFocus());
  });

  it("keeps your reason when somebody else deleted the rule just before", async () => {
    const user = await visit(`?rule=${TWICE_ID}`);
    await user.click(part("delete"));
    await user.type(field(WHY_DELETE), "my reason");
    coord.rules.edit(TWICE_ID, {
      status: "retired",
      bounds: byAgent("too long"),
    });
    await user.click(part("delete-confirm"));
    await waitFor(() =>
      expect(opened(TWICE_ID)).toHaveTextContent(
        "Deleted on 4 January by an agent: too long."
      )
    );
    expect(opened(TWICE_ID)).toHaveTextContent(
      "What you wrote before is kept here: “my reason”"
    );
    await user.click(part("drop"));
    expect(opened(TWICE_ID)).not.toHaveTextContent("my reason");
  });

  it("takes over no suggestion that reads otherwise than what you saw", async () => {
    const user = await visit(`?rule=${ONCE_ID}`);
    coord.rules.edit(ONCE_ID, { action: "It writes nothing." });
    await user.click(part("accept"));
    expect(
      await screen.findByText(
        /somebody changed this after you opened the page\. You see it as it reads now\./
      )
    ).toBeVisible();
    expect(opened(ONCE_ID)).toHaveTextContent("It writes nothing.");
    expect(coord.rules.sent()).toEqual([]);
  });

  it("replaces no rule that reads otherwise than what you saw", async () => {
    const user = await visit(`?rule=${ONCE_ID}`);
    coord.rules.edit(TWICE_ID, { action: "It asks the operator." });
    await user.click(part("accept"));
    expect(
      await screen.findByText(
        /somebody changed today's rule after you opened the page\. You see it as it reads now\./
      )
    ).toBeVisible();
    expect(opened(ONCE_ID)).toHaveTextContent(
      "Today's ruleIt asks the operator."
    );
    expect(coord.rules.sent()).toEqual([]);
  });

  it("takes no suggestion back into a rule that somebody changed since", async () => {
    const user = await visit(`?rule=${ONCE_ID}`);
    await user.click(part("accept"));
    await screen.findByTestId("overlord-rules-undo");
    const sent = coord.rules.sent().length;
    coord.rules.edit(TWICE_ID, { action: "It asks the operator." });
    await user.click(part("undo"));
    expect(
      await screen.findByText(
        /somebody changed this after you opened the page\. You see it as it reads now\./
      )
    ).toBeVisible();
    expect(opened(TWICE_ID)).toHaveTextContent("It asks the operator.");
    expect(maybe("undo")).toBeNull();
    expect(coord.rules.sent()).toHaveLength(sent);
  });

  it("rejects no suggestion that somebody put in force", async () => {
    const user = await visit(`?rule=${ONCE_ID}`);
    await user.click(part("reject"));
    await user.type(field("Why? (optional)"), "twice is right");
    coord.rules.edit(ONCE_ID, { status: "active" });
    await user.click(part("reject-confirm"));
    await waitFor(() =>
      expect(opened(ONCE_ID)).toHaveTextContent(
        "What you wrote before is kept here: “twice is right”"
      )
    );
    expect(coord.rules.sent()).toEqual([]);
    expect(part("edit")).toBeEnabled();
  });

  it("puts no earlier text over one that you did not see", async () => {
    coord.rules.edit(TWICE_ID, {
      action: "It stops.",
      bounds: "Changed 2027-01-02 by an agent: shorter",
    });
    const user = await visit(`?rule=${TWICE_ID}`);
    await user.click(part("history"));
    const back = await screen.findByTestId("overlord-rules-put-back");
    coord.rules.edit(TWICE_ID, { action: "It asks the operator." });
    await user.click(back);
    expect(
      await screen.findByTestId("overlord-rules-conflict")
    ).toHaveTextContent("It asks the operator.");
    expect(coord.rules.sent()).toEqual([]);
  });

  it("starts no session for a rule that reads otherwise than what you saw", async () => {
    const user = await visit(`?rule=${TAB_ID}`);
    await user.click(part("ask"));
    await user.type(field(WANTED), "It waits an hour.");
    coord.rules.edit(TAB_ID, { action: "It closes at once." });
    await user.click(part("ask-send"));
    expect(
      await within(part("ask-form")).findByText(
        /somebody changed this after you opened the page\. You see it as it reads now\./
      )
    ).toBeVisible();
    expect(field(WANTED)).toHaveValue("It waits an hour.");
    expect(spawned).not.toHaveBeenCalled();
    expect(coord.rules.sent()).toEqual([]);
  });

  it("takes back no request that somebody else replaced", async () => {
    coord.rules.serve(INTRODUCTION, [
      { ...TAB_CLOSES, bounds: "Asked 2027-01-03: It waits." },
    ]);
    const user = await visit(`?rule=${TAB_ID}`);
    coord.rules.edit(TAB_ID, { bounds: "Asked 2027-01-04: It waits longer." });
    await user.click(part("withdraw"));
    expect(
      await screen.findByText(/somebody changed this after you opened/)
    ).toBeVisible();
    expect(part("request")).toHaveTextContent("“It waits longer.”");
    expect(coord.rules.sent()).toEqual([]);
  });
});
