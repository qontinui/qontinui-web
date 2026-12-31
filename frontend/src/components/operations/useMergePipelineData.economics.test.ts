/**
 * The merge economics read: seldom, on its own, and never thrown away.
 *
 * Coord often needs far more than 5 seconds for it; over 20 has been seen.
 * Inside the hot batch it held back the next read of the queue, and a failed
 * read used to wipe the last answer.
 *
 * Harness mirrors `useMergePipelineData.prs.test.ts`.
 */

import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const fetchMock = vi.fn();
vi.mock("@/services/service-factory", () => ({
  httpClient: {
    fetch: (...args: unknown[]) => fetchMock(...args),
    // No token: the hook stays on its poll and never builds a WebSocket.
    getWebSocketToken: async () => null,
  },
}));

import {
  ECONOMICS_POLL_INTERVAL_MS,
  useMergePipelineData,
} from "./useMergePipelineData";

const WEB = "qontinui/qontinui-web";
const GOOD = {
  as_of: "2026-12-27T12:00:00Z",
  repos: [{ repo: WEB, lands_in_window: 3 }],
};
// Set per test: what the economics read answers with.
let economicsResponse: () => Promise<unknown>;

const okJson = (body: unknown) =>
  Promise.resolve({ ok: true, status: 200, json: async () => body });

const asked = (part: string) =>
  fetchMock.mock.calls.filter(([url]) => String(url).includes(part)).length;

async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  economicsResponse = () => okJson(GOOD);
  fetchMock.mockReset();
  fetchMock.mockImplementation((url: string) =>
    url.includes("/pr-merge/merge-economics")
      ? economicsResponse()
      : okJson({ prs: [], proposals: [] })
  );
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function setHidden(hidden: boolean) {
  vi.spyOn(document, "hidden", "get").mockReturnValue(hidden);
  await act(async () => {
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(0);
  });
}

describe("useMergePipelineData — merge economics read", () => {
  it("an economics read that never answers does not hold back the PR list", async () => {
    economicsResponse = () => new Promise(() => {});
    const { result } = renderHook(() => useMergePipelineData());
    await advance(0);
    expect(asked("/pr-merge/prs")).toBe(1);

    await advance(15_000);
    expect(asked("/pr-merge/prs")).toBe(2);
    expect(result.current.economicsReadAt).toBeNull();
    expect(result.current.economicsMissed).toBe(0);
  });

  it("asks once per five minutes, not once per batch", async () => {
    renderHook(() => useMergePipelineData());
    await advance(60_000);
    expect(asked("/pr-merge/merge-economics")).toBe(1);

    await advance(ECONOMICS_POLL_INTERVAL_MS - 60_000);
    expect(asked("/pr-merge/merge-economics")).toBe(2);
  });

  it("asks every minute until the first answer, then every five", async () => {
    economicsResponse = () => okJson({});
    renderHook(() => useMergePipelineData());
    await advance(0);
    expect(asked("/pr-merge/merge-economics")).toBe(1);
    await advance(60_000);
    expect(asked("/pr-merge/merge-economics")).toBe(2);

    economicsResponse = () => okJson(GOOD);
    await advance(60_000);
    expect(asked("/pr-merge/merge-economics")).toBe(3);

    // Answered: a failure from here on does not bring the short step back.
    economicsResponse = () => okJson({});
    await advance(ECONOMICS_POLL_INTERVAL_MS - 60_000);
    expect(asked("/pr-merge/merge-economics")).toBe(3);
    await advance(60_000);
    expect(asked("/pr-merge/merge-economics")).toBe(4);
    await advance(60_000);
    expect(asked("/pr-merge/merge-economics")).toBe(4);
  });

  it("a hidden tab does not ask, and catches up when it is seen", async () => {
    renderHook(() => useMergePipelineData());
    await advance(0);
    await setHidden(true);
    await advance(2 * ECONOMICS_POLL_INTERVAL_MS);
    expect(asked("/pr-merge/merge-economics")).toBe(1);

    await setHidden(false);
    expect(asked("/pr-merge/merge-economics")).toBe(2);
  });

  it("a tab hidden for a moment does not ask again", async () => {
    renderHook(() => useMergePipelineData());
    await advance(0);
    await setHidden(true);
    await advance(90_000);
    await setHidden(false);
    expect(asked("/pr-merge/merge-economics")).toBe(1);
  });

  it("keeps the last answer and its time across missed readings, and counts them", async () => {
    const { result } = renderHook(() => useMergePipelineData());
    await advance(0);
    const readAt = result.current.economicsReadAt;
    expect(readAt).not.toBeNull();
    expect(result.current.economicsByRepo[WEB]?.lands_in_window).toBe(3);

    // The web backend's answer for a coord that did not answer in time.
    economicsResponse = () => okJson({});
    await advance(ECONOMICS_POLL_INTERVAL_MS);
    expect(result.current.economicsMissed).toBe(1);

    economicsResponse = () => Promise.reject(new Error("network down"));
    await advance(ECONOMICS_POLL_INTERVAL_MS);
    expect(result.current.economicsMissed).toBe(2);
    expect(result.current.economicsReadAt).toBe(readAt);
    expect(result.current.economicsByRepo[WEB]?.lands_in_window).toBe(3);

    economicsResponse = () => okJson(GOOD);
    await advance(ECONOMICS_POLL_INTERVAL_MS);
    expect(result.current.economicsMissed).toBe(0);
    expect(result.current.economicsReadAt).toBeGreaterThan(readAt!);
  });

  it("a first reading that fails is counted, with no answer to show", async () => {
    economicsResponse = () => okJson({});
    const { result } = renderHook(() => useMergePipelineData());
    await advance(0);
    expect(result.current.economicsReadAt).toBeNull();
    expect(result.current.economicsMissed).toBe(1);
    expect(result.current.economicsByRepo).toEqual({});
  });
});
