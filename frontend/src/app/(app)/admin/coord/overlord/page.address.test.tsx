/** The Activity page: which line is open, and the address that leads to it. */

import { cleanup, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { OverlordActivity } from "@/lib/api/operations/overlordActivity";
import {
  activityLine,
  activityOf,
  decisionId,
  followUpLine,
  mayNeedYouLine,
  minutesAgo,
  needsYouLine,
  sessionId,
} from "./__fixtures__/activity";
import {
  fetched,
  listed,
  maybe,
  open,
  opened,
  part,
  posted,
  row,
  rowsOf,
  scrolledTo,
  serve,
  setUp,
  setWidth,
  tearDown,
  visit,
} from "./__fixtures__/activityPage";
import { wireDecision, wirePage } from "./__fixtures__/record";
import { ACTIVITY_PAGE, decisionHref } from "./_shared/links";

const FINISHED = Array.from({ length: 10 }, (_, i) => activityLine(10 + i));
const DAY = activityOf([needsYouLine(1), ...FINISHED], {
  may_need_you: [mayNeedYouLine(40)],
});

const isOpen = (n: number) => maybe(`opened-${decisionId(n)}`) !== null;
const asked = () => fetched.mock.lastCall?.[0];

beforeEach(() => {
  setUp();
  serve(DAY);
});
afterEach(tearDown);

describe("a line that you open", () => {
  it("stands in the address, and a reload opens it again", async () => {
    const user = await visit();
    await open(user, 12);
    expect(window.location.search).toBe(
      `?decision=${decisionId(12)}&session=${sessionId(12)}`
    );
    const address = window.location.href;
    cleanup();
    await visit(address);
    expect(isOpen(12)).toBe(true);
  });

  it("leaves the address when you close it", async () => {
    const user = await visit();
    await open(user, 12);
    await user.click(row(12));
    expect(isOpen(12)).toBe(false);
    expect(window.location.href).toMatch(/\/coord\/overlord$/);
  });

  it("shows before you press it that it opens, and then its whole name", async () => {
    const user = await visit();
    const name = within(row(12)).getByText("Made-up work 12");
    expect(name).toHaveClass("line-clamp-1");
    expect(row(12)).toHaveClass("cursor-pointer");
    expect(row(12).querySelector("svg")).not.toBeNull();
    await open(user, 12);
    expect(name).not.toHaveClass("line-clamp-1");
    expect(row(12)).toHaveAttribute("aria-expanded", "true");
  });
});

describe("an address that names a decision", () => {
  it("opens it, also one that the first lines leave out", async () => {
    await visit(decisionHref(decisionId(19)));
    expect(isOpen(19)).toBe(true);
    expect(rowsOf("finished")).toHaveLength(10);
    expect(scrolledTo).toHaveBeenCalledWith(`overlord-line-${decisionId(19)}`);
  });

  it("opens the closed list in which it stands", async () => {
    await visit(decisionHref(decisionId(40)));
    expect(isOpen(40)).toBe(true);
    expect(asked()).toMatchObject({ hours: 24 });
  });

  it("looks further back, and among the follow-ups, before it says anything", async () => {
    // The same session has a line of its own, which is not the one asked for.
    const { session } = activityLine(12);
    const asks = followUpLine(30, "done", { session });
    serve(activityOf([...DAY.lines, asks]));
    await visit(decisionHref(decisionId(30), session.id));
    await waitFor(() => expect(isOpen(30)).toBe(true));
    expect(asked()).toMatchObject({ hours: 720, follow_ups: true });
    expect(screen.queryByText(/The decision you came for/)).toBeNull();
  });

  it("opens the newest look when the session was looked at again since", async () => {
    const before = wireDecision(99, { observed_at: minutesAgo(600) });
    listed.mockResolvedValue(wirePage([wireDecision(12), before]));
    await visit(decisionHref(decisionId(99), sessionId(12)));
    await waitFor(() =>
      expect(opened(12)).toHaveTextContent(
        "The overlord has looked at this session again since the decision you came for. That one is under “Earlier looks”."
      )
    );
  });

  it("says so when the decision is listed nowhere", async () => {
    await visit(decisionHref(decisionId(99)));
    expect(
      await screen.findByText(
        "The decision you came for is not listed here. It is older than the last 30 days, or the overlord has looked at that session again since."
      )
    ).toBeInTheDocument();
  });

  it("does not take over when you have opened something else meanwhile", async () => {
    let answer = (_activity: OverlordActivity) => {};
    fetched
      .mockResolvedValueOnce(DAY)
      .mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    const user = await visit(decisionHref(decisionId(5)));
    await open(user, 12);
    answer({ ...DAY, hours: 720, lines: [activityLine(5), ...DAY.lines] });
    await waitFor(() => expect(row(5)).toBeInTheDocument());
    expect(isOpen(12)).toBe(true);
    expect(isOpen(5)).toBe(false);
  });
});

describe("on a large screen", () => {
  const panel = () =>
    within(screen.getByRole("complementary", { name: "The opened session" }));

  it("shows the topmost line beside the list, and then the one you choose", async () => {
    setWidth(2560);
    const user = await visit();
    expect(
      panel().getByTestId(`overlord-activity-opened-${decisionId(1)}`)
    ).toBeInTheDocument();
    expect(window.location.search).toBe("");
    await user.click(row(12));
    expect(panel().getByRole("heading", { level: 2 })).toHaveTextContent(
      "Made-up work 12"
    );
    expect(window.location.search).toContain(decisionId(12));
    // A second press does not close it: some line is always open here.
    await user.click(row(12));
    expect(isOpen(12)).toBe(true);
  });

  it("stays with the line that opened by itself once you have pressed something in it", async () => {
    setWidth(2560);
    serve(activityOf([activityLine(12)]));
    const user = await visit();
    await waitFor(() => expect(part(`right-${decisionId(12)}`)).toBeEnabled());
    posted.mockImplementationOnce(async () => {
      serve(activityOf([activityLine(5), activityLine(12)]));
      return { recorded_at: new Date().toISOString(), note_stored: true };
    });
    await user.click(part(`right-${decisionId(12)}`));
    await waitFor(() => expect(row(5)).toBeInTheDocument());
    expect(opened(12)).toHaveTextContent("Stored: you agreed.");
  });

  it("opens no line by itself where there is no room beside the list", async () => {
    await visit(ACTIVITY_PAGE);
    expect(screen.queryAllByTestId(/^overlord-activity-opened-/)).toEqual([]);
  });
});
