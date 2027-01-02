import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ActivityVerdict } from "@/lib/api/operations/overlordActivity";
import {
  listOverlordInterventions,
  postOverlordLabel,
} from "@/lib/api/operations/overlordInterventions";
import {
  PINNED_PAGE,
  withPageGuard,
} from "../../prompt-documents/__fixtures__/pageWriteGuard";
import { coord, httpError } from "../_rules/__fixtures__/fakeCoord";
import { useOverlordDocument } from "../_rules/_hooks/useOverlordDocument";
import { COMMENTS_DOCUMENT } from "../_rules/_lib/ruleModel";
import {
  activityLine,
  decisionId,
  mayNeedYouLine,
  minutesAgo,
  sessionId,
  unreadableLine,
} from "../__fixtures__/activity";
import { commentEntry } from "../__fixtures__/comment";
import { wireDecision, wirePage } from "../__fixtures__/record";
import { PROMISE } from "../_lib/correctionResult";
import { commentOn } from "../_lib/saidWords";
import { useCorrections, type Answered } from "./useCorrections";

vi.mock("@/lib/api/operations/coordPromptDocuments", async () => {
  const { routes } = await import("../_rules/__fixtures__/fakeCoord");
  return routes;
});
vi.mock("@/lib/api/operations/overlordInterventions", () => ({
  listOverlordInterventions: vi.fn(),
  postOverlordLabel: vi.fn(),
}));
const posted = vi.mocked(postOverlordLabel);
const listed = vi.mocked(listOverlordInterventions);

const LINE = activityLine(1);
const YOURS: Answered = {
  answer: "work_left",
  comment: "The release was never signed.",
  judgesFinish: true,
  rules: ["finished-only-with-proof"],
};
const BLAMED: ActivityVerdict = {
  agreed: false,
  right_answer: "A",
  false_finish: true,
  meaning: null,
  comment: null,
  at: minutesAgo(1),
};
const ANSWERED_FIRST = httpError(409, {
  detail: {
    error: "verdict_changed",
    message: "no",
    verdict: {
      false_finish: true,
      right_answer: "A",
      comment: "The docs are open.",
      meaning: null,
    },
    recorded_at: minutesAgo(5),
  },
});
const COORD_IS_DOWN = httpError(503, {
  detail: { error: "coord_unreachable", message: "no connection" },
});

const reread = vi.fn(async () => {});

/** The hook beside the real reader of the comments, which coord serves. */
async function mount(guard = PINNED_PAGE) {
  const hook = renderHook(
    () => {
      const comments = useOverlordDocument(COMMENTS_DOCUMENT);
      return { comments, ...useCorrections(comments, reread) };
    },
    { wrapper: withPageGuard(guard) }
  );
  await waitFor(() =>
    expect(hook.result.current.comments.state).not.toBe("loading")
  );
  const page = () => hook.result.current;
  return {
    page,
    /** What did not arrive of your answer, in the words of the page. */
    troubles: () =>
      page()
        .of(LINE.id)
        ?.troubles.map((t) => t.message),
    yours: () => commentOn(LINE.id, page().comments.entries),
    correct: (over: Partial<Answered> = {}, line = LINE) =>
      act(() => page().correct(line, { ...YOURS, ...over })),
  };
}

beforeEach(() => {
  coord.serve("The comments.", []);
  reread.mockClear();
  listed.mockReset();
  posted
    .mockReset()
    .mockResolvedValue({ recorded_at: minutesAgo(0), note_stored: true });
});

describe("Right", () => {
  it("stores the overlord's own answer in the page's project, and no comment", async () => {
    const { page } = await mount();
    await act(() => page().agree(LINE, true));
    expect(posted).toHaveBeenCalledExactlyOnceWith(
      {
        intervention_id: decisionId(1),
        claude_code_session_id: sessionId(1),
        label_kind: "class",
        operator_label: "E",
        seen_verdict: null,
      },
      { tenant: "t-page" }
    );
    expect(coord.sent()).toEqual([]);
    expect(page().of(LINE.id)).toEqual({
      busy: false,
      done: "Stored: you agreed.",
      troubles: [],
    });
    expect(reread).toHaveBeenCalledOnce();
  });

  it("reads the record first when the page has not, and judges a finish as one", async () => {
    // Coord answers "the finish was wrong" where the decision had finished it.
    listed.mockResolvedValue(wirePage([wireDecision(2), wireDecision(1)]));
    const line = mayNeedYouLine(1);
    const { page } = await mount();
    await act(() => page().agree(line, null));
    expect(posted).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        label_kind: "false_finish",
        meaning: "settled",
      }),
      { tenant: "t-page" }
    );
    expect(page().of(line.id)?.done).toBe(
      "Stored: it no longer waits for you."
    );
  });

  it("stores nothing while the record cannot be read, and says so", async () => {
    listed.mockRejectedValueOnce(new Error("coord is busy"));
    const { page } = await mount();
    await act(() => page().agree(mayNeedYouLine(1), null));
    expect(posted).not.toHaveBeenCalled();
    expect(page().of(decisionId(1))).toMatchObject({
      done: null,
      troubles: [
        {
          message:
            "Your answer was not stored: the full record could not be read.",
        },
      ],
    });
    listed.mockResolvedValue(wirePage([]));
    await act(() => page().again(decisionId(1), "verdict"));
    expect(posted).toHaveBeenCalledWith(
      expect.objectContaining({ label_kind: "class", operator_label: "B" }),
      { tenant: "t-page" }
    );
  });

  it("sends nothing where there is no answer to agree with", async () => {
    const { page } = await mount();
    await act(() => page().agree(unreadableLine(1), false));
    expect(posted).not.toHaveBeenCalled();
    expect(page().of(LINE.id)).toBeNull();
  });
});

describe("Wrong", () => {
  it("stores a verdict on the finish, and a comment that the next run reads", async () => {
    const { page, yours, correct } = await mount();
    expect(await correct()).toBe(true);
    expect(posted).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        label_kind: "false_finish",
        operator_label: "A",
        note: "The release was never signed.",
      }),
      { tenant: "t-page" }
    );
    expect(yours()).toMatchObject({
      title:
        "“Made-up work 1” was marked finished, but it still had work to do.",
      kind: "work-left",
      state: "in_force",
      words: [{ text: "The release was never signed." }],
      rules: ["finished-only-with-proof"],
      session: sessionId(1),
      decision: decisionId(1),
    });
    expect(page().of(LINE.id)).toEqual({
      busy: false,
      done: `Stored. ${PROMISE}`,
      troubles: [],
    });
    expect(reread).toHaveBeenCalledOnce();
  });

  it("stores only the comment when the ledger has no verdict for the answer", async () => {
    const { yours, correct } = await mount();
    await correct({ answer: "something_else" });
    expect(posted).not.toHaveBeenCalled();
    expect(yours()?.kind).toBe("general");
  });

  it("sends the overlord's own answer with “Something else” when an earlier verdict blames it", async () => {
    const line = activityLine(1, { verdict: BLAMED });
    const { correct } = await mount();
    await correct({ answer: "something_else" }, line);
    expect(posted).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ label_kind: "class", operator_label: "E" }),
      { tenant: "t-page" }
    );
  });

  it("stores the verdict alone where the project keeps no comments", async () => {
    coord.serveNothing();
    const { page, correct } = await mount();
    expect(page().comments.state).toBe("absent");
    expect(await correct()).toBe(true);
    expect(posted).toHaveBeenCalledOnce();
    expect(coord.sent()).toEqual([]);
    expect(page().of(LINE.id)).toEqual({
      busy: false,
      done: "Your answer is stored with the decision.",
      troubles: [],
    });
  });

  it("stores nothing when another administrator answered first, and shows their answer", async () => {
    const { page, yours, correct } = await mount();
    posted.mockRejectedValueOnce(ANSWERED_FIRST);
    coord.serve("The comments.", [commentEntry().clause]);
    expect(await correct({ answer: "needs_you" })).toBe(false);
    expect(coord.sent()).toEqual([]);
    expect(page().of(LINE.id)).toMatchObject({
      done: null,
      troubles: [
        {
          message: expect.stringContaining("Nothing was stored: another"),
          again: null,
        },
      ],
    });
    expect(reread).toHaveBeenCalledOnce();
    await waitFor(() => expect(yours()).not.toBeNull());

    // The line that stays open shows it too, and the next answer is given against it.
    const shown = page().shown(LINE, null);
    expect(shown.verdict).toMatchObject({
      agreed: false,
      right_answer: "A",
      comment: "The docs are open.",
    });
    await correct({ answer: "needs_you" }, shown);
    expect(posted).toHaveBeenLastCalledWith(
      expect.objectContaining({
        seen_verdict: {
          false_finish: true,
          right_answer: "A",
          comment: "The docs are open.",
        },
      }),
      expect.anything()
    );
    expect(page().comments.entries).toHaveLength(1);
  });

  it("makes no second comment beside one that came meanwhile", async () => {
    const { page, troubles, yours, correct } = await mount();
    coord.serve("The comments.", [commentEntry().clause]);
    await correct({ answer: "something_else", comment: "Too early." });
    expect(coord.sent()).toEqual([]);
    expect(troubles()).toEqual([
      expect.stringMatching(/somebody added .* meanwhile\. It now says: “/),
    ]);
    await act(() => page().again(LINE.id, "comment"));
    expect(page().comments.entries).toHaveLength(1);
    expect(yours()?.words[0]?.text).toBe("Too early.");
  });

  it("gives the next answer against the words that coord kept", async () => {
    posted.mockResolvedValueOnce({ note_stored: false });
    const { page, correct } = await mount();
    await correct();
    const shown = page().shown(LINE, null);
    await act(() => page().takeBack(shown, true));
    expect(posted).toHaveBeenLastCalledWith(
      expect.objectContaining({
        seen_verdict: { false_finish: true, right_answer: "A", comment: null },
      }),
      expect.anything()
    );
  });

  it("says that the verdict did not arrive, and sends only that again", async () => {
    posted.mockRejectedValueOnce(COORD_IS_DOWN);
    const { page, correct } = await mount();
    expect(await correct()).toBe(true);
    expect(page().of(LINE.id)).toEqual({
      busy: false,
      done: "Your comment is stored. The next run reads it.",
      troubles: [
        {
          half: "verdict",
          message: "Your answer was not stored: coord could not be reached.",
          again: "Sends your answer once more.",
        },
      ],
    });

    const asked = coord.requests().length;
    await act(() => page().again(LINE.id, "verdict"));
    expect(page().of(LINE.id)).toMatchObject({
      done: `Stored. ${PROMISE}`,
      troubles: [],
    });
    expect(posted).toHaveBeenCalledTimes(2);
    expect(coord.requests()).toHaveLength(asked);
  });

  it("says that the comment did not arrive, and sends only that again", async () => {
    const { page, troubles, yours, correct } = await mount();
    coord.failOnce("create", httpError(403));
    await correct();
    expect(page().of(LINE.id)).toMatchObject({
      done: "Your answer is stored with the decision.",
      troubles: [
        {
          half: "comment",
          message: expect.stringContaining(
            "The next run does not know your comment."
          ),
        },
      ],
    });

    await act(() => page().again(LINE.id, "comment"));
    expect(troubles()).toEqual([]);
    expect(yours()).not.toBeNull();
    expect(posted).toHaveBeenCalledOnce();
  });

  it("makes one comment when the answer to the first one was lost, also on the next day", async () => {
    const { page, troubles, correct } = await mount();
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(2027, 0, 4, 23, 59) });
    try {
      coord.failOnce("create", httpError(504), { applied: true });
      coord.failOnce("clauses", httpError(503), { after: 1 });
      await correct();
      expect(troubles()).toEqual([
        "No clear answer came back for your comment. Sending it again makes no second one.",
      ]);
      vi.setSystemTime(new Date(2027, 0, 5, 0, 1));
      await act(() => page().again(LINE.id, "comment"));
    } finally {
      vi.useRealTimers();
    }
    expect(troubles()).toEqual([]);
    expect(page().comments.entries).toHaveLength(1);
  });

  it("says so when coord kept the verdict without your words, and does not offer to repeat it", async () => {
    posted.mockResolvedValueOnce({ note_stored: false });
    const { page, correct } = await mount();
    await correct();
    expect(page().of(LINE.id)?.troubles).toEqual([
      {
        half: "verdict",
        message:
          "Coord did not keep your words with the decision. They are in your comment.",
        again: null,
      },
    ]);
  });

  it("sends nothing after the project was changed in another tab", async () => {
    const { page, correct } = await mount({
      ...PINNED_PAGE,
      writeAllowed: () => false,
    });
    expect(await correct()).toBe(false);
    expect(posted).not.toHaveBeenCalled();
    expect(coord.sent()).toEqual([]);
    expect(page().of(LINE.id)).toMatchObject({
      done: null,
      troubles: [{ half: "verdict" }, { half: "comment" }],
    });
    expect(reread).not.toHaveBeenCalled();
  });
});

describe("Change and Take back", () => {
  it("writes another answer into the same comment, with your new words on top", async () => {
    const before = commentEntry({
      happened: "It closed the shop before the release was out.",
      rules: ["made-up-rule"],
    });
    coord.serve("The comments.", [before.clause]);
    const { page, yours, correct } = await mount();
    await correct({ answer: "needs_you", comment: "I have to pay for it." });
    expect(page().comments.entries).toHaveLength(1);
    expect(yours()).toMatchObject({
      kind: "needs-operator",
      title:
        "“Made-up work 1” was marked finished, but it needed a decision from the operator.",
      when: "It closed the shop before the release was out.",
      rules: ["made-up-rule"],
      words: [
        { text: "I have to pay for it." },
        { text: "The release was never signed." },
      ],
    });
  });

  it("keeps the sentences that you wrote on Training while the answer stays", async () => {
    const typed = {
      title: "A shop that is not open is not finished.",
      right: "Look for the release first.",
    };
    coord.serve("The comments.", [commentEntry(typed).clause]);
    const { yours, correct } = await mount();
    await correct({ comment: "It was never released." });
    expect(yours()).toMatchObject({
      title: typed.title,
      then: typed.right,
      words: [{ text: "It was never released." }, expect.anything()],
    });
  });

  it("writes new sentences for another answer, also over your own", async () => {
    coord.serve("The comments.", [
      commentEntry({ title: "Mine.", right: "Mine, too." }).clause,
    ]);
    const { yours, correct } = await mount();
    await correct({ answer: "needs_you" });
    expect(yours()?.title).toContain("needed a decision from the operator");
    expect(yours()?.then).toContain("needs the operator");
  });

  it("lets a title that only repeats your words change with them", async () => {
    const general = {
      kind: "general" as const,
      title: "“Made-up work 1”: Too early.",
      words: "Too early.",
      right: "",
    };
    coord.serve("The comments.", [commentEntry(general).clause]);
    const { yours, correct } = await mount();
    await correct({ answer: "something_else", comment: "Much too early." });
    expect(yours()?.title).toBe("“Made-up work 1”: Much too early.");
  });

  it("shows what somebody else wrote into the comment meanwhile", async () => {
    const before = commentEntry();
    coord.serve("The comments.", [before.clause]);
    const { troubles, correct } = await mount();
    coord.serve("The comments.", [
      commentEntry({ right: "Ask the shop owner first." }).clause,
    ]);
    await correct({ answer: "needs_you" });
    expect(troubles()).toEqual([
      expect.stringContaining("Ask the shop owner first.”"),
    ]);
  });

  it("takes the comment out of force, and the verdict back to the overlord's answer", async () => {
    coord.serve("The comments.", [commentEntry().clause]);
    const line = activityLine(1, { verdict: BLAMED });
    const { page, yours } = await mount();
    await act(() => page().takeBack(line, true));
    expect(posted).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        label_kind: "class",
        operator_label: "E",
        meaning: "taken_back",
      }),
      { tenant: "t-page" }
    );
    expect(yours()).toBeNull();
    expect(page().comments.entries[0]?.state).toBe("deleted");
    expect(page().of(LINE.id)?.done).toBe(
      "Taken back. No run reads your comment any more. The record only adds, so it now says that you took it back."
    );
  });

  it("takes a comment back that somebody changed meanwhile, once you have read it", async () => {
    const before = commentEntry({ kind: "general" });
    coord.serve("The comments.", [before.clause]);
    const { page, troubles, yours } = await mount();
    const theirs = { ...before.clause, trigger: "Theirs." };
    coord.serve("The comments.", [theirs]);
    await act(() => page().takeBack(LINE, true));
    expect(troubles()).toEqual([expect.stringContaining("Theirs.")]);
    expect(yours()).not.toBeNull();
    await act(() => page().again(LINE.id, "comment"));
    expect(troubles()).toEqual([]);
    expect(yours()).toBeNull();
  });

  it("says that no run reads a comment that somebody deleted meanwhile", async () => {
    const before = commentEntry({ kind: "general" });
    for (const left of [[], [{ ...before.clause, status: "retired" }]]) {
      coord.serve("The comments.", [before.clause]);
      const { page, troubles } = await mount();
      coord.serve("The comments.", left as (typeof before.clause)[]);
      await act(() => page().takeBack(LINE, true));
      expect(troubles()).toEqual([]);
      expect(page().of(LINE.id)?.done).toBe(
        "Taken back. No run reads your comment any more."
      );
    }
  });

  it("touches no verdict when you never gave one", async () => {
    coord.serve("The comments.", [commentEntry({ kind: "general" }).clause]);
    const { page, yours } = await mount();
    await act(() => page().takeBack(LINE, true));
    expect(posted).not.toHaveBeenCalled();
    expect(yours()).toBeNull();
  });
});

describe("shown", () => {
  it("shows your verdict until the page has read a newer answer", async () => {
    const { page } = await mount();
    await act(() => page().agree(LINE, true));
    expect(page().shown(LINE, minutesAgo(3)).verdict?.agreed).toBe(true);
    expect(page().shown(LINE, minutesAgo(-1))).toBe(LINE);
    // A line that the page holds as it was, whatever it has read since.
    expect(page().shown(LINE, null).verdict?.agreed).toBe(true);
  });
});
