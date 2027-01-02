/**
 * `/admin/coord/home` at production size, for the operator: the questions a
 * person can answer are on the page, long lists are short until asked, and
 * nothing that was counted is lost.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";

const httpFetch = vi.fn();
vi.mock("@/services/service-factory", async () => {
  const s = await import("./__fixtures__/supplementReads");
  return {
    httpClient: s.homeTransport(
      (...a: unknown[]) => httpFetch(...a) as Promise<Response>
    ),
  };
});
vi.mock("@/contexts/tenant-context", () => ({
  useTenant: () => ({
    tenants: [],
    activeTenantId: null,
    loading: false,
    error: null,
  }),
}));

import {
  pendingQuestions,
  resetSupplements,
} from "./__fixtures__/supplementReads";
import CoordHomePage from "./page";

const NOW = new Date().toISOString();
const uuid = (n: number) =>
  `${String(n).padStart(8, "0")}-1111-4111-8111-111111111111`;

const approvals = Array.from({ length: 20 }, (_, i) => ({
  source: "operator_gate",
  id: `gate-${i}`,
  asked_at: "2026-06-01T00:00:00Z",
  age_secs: 1000,
  fork: `Plan \`plan-${i}\` — phase \`p${i}\` — operator approval: \`Approve step ${i}\``,
  recommendation: null,
  if_overturned: null,
  shape: "open_question",
  answer_at: `/admin/coord/gates?gate=gate-${i}`,
}));

const offline = (i: number) => ({
  id: `deg-${i}`,
  plane: "build_capacity",
  subject: { kind: "device", name: `box-${i}`, id: `dev-${i}` },
  headline: "A machine's CI runner is offline",
  onset_observed_at: null,
  auto_remediation: null,
  declared: false,
});

const body = (omitted: number) => ({
  generated_at: NOW,
  needs_me: {
    state: "read",
    items: approvals,
    total: 20 + omitted,
    omitted,
    by_domain: { operator_gate: 20, unclassified: omitted },
  },
  degradations: {
    state: "read",
    headline: "degraded",
    open: Array.from({ length: 12 }, (_, i) => offline(i)),
    declared: [],
    recently_cleared: [],
  },
  on_track: {
    state: "read",
    totals: { row_count: 30, classes: { in_flight: 3, stalled: 30 } },
    groups: Array.from({ length: 10 }, (_, i) => ({
      key: `repo-${i}`,
      kind: "repo",
      row_count: 3,
      classes: { in_flight: 0, stalled: 1 + i, shipped: 0 },
      named: {
        stalled: {
          units: [
            {
              slug: `unit-${i}`,
              title: `Unit ${i}`,
              age_secs: i * 86_400,
              age_basis: "last_recorded_change",
            },
          ],
          omitted: i,
        },
        waiting_on_gate: { units: [], omitted: 0 },
      },
    })),
  },
  correctness: { state: "unknown" },
  does_not_know: [{ source: "work_units", state: "read", as_of: NOW }],
});

async function open(omitted: number) {
  httpFetch.mockImplementation(
    async () => new Response(JSON.stringify(body(omitted)), { status: 200 })
  );
  render(<CoordHomePage />);
  await screen.findAllByTestId("coord-home.needs-you.row");
}

beforeEach(() => {
  httpFetch.mockReset();
  resetSupplements();
  pendingQuestions.mockImplementation(async () => ({
    total: 4,
    questions: [
      ...[1, 2, 3].map((n) => ({
        question_id: `auto-${n}`,
        question: `finished session ${uuid(n)} still owes gate ${uuid(n + 9)}`,
        created_at: NOW,
        context:
          '{"source":"coord.alerts","kind":"session_obligation_unresolved"}',
      })),
      {
        question_id: "q/1",
        question: "May the installer replace the old watchdog?",
        plan_phase: "Phase 3",
        created_at: "2026-12-31T00:00:00Z",
      },
    ],
  }));
});

describe("/admin/coord/home for the operator, at production size", () => {
  it("shows the question a person can answer, one click from its answer page", async () => {
    await open(4);
    const row = await screen.findByTestId("coord-home.needs-you.question");
    expect(
      row.querySelector(":scope > [data-console-row] > span.grow")
    ).toHaveTextContent("May the installer replace the old watchdog?");
    expect(row).toHaveTextContent(
      "May the installer replace the old watchdog?"
    );
    fireEvent.click(within(row).getByRole("button"));
    expect(
      screen.getByTestId("coord-home.needs-you.question.answer")
    ).toHaveAttribute("href", "/admin/coord/questions/q%2F1");
    expect(
      screen.getByTestId("coord-home.needs-you.questions.repeated")
    ).toHaveTextContent("Not listed: 3 automatic reports");
    expect(screen.getByTestId("coord-home.strip.health")).toHaveTextContent(
      "24 waiting on you — 1 agent question, 20 approvals, 3 automatic reports"
    );
  });

  it("does not ask for the questions when coord's list is complete", async () => {
    await open(0);
    // The one call is the queue count the page reads until coord's first answer.
    expect(pendingQuestions).toHaveBeenCalledTimes(1);
    expect(
      screen.queryByTestId("coord-home.needs-you.questions")
    ).not.toBeInTheDocument();
    expect(screen.getAllByTestId("coord-home.needs-you.row")).toHaveLength(20);
  });

  it("says the questions could not be read, never that none wait", async () => {
    pendingQuestions.mockRejectedValue(new Error("504"));
    await open(4);
    expect(
      await screen.findByText(/The questions could not be read/)
    ).toBeInTheDocument();
    expect(screen.queryByText(/No agent question/)).not.toBeInTheDocument();
  });

  it("shows what an approval asks first; the plan is in the opened row", async () => {
    await open(4);
    const rows = screen.getAllByTestId("coord-home.needs-you.row");
    expect(rows).toHaveLength(5);
    const row = rows[0] as HTMLElement;
    expect(row).toHaveTextContent(/^gateApprove step 0/);
    expect(row).not.toHaveTextContent("no recommendation");
    fireEvent.click(within(row).getByRole("button"));
    expect(
      within(row).getByTestId("coord-home.needs-you.for")
    ).toHaveTextContent("For: plan plan-0, phase p0");
    fireEvent.click(screen.getByTestId("coord-home.needs-you.more"));
    expect(screen.getAllByTestId("coord-home.needs-you.row")).toHaveLength(20);
  });

  it("words a branch clean-up as Gates does, and links to the decisions it names", async () => {
    const all = body(4);
    all.needs_me.items = [
      {
        ...approvals[0]!,
        fork: "unit u-1 — operator approval: `Reap branch a/b:feat/x? No session coverage.`",
      },
    ];
    httpFetch.mockImplementation(
      async () => new Response(JSON.stringify(all), { status: 200 })
    );
    render(<CoordHomePage />);
    const row = await screen.findByTestId("coord-home.needs-you.row");
    expect(row).toHaveTextContent("Is branch feat/x in a/b finished with?");
    expect(row).not.toHaveTextContent("Reap");
    fireEvent.click(within(row).getByRole("button"));
    expect(row).toHaveTextContent(
      "As registered: Reap branch a/b:feat/x? No session coverage."
    );
    const link = screen.getByRole("link", { name: "Approvals to decide" });
    expect(link).toHaveAttribute(
      "href",
      "/admin/coord/gates?view=needs-operator&kind=decision"
    );
    expect(link.parentElement).toHaveTextContent("20 approvals wait in all.");
  });

  it("draws one fault on many machines once, and lists each when opened", async () => {
    await open(4);
    const group = screen.getByTestId("coord-home.degrading.group.degrading");
    expect(group).toHaveTextContent("12 degrading");
    expect(group).toHaveTextContent("not known who handles it");
    expect(group).toHaveTextContent("start not known");
    fireEvent.click(within(group).getByRole("button"));
    expect(
      within(group).getAllByTestId("coord-home.degrading.degrading")
    ).toHaveLength(12);
  });

  it("puts a repository's name before its counts on a phone", async () => {
    await open(4);
    const [group] = screen.getAllByTestId("coord-home.on-track.group");
    const counts = within(group!).getByText(/^shipped /);
    // The narrow row moves a label that is the name ahead; here it is not.
    expect(counts.className).not.toContain("order-first");
  });

  it("starts with the repositories and units that stand still, and can show all", async () => {
    await open(4);
    const groups = () => screen.getAllByTestId("coord-home.on-track.group");
    expect(groups()).toHaveLength(6);
    expect(groups()[0]).toHaveTextContent("repo-9");
    fireEvent.click(screen.getByTestId("coord-home.on-track.more"));
    expect(groups()).toHaveLength(10);

    const block = screen.getByTestId("coord-home.on-track.no-recorded-change");
    expect(within(block).getAllByRole("listitem")[0]).toHaveTextContent(
      "Unit 9"
    );
    expect(within(block).getAllByRole("listitem")).toHaveLength(5);
    const all = () =>
      within(block).getByRole("link", { name: /^See all \d+ stopped plans$/ });
    expect(all()).toHaveAttribute(
      "href",
      "/admin/coord/subprojects?show=stopped"
    );
    fireEvent.click(
      screen.getByTestId("coord-home.on-track.no-recorded-change.by-repository")
    );
    expect(within(block).getAllByRole("listitem")).toHaveLength(10);
    expect(block).toHaveTextContent("and 9 more not named here");
    expect(all()).toBeVisible();
  });
});
