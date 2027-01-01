/**
 * Home and Questions answer "how many questions wait for me?" from the same
 * queue, and the first links to the second. One mixed queue through both pages
 * must give one number.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";

const row = (id: string, context: string | null, question = `Ask ${id}?`) => ({
  question_id: id,
  question,
  context,
  audience: "operator",
  created_at: "2027-01-01T00:00:00Z",
});
const report = (kind: string) =>
  JSON.stringify({ source: "coord.alerts", kind });
const GAP = row("gap-1", 'POLICY_GAP {"policy_gap":{"category":"testing"}}');

/** 4 questions, 1 policy gap, 3 reports of two kinds. */
const QUEUE = [
  row("q-1", null),
  // No mark of coord's: a question, whatever its first words.
  row("q-2", "plain words", "finished session a still owes gate b"),
  row("q-3", '{"source":"an agent"}'),
  row("q-4", "POLICY_GAP {broken"),
  GAP,
  row("r-1", report("session_obligation_unresolved")),
  row("r-2", report("session_obligation_unresolved")),
  row("r-3", report("runner_served_build_stale")),
];
/** Put to an agent: no part of the operator's queue. */
const FOR_AGENT = { ...row("other", null), audience: "agent" };
const AGENT_GAP = { ...GAP, question_id: "gap-2", audience: "agent" };
/** A coord that does not know the audience filter and serves everyone's. */
let filterIgnored = false;
let gapsDown = false;
let queue = [...QUEUE, FOR_AGENT];
let gaps = [GAP, AGENT_GAP];
let down = false;
const EMPTY = { questions: [], total: 0, truncated: false };

let omitted = 2 + QUEUE.length;
const HOME = {
  generated_at: new Date().toISOString(),
  needs_me: {
    state: "read",
    items: [],
    total: 2 + QUEUE.length,
    by_domain: { operator_gate: 2, unclassified: QUEUE.length },
  },
  degradations: { state: "read", headline: "none", open: [], declared: [] },
  on_track: {
    state: "read",
    totals: { row_count: 0, classes: {} },
    groups: [],
  },
  does_not_know: [],
};

const overview = () => ({
  generated_at: new Date().toISOString(),
  gates: [],
  counts: { open: 0 },
});

function answer(url: string): unknown {
  if (url.includes("/agent-questions/answered")) return EMPTY;
  if (url.includes("gap=true")) {
    if (gapsDown) throw new Error("504");
    const wanted = new URLSearchParams(url.split("?")[1]).get("audience");
    const rows = gaps.filter((r) => !wanted || r.audience === wanted);
    return { ...EMPTY, questions: rows, total: rows.length };
  }
  if (url.includes("/agent-questions/pending")) {
    if (down) throw new Error("504");
    const query = new URLSearchParams(url.split("?")[1]);
    const rows = queue.filter(
      (r) =>
        filterIgnored ||
        !query.has("audience") ||
        r.audience === query.get("audience")
    );
    const page = rows.slice(0, Number(query.get("limit")));
    return {
      questions: page,
      total: rows.length,
      truncated: page.length < rows.length,
      limit: Number(query.get("limit")),
      offset: 0,
    };
  }
  if (url.includes("/project-state")) {
    return { ...HOME, needs_me: { ...HOME.needs_me, omitted } };
  }
  throw new Error(`GET ${url} failed: 404 - not mocked`);
}

vi.mock("@/services/service-factory", () => ({
  httpClient: {
    fetch: async (url: string) => new Response(JSON.stringify(answer(url))),
    get: async () => overview(),
  },
}));
vi.mock("@/services/admin-dev-service", () => ({
  adminDevService: { getOverview: async () => overview() },
}));
vi.mock("@/contexts/tenant-context", () => ({
  useTenant: () => ({
    tenants: [],
    activeTenantId: null,
    loading: false,
    error: null,
  }),
}));
vi.mock("@/components/admin/coord/GapRow", () => ({ GapRow: () => null }));

import CoordQuestionsPage from "../questions/page";
import CoordHomePage from "./page";

beforeEach(() => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  queue = [...QUEUE, FOR_AGENT];
  gaps = [GAP, AGENT_GAP];
  filterIgnored = false;
  gapsDown = false;
  down = false;
  omitted = 2 + QUEUE.length;
});

describe("how many questions wait for the operator", () => {
  it("is one number on Home and Questions", async () => {
    const questions = render(<CoordQuestionsPage />);
    await waitFor(() =>
      expect(screen.getByTestId("coord-questions-page")).toHaveTextContent(
        "4 questions and 1 policy gap wait for your decision"
      )
    );
    questions.unmount();

    render(<CoordHomePage />);
    await waitFor(() =>
      expect(screen.getByTestId("coord-home.strip.health")).toHaveTextContent(
        "10 waiting on you — 4 agent questions, 1 policy gap, 2 approvals, 3 automatic reports"
      )
    );
    expect(
      screen.getByTestId("coord-home.needs-you.questions.all")
    ).toHaveTextContent("All 4 questions");
  });

  it("is the same number on Home when coord lists every decision", async () => {
    omitted = 0;
    render(<CoordHomePage />);
    await waitFor(() =>
      expect(screen.getByTestId("coord-home.strip.health")).toHaveTextContent(
        "4 agent questions, 1 policy gap"
      )
    );
  });

  it("counts an agent's policy gap only when the page shows everyone's", async () => {
    render(<CoordQuestionsPage />);
    const page = screen.getByTestId("coord-questions-page");
    await waitFor(() => expect(page).toHaveTextContent("1 policy gap wait"));
    fireEvent.click(screen.getByTestId("coord-questions-audience-all"));
    await waitFor(() => expect(page).toHaveTextContent("2 policy gaps wait"));
  });

  it("does not count the gaps of one audience under another when the read fails", async () => {
    queue = [];
    render(<CoordQuestionsPage />);
    const strip = screen.getByTestId("coord-questions-health");
    fireEvent.click(screen.getByTestId("coord-questions-audience-all"));
    await waitFor(() => expect(strip).toHaveTextContent("2 policy gaps wait"));
    gapsDown = true;
    fireEvent.click(screen.getByTestId("coord-questions-audience-operator"));
    await waitFor(() => expect(strip).toHaveTextContent(/gaps.*unknown/));
    expect(strip).not.toHaveTextContent(/\d policy gap/);
    expect(strip).toHaveAttribute("data-health-level", "amber");
  });

  it("says on both pages that coord ignored the audience, and gives no number on Home", async () => {
    filterIgnored = true;
    const questions = render(<CoordQuestionsPage />);
    await screen.findByTestId("coord-questions-audience-ignored");
    questions.unmount();

    render(<CoordHomePage />);
    await screen.findByTestId(
      "coord-home.needs-you.questions.audience-ignored"
    );
    expect(
      screen.getByTestId("coord-home.needs-you.questions.all").textContent
    ).toBe("All questions");
    expect(screen.getByTestId("coord-home.strip.health")).not.toHaveTextContent(
      /\d agent question/
    );
  });

  it("gives no number on Home's link once a re-read failed", async () => {
    render(<CoordHomePage />);
    const link = await screen.findByTestId(
      "coord-home.needs-you.questions.all"
    );
    await waitFor(() => expect(link).toHaveTextContent("All 4 questions"));
    down = true;
    fireEvent.click(screen.getByTestId("coord-home.refresh"));
    await waitFor(() => expect(link.textContent).toBe("All questions"));
  });
});
