/**
 * /admin/coord/overlord/training as a whole, over made-up comments: the first line,
 * the list and the address. What each text says is pinned in `_lib/*.test.ts`. An
 * opened comment is in `page.opened.test.tsx`, the form in `page.form.test.tsx`.
 */

import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  arrive,
  field,
  listed,
  maybe,
  opened,
  part,
  readAgain,
  row,
  scrolledTo,
  serveActivity,
  serveComments,
  setUp,
  setWidth,
  tearDown,
  visit,
} from "./__fixtures__/trainingPage";
import { fetchOverlordActivity } from "@/lib/api/operations/overlordActivity";
import {
  decisionId,
  minutesAgo,
  ruleUse,
  sessionId,
} from "../__fixtures__/activity";
import {
  comment,
  DELETED,
  NO_WORDS,
  NOT_YOURS,
  RED_TESTS,
  RESTART,
} from "../_rules/__fixtures__/comments";
import { PROOF } from "../_rules/__fixtures__/documents";
import { httpError } from "../_rules/__fixtures__/fakeCoord";
import { coord } from "../_shared/__fixtures__/twoDocuments";
import { settled } from "../_shared/__fixtures__/walk";

beforeEach(setUp);
afterEach(tearDown);

const IN_FORCE = [RED_TESTS, RESTART, NO_WORDS];
/** The first one is the oldest. */
const MANY = Array.from({ length: 23 }, (_, i) =>
  comment(`comment-${i}`, `2026-11-${String(i + 1).padStart(2, "0")}`)
);
const address = () => window.location.search;

describe("the first screen", () => {
  it("says what waits for you, whether runs read your comments, and how well it judges", async () => {
    await visit();
    expect(part("state")).toHaveAttribute("data-health-level", "amber");
    expect(part("state")).toHaveTextContent(
      "1 comment waits for your yes or no." +
        "All runs read your comments, last at 14:00." +
        " How often it judges as you would is not known yet: that takes 30 verdicts from you on Activity, and there are none yet." +
        " Finishes checked by the daily check or by you: 256, 7 of them wrong." +
        " As of 14:05."
    );
  });

  it("is calm when nothing waits for you", async () => {
    serveComments(IN_FORCE);
    await visit();
    expect(part("state")).toHaveAttribute("data-health-level", "green");
    expect(part("state")).toHaveTextContent(/^Nothing waits for you\./);
    expect(screen.queryByTestId(/^overlord-training-opened-/)).toBeNull();
  });

  it("says what your comments are for, and where the notes of agents are", async () => {
    await visit();
    const notes = part("notes");
    expect(notes.parentElement).toHaveTextContent(
      "/next-move reads these comments before every decision. Nothing is trained into a model. " +
        "Agents also keep notes of their own, which rank below: open them. " +
        "“You” here means the administrators of this project."
    );
    expect(notes).toHaveAttribute(
      "href",
      "/admin/coord/dossiers?slug=overlord-tips"
    );
  });

  it("lists what waits for you, then the newest first, each with its words, one mark and its day", async () => {
    await visit();
    expect(
      screen.getByText("3 comments are in force, the newest first.")
    ).toBeVisible();
    expect(part("headings")).toHaveTextContent(
      /^What it should doYour wordsSaid$/
    );
    expect(
      screen
        .getAllByTestId(/^overlord-training-row-/)
        .map((line) => line.textContent)
    ).toEqual([
      "Nothing is pushed on a FridayAn agent noted “no pushes on Fridays”is this right?1 January",
      "Red tests are work left“red is never done”2 January",
      "Only a restart was left“this one waits for me”3 December",
      "It waited for a helper that had endedyour words were not kept28 November",
    ]);
    expect(part("deleted")).toHaveTextContent(/^Deleted \(1\)$/);
  });

  it("marks what runs used, and above all what was found wrong since", async () => {
    serveActivity({
      comments_used: {
        [RED_TESTS.id]: ruleUse(),
        [RESTART.id]: ruleUse({
          wrong: 1,
          wrong_ones: [{ id: decisionId(9), session: null }],
        }),
      },
    });
    await visit();
    expect(row(RED_TESTS)).toHaveTextContent("used 3 times");
    expect(row(RESTART)).toHaveTextContent("1 found wrong since");
  });

  it("opens the comment that waits for you", async () => {
    await visit();
    expect(opened(NOT_YOURS)).toBeVisible();
    expect(row(RED_TESTS)).toHaveAttribute("aria-expanded", "false");
    expect(address()).toBe(`?comment=${NOT_YOURS.id}`);
  });
});

describe("finding a comment", () => {
  const chips = () =>
    within(screen.getByRole("group", { name: "Kind filter" }))
      .getAllByRole("button")
      .map((chip) => chip.textContent);

  it("by its kind: one at a time, each with its number", async () => {
    const user = await visit();
    expect(chips()).toEqual([
      "All 4",
      "Still had work1",
      "Needed you1",
      "Next step was wrong2",
      "Not about one decision0",
    ]);
    await user.click(part("kind-work-left"));
    expect(listed()).toEqual([RED_TESTS.id]);
    expect(
      screen.getByText("1 of 3 comments in force is listed.")
    ).toBeVisible();
    await user.click(part("kind-needs-operator"));
    expect(listed()).toEqual([RESTART.id]);
    await user.click(part("kind-needs-operator"));
    expect(listed()).toHaveLength(4);
    await user.click(part("kind-behaviour"));
    await user.click(part("kind-all"));
    expect(listed()).toHaveLength(4);
  });

  it("by any of its texts, and says where a row has it and when none fits", async () => {
    const user = await visit();
    await user.type(part("search"), "said “finished”");
    expect(listed()).toEqual([RED_TESTS.id]);
    expect(row(RED_TESTS)).toHaveTextContent("found in What happened");
    expect(chips()).toContain("Still had work1");
    expect(chips()).toContain("Needed you0");

    await user.clear(part("search"));
    await user.type(part("search"), "no such thing");
    expect(screen.getByText("No comment fits.")).toBeVisible();
    await user.click(part("all"));
    expect(listed()).toHaveLength(4);
    expect(part("search")).toHaveValue("");
  });

  it("does not call your words what an agent noted", async () => {
    const user = await visit();
    await user.type(part("search"), "pushes");
    expect(listed()).toEqual([NOT_YOURS.id]);
    expect(row(NOT_YOURS)).not.toHaveTextContent("your words");
  });

  it.each([
    ["the id of a session", sessionId(3), RED_TESTS],
    ["a day as the page writes it", "28 November", NO_WORDS],
  ])("by %s", async (_, text, found) => {
    const user = await visit();
    await user.type(part("search"), text);
    expect(listed()).toEqual([found.id]);
  });

  it("also among the deleted ones, which stand closed at the end", async () => {
    const user = await visit();
    await user.click(within(part("deleted")).getByRole("button"));
    expect(row(DELETED)).toHaveTextContent(
      "It closes every tab at night“close them all at night”deleted on 20 December15 October"
    );
    await user.type(part("search"), "close them all");
    expect(listed()).toEqual([DELETED.id]);
    expect(screen.getByText("Only a deleted comment fits.")).toBeVisible();
  });

  it("shows the first twenty, and the others when you ask", async () => {
    serveComments(MANY);
    const user = await visit();
    expect(listed()).toHaveLength(20);
    await user.click(screen.getByRole("button", { name: "Show 3 more" }));
    expect(listed()).toHaveLength(23);
  });

  it.each([
    ["far down the list", { id: "comment-0" }, 23],
    ["among the deleted ones", DELETED, 21],
  ])("keeps the row that you close: one %s", async (_, closed, rows) => {
    serveComments([...MANY, DELETED]);
    const user = await visit(`?comment=${closed.id}`);
    await user.click(row(closed));
    expect(maybe(`opened-${closed.id}`)).toBeNull();
    expect(row(closed)).toHaveFocus();
    expect(listed()).toHaveLength(rows);
  });
});

describe("the address", () => {
  it("opens the comment that it names, and brings it into view", async () => {
    await visit(`?comment=${RESTART.id}`);
    expect(opened(RESTART)).toBeVisible();
    expect(maybe(`opened-${NOT_YOURS.id}`)).toBeNull();
    expect(scrolledTo.mock.calls).toEqual([[`overlord-comment-${RESTART.id}`]]);
  });

  it("opens also one far down the list, and a deleted one", async () => {
    serveComments([...MANY, DELETED]);
    await visit("?comment=comment-0");
    expect(part("opened-comment-0")).toBeVisible();
    cleanup();
    await visit(`?comment=${DELETED.id}`);
    expect(opened(DELETED)).toBeVisible();
  });

  it("opens what waits for you when it names a form that a reload has closed", async () => {
    await visit("?comment=");
    expect(opened(NOT_YOURS)).toBeVisible();
    expect(address()).toBe(`?comment=${NOT_YOURS.id}`);
  });

  it("follows the comment that you open", async () => {
    const user = await visit(`?comment=${RESTART.id}`);
    await user.click(row(RED_TESTS));
    expect(address()).toBe(`?comment=${RED_TESTS.id}`);
    await user.click(row(RED_TESTS));
    expect(address()).toBe("");
    expect(maybe(`opened-${RED_TESTS.id}`)).toBeNull();
  });

  it("opens another comment when it changes, also one that the search hides", async () => {
    const user = await visit(`?comment=${RESTART.id}`);
    await user.type(part("search"), "restart");
    expect(listed()).toEqual([RESTART.id]);
    await act(async () =>
      window.history.replaceState(null, "", `?comment=${RED_TESTS.id}`)
    );
    expect(opened(RED_TESTS)).toBeVisible();
    expect(maybe(`opened-${RESTART.id}`)).toBeNull();
    expect(part("search")).toHaveValue("");
    expect(scrolledTo).toHaveBeenLastCalledWith(
      `overlord-comment-${RED_TESTS.id}`
    );
  });

  it("says when this project has no comment of that id", async () => {
    const user = await visit("?comment=long-gone");
    const gone = "This project has no comment with the id in the address.";
    expect(screen.getByText(gone)).toBeVisible();
    expect(listed()).toHaveLength(4);
    await user.click(row(RESTART));
    expect(screen.queryByText(gone)).toBeNull();
  });
});

describe("a comment that no run has read yet", () => {
  const before = { trigger: "Red tests are work left", action: "Before." };

  it("is marked until a run reads the version with its new text", async () => {
    serveComments([RED_TESTS, RESTART]);
    coord.comments.edit(RED_TESTS.id, before);
    const user = await visit();
    await waitFor(() =>
      expect(row(RED_TESTS)).toHaveTextContent("not read yet")
    );
    expect(row(RESTART)).not.toHaveTextContent("not read yet");
    await user.click(row(RED_TESTS));
    expect(opened(RED_TESTS)).toHaveTextContent(
      "No run has read it yet. The next one does."
    );

    serveActivity({ runs: [{ at: minutesAgo(1), rules: 1, comments: 2 }] });
    await readAgain(user);
    await waitFor(() =>
      expect(row(RED_TESTS)).not.toHaveTextContent("not read yet")
    );
  });

  it("is not guessed while the newest run has not recorded what it read", async () => {
    serveComments([RED_TESTS, RESTART]);
    coord.comments.edit(RED_TESTS.id, before);
    serveActivity({
      runs: [
        { at: minutesAgo(1), rules: null, comments: null },
        { at: minutesAgo(5), rules: 1, comments: 1 },
      ],
    });
    await visit();
    await settled();
    expect(part("state")).toHaveTextContent(
      "1 of the last 2 runs did not record it"
    );
    expect(row(RED_TESTS)).not.toHaveTextContent("not read yet");
  });

  it.each(["Try again", "Read the comments again"])(
    "is not guessed when the version that the runs read cannot be read, until “%s”",
    async (name) => {
      serveComments([RED_TESTS, RESTART]);
      coord.comments.edit(RED_TESTS.id, before);
      coord.comments.failOnce("version", httpError(502));
      const user = await visit();
      expect(
        await screen.findByText(
          "Which comments no run has read yet is not known."
        )
      ).toBeVisible();
      expect(row(RED_TESTS)).not.toHaveTextContent("not read yet");

      await user.click(screen.getByRole("button", { name }));
      await waitFor(() =>
        expect(row(RED_TESTS)).toHaveTextContent("not read yet")
      );
      expect(maybe("runs-again")).toBeNull();
    }
  );
});

describe("more comments than a run has space for", () => {
  const LONG = "It looks at the last message of the session first. ".repeat(
    250
  );

  it("marks those of which it reads only the title, and says why", async () => {
    const long = Array.from({ length: 4 }, (_, i) =>
      comment(`long-${i}`, `2027-01-0${i + 1}`, { action: LONG })
    );
    serveComments([...long, RESTART, NO_WORDS]);
    const user = await visit();
    expect(row({ id: "long-3" })).not.toHaveTextContent("read only as a title");
    for (const only of [RESTART, NO_WORDS]) {
      expect(row(only)).toHaveTextContent("read only as a title");
    }
    await user.click(row(NO_WORDS));
    expect(opened(NO_WORDS)).toHaveTextContent(
      "Runs read only its title: comments with words of yours come first, and fill the space they have."
    );
  });
});

describe("when something cannot be read", () => {
  it("says so instead of showing an empty list, and reads again when you ask", async () => {
    coord.comments.failOnce("read", httpError(502));
    const user = arrive();
    expect(
      await screen.findByText("Your comments could not be read.")
    ).toBeVisible();
    expect(maybe("state")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(listed()).toHaveLength(4));
  });

  it("says of which time the comments are when they could not be read again", async () => {
    serveComments(IN_FORCE);
    const user = await visit();
    coord.comments.failOnce("read", httpError(502));
    await readAgain(user);
    await waitFor(() =>
      expect(part("state")).toHaveTextContent(
        /^Nothing waited for you at 14:05\./
      )
    );
    expect(part("state")).toHaveAttribute("data-health-level", "amber");
    expect(listed()).toHaveLength(3);
  });

  it("keeps the comments and is not green without the records", async () => {
    serveComments(IN_FORCE);
    vi.mocked(fetchOverlordActivity).mockRejectedValue(httpError(502));
    const user = await visit();
    expect(part("state")).toHaveAttribute("data-health-level", "amber");
    expect(part("state")).toHaveTextContent(
      "Nothing waits for you. What the runs did could not be read." +
        "Not known whether runs read your comments."
    );
    await user.click(row(RESTART));
    expect(opened(RESTART)).toHaveTextContent(
      "How often runs used it is not known: the records could not be read."
    );

    serveActivity();
    await user.click(part("activity-again"));
    await waitFor(() =>
      expect(part("state")).toHaveAttribute("data-health-level", "green")
    );
  });

  it("names a rule by its id as long as the rules cannot be read, and still says that it disagrees", async () => {
    coord.rules.failOnce("read", httpError(502));
    const rule = PROOF.clause_id;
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
    const user = await visit(`?comment=${RESTART.id}`);
    expect(screen.getByText("The rules could not be read.")).toBeVisible();
    expect(row(RESTART)).toHaveTextContent("disagrees with a rule");
    expect(part("disagrees")).toHaveTextContent(rule);
    await user.click(part("rules-again"));
    await waitFor(() =>
      expect(part("disagrees")).toHaveTextContent(
        "A session is finished only when every item has proof"
      )
    );
  });

  it("says that a project has no comments yet, and lets you begin", async () => {
    serveComments([]);
    await visit();
    expect(screen.getByTestId("overlord-read-state")).toHaveTextContent(
      "There are no comments yet. Say what the overlord should have done, and every run reads it."
    );
    expect(part("add")).toBeEnabled();
    expect(maybe("search")).toBeNull();
    expect(maybe("headings")).toBeNull();
    expect(screen.queryByText(/^No comment/)).toBeNull();
  });
});

describe("on a phone", () => {
  beforeEach(() => setWidth(360));

  it("keeps the kinds and the search behind one button", async () => {
    const user = await visit();
    expect(part("add")).toBeVisible();
    expect(maybe("search")).toBeNull();
    await user.click(part("find"));
    await user.type(part("search"), "never done");
    expect(listed()).toEqual([RED_TESTS.id]);
    // It cannot be closed while it hides comments.
    expect(part("find")).toBeDisabled();
  });
});

describe("on a screen that has room for both", () => {
  beforeEach(() => {
    setWidth(2560);
    serveComments(IN_FORCE);
  });
  const beside = () => screen.getByRole("complementary");

  it("shows the opened comment beside the list, the first one on arrival", async () => {
    const user = await visit();
    expect(beside()).toHaveAccessibleName("The opened comment");
    expect(beside()).toContainElement(opened(RED_TESTS));
    await user.click(row(RESTART));
    expect(beside()).toContainElement(opened(RESTART));
    await user.click(row(RESTART));
    expect(beside()).toContainElement(opened(RESTART));
  });

  it("names the first one in the address as soon as you do something in it", async () => {
    const user = await visit();
    expect(address()).toBe("");
    await user.click(part("delete"));
    expect(address()).toBe(`?comment=${RED_TESTS.id}`);
  });

  it("opens the form of a new comment there too", async () => {
    const user = await visit();
    await user.click(part("add"));
    expect(beside()).toHaveAccessibleName("A new comment");
    expect(beside()).toContainElement(part("form"));
  });
});

describe("an open page", () => {
  const reads = () => coord.comments.requests().length;
  const comeBack = () =>
    act(async () => void document.dispatchEvent(new Event("visibilitychange")));

  it("reads again by itself, but never while you write", async () => {
    const user = await visit();
    const onArrival = reads();
    await comeBack();
    await waitFor(() => expect(reads()).toBeGreaterThan(onArrival));

    await user.click(part("add"));
    await user.type(field("Your comment"), "It asks first");
    const before = reads();
    await comeBack();
    expect(reads()).toBe(before);
    await user.click(part("cancel"));
    await comeBack();
    await waitFor(() => expect(reads()).toBeGreaterThan(before));
  });
});
