/** The Activity page: what an opened line shows of the decision's record. */

import { waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  activityLine,
  activityOf,
  decisionId,
  finishCheck,
  mayNeedYouLine,
  messageLine,
  minutesAgo,
  needsYouLine,
  question,
  questionId,
  sessionId,
  wentOnLine,
  workLeftLine,
} from "./__fixtures__/activity";
import { commentEntry } from "./__fixtures__/comment";
import {
  listed,
  open,
  opened,
  part,
  row,
  serve,
  setUp,
  tearDown,
  visit,
} from "./__fixtures__/activityPage";
import { wireDecision, wirePage } from "./__fixtures__/record";
import type { Line } from "./_lib/lists";
import { PREAMBLE, RULES } from "./_rules/__fixtures__/documents";
import { coord } from "./_shared/__fixtures__/twoDocuments";

type Evidence = Record<string, unknown>;

/** Opens this line; the evidence of its decision is `evidence`. */
async function show(line: Line, evidence: Evidence = {}, over: Evidence = {}) {
  const { group, ...fields } = line;
  serve(
    group === "may_need_you"
      ? activityOf([], { may_need_you: [{ ...fields, group: "needs_you" }] })
      : activityOf([{ ...fields, group }])
  );
  listed.mockResolvedValue(wirePage([wireDecision(1, { ...over, evidence })]));
  await open(await visit(), 1);
  return opened(1);
}

beforeEach(setUp);
afterEach(tearDown);

describe("a decision", () => {
  it("is read when you open it: why, what it found, its proof, and where", async () => {
    serve(activityOf([activityLine(1)]));
    const user = await visit();
    expect(listed).not.toHaveBeenCalled();
    const shown = await open(user, 1);
    expect(shown).toHaveTextContent(
      "WhyBoth changes are in the product, and nothing else was open."
    );
    expect(shown).toHaveTextContent(
      "pull request 12Done: merged, and the tree holds it (read 14:04)"
    );
    expect(shown).toHaveTextContent(
      "the nightly runHanded on: a gate waits for it"
    );
    expect(shown).toHaveTextContent(
      "Judged on the computer workbench. It worked in example/shop, tools, docs."
    );
    expect(shown).toHaveTextContent(
      "Its own noteE: both pull requests landed, read back on main.Not recorded: which rules decided."
    );
    expect(
      within(shown).getByRole("link", { name: "Open session" })
    ).toHaveAttribute("href", `/sessions/${sessionId(1)}`);
  });

  it("says in one place what the run did not write down", async () => {
    const nothing = {
      plain_reason: null,
      class_rationale: null,
      owed_items: [],
      prs: [],
      worktrees: [],
    };
    const shown = await show(activityLine(1, { computer: null }), nothing);
    expect(shown).toHaveTextContent(
      "The run did not write down why. Not recorded: which rules decided, what it found, where the session worked, which computer judged it."
    );
  });

  it("names the rules that decided, as they read then, and your comments", async () => {
    coord.rules.serve(PREAMBLE, RULES);
    coord.comments.serve("The comments.", [commentEntry().clause]);
    const shown = await show(activityLine(1), {
      rules_read: { rules: 1, examples: 1 },
      decided_by: {
        rules: ["finished-only-with-proof"],
        examples: [commentEntry().id],
      },
    });
    expect(
      await within(shown).findByRole("link", {
        name: "A session is finished only when every item has proof",
      })
    ).toHaveAttribute(
      "href",
      "/admin/coord/overlord/rules?rule=finished-only-with-proof&version=1"
    );
    expect(
      within(shown).getByRole("link", { name: commentEntry().title })
    ).toHaveAttribute("href", expect.stringContaining("/training?comment="));
  });

  it("says what the daily check found, and how sure that is", async () => {
    const check = finishCheck({ items: 6, unverified: 2 });
    expect(await show(activityLine(1, { check }))).toHaveTextContent(
      "Daily checkChecked and found right today; 2 of 6 items could not be verified."
    );
  });

  it("gives the recorded reason why a session was not marked finished", async () => {
    const shown = await show(
      activityLine(1, { finish: "held_back" }),
      { guard: "12 commits are on no remote." },
      { executed: false }
    );
    expect(row(1)).toHaveTextContent(
      "not marked finished: the closing check held it back"
    );
    expect(shown).toHaveTextContent(
      "Not marked finished12 commits are on no remote."
    );
  });

  it("says so when the record gives that reason only as a code", async () => {
    const shown = await show(
      activityLine(1, { finish: "held_back" }),
      { bound: "closeout-guard" },
      { executed: false }
    );
    expect(shown).toHaveTextContent(
      "Not marked finishedThe record says only “closeout-guard”."
    );
  });

  it("leads to the note in which the work stands", async () => {
    const note = "0a1b2c3d-1111-4222-8333-444455556666";
    const shown = await show(workLeftLine(1, "note"), { finding_id: note });
    expect(row(1)).toHaveTextContent("only a note: nobody moves it");
    expect(
      within(shown).getByRole("link", { name: "Note 0a1b2c3d" })
    ).toHaveAttribute("href", expect.stringContaining(note));
  });

  it("names a note without a link when the record holds only the start of its id", async () => {
    const shown = await show(workLeftLine(1, "note"), {
      blocker_findings: ["0a1b2c3d"],
    });
    expect(shown).toHaveTextContent("Written down inNote 0a1b2c3d");
    expect(within(shown).queryByRole("link", { name: /^Note/ })).toBeNull();
  });
});

describe("what it wrote, and what it did", () => {
  const TOLD = { stop_class: "A", mapped_class: "A", verb: "nudge" };

  it("shows the message as it was sent, line by line", async () => {
    const shown = await show(
      messageLine(1),
      { drafted_text: "The branch is not pushed yet.\nPush it, then go on." },
      TOLD
    );
    const message = within(shown).getByRole("blockquote");
    expect(message.textContent).toBe(
      "The branch is not pushed yet.\nPush it, then go on."
    );
    expect(message).toHaveClass("whitespace-pre-line");
  });

  it("says so when the text of the message is not in the record", async () => {
    const message = { text: null, came_of_it: "queued" } as const;
    const noted = { drafted_text: "Stored as the body of a coord message." };
    const shown = await show(messageLine(1, { message }), noted, TOLD);
    expect(row(1)).toHaveTextContent("not delivered yet");
    expect(shown).toHaveTextContent(
      "What it wroteThe text is not in the record."
    );
  });

  it("shows what a run did in the session itself, and no message that it only drafted", async () => {
    const shown = await show(
      wentOnLine(1),
      {
        door: "self",
        drafted_text: "Push the branch, then go on.",
        self_action: [
          {
            item: "three worktrees",
            did: "handed back",
            state_after: "landed",
          },
        ],
      },
      TOLD
    );
    expect(shown).toHaveTextContent(
      "What it didthree worktreesDone: handed back"
    );
    expect(shown).not.toHaveTextContent("Push the branch, then go on.");
  });

  it("lists the looks before this one, each with its whole reason", async () => {
    const reason = "The export is done. ".repeat(20).trim();
    const followUp = { owed_items: [{ item: "send it", state: "owed" }] };
    serve(activityOf([activityLine(1)]));
    listed.mockResolvedValue(
      wirePage([
        wireDecision(1),
        wireDecision(90, { evidence: { plain_reason: reason } }),
        wireDecision(95, {
          ...TOLD,
          evidence: { ...followUp, blocker_key: "obligation-7" },
        }),
      ])
    );
    const shown = await open(await visit(), 1);
    expect(shown).toHaveTextContent(
      `Earlier looks12:35: marked finished${reason}12:30: follow-up, still open`
    );
  });
});

describe("what waits for you", () => {
  it("lists every question, each with its advice and its own answer", async () => {
    const shown = await show(
      needsYouLine(1, {
        questions: [
          question(1),
          question(2, {
            text: "May the old key be deleted?",
            recommendation: null,
          }),
        ],
      })
    );
    expect(row(1)).toHaveTextContent(
      "Which account pays for the new server? (and 1 more)"
    );
    const questions = within(shown)
      .getAllByRole("listitem")
      .slice(0, 2)
      .map((item) => [
        item.textContent,
        within(item).getByRole("link").getAttribute("href"),
      ]);
    expect(questions).toEqual([
      [
        "Which account pays for the new server?Recommended: The shared one.Answer",
        `/admin/coord/questions/${questionId(1)}`,
      ],
      [
        "May the old key be deleted?Answer",
        `/admin/coord/questions/${questionId(2)}`,
      ],
    ]);
  });

  it("lists one also where the overlord did not say that it needs you", async () => {
    const shown = await show(activityLine(1, { questions: [question(1)] }));
    expect(shown).toHaveTextContent(
      "To decideWhich account pays for the new server?"
    );
    expect(within(shown).getByRole("link", { name: "Answer" })).toBeVisible();
  });

  it("says where you decide when no question for you is on record", async () => {
    const shown = await show(mayNeedYouLine(1));
    expect(shown).toHaveTextContent(
      "To decideNo question for you is on record. Open the session and write your decision there."
    );
    expect(
      within(shown).getByRole("link", { name: "Open the session" })
    ).toHaveAttribute("href", `/sessions/${sessionId(1)}`);
  });

  it("says that a question could not be read, and still leads to it", async () => {
    const unread = question(1, { text: null, recommendation: null });
    const shown = await show(needsYouLine(1, { questions: [unread] }));
    expect(row(1)).toHaveTextContent("the question could not be read");
    expect(shown).toHaveTextContent("The question could not be read here.");
    expect(within(shown).getByRole("link", { name: "Answer" })).toBeVisible();
  });
});

describe("when the record cannot be read", () => {
  it("says so, and lets you answer once it was", async () => {
    serve(activityOf([activityLine(1, { finish: null })]));
    listed.mockRejectedValueOnce(new Error("coord is busy"));
    const user = await visit();
    const shown = await open(user, 1);
    expect(shown).toHaveTextContent("The full record could not be read.");
    expect(shown).toHaveTextContent("coord is busy");
    const right = () => part(`right-${decisionId(1)}`);
    expect(right()).toBeDisabled();
    expect(shown).toHaveTextContent(
      "You can answer once the full record was read."
    );
    await user.click(part(`record-again-${decisionId(1)}`));
    await waitFor(() => expect(right()).toBeEnabled());
  });

  it("does not wait for one where the decision names no session", async () => {
    const session = { id: null, coord_id: null, title: null };
    const shown = await show(activityLine(1, { session, at: minutesAgo(5) }));
    expect(listed).not.toHaveBeenCalled();
    expect(row(1)).toHaveTextContent("Session not known");
    expect(shown).not.toHaveTextContent("could not be read");
  });
});
