import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { OverlordActivity } from "@/lib/api/operations/overlordActivity";
import {
  activityLine,
  activityOf,
  decisionId,
  followUpLine,
  sessionId,
} from "../__fixtures__/activity";
import { arriveAt } from "../_shared/__fixtures__/navigation";
import { ACTIVITY_PAGE, decisionHref } from "../_shared/links";
import type { ActivityView } from "../_shared/useActivity";
import { useArrival } from "./useArrival";

vi.mock("next/navigation", async () => {
  const { navigation } = await import("../_shared/__fixtures__/navigation");
  return navigation;
});

const view = (
  activity: OverlordActivity | null,
  followUps = false
): ActivityView => ({
  activity,
  followUps,
  failed: false,
  error: null,
  technical: null,
  refresh: async () => {},
});

function arrive(address: string, first: ActivityView) {
  arriveAt(address);
  const onLookFurther = vi.fn();
  const onFound = vi.fn();
  const hook = renderHook(
    (now: ActivityView) => useArrival(now, onLookFurther, onFound),
    { initialProps: first }
  );
  const state = () => hook.result.current.arrival.state;
  return { ...hook, state, onLookFurther, onFound };
}

const DAY = activityOf([activityLine(1)]);
const MONTH = activityOf([activityLine(1)], { hours: 720 });

describe("useArrival", () => {
  it("opens the decision once, and leaves the page alone afterwards", () => {
    const { rerender, onFound, onLookFurther } = arrive(
      decisionHref(decisionId(1)),
      view(null)
    );
    expect(onFound).not.toHaveBeenCalled();
    rerender(view(DAY));
    rerender(view(activityOf([activityLine(1), activityLine(2)])));
    expect(onFound).toHaveBeenCalledExactlyOnceWith(DAY.lines[0]);
    expect(onLookFurther).not.toHaveBeenCalled();
  });

  it("looks further back once, and opens what it finds there", () => {
    const { rerender, onFound, onLookFurther } = arrive(
      decisionHref(decisionId(7)),
      view(DAY)
    );
    expect(onLookFurther).toHaveBeenCalledTimes(1);
    rerender(view(activityOf([activityLine(7)], { hours: 720 }), true));
    expect(onFound).toHaveBeenCalledTimes(1);
  });

  it("looks for a follow-up before it takes another look at the same session", () => {
    const { rerender, onFound, onLookFurther } = arrive(
      decisionHref(decisionId(9), sessionId(1)),
      view(DAY)
    );
    expect(onFound).not.toHaveBeenCalled();
    expect(onLookFurther).toHaveBeenCalledTimes(1);
    const { session } = activityLine(1);
    const asked = followUpLine(9, "done", { session });
    rerender(view(activityOf([activityLine(1), asked], { hours: 720 }), true));
    expect(onFound).toHaveBeenCalledExactlyOnceWith(asked);
  });

  it("gives up for good when it is not in the longest window either", () => {
    const { state, rerender, onLookFurther } = arrive(
      decisionHref(decisionId(7)),
      view(MONTH, true)
    );
    expect(state()).toBe("missing");
    // The person goes back to the last day: that is theirs to decide.
    rerender(view(DAY));
    expect(state()).toBe("missing");
    expect(onLookFurther).not.toHaveBeenCalled();
  });

  it("does not follow an address that changes while you use the page", () => {
    const { result, state, onFound } = arrive(ACTIVITY_PAGE, view(DAY));
    act(() =>
      window.history.replaceState(null, "", decisionHref(decisionId(1)))
    );
    expect(result.current.wanted.decision).toBeNull();
    expect(state()).toBe("nothing");
    expect(onFound).not.toHaveBeenCalled();
  });
});
