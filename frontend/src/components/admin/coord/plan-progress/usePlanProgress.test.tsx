import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { answer, daysAgo, gate, SLUG, STARTS } from "./testData";
import { Fails, httpClientOf, testServer, WAITS } from "./testServer";

let server = testServer();
vi.mock("@/services/service-factory", async () => ({
  httpClient: httpClientOf(() => server),
}));

import { PLAN_POLL_MS, usePlanProgress } from "./usePlanProgress";

const read = () =>
  renderHook(({ slug }) => usePlanProgress(slug), {
    initialProps: { slug: SLUG },
  });

/** Reads the plan until nothing is on its way any more. */
async function settled() {
  const view = read();
  await waitFor(() =>
    expect(view.result.current.progress.state.kind).not.toBe("reading")
  );
  return view;
}

const askedFor = (part: string) =>
  server.asked.filter((url) => url.includes(part));

const question = gate({
  clearance_audience: "operator",
  predicate: { kind: "question_answered", question_id: "q-1" },
});

const openQuestion = {
  question_id: "q-1",
  question: "Which of the two is right?",
  audience: "operator",
  responded_at: null,
  withdrawn_at: null,
};

beforeEach(() => {
  server = testServer();
});

describe("reading one plan", () => {
  it("shows each part as soon as it is there", async () => {
    server.gates = WAITS;
    const { result } = read();
    expect([...result.current.onTheWay]).toEqual([
      "record",
      "gates",
      "answer",
      "workingNow",
    ]);
    await waitFor(() =>
      expect([...result.current.onTheWay]).toEqual(["gates"])
    );
    const { progress, missing, readAt } = result.current;
    expect(progress.title).toBe("A plan with four phases");
    expect(progress.phases.confirmed?.confirmed).toBe(1);
    expect(progress.state.kind).toBe("reading");
    expect(missing.size).toBe(0);
    expect(readAt).not.toBeNull();
  });

  it("names the part that failed and keeps the others", async () => {
    server.gates = new Fails(502);
    const { result } = await settled();
    const { progress, missing, onTheWay, late, unknown } = result.current;
    expect([...missing]).toEqual(["gates"]);
    expect(onTheWay.size).toBe(0);
    expect(progress.state.kind).toBe("not_known");
    expect(progress.waits).toBeNull();
    expect(progress.phases.confirmed?.confirmed).toBe(1);
    expect({ late, unknown }).toEqual({ late: false, unknown: false });
  });

  it("names the parts that a plan's answer leaves out", async () => {
    server.plan = {
      ...(testServer().plan as object),
      delivery: null,
      citations: null,
    };
    const { result } = await settled();
    expect([...result.current.missing]).toEqual(["proof", "citations"]);
  });

  it("takes a 404 for the plan as an answer: there is none", async () => {
    server.plan = new Fails(404);
    const { result } = read();
    await waitFor(() => expect(result.current.unknown).toBe(true));
    expect(result.current.missing.has("record")).toBe(false);
  });

  it("refuses the gates of other plans", async () => {
    server.gates = {
      gates: [{ ...gate(), work_unit_slug: "another-plan" }],
    };
    const { result } = await settled();
    expect([...result.current.missing]).toEqual(["gates"]);
  });

  it("knows when it did not get every gate", async () => {
    server.gates = { gates: [gate()], total: 501, truncated: true };
    const { result } = await settled();
    expect(result.current.progress.waits?.complete).toBe(false);
  });
});

describe("what coord's answer for one plan adds", () => {
  it("is asked from older reads while coord does not serve it", async () => {
    server.gates = { gates: [question] };
    server.questions = { "q-1": openQuestion };
    server.liveSessions = [
      { agent_session_id: "s", session_name: "it", updated_at: daysAgo(0) },
    ];
    const { result } = await settled();
    const { served, missing, progress } = result.current;
    expect({ served, missing: [...missing] }).toEqual({
      served: false,
      missing: [],
    });
    expect(progress.state.kind).toBe("needs_you");
    expect(progress.state.sentence).toContain("Which of the two is right?");
    expect(askedFor("include_live_sessions=true")).toHaveLength(1);
  });

  it("makes those reads needless", async () => {
    server.gates = { gates: [question] };
    server.progress = answer();
    const { result } = await settled();
    expect(result.current.served).toBe(true);
    expect(askedFor("include_live_sessions")).toEqual([]);
    expect(askedFor("agent-questions")).toEqual([]);
  });

  it("does not take a failure for 'not served'", async () => {
    server.progress = new Fails(500);
    const { result } = await settled();
    expect(result.current.missing.has("answer")).toBe(true);
  });

  it("asks for the questions of open gates only", async () => {
    const answered = gate({ ...question, gate_id: "g", verdict: "cleared" });
    server.gates = { gates: [answered] };
    await settled();
    expect(askedFor("agent-questions")).toEqual([]);
  });

  it("cannot say what he is asked when the question is not read", async () => {
    server.gates = { gates: [question] };
    const { result } = await settled();
    expect(result.current.progress.state.kind).not.toBe("stopped");
    expect(askedFor("agent-questions/q-1")).toHaveLength(1);
  });

  it("is still being read while the question is", async () => {
    server.gates = { gates: [question] };
    server.questions = { "q-1": WAITS };
    const { result } = read();
    await waitFor(() => expect(result.current.onTheWay.size).toBe(0));
    expect(result.current.progress.state.kind).toBe("reading");
  });

  it.each([
    ["fails", new Fails(500)],
    ["does not name the plan", null],
  ])("is missing when the list %s", async (_name, liveSessions) => {
    server.liveSessions = liveSessions;
    const { result } = await settled();
    expect([...result.current.missing]).toEqual(["workingNow"]);
    expect(result.current.progress.state.tone).not.toBe("red");
  });
});

describe("reading it again", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("keeps the last good answer when that fails, and says how old it is", async () => {
    server.gates = { gates: [gate(STARTS)] };
    const { result } = await settled();
    expect(result.current.late).toBe(false);
    const first = result.current.readAt;

    server.gates = new Fails(502);
    await act(async () => {
      await new Promise((r) => setTimeout(r, 5));
      await result.current.refresh();
    });
    const { late, missing, progress, readAt, now } = result.current;
    expect(late).toBe(true);
    expect(missing.size).toBe(0);
    expect(progress.state.kind).toBe("waiting");
    expect(readAt).toBe(first);
    expect(now).toBeGreaterThan(first ?? Infinity);
  });

  it("happens every minute", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await settled();
    expect(askedFor("/gates/list")).toHaveLength(1);
    await act(() => vi.advanceTimersByTimeAsync(PLAN_POLL_MS));
    expect(askedFor("/gates/list")).toHaveLength(2);
  });

  it("starts empty for another plan", async () => {
    const { result, rerender } = await settled();
    rerender({ slug: "another-plan" });
    expect(result.current.progress.title).toBe("another-plan");
    expect(result.current.progress.state.kind).toBe("reading");
    await waitFor(() => expect(result.current.unknown).toBe(true));
  });
});
