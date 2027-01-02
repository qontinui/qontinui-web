/**
 * The Activity page: "Right", "Wrong", "Take back", and a new look. What is sent for
 * each answer is pinned in `_hooks/useCorrections.test.ts`.
 */

import { screen, waitFor, within } from "@testing-library/react";
import type { UserEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { OverlordActivity } from "@/lib/api/operations/overlordActivity";
import {
  activityLine,
  activityOf,
  decisionId,
  finishCheck,
  minutesAgo,
  needsYouLine,
  sessionId,
} from "./__fixtures__/activity";
import { commentEntry, commentOnTwo } from "./__fixtures__/comment";
import {
  fetched,
  line,
  listed,
  maybe,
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
import { wireDecision, wirePage } from "./__fixtures__/record";
import { httpError } from "./_rules/__fixtures__/fakeCoord";
import { asksBeforeYouLeave } from "./_shared/__fixtures__/navigation";
import { coord } from "./_shared/__fixtures__/twoDocuments";

const ID = decisionId(1);
const PROMISE =
  "Stored. From the next run on, every run is told to decide such cases the way you say here.";

const form = () => within(part("form"));
const button = (name: string) =>
  within(opened(1)).getByRole("button", { name });
const field = () => form().getByRole("textbox");
const choose = (user: UserEvent, name: string) =>
  user.click(form().getByRole("radio", { name }));
const again = (user: UserEvent) =>
  user.click(screen.getByRole("button", { name: "Read the records again" }));

/** The page with these lines, and line 1 open. */
async function openFirst(...lines: OverlordActivity["lines"]) {
  serve(activityOf(lines.length > 0 ? lines : [activityLine(1)]));
  const user = await visit();
  await open(user, 1);
  return user;
}

/** The form of line 1, with this in it. */
async function write(user: UserEvent, answer: string, words: string) {
  await user.click(part(`wrong-${ID}`));
  await choose(user, answer);
  if (words) await user.type(field(), words);
}

beforeEach(setUp);
afterEach(tearDown);

describe("“Right”", () => {
  it("is stored, and stands on the line in place of “Wrong”", async () => {
    const user = await openFirst();
    expect(opened(1)).toHaveTextContent(
      "“Right” stores with the decision that you agree."
    );
    await user.click(button("Right"));
    await waitFor(() => expect(line(1)).toHaveTextContent("You agreed"));
    expect(opened(1)).toHaveTextContent("Stored: you agreed.");
    expect(maybe(`wrong-${ID}`)).toBeNull();
    expect(posted).toHaveBeenCalledOnce();
    expect(coord.comments.sent()).toEqual([]);
  });

  it("says that your word counts more than the daily check", async () => {
    const check = finishCheck({ wrong: true, missed: "the release" });
    await openFirst(activityLine(1, { check }));
    expect(opened(1)).toHaveTextContent(
      "“Right” stores that the finish was right. The next daily check takes your word over."
    );
  });

  it("is called “Right to ask me” where the session waits for you", async () => {
    await openFirst(needsYouLine(1));
    expect(button("Right to ask me")).toBeEnabled();
    expect(button("Wrong to ask me")).toBeEnabled();
    expect(part(`wrong-${ID}`)).toHaveTextContent(/^Wrong to ask$/);
    expect(opened(1)).toHaveTextContent(
      "These two only judge that it asked. To decide, press “Answer”."
    );
  });
});

describe("“Wrong”", () => {
  it("asks what was wrong, sends it, and offers a new look", async () => {
    const user = await openFirst();
    await user.click(part(`wrong-${ID}`));
    expect(part("form")).toHaveFocus();
    expect(
      form()
        .getAllByRole("radio")
        .map((r) => r.getAttribute("value"))
    ).toEqual(["work_left", "needs_you", "next_step_wrong", "something_else"]);
    expect(part("form")).toHaveTextContent(
      "The session itself is not changed. After sending you can have it looked at again."
    );
    await user.click(button("Send"));
    expect(form().getByRole("alert")).toHaveTextContent(
      "Choose what was wrong."
    );
    expect(posted).not.toHaveBeenCalled();

    await choose(user, "It still had work to do");
    await user.click(button("Send"));
    await waitFor(() =>
      expect(line(1)).toHaveTextContent("You said: it still had work to do")
    );
    expect(maybe("form")).toBeNull();
    expect(opened(1)).toHaveTextContent(PROMISE);
    expect(posted).toHaveBeenCalledOnce();
    expect(coord.comments.sent()).toHaveLength(1);

    expect(opened(1)).toHaveTextContent("/finish-session --undo");
    await user.click(button("Look at this session again"));
    expect(await screen.findByText(/^A session has started\./)).toBeVisible();
    expect(screen.getByRole("link", { name: "Open it" })).toHaveAttribute(
      "href",
      "/admin/coord/agents/the-new-run"
    );
  });

  it("offers a new look also when the session had needed you", async () => {
    const user = await openFirst();
    await write(user, "It needed a decision from me", "");
    await user.click(button("Send"));
    await user.click(
      await within(opened(1)).findByRole("button", {
        name: "Look at this session again",
      })
    );
    await waitFor(() => expect(spawned).toHaveBeenCalledOnce());
    expect(spawned.mock.calls[0]?.[0]).toMatchObject({
      initial_prompt: expect.stringContaining(
        "The operator says that this session needed a decision from them."
      ),
    });
  });

  it("gives the command, and the computer, when no session can start", async () => {
    listed.mockResolvedValue(
      wirePage([wireDecision(1, { recorded_by_device_id: null })])
    );
    const check = finishCheck({ wrong: true });
    const user = await openFirst(activityLine(1, { check }));
    await user.click(button("Look at this session again"));
    await waitFor(() =>
      expect(opened(1)).toHaveTextContent(
        `No session was started. The record does not say which computer judged it. You can start it yourself: type this into a session on the computer workbench./next-move ${sessionId(1)}`
      )
    );
    expect(spawned).not.toHaveBeenCalled();
  });

  it("needs your words for “Something else”, and no more than 2,000 characters", async () => {
    const user = await openFirst();
    await write(user, "Something else", "");
    await user.click(button("Send"));
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Write what was wrong."
    );
    await user.click(field());
    await user.paste("x".repeat(2001));
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Shorten your comment: it has 2,001 characters, 2,000 are possible."
    );
    await user.keyboard("{Backspace}");
    await user.click(button("Send"));
    await waitFor(() => expect(coord.comments.sent()).toHaveLength(1));
    expect(posted).not.toHaveBeenCalled();
  });

  it("says before you send it that a project without comments keeps only the verdict", async () => {
    coord.comments.serveNothing();
    const user = await openFirst();
    await user.click(part(`wrong-${ID}`));
    expect(part("form")).toHaveTextContent(
      "This project keeps no comments. Your answer is stored with the decision, and the next runs do not read it."
    );
    expect(form().queryByRole("radio", { name: "Something else" })).toBeNull();
    await choose(user, "It still had work to do");
    await user.click(button("Send"));
    await waitFor(() =>
      expect(opened(1)).toHaveTextContent(
        "Your answer is stored with the decision."
      )
    );
    expect(coord.comments.sent()).toEqual([]);
  });
});

describe("an answer that did not arrive", () => {
  const DOWN = httpError(503, { detail: { error: "coord_unreachable" } });

  it("is sent again, and only the half that is missing", async () => {
    posted.mockRejectedValueOnce(DOWN);
    const user = await openFirst();
    await write(user, "It still had work to do", "");
    await user.click(button("Send"));
    await waitFor(() =>
      expect(opened(1)).toHaveTextContent(
        "Your answer was not stored: coord could not be reached."
      )
    );
    expect(opened(1)).toHaveTextContent("Your comment is stored.");
    await user.click(button("Try again"));
    await waitFor(() =>
      expect(opened(1)).not.toHaveTextContent("was not stored")
    );
    expect(posted).toHaveBeenCalledTimes(2);
    expect(coord.comments.sent()).toHaveLength(1);
  });

  it("stays in the form, whose “Send” sends what stands there now", async () => {
    posted.mockRejectedValueOnce(DOWN);
    coord.comments.failOnce("create", httpError(403));
    const user = await openFirst();
    await write(user, "It still had work to do", "First words.");
    await user.click(button("Send"));
    await waitFor(() =>
      expect(opened(1)).toHaveTextContent("coord could not be reached.")
    );
    expect(within(opened(1)).queryByText("Try again")).toBeNull();

    await user.clear(field());
    await user.type(field(), "Corrected words.");
    await user.click(button("Send"));
    await waitFor(() => expect(opened(1)).toHaveTextContent(PROMISE));
    expect(posted).toHaveBeenLastCalledWith(
      expect.objectContaining({ note: "Corrected words." }),
      { tenant: "t-page" }
    );
    expect(line(1)).toHaveTextContent("Corrected words.");
  });
});

describe("the form", () => {
  it("closes on “Cancel”, and puts the focus where you can go on", async () => {
    const user = await openFirst();
    await user.click(part(`wrong-${ID}`));
    await user.click(button("Cancel"));
    expect(maybe("form")).toBeNull();
    expect(button("Right").closest("[tabindex='-1']")).toHaveFocus();
    expect(posted).not.toHaveBeenCalled();
  });

  it("keeps your words, and the decision they are about, when a newer look comes", async () => {
    const user = await openFirst();
    await write(user, "It still had work to do", "The release");
    expect(asksBeforeYouLeave()).toBe(true);
    serve(activityOf([activityLine(5, { session: activityLine(1).session })]));
    await again(user);
    await waitFor(() =>
      expect(opened(1)).toHaveTextContent(
        "The overlord has looked at this session again since. You still see the look that your answer is about."
      )
    );
    expect(field()).toHaveValue("The release");
  });

  it("stays as it is when an answer about another line arrives late", async () => {
    const two = activityLine(2);
    const user = await openFirst(activityLine(1), two);
    let arrive = () => {};
    posted.mockReturnValueOnce(
      new Promise((resolve) => {
        arrive = () => resolve({ note_stored: true });
      })
    );
    await write(user, "It still had work to do", "");
    await user.click(button("Send"));
    await user.click(part(`wrong-${two.id}`));
    await user.type(field(), "Half a sentence");
    arrive();
    await waitFor(() =>
      expect(line(1)).toHaveTextContent("You said: it still had work to do")
    );
    expect(opened(2)).toBeInTheDocument();
    expect(field()).toHaveValue("Half a sentence");
    await user.click(row(1));
    expect(opened(1)).toHaveTextContent(PROMISE);
  });
});

describe("what you have said before", () => {
  it("fills the form on “Change”, and no run reads it after “Take back”", async () => {
    coord.comments.serve("The comments.", [commentEntry().clause]);
    const user = await openFirst();
    expect(line(1)).toHaveTextContent("You said: it still had work to do");
    expect(opened(1)).toHaveTextContent("The release was never signed.");
    expect(opened(1)).toHaveTextContent(
      "“Take back” takes your comment out of force."
    );

    await user.click(button("Change"));
    expect(
      form().getByRole("radio", { name: "It still had work to do" })
    ).toBeChecked();
    expect(field()).toHaveValue("The release was never signed.");
    await user.click(button("Cancel"));

    await user.click(button("Take back"));
    await waitFor(() =>
      expect(opened(1)).toHaveTextContent(
        "Taken back. No run reads your comment any more."
      )
    );
    expect(part(`wrong-${ID}`)).toBeVisible();
  });

  it("is the newest answer also in a line that you had answered before", async () => {
    const user = await openFirst();
    await user.click(button("Right"));
    await waitFor(() => expect(line(1)).toHaveTextContent("You agreed"));
    await user.click(row(1));
    const theirs = {
      agreed: false,
      right_answer: "A" as const,
      false_finish: true,
      meaning: null,
      comment: null,
      at: minutesAgo(-1),
    };
    serve({
      ...activityOf([activityLine(1, { verdict: theirs })]),
      read_at: minutesAgo(-2),
    });
    await again(user);
    const said = "You said: it still had work to do";
    await waitFor(() => expect(line(1)).toHaveTextContent(said));
    await user.click(row(1));
    expect(opened(1)).toHaveTextContent(said);
  });

  it("never sends your answer over one that came while you were writing", async () => {
    const user = await openFirst();
    await write(user, "It needed a decision from me", "I have to pay.");
    const theirs = {
      agreed: false,
      right_answer: "A" as const,
      false_finish: true,
      meaning: null,
      comment: "The docs are open.",
      at: minutesAgo(-1),
    };
    serve({
      ...activityOf([activityLine(1, { verdict: theirs })]),
      read_at: minutesAgo(-2),
    });
    const before = fetched.mock.calls.length;
    await again(user);
    await waitFor(() =>
      expect(fetched.mock.calls.length).toBeGreaterThan(before)
    );
    await user.click(button("Send"));
    await waitFor(() =>
      expect(posted).toHaveBeenCalledWith(
        expect.objectContaining({ seen_verdict: null }),
        expect.anything()
      )
    );
  });

  it("keeps a later answer on the line when you press “Change”", async () => {
    const user = await openFirst();
    await user.click(button("Right"));
    await waitFor(() => expect(line(1)).toHaveTextContent("You agreed"));
    const theirs = {
      agreed: false,
      right_answer: "A" as const,
      false_finish: true,
      meaning: null,
      comment: "The docs are open.",
      at: minutesAgo(-5),
    };
    serve({
      ...activityOf([activityLine(1, { verdict: theirs })]),
      read_at: minutesAgo(-6),
    });
    await again(user);
    const said = "You said: it still had work to do";
    await waitFor(() => expect(line(1)).toHaveTextContent(said));
    await user.click(button("Change"));
    expect(part("form")).toBeInTheDocument();
    expect(line(1)).toHaveTextContent(said);
  });

  it("says that a comment counts for another decision, too", async () => {
    coord.comments.serve("The comments.", [commentOnTwo().clause]);
    await openFirst();
    expect(opened(1)).toHaveTextContent(
      "Your comment is also about 1 other decision: what you change here counts there, too."
    );
  });
});
