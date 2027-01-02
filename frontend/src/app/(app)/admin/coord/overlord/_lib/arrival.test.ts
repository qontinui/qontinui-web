import { describe, expect, it } from "vitest";
import {
  activityLine,
  activityOf,
  decisionId,
  followUpLine,
  mayNeedYouLine,
  sessionId,
  workLeftLine,
} from "../__fixtures__/activity";
import { arrivalIn, withDecision, type Wanted } from "./arrival";

const ofSession = (n: number) => ({
  id: sessionId(n),
  coord_id: null,
  title: null,
});
const activity = activityOf(
  [
    followUpLine(3, "open", { session: ofSession(2) }),
    activityLine(1),
    workLeftLine(2, null),
  ],
  { may_need_you: [mayNeedYouLine(40, { session: ofSession(1) })] }
);
const month = { ...activity, hours: 720 as const };

const wanted = (over: Partial<Wanted>): Wanted => ({
  decision: null,
  session: null,
  ...over,
});
const found = (over: Partial<Wanted>) => {
  const arrival = arrivalIn(month, true, wanted(over));
  return arrival.state === "found" ? arrival.line.id : arrival.state;
};

describe("arrivalIn", () => {
  it("finds the decision in every list, without a longer window", () => {
    expect(found({ decision: decisionId(2), session: sessionId(1) })).toBe(
      decisionId(2)
    );
    const older = arrivalIn(
      activity,
      false,
      wanted({ decision: decisionId(40) })
    );
    expect(older).toMatchObject({
      state: "found",
      line: { id: decisionId(40), group: "may_need_you" },
    });
  });

  it("leads to the newest look at the session when the decision is an older one", () => {
    expect(found({ decision: decisionId(99), session: sessionId(1) })).toBe(
      decisionId(1)
    );
    expect(found({ session: sessionId(2) })).toBe(decisionId(2));
  });

  it("looks further back before it takes another look at the session", () => {
    const asked = wanted({ decision: decisionId(99), session: sessionId(1) });
    expect(arrivalIn(activity, true, asked).state).toBe("look_further");
    expect(arrivalIn(month, false, asked).state).toBe("look_further");
  });

  it("gives up only after the longest window and the follow-ups", () => {
    const unknown = wanted({ decision: decisionId(99) });
    expect(arrivalIn(activity, true, unknown).state).toBe("look_further");
    expect(arrivalIn(month, false, unknown).state).toBe("look_further");
    expect(arrivalIn(month, true, unknown).state).toBe("missing");
  });

  it("is silent without an address, and before the first answer", () => {
    expect(arrivalIn(month, true, wanted({})).state).toBe("nothing");
    expect(
      arrivalIn(null, false, wanted({ decision: decisionId(1) })).state
    ).toBe("nothing");
  });
});

describe("withDecision", () => {
  it("names the line in the address, and keeps the rest of it", () => {
    expect(withDecision("?tab=a", activityLine(1))).toBe(
      `?tab=a&decision=${decisionId(1)}&session=${sessionId(1)}`
    );
    expect(withDecision(`?decision=x&session=y`, activityLine(1))).toBe(
      `?decision=${decisionId(1)}&session=${sessionId(1)}`
    );
    const session = { id: null, coord_id: null, title: null };
    expect(withDecision("", activityLine(1, { session }))).toBe(
      `?decision=${decisionId(1)}`
    );
  });

  it("takes it out again", () => {
    expect(withDecision("?decision=x&session=y", null)).toBe("");
    expect(withDecision("?tab=a&decision=x", null)).toBe("?tab=a");
  });
});
