import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  PINNED_PAGE,
  testPageGuard,
  withPageGuard,
} from "../../prompt-documents/__fixtures__/pageWriteGuard";
import { nextVisit, useLastVisit } from "./useLastVisit";
import type { OverlordPageName } from "./useLastVisit";

const auth = vi.hoisted(() => ({ user: null as { id: string } | null }));
vi.mock("@/contexts/auth-context", () => ({ useAuth: () => auth }));

const at = (time: string) => new Date(`2027-01-05T${time}:00Z`);

describe("nextVisit", () => {
  it("is a first visit when nothing is stored", () => {
    expect(nextVisit(null, at("09:00"))).toEqual({
      seen: "2027-01-05T09:00:00.000Z",
      since: null,
    });
  });

  it("goes on for somebody who comes back within 30 minutes", () => {
    const stored = { seen: at("09:00").toISOString(), since: "earlier" };
    expect(nextVisit(stored, at("09:30"))).toEqual({
      seen: "2027-01-05T09:30:00.000Z",
      since: "earlier",
    });
  });

  it("is a new visit after that, since the end of the last one", () => {
    const stored = { seen: at("09:00").toISOString(), since: "earlier" };
    expect(nextVisit(stored, at("09:31")).since).toBe(stored.seen);
  });
});

describe("useLastVisit", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"], now: at("09:00") });
    localStorage.clear();
    auth.user = { id: "one" };
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  const visit = (page: OverlordPageName = "rules", guard = PINNED_PAGE) =>
    renderHook(() => useLastVisit(page), { wrapper: withPageGuard(guard) });
  const turnTab = (state: "hidden" | "visible") => {
    vi.spyOn(document, "visibilityState", "get").mockReturnValue(state);
    act(() => void document.dispatchEvent(new Event("visibilitychange")));
  };

  it("gives the time at which the last visit ended", () => {
    const first = visit();
    expect(first.result.current).toBeNull();
    vi.setSystemTime(at("09:20"));
    first.unmount();

    vi.setSystemTime(at("12:00"));
    const second = visit();
    expect(second.result.current).toBe("2027-01-05T09:20:00.000Z");
    second.unmount();

    vi.setSystemTime(at("12:10"));
    expect(visit().result.current).toBe("2027-01-05T09:20:00.000Z");
  });

  it("starts a new visit when a tab is looked at again after a while", () => {
    const { result } = visit();
    vi.setSystemTime(at("09:05"));
    turnTab("hidden");
    vi.setSystemTime(at("14:00"));
    turnTab("visible");
    expect(result.current).toBe("2027-01-05T09:05:00.000Z");
  });

  it("keeps pages, projects and people apart", () => {
    visit().unmount();
    vi.setSystemTime(at("12:00"));
    const other = testPageGuard({ pageTenant: "t-two" });
    expect(visit("training").result.current).toBeNull();
    expect(visit("rules", other).result.current).toBeNull();
    auth.user = { id: "two" };
    expect(visit().result.current).toBeNull();
    auth.user = { id: "one" };
    expect(visit().result.current).toBe("2027-01-05T09:00:00.000Z");
  });

  it("stores nothing before it knows the person and the project", () => {
    visit("rules", testPageGuard());
    auth.user = null;
    visit();
    expect(localStorage).toHaveLength(0);
  });

  it("is a first visit when the browser stores nothing, or something else", () => {
    visit().unmount();
    const key = localStorage.key(0) ?? "";
    for (const odd of ["not json", "{}", '{"seen":"soon"}', "null"]) {
      localStorage.setItem(key, odd);
      expect(visit().result.current).toBeNull();
    }
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    expect(visit().result.current).toBeNull();
  });
});
