import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { answer, ask, daysAgo, gate, NOW, SLUG, STARTS } from "./testData";
import { Fails, httpClientOf, testServer, WAITS } from "./testServer";

let server = testServer();
vi.mock("@/services/service-factory", async () => ({
  httpClient: httpClientOf(() => server),
}));

import { valueOf } from "./types";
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
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  server = testServer();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("reading one plan", () => {
  it("shows each part as soon as it is there", async () => {
    server.gates = WAITS;
    const { result } = read();
    expect(result.current.recordOnTheWay).toBe(true);
    await waitFor(() => expect(result.current.recordOnTheWay).toBe(false));
    const { progress, missing, readAt } = result.current;
    expect(progress.title).toBe("A plan with four phases");
    expect(progress.phases.confirmed?.confirmed).toBe(1);
    expect(progress.state.kind).toBe("reading");
    expect(progress.waits.state).toBe("reading");
    expect(missing).toEqual([]);
    expect(readAt).not.toBeNull();
  });

  it("names the part that failed and keeps the others", async () => {
    server.gates = new Fails(502);
    const { result } = await settled();
    const { progress, missing, late, unknown } = result.current;
    expect(missing).toEqual(["what it waits for"]);
    expect(progress.state.kind).toBe("not_known");
    expect(progress.waits.state).toBe("not_read");
    expect(progress.phases.confirmed?.confirmed).toBe(1);
    expect({ late, unknown }).toEqual({ late: false, unknown: false });
  });

  it.each([
    ["leaves out", { delivery: null, citations: null }],
    [
      "could not read",
      { delivery_error: "timeout", citations: [], citations_error: "timeout" },
    ],
  ])("names the parts that a plan's answer %s", async (_name, more) => {
    server.plan = {
      ...(testServer().plan as object),
      ...more,
      document_status_read: false,
    };
    const { result } = await settled();
    expect(result.current.missing).toEqual([
      "the proof of its phases",
      "its pull requests",
      "the status in its own text",
    ]);
  });

  it("counts only the plan's own answer for when it read that there is none", async () => {
    server.gates = { gates: [] };
    server.plan = new Fails(404);
    const { result } = read();
    await waitFor(() => expect(result.current.unknown).toBe(true));
    const first = result.current.readAt ?? 0;
    const later = first + 3 * 3_600_000;
    const clock = vi.spyOn(Date, "now").mockReturnValue(later);
    await act(() => result.current.refresh());
    clock.mockRestore();
    expect(result.current.readAt).toBe(later);
  });

  it("takes a 404 for the plan as an answer: there is none", async () => {
    server.plan = new Fails(404);
    const { result } = read();
    await waitFor(() => expect(result.current.unknown).toBe(true));
    expect(result.current.missing).toEqual([]);

    // From then on only that is asked again.
    server.asked.length = 0;
    await act(() => result.current.refresh());
    expect(server.asked).toHaveLength(1);
    server.plan = testServer().plan;
    server.gates = { gates: [question] };
    server.questions = { "q-1": openQuestion };
    await act(() => result.current.refresh());
    expect(result.current.unknown).toBe(false);
    // Everything is read then, and nothing counts as failed.
    expect(result.current.missing).toEqual([]);
    expect(result.current.progress.waits.state).toBe("read");
    expect(result.current.progress.state.kind).toBe("needs_you");
  });

  it("forgets a part that failed once it is no longer needed", async () => {
    server.progress = new Fails(502);
    server.liveSessions = new Fails(502);
    server.gates = { gates: [question] };
    server.questions = { "q-1": new Fails(502) };
    const { result } = await settled();
    expect(result.current.missing).toEqual([
      "coord's summary of its sessions, pull requests and dates",
      "who works on it now",
      "a question it waits for",
    ]);
    server.progress = answer({
      decisions: {
        state: "read",
        items: [ask({ kind: "question", text: "Which?", question_id: "q-1" })],
      },
    });
    await act(() => result.current.refresh());
    expect(result.current.missing).toEqual([]);
    expect(result.current.late).toBe(false);
  });

  it("does not hold a question against the page that coord answers itself", async () => {
    server.gates = { gates: [question] };
    server.questions = { "q-1": openQuestion };
    const { result } = await settled();
    server.questions = { "q-1": new Fails(502) };
    await act(() => result.current.refresh());
    expect(result.current.late).toBe(true);
    server.progress = answer({
      decisions: {
        state: "read",
        items: [ask({ kind: "question", text: "Which?", question_id: "q-1" })],
      },
    });
    await act(() => result.current.refresh());
    expect(result.current.late).toBe(false);
  });

  it("refuses the gates of other plans", async () => {
    server.gates = {
      gates: [{ ...gate(), work_unit_slug: "another-plan" }],
    };
    const { result } = await settled();
    expect(result.current.missing).toEqual(["what it waits for"]);
  });

  it("knows when it did not get every gate", async () => {
    const complete = async () => {
      const { result } = await settled();
      return valueOf(result.current.progress.waits)?.complete;
    };
    server.gates = { gates: [gate()], total: 501, truncated: true };
    expect(await complete()).toBe(false);
    // A full page that names no total may not be all either.
    const full = Array.from({ length: 500 }, (_, i) =>
      gate({ gate_id: `g-${i}` })
    );
    server.gates = { gates: full };
    expect(await complete()).toBe(false);
    server.gates = { gates: full.slice(1) };
    expect(await complete()).toBe(true);
  });
});

describe("what coord's answer for one plan adds", () => {
  it("is asked from older reads while coord does not serve it", async () => {
    server.gates = { gates: [question] };
    server.questions = { "q-1": openQuestion };
    server.liveSessions = [
      {
        session_id: "session-1",
        updated_at: daysAgo(0),
        custody: { state: "sole", session_id: "s-1", session_name: "do it" },
      },
    ];
    const { result } = await settled();
    const { missing, progress } = result.current;
    expect(missing).toEqual([]);
    expect(progress.state.kind).toBe("needs_you");
    expect(progress.state.sentence).toContain("Which of the two is right?");
    expect(askedFor("include_live_sessions=true")).toHaveLength(1);
  });

  it.each([
    [
      { state: "sole", session_id: "s-1", session_name: "do it" },
      "do it reported work on it just now.",
    ],
    [
      { state: "ambiguous", live_session_count: 3 },
      "A session reported work on it just now.",
    ],
  ])("names the session that works: %j", async (custody, words) => {
    server.liveSessions = [{ updated_at: daysAgo(0), custody }];
    const { result } = await settled();
    expect(result.current.progress.state.kind).toBe("working");
    expect(result.current.progress.state.sentence).toBe(words);
  });

  it("makes those reads needless", async () => {
    server.gates = { gates: [question] };
    server.progress = answer();
    await settled();
    expect(askedFor("include_live_sessions")).toEqual([]);
    expect(askedFor("agent-questions")).toEqual([]);
  });

  it("does not take a failure for 'not served'", async () => {
    server.progress = new Fails(500);
    const { result } = await settled();
    expect(result.current.missing).toEqual([
      "coord's summary of its sessions, pull requests and dates",
    ]);
  });

  it("asks for the questions of open gates only", async () => {
    const answered = gate({ ...question, gate_id: "g", verdict: "cleared" });
    server.gates = { gates: [answered] };
    await settled();
    expect(askedFor("agent-questions")).toEqual([]);
  });

  it("cannot say what is asked when the question is not read", async () => {
    server.gates = { gates: [question] };
    const { result } = await settled();
    expect(result.current.progress.state).toMatchObject({
      kind: "not_known",
      sentence:
        "Cannot tell how this plan stands. Whether it waits for you could not be read.",
    });
    expect(result.current.missing).toContain("a question it waits for");
    expect(askedFor("agent-questions/q-1")).toHaveLength(1);
  });

  it("keeps the questions when the gates or a question fail later", async () => {
    server.gates = { gates: [question] };
    server.questions = { "q-1": openQuestion };
    const { result } = await settled();
    const again = async () => {
      await act(() => result.current.refresh());
      const { late, progress } = result.current;
      return [late, progress.state.kind];
    };
    server.gates = new Fails(502);
    expect(await again()).toEqual([true, "needs_you"]);
    server.gates = { gates: [question] };
    expect(await again()).toEqual([false, "needs_you"]);
    server.questions = { "q-1": new Fails(500) };
    expect(await again()).toEqual([true, "needs_you"]);
  });

  it("shows one question while another is still on its way", async () => {
    const other = gate({
      ...question,
      gate_id: "g-2",
      predicate: { kind: "question_answered", question_id: "q-2" },
    });
    server.gates = { gates: [question, other] };
    server.questions = { "q-1": openQuestion, "q-2": WAITS };
    const { result } = await settled();
    expect(result.current.progress.state.kind).toBe("needs_you");
  });

  it("is still being read while the question is", async () => {
    server.gates = { gates: [question] };
    server.questions = { "q-1": WAITS };
    const { result } = read();
    await waitFor(() =>
      expect(result.current.progress.waits.state).toBe("read")
    );
    expect(result.current.progress.state.kind).toBe("reading");
  });

  it.each([
    ["fails", new Fails(500)],
    ["does not name the plan", null],
  ])("is missing when the list %s", async (_name, liveSessions) => {
    server.liveSessions = liveSessions;
    const { result } = await settled();
    expect(result.current.missing).toContain("who works on it now");
    expect(result.current.progress.state.tone).not.toBe("red");
  });
});

describe("reading it again", () => {
  it("keeps the last good answer when that fails, and says how old it is", async () => {
    server.gates = { gates: [gate(STARTS)] };
    const { result } = await settled();
    expect(result.current.late).toBe(false);
    const first = result.current.readAt;

    server.gates = new Fails(502);
    vi.setSystemTime(NOW + 60_000);
    await act(() => result.current.refresh());
    const { late, missing, progress, readAt, now } = result.current;
    expect(late).toBe(true);
    expect(missing).toEqual([]);
    expect(progress.state.kind).toBe("waiting");
    expect(readAt).toBe(first);
    expect(now).toBeGreaterThan(first ?? Infinity);
  });

  it("is as old as the question that could not be read again", async () => {
    server.gates = { gates: [question] };
    server.questions = { "q-1": openQuestion };
    const { result } = await settled();
    const first = result.current.readAt;
    server.questions = { "q-1": new Fails(502) };
    vi.setSystemTime(NOW + 60_000);
    await act(() => result.current.refresh());
    expect(result.current.late).toBe(true);
    expect(result.current.readAt).toBe(first);
  });

  it("is not called late when only an older read failed after it", async () => {
    const { result } = await settled();
    const quick = server.plan;
    let fail: () => void = () => {};
    server.plan = new Promise((done) => {
      fail = () => done(new Fails(502));
    }) as never;
    let slow: Promise<unknown> = Promise.resolve();
    act(() => {
      slow = result.current.refresh();
    });
    server.plan = quick;
    await act(() => result.current.refresh());
    await act(async () => {
      fail();
      await slow;
    });
    expect(result.current.late).toBe(false);
  });

  it("happens every minute", async () => {
    vi.useRealTimers();
    vi.useFakeTimers({ shouldAdvanceTime: true, now: NOW });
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
