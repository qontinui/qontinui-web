/**
 * /admin/coord/overlord/training: adding a comment and changing one. What the form
 * asks for and sends, and what happens to a text that is not saved.
 */

import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  field,
  listed,
  maybe,
  opened,
  part,
  readAgain,
  row,
  scrolledTo,
  serveComments,
  setUp,
  setWidth,
  tearDown,
  visit,
  write,
} from "./__fixtures__/trainingPage";
import {
  NO_WORDS,
  NOT_YOURS,
  RED_TESTS,
  RESTART,
} from "../_rules/__fixtures__/comments";
import { clause, PREAMBLE, PROOF } from "../_rules/__fixtures__/documents";
import { httpError } from "../_rules/__fixtures__/fakeCoord";
import type { Entry } from "../_rules/_lib/ruleModel";
import { asksBeforeYouLeave } from "../_shared/__fixtures__/navigation";
import { coord } from "../_shared/__fixtures__/twoDocuments";

beforeEach(setUp);
afterEach(tearDown);

const COMMENT = "Your comment";
const TITLE = "What it should do, in one sentence";
const HAPPENED = "What happened";
const RIGHT = "What is right";
const MORE_WORDS = "Add to your words";
const IN_ORDER = [NOT_YOURS, RED_TESTS, RESTART, NO_WORDS].map(({ id }) => id);

const button = (name: string | RegExp) => screen.getByRole("button", { name });

/** Opens the form of a new comment. */
async function add() {
  const user = await visit();
  await user.click(part("add"));
  return user;
}

/** Opens the form of a comment. */
async function edit(comment: Entry) {
  const user = await visit(`?comment=${comment.id}`);
  await user.click(part("edit"));
  return user;
}

const says = (comment: Pick<Entry, "id">, text: string) =>
  waitFor(() => expect(opened(comment)).toHaveTextContent(text));

/** The stored comment is open, and nothing waits to be saved any more. */
const stored = (id: string) =>
  screen.findByTestId(`overlord-training-opened-${id}`);

/** When it was typed, to the second. */
const SAID = expect.stringMatching(/^said 2027-01-04T\d\d:\d\d:\d\d\.\d{3}Z$/);

describe("a new comment", () => {
  it("has one field, and is stored word for word under its first sentence", async () => {
    const user = await visit();
    await user.type(part("search"), "restart");
    await user.click(part("add"));
    expect(part("form")).toHaveFocus();
    expect(scrolledTo).toHaveBeenLastCalledWith("overlord-comment-");
    expect(within(part("form")).getAllByRole("textbox")).toEqual([
      field(COMMENT),
    ]);
    await user.type(
      field(COMMENT),
      'Ask before you close a tab. "Later" is fine, too.'
    );
    await user.click(part("save"));

    const id = "ask-before-you-close-a-tab";
    const all = await stored(id);
    expect(all).toHaveTextContent("Saved. The next run reads it.");
    expect(all).toContainElement(document.activeElement as HTMLElement);
    expect(row({ id })).toHaveTextContent("Ask before you close a tab.");
    expect(scrolledTo).toHaveBeenLastCalledWith(`overlord-comment-${id}`);
    expect(coord.comments.sent()).toEqual([
      expect.objectContaining({
        clause_id: id,
        category: "overlord-examples",
        status: "active",
        trigger: "Ask before you close a tab.",
        action: "Ask before you close a tab.",
        bounds:
          'The operator, 2027-01-04: "Ask before you close a tab. "Later" is fine, too."',
        depends_on: [],
        links: ["operator 2027-01-04", SAID, "kind:general"],
      }),
    ]);
    // The search would hide it.
    expect(part("search")).toHaveValue("");
    expect(listed().slice(0, 2)).toEqual([NOT_YOURS.id, id]);
    expect(maybe("form")).toBeNull();
  });

  it("says what comes of it, and where a comment on one decision is best given", async () => {
    await add();
    expect(part("form")).toHaveTextContent(
      "A comment on one decision is best given on Activity, with “Wrong” beside the decision: then it knows its case."
    );
    expect(part("form")).toHaveTextContent(
      "From the next run on, every run is told to decide such cases the way you say here."
    );
    expect(part("form")).toHaveTextContent(
      "A comment counts more than a rule, but never against the fixed limits."
    );
    // The same choice reads as on Activity.
    expect(field("It needed a decision from me")).toBeVisible();
  });

  it("keeps all that you say, and the rules that you choose", async () => {
    const user = await add();
    await user.type(field(COMMENT), "why did you close it?");
    await user.click(field("It was finished"));
    await user.click(button("Say more"));
    await user.type(field(TITLE), "It asks first");
    await user.type(field(HAPPENED), "It closed the tab.");
    await user.type(field(RIGHT), "It asks.");

    const rules = field("Rules it belongs to");
    await user.type(rules, "no such rule");
    expect(screen.getByText("No rule fits these words.")).toBeVisible();
    await user.clear(rules);
    await user.type(rules, "about the same thing");
    // The suggestion for it says the same, and is not in force.
    await user.click(
      within(screen.getByRole("list", { name: "Rules found" })).getByRole(
        "button"
      )
    );
    await user.type(rules, "has proof");
    await user.click(
      button("A session is finished only when every item has proof")
    );
    await user.click(
      button("Remove “It writes at most twice about the same thing”")
    );
    await user.click(part("save"));
    await stored("it-asks-first");
    expect(coord.comments.sent()).toEqual([
      expect.objectContaining({
        trigger: "It asks first\nIt closed the tab.",
        action: "It asks.",
        bounds: 'The operator, 2027-01-04: "why did you close it?"',
        depends_on: [PROOF.clause_id],
        links: ["operator 2027-01-04", SAID, "kind:finished"],
      }),
    ]);
  });

  it("asks for another word when many rules fit", async () => {
    coord.rules.serve(
      PREAMBLE,
      Array.from({ length: 8 }, (_, i) =>
        clause(`rule-${i}`, { trigger: `It waits ${i} minutes` })
      )
    );
    const user = await add();
    await user.type(field("Rules it belongs to"), "it waits");
    expect(
      within(screen.getByRole("list", { name: "Rules found" })).getAllByRole(
        "button"
      )
    ).toHaveLength(6);
    expect(
      screen.getByText("More rules fit. Write another word.")
    ).toBeVisible();
  });

  it("needs your words, and marks their field", async () => {
    const user = await add();
    expect(field(COMMENT)).toHaveAttribute("aria-invalid", "false");
    await user.click(part("save"));
    expect(screen.getByRole("alert")).toHaveTextContent("Write your comment.");
    expect(field(COMMENT)).toHaveAttribute("aria-invalid", "true");
    expect(coord.comments.sent()).toEqual([]);
  });

  it("opens “Say more” when what is wrong stands in it", async () => {
    const user = await add();
    await user.type(field(COMMENT), "Ask first.");
    await user.click(button("Say more"));
    fireEvent.change(field(RIGHT), { target: { value: "x".repeat(2001) } });
    await user.click(button("Say more"));
    await user.click(part("save"));
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Shorten “What is right”: it has 2,001 characters, 2,000 are possible."
    );
    expect(field(RIGHT)).toHaveAttribute("aria-invalid", "true");
  });

  it("gets another id where its own is taken", async () => {
    const user = await add();
    await user.type(field(COMMENT), "Red tests are work left.");
    await user.click(part("save"));
    await stored("red-tests-are-work-left-2");
    expect(coord.comments.sent()).toMatchObject([
      { clause_id: "red-tests-are-work-left-2" },
    ]);
    expect(row(RED_TESTS)).toBeVisible();
  });

  it("waits while it is saved", async () => {
    const user = await add();
    await user.type(field(COMMENT), "It asks first");
    fireEvent.click(part("save"));
    expect(part("save")).toHaveTextContent("Saving…");
    for (const waits of [part("save"), part("cancel"), field(COMMENT)]) {
      expect(waits).toBeDisabled();
    }
    await stored("it-asks-first");
  });

  it("keeps your text when coord refuses it, and says why", async () => {
    const user = await add();
    await user.type(field(COMMENT), "It asks first");
    coord.comments.failOnce("create", httpError(403));
    await user.click(part("save"));
    expect(
      await screen.findByText(
        "Nothing was saved: only an administrator of this project can change this."
      )
    ).toBeVisible();
    expect(field(COMMENT)).toHaveValue("It asks first");
    expect(asksBeforeYouLeave()).toBe(true);
  });

  it("is not written twice when the answer was lost", async () => {
    const user = await add();
    await user.type(field(COMMENT), "It asks first");
    coord.comments.failOnce("create", httpError(504), { applied: true });
    coord.comments.failOnce("read", httpError(504), { after: 1 });
    await user.click(part("save"));
    expect(
      await screen.findByText(
        "It may have been saved. You can press the button once more: nothing is written twice."
      )
    ).toBeVisible();

    await user.click(part("save"));
    await stored("it-asks-first");
    expect(coord.comments.sent()).toHaveLength(1);
  });

  it("does not take you away from the comment that you opened meanwhile", async () => {
    const user = await add();
    await user.type(field(COMMENT), "It asks first");
    const answer = coord.comments.hold("create");
    await user.click(part("save"));
    await user.click(row(RESTART));
    answer();
    expect(
      await screen.findByText("“It asks first”: Saved. The next run reads it.")
    ).toBeVisible();
    expect(opened(RESTART)).toBeVisible();
    expect(maybe("opened-it-asks-first")).toBeNull();
    expect(listed()).toContain("it-asks-first");
    await waitFor(() => expect(asksBeforeYouLeave()).toBe(false));
  });

  it("is reported by its title when it was stored and cannot be shown", async () => {
    const user = await add();
    await user.type(field(COMMENT), "It asks first");
    coord.comments.failOnce("read", httpError(504), { after: 1 });
    await user.click(part("save"));
    expect(
      await screen.findByText("“It asks first”: Saved. The next run reads it.")
    ).toBeVisible();
    expect(maybe("form")).toBeNull();
  });

  it("is not offered where the comments are stored as one text", async () => {
    coord.comments.dropRows();
    await visit();
    expect(part("add")).toBeDisabled();
    expect(
      screen.getByText(
        "None can be added: the comments of this project are stored as one text."
      )
    ).toBeVisible();
  });
});

describe("a change", () => {
  it("shows all fields, keeps what you said before, and adds your new words with their day", async () => {
    const user = await edit(RED_TESTS);
    expect(field(TITLE)).toHaveValue("Red tests are work left");
    expect(field(HAPPENED)).toHaveValue(
      "Two tests failed, and it said “finished”."
    );
    expect(part("form")).toHaveTextContent(
      "Your words so far“red is never done” (2 January)"
    );
    expect(part("form")).toHaveTextContent(
      "Your earlier words stay. Add what is right now; the newest counts."
    );
    await write(user, RIGHT, "Red tests come first.");
    await user.type(field(MORE_WORDS), "still red, still work");
    await user.click(part("save"));
    await says(RED_TESTS, "Saved. The next run reads it.");
    expect(coord.comments.sent()).toEqual([
      {
        id: RED_TESTS.id,
        action: "Red tests come first.",
        bounds: [
          'The operator, 2027-01-04: "still red, still work"',
          'The operator, 2027-01-02: "red is never done"',
          "Changed 2027-01-04 by the operator: edited on the Training page",
        ].join("\n"),
      },
    ]);
  });

  it("makes a comment without words of yours your word, also when you write none", async () => {
    const user = await edit(NO_WORDS);
    expect(part("form")).toHaveTextContent(
      "Until now the comment has none of yours. Once you save a change, it counts as your word."
    );
    await write(user, RIGHT, "It looks first.");
    await user.click(part("save"));
    await says(
      NO_WORDS,
      "You chose this on the page on 4 January, and wrote nothing beside it."
    );
    expect(coord.comments.sent()).toMatchObject([
      {
        bounds: [
          'The operator, 2027-01-04: ""',
          "Changed 2027-01-04 by the operator: edited on the Training page",
        ].join("\n"),
      },
    ]);
    expect(opened(NO_WORDS)).toHaveTextContent("counts more than a rule");
  });

  it("marks the field that is too long, and names it", async () => {
    const user = await edit(RED_TESTS);
    fireEvent.change(field(MORE_WORDS), {
      target: { value: "x".repeat(2001) },
    });
    await user.click(part("save"));
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Shorten “Add to your words”: it has 2,001 characters, 2,000 are possible."
    );
    expect(field(MORE_WORDS)).toHaveAttribute("aria-invalid", "true");
    expect(field(TITLE)).toHaveAttribute("aria-invalid", "false");
  });

  it.each([
    [
      "search",
      (user: Awaited<ReturnType<typeof visit>>) =>
        user.type(part("search"), "t"),
    ],
    ["read again", readAgain],
  ])("leaves the comment where it stands until you %s", async (_, sortAnew) => {
    const user = await edit(RESTART);
    await user.type(field(MORE_WORDS), "still mine");
    await user.click(part("save"));
    await says(RESTART, "Saved. The next run reads it.");
    expect(row(RESTART)).toHaveTextContent("“still mine”");
    expect(listed()).toEqual(IN_ORDER);

    await sortAnew(user);
    await waitFor(() =>
      expect(listed()).toEqual(
        [NOT_YOURS, RESTART, RED_TESTS, NO_WORDS].map(({ id }) => id)
      )
    );
  });

  it("is saved when only the answer was lost", async () => {
    const user = await edit(RED_TESTS);
    await write(user, RIGHT, "Red tests come first.");
    coord.comments.failOnce("update", httpError(504), { applied: true });
    coord.comments.failOnce("read", httpError(504), { after: 1 });
    await user.click(part("save"));
    expect(
      await screen.findByText(/^It may have been saved\. You can press/)
    ).toBeVisible();
    expect(field(RIGHT)).toHaveValue("Red tests come first.");

    await user.click(part("save"));
    await says(RED_TESTS, "Saved.");
    expect(maybe("form")).toBeNull();
    expect(coord.comments.sent()).toHaveLength(1);
  });

  it("does not take you back from the comment that you opened meanwhile", async () => {
    const user = await edit(RED_TESTS);
    await user.type(field(MORE_WORDS), "still red");
    const answer = coord.comments.hold("update");
    await user.click(part("save"));
    await user.click(row(RESTART));
    answer();
    expect(
      await screen.findByText(
        "“Red tests are work left”: Saved. The next run reads it."
      )
    ).toBeVisible();
    expect(opened(RESTART)).toBeVisible();
    expect(maybe(`opened-${RED_TESTS.id}`)).toBeNull();
    await waitFor(() => expect(asksBeforeYouLeave()).toBe(false));
  });

  it("is reported until you go on to something else", async () => {
    const user = await edit(RED_TESTS);
    await user.type(field(MORE_WORDS), "still red");
    await user.click(part("save"));
    await says(RED_TESTS, "Saved. The next run reads it.");
    await user.click(row(RESTART));
    expect(screen.queryByText(/The next run reads it/)).toBeNull();
  });
});

describe("a text that is not saved", () => {
  const WAITS =
    "What you wrote for “Only a restart was left” is not saved yet.";

  it("is marked in its row, and the page leads back to it", async () => {
    const user = await edit(RESTART);
    expect(asksBeforeYouLeave()).toBe(false);
    await user.type(field(MORE_WORDS), "still mine");
    expect(asksBeforeYouLeave()).toBe(true);
    expect(screen.queryByText(WAITS)).toBeNull();

    await user.click(row(RED_TESTS));
    expect(row(RESTART)).toHaveTextContent("not saved yet");
    expect(screen.getByText(WAITS)).toBeVisible();
    await user.click(part(`go-on-${RESTART.id}`));
    expect(field(MORE_WORDS)).toHaveValue("still mine");
    expect(scrolledTo).toHaveBeenLastCalledWith(
      `overlord-comment-${RESTART.id}`
    );
    expect(screen.queryByText(WAITS)).toBeNull();
  });

  it("keeps its comment in the list, whatever you search for", async () => {
    const user = await edit(RESTART);
    await user.type(field(MORE_WORDS), "still mine");
    await user.type(part("search"), "never done");
    expect(listed()).toEqual([RED_TESTS.id, RESTART.id]);
    expect(field(MORE_WORDS)).toHaveValue("still mine");
  });

  it("is kept for a new comment too", async () => {
    const user = await add();
    expect(asksBeforeYouLeave()).toBe(false);
    await user.type(field(COMMENT), "It asks first");
    await user.click(row(RESTART));
    expect(maybe("form")).toBeNull();
    expect(
      screen.getByText("What you wrote for a new comment is not saved yet.")
    ).toBeVisible();
    await user.click(part("go-on-"));
    expect(field(COMMENT)).toHaveValue("It asks first");

    await user.click(part("cancel"));
    expect(maybe("form")).toBeNull();
    expect(asksBeforeYouLeave()).toBe(false);
  });

  it("is named before you follow a link away from the page", async () => {
    const asks = vi.spyOn(window, "confirm").mockReturnValue(false);
    const user = await edit(RESTART);
    await user.type(field(MORE_WORDS), "still mine");
    await user.click(part("add"));
    await user.type(field(COMMENT), "It asks first");
    await user.click(part("notes"));
    expect(asks).toHaveBeenCalledExactlyOnceWith(
      "What you wrote for “Only a restart was left” and a new comment is not saved yet. Leave the page and lose it?"
    );
    asks.mockRestore();
  });
});

describe("another person's change meanwhile", () => {
  const CHANGED = [
    'The operator, 2026-12-04: "no, this one was finished"',
    'The operator, 2026-12-03: "this one waits for me"',
    "Changed 2027-01-04 by an agent: clearer",
  ].join("\n");

  async function conflict() {
    const user = await edit(RESTART);
    await write(user, RIGHT, "Ask once.");
    await user.type(field(MORE_WORDS), "still mine");
    await user.click(button(/^Remove “/));
    coord.comments.edit(RESTART.id, {
      trigger: "Only a restart of a computer was left\nIt said “work left”.",
      bounds: CHANGED,
    });
    await user.click(part("save"));
    await screen.findByTestId("overlord-training-conflict");
    return user;
  }

  it("shows all that differs, also their words, and saves nothing yet", async () => {
    await conflict();
    expect(part("conflict")).toHaveTextContent(
      "Somebody changed this while you wrote"
    );
    expect(part("conflict")).toHaveTextContent(
      "“no, this one was finished” (4 December)"
    );
    expect(part("conflict")).toHaveTextContent("“still mine”");
    expect(coord.comments.sent()).toEqual([]);
  });

  it("gives you the form with your text on top of theirs, and a lost answer is no conflict with yourself", async () => {
    const user = await conflict();
    await user.click(part("use-mine"));
    expect(field(TITLE)).toHaveValue("Only a restart of a computer was left");
    expect(field(RIGHT)).toHaveValue("Ask once.");
    expect(field(MORE_WORDS)).toHaveValue("still mine");
    expect(coord.comments.sent()).toEqual([]);

    coord.comments.failOnce("update", httpError(504), { applied: true });
    coord.comments.failOnce("read", httpError(504), { after: 1 });
    await user.click(part("save"));
    await screen.findByText(/^It may have been saved\. You can press/);
    await user.click(part("save"));
    await says(RESTART, "Saved.");
    const [sent, ...more] = coord.comments.sent();
    expect(more).toEqual([]);
    expect(sent).toMatchObject({ action: "Ask once.", depends_on: [] });
    // You did not touch the first sentence, so theirs stays.
    expect(sent).not.toHaveProperty("trigger");
  });

  it("drops yours when you keep theirs", async () => {
    const user = await conflict();
    await user.click(part("keep-theirs"));
    expect(maybe("conflict")).toBeNull();
    expect(opened(RESTART)).toHaveTextContent("It said “work left”.");
    expect(asksBeforeYouLeave()).toBe(false);
    expect(coord.comments.sent()).toEqual([]);
  });

  it("puts a comment that was deleted meanwhile in force again, and says so", async () => {
    const user = await edit(RESTART);
    await write(user, RIGHT, "Ask once.");
    coord.comments.edit(RESTART.id, {
      status: "retired",
      bounds: `${RESTART.clause.bounds}\nChanged 2027-01-04 by an agent: a rule says it`,
    });
    await user.click(part("save"));
    expect(
      await screen.findByTestId("overlord-training-conflict")
    ).toHaveTextContent(
      "If you go on and save your text, it is in force again."
    );
    await user.click(part("use-mine"));
    await user.click(part("save"));
    await says(RESTART, "Saved, and in force again. The next run reads it.");
    expect(coord.comments.sent()).toMatchObject([
      { status: "active", action: "Ask once." },
    ]);
  });
});

describe("a comment that somebody removed for good while you wrote", () => {
  const GONE =
    "Somebody removed this comment for good. If you save your text, the comment is there again, with your earlier words and what it names.";

  it("is stored again with all that it held", async () => {
    const user = await edit(RESTART);
    await write(user, RIGHT, "Ask once.");
    coord.comments.remove(RESTART.id);
    await user.click(part("save"));
    await says(
      RESTART,
      "Nothing was saved: somebody removed this after you opened the page."
    );
    expect(part("form")).toHaveTextContent(GONE);
    expect(field(RIGHT)).toHaveValue("Ask once.");

    await user.click(part("save"));
    await says(RESTART, "Saved. The next run reads it.");
    expect(coord.comments.sent()).toEqual([
      expect.objectContaining({
        clause_id: RESTART.id,
        action: "Ask once.",
        bounds: 'The operator, 2026-12-03: "this one waits for me"',
        depends_on: RESTART.rules,
        links: expect.arrayContaining(RESTART.clause.links),
      }),
    ]);
    expect(asksBeforeYouLeave()).toBe(false);
  });

  it("stays in the list as long as your text, also while you look at another one", async () => {
    const user = await edit(RESTART);
    await write(user, RIGHT, "Ask once.");
    await user.click(row(RED_TESTS));
    coord.comments.remove(RESTART.id);
    await readAgain(user);
    await screen.findByText("2 comments are in force, the newest first.");
    expect(row(RESTART)).toHaveTextContent("not saved yet");
    // Nobody is led away from the comment that is open.
    expect(opened(RED_TESTS)).toBeVisible();

    await user.click(part(`go-on-${RESTART.id}`));
    expect(part("form")).toHaveTextContent(GONE);
    await user.click(part("cancel"));
    expect(listed()).not.toContain(RESTART.id);
  });
});

describe("on a screen that has room for both", () => {
  it("shows the stored comment beside the list", async () => {
    setWidth(2560);
    serveComments([RED_TESTS]);
    const user = await add();
    await user.type(field(COMMENT), "It asks first");
    await user.click(part("save"));
    expect(screen.getByRole("complementary")).toContainElement(
      await stored("it-asks-first")
    );
  });
});
