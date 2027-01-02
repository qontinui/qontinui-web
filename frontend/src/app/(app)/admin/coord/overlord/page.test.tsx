/**
 * /admin/coord/overlord: what you see first, and what the page says when it cannot
 * know something. What each text says is pinned in `_lib/*.test.ts`; here it stands
 * in its place, and the page reads what it needs for it.
 */

import { render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  activityLine,
  activityOf,
  decisionId,
  followUpLine,
  mayNeedYouLine,
  messageLine,
  minutesAgo,
  needsYouLine,
  part as withPart,
  sessionId,
  unreadableLine,
  wentOnLine,
  workLeftLine,
  wrongFinish,
} from "./__fixtures__/activity";
import {
  fetched,
  isBefore,
  list,
  lists,
  part,
  row,
  rowsOf,
  scrolledTo,
  serve,
  setUp,
  setWidth,
  spawned,
  tearDown,
  visit,
} from "./__fixtures__/activityPage";
import { coord } from "./_shared/__fixtures__/twoDocuments";
import OverlordActivityPage from "./page";

/** Two or more lines of every kind; the ten finishes are more than a list shows. */
const DAY = activityOf(
  [
    needsYouLine(1),
    messageLine(2),
    wentOnLine(3),
    workLeftLine(4, "note"),
    workLeftLine(5, "nobody"),
    unreadableLine(6),
    ...Array.from({ length: 10 }, (_, i) => activityLine(10 + i)),
    followUpLine(30, "done"),
    followUpLine(31, "open"),
  ],
  { may_need_you: [mayNeedYouLine(40), mayNeedYouLine(41)] }
);

beforeEach(() => {
  setUp();
  serve(DAY);
});
afterEach(tearDown);

describe("the first screen", () => {
  it("says what needs you and whether the overlord works, then shows the lists in their order", async () => {
    render(<OverlordActivityPage />);
    expect(part("state")).toHaveTextContent("Reading the records…");
    await waitFor(() =>
      expect(part("state")).toHaveTextContent(
        "1 session needs you, and 2 more may."
      )
    );
    expect(part("state")).toHaveTextContent(
      "Last look 1 minute ago (workbench). As of 14:02."
    );
    expect(
      within(part("state"))
        .getAllByRole("button")
        .map((badge) => badge.textContent)
    ).toEqual([
      "needs you 1",
      "may need you 2",
      "told to go on 1",
      "went on by itself 1",
      "work left 2",
      "could not be read 1",
      "finished 10",
      "follow-ups 2",
    ]);
    expect(lists()).toEqual([
      "needs_you",
      "may_need_you",
      "messages",
      "went_on",
      "work_left",
      "unreadable",
      "finished",
      "follow_ups",
    ]);
    expect(
      screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent)
    ).toEqual([
      "Needs you 1",
      "Told to go on 1",
      "Went on by itself 1",
      "Work left 2, nobody moves 2 of them",
      "Could not be read 1",
      "Finished 10",
    ]);
    expect(isBefore(part("window"), list("needs_you"))).toBe(true);
  });

  it("shows the question that waits, the advice, and the way to answer it", async () => {
    await visit();
    expect(row(1)).toHaveTextContent(
      "Made-up work 1Which account pays for the new server?Recommended: The shared one.waits since 14:04"
    );
    expect(
      within(list("needs_you")).getByRole("link", { name: "Answer" })
    ).toHaveAttribute("href", expect.stringContaining("/coord/questions/"));
  });

  it("shows the first lines of a list, and the rest when asked", async () => {
    const user = await visit();
    expect(rowsOf("finished")).toHaveLength(8);
    await user.click(
      within(list("finished")).getByRole("button", { name: "Show 2 more" })
    );
    expect(rowsOf("finished")).toHaveLength(10);
  });

  it("goes from a badge to its list, and opens that when it is closed", async () => {
    const user = await visit();
    const badge = (name: string) =>
      within(part("state")).getByRole("button", { name });
    await user.click(badge("work left 2"));
    expect(scrolledTo).toHaveBeenLastCalledWith("overlord-work_left");
    await user.click(badge("may need you 2"));
    expect(scrolledTo).toHaveBeenLastCalledWith("overlord-may_need_you");
    expect(rowsOf("may_need_you")).toHaveLength(2);
  });

  it("puts what needs you before the tools on a phone, and all the numbers into one sentence", async () => {
    setWidth(360);
    await visit();
    expect(isBefore(list("may_need_you"), part("window"))).toBe(true);
    expect(rowsOf("finished")).toHaveLength(3);
    expect(within(part("state")).queryAllByRole("button")).toEqual([]);
    expect(part("state")).toHaveTextContent(
      "Last 24 hours: 10 finished, 2 with work left, 1 told to go on, 1 went on by itself, 1 could not be read, 2 follow-ups."
    );
  });

  it("leaves out a list without lines, and says that nothing needs you", async () => {
    serve(activityOf([activityLine(6)]));
    await visit();
    expect(part("state")).toHaveTextContent("Working. Nothing needs you.");
    expect(lists()).toEqual(["finished"]);
  });

  it("names the part of the overlord that is late", async () => {
    const parts = withPart("daily_check", { state: "late" });
    serve(activityOf([activityLine(6)], { parts }));
    await visit();
    expect(part("state")).toHaveTextContent(
      "The daily check of finishes is late. Nothing needs you."
    );
  });

  it("says “at least” everywhere when a part could not be read", async () => {
    serve({ ...DAY, complete: false, gap: "Two of five pages are missing." });
    await visit();
    expect(part("state")).toHaveTextContent(
      "At least 1 session needs you, and 2 more may."
    );
    expect(part("state")).toHaveTextContent("Two of five pages are missing.");
    expect(
      screen.getByRole("button", { name: "finished at least 10" })
    ).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { name: "Finished at least 10" })
    ).toBeInTheDocument();
  });
});

describe("when something cannot be read", () => {
  it("says that nothing is known, shows no number and no empty list, and tries again", async () => {
    fetched.mockRejectedValue(new Error("coord is busy"));
    const user = await visit();
    expect(part("state")).toHaveTextContent(
      "Not known: the records could not be read."
    );
    expect(screen.getByText("coord is busy")).toBeInTheDocument();
    expect(part("checks")).toHaveTextContent(
      "How many finishes were checked, and how many were wrong, is not known."
    );
    expect(lists()).toEqual([]);
    expect(screen.queryByText(/looked at no session/)).toBeNull();
    await user.click(
      within(part("runs")).getByRole("button", { name: /^What runs/ })
    );
    expect(
      within(part("runs")).getAllByText(/Last run: not known\./)
    ).toHaveLength(5);

    serve(DAY);
    await user.click(part("read-again"));
    await waitFor(() =>
      expect(part("state")).toHaveTextContent("1 session needs you")
    );
    expect(screen.queryByText("coord is busy")).toBeNull();
  });

  it("says in plain words that there is no connection, and the browser's words in small print", async () => {
    fetched.mockRejectedValue(new TypeError("Failed to fetch"));
    await visit();
    expect(screen.getByText("No connection to the server.")).not.toHaveClass(
      "text-xs"
    );
    expect(screen.getByText("Failed to fetch")).toHaveClass("text-xs");
  });

  it("keeps the last answer, and says how old it is", async () => {
    const user = await visit();
    fetched.mockRejectedValue(new Error("coord is busy"));
    await user.click(
      screen.getByRole("button", { name: "Read the records again" })
    );
    await waitFor(() =>
      expect(part("state")).toHaveTextContent(
        "The last refresh failed: this is how it stood at 14:02."
      )
    );
    expect(rowsOf("finished")).toHaveLength(8);
  });

  it("does not know the checks when only they are missing", async () => {
    serve({ ...DAY, checks: null });
    await visit();
    expect(part("checks")).toHaveTextContent("is not known.");
    expect(part("state")).toHaveTextContent("1 session needs you");
  });

  it("says once above the lists that your answers may be missing in them", async () => {
    coord.comments.failOnce("clauses", new Error("coord is busy"));
    const user = await visit();
    const words =
      /^Your comments could not be read, so a line below may not say/;
    expect(await screen.findByText(words)).toBeInTheDocument();
    expect(isBefore(screen.getByText(words), list("needs_you"))).toBe(true);
    await user.click(part("comments-again"));
    await waitFor(() => expect(screen.queryByText(words)).toBeNull());
  });
});

describe("the line on checks", () => {
  it("lists the wrong finishes, and starts a new look at one of them", async () => {
    serve({
      ...DAY,
      checks: DAY.checks && {
        ...DAY.checks,
        wrong_ones: [
          wrongFinish(1),
          wrongFinish(2, { looked_again_at: minutesAgo(60) }),
          wrongFinish(3, { said_right: true }),
        ],
      },
    });
    const user = await visit();
    await user.click(
      within(part("checks")).getByRole("button", {
        name: "256 finishes checked by the daily check or by you, 7 wrong; 650 older than 72 hours not checked yet. Last daily check today.",
      })
    );
    const items = within(part("checks")).getAllByRole("listitem");
    expect(items.map((item) => item.textContent)).toEqual([
      "Made-up work 1It had overlooked work that was still open: sign the releaseFinished 25 December. Found wrong by the daily check: 30 December. Nobody has looked at it again.Look at this session again",
      expect.stringMatching(/Looked at again: today\.$/),
      expect.stringMatching(/You said that it was right\.$/),
    ]);

    await user.click(part(`look-again-${decisionId(1)}`));
    expect(await screen.findByText(/^A session has started\./)).toBeVisible();
    expect(spawned).toHaveBeenCalledWith(
      expect.objectContaining({
        initial_prompt: `/next-move ${sessionId(1)}\n\nThe daily check found that this session still had work to do. It says: It had overlooked work that was still open: sign the release`,
      }),
      { tenant: "t-page" }
    );
  });
});

describe("the end of the page", () => {
  it("names each part with its switch, and the sessions that are never shown", async () => {
    const user = await visit();
    await user.click(
      screen.getByRole("button", {
        name: "What runs, and how to switch it off",
      })
    );
    const parts = within(part("runs")).getAllByRole("listitem");
    expect(parts).toHaveLength(6);
    expect(parts[1]).toHaveTextContent(
      /^Half-hourly check of closed sessions.*Last run 20 minutes ago\./
    );
    expect(
      screen.getByRole("link", { name: "Open Unfinished Sessions" })
    ).toHaveAttribute("href", "/admin/coord/unfinished");
    expect(screen.getByText(/set to “Hands off”/)).toBeInTheDocument();
  });
});
