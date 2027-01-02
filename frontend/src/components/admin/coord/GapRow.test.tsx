/**
 * GapRow's review-owed copy — the words Ruling 2 made load-bearing.
 *
 * Ruling 2 of the Wave-1 review moved the "a review is owed" signal OUT of the
 * badge hue (a pre-answered gap is calm) and INTO the row detail as prose. That
 * trade is only sound while the prose is true, which is why it is asserted
 * rather than eyeballed: the second sentence names BUTTONS, and `Accept` is
 * disabled without a `clause_id`. Copy that points at a dead button is worse
 * than the amber badge it replaced.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { toast } from "sonner";
import { GapRow } from "./GapRow";
import type { AgentQuestionRow } from "./questionStatus";

vi.mock("@/contexts/auth-context", () => ({
  useAuth: () => ({ user: { email: "operator@local" } }),
}));
const fetchMock = vi.hoisted(() => vi.fn());
vi.mock("@/services/service-factory", () => ({
  httpClient: { fetch: fetchMock },
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

function gap(
  clause: Record<string, unknown> | undefined,
  answered: boolean
): AgentQuestionRow {
  return {
    question_id: "00000000-0000-4000-8000-00000000000a",
    question: "No clause covers whether to retry a 502 from the twin.",
    created_at: "2026-08-20T09:00:00Z",
    responded_at: answered ? "2026-08-20T09:05:00Z" : null,
    // The envelope shape `parseGapContext` actually decodes: the marker, then
    // `{policy_gap, context}` — NOT a bare gap object. Getting this wrong made
    // the first draft of this file assert against a `null` parse.
    context: `POLICY_GAP ${JSON.stringify({
      policy_gap: {
        category: "escalation-bar",
        tier_applied: "2",
        proposed_clause: clause ?? {},
      },
      context: "the agent's original question context",
    })}`,
  };
}

const onHandled = vi.fn();

function renderGap(
  clause: Record<string, unknown> | undefined,
  answered = true
) {
  render(
    <GapRow
      question={gap(clause, answered)}
      onHandled={onHandled}
      expanded
      onToggle={() => {}}
    />
  );
}

describe("GapRow review-owed copy", () => {
  it("names Accept only when there is a clause Accept can actually take", () => {
    renderGap({ clause_id: "retry-twin-502", action: "retry once" });
    expect(screen.getByTestId("coord-gap-review-owed")).toHaveTextContent(
      /accept the clause below, or dismiss it/
    );
    expect(screen.getByTestId("coord-gap-accept")).not.toBeDisabled();
  });

  it("does NOT tell the operator to accept a clause with no clause_id", () => {
    // `hasClause` is true here (a `trigger` alone satisfies it) so the clause
    // panel renders — but Accept is disabled, so the copy must not name it.
    renderGap({ trigger: "twin returns 502" });
    const owed = screen.getByTestId("coord-gap-review-owed");
    expect(owed).not.toHaveTextContent(/accept the clause below/);
    expect(owed).toHaveTextContent(/no clause here that can be accepted/);
    expect(screen.getByTestId("coord-gap-accept")).toBeDisabled();
  });

  it("also covers the no-clause-at-all case", () => {
    renderGap(undefined);
    expect(screen.getByTestId("coord-gap-review-owed")).toHaveTextContent(
      /dismiss it or author one in the prompt-documents editor/
    );
    expect(screen.getByTestId("coord-gap-accept")).toBeDisabled();
  });

  it("says nothing about a review being owed while the gap is still blocking", () => {
    // A blocking gap is RED and the badge already carries the ask.
    renderGap({ clause_id: "x" }, false);
    expect(screen.queryByTestId("coord-gap-review-owed")).toBeNull();
  });
});

/**
 * Accepting a gap adds a clause to the policy its category names. Where that
 * policy is only text, its first clause would erase the text.
 */
describe("GapRow on a policy that is only text", () => {
  const CLAUSE = { clause_id: "retry-twin-502", action: "retry once" };
  const sent = () =>
    fetchMock.mock.calls.filter(([, init]) => init?.method === "POST");

  /** Coord's policy: its clauses and its text. */
  function serve(clauses: unknown[], body: string) {
    fetchMock.mockImplementation(async (url: string) =>
      Response.json(url.endsWith("/clauses") ? { clauses } : { body })
    );
  }

  beforeEach(() => {
    fetchMock.mockReset();
    onHandled.mockReset();
    vi.mocked(toast.error).mockReset();
  });

  it("offers no clause, says why, and leads to the text", async () => {
    serve([], "Ask the operator first.");
    renderGap(CLAUSE);
    const why = await screen.findByTestId("coord-gap-text-only");
    expect(why).toHaveTextContent(
      "This policy has text that its first clause would erase."
    );
    expect(screen.getByTestId("coord-gap-accept")).toBeDisabled();
    expect(screen.getByTestId("coord-gap-review-owed")).toHaveTextContent(
      "A review is still owed — dismiss it, or change the policy's text instead."
    );
    expect(
      screen.getByRole("link", { name: "Change the text instead" })
    ).toHaveAttribute(
      "href",
      "/admin/coord/prompt-documents?kind=policy&name=escalation-bar"
    );
  });

  it("looks once more before it adds one", async () => {
    serve([{ clause_id: "first", position: 0 }], "");
    renderGap(CLAUSE);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(screen.getByTestId("coord-gap-accept")).toBeEnabled();

    serve([], "Ask the operator first.");
    fireEvent.click(screen.getByTestId("coord-gap-accept"));
    await screen.findByTestId("coord-gap-text-only");
    expect(sent()).toEqual([]);
    expect(onHandled).not.toHaveBeenCalled();
  });

  it("adds none when the policy cannot be read, and says so", async () => {
    fetchMock.mockRejectedValue(new Error("no answer"));
    renderGap(CLAUSE);
    fireEvent.click(screen.getByTestId("coord-gap-accept"));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("no answer"));
    expect(sent()).toEqual([]);
    expect(onHandled).not.toHaveBeenCalled();
  });

  it("adds one to a policy that has clauses", async () => {
    serve([{ clause_id: "first", position: 0 }], "");
    renderGap(CLAUSE);
    fireEvent.click(screen.getByTestId("coord-gap-accept"));
    await waitFor(() => expect(onHandled).toHaveBeenCalledTimes(1));
    expect(sent()).toHaveLength(1);
  });
});
