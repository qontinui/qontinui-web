/** The Activity page: how far back, what is new, the search, and the closed lists. */

import { screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  activityLine,
  activityOf,
  decisionId,
  followUpLine,
  mayNeedYouLine,
  minutesAgo,
  needsYouLine,
  question,
  sessionId,
} from "./__fixtures__/activity";
import {
  fetched,
  line,
  list,
  lists,
  maybe,
  opened,
  part,
  posted,
  row,
  rowsOf,
  serve,
  setUp,
  setWidth,
  tearDown,
  visit,
} from "./__fixtures__/activityPage";

const FOLLOW_UPS = [
  followUpLine(30, "done"),
  followUpLine(31, "open", { sentence: "Still to do: tidy the storehouse" }),
];
/** The colour of a line: who has to act. */
const attention = (n: number) => row(n).parentElement?.dataset.attention;
const OLDER = [mayNeedYouLine(40), mayNeedYouLine(41)];
const DAY = activityOf(
  [needsYouLine(1), activityLine(6), activityLine(7), ...FOLLOW_UPS],
  { may_need_you: OLDER }
);

const asked = () => fetched.mock.lastCall?.[0];
const button = (name: string | RegExp) => screen.getByRole("button", { name });
/** Coord is slow: the next read does not end. */
const neverAnswers = () =>
  fetched.mockReturnValueOnce(new Promise(() => undefined));
const wasHere = (minutes: number) =>
  localStorage.setItem(
    "qontinui.overlord.visit:t-page:activity:one",
    JSON.stringify({ seen: minutesAgo(minutes), since: null })
  );

beforeEach(() => {
  setUp();
  serve(DAY);
});
afterEach(tearDown);

describe("how far back", () => {
  it("reads another window, and says which one you see until it is there", async () => {
    const user = await visit();
    neverAnswers();
    await user.click(button("7 days"));
    expect(button("7 days")).toHaveAttribute("aria-pressed", "true");
    expect(asked()).toMatchObject({ hours: 168 });
    expect(
      screen.getByText(
        "Reading the last 7 days. Until then you see the last 24 hours."
      )
    ).toBeInTheDocument();
  });

  it("does not blame a read that has only begun for the failure before it", async () => {
    const user = await visit();
    fetched.mockRejectedValueOnce(new Error("coord is busy"));
    await user.click(button("Read the records again"));
    expect(await screen.findByText("coord is busy")).toBeInTheDocument();
    neverAnswers();
    await user.click(button("7 days"));
    expect(screen.queryByText("coord is busy")).toBeNull();
    expect(screen.getByText(/^Reading the last 7 days\./)).toBeInTheDocument();
  });

  it("offers only what coord can answer", async () => {
    serve({ ...DAY, longest: 168 });
    await visit();
    expect(
      within(part("window"))
        .getAllByRole("button")
        .map((b) => b.textContent)
    ).toEqual(["24 hours", "7 days"]);
  });

  it("looks at the longest window when nothing was done in this one", async () => {
    serve(activityOf([]));
    const user = await visit();
    expect(
      screen.getByText(
        "The overlord looked at no session in the last 24 hours."
      )
    ).toBeInTheDocument();
    await user.click(button("Look at the last 30 days"));
    expect(asked()).toMatchObject({ hours: 720 });
  });
});

describe("what is new since your last visit", () => {
  const before = { at: minutesAgo(4 * 24 * 60) };

  it("is shown in a window that reaches back to it, beside all that needs you", async () => {
    wasHere(3 * 24 * 60);
    serve(
      activityOf([
        activityLine(6),
        activityLine(7, before),
        needsYouLine(1, before),
      ])
    );
    const user = await visit();
    expect(rowsOf("finished")).toHaveLength(2);
    await user.click(button("New since Friday 14:05"));
    expect(part("since")).toHaveAttribute("aria-pressed", "true");
    expect(asked()).toMatchObject({ hours: 168 });
    expect(rowsOf("finished")).toHaveLength(1);
    expect(rowsOf("needs_you")).toHaveLength(1);
  });

  it("is switched off when you choose how far back", async () => {
    wasHere(3 * 24 * 60);
    const user = await visit();
    await user.click(part("since"));
    expect(button("7 days")).toHaveAttribute("aria-pressed", "true");
    await user.click(button("24 hours"));
    expect(part("since")).toHaveAttribute("aria-pressed", "false");
    expect(button("24 hours")).toHaveAttribute("aria-pressed", "true");
    expect(asked()).toMatchObject({ hours: 24 });
  });

  it("is not offered on the first visit", async () => {
    await visit();
    expect(maybe("since")).toBeNull();
  });
});

describe("the search", () => {
  it("looks into every list, and each says how many fit", async () => {
    const user = await visit();
    await user.type(part("search"), "old server");
    expect(lists()).toEqual(["may_need_you", "follow_ups"]);
    expect(list("may_need_you")).toHaveTextContent("May need you: 2 of 2 fit");
    await user.type(part("search"), ` ${sessionId(41)}`);
    expect(list("may_need_you")).toHaveTextContent("May need you: 1 of 2 fits");
  });

  it("reads the follow-ups, and says so before it says that nothing fits", async () => {
    const user = await visit();
    expect(asked()).toMatchObject({ follow_ups: false });
    neverAnswers();
    await user.type(part("search"), "storehouse");
    expect(asked()).toMatchObject({ follow_ups: true });
    expect(
      screen.getByText(
        "Nothing fits “storehouse” in the last 24 hours so far. The follow-ups are still being read."
      )
    ).toBeInTheDocument();
    expect(list("follow_ups")).toHaveTextContent("still to be searched");

    await user.click(button("Read the records again"));
    await waitFor(() =>
      expect(list("follow_ups")).toHaveTextContent(
        "Work that was to start by itself and did not: 1 of 2 fits"
      )
    );
    expect(screen.queryByText(/^Nothing fits/)).toBeNull();
  });

  it("says that nothing fits once it has looked everywhere, and shows all again", async () => {
    const user = await visit();
    await user.type(part("search"), "no such thing");
    expect(
      await screen.findByText(
        "Nothing fits “no such thing” in the last 24 hours."
      )
    ).toBeInTheDocument();
    await user.click(button("Show all"));
    expect(part("search")).toHaveValue("");
    expect(rowsOf("needs_you")).toHaveLength(1);
  });

  it("finds a decision by its id, and the second question of a session", async () => {
    const second = question(2, { text: "May the old key be deleted?" });
    serve(
      activityOf([
        needsYouLine(1, { questions: [question(1), second] }),
        activityLine(6),
      ])
    );
    const user = await visit();
    await user.type(part("search"), decisionId(6));
    expect(lists()).toEqual(["finished"]);
    await user.clear(part("search"));
    await user.type(part("search"), "old key");
    expect(lists()).toEqual(["needs_you"]);
  });

  it("names in the field what it covers, on a phone in one word", async () => {
    await visit();
    expect(part("search")).toHaveAttribute(
      "placeholder",
      "Search by name, words or id"
    );
    setWidth(360);
    expect(part("search")).toHaveAttribute("placeholder", "Search");
  });
});

describe("what may need you", () => {
  const sentence =
    "2 sessions may need you: no question is on record, and the last look is older than a day";

  it("stands closed after what needs you, and is amber, not red", async () => {
    const user = await visit();
    expect(rowsOf("may_need_you")).toEqual([]);
    await user.click(button(sentence));
    expect(row(40)).toHaveTextContent(
      "Waiting for you: whether the old server may gono question on record25 Nov"
    );
    expect([attention(1), attention(40)]).toEqual(["author", "waiting"]);
  });

  it("is settled with one press, and the line stays until you leave it", async () => {
    const user = await visit();
    await user.click(button(sentence));
    // As the server does: a decision with your verdict may not need you any more.
    posted.mockImplementationOnce(async () => {
      serve({ ...DAY, may_need_you: [mayNeedYouLine(41)] });
      return { recorded_at: new Date().toISOString(), note_stored: true };
    });
    await user.click(part(`settled-${decisionId(40)}`));
    await waitFor(() =>
      expect(opened(40)).toHaveTextContent(
        "Stored: it no longer waits for you."
      )
    );
    await waitFor(() => expect(part("state")).toHaveTextContent("1 more may"));
    expect(line(40)).toHaveTextContent("You settled it");
    expect(attention(40)).toBe("none");
    expect(posted).toHaveBeenCalledOnce();

    await user.click(row(41));
    expect(maybe(`row-${decisionId(40)}`)).toBeNull();
    expect(rowsOf("may_need_you")).toHaveLength(1);
  });
});

describe("the follow-ups", () => {
  const sentence = "Work that was to start by itself and did not: 2 follow-ups";

  it("are read only when you open them", async () => {
    const user = await visit();
    expect(asked()).toMatchObject({ follow_ups: false });
    neverAnswers();
    await user.click(button(sentence));
    expect(asked()).toMatchObject({ follow_ups: true });
    expect(list("follow_ups")).toHaveTextContent(
      "What became of them: 1 still open, 1 done."
    );
    expect(list("follow_ups")).toHaveTextContent("Reading the follow-ups…");

    await user.click(button("Read the records again"));
    await waitFor(() => expect(rowsOf("follow_ups")).toHaveLength(2));
    expect(row(30)).toHaveTextContent(/send the newsletterdone/);
    expect(row(31)).toHaveTextContent(/tidy the storehousestill open/);
  });

  it("are not an empty list when they cannot be read", async () => {
    const user = await visit();
    fetched.mockRejectedValue(new Error("coord is busy"));
    await user.click(button(sentence));
    await waitFor(() =>
      expect(list("follow_ups")).toHaveTextContent(
        "The follow-ups could not be read."
      )
    );
  });
});
