/**
 * `/admin/coord/topics` — the list asks for every topic, opens on what is held
 * up with one topic for each hold-up, says what it waits for and where to act,
 * and never words an unread or cut list as none (plan
 * `2026-11-16-subproject-topics-agents-and-coord-group-subprojects-into-topics-without-the-operator`
 * Phase 8, D9).
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type {
  TopicListResponse,
  TopicSummary,
} from "@/lib/api/operations/coordTopics";

const fetchTopics = vi.fn();
const fetchTopic = vi.fn();
const fetchSubproject = vi.fn();
const fetchSubprojects = vi.fn();
vi.mock("@/lib/api/operations/coordTopics", () => ({
  fetchTopics: (...args: unknown[]) => fetchTopics(...args),
  fetchTopic: (...args: unknown[]) => fetchTopic(...args),
}));
vi.mock("@/lib/api/operations/coordSubprojects", () => ({
  fetchSubproject: (...args: unknown[]) => fetchSubproject(...args),
  fetchSubprojects: (...args: unknown[]) => fetchSubprojects(...args),
}));
vi.mock("@/components/admin/coord/QuestionRecommendation", () => ({
  QuestionRecommendation: ({ questionId }: { questionId: string }) => (
    <p>recommendation for {questionId}</p>
  ),
}));

let mockTab: string | null = null;
let mockQuery: string | null = null;
vi.mock("next/navigation", () => ({
  useSearchParams: () =>
    new URLSearchParams({
      ...(mockTab ? { tab: mockTab } : {}),
      ...(mockQuery ? { q: mockQuery } : {}),
    }),
}));

vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    ...rest
  }: {
    href: string;
    children: React.ReactNode;
  }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

import CoordTopicsPage from "./page";

function topic(over: Partial<TopicSummary> = {}): TopicSummary {
  return {
    id: "7a1c2d3e-4a5b-4c6d-8e7f-0a1b2c3d4e5f",
    slug: "subproject-topics",
    title: "Subproject topics",
    summary: null,
    status: "active",
    parent_topic_id: null,
    headline: "stalled",
    top_reason: "qontinui-coord#4298 waits on a closed author",
    subprojects_total: 3,
    subprojects_working: 1,
    unknown_members: 0,
    last_activity_at: "2026-11-20T11:00:00Z",
    last_rollup_as_of: "2026-11-20T11:30:00Z",
    ...over,
  };
}

function list(
  topics: TopicSummary[],
  unassigned: number | null = 4
): TopicListResponse {
  return {
    as_of: "2026-11-20T12:00:00Z",
    tables_ready: true,
    unassigned_subprojects: unassigned,
    topics,
  };
}

function tabCount(tab: string): HTMLElement {
  return screen.getByTestId(`coord-topics-tab-${tab}`);
}

describe("CoordTopicsPage", () => {
  beforeEach(() => {
    fetchTopics.mockReset();
    fetchTopic.mockReset();
    fetchSubproject.mockReset();
    fetchSubprojects.mockReset();
    fetchSubprojects.mockResolvedValue({ items: [] });
    mockTab = null;
    mockQuery = null;
    window.history.replaceState(null, "", "/admin/coord/topics");
  });

  it("lists every topic with its badge, reason and check time, and an amber strip on a stall", async () => {
    fetchTopics.mockResolvedValue(
      list([
        topic(),
        topic({
          id: "b",
          slug: "calm",
          title: "A calm topic",
          headline: "working",
          top_reason: null,
        }),
      ])
    );
    render(<CoordTopicsPage />);
    await screen.findByText("Subproject topics");
    expect(screen.getByText("A calm topic")).toBeInTheDocument();
    expect(screen.getByTestId("coord-topics-strip")).toHaveAttribute(
      "data-health-level",
      "amber"
    );
    expect(screen.getByTestId("coord-topics-strip")).toHaveTextContent(
      "No topic needs you, 1 stalled"
    );
    expect(within(tabCount("stalled")).getByText("1")).toBeInTheDocument();
    expect(within(tabCount("all")).getByText("2")).toBeInTheDocument();
    // A measured zero is a 0, not a dash.
    expect(within(tabCount("done")).getByText("0")).toBeInTheDocument();
    const row = screen.getAllByTestId("coord-topic-row")[0]!;
    expect(row).toHaveTextContent(
      /^Subproject topicsqontinui-coord#4298 waits on a closed author/
    );
    expect(row).toHaveTextContent(/checked \d+d ago/);
    expect(screen.getByTestId("coord-topics-unassigned")).toHaveTextContent(
      "Not covered here: 4 open subprojects are in no topic."
    );
  });

  it("filters rows by the tab in the URL", async () => {
    mockTab = "working";
    fetchTopics.mockResolvedValue(
      list([
        topic(),
        topic({ id: "b", title: "A calm topic", headline: "working" }),
      ])
    );
    render(<CoordTopicsPage />);
    await screen.findByText("A calm topic");
    expect(screen.queryByText("Subproject topics")).not.toBeInTheDocument();
  });

  it("dashes every count before any read answers, and never claims an empty list", () => {
    fetchTopics.mockReturnValue(new Promise(() => {}));
    render(<CoordTopicsPage />);
    expect(within(tabCount("all")).getByText("–")).toBeInTheDocument();
    expect(within(tabCount("stalled")).getByText("–")).toBeInTheDocument();
    expect(screen.queryByTestId("coord-topics-empty")).not.toBeInTheDocument();
    expect(screen.getByTestId("coord-topics-strip")).toHaveTextContent(
      "Reading topics"
    );
    expect(
      screen.queryByTestId("coord-topics-unassigned")
    ).not.toBeInTheDocument();
  });

  it("says a pending migration as 'topics not available yet', never 'no topics'", async () => {
    fetchTopics.mockRejectedValue(
      new Error(
        'GET /api/v1/operations/topics failed: 503 - {"error":"schema_migration_pending"}'
      )
    );
    render(<CoordTopicsPage />);
    const empty = await screen.findByTestId("coord-topics-empty");
    expect(empty).toHaveTextContent(
      "topics not available yet (migration pending)"
    );
    expect(empty).toHaveTextContent(/is unknown/);
    expect(screen.getByTestId("coord-topics-strip")).toHaveAttribute(
      "data-health-level",
      "amber"
    );
    expect(within(tabCount("all")).getByText("–")).toBeInTheDocument();
  });

  it("an unassigned count coord did not take is said as unknown", async () => {
    fetchTopics.mockResolvedValue(list([topic()], null));
    render(<CoordTopicsPage />);
    const line = await screen.findByTestId("coord-topics-unassigned");
    expect(line).toHaveTextContent(
      "How many open subprojects are in no topic is unknown."
    );
  });

  it("says coord's not-ready topic tables as unknown everywhere, never as none", async () => {
    fetchTopics.mockResolvedValue({
      ...list([]),
      tables_ready: false,
      unassigned_subprojects: 0,
    });
    render(<CoordTopicsPage />);
    expect(
      await screen.findByTestId("coord-topics-tables-not-ready")
    ).toHaveTextContent("unknown, not none");
    const strip = screen.getByTestId("coord-topics-strip");
    expect(strip).toHaveTextContent("Topics are not ready");
    expect(strip).not.toHaveTextContent("No topic needs you");
    expect(within(tabCount("all")).getByText("–")).toBeInTheDocument();
    expect(screen.getByTestId("coord-topics-empty")).toHaveTextContent(
      "unknown: coord's topic tables are not ready"
    );
    const unassigned = screen.getByTestId("coord-topics-unassigned");
    expect(unassigned).toHaveTextContent(
      "How many open subprojects are in no topic is unknown."
    );
  });

  it("shows no not-ready notice when coord's topic tables are ready", async () => {
    fetchTopics.mockResolvedValue(list([topic()]));
    render(<CoordTopicsPage />);
    await waitFor(() =>
      expect(screen.getByTestId("coord-topics-unassigned")).toBeInTheDocument()
    );
    expect(screen.queryByTestId("coord-topics-tables-not-ready")).toBeNull();
  });

  it("a topic never rolled up is unknown, with a group and a tab of its own", async () => {
    fetchTopics.mockResolvedValue(
      list([
        topic({ headline: null, top_reason: null, last_rollup_as_of: null }),
      ])
    );
    render(<CoordTopicsPage />);
    await screen.findByText("Subproject topics");
    expect(screen.getByTestId("coord-topics-strip")).toHaveAttribute(
      "data-health-level",
      "amber"
    );
    expect(within(tabCount("done")).getByText("0")).toBeInTheDocument();
    expect(within(tabCount("unknown")).getByText("1")).toBeInTheDocument();
    expect(
      screen.getByTestId("coord-topics-group-unknown")
    ).toBeInTheDocument();
  });

  it("a topic never rolled up says it was never checked", async () => {
    fetchTopics.mockResolvedValue(
      list([
        topic({
          headline: null,
          last_activity_at: null,
          last_rollup_as_of: null,
        }),
      ])
    );
    render(<CoordTopicsPage />);
    await screen.findByText("Subproject topics");
    expect(screen.getByText("never checked")).toBeInTheDocument();
  });

  it("asks coord for the whole list, not its default hundred", async () => {
    fetchTopics.mockResolvedValue(list([topic()]));
    render(<CoordTopicsPage />);
    await screen.findByText("Subproject topics");
    expect(String(fetchTopics.mock.calls[0]![0])).toBe("limit=500");
  });

  it("says a list coord cut short gives floors, not totals", async () => {
    fetchTopics.mockResolvedValue({ ...list([topic()]), truncated: true });
    render(<CoordTopicsPage />);
    await screen.findByText("Subproject topics");
    expect(within(tabCount("all")).getByText("1+")).toBeInTheDocument();
    expect(screen.getByTestId("coord-topics-strip")).toHaveTextContent(
      "1+ stalled"
    );
    expect(screen.getByTestId("coord-topics-unassigned")).toHaveTextContent(
      "There may be more topics than this page can read."
    );
  });

  it("does not say that none needs you beside topics nobody could read", async () => {
    fetchTopics.mockResolvedValue(
      list([
        topic({}),
        topic({ id: "u", headline: "unknown", top_reason: null }),
      ])
    );
    render(<CoordTopicsPage />);
    await waitFor(() =>
      expect(screen.getByTestId("coord-topics-strip")).toHaveTextContent(
        "None of the topics that were read needs you, 1 stalled, 1 unknown"
      )
    );
  });

  it("never gives the all-clear for a list coord cut short", async () => {
    fetchTopics.mockResolvedValue({
      ...list([topic({ headline: "done", top_reason: null })]),
      truncated: true,
    });
    render(<CoordTopicsPage />);
    await screen.findByText("Subproject topics");
    expect(screen.getByTestId("coord-topics-strip")).toHaveAttribute(
      "data-health-level",
      "amber"
    );
  });

  const UNREAD =
    "Ship the thing: gates could not be read: only the first 25 of 82 member sessions' gates were read; session 1 {json}";

  it("shows one topic for each hold-up and how many more it holds", async () => {
    fetchTopics.mockResolvedValue(
      list([
        topic({
          id: "a",
          title: "Small",
          headline: "needs_you",
          top_reason: UNREAD,
          subprojects_total: 2,
        }),
        topic({
          id: "b",
          title: "Large",
          headline: "needs_you",
          top_reason: UNREAD,
          subprojects_total: 90,
        }),
        topic({
          id: "c",
          title: "Other",
          headline: "needs_you",
          top_reason: "Another: x",
        }),
      ])
    );
    render(<CoordTopicsPage />);
    const group = await screen.findByTestId("coord-topics-group-needs_you");
    expect(within(group).getByText("Large")).toBeInTheDocument();
    expect(within(group).getByText("Other")).toBeInTheDocument();
    expect(within(group).queryByText("Small")).not.toBeInTheDocument();

    expect(within(group).getByText("See all 3")).toBeInTheDocument();
    expect(
      within(group).getByText(
        "Held up by: Ship the thing · also holds up 1 other topic"
      )
    ).toBeInTheDocument();
    expect(group).not.toHaveTextContent("could not be read");
    expect(screen.getByTestId("coord-topics-strip")).toHaveTextContent(
      "At least 2 subprojects wait for you"
    );
    expect(screen.getByTestId("coord-topics-strip")).toHaveTextContent(
      "3 topics are held up."
    );
    fireEvent.click(within(group).getByText("See all 3"));
    expect(window.location.search).toBe("?tab=needs_you");
  });

  it("vouches only for the topics that were read", async () => {
    fetchTopics.mockResolvedValue({
      ...list([topic({ headline: "stalled" })]),
      truncated: true,
    });
    render(<CoordTopicsPage />);
    const strip = screen.getByTestId("coord-topics-strip");
    await waitFor(() =>
      expect(strip).toHaveTextContent(
        "None of the topics that were read needs you, 1+ stalled"
      )
    );
  });

  it("calls a topic never checked unknown, not unread", async () => {
    fetchTopics.mockResolvedValue(
      list([topic({ headline: null, last_rollup_as_of: null })])
    );
    render(<CoordTopicsPage />);
    await waitFor(() =>
      expect(screen.getByTestId("coord-topics-strip")).toHaveTextContent(
        "The state of 1 topic is unknown"
      )
    );
  });

  it("'All' is one list, and a search goes to it", async () => {
    mockTab = "all";
    fetchTopics.mockResolvedValue(
      list([
        topic(),
        topic({ id: "b", title: "A calm topic", headline: "done" }),
      ])
    );
    const { unmount } = render(<CoordTopicsPage />);
    await screen.findByText("A calm topic");
    expect(screen.getByTestId("coord-topics-list")).toBeInTheDocument();
    expect(screen.queryByTestId("coord-topics-group-stalled")).toBeNull();
    unmount();
    mockTab = null;
    render(<CoordTopicsPage />);
    await screen.findByTestId("coord-topics-group-stalled");
    fireEvent.change(screen.getByTestId("coord-topics-search"), {
      target: { value: "calm" },
    });
    await waitFor(() => expect(window.location.search).toBe("?tab=all&q=calm"));
  });

  it("a search lists every match, by the tag name too", async () => {
    mockQuery = "merge-train";
    fetchTopics.mockResolvedValue(
      list([
        topic(),
        topic({
          id: "m",
          slug: "merge-train-repair",
          title: "merge-train-repair",
        }),
      ])
    );
    render(<CoordTopicsPage />);
    await screen.findByText("Merge train repair");
    expect(screen.queryByText("Subproject topics")).not.toBeInTheDocument();
  });

  it("a tab shows 25 rows, then more on request", async () => {
    mockTab = "stalled";
    fetchTopics.mockResolvedValue(
      list(
        Array.from({ length: 30 }, (_, i) =>
          topic({ id: `t${i}`, slug: `t${i}`, title: `Topic number ${i}` })
        )
      )
    );
    render(<CoordTopicsPage />);
    await waitFor(() =>
      expect(screen.getAllByTestId("coord-topic-row")).toHaveLength(25)
    );
    fireEvent.click(screen.getByTestId("coord-topics-more"));
    expect(screen.getAllByTestId("coord-topic-row")[25]).toContainElement(
      document.activeElement as HTMLElement
    );
    expect(screen.getAllByTestId("coord-topic-row")).toHaveLength(30);
    expect(screen.queryByTestId("coord-topics-more")).not.toBeInTheDocument();
  });

  describe("an opened row", () => {
    const member = (over: object) => ({
      subproject_id: "s1",
      subproject_title: "Ship the thing",
      weight: 1,
      state: "confirmed",
      decided_by: "coord",
      decided_by_session: null,
      basis: null,
      headline: "needs_you",
      ...over,
    });
    async function open() {
      fetchTopics.mockResolvedValue(
        list([topic({ headline: "needs_you", top_reason: UNREAD })])
      );
      render(<CoordTopicsPage />);
      fireEvent.click(await screen.findByText("Subproject topics"));
    }

    it("names what the first subproject waits for and links to the answer", async () => {
      fetchTopic.mockResolvedValue({
        members: [
          member({ subproject_id: "s0", subproject_title: "Another" }),
          member({}),
          member({ subproject_id: "s2", state: "proposed" }),
          member({ subproject_id: "s3", headline: "done" }),
        ],
      });
      fetchSubproject.mockResolvedValue({
        verdict: {
          headline: "needs_you",
          reasons: [
            {
              kind: "source_unreadable",
              summary: "gates could not be read",
              refs: [],
              detail: null,
            },
            {
              kind: "gate_should_have_fired",
              summary: "a gate is late",
              refs: [],
              detail: null,
            },
            {
              kind: "needs_operator",
              summary: "an operator question is waiting: Make it required?",
              refs: [{ type: "question", id: "q1", label: "x" }],
              detail: null,
            },
          ],
        },
      });
      await open();
      const waits = await screen.findByTestId("coord-topic-waits");
      expect(fetchSubproject).toHaveBeenCalledTimes(1);
      expect(fetchSubproject.mock.calls[0]![0]).toBe("s1");
      expect(within(waits).getAllByRole("listitem")[0]).toHaveTextContent(
        "A question for you: Make it required?"
      );
      expect(
        within(waits).getByRole("link", { name: "Answer" })
      ).toHaveAttribute("href", "/admin/coord/questions/q1");
      expect(waits).not.toHaveTextContent("could not be read");
      expect(
        screen
          .getAllByTestId("coord-topic-stuck-link")
          .map((a) => a.getAttribute("href"))
      ).toEqual(["/admin/coord/subprojects/s1", "/admin/coord/subprojects/s0"]);
    });

    const question = {
      kind: "needs_operator",
      summary: "an operator question is waiting: Make it required?",
      refs: [{ type: "question", id: "q1", label: "x" }],
      detail: null,
    };

    it("shows the noted question at once, while coord still works out the rest", async () => {
      fetchTopic.mockResolvedValue({ members: [member({})] });
      fetchSubproject.mockReturnValue(new Promise(() => {}));
      fetchSubprojects.mockResolvedValue({
        items: [
          {
            id: "s1",
            top_reason: question,
            verdict_as_of: "2026-11-20T11:30:00Z",
          },
        ],
      });
      await open();
      const pending = await screen.findByTestId("coord-topic-waits-pending");
      await within(pending).findByText("A question for you: Make it required?");
      expect(
        within(pending).getByText("recommendation for q1")
      ).toBeInTheDocument();
      expect(
        within(pending).getByRole("link", { name: "Answer" })
      ).toHaveAttribute("href", "/admin/coord/questions/q1");
      expect(pending).toHaveTextContent("Looking for more");
      // The question stands before what the topic is about.
      expect(
        pending.compareDocumentPosition(
          screen.getByTestId("coord-topic-facts")
        ) & Node.DOCUMENT_POSITION_FOLLOWING
      ).toBeTruthy();
    });

    it("reads an open row again on Refresh", async () => {
      fetchTopic.mockResolvedValue({ members: [member({})] });
      fetchSubproject.mockResolvedValue({
        verdict: { headline: "needs_you", reasons: [question] },
      });
      await open();
      await screen.findByTestId("coord-topic-waits");
      fetchSubproject.mockResolvedValue({
        verdict: { headline: "done", reasons: [] },
      });
      fireEvent.click(screen.getByTestId("coord-topics-refresh"));
      await waitFor(() =>
        expect(screen.getByTestId("coord-topic-waits")).toHaveTextContent(
          "no longer holds this topic up"
        )
      );
      expect(fetchTopic).toHaveBeenCalledTimes(2);
    });

    it("keeps the noted question when the check fails", async () => {
      fetchTopic.mockResolvedValue({ members: [member({})] });
      fetchSubproject.mockRejectedValue(new Error("504"));
      fetchSubprojects.mockResolvedValue({
        items: [{ id: "s1", top_reason: question, verdict_as_of: null }],
      });
      await open();
      expect(
        await screen.findByTestId("coord-topic-waits-failed")
      ).toHaveTextContent("Whether there is more could not be read.");
      expect(
        screen.getByText("A question for you: Make it required?")
      ).toBeInTheDocument();
    });

    it("does not ask again for what it just read", async () => {
      fetchTopic.mockResolvedValue({ members: [member({})] });
      fetchSubproject.mockResolvedValue({
        verdict: { headline: "needs_you", reasons: [question] },
      });
      await open();
      await screen.findByTestId("coord-topic-waits");
      fireEvent.click(screen.getByText("Subproject topics"));
      fireEvent.click(screen.getByText("Subproject topics"));
      await screen.findByTestId("coord-topic-waits");
      expect(fetchSubproject).toHaveBeenCalledTimes(1);
      expect(fetchTopic).toHaveBeenCalledTimes(1);
    });

    it("passes over a subproject that moved on and asks the next", async () => {
      fetchTopic.mockResolvedValue({
        members: [
          member({ subproject_id: "s0", subproject_title: "Another" }),
          member({}),
        ],
      });
      fetchSubproject.mockImplementation(async (id: string) => ({
        verdict:
          id === "s1"
            ? {
                headline: "done",
                reasons: [
                  {
                    kind: "gate_failed",
                    summary: "an old reason",
                    refs: [],
                    detail: null,
                  },
                ],
              }
            : {
                headline: "needs_you",
                reasons: [
                  {
                    kind: "source_unreadable",
                    summary: "gates x",
                    refs: [],
                    detail: null,
                  },
                ],
              },
      }));
      await open();
      await screen.findByText(/it is now done and no longer holds/);
      await screen.findByText(/Could not find what it needs/);
      expect(fetchSubproject.mock.calls.map((c) => c[0])).toEqual(["s1", "s0"]);
      expect(screen.queryByText(/old reason/i)).not.toBeInTheDocument();
    });

    it.each([null, "unknown"])(
      "a topic that reads %s still shows a subproject that is held up",
      async (headline) => {
        fetchTopics.mockResolvedValue(
          list([topic({ headline, top_reason: null, last_rollup_as_of: null })])
        );
        fetchTopic.mockResolvedValue({
          members: [
            member({ subproject_id: "u", headline: null }),
            member({ headline: "stalled" }),
          ],
        });
        fetchSubproject.mockResolvedValue({
          verdict: {
            headline: "stalled",
            reasons: [
              {
                kind: "abandoned",
                summary: "left unfinished",
                refs: [],
                detail: null,
              },
            ],
          },
        });
        render(<CoordTopicsPage />);
        fireEvent.click(await screen.findByText("Subproject topics"));
        await screen.findByText("Left unfinished");
        expect(screen.getAllByTestId("coord-topic-stuck-link")).toHaveLength(2);
        expect(fetchSubproject).toHaveBeenCalledTimes(1);
      }
    );

    it("says when none of its subprojects is held up any more", async () => {
      fetchTopic.mockResolvedValue({ members: [member({ headline: "done" })] });
      await open();
      expect(
        await screen.findByTestId("coord-topic-none-stuck")
      ).toHaveTextContent("None of its subprojects is held up now.");
      expect(fetchSubproject).not.toHaveBeenCalled();
    });

    it("says what could not be read, and keeps the links", async () => {
      fetchTopic.mockResolvedValue({ members: [member({})] });
      fetchSubproject.mockRejectedValue(new Error("504"));
      await open();
      expect(
        await screen.findByTestId("coord-topic-waits-failed")
      ).toBeInTheDocument();
      expect(screen.getByTestId("coord-topic-stuck-link")).toBeInTheDocument();
      expect(screen.getByTestId("coord-topic-open")).toBeInTheDocument();
    });

    it("says the subprojects could not be read, never that none holds it up", async () => {
      fetchTopic.mockRejectedValue(new Error("504"));
      await open();
      expect(
        await screen.findByTestId("coord-topic-members-failed")
      ).toBeInTheDocument();
      expect(screen.queryByTestId("coord-topic-stuck")).toBeNull();
      expect(screen.getByTestId("coord-topic-open")).toBeInTheDocument();
    });
  });
});
