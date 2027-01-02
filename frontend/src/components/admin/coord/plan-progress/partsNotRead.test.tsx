/**
 * Each part that the page of a plan is made from fails once. An empty list and
 * a list that could not be read look alike in the data, so this looks at the
 * sentences: none may claim that nothing is there when nobody could look.
 */

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PlanProgressAnswer } from "./types";
import { answer, gate, NOW, SLUG } from "./testData";
import {
  Fails,
  httpClientOf,
  planAnswer,
  testServer,
  type TestServer,
} from "./testServer";

let server = testServer();
vi.mock("@/services/service-factory", async () => ({
  httpClient: httpClientOf(() => server),
}));
vi.mock("@/contexts/auth-context", () => ({
  useAuth: () => ({ isCoordAdmin: true }),
}));

import { PlanPage } from "./PlanPage";

const NO_START = /nothing is set to start it|no session is set to start/i;
const NO_WAIT = /waits for nothing/i;
const NO_CHANGE = /No change is recorded|Nothing is recorded since/;
const NO_SESSION = /none is known to have worked|nobody is known to have/i;
const NO_PULL_REQUEST = /None names this plan/;
const STOPPED = /Stopped\. /;
const NO_PHASE_CONFIRMED = /No phase is confirmed yet/;

/** Everything was read, and each part is empty. */
const empty = (): TestServer =>
  testServer({
    plan: planAnswer(
      {},
      {
        recent_history: [],
        delivery: {
          phases_declared_indices: [1, 2, 3, 4],
          phases_delivered: [],
          phases_attested: [],
          phases_remaining: [1, 2, 3, 4],
        },
      }
    ),
    progress: answer(),
  });

const NOT_READ = { state: "not_read", reason: "it failed" } as never;

const withoutCoordsAnswer = (s: TestServer) => {
  s.progress = new Fails(500);
};

/** One part of coord's answer. Older reads can stand in for some of them. */
const without = (key: keyof PlanProgressAnswer) => (s: TestServer) => {
  s.progress = { ...answer(), [key]: NOT_READ };
};

/** What fails, and what may not be said then. */
const PARTS: [string, (s: TestServer) => void, RegExp[]][] = [
  [
    "the plan's record",
    (s) => {
      s.plan = new Fails(500);
    },
    [NO_CHANGE, NO_PHASE_CONFIRMED],
  ],
  [
    "the changes of its status",
    (s) => {
      s.plan = { ...(s.plan as object), recent_history: undefined };
    },
    [NO_CHANGE],
  ],
  [
    "the proof of its phases",
    (s) => {
      s.plan = { ...(s.plan as object), delivery: null };
    },
    [NO_CHANGE, NO_PHASE_CONFIRMED],
  ],
  [
    "the proof, with an error beside it",
    (s) => {
      s.plan = { ...(s.plan as object), delivery_error: "timeout" };
    },
    [NO_CHANGE, NO_PHASE_CONFIRMED],
  ],
  [
    "what it waits for",
    (s) => {
      s.gates = new Fails(502);
    },
    [NO_WAIT],
  ],
  [
    "a part of what it waits for",
    (s) => {
      s.gates = { gates: [], total: 501, truncated: true };
    },
    [NO_WAIT],
  ],
  ["coord's answer", withoutCoordsAnswer, [NO_CHANGE, NO_SESSION]],
  [
    "coord's answer and the citations",
    (s) => {
      withoutCoordsAnswer(s);
      s.plan = { ...(s.plan as object), citations_error: "timeout" };
    },
    [NO_CHANGE, NO_SESSION, NO_PULL_REQUEST],
  ],
  [
    "coord's answer and who works on it",
    (s) => {
      withoutCoordsAnswer(s);
      s.liveSessions = new Fails(500);
    },
    [NO_CHANGE, NO_SESSION, STOPPED],
  ],
  [
    "a question",
    (s) => {
      withoutCoordsAnswer(s);
      s.gates = {
        gates: [
          gate({ predicate: { kind: "question_answered", question_id: "q" } }),
        ],
      };
    },
    [NO_WAIT, STOPPED],
  ],
  [
    "the plans that come first",
    (s) => {
      without("waits_for_plans")(s);
      s.plan = new Fails(500);
    },
    [NO_WAIT],
  ],
  ["the sessions", without("sessions"), [NO_SESSION, NO_CHANGE]],
  ["who works on it", without("working_now"), []],
  [
    "the pull requests",
    (s) => {
      without("pull_requests")(s);
      s.plan = { ...(s.plan as object), citations: null };
    },
    [NO_PULL_REQUEST, NO_CHANGE, STOPPED],
  ],
];

/** All sentences of the page, with every part of it open. */
async function sentences(): Promise<string[]> {
  render(<PlanPage slug={SLUG} />);
  await waitFor(() =>
    expect(screen.getByTestId("coord-plan-state")).not.toHaveTextContent(
      "Reading the plan…"
    )
  );
  for (const closed of document.querySelectorAll(
    'button[aria-expanded="false"]'
  ))
    if (!/Read the plan/.test(closed.textContent ?? ""))
      fireEvent.click(closed);
  return [...document.querySelectorAll("p, h2, h3, span, button, div")]
    .filter((node) => node.children.length === 0 || node.matches("p, h2, h3"))
    .map((node) => node.textContent ?? "")
    .concat(
      screen.getByTestId("coord-plan-state").textContent ?? "",
      screen.getByTestId("coord-plan-page").textContent ?? ""
    );
}

const ALL = [
  NO_START,
  NO_WAIT,
  NO_CHANGE,
  NO_SESSION,
  NO_PULL_REQUEST,
  STOPPED,
  NO_PHASE_CONFIRMED,
];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  server = empty();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("a part that could not be read", () => {
  it("is none when everything was read: then the page says what is not there", async () => {
    const said = await sentences();
    for (const words of ALL)
      expect(
        said.some((s) => words.test(s)),
        String(words)
      ).toBe(true);
    expect(said.join("\n")).not.toMatch(/could not be read|not known/i);
  });

  it.each(PARTS)(
    "is %s: nobody says that there is none",
    async (_n, fail, silent) => {
      fail(server);
      const said = await sentences();
      for (const words of silent)
        expect(said.filter((s) => words.test(s))).toEqual([]);
      // And the page says that something is missing.
      expect(said.join("\n")).toMatch(
        /could not be read|not known|could be read at once/i
      );
    }
  );
});
