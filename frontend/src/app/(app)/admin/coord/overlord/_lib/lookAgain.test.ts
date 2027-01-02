import { describe, expect, it } from "vitest";
import type { ActivityVerdict } from "@/lib/api/operations/overlordActivity";
import {
  activityLine,
  decisionId,
  finishCheck,
  mayNeedYouLine,
  minutesAgo,
  sessionId,
  wrongFinish,
} from "../__fixtures__/activity";
import { commentEntry } from "../__fixtures__/comment";
import { DEVICE } from "../__fixtures__/record";
import type { Line } from "./lists";
import {
  lookAgainBody,
  lookAgainFailure,
  lookAgainPrompt,
  reasonToCheck,
  reasonToLook,
  repositoryFor,
} from "./lookAgain";

const verdict = (over: Partial<ActivityVerdict> = {}): ActivityVerdict => ({
  agreed: false,
  right_answer: "A",
  false_finish: true,
  meaning: null,
  comment: null,
  at: minutesAgo(1),
  ...over,
});
const AGREED = verdict({
  agreed: true,
  right_answer: "E",
  false_finish: false,
});
const check = finishCheck({ wrong: true, missed: "The release." });

const SAID_A = "The operator says that this session still had work to do.";
const SAID_B =
  "The operator says that this session needed a decision from them.";
const FOUND =
  "The daily check found that this session still had work to do. It says: The release.";

describe("reasonToLook", () => {
  const finished = (over: Parameters<typeof activityLine>[1]) =>
    reasonToLook(activityLine(1, over), null);

  it("takes your word before the daily check", () => {
    expect(finished({ verdict: verdict(), check })).toBe(SAID_A);
    expect(finished({ check })).toBe(FOUND);
    expect(finished({ verdict: AGREED, check })).toBeNull();
    expect(finished({})).toBeNull();
    const back = { ...AGREED, meaning: "taken_back" as const };
    expect(finished({ verdict: back, check })).toBe(FOUND);
  });

  it("is the same whether the session had work left or needed you", () => {
    expect(finished({ verdict: verdict({ right_answer: "B" }) })).toBe(SAID_B);
    const needed = commentEntry({ kind: "needs-operator" });
    expect(reasonToLook(activityLine(1), needed)).toBe(
      `${SAID_B} Read their comment \`${needed.id}\` in policy/overlord-examples first.`
    );
  });

  it("names your comment, so that the run reads it first", () => {
    const comment = commentEntry();
    expect(reasonToLook(activityLine(1), comment)).toBe(
      `${SAID_A} Read their comment \`${comment.id}\` in policy/overlord-examples first.`
    );
    const other = commentEntry({ kind: "behaviour" });
    expect(reasonToLook(activityLine(1), other)).toBeNull();
  });

  it("is about finished sessions, and about what may need you", () => {
    const notFinished = { finish: null, verdict: verdict() };
    expect(finished(notFinished)).toBeNull();
    const mayNeed = (over?: Parameters<typeof mayNeedYouLine>[1]): Line => ({
      ...mayNeedYouLine(3, over),
      group: "may_need_you",
    });
    expect(reasonToLook(mayNeed(), null)).toBe(
      "An earlier look said that this session needs the operator. Find out whether it still does."
    );
    const settled = mayNeed({ verdict: verdict({ agreed: true }) });
    expect(reasonToLook(settled, null)).toBeNull();
    const back = mayNeed({
      verdict: verdict({ agreed: true, meaning: "taken_back" }),
    });
    expect(reasonToLook(back, null)).not.toBeNull();
  });
});

describe("reasonToCheck", () => {
  it("is the one who found the finish wrong", () => {
    expect(
      reasonToCheck(wrongFinish(1, { missed: "The release." }), null)
    ).toBe(FOUND);
    const yours = wrongFinish(1, { found_by: "operator", right_answer: "B" });
    expect(reasonToCheck(yours, null)).toBe(SAID_B);
  });

  it("is none once somebody looked, or you said that it was right", () => {
    const looked = wrongFinish(1, { looked_again_at: minutesAgo(5) });
    expect(reasonToCheck(looked, null)).toBeNull();
    expect(
      reasonToCheck(wrongFinish(1, { said_right: true }), null)
    ).toBeNull();
  });
});

describe("repositoryFor", () => {
  const registered = ["example/shop", "example/tools"];

  it("takes the one in which the session worked, under its full name", () => {
    expect(repositoryFor(["example/tools"], registered)).toBe("example/tools");
    expect(repositoryFor(["trees", "tools"], registered)).toBe("example/tools");
  });

  it("takes any of the project when the record names none it knows", () => {
    expect(repositoryFor([], registered)).toBe("example/shop");
    expect(repositoryFor(["trees"], registered)).toBe("example/shop");
  });

  it("takes what the record names when the project's are not known", () => {
    expect(repositoryFor(["example/docs"], [])).toBe("example/docs");
    expect(repositoryFor([], [])).toBeNull();
  });
});

describe("the order", () => {
  const order = {
    decision: decisionId(1),
    session: sessionId(1),
    because: SAID_A,
  };

  it("can be typed by hand", () => {
    expect(lookAgainPrompt(order)).toBe(
      `/next-move ${sessionId(1)}\n\n${SAID_A}`
    );
  });

  it("starts one session, on the computer that judged it", () => {
    const place = { device: DEVICE, repository: "example/shop" };
    expect(lookAgainBody(order, place)).toEqual({
      target_device_id: DEVICE,
      repos: [{ repo: "example/shop" }],
      intent: `Look again at session ${sessionId(1)}`,
      initial_prompt: lookAgainPrompt(order),
    });
  });
});

describe("lookAgainFailure", () => {
  const refused = (error: string, more: Record<string, unknown> = {}) =>
    lookAgainFailure(409, JSON.stringify({ detail: { error, ...more } })).why;

  it("says what is the matter with the computer that judged it", () => {
    expect(refused("pin_ineligible", { reason: "offline" })).toBe(
      "The computer that judged it is switched off."
    );
    expect(refused("pin_ineligible", { reason: "at_capacity" })).toBe(
      "The computer that judged it cannot take it now."
    );
    expect(refused("role_closes_agent_lane")).toBe(
      "The computer that judged it is set up to take no sessions."
    );
    expect(refused("repo_not_registered")).toBe(
      "This project does not know the repository the session worked in."
    );
  });

  it("does not say that nothing started when no clear answer came back", () => {
    expect(lookAgainFailure(504, "<html>").unknown).toBe(true);
  });
});
