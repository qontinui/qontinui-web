import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  PINNED_PAGE,
  withPageGuard,
} from "../../../prompt-documents/__fixtures__/pageWriteGuard";
import { entry } from "../__fixtures__/documents";
import { httpError } from "../__fixtures__/fakeCoord";
import { useRequestSessions } from "./useRequestSessions";

const fetchSpawnedAgent = vi.hoisted(() => vi.fn());
vi.mock("@/lib/api/operations/agents", () => ({ fetchSpawnedAgent }));

const ONE = "0190aaaa-0000-7000-8000-000000000001";
const TWO = "0190aaaa-0000-7000-8000-000000000002";
const rule = (id: string, taken: string) =>
  entry(id, { bounds: `Asked 2027-01-05${taken}: shorter` });
const taken = rule("a", `, session ${ONE}`);

/** Where the session of each rule's request stands. */
const sessions = (rules = [taken]) => {
  const { result } = renderHook(() => useRequestSessions(rules), {
    wrapper: withPageGuard(PINNED_PAGE),
  });
  return () => rules.map(({ request }) => result.current.of(request));
};

/** What coord keeps of the start: one working copy, of this session. */
const started = (agent_session_id: string | null, status = "active") => ({
  worktrees: [{ agent_session_id, status }],
});
const START = `/admin/coord/agents/${ONE}`;

beforeEach(() => void fetchSpawnedAgent.mockReset());

describe("useRequestSessions", () => {
  it("leads to the session that took the request", async () => {
    fetchSpawnedAgent.mockResolvedValue({
      worktrees: [{ agent_session_id: null }, { agent_session_id: "two" }],
    });
    const stand = sessions();
    expect(stand()).toEqual([{ state: "loading", href: null }]);
    await waitFor(() =>
      expect(stand()).toEqual([{ state: "ready", href: "/sessions/two" }])
    );
    expect(fetchSpawnedAgent).toHaveBeenCalledWith(ONE, PINNED_PAGE.pin);
  });

  it.each([
    [
      "starting",
      "a computer has it and its session is not known yet",
      "active",
    ],
    ["not_started", "the start was given up", "abandoned"],
  ])(
    "is %s, and leads to the page of the start, when %s",
    async (state, _when, status) => {
      fetchSpawnedAgent.mockResolvedValue(started(null, status));
      const stand = sessions();
      await waitFor(() => expect(stand()).toEqual([{ state, href: START }]));
    }
  );

  it("leads nowhere when coord keeps nothing about it any more", async () => {
    fetchSpawnedAgent.mockRejectedValue(httpError(404));
    const stand = sessions();
    await waitFor(() =>
      expect(stand()).toEqual([{ state: "gone", href: null }])
    );
  });

  it("answers for each request by itself", async () => {
    fetchSpawnedAgent.mockImplementation(async (id: string) => {
      if (id === TWO) throw httpError(503);
      return started("two");
    });
    const stand = sessions([
      rule("b", `, session ${TWO}`),
      rule("c", ""),
      taken,
    ]);
    await waitFor(() =>
      expect(stand()).toEqual([
        { state: "failed", href: null },
        { state: "idle", href: null },
        { state: "ready", href: "/sessions/two" },
      ])
    );
  });

  it("asks every minute until it knows the session, also after a failure", async () => {
    vi.useFakeTimers();
    try {
      fetchSpawnedAgent
        .mockRejectedValueOnce(httpError(503))
        .mockResolvedValueOnce(started(null))
        .mockResolvedValue(started("two"));
      const stand = sessions();
      const after = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
      await after(0);
      expect(stand()).toEqual([{ state: "failed", href: null }]);
      await after(60_000);
      expect(stand()).toEqual([{ state: "starting", href: START }]);
      await after(60_000);
      expect(stand()).toEqual([{ state: "ready", href: "/sessions/two" }]);
      await after(600_000);
      expect(fetchSpawnedAgent).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it("asks nothing for a request no session has taken, and for none", () => {
    expect(sessions([rule("a", ""), entry("b")])()).toEqual([
      { state: "idle", href: null },
      { state: "idle", href: null },
    ]);
    expect(fetchSpawnedAgent).not.toHaveBeenCalled();
  });
});
