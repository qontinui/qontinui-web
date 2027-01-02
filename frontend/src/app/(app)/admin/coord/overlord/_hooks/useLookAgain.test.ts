import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { spawnAgent } from "@/lib/api/operations/agents";
import { listOverlordInterventions } from "@/lib/api/operations/overlordInterventions";
import { fetchRepos } from "@/lib/api/operations/repos";
import { NO_CONNECTION_MESSAGE } from "@/services/http-client";
import {
  PINNED_PAGE,
  withPageGuard,
} from "../../prompt-documents/__fixtures__/pageWriteGuard";
import { decisionId, sessionId } from "../__fixtures__/activity";
import {
  DEVICE,
  OTHER_DEVICE,
  wireDecision,
  wirePage,
  withLaterRow,
} from "../__fixtures__/record";
import { useLookAgain } from "./useLookAgain";

vi.mock("@/lib/api/operations/agents", () => ({ spawnAgent: vi.fn() }));
vi.mock("@/lib/api/operations/overlordInterventions", () => ({
  listOverlordInterventions: vi.fn(),
}));
vi.mock("@/lib/api/operations/repos", () => ({ fetchRepos: vi.fn() }));
const spawned = vi.mocked(spawnAgent);
const listed = vi.mocked(listOverlordInterventions);
const registered = vi.mocked(fetchRepos);

const ORDER = {
  decision: decisionId(1),
  session: sessionId(1),
  because: "The operator says that this session still had work to do.",
};
const NOWHERE = { evidence: { prs: [], worktrees: [] } };

const mount = (guard = PINNED_PAGE) =>
  renderHook(() => useLookAgain(), { wrapper: withPageGuard(guard) });

/** Asks for a new look at decision 1, and says what came of it. */
async function started(guard = PINNED_PAGE) {
  const { result } = mount(guard);
  await act(() => result.current.start(ORDER));
  return result.current.of(ORDER.decision);
}

const serve = (decision: Record<string, unknown>) =>
  listed.mockResolvedValue(wirePage([wireDecision(2), decision]));

const register = (...repos: string[]) =>
  registered.mockResolvedValue({
    repos: repos.map((repo) => ({ repo })),
  });

beforeEach(() => {
  localStorage.clear();
  listed.mockReset();
  serve(wireDecision(1));
  registered.mockReset();
  register("example/shop", "example/docs");
  spawned
    .mockReset()
    .mockImplementation(async () => Response.json({ agent_id: "the-new-run" }));
});

describe("useLookAgain", () => {
  it("starts a session where that decision was made, in the page's project", async () => {
    expect(await started()).toEqual({ state: "started", agent: "the-new-run" });
    expect(spawned).toHaveBeenCalledExactlyOnceWith(
      {
        target_device_id: DEVICE,
        repos: [{ repo: "example/shop" }],
        intent: `Look again at session ${ORDER.session}`,
        initial_prompt: `/next-move ${ORDER.session}\n\n${ORDER.because}`,
      },
      { tenant: "t-page" }
    );
    expect(registered).toHaveBeenCalledWith({ tenant: "t-page" });
  });

  it("starts it on the computer that judged it, whoever wrote into the record after that", async () => {
    for (const later of [null, OTHER_DEVICE]) {
      serve(withLaterRow(wireDecision(1), later));
      localStorage.clear();
      expect(await started()).toMatchObject({ state: "started" });
      expect(spawned).toHaveBeenLastCalledWith(
        expect.objectContaining({ target_device_id: DEVICE }),
        { tenant: "t-page" }
      );
    }
  });

  it("takes a repository of the project when the record names none", async () => {
    serve(wireDecision(1, NOWHERE));
    register("example/other");
    expect(await started()).toMatchObject({ state: "started" });
    expect(spawned).toHaveBeenCalledWith(
      expect.objectContaining({ repos: [{ repo: "example/other" }] }),
      { tenant: "t-page" }
    );
  });

  it("says exactly what is missing, and where you can start it yourself", async () => {
    serve(wireDecision(1, NOWHERE));
    register();
    expect(await started()).toEqual({
      state: "failed",
      why: "No repository of this project is known, and no session starts without one.",
      computer: DEVICE.slice(0, 8),
    });
    serve(wireDecision(1, { recorded_by_device_id: null }));
    expect(await started()).toEqual({
      state: "failed",
      why: "The record does not say which computer judged it.",
      computer: null,
    });
    listed.mockRejectedValueOnce(new Error("coord is busy"));
    expect(await started()).toMatchObject({
      why: "The record of the session could not be read.",
    });
    expect(spawned).not.toHaveBeenCalled();
  });

  it("says why coord refused", async () => {
    spawned.mockResolvedValueOnce(
      Response.json(
        { detail: { error: "pin_ineligible", reason: "offline" } },
        { status: 409 }
      )
    );
    expect(await started()).toMatchObject({
      state: "failed",
      why: "The computer that judged it is switched off.",
    });
    spawned.mockRejectedValueOnce(new Error(NO_CONNECTION_MESSAGE));
    expect(await started()).toMatchObject({
      state: "failed",
      why: "No connection to the server.",
    });
  });

  it("does not say that nothing started when no clear answer came back", async () => {
    const broken = new Response("");
    vi.spyOn(broken, "text").mockRejectedValue(new TypeError("network error"));
    const unclear: (() => Promise<Response>)[] = [
      async () => new Response("<html>", { status: 504 }),
      async () => Promise.reject(new Error("Request timed out")),
      async () => broken,
      async () => new Response("<html>"),
    ];
    for (const answer of unclear) {
      localStorage.clear();
      spawned.mockImplementationOnce(answer);
      expect(await started()).toEqual({ state: "perhaps" });
    }
  });

  it("remembers for a day what it started, so that a reload starts no second one", async () => {
    await started();
    expect(mount().result.current.of(ORDER.decision)).toEqual({
      state: "started",
      agent: "the-new-run",
    });
    expect(mount().result.current.of(decisionId(2))).toBeNull();
    const elsewhere = { ...PINNED_PAGE, pin: { tenant: "another" } };
    expect(mount(elsewhere).result.current.of(ORDER.decision)).toBeNull();

    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 25 * 3_600_000 });
    try {
      expect(mount().result.current.of(ORDER.decision)).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("starts nothing in another project, also when it changes while the record is read", async () => {
    const changed = { state: "failed", why: expect.stringContaining("Reload") };
    expect(
      await started({ ...PINNED_PAGE, writeAllowed: () => false })
    ).toMatchObject(changed);
    expect(listed).not.toHaveBeenCalled();

    const writeAllowed = vi.fn(() => false).mockReturnValueOnce(true);
    expect(await started({ ...PINNED_PAGE, writeAllowed })).toMatchObject(
      changed
    );
    expect(listed).toHaveBeenCalledOnce();
    expect(spawned).not.toHaveBeenCalled();
  });
});
