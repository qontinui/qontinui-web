/**
 * The Activity page for a member of the project who does not administer it:
 * everything can be read, and nothing can be changed.
 */

import { render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  activityLine,
  activityOf,
  decisionId,
  finishCheck,
  followUpLine,
  mayNeedYouLine,
  messageLine,
  needsYouLine,
  unreadableLine,
  wentOnLine,
  workLeftLine,
  wrongFinish,
} from "./__fixtures__/activity";
import { commentEntry } from "./__fixtures__/comment";
import {
  fetched,
  line,
  open,
  opened,
  part,
  posted,
  row,
  serve,
  setUp,
  spawned,
  tearDown,
  visit,
} from "./__fixtures__/activityPage";
import { arriveAt } from "./_shared/__fixtures__/navigation";
import { readAs } from "./_shared/__fixtures__/reader";
import { coord } from "./_shared/__fixtures__/twoDocuments";
import {
  changing,
  emptyBoxes,
  pressAll,
  settled,
} from "./_shared/__fixtures__/walk";
import { ACTIVITY_PAGE } from "./_shared/links";
import OverlordActivityPage from "./page";

const MISSED = "It had overlooked work that was still open: the release";
/** One line of every kind that the page shows in its own way. */
const LINES = [
  needsYouLine(1),
  messageLine(2),
  wentOnLine(3),
  workLeftLine(4, "nobody"),
  unreadableLine(5),
  activityLine(6, { check: finishCheck({ wrong: true, missed: MISSED }) }),
  activityLine(7),
  activityLine(8, { session: { id: null, coord_id: null, title: null } }),
  followUpLine(30, "open"),
];

const note = () => screen.queryByTestId("overlord-member-note");
const answerLinks = () =>
  document.querySelectorAll("a[href*='/coord/questions/']");
/** The room that a row keeps for its buttons on a phone. */
const ROOM_FOR_BUTTONS = /\bpr-(18|34|42)\b/;

beforeEach(() => {
  setUp();
  const comment = commentEntry({ decision: decisionId(7) });
  coord.comments.serve("The comments.", [comment.clause]);
  const activity = activityOf(LINES, { may_need_you: [mayNeedYouLine(40)] });
  const { checks } = activity;
  serve({
    ...activity,
    checks: checks && { ...checks, wrong_ones: [wrongFinish(50)] },
  });
  readAs("developer");
});
afterEach(tearDown);

describe("a member of the project", () => {
  it("can press every button, and none changes anything", async () => {
    await visit();
    expect(note()).toHaveTextContent(
      "You read this page as a member of the project."
    );
    const rows = [...LINES, mayNeedYouLine(40)].map(
      ({ id }) => `overlord-activity-row-${id}`
    );
    expect(await pressAll()).toEqual(
      expect.arrayContaining([...rows, "7 days", "Read the records again"])
    );
    expect(posted).not.toHaveBeenCalled();
    expect(spawned).not.toHaveBeenCalled();
    expect(coord.comments.sent()).toEqual([]);
  });

  it("reads what was asked, found and said, without a gap where the buttons would be", async () => {
    const user = await visit();
    expect(row(1)).toHaveTextContent("Which account pays for the new server?");
    expect(line(6)).toHaveTextContent("Found wrong by the daily check");
    expect(line(7)).toHaveTextContent("You said: it still had work to do");
    for (const n of [1, 2, 3, 4, 5, 6, 7, 8]) {
      await open(user, n);
      expect(emptyBoxes(opened(n))).toEqual([]);
      expect(changing()).toEqual([]);
      expect(answerLinks()).toHaveLength(0);
    }
    expect(document.body.innerHTML).not.toMatch(ROOM_FOR_BUTTONS);
  });

  it("sees no button for an instant while their projects are still read", async () => {
    readAs("developer", { loading: true });
    arriveAt(ACTIVITY_PAGE);
    const { rerender } = render(<OverlordActivityPage />);
    await settled();
    expect(fetched).toHaveBeenCalled();
    expect(changing()).toEqual([]);
    expect(part("state")).toHaveTextContent("Reading the records…");

    readAs("developer");
    rerender(<OverlordActivityPage />);
    await settled();
    expect(row(1)).toBeVisible();
    expect(note()).toBeVisible();
  });
});

describe("an administrator", () => {
  it("has the buttons, and a way to each question", async () => {
    readAs("admin");
    await visit();
    expect(note()).toBeNull();
    expect(answerLinks()).toHaveLength(1);
    expect(document.body.innerHTML).toMatch(ROOM_FOR_BUTTONS);
    await expect(pressAll()).rejects.toThrow("Changes something");
  });
});
