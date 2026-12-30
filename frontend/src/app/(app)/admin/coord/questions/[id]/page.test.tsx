/**
 * `/admin/coord/questions/[id]` — absence is UNKNOWN, not "not found".
 *
 * Follow-up to #1110, which removed the false all-clear from the INBOX and
 * amended R6 of `docs/console-ui-style-guide.md` to say a failed read needs
 * its own flag that every derived surface consults. Its sweep looked for
 * `RecordList`'s `empty=` prop and so never reached this route, where the same
 * slot is the trailing arm of a `question === null` ternary. That arm said
 * **"Question {id} not found."** for a read that failed — the inbox's green
 * all-clear in the singular, and a stronger claim, because it tells the
 * operator the record is GONE.
 *
 * This route had NO test file before this one, so every assertion below is
 * new ground rather than a tightened existing one.
 *
 * Each assertion checks **both directions** — the honest copy present AND the
 * false claim gone — for the reason #1110's tests give: a build that rendered
 * both would still be reassuring, and reassurance is the failure mode.
 *
 * The last block extends the same rule to the THIRD terminal state, `withdrawn`
 * (plan
 * `2026-09-20-a-pending-operator-question-outlives-the-condition-that-motivated-it`):
 * a live composer over a row that must not be answered is the same hazard as a
 * live composer over a body that could not be read.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { toast } from "sonner";

const get = vi.fn();
const post = vi.fn();
vi.mock("@/services/service-factory", () => ({
  httpClient: {
    // The page reads and answers through `lib/api/operations/agentQuestions.ts`,
    // which calls `httpClient.fetch`; route it to the `get` / `post` stubs by
    // method, the POST with its parsed body, so the assertions keep their
    // `(url, body)` shape. A rejection passes through as before.
    fetch: async (url: string, init: { method?: string; body?: string } = {}) =>
      new Response(
        JSON.stringify(
          (init.method === "POST"
            ? await post(url, JSON.parse(init.body ?? "null"))
            : await get(url)) ?? null
        )
      ),
  },
}));

let routeId: string | undefined = "q-1";
const push = vi.fn();
vi.mock("next/navigation", () => ({
  useParams: () => (routeId === undefined ? {} : { id: routeId }),
  useRouter: () => ({ push }),
}));

let isCoordAdmin = true;
vi.mock("@/contexts/auth-context", () => ({
  useAuth: () => ({ user: { email: "op@example.com" }, isCoordAdmin }),
}));

// Not under test, and ESM-only — the markdown renderer would drag remark's
// whole ESM chain into this suite for a `<Context>` panel nothing asserts.
vi.mock("react-markdown", () => ({
  default: ({ children }: { children?: string }) => <div>{children}</div>,
}));
vi.mock("remark-gfm", () => ({ default: () => undefined }));

// `DestructiveButton` refuses synthetic clicks (`isTrusted === false`), which
// every jsdom `fireEvent.click` is. Swapped for a plain button so the proposal
// approve CONFIRM step can be driven; the confirm step itself is what is
// under test here, not the synthetic-click gate.
vi.mock("@/components/ui/destructive-button", () => ({
  isSyntheticClick: () => false,
  DestructiveButton: (props: Record<string, unknown>) => (
    <button type="button" {...props} />
  ),
}));

import CoordQuestionDetailPage from "./page";

const QUESTION = {
  question_id: "q-1",
  agent_id: "01a01de1-9d08-7c31-a055-271ad6df6217",
  question: "Bump or pin the dependency?",
  created_at: "2026-08-20T09:00:00Z",
};

/** The shape `httpClient.get` throws — the status is embedded in the message. */
const httpError = (status: number) =>
  new Error(`GET /api/v1/operations/agent-questions/q-1 failed: ${status} - x`);

beforeEach(() => {
  routeId = "q-1";
  isCoordAdmin = true;
  get.mockReset();
  post.mockReset();
  push.mockReset();
  // Panels persist their open state; a collapse must not leak between tests.
  window.localStorage.clear();
});

describe("a read that never landed is UNKNOWN, not 'not found'", () => {
  it("does not claim the question is missing when coord is unreachable", async () => {
    get.mockRejectedValue(new Error("Failed to fetch"));

    render(<CoordQuestionDetailPage />);

    await waitFor(() => {
      expect(
        screen.getByTestId("coord-question-unreadable")
      ).toBeInTheDocument();
    });
    // The honest claim, in the operator's own words.
    expect(screen.getByTestId("coord-question-unreadable")).toHaveTextContent(
      /could not be read/
    );
    expect(screen.getByTestId("coord-question-unreadable")).toHaveTextContent(
      /unknown/
    );
    // And the false one is GONE, not merely accompanied.
    expect(
      screen.queryByTestId("coord-question-not-found")
    ).not.toBeInTheDocument();
  });

  it("treats a 500 as unreadable too — only a 404 is coord answering", async () => {
    get.mockRejectedValue(httpError(500));

    render(<CoordQuestionDetailPage />);

    await waitFor(() => {
      expect(
        screen.getByTestId("coord-question-unreadable")
      ).toBeInTheDocument();
    });
    expect(
      screen.queryByTestId("coord-question-not-found")
    ).not.toBeInTheDocument();
  });

  it("treats an unrecognised 200 as unreadable, not as a question", async () => {
    // A wrapper body, a coord error envelope or a `null` all pass
    // `typeof body === "object"`. The blind cast this replaces made `question`
    // a TRUTHY object with every field undefined, which rendered an empty
    // heading above a LIVE composer — an operator could answer a question
    // they were never shown.
    get.mockResolvedValue({ detail: "not authorized" });

    render(<CoordQuestionDetailPage />);

    await waitFor(() => {
      expect(
        screen.getByTestId("coord-question-unreadable")
      ).toBeInTheDocument();
    });
    // The composer must not be live over a body we could not read.
    expect(
      screen.queryByTestId("coord-question-response-textarea")
    ).not.toBeInTheDocument();
    expect(
      screen.queryByTestId("coord-question-submit")
    ).not.toBeInTheDocument();
  });

  it("treats a null 200 body as unreadable rather than as a missing row", async () => {
    get.mockResolvedValue(null);

    render(<CoordQuestionDetailPage />);

    await waitFor(() => {
      expect(
        screen.getByTestId("coord-question-unreadable")
      ).toBeInTheDocument();
    });
    expect(
      screen.queryByTestId("coord-question-not-found")
    ).not.toBeInTheDocument();
  });
});

describe("over-correction guards — coord ANSWERING is still real information", () => {
  it("keeps the calm 'not found' copy for a 404, and no failure banner", async () => {
    get.mockRejectedValue(httpError(404));

    render(<CoordQuestionDetailPage />);

    await waitFor(() => {
      expect(
        screen.getByTestId("coord-question-not-found")
      ).toBeInTheDocument();
    });
    // Reports the fact and names the readings; it must NOT diagnose one.
    // Coord's lookup filters on tenant as well as id, and a 404 can be raised
    // by something in the chain that never reached coord.
    const copy = screen.getByTestId("coord-question-not-found");
    expect(copy).toHaveTextContent(/was not returned/);
    expect(copy).toHaveTextContent(/no such question exists for this tenant/);
    expect(copy).toHaveTextContent(/never reached coord/);
    // Not flattened into the unknown arm...
    expect(
      screen.queryByTestId("coord-question-unreadable")
    ).not.toBeInTheDocument();
    // ...and not reported as a load failure either: coord answered.
    expect(screen.queryByText(/Failed to load:/)).not.toBeInTheDocument();
  });

  it("still renders a question that was read successfully", async () => {
    get.mockResolvedValue(QUESTION);

    render(<CoordQuestionDetailPage />);

    await waitFor(() => {
      expect(screen.getByTestId("coord-question-meta")).toBeInTheDocument();
    });
    expect(
      screen.getByText("Bump or pin the dependency?")
    ).toBeInTheDocument();
    expect(
      screen.getByTestId("coord-question-response-textarea")
    ).toBeInTheDocument();
    expect(
      screen.queryByTestId("coord-question-unreadable")
    ).not.toBeInTheDocument();
    expect(
      screen.queryByTestId("coord-question-not-found")
    ).not.toBeInTheDocument();
  });
});

describe("the recommendation survives the click from needs-you", () => {
  async function renderRow(row: Record<string, unknown>) {
    get.mockResolvedValue({ ...QUESTION, ...row });
    render(<CoordQuestionDetailPage />);
    await waitFor(() => {
      expect(screen.getByTestId("coord-question-meta")).toBeInTheDocument();
    });
  }

  it("shows the recommendation and what overturning it costs", async () => {
    await renderRow({
      shape: "fork_with_recommendation",
      recommendation: "Pin it",
      if_overturned: "A bump re-opens the CVE review",
    });
    const block = screen.getByTestId("coord-question-recommendation");
    expect(block).toHaveTextContent("Recommended: Pin it");
    expect(block).toHaveTextContent(
      "If overturned: A bump re-opens the CVE review"
    );
    expect(
      screen.queryByTestId("coord-question-no-recommendation")
    ).not.toBeInTheDocument();
  });

  it("omits the overturned line when the asker gave none", async () => {
    await renderRow({
      shape: "fork_with_recommendation",
      recommendation: "Pin it",
    });
    expect(
      screen.getByTestId("coord-question-recommendation")
    ).not.toHaveTextContent("If overturned");
  });

  it("names an open question as one", async () => {
    await renderRow({ shape: "open_question" });
    expect(
      screen.getByTestId("coord-question-no-recommendation")
    ).toHaveTextContent("Open question — no recommendation");
  });

  it("calls a mirrored gate an approval, not an open question", async () => {
    await renderRow({
      shape: "open_question",
      effect_kind: "gate",
      effect_ref: { id: "g-1", gate_id: "g-1" },
      options: ["met", "not_met"],
    });
    expect(
      screen.getByTestId("coord-question-no-recommendation")
    ).toHaveTextContent("Approval — no recommendation");
  });

  it("never reads an unreadable recommendation as none given", async () => {
    await renderRow({ shape: "unknown" });
    const line = screen.getByTestId("coord-question-no-recommendation");
    expect(line).toHaveTextContent("Recommendation unknown (could not be read)");
    expect(line).not.toHaveTextContent("no recommendation");
  });

  it("says nothing on a coord build that does not serve the shape", async () => {
    await renderRow({});
    expect(
      screen.queryByTestId("coord-question-recommendation")
    ).not.toBeInTheDocument();
    expect(
      screen.queryByTestId("coord-question-no-recommendation")
    ).not.toBeInTheDocument();
  });
});

describe("a route with no id explains itself instead of loading forever", () => {
  it("clears the skeleton rather than pinning it", async () => {
    routeId = undefined;
    get.mockResolvedValue(QUESTION);

    const { container } = render(<CoordQuestionDetailPage />);

    await waitFor(() => {
      expect(screen.getByTestId("coord-question-no-id")).toBeInTheDocument();
    });
    // Not the generic unreadable copy, which would interpolate an empty id
    // into "Question  could not be read".
    expect(
      screen.queryByTestId("coord-question-unreadable")
    ).not.toBeInTheDocument();
    // The bail used to skip the `finally`, leaving `loading` true forever:
    // a skeleton, no error, indistinguishable from a slow read.
    expect(container.querySelectorAll(".animate-pulse")).toHaveLength(0);
    expect(get).not.toHaveBeenCalled();
  });
});

describe("a superseded read cannot paint the previous question under the new id", () => {
  it("drops question A's slow response after the route moved to B", async () => {
    // App Router keeps this component MOUNTED across an `[id]` change, so the
    // effect re-runs rather than the state being thrown away. Without the
    // generation guard, A's late `setQuestion` wins — the operator reads
    // question A while the breadcrumb, and `onSubmit`'s POST, both say B.
    // Answering the wrong agent is the failure this closes.
    let releaseA: (v: unknown) => void = () => {};
    const A = { question_id: "q-A", question: "Question A — do NOT show me" };
    const B = { question_id: "q-B", question: "Question B — the current one" };

    get.mockImplementation((url: string) =>
      url.includes("q-A")
        ? new Promise((resolve) => {
            releaseA = resolve;
          })
        : Promise.resolve(B)
    );

    routeId = "q-A";
    const { rerender } = render(<CoordQuestionDetailPage />);

    routeId = "q-B";
    rerender(<CoordQuestionDetailPage />);

    await waitFor(() => {
      expect(screen.getByText(B.question)).toBeInTheDocument();
    });

    // A finally answers, too late.
    releaseA(A);
    await Promise.resolve();

    await waitFor(() => {
      expect(screen.getByText(B.question)).toBeInTheDocument();
    });
    expect(screen.queryByText(A.question)).not.toBeInTheDocument();
  });

  // Pinned by the `setQuestion(null)` RESET on an id change, not by the seq
  // guard -- deleting the guards leaves this green. Named so a future editor
  // removing the reset knows which test guards it.
  it("[reset] does not resurrect the previous question when the new id fails to read", async () => {
    // The same hazard by the other door: B's read fails, and a retained A
    // would render A's text — beside a live composer that posts to B — under
    // a red banner that looks like it is only about freshness.
    const A = { question_id: "q-A", question: "Question A — do NOT show me" };
    get.mockImplementation((url: string) =>
      url.includes("q-A")
        ? Promise.resolve(A)
        : Promise.reject(new Error("Failed to fetch"))
    );

    routeId = "q-A";
    const { rerender } = render(<CoordQuestionDetailPage />);
    await waitFor(() => {
      expect(screen.getByText(A.question)).toBeInTheDocument();
    });

    routeId = "q-B";
    rerender(<CoordQuestionDetailPage />);

    await waitFor(() => {
      expect(
        screen.getByTestId("coord-question-unreadable")
      ).toBeInTheDocument();
    });
    expect(screen.queryByText(A.question)).not.toBeInTheDocument();
    expect(
      screen.queryByTestId("coord-question-response-textarea")
    ).not.toBeInTheDocument();
  });
});

describe("a Context collapse stays on the question it was made on", () => {
  const CONTEXT = "coord-question-context";
  const VOID_CONTEXT = "coord-question-policy-void-context";
  const A = {
    ...QUESTION,
    question_id: "q-A",
    question: "Question A",
    context: "What A's asker already knows",
    policy_void: {
      why_policy_cannot_answer: "no clause covers A",
      clauses_consulted: [{ doc: "escalation-bar", clause: "clause-a" }],
    },
  };
  const B = {
    ...QUESTION,
    question_id: "q-B",
    question: "Question B",
    context: "What B's asker already knows",
    policy_void: {
      why_policy_cannot_answer: "no clause covers B",
      clauses_consulted: [{ doc: "escalation-bar", clause: "clause-b" }],
    },
  };

  /**
   * Waits for the QUESTION line, then flushes effects. Never wait for a panel's
   * body: a panel paints open for one frame before it reads its stored "0", so
   * a `findBy*` on the body passes on a panel that then collapses.
   */
  const settled = async (question: string) => {
    await screen.findByText(question);
    await act(async () => {});
  };
  const toggle = (testId: string) =>
    fireEvent.click(
      screen.getByTestId(testId).querySelector("button") as HTMLElement
    );

  beforeEach(() => {
    get.mockImplementation(async (url: string) =>
      url.toLowerCase().includes("q-a") ? A : B
    );
    routeId = "q-A";
  });

  it("opens the next question's context after a collapse on the previous one", async () => {
    const consoleError = vi.spyOn(console, "error");
    try {
      const { rerender } = render(<CoordQuestionDetailPage />);
      await settled(A.question);
      toggle(CONTEXT);
      expect(screen.queryByText(A.context)).not.toBeInTheDocument();

      routeId = "q-B";
      rerender(<CoordQuestionDetailPage />);
      await settled(B.question);
      expect(screen.getByText(B.context)).toBeInTheDocument();

      // And the choice made on A still holds on A.
      routeId = "q-A";
      rerender(<CoordQuestionDetailPage />);
      await settled(A.question);
      expect(screen.queryByText(A.context)).not.toBeInTheDocument();

      // The panel and `QuestionPolicyVoid` are siblings: their React keys must
      // differ, or React can leave a stale panel behind.
      expect(
        consoleError.mock.calls.filter((c) => String(c[0]).includes("same key"))
      ).toEqual([]);
    } finally {
      consoleError.mockRestore();
    }
  });

  it("stores the collapse under coord's id, whatever case the URL was pasted in", async () => {
    routeId = "Q-A";
    render(<CoordQuestionDetailPage />);
    await settled(A.question);
    toggle(CONTEXT);
    expect({ ...window.localStorage }).toEqual({
      "coord-question-context:q-A": "0",
    });
  });

  it("ignores a collapse stored under the old key every question shared", async () => {
    window.localStorage.setItem("coord-question-context", "0");
    render(<CoordQuestionDetailPage />);
    await settled(A.question);
    expect(screen.getByText(A.context)).toBeInTheDocument();
  });

  it("opens the next question's consulted clauses after a collapse on the previous one", async () => {
    const { rerender } = render(<CoordQuestionDetailPage />);
    await settled(A.question);
    toggle(VOID_CONTEXT);
    expect(screen.queryByText(/clause-a/)).not.toBeInTheDocument();

    routeId = "q-B";
    rerender(<CoordQuestionDetailPage />);
    await settled(B.question);
    expect(screen.getByText(/clause-b/)).toBeInTheDocument();
  });
});

describe("the guards a stale read must not get past", () => {
  it("[finally] does not claim B is unreadable when A's read settles late", async () => {
    // The `finally` seq guard. Without it, A settling after B was requested
    // runs `setLoading(false)` while B is still in flight — and `question` is
    // null (the id-change reset), `notFound` false, so the page renders
    // "Question q-B could not be read … is unknown". A definite unknown-claim
    // off a read that has not failed: this PR's own defect, inverted.
    let releaseA: (v: unknown) => void = () => {};
    get.mockImplementation((url: string) =>
      url.includes("q-A")
        ? new Promise((resolve) => {
            releaseA = resolve;
          })
        : new Promise(() => {}) // B never settles
    );

    routeId = "q-A";
    const { container, rerender } = render(<CoordQuestionDetailPage />);
    routeId = "q-B";
    rerender(<CoordQuestionDetailPage />);

    releaseA({ question_id: "q-A", question: "Question A" });
    await waitFor(() => {
      expect(container.querySelector(".animate-pulse")).toBeTruthy();
    });

    // B is still in flight — nothing is known yet, and nothing is claimed.
    expect(
      screen.queryByTestId("coord-question-unreadable")
    ).not.toBeInTheDocument();
    expect(
      screen.queryByTestId("coord-question-not-found")
    ).not.toBeInTheDocument();
  });

  it("[catch] does not banner A's failure while B is still in flight", async () => {
    // The catch-arm seq guard. Its observable consequence is narrow, and worth
    // stating precisely rather than overclaiming: a stale `setNotFound` is
    // masked (`shown` wins, and `loading` covers the in-flight window), but a
    // stale non-404 `setError` is NOT -- the banner is `{error && !notFound}`,
    // so A's failure paints a red "Failed to load" over B's skeleton, about a
    // read that has been superseded and is no longer on screen.
    let rejectA: (e: unknown) => void = () => {};
    get.mockImplementation((url: string) =>
      url.includes("q-A")
        ? new Promise((_r, reject) => {
            rejectA = reject;
          })
        : new Promise(() => {}) // B never settles
    );

    routeId = "q-A";
    const { container, rerender } = render(<CoordQuestionDetailPage />);
    routeId = "q-B";
    rerender(<CoordQuestionDetailPage />);

    rejectA(httpError(500));
    await waitFor(() => {
      expect(container.querySelector(".animate-pulse")).toBeTruthy();
    });

    expect(screen.queryByText(/Failed to load:/)).not.toBeInTheDocument();
  });

  it("[identity] never renders a question whose id is not the route's", async () => {
    // The render-time identity check, which closes the SYNCHRONOUS door the
    // seq guard cannot: the id-change reset lives in an effect, and React
    // commits the render that ran with the new `id` and the old `question`
    // before effects fire. That frame would paint A's text, options and a LIVE
    // composer under breadcrumb B, with `onSubmit` posting to B.
    //
    // Asserted directly rather than by frame-timing: a response whose
    // `question_id` disagrees with the route id is never displayed.
    get.mockResolvedValue({
      question_id: "q-OTHER",
      question: "A different question entirely",
    });

    const { container } = render(<CoordQuestionDetailPage />);

    await waitFor(() => {
      expect(get).toHaveBeenCalled();
    });
    expect(
      screen.queryByText("A different question entirely")
    ).not.toBeInTheDocument();
    expect(
      screen.queryByTestId("coord-question-response-textarea")
    ).not.toBeInTheDocument();
    // Treated as "the read for THIS id has not landed", not as an absence.
    expect(container.querySelector(".animate-pulse")).toBeTruthy();
    expect(
      screen.queryByTestId("coord-question-unreadable")
    ).not.toBeInTheDocument();
  });

  it("[identity] accepts a canonical-case id against a differently-cased route", async () => {
    // Coord returns a canonical lowercase uuid; the route id is whatever was
    // pasted. An exact-match comparison would render a legitimate question as
    // permanently pending — the over-correction guard for the check above.
    routeId = "00000000-0000-0000-0000-DEADBEEF0001";
    get.mockResolvedValue({
      question_id: "00000000-0000-0000-0000-deadbeef0001",
      question: "Bump or pin the dependency?",
    });

    render(<CoordQuestionDetailPage />);

    await waitFor(() => {
      expect(
        screen.getByText("Bump or pin the dependency?")
      ).toBeInTheDocument();
    });
  });
});

describe("a WITHDRAWN question offers no composer — nobody is waiting on it", () => {
  // The defect this pins: `withdrawn_at` is set while `responded_at` stays
  // NULL, so the page's old two-valued `answered` predicate read a withdrawn
  // row as PENDING. The badge said "withdrawn" — it comes off the
  // three-valued `deriveQuestionStatus` — while the section below it rendered
  // the "Respond" heading, a live textarea, an enabled "Send response" and
  // enabled option cards. Submitting POSTs to a door coord will refuse.
  const WITHDRAWN = {
    ...QUESTION,
    options: ["override the hold", "wait for CI"],
    withdrawn_at: "2026-09-20T09:10:00Z",
    withdrawn_by: "auto:predicate",
    withdrawal_reason: "qontinui-web#1393 landed at 2026-09-20T08:54:33Z",
  };

  it("renders NO response composer", async () => {
    get.mockResolvedValue(WITHDRAWN);

    render(<CoordQuestionDetailPage />);

    await waitFor(() => {
      expect(screen.getByTestId("coord-question-meta")).toBeInTheDocument();
    });
    expect(
      screen.queryByTestId("coord-question-response-textarea")
    ).not.toBeInTheDocument();
    expect(
      screen.queryByTestId("coord-question-submit")
    ).not.toBeInTheDocument();
    // And not the invitation either: the heading is the record, not the ask.
    expect(screen.queryByText("Respond")).not.toBeInTheDocument();
    expect(screen.getByText("Withdrawal record")).toBeInTheDocument();
  });

  it("leaves NO option button enabled — the other way into the composer", async () => {
    get.mockResolvedValue(WITHDRAWN);

    render(<CoordQuestionDetailPage />);

    await waitFor(() => {
      expect(screen.getByTestId("coord-question-options")).toBeInTheDocument();
    });
    const cards = screen.getAllByTestId("coord-question-option-card");
    expect(cards).toHaveLength(2);
    for (const card of cards) {
      expect(card).toBeDisabled();
    }
  });

  it("shows the withdrawal record where an answered row shows its response", async () => {
    get.mockResolvedValue(WITHDRAWN);

    render(<CoordQuestionDetailPage />);

    await waitFor(() => {
      expect(
        screen.getByTestId("coord-question-withdrawal-detail")
      ).toBeInTheDocument();
    });
    const block = screen.getByTestId("coord-question-withdrawal-detail");
    expect(block).toHaveTextContent(/Withdrawn/);
    expect(block).toHaveTextContent("auto:predicate");
    expect(block).toHaveTextContent("#1393 landed");
  });

  it("says coord recorded no reason rather than rendering an empty block", async () => {
    // Coord requires a reason on the withdrawal door, so an absent one is a
    // claim about THIS read — never a withdrawal that had no cause.
    get.mockResolvedValue({
      ...QUESTION,
      withdrawn_at: "2026-09-20T09:10:00Z",
    });

    render(<CoordQuestionDetailPage />);

    await waitFor(() => {
      expect(
        screen.getByTestId("coord-question-withdrawal-detail")
      ).toBeInTheDocument();
    });
    expect(
      screen.getByTestId("coord-question-withdrawal-detail")
    ).toHaveTextContent("coord recorded no reason for this withdrawal");
  });

  it("prefers the withdrawal record when a row somehow carries both stamps", async () => {
    // Defensive, and it must agree with `deriveQuestionStatus`, which tests
    // `withdrawn_at` first: the console can explain a withdrawal record and
    // cannot reconcile a response against one.
    get.mockResolvedValue({
      ...WITHDRAWN,
      responded_at: "2026-09-20T09:00:00Z",
      response: "go ahead",
      responded_by_operator: "josh@qontinui.io",
    });

    render(<CoordQuestionDetailPage />);

    await waitFor(() => {
      expect(
        screen.getByTestId("coord-question-withdrawal-detail")
      ).toBeInTheDocument();
    });
    expect(screen.getByText("Withdrawal record")).toBeInTheDocument();
    expect(screen.queryByText("go ahead")).not.toBeInTheDocument();
    expect(
      screen.queryByTestId("coord-question-response-textarea")
    ).not.toBeInTheDocument();
  });

  it("[over-correction] still offers the composer on a PENDING question with options", async () => {
    // The mirror guard: `withdrawn` must not have made every option card dead.
    get.mockResolvedValue({
      ...QUESTION,
      options: ["override the hold", "wait for CI"],
    });

    render(<CoordQuestionDetailPage />);

    await waitFor(() => {
      expect(
        screen.getByTestId("coord-question-response-textarea")
      ).toBeInTheDocument();
    });
    for (const card of screen.getAllByTestId("coord-question-option-card")) {
      expect(card).toBeEnabled();
    }
    expect(screen.getByText("Respond")).toBeInTheDocument();
    expect(
      screen.queryByTestId("coord-question-withdrawal-detail")
    ).not.toBeInTheDocument();
  });

  it("[over-correction] still renders an ANSWERED question read-only", async () => {
    get.mockResolvedValue({
      ...QUESTION,
      options: ["override the hold"],
      responded_at: "2026-09-20T09:00:00Z",
      response: "pin it",
      responded_by_operator: "josh@qontinui.io",
    });

    render(<CoordQuestionDetailPage />);

    await waitFor(() => {
      expect(screen.getByText("Recorded response")).toBeInTheDocument();
    });
    expect(screen.getByText("pin it")).toBeInTheDocument();
    expect(
      screen.queryByTestId("coord-question-response-textarea")
    ).not.toBeInTheDocument();
    expect(
      screen.getAllByTestId("coord-question-option-card")[0]
    ).toBeDisabled();
    expect(
      screen.queryByTestId("coord-question-withdrawal-detail")
    ).not.toBeInTheDocument();
  });
});

describe("an [id] change clears the draft written for the previous question", () => {
  it("does not carry question A's draft into question B's composer", async () => {
    // The third door onto the wrong-question hazard the generation guard and
    // the identity check already close from the READ side. Both of those are
    // about which row is displayed; the draft is WRITE state, so neither could
    // see it. App Router keeps this component mounted across an `[id]` change,
    // so `response` and `selectedOption` simply persisted — A's sentence
    // pre-filled B's textarea, and `onSubmit` posts to `id`, which is B.
    const A = {
      ...QUESTION,
      question_id: "q-1",
      question: "Bump or pin the dependency?",
      options: ["bump", "pin"],
    };
    const B = {
      ...QUESTION,
      question_id: "q-2",
      question: "Revert the migration or roll forward?",
      // "bump" is DELIBERATELY shared with A. Were B's options disjoint from
      // A's, a stale `selectedOption` would match no B card and the
      // border-primary loop below would pass with or without
      // `setSelectedOption(null)` — i.e. it would assert nothing. The overlap
      // is what makes that half of the reset actually pinned.
      options: ["bump", "roll forward"],
    };
    get.mockImplementation(async (url: string) =>
      url.endsWith("/q-2") ? B : A
    );

    routeId = "q-1";
    const { rerender } = render(<CoordQuestionDetailPage />);
    await waitFor(() => {
      expect(
        screen.getByText("Bump or pin the dependency?")
      ).toBeInTheDocument();
    });

    // Stage the draft with the option card ALONE, which sets BOTH halves at
    // once (`onClick` does `setSelectedOption(value); setResponse(value)`).
    //
    // Deliberately do NOT also edit the textarea here, however operator-like
    // that would read: the composer's own `onChange` calls
    // `setSelectedOption(null)`, so typing would null the selection BEFORE the
    // route change and the border-primary loop below could never bite — it
    // would pass whether or not the `[id]` effect resets anything. Staging by
    // click keeps both halves live across the navigation, which is what makes
    // this test pin both. The textarea-edit path is NOT exercised here, so it
    // gets its own test below rather than being left uncovered.
    fireEvent.click(screen.getAllByTestId("coord-question-option-card")[0]);
    expect(screen.getByTestId("coord-question-response-textarea")).toHaveValue(
      "bump"
    );
    expect(
      screen.getAllByTestId("coord-question-option-card")[0].className
    ).toContain("border-primary");

    routeId = "q-2";
    rerender(<CoordQuestionDetailPage />);
    await waitFor(() => {
      expect(
        screen.getByText("Revert the migration or roll forward?")
      ).toBeInTheDocument();
    });

    // The draft is gone — not merely hidden behind B's own text.
    expect(screen.getByTestId("coord-question-response-textarea")).toHaveValue(
      ""
    );
    // ...and so is the staged option selection, which is the other half of the
    // draft: `selectedOption` survives independently of `response`. B shares
    // the "bump" option with A precisely so a surviving selection WOULD paint
    // one of these cards — see the note on B's `options` above. Both halves of
    // this assertion are mutation-proved: removing either setter from the
    // `[id]` effect fails this test.
    for (const card of screen.getAllByTestId("coord-question-option-card")) {
      expect(card.className).not.toContain("border-primary");
    }
    // The send button is disabled again, because an empty draft is what
    // disables it — the end-to-end statement that nothing is submittable yet.
    expect(screen.getByTestId("coord-question-submit")).toBeDisabled();
  });
});

describe("the composer's own onChange", () => {
  // This is the ONLY test that types into the textarea, and it exists because
  // the route-change test above deliberately does not. `onChange` does two
  // things -- `setResponse(e.target.value)` AND `setSelectedOption(null)` --
  // and before this test neither was pinned: deleting the whole handler body
  // left the suite green. The second half matters out of proportion to its
  // size: misreading exactly that line is what produced a wrong diagnosis
  // during review, when the route-change test's option assertion was found
  // vacuous and the cause was attributed to the option VALUES rather than to
  // this setter nulling the selection first.
  it("sets the response and clears a staged option selection", async () => {
    get.mockResolvedValue({
      ...QUESTION,
      question_id: "q-1",
      options: ["bump", "pin"],
    });

    render(<CoordQuestionDetailPage />);
    await waitFor(() => {
      expect(
        screen.getByTestId("coord-question-response-textarea")
      ).toBeInTheDocument();
    });

    // Stage a selection first, so there is something for onChange to clear.
    fireEvent.click(screen.getAllByTestId("coord-question-option-card")[0]);
    expect(
      screen.getAllByTestId("coord-question-option-card")[0].className
    ).toContain("border-primary");

    fireEvent.change(screen.getByTestId("coord-question-response-textarea"), {
      target: { value: "bump, and pin the transitive one" },
    });

    // Half one: the typed text is the response.
    expect(screen.getByTestId("coord-question-response-textarea")).toHaveValue(
      "bump, and pin the transitive one"
    );
    // Half two: the staged selection is dropped, because the text no longer
    // says what the card said. Nothing asserted this before.
    for (const card of screen.getAllByTestId("coord-question-option-card")) {
      expect(card.className).not.toContain("border-primary");
    }
  });
});

/**
 * Decision effects — plan
 * `2026-09-12-one-decision-row-one-inbox-clause-model-is-the-home-for-proposed-policy`
 * Phases 2–3. An effect row is answered through the SAME `/respond` door, but
 * only with the effect's canonical values — coord routes them through the
 * gate / proposal core, which cannot apply free text. So the composer is
 * replaced by one button per value, and the body POSTed is pinned here.
 */
describe("a decision-effect row is answered with the effect's own values", () => {
  const GATE_ROW = {
    ...QUESTION,
    question: "Approve phase 2 of wu-42?",
    options: ["met", "not_met"],
    effect_kind: "gate",
    effect_ref: {
      id: "gate-7",
      gate_id: "gate-7",
      work_unit_id: "wu-42",
      phase_name: "Phase 2",
    },
  };

  function decisionButtons(): HTMLElement[] {
    return screen.queryAllByTestId("coord-question-effect-decision");
  }

  it("posts `met` for a gate row, to the existing respond door", async () => {
    get.mockResolvedValue(GATE_ROW);
    post.mockResolvedValue({});
    render(<CoordQuestionDetailPage />);

    await waitFor(() => expect(decisionButtons()).toHaveLength(2));
    expect(decisionButtons().map((b) => b.getAttribute("data-decision-value")))
      .toEqual(["met", "not_met"]);
    // No free-text composer and no seed-the-composer option cards.
    expect(
      screen.queryByTestId("coord-question-response-textarea")
    ).not.toBeInTheDocument();
    expect(
      screen.queryByTestId("coord-question-options")
    ).not.toBeInTheDocument();
    // The linked chip names the gate's work unit and phase.
    expect(
      screen.getByTestId("coord-question-effect-link").getAttribute("href")
    ).toBe("/admin/coord/gates?gate=gate-7");
    expect(screen.getByTestId("coord-question-effect-detail")).toHaveTextContent(
      "wu-42 · Phase 2"
    );

    // `met` clears the gate and fires its continuation — confirm first.
    fireEvent.click(decisionButtons()[0]);
    const dialog = await screen.findByTestId("coord-question-met-confirm");
    expect(post).not.toHaveBeenCalled();
    expect(dialog).toHaveTextContent(/continuation/);
    fireEvent.click(screen.getByTestId("coord-question-met-confirm-confirm"));
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
    expect(post).toHaveBeenCalledWith(
      "/api/v1/operations/agent-questions/q-1/respond",
      { response: "met", responded_by_operator: "op@example.com" }
    );
  });

  it("cancelling the `met` confirm posts nothing", async () => {
    get.mockResolvedValue(GATE_ROW);
    render(<CoordQuestionDetailPage />);
    await waitFor(() => expect(decisionButtons()).toHaveLength(2));
    fireEvent.click(decisionButtons()[0]);
    await screen.findByTestId("coord-question-met-confirm");
    fireEvent.click(screen.getByTestId("coord-question-met-confirm-cancel"));
    await waitFor(() =>
      expect(
        screen.queryByTestId("coord-question-met-confirm")
      ).not.toBeInTheDocument()
    );
    expect(post).not.toHaveBeenCalled();
  });

  it("hides the decision buttons from a non-admin, with a notice", async () => {
    isCoordAdmin = false;
    get.mockResolvedValue(GATE_ROW);
    render(<CoordQuestionDetailPage />);
    await waitFor(() =>
      expect(
        screen.getByTestId("coord-question-effect-admin-only")
      ).toHaveTextContent(/requires tenant admin/i)
    );
    expect(decisionButtons()).toHaveLength(0);
    expect(
      screen.queryByTestId("coord-question-effect-decisions")
    ).not.toBeInTheDocument();
    // Still no free-text composer: an effect row is not answerable as text.
    expect(
      screen.queryByTestId("coord-question-response-textarea")
    ).not.toBeInTheDocument();
  });

  it("posts `not_met` for the gate's second button", async () => {
    get.mockResolvedValue(GATE_ROW);
    post.mockResolvedValue({});
    render(<CoordQuestionDetailPage />);
    await waitFor(() => expect(decisionButtons()).toHaveLength(2));
    fireEvent.click(decisionButtons()[1]);
    await waitFor(() =>
      expect(post).toHaveBeenCalledWith(
        "/api/v1/operations/agent-questions/q-1/respond",
        { response: "not_met", responded_by_operator: "op@example.com" }
      )
    );
  });

  const PROPOSAL_ROW = {
    ...QUESTION,
    options: ["approve", "reject"],
    effect_kind: "proposal",
    effect_ref: { id: "p-1", proposal_id: "p-1" },
  };

  it("posts `approve` for a proposal row only after the confirm step", async () => {
    get.mockResolvedValue(PROPOSAL_ROW);
    post.mockResolvedValue({});
    render(<CoordQuestionDetailPage />);
    await waitFor(() => expect(decisionButtons()).toHaveLength(2));
    expect(
      screen.getByTestId("coord-question-effect-link").getAttribute("href")
    ).toBe("/admin/coord/prompt-document-proposals?proposal=p-1");

    // One click opens the confirm dialog; it does NOT apply the edit.
    fireEvent.click(decisionButtons()[0]);
    const dialog = await screen.findByTestId("coord-question-approve-confirm");
    expect(post).not.toHaveBeenCalled();
    // The dialog carries the way to the diff at the moment of decision.
    expect(
      screen
        .getByTestId("coord-question-approve-confirm-review-link")
        .getAttribute("href")
    ).toBe("/admin/coord/prompt-document-proposals?proposal=p-1");
    expect(dialog).toHaveTextContent(/Approve and apply/);

    fireEvent.click(screen.getByTestId("coord-question-approve-confirm-confirm"));
    await waitFor(() =>
      expect(post).toHaveBeenCalledWith(
        "/api/v1/operations/agent-questions/q-1/respond",
        { response: "approve", responded_by_operator: "op@example.com" }
      )
    );
    expect(post).toHaveBeenCalledTimes(1);
  });

  it("cancelling the approve confirm posts nothing", async () => {
    get.mockResolvedValue(PROPOSAL_ROW);
    render(<CoordQuestionDetailPage />);
    await waitFor(() => expect(decisionButtons()).toHaveLength(2));
    fireEvent.click(decisionButtons()[0]);
    await screen.findByTestId("coord-question-approve-confirm");
    fireEvent.click(screen.getByTestId("coord-question-approve-confirm-cancel"));
    await waitFor(() =>
      expect(
        screen.queryByTestId("coord-question-approve-confirm")
      ).not.toBeInTheDocument()
    );
    expect(post).not.toHaveBeenCalled();
  });

  it("puts a review-the-diff link inside the proposal decision block", async () => {
    get.mockResolvedValue(PROPOSAL_ROW);
    render(<CoordQuestionDetailPage />);
    await waitFor(() => expect(decisionButtons()).toHaveLength(2));
    const link = screen.getByTestId("coord-question-effect-review-link");
    expect(link).toHaveTextContent("Open proposal to review the diff");
    expect(link.getAttribute("href")).toBe(
      "/admin/coord/prompt-document-proposals?proposal=p-1"
    );
    expect(
      screen.getByRole("group", { name: "Decide this proposal" })
    ).toBeInTheDocument();
  });

  it("rejects a proposal in one click (no confirm — nothing is applied)", async () => {
    get.mockResolvedValue(PROPOSAL_ROW);
    post.mockResolvedValue({});
    render(<CoordQuestionDetailPage />);
    await waitFor(() => expect(decisionButtons()).toHaveLength(2));
    fireEvent.click(decisionButtons()[1]);
    await waitFor(() =>
      expect(post).toHaveBeenCalledWith(
        "/api/v1/operations/agent-questions/q-1/respond",
        { response: "reject", responded_by_operator: "op@example.com" }
      )
    );
    expect(
      screen.queryByTestId("coord-question-approve-confirm")
    ).not.toBeInTheDocument();
  });

  it("labels the gate decision group for assistive tech", async () => {
    get.mockResolvedValue(GATE_ROW);
    render(<CoordQuestionDetailPage />);
    await waitFor(() => expect(decisionButtons()).toHaveLength(2));
    expect(
      screen.getByRole("group", { name: "Decide this gate" })
    ).toBeInTheDocument();
    expect(
      screen.queryByTestId("coord-question-effect-review-link")
    ).not.toBeInTheDocument();
  });

  it.each([
    ["a renamed value", ["met", "blocked"]],
    ["an extra option", ["met", "not_met", "defer"]],
    ["no options", null],
  ])(
    "falls back to the composer with a notice when options disagree (%s)",
    async (_l, options) => {
      get.mockResolvedValue({ ...GATE_ROW, options });
      render(<CoordQuestionDetailPage />);
      await waitFor(() =>
        expect(
          screen.getByTestId("coord-question-response-textarea")
        ).toBeInTheDocument()
      );
      expect(decisionButtons()).toHaveLength(0);
      expect(
        screen.getByTestId("coord-question-effect-mismatch")
      ).toHaveTextContent(/met \/ not_met/);
    }
  );

  it.each([
    [
      "proposal `approve`",
      { ...PROPOSAL_ROW, options: ["approve", "reject", "defer"] },
      "  Approve ",
      "coord-question-approve-confirm",
      // The CANONICAL value, not the operator's casing or padding.
      "approve",
    ],
    [
      "gate `MET` (typed in capitals)",
      { ...GATE_ROW, options: ["met", "blocked"] },
      " MET",
      "coord-question-met-confirm",
      "met",
    ],
    [
      "gate `met`",
      { ...GATE_ROW, options: ["met", "blocked"] },
      "met",
      "coord-question-met-confirm",
      "met",
    ],
  ])(
    "confirms a typed %s in the fallback composer before posting",
    async (_l, row, typed, confirmId, posted) => {
      get.mockResolvedValue(row);
      post.mockResolvedValue({});
      render(<CoordQuestionDetailPage />);
      const textarea = await screen.findByTestId(
        "coord-question-response-textarea"
      );
      expect(screen.getByTestId("coord-question-effect-mismatch")).toBeInTheDocument();
      fireEvent.change(textarea, { target: { value: typed } });
      fireEvent.click(screen.getByTestId("coord-question-submit"));

      await screen.findByTestId(confirmId);
      expect(post).not.toHaveBeenCalled();
      fireEvent.click(screen.getByTestId(`${confirmId}-confirm`));
      await waitFor(() =>
        expect(post).toHaveBeenCalledWith(
          "/api/v1/operations/agent-questions/q-1/respond",
          { response: posted, responded_by_operator: "op@example.com" }
        )
      );
      expect(post).toHaveBeenCalledTimes(1);
    }
  );

  it("posts other fallback-composer text without a confirm", async () => {
    get.mockResolvedValue({
      ...PROPOSAL_ROW,
      options: ["approve", "reject", "defer"],
    });
    post.mockResolvedValue({});
    render(<CoordQuestionDetailPage />);
    const textarea = await screen.findByTestId(
      "coord-question-response-textarea"
    );
    fireEvent.change(textarea, { target: { value: "defer" } });
    fireEvent.click(screen.getByTestId("coord-question-submit"));
    await waitFor(() =>
      expect(post).toHaveBeenCalledWith(
        "/api/v1/operations/agent-questions/q-1/respond",
        { response: "defer", responded_by_operator: "op@example.com" }
      )
    );
    expect(
      screen.queryByTestId("coord-question-approve-confirm")
    ).not.toBeInTheDocument();
  });

  it("offers no decision on an ANSWERED effect row", async () => {
    get.mockResolvedValue({
      ...GATE_ROW,
      responded_at: "2026-09-26T10:00:00Z",
      response: "met",
      responded_by_operator: "josh@qontinui.io",
    });
    render(<CoordQuestionDetailPage />);
    await waitFor(() =>
      expect(screen.getByTestId("coord-question-respond")).toHaveTextContent(
        /Recorded response/i
      )
    );
    expect(decisionButtons()).toHaveLength(0);
  });

  it.each([
    ["a clause row (reserved)", { effect_kind: "clause", effect_ref: { id: "c-1" } }],
    ["an effect-less row", { effect_kind: "none", effect_ref: null }],
    ["a row from an older coord", {}],
  ])("keeps the free-text composer for %s", async (_l, extra) => {
    get.mockResolvedValue({ ...QUESTION, options: ["pin", "bump"], ...extra });
    render(<CoordQuestionDetailPage />);
    await waitFor(() =>
      expect(
        screen.getByTestId("coord-question-response-textarea")
      ).toBeInTheDocument()
    );
    expect(decisionButtons()).toHaveLength(0);
    expect(screen.getByTestId("coord-question-options")).toBeInTheDocument();
  });

  it.each([
    ["a clause row", { effect_kind: "clause", effect_ref: { id: "c-1" } }],
    ["an unknown effect kind", { effect_kind: "future_kind", effect_ref: { id: "x" } }],
    [
      "a gate row whose options mismatch",
      { ...GATE_ROW, options: ["met", "blocked"] },
    ],
  ])(
    "shows a non-admin the tenant-admin notice, not the composer, for %s",
    async (_l, extra) => {
      isCoordAdmin = false;
      get.mockResolvedValue({ ...QUESTION, options: ["pin", "bump"], ...extra });
      render(<CoordQuestionDetailPage />);
      await waitFor(() =>
        expect(
          screen.getByTestId("coord-question-effect-admin-only")
        ).toHaveTextContent(/Requires tenant admin/)
      );
      expect(
        screen.queryByTestId("coord-question-response-textarea")
      ).not.toBeInTheDocument();
      expect(
        screen.queryByTestId("coord-question-submit")
      ).not.toBeInTheDocument();
    }
  );

  it("[over-correction] still gives a non-admin the composer on an ordinary row", async () => {
    isCoordAdmin = false;
    get.mockResolvedValue({ ...QUESTION, effect_kind: "none", effect_ref: null });
    render(<CoordQuestionDetailPage />);
    await waitFor(() =>
      expect(
        screen.getByTestId("coord-question-response-textarea")
      ).toBeInTheDocument()
    );
    expect(
      screen.queryByTestId("coord-question-effect-admin-only")
    ).not.toBeInTheDocument();
  });
});

describe("the policy void is a second question, answered on the same page", () => {
  const VOID = {
    why_policy_cannot_answer: "No clause decides dependency pinning.",
    clauses_consulted: [
      { doc: "escalation-bar", clause: "escalation-closed-list", version: 11 },
      { doc: "engineering-priorities", clause: "design-tradeoff-ranking" },
    ],
    suggestions: [
      {
        label: "Pin by default",
        doc: "engineering-priorities",
        clause_name: "pin-dependencies-by-default",
        clause_text: "Pin every dependency.",
        rationale: "Reproducible builds.",
      },
    ],
  };
  const VOID_ROW = { ...QUESTION, policy_void: VOID };
  const VOID_URL = "/api/v1/operations/agent-questions/q-1/policy-void/respond";
  const voidOptions = () =>
    screen.queryAllByTestId("coord-question-policy-void-option");
  const voidSubmit = () =>
    screen.queryByTestId("coord-question-policy-void-submit");
  const voidRecord = () =>
    screen.queryByTestId("coord-question-policy-void-record");
  const voidError = (status: number, body: unknown) =>
    new Error(`POST ${VOID_URL} failed: ${status} - ${JSON.stringify(body)}`);
  const ANSWERED_ROW = {
    ...VOID_ROW,
    policy_void_response: "suggestion:0",
    policy_void_responded_at: "2026-12-02T10:00:00Z",
    policy_void_responded_by: "peer@example.com",
  };
  const pickSuggestion = () =>
    fireEvent.click(
      voidOptions()[1].querySelector("input[type=radio]") as HTMLElement
    );
  const answerQuestion = () => {
    fireEvent.change(screen.getByTestId("coord-question-response-textarea"), {
      target: { value: "pin it" },
    });
    fireEvent.click(screen.getByTestId("coord-question-submit"));
  };

  it("keeps the question block and adds the void block below it", async () => {
    get.mockResolvedValue(VOID_ROW);
    render(<CoordQuestionDetailPage />);
    const block = await screen.findByTestId("coord-question-policy-void");
    expect(screen.getByTestId("coord-question-respond")).toBeInTheDocument();
    expect(block).toHaveTextContent("Why fleet policy could not answer this");
    expect(block).toHaveTextContent("No clause decides dependency pinning.");
    const clauses = screen.getAllByTestId("coord-question-policy-void-clause");
    expect(clauses[0]).toHaveTextContent(
      "escalation-bar · escalation-closed-list · v11"
    );
    expect(clauses[1]).toHaveTextContent(
      "engineering-priorities · design-tradeoff-ranking"
    );
    expect(clauses[1]).not.toHaveTextContent(/· v/);
    // Document order: the question's respond section precedes the void.
    expect(
      screen
        .getByTestId("coord-question-respond")
        .compareDocumentPosition(block) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
  });

  it("offers 'Do nothing with policy' first, selected by default", async () => {
    get.mockResolvedValue(VOID_ROW);
    render(<CoordQuestionDetailPage />);
    await waitFor(() => expect(voidOptions()).toHaveLength(2));
    const [none, suggestion] = voidOptions();
    expect(none).toHaveTextContent("Do nothing with policy");
    expect(none.getAttribute("data-option-value")).toBe("none");
    expect(none.getAttribute("data-selected")).toBe("true");
    expect(suggestion.getAttribute("data-selected")).toBe("false");
    expect(suggestion).toHaveTextContent("Pin by default");
    expect(suggestion).toHaveTextContent("policy/engineering-priorities");
    expect(suggestion).toHaveTextContent("pin-dependencies-by-default");
    expect(suggestion).toHaveTextContent("Reproducible builds.");
  });

  it("submits choice 'none' without a confirm, then re-reads the row", async () => {
    get.mockResolvedValue(VOID_ROW);
    post.mockResolvedValue({});
    render(<CoordQuestionDetailPage />);
    fireEvent.click(
      await screen.findByTestId("coord-question-policy-void-submit")
    );
    await waitFor(() =>
      expect(post).toHaveBeenCalledWith(VOID_URL, { choice: "none" })
    );
    expect(
      screen.queryByTestId("coord-question-policy-void-confirm")
    ).not.toBeInTheDocument();
    await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
  });

  it("requires a confirm for a suggestion, and the copy says it opens a pending proposal", async () => {
    get.mockResolvedValue(VOID_ROW);
    post.mockResolvedValue({});
    render(<CoordQuestionDetailPage />);
    await waitFor(() => expect(voidOptions()).toHaveLength(2));
    fireEvent.click(
      voidOptions()[1].querySelector("input[type=radio]") as HTMLElement
    );
    expect(voidOptions()[1].getAttribute("data-selected")).toBe("true");
    fireEvent.change(screen.getByTestId("coord-question-policy-void-note"), {
      target: { value: "worth a rule" },
    });
    fireEvent.click(screen.getByTestId("coord-question-policy-void-submit"));
    const dialog = await screen.findByTestId(
      "coord-question-policy-void-confirm"
    );
    expect(post).not.toHaveBeenCalled();
    expect(dialog).toHaveTextContent(/PENDING proposal/);
    expect(dialog).toHaveTextContent(/does not change policy/);

    fireEvent.click(
      screen.getByTestId("coord-question-policy-void-confirm-confirm")
    );
    await waitFor(() =>
      expect(post).toHaveBeenCalledWith(VOID_URL, {
        choice: "0",
        note: "worth a rule",
      })
    );
  });

  it("cancelling the suggestion confirm posts nothing", async () => {
    get.mockResolvedValue(VOID_ROW);
    render(<CoordQuestionDetailPage />);
    await waitFor(() => expect(voidOptions()).toHaveLength(2));
    fireEvent.click(
      voidOptions()[1].querySelector("input[type=radio]") as HTMLElement
    );
    fireEvent.click(screen.getByTestId("coord-question-policy-void-submit"));
    await screen.findByTestId("coord-question-policy-void-confirm");
    fireEvent.click(
      screen.getByTestId("coord-question-policy-void-confirm-cancel")
    );
    await waitFor(() =>
      expect(
        screen.queryByTestId("coord-question-policy-void-confirm")
      ).not.toBeInTheDocument()
    );
    expect(post).not.toHaveBeenCalled();
  });

  it("hides the submit from a non-admin, with a notice", async () => {
    isCoordAdmin = false;
    get.mockResolvedValue(VOID_ROW);
    render(<CoordQuestionDetailPage />);
    await screen.findByTestId("coord-question-policy-void-admin-only");
    expect(
      screen.queryByTestId("coord-question-policy-void-submit")
    ).not.toBeInTheDocument();
  });

  it("an absent policy-void record blames no one", async () => {
    for (const row of [QUESTION, { ...QUESTION, policy_void: null }]) {
      get.mockResolvedValue(row);
      const { unmount } = render(<CoordQuestionDetailPage />);
      const notice = await screen.findByTestId(
        "coord-question-policy-void-absent"
      );
      expect(notice).toHaveTextContent(
        "No policy-void record is available for this question — the asker may not have recorded one, or this coord does not serve it — so why fleet policy could not answer it is unknown."
      );
      expect(notice).not.toHaveTextContent("did not state");
      expect(
        screen.queryByTestId("coord-question-policy-void")
      ).not.toBeInTheDocument();
      unmount();
    }
  });

  it("says how many suggestions it could not read, rather than showing none", async () => {
    get.mockResolvedValue({
      ...QUESTION,
      policy_void: {
        ...VOID,
        suggestions: [{ label: "broken" }, VOID.suggestions[0], 7],
      },
    });
    render(<CoordQuestionDetailPage />);
    const note = await screen.findByTestId(
      "coord-question-policy-void-skipped-suggestions"
    );
    expect(note).toHaveTextContent(
      "2 suggestions in this record could not be read."
    );
    // The readable one is still offered, beside "Do nothing with policy".
    expect(voidOptions()).toHaveLength(2);
    expect(voidOptions()[1].getAttribute("data-option-value")).toBe("1");
  });

  it("uses the singular for one unreadable suggestion", async () => {
    get.mockResolvedValue({
      ...QUESTION,
      policy_void: { ...VOID, suggestions: [VOID.suggestions[0], null] },
    });
    render(<CoordQuestionDetailPage />);
    expect(
      await screen.findByTestId(
        "coord-question-policy-void-skipped-suggestions"
      )
    ).toHaveTextContent("1 suggestion in this record could not be read.");
  });

  it("says a recorded choice of an unreadable suggestion could not be read", async () => {
    get.mockResolvedValue({
      ...QUESTION,
      policy_void: { ...VOID, suggestions: [{ label: "broken" }] },
      policy_void_response: "suggestion:0",
    });
    render(<CoordQuestionDetailPage />);
    expect(
      await screen.findByTestId("coord-question-policy-void-record")
    ).toHaveTextContent(
      "Propose suggestion 1 (this console could not read it)"
    );
  });

  it("says how many consulted clauses it could not read", async () => {
    get.mockResolvedValue({
      ...QUESTION,
      policy_void: {
        ...VOID,
        clauses_consulted: [...VOID.clauses_consulted, { doc: "x" }],
      },
    });
    render(<CoordQuestionDetailPage />);
    expect(
      await screen.findByTestId("coord-question-policy-void-skipped-clauses")
    ).toHaveTextContent("1 consulted clause in this record could not be read.");
  });

  it("does not blame an unreadable suggestion for an out-of-range choice", async () => {
    get.mockResolvedValue({
      ...QUESTION,
      policy_void: { ...VOID, suggestions: [{ label: "broken" }] },
      policy_void_response: "suggestion:5",
    });
    render(<CoordQuestionDetailPage />);
    const record = await screen.findByTestId(
      "coord-question-policy-void-record"
    );
    expect(record).toHaveTextContent("Propose suggestion 6");
    expect(record).not.toHaveTextContent("could not read it");
  });

  it("counts consulted clauses even when none of them reads", async () => {
    get.mockResolvedValue({
      ...QUESTION,
      policy_void: { ...VOID, clauses_consulted: [{ doc: "x" }] },
    });
    render(<CoordQuestionDetailPage />);
    expect(
      await screen.findByTestId("coord-question-policy-void-skipped-clauses")
    ).toHaveTextContent("1 consulted clause in this record could not be read.");
    expect(
      screen.getByTestId("coord-question-policy-void-context")
    ).not.toHaveTextContent("listed no readable clause");
  });

  it("names a non-array clause list unreadable in one sentence", async () => {
    get.mockResolvedValue({
      ...QUESTION,
      policy_void: { ...VOID, clauses_consulted: "escalation-bar" },
    });
    render(<CoordQuestionDetailPage />);
    expect(
      await screen.findByTestId("coord-question-policy-void-skipped-clauses")
    ).toHaveTextContent("consulted-clause list could not be read");
    expect(
      screen.getByTestId("coord-question-policy-void-context")
    ).not.toHaveTextContent("listed no readable clause");
  });

  it("names a non-array suggestions field unreadable, not empty", async () => {
    get.mockResolvedValue({
      ...QUESTION,
      policy_void: { ...VOID, suggestions: "pin it" },
    });
    render(<CoordQuestionDetailPage />);
    const note = await screen.findByTestId(
      "coord-question-policy-void-skipped-suggestions"
    );
    expect(note).toHaveTextContent(
      "This record's suggestions could not be read"
    );
    expect(voidOptions()).toHaveLength(1);
  });

  it("shows no skipped-suggestions note when every suggestion reads", async () => {
    get.mockResolvedValue(VOID_ROW);
    render(<CoordQuestionDetailPage />);
    await screen.findByTestId("coord-question-policy-void");
    expect(
      screen.queryByTestId("coord-question-policy-void-skipped-suggestions")
    ).not.toBeInTheDocument();
    expect(
      screen.queryByTestId("coord-question-policy-void-skipped-clauses")
    ).not.toBeInTheDocument();
  });

  it("names a malformed record unreadable and offers only 'Do nothing with policy'", async () => {
    get.mockResolvedValue({
      ...QUESTION,
      policy_void: { suggestions: [VOID.suggestions[0]] },
    });
    post.mockResolvedValue({});
    render(<CoordQuestionDetailPage />);
    await screen.findByTestId("coord-question-policy-void-unreadable");
    expect(voidOptions()).toHaveLength(1);
    expect(voidOptions()[0].getAttribute("data-option-value")).toBe("none");
    expect(voidOptions()[0].getAttribute("data-selected")).toBe("true");
    fireEvent.click(screen.getByTestId("coord-question-policy-void-submit"));
    await waitFor(() =>
      expect(post).toHaveBeenCalledWith(VOID_URL, { choice: "none" })
    );
  });

  it("offers no void control on an ABSENT record — nothing to answer", async () => {
    get.mockResolvedValue(QUESTION);
    render(<CoordQuestionDetailPage />);
    await screen.findByTestId("coord-question-policy-void-absent");
    expect(voidOptions()).toHaveLength(0);
    expect(
      screen.queryByTestId("coord-question-policy-void-submit")
    ).not.toBeInTheDocument();
  });

  it("shows the record at once after a 2xx and leaves no live submit, even if the re-read fails", async () => {
    get.mockResolvedValueOnce(VOID_ROW);
    get.mockRejectedValue(new Error("Failed to fetch"));
    post.mockResolvedValue({
      ...VOID_ROW,
      policy_void_response: "none",
      policy_void_responded_by: "op@example.com",
    });
    render(<CoordQuestionDetailPage />);
    fireEvent.click(
      await screen.findByTestId("coord-question-policy-void-submit")
    );
    const record = await screen.findByTestId(
      "coord-question-policy-void-record"
    );
    expect(record).toHaveTextContent("Do nothing with policy");
    expect(record).toHaveTextContent("by op@example.com");
    expect(
      screen.queryByTestId("coord-question-policy-void-submit")
    ).not.toBeInTheDocument();
    await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
    // The failed re-read leaves the record up, not the controls.
    expect(
      screen.getByTestId("coord-question-policy-void-record")
    ).toBeInTheDocument();
    expect(post).toHaveBeenCalledTimes(1);
  });

  it("falls back to the choice just sent when the 2xx body is not a row", async () => {
    get.mockResolvedValue(VOID_ROW);
    post.mockResolvedValue(null);
    render(<CoordQuestionDetailPage />);
    await waitFor(() => expect(voidOptions()).toHaveLength(2));
    fireEvent.click(
      voidOptions()[1].querySelector("input[type=radio]") as HTMLElement
    );
    fireEvent.click(screen.getByTestId("coord-question-policy-void-submit"));
    fireEvent.click(
      await screen.findByTestId("coord-question-policy-void-confirm-confirm")
    );
    const record = await screen.findByTestId(
      "coord-question-policy-void-record"
    );
    expect(record).toHaveTextContent("Pin by default");
    // No clock but coord's: the time waits for the re-read.
    expect(record).toHaveTextContent(
      "answered — the time appears once the question is re-read"
    );
    expect(record).not.toHaveTextContent(/ago|just now|time not recorded/);
    expect(
      screen.queryByTestId("coord-question-policy-void-submit")
    ).not.toBeInTheDocument();
  });

  it("claims no time when the 2xx row omits it", async () => {
    get.mockResolvedValue(VOID_ROW);
    post.mockResolvedValue({
      ...VOID_ROW,
      policy_void_response: "none",
      policy_void_responded_by: "op@example.com",
    });
    render(<CoordQuestionDetailPage />);
    fireEvent.click(
      await screen.findByTestId("coord-question-policy-void-submit")
    );
    const record = await screen.findByTestId(
      "coord-question-policy-void-record"
    );
    expect(record).toHaveTextContent(
      "answered by op@example.com — the time appears once the question is re-read"
    );
  });

  it("on a 409 re-reads and shows the answer coord already holds", async () => {
    const info = vi.spyOn(toast, "info");
    get.mockResolvedValueOnce(VOID_ROW);
    get.mockResolvedValue(ANSWERED_ROW);
    post.mockRejectedValue(voidError(409, { detail: "already answered" }));
    render(<CoordQuestionDetailPage />);
    fireEvent.click(
      await screen.findByTestId("coord-question-policy-void-submit")
    );
    await waitFor(() => expect(voidRecord()).toBeInTheDocument());
    expect(voidRecord()).toHaveTextContent("by peer@example.com");
    expect(voidSubmit()).not.toBeInTheDocument();
    expect(info).toHaveBeenCalledWith(
      "Already answered — re-reading the recorded answer"
    );
    expect(post).toHaveBeenCalledTimes(1);
  });

  it("on a 409 whose re-read shows no answer keeps the submit off", async () => {
    get.mockResolvedValue(VOID_ROW);
    post.mockRejectedValue(voidError(409, { detail: "already answered" }));
    render(<CoordQuestionDetailPage />);
    fireEvent.click(
      await screen.findByTestId("coord-question-policy-void-submit")
    );
    expect(
      await screen.findByTestId("coord-question-policy-void-unsettled")
    ).toHaveTextContent(
      "Already answered; the recorded answer could not be read."
    );
    expect(voidSubmit()).toBeDisabled();
    // Answered elsewhere, so nothing holds the question's answer on this page.
    post.mockResolvedValue({});
    answerQuestion();
    await waitFor(() =>
      expect(push).toHaveBeenCalledWith("/admin/coord/questions")
    );
  });

  it("on a 504 that did land shows the record the re-read finds", async () => {
    get.mockResolvedValueOnce(VOID_ROW);
    get.mockResolvedValue(ANSWERED_ROW);
    post.mockRejectedValue(voidError(504, { detail: "coord timed out" }));
    render(<CoordQuestionDetailPage />);
    fireEvent.click(
      await screen.findByTestId("coord-question-policy-void-submit")
    );
    await waitFor(() => expect(voidRecord()).toBeInTheDocument());
    expect(voidSubmit()).not.toBeInTheDocument();
  });

  it("on a 504 that did not land unlocks with a note, and the void still counts as open", async () => {
    const warning = vi.spyOn(toast, "warning");
    let land: (row: unknown) => void = () => undefined;
    get.mockResolvedValueOnce(VOID_ROW);
    get.mockImplementationOnce(() => new Promise((r) => (land = r)));
    get.mockResolvedValue(VOID_ROW);
    post.mockRejectedValueOnce(voidError(504, { detail: "coord timed out" }));
    render(<CoordQuestionDetailPage />);
    fireEvent.click(
      await screen.findByTestId("coord-question-policy-void-submit")
    );
    await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
    // Locked for as long as the re-read is out.
    await waitFor(() => expect(voidSubmit()).toHaveTextContent("Checking..."));
    expect(voidSubmit()).toBeDisabled();
    // The choice and the note too: what is shown stays what was sent.
    for (const option of voidOptions()) {
      expect(option.querySelector("input[type=radio]")).toBeDisabled();
    }
    expect(
      screen.getByTestId("coord-question-policy-void-note")
    ).toBeDisabled();
    expect(warning).toHaveBeenCalledWith(
      "Outcome unknown: coord timed out — re-reading"
    );
    land(VOID_ROW);
    expect(
      await screen.findByTestId("coord-question-policy-void-unsettled")
    ).toHaveTextContent(
      "The last attempt was not recorded when this was re-read. You can send it again; coord refuses a second answer."
    );
    expect(voidSubmit()).toBeEnabled();

    post.mockResolvedValue({});
    answerQuestion();
    await screen.findByTestId("coord-question-sent-answer");
    expect(push).not.toHaveBeenCalled();
  });

  it("on a 504 whose re-read failed offers 'Check again', never a live submit", async () => {
    get.mockResolvedValueOnce(VOID_ROW);
    get.mockRejectedValueOnce(new Error("Failed to fetch"));
    get.mockResolvedValue(ANSWERED_ROW);
    post.mockRejectedValue(voidError(504, { detail: "coord timed out" }));
    render(<CoordQuestionDetailPage />);
    fireEvent.click(
      await screen.findByTestId("coord-question-policy-void-submit")
    );
    const again = await screen.findByTestId(
      "coord-question-policy-void-check-again"
    );
    expect(
      screen.getByTestId("coord-question-policy-void-unsettled")
    ).toHaveTextContent("Whether your answer was recorded is unknown.");
    expect(voidSubmit()).toBeDisabled();
    fireEvent.click(again);
    await waitFor(() => expect(voidRecord()).toBeInTheDocument());
    expect(post).toHaveBeenCalledTimes(1);
  });

  it("on a 422 shows coord's sentence, not raw JSON, and stays live", async () => {
    const error = vi.spyOn(toast, "error");
    get.mockResolvedValue(VOID_ROW);
    post.mockRejectedValue(
      voidError(422, { detail: "that clause is already declared" })
    );
    render(<CoordQuestionDetailPage />);
    fireEvent.click(
      await screen.findByTestId("coord-question-policy-void-submit")
    );
    await waitFor(() => expect(error).toHaveBeenCalledTimes(1));
    expect(error.mock.calls[0][0]).toContain("that clause is already declared");
    expect(error.mock.calls[0][0]).not.toMatch(/[{}]|POST/);
    await waitFor(() => expect(voidSubmit()).toBeEnabled());
    expect(get).toHaveBeenCalledTimes(1);
  });

  it("falls back to 'Do nothing' when a re-read drops the chosen suggestion", async () => {
    get.mockResolvedValueOnce(VOID_ROW);
    get.mockResolvedValue({
      ...VOID_ROW,
      policy_void: { ...VOID, suggestions: [] },
    });
    post.mockResolvedValue({});
    render(<CoordQuestionDetailPage />);
    await waitFor(() => expect(voidOptions()).toHaveLength(2));
    pickSuggestion();
    answerQuestion();
    await waitFor(() => expect(voidOptions()).toHaveLength(1));
    expect(voidOptions()[0].getAttribute("data-selected")).toBe("true");
    expect(voidSubmit()).toHaveTextContent("Record: no policy change");
    fireEvent.click(voidSubmit() as HTMLElement);
    await waitFor(() =>
      expect(post).toHaveBeenCalledWith(VOID_URL, { choice: "none" })
    );
  });

  it("does not re-open the confirm when a dropped suggestion comes back", async () => {
    let land: (row: unknown) => void = () => undefined;
    get.mockResolvedValueOnce(VOID_ROW);
    get.mockImplementationOnce(() => new Promise((r) => (land = r)));
    get.mockResolvedValue(VOID_ROW);
    post.mockResolvedValueOnce({});
    post.mockRejectedValueOnce(voidError(504, { detail: "coord timed out" }));
    render(<CoordQuestionDetailPage />);
    await waitFor(() => expect(voidOptions()).toHaveLength(2));
    pickSuggestion();
    answerQuestion();
    await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
    fireEvent.click(voidSubmit() as HTMLElement);
    await screen.findByTestId("coord-question-policy-void-confirm");
    land({ ...VOID_ROW, policy_void: { ...VOID, suggestions: [] } });
    await waitFor(() => expect(voidOptions()).toHaveLength(1));
    // The next attempt's unknown outcome re-reads a row that has it again.
    fireEvent.click(voidSubmit() as HTMLElement);
    await waitFor(() => expect(voidOptions()).toHaveLength(2));
    expect(
      screen.queryByTestId("coord-question-policy-void-confirm")
    ).not.toBeInTheDocument();
    expect(voidOptions()[0].getAttribute("data-selected")).toBe("true");
    // Nor when it is chosen again: only the submit opens the confirm.
    await waitFor(() => expect(voidSubmit()).toBeEnabled());
    pickSuggestion();
    expect(voidOptions()[1].getAttribute("data-selected")).toBe("true");
    expect(
      screen.queryByTestId("coord-question-policy-void-confirm")
    ).not.toBeInTheDocument();
  });

  it("does not take a superseded re-read for a read that found no answer", async () => {
    let land: (row: unknown) => void = () => undefined;
    get.mockResolvedValueOnce(VOID_ROW);
    get.mockImplementationOnce(() => new Promise((r) => (land = r)));
    get.mockResolvedValue(VOID_ROW);
    post.mockRejectedValueOnce(voidError(504, { detail: "coord timed out" }));
    post.mockResolvedValue({});
    render(<CoordQuestionDetailPage />);
    fireEvent.click(
      await screen.findByTestId("coord-question-policy-void-submit")
    );
    await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
    // Answering the question starts a newer read, so this one settles nothing.
    answerQuestion();
    await waitFor(() => expect(get).toHaveBeenCalledTimes(3));
    land(VOID_ROW);
    await screen.findByTestId("coord-question-policy-void-check-again");
    expect(voidSubmit()).toBeDisabled();
  });

  it("does not let a late failure for one question re-read over the next", async () => {
    let fail: (e: Error) => void = () => undefined;
    get.mockImplementation(async (url: string) =>
      url.endsWith("/q-2")
        ? { ...VOID_ROW, question_id: "q-2", question: "The second question?" }
        : VOID_ROW
    );
    post.mockImplementation(() => new Promise((_, reject) => (fail = reject)));
    const { rerender } = render(<CoordQuestionDetailPage />);
    fireEvent.click(
      await screen.findByTestId("coord-question-policy-void-submit")
    );
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
    routeId = "q-2";
    rerender(<CoordQuestionDetailPage />);
    await screen.findByText("The second question?");
    const warning = vi.spyOn(toast, "warning");
    warning.mockClear();
    fail(voidError(504, { detail: "coord timed out" }));
    await waitFor(() => expect(warning).toHaveBeenCalledTimes(1));
    await new Promise((r) => setTimeout(r, 0));
    expect(get).toHaveBeenCalledTimes(2);
    expect(screen.getByText("The second question?")).toBeInTheDocument();
  });

  /** The page on q-1, whose next POST the test settles by hand; `next()` moves
   *  the route to q-2 on the same mounted page. */
  const heldPostThenRoute = async () => {
    const held: {
      land: (body: unknown) => void;
      fail: (e: Error) => void;
    } = { land: () => undefined, fail: () => undefined };
    get.mockImplementation(async (url: string) =>
      url.endsWith("/q-2")
        ? { ...VOID_ROW, question_id: "q-2", question: "The second question?" }
        : VOID_ROW
    );
    post.mockImplementationOnce(
      () =>
        new Promise((resolve, reject) => {
          held.land = resolve;
          held.fail = reject;
        })
    );
    post.mockResolvedValue({});
    const { rerender } = render(<CoordQuestionDetailPage />);
    await screen.findByTestId("coord-question-policy-void-submit");
    const next = async () => {
      await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
      routeId = "q-2";
      rerender(<CoordQuestionDetailPage />);
      await screen.findByText("The second question?");
    };
    return { held, next };
  };

  it.each([
    ["2xx", null],
    ["409", voidError(409, { detail: "already answered" })],
  ])(
    "does not mark the next question's void answered on a late %s",
    async (_name, failure) => {
      const { held, next } = await heldPostThenRoute();
      fireEvent.click(screen.getByTestId("coord-question-policy-void-submit"));
      await next();
      const told = vi.spyOn(toast, failure ? "info" : "success");
      told.mockClear();
      if (failure) held.fail(failure);
      else held.land({});
      await waitFor(() => expect(told).toHaveBeenCalledTimes(1));
      answerQuestion();
      await screen.findByTestId("coord-question-sent-answer");
      expect(push).not.toHaveBeenCalled();
    }
  );

  it("does not lock the next question's composer on a late answer", async () => {
    const { held, next } = await heldPostThenRoute();
    answerQuestion();
    await next();
    const success = vi.spyOn(toast, "success");
    success.mockClear();
    held.land({});
    await waitFor(() => expect(success).toHaveBeenCalledTimes(1));
    await new Promise((r) => setTimeout(r, 0));
    expect(
      screen.queryByTestId("coord-question-sent-answer")
    ).not.toBeInTheDocument();
    expect(
      screen.getByTestId("coord-question-response-textarea")
    ).toBeInTheDocument();
    expect(push).not.toHaveBeenCalled();
  });

  it("does not navigate for an answer that lands after the page was left", async () => {
    let land: (body: unknown) => void = () => undefined;
    get.mockResolvedValue({ ...VOID_ROW, policy_void_response: "none" });
    post.mockImplementation(() => new Promise((r) => (land = r)));
    const { unmount } = render(<CoordQuestionDetailPage />);
    await screen.findByTestId("coord-question-response-textarea");
    answerQuestion();
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
    unmount();
    const success = vi.spyOn(toast, "success");
    success.mockClear();
    land({});
    await waitFor(() => expect(success).toHaveBeenCalledTimes(1));
    await new Promise((r) => setTimeout(r, 0));
    expect(push).not.toHaveBeenCalled();
  });

  it("returns a non-admin to the list although the void is open", async () => {
    isCoordAdmin = false;
    get.mockResolvedValue(VOID_ROW);
    post.mockResolvedValue({});
    render(<CoordQuestionDetailPage />);
    await screen.findByTestId("coord-question-policy-void-admin-only");
    answerQuestion();
    await waitFor(() =>
      expect(push).toHaveBeenCalledWith("/admin/coord/questions")
    );
  });

  it("caps the note at coord's limit and says when it is reached", async () => {
    get.mockResolvedValue(VOID_ROW);
    render(<CoordQuestionDetailPage />);
    const note = await screen.findByTestId("coord-question-policy-void-note");
    expect(note).toHaveAttribute("maxlength", "4000");
    fireEvent.change(note, { target: { value: "x".repeat(3999) } });
    expect(
      screen.queryByTestId("coord-question-policy-void-note-limit")
    ).not.toBeInTheDocument();
    fireEvent.change(note, { target: { value: "x".repeat(4000) } });
    expect(
      screen.getByTestId("coord-question-policy-void-note-limit")
    ).toHaveTextContent(
      "Note is at the 4000-character limit; anything beyond it was not kept."
    );
  });

  it("marks a clause version it cannot read, and does not count the clause as skipped", async () => {
    get.mockResolvedValue({
      ...QUESTION,
      policy_void: {
        ...VOID,
        clauses_consulted: [
          { doc: "a", clause: "b", version: "7" },
          { doc: "a", clause: "c" },
        ],
      },
    });
    render(<CoordQuestionDetailPage />);
    const clauses = await screen.findAllByTestId(
      "coord-question-policy-void-clause"
    );
    expect(clauses[0]).toHaveTextContent("a · b · version unreadable");
    expect(clauses[1]).not.toHaveTextContent("unreadable");
    expect(
      screen.queryByTestId("coord-question-policy-void-skipped-clauses")
    ).not.toBeInTheDocument();
  });

  it("blames the list, not one entry, for a recorded choice of an unreadable list", async () => {
    get.mockResolvedValue({
      ...QUESTION,
      policy_void: { ...VOID, suggestions: "pin it" },
      policy_void_response: "suggestion:0",
    });
    render(<CoordQuestionDetailPage />);
    expect(
      await screen.findByTestId("coord-question-policy-void-record")
    ).toHaveTextContent(
      "Propose suggestion 1 (this record's suggestion list could not be read)"
    );
  });

  it("offers only 'Do nothing' when every suggestion is malformed", async () => {
    get.mockResolvedValue({
      ...QUESTION,
      policy_void: { ...VOID, suggestions: [{ label: "x" }, 7] },
    });
    render(<CoordQuestionDetailPage />);
    expect(
      await screen.findByTestId(
        "coord-question-policy-void-skipped-suggestions"
      )
    ).toHaveTextContent("2 suggestions in this record could not be read.");
    expect(voidOptions()).toHaveLength(1);
    expect(voidOptions()[0]).toHaveTextContent("Do nothing with policy");
  });

  it("keeps the unreadable-clauses note in view when the clause panel is collapsed", async () => {
    const storageKey = "coord-question-policy-void-context:q-1";
    try {
      for (const [clauses, note] of [
        [[{ doc: "x" }], "1 consulted clause in this record"],
        ["escalation-bar", "consulted-clause list could not be read"],
      ] as const) {
        window.localStorage.removeItem(storageKey);
        get.mockResolvedValue({
          ...QUESTION,
          policy_void: { ...VOID, clauses_consulted: clauses },
        });
        const { unmount } = render(<CoordQuestionDetailPage />);
        const panel = await screen.findByTestId(
          "coord-question-policy-void-context"
        );
        expect(panel).toHaveTextContent("No clause to show; see the note below.");
        fireEvent.click(panel.querySelector("button") as HTMLElement);
        expect(panel).not.toHaveTextContent("No clause to show");
        expect(
          screen.getByTestId("coord-question-policy-void-skipped-clauses")
        ).toHaveTextContent(note);
        unmount();
      }
    } finally {
      window.localStorage.removeItem(storageKey);
    }
  });

  it("stays on the page after answering the QUESTION while the void is open", async () => {
    get.mockResolvedValue({ ...VOID_ROW, options: ["pin"] });
    post.mockResolvedValue({});
    render(<CoordQuestionDetailPage />);
    fireEvent.change(
      await screen.findByTestId("coord-question-response-textarea"),
      { target: { value: "pin it" } }
    );
    fireEvent.click(screen.getByTestId("coord-question-submit"));
    await waitFor(() =>
      expect(post).toHaveBeenCalledWith(
        "/api/v1/operations/agent-questions/q-1/respond",
        { response: "pin it", responded_by_operator: "op@example.com" }
      )
    );
    await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
    expect(push).not.toHaveBeenCalled();
  });

  it("locks the composer on the 2xx so the sent text cannot be posted twice, even if the re-read fails", async () => {
    get.mockResolvedValueOnce({ ...VOID_ROW, options: ["pin"] });
    get.mockRejectedValue(new Error("Failed to fetch"));
    post.mockResolvedValue({});
    render(<CoordQuestionDetailPage />);
    fireEvent.change(
      await screen.findByTestId("coord-question-response-textarea"),
      { target: { value: "pin it" } }
    );
    const submit = screen.getByTestId("coord-question-submit");
    fireEvent.click(submit);
    const sent = await screen.findByTestId("coord-question-sent-answer");
    expect(sent).toHaveTextContent("pin it");
    // A second click on the (now detached) button posts nothing.
    fireEvent.click(submit);
    await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
    expect(post).toHaveBeenCalledTimes(1);
    expect(
      screen.queryByTestId("coord-question-response-textarea")
    ).not.toBeInTheDocument();
    expect(
      screen.queryByTestId("coord-question-submit")
    ).not.toBeInTheDocument();
    for (const card of screen.getAllByTestId("coord-question-option-card")) {
      expect(card).toBeDisabled();
    }
    expect(push).not.toHaveBeenCalled();
  });

  it("locks the effect decision buttons the same way", async () => {
    get.mockResolvedValueOnce({
      ...VOID_ROW,
      options: ["met", "not_met"],
      effect_kind: "gate",
      effect_ref: { id: "gate-7", gate_id: "gate-7" },
    });
    get.mockRejectedValue(new Error("Failed to fetch"));
    post.mockResolvedValue({});
    render(<CoordQuestionDetailPage />);
    await waitFor(() =>
      expect(
        screen.getAllByTestId("coord-question-effect-decision")
      ).toHaveLength(2)
    );
    const notMet = screen.getAllByTestId("coord-question-effect-decision")[1];
    fireEvent.click(notMet);
    await screen.findByTestId("coord-question-sent-answer");
    fireEvent.click(notMet);
    expect(
      screen.queryAllByTestId("coord-question-effect-decision")
    ).toHaveLength(0);
    await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
    expect(post).toHaveBeenCalledTimes(1);
  });

  it("returns to the list after the question when the void was answered first, even if its re-read failed", async () => {
    get.mockResolvedValueOnce({ ...VOID_ROW, options: ["pin"] });
    get.mockRejectedValue(new Error("Failed to fetch"));
    post.mockResolvedValue({});
    render(<CoordQuestionDetailPage />);
    fireEvent.click(
      await screen.findByTestId("coord-question-policy-void-submit")
    );
    await screen.findByTestId("coord-question-policy-void-record");
    await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
    fireEvent.change(screen.getByTestId("coord-question-response-textarea"), {
      target: { value: "pin it" },
    });
    fireEvent.click(screen.getByTestId("coord-question-submit"));
    await waitFor(() =>
      expect(push).toHaveBeenCalledWith("/admin/coord/questions")
    );
  });

  it("says the proposal link waits for the re-read when the 2xx carried no proposal id", async () => {
    get.mockResolvedValue(VOID_ROW);
    post.mockResolvedValue(null);
    render(<CoordQuestionDetailPage />);
    await waitFor(() => expect(voidOptions()).toHaveLength(2));
    fireEvent.click(
      voidOptions()[1].querySelector("input[type=radio]") as HTMLElement
    );
    fireEvent.click(screen.getByTestId("coord-question-policy-void-submit"));
    fireEvent.click(
      await screen.findByTestId("coord-question-policy-void-confirm-confirm")
    );
    expect(
      await screen.findByTestId(
        "coord-question-policy-void-proposal-pending-link"
      )
    ).toHaveTextContent("The proposal link appears once the question is re-read.");
  });

  it("[over-correction] still returns to the list when the void is answered or absent", async () => {
    for (const row of [
      QUESTION,
      { ...VOID_ROW, policy_void_response: "none" },
    ]) {
      push.mockReset();
      get.mockReset();
      post.mockReset();
      get.mockResolvedValue(row);
      post.mockResolvedValue({});
      const { unmount } = render(<CoordQuestionDetailPage />);
      fireEvent.change(
        await screen.findByTestId("coord-question-response-textarea"),
        { target: { value: "pin it" } }
      );
      fireEvent.click(screen.getByTestId("coord-question-submit"));
      await waitFor(() =>
        expect(push).toHaveBeenCalledWith("/admin/coord/questions")
      );
      unmount();
    }
  });

  it("renders an answered void read-only, with who, and the proposal link", async () => {
    get.mockResolvedValue({
      ...VOID_ROW,
      policy_void_response: "suggestion:0",
      policy_void_responded_at: "2026-12-02T10:00:00Z",
      policy_void_responded_by: "op@example.com",
      policy_void_proposal_id: "p-9",
    });
    render(<CoordQuestionDetailPage />);
    const record = await screen.findByTestId(
      "coord-question-policy-void-record"
    );
    expect(record).toHaveTextContent("Pin by default");
    expect(record).toHaveTextContent("by op@example.com");
    expect(
      screen
        .getByTestId("coord-question-policy-void-proposal-link")
        .getAttribute("href")
    ).toBe("/admin/coord/prompt-document-proposals?proposal=p-9");
    expect(voidOptions()).toHaveLength(0);
    expect(
      screen.queryByTestId("coord-question-policy-void-submit")
    ).not.toBeInTheDocument();
  });

  it("records 'none' without a proposal link", async () => {
    get.mockResolvedValue({
      ...VOID_ROW,
      policy_void_response: "none",
      policy_void_responded_by: "op@example.com",
    });
    render(<CoordQuestionDetailPage />);
    const record = await screen.findByTestId(
      "coord-question-policy-void-record"
    );
    expect(record).toHaveTextContent("Do nothing with policy");
    expect(
      screen.queryByTestId("coord-question-policy-void-proposal-link")
    ).not.toBeInTheDocument();
  });
});
