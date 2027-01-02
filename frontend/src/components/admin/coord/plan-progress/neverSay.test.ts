/**
 * Sentences that must never come out, over every mixture of what a page can
 * have read: a start that coord did not promise, a red mark for a plan that
 * goes on or that nobody could read, "none" for something nobody read, and a
 * green mark without proof.
 */
import { describe, expect, it } from "vitest";
import type { DeliveryView } from "@/lib/api/operations/coordPlans";
import { readPlanProgress } from "./readPlanProgress";
import {
  answer,
  ask,
  daysAgo,
  gate,
  gatesOf,
  inDays,
  input,
  NOW,
  record,
  STARTS,
} from "./testData";
import {
  NOT_READ,
  read,
  READING,
  valueOf,
  type GateRow,
  type PlanProgressInput,
  type PlanRecord,
} from "./types";
import { followsSentence, followsWords } from "./waitWords";
import { HOUR } from "./words";

interface Gates {
  rows: GateRow[] | "not_read" | "reading";
  /** Does coord promise a session that can still start? */
  starts?: boolean;
  /** Can something it waits for still happen? */
  waits?: boolean;
  his?: boolean;
}

const date = (when: string, more: Partial<GateRow> = {}) =>
  gate({
    predicate: { kind: "time_elapsed", since: when, duration_secs: 0 },
    ...more,
  });

const GATES: Record<string, Gates> = {
  none: { rows: [] },
  "not read": { rows: "not_read" },
  "being read": { rows: "reading" },
  "a wait with a start": { rows: [gate(STARTS)], starts: true, waits: true },
  "a wait without a start": { rows: [gate()], waits: true },
  "a date without a start": { rows: [date(inDays(3))], waits: true },
  "a note to somebody": {
    rows: [gate({ ...STARTS, continuation_action: "notify_only" })],
    waits: true,
  },
  "a muted start": { rows: [gate({ ...STARTS, muted: true })] },
  "a wait that is dead": {
    rows: [
      gate({
        ...STARTS,
        verdict: "failed",
        verdict_reason: "PR closed without merging",
      }),
    ],
  },
  "a start that is due": {
    rows: [
      gate({
        ...STARTS,
        verdict: "cleared",
        cleared_at: new Date(NOW - HOUR / 2).toISOString(),
      }),
    ],
    starts: true,
  },
  "a start that expired": {
    rows: [
      gate({
        verdict: "cleared",
        cleared_at: daysAgo(20),
        continuation_action: "run_skill",
        continuation_will_dispatch: false,
        continuation_state: "expired",
      }),
    ],
  },
  "a question to the operator": {
    rows: [
      gate({ predicate: { kind: "question_answered", question_id: "q" } }),
    ],
    waits: true,
    his: true,
  },
};

const PROOFS: Record<string, PlanProgressInput["proof"]> = {
  "not read": NOT_READ,
  "none of four": read<DeliveryView>({
    phases_declared_indices: [1, 2, 3, 4],
    phases_delivered: [],
  }),
  "one of four": read<DeliveryView>({
    phases_declared_indices: [1, 2, 3, 4],
    phases_delivered: [1],
  }),
  all: read<DeliveryView>({
    phases_declared_indices: [1, 2, 3, 4],
    phases_delivered: [1, 2, 3, 4],
  }),
};

const pullRequest = (merged: boolean | null) =>
  read([
    {
      repo: "qontinui/qontinui-coord",
      pr_number: 4784,
      merged,
      closed_unmerged: false,
      observed: merged !== null,
    },
  ]);

const CITATIONS: Record<string, PlanProgressInput["citations"]> = {
  none: read([]),
  "not read": NOT_READ,
  landed: pullRequest(true),
  open: pullRequest(false),
  unknown: pullRequest(null),
};

const WORKING: Record<string, PlanProgressInput["workingNow"]> = {
  nobody: read([]),
  "not read": NOT_READ,
  somebody: read([
    { session_id: "s", name: "build it", reported_at: daysAgo(0) },
  ]),
};

/** Coord's whole answer, made of the same facts as the older reads. */
function wholeAnswer(
  gates: Gates,
  citations: string,
  working: string
): PlanProgressInput["answer"] {
  const rows = typeof gates.rows === "string" ? [] : gates.rows;
  const failed = { state: "could_not_read", reason: "timeout" } as const;
  const landed = { landed: "landed", open: "open" } as const;
  const state = landed[citations as keyof typeof landed] ?? null;
  return read(
    answer({
      starts:
        typeof gates.rows === "string"
          ? failed
          : {
              state: "read",
              items: !gates.starts
                ? []
                : rows.map((g) => ({
                    gate_id: g.gate_id,
                    ended_at: g.cleared_at ?? null,
                    needs_gate_ids: [],
                  })),
            },
      decisions: {
        state: "read",
        items: gates.his
          ? [ask({ kind: "question", text: "Which one?", question_id: "q" })]
          : [],
      },
      pull_requests:
        citations === "not read"
          ? failed
          : {
              state: "read",
              items:
                citations === "none"
                  ? []
                  : [
                      {
                        repo: "qontinui/qontinui-coord",
                        number: 4784,
                        title: null,
                        state,
                        landed_at: state === "landed" ? daysAgo(40) : null,
                        phases: [],
                        whole_plan: false,
                        cited: true,
                        replaced_by: null,
                      },
                    ],
            },
      working_now:
        working === "not read"
          ? failed
          : {
              state: "read",
              items:
                working === "somebody"
                  ? [
                      {
                        session_id: "s",
                        name: "build it",
                        reported_at: daysAgo(0),
                      },
                    ]
                  : [],
            },
    })
  );
}

const ANSWERS: Record<string, PlanProgressInput["answer"] | "whole"> = {
  "not served": NOT_READ,
  "being read": READING,
  whole: "whole",
  stalled: read(
    answer({
      starts: { state: "could_not_read", reason: "timeout" },
      pull_requests: { state: "could_not_read", reason: "timeout" },
      decisions: { state: "could_not_read", reason: "timeout" },
      working_now: { state: "could_not_read", reason: "timeout" },
    })
  ),
  "nobody came": read(
    answer({
      class: { state: "read", class: "in_progress", rule: "Changed lately." },
      last_change: { state: "read", at: daysAgo(2), kind: "status" },
      starts: { state: "could_not_read", reason: "timeout" },
      pull_requests: { state: "could_not_read", reason: "timeout" },
      decisions: { state: "could_not_read", reason: "timeout" },
      working_now: { state: "could_not_read", reason: "timeout" },
    })
  ),
};

const STATUSES = [
  "in_progress",
  "shipped",
  "blocked",
  "draft",
  "vetted",
  "superseded",
  "napping",
];

const DOCUMENTS = [null, "shipped", "superseded"];

interface Case {
  name: string;
  gates: Gates;
  status: string;
  document: string | null;
  proof: string;
  citations: string;
  working: string;
  state: ReturnType<typeof readPlanProgress>["state"];
  /** What the lines of its waits say of what follows, closed and opened. */
  follows: string[];
}

function unit(status: string, documentStatus: string | null): PlanRecord {
  const history = [
    {
      from_status: status === "vetted" ? "draft" : "vetted",
      to_status: status,
      transitioned_at: daysAgo(40),
      reason: null,
    },
  ];
  // The one status of a plan that nobody has begun.
  const begun = status === "vetted" ? { first_in_progress_at: null } : {};
  return record({ status, ...begun }, { history, documentStatus });
}

function everyCase(): Case[] {
  const questions = new Map([
    ["q", read({ text: "Which one?", forOperator: true, open: true })],
  ]);
  const cases: Case[] = [];
  for (const [gatesName, gates] of Object.entries(GATES))
    for (const [proof, proofPart] of Object.entries(PROOFS))
      for (const [citations, cited] of Object.entries(CITATIONS))
        for (const [working, workingNow] of Object.entries(WORKING))
          for (const [served, answerPart] of Object.entries(ANSWERS))
            for (const status of STATUSES)
              for (const document of DOCUMENTS) {
                const { rows } = gates;
                const { state, waits } = readPlanProgress(
                  input({
                    record: read(unit(status, document)),
                    proof: proofPart,
                    citations: cited,
                    gates:
                      rows === "not_read"
                        ? NOT_READ
                        : rows === "reading"
                          ? READING
                          : read(gatesOf(rows)),
                    answer:
                      answerPart === "whole"
                        ? wholeAnswer(gates, citations, working)
                        : answerPart,
                    workingNow,
                    questions,
                  })
                );
                cases.push({
                  name: [
                    status,
                    `gates: ${gatesName}`,
                    `proof: ${proof}`,
                    `pull requests: ${citations}`,
                    `working: ${working}`,
                    `text: ${document}`,
                    served,
                  ].join(", "),
                  gates,
                  status,
                  document,
                  proof,
                  citations,
                  working,
                  state,
                  follows: (valueOf(waits)?.waits ?? []).flatMap((w) => [
                    followsWords(w, valueOf(waits)?.starts ?? []),
                    followsSentence(w, valueOf(waits)?.starts ?? []),
                  ]),
                });
              }
  return cases;
}

const CASES = everyCase();

const textOf = (c: Case) => [c.state.sentence, ...c.state.detail].join(" ");

/** The mixtures that break a rule, with what the page would say. */
const broken = (breaks: (c: Case) => boolean) =>
  CASES.filter(breaks)
    .slice(0, 3)
    .map((c) => `${c.name} => [${c.state.badge}] ${textOf(c)}`);

describe("over every mixture", () => {
  it("sees every kind of state but one that has its own test", () => {
    const kinds = new Set(CASES.map((c) => c.state.kind));
    expect(CASES).toHaveLength(12 * 4 * 5 * 3 * 5 * 7 * 3);
    expect([...kinds].sort()).toEqual([
      "blocked",
      "cannot_go_on",
      "closed",
      "did_not_start",
      "in_progress",
      "marked_shipped",
      "needs_closing",
      "needs_you",
      "not_known",
      "not_started",
      "pull_request_open",
      "put_back",
      "reading",
      "says_finished",
      "shipped",
      "start_due",
      "stopped",
      "unknown_status",
      "waiting",
      "waits_then_stops",
      "working",
    ]);
  });

  it("announces a session only when coord promised one that can start", () => {
    const announces =
      /The next session|A session (?:starts|has been due|is (?:still )?set to start)|a session is (?:still )?set to start/;
    expect(
      broken((c) => announces.test(textOf(c)) && c.gates.starts !== true)
    ).toEqual([]);
    expect(CASES.some((c) => announces.test(textOf(c)))).toBe(true);
  });

  it("promises a session in the line of a wait only then as well", () => {
    const promises =
      /^then a session|^starts a session|session.* is set to start\.$/;
    const says = (c: Case) =>
      c.follows.some((w) => !w.startsWith("No ") && promises.test(w));
    expect(
      CASES.filter((c) => says(c) && c.gates.starts !== true).map((c) => [
        c.name,
        c.follows,
      ])
    ).toEqual([]);
    expect(CASES.some(says)).toBe(true);
  });

  it("is red only when the operator must act or nothing goes on", () => {
    expect(
      broken(
        (c) =>
          c.state.tone === "red" &&
          !c.gates.his &&
          (c.gates.starts === true ||
            c.gates.waits === true ||
            typeof c.gates.rows === "string" ||
            c.working !== "nobody" ||
            // A failed start is red with an open pull request too.
            (c.citations === "not read" && c.state.kind !== "did_not_start"))
      )
    ).toEqual([]);
  });

  it("does not say that nothing starts it when nobody read that", () => {
    expect(
      broken(
        (c) =>
          typeof c.gates.rows === "string" &&
          /[Nn]othing (?:else )?is set to start|no session is set|waits for nothing/.test(
            textOf(c)
          )
      )
    ).toEqual([]);
  });

  it("does not count phases that nobody read", () => {
    expect(
      broken(
        (c) =>
          c.proof === "not read" &&
          /\d of \d+ phases|(?:All \d+|None of its \d+|Both) phases/i.test(
            textOf(c)
          )
      )
    ).toEqual([]);
  });

  it("is green only with every phase confirmed and nothing left open", () => {
    expect(
      broken(
        (c) =>
          c.state.tone === "green" &&
          !(
            c.status === "shipped" &&
            c.proof === "all" &&
            (c.citations === "none" || c.citations === "landed") &&
            Array.isArray(c.gates.rows) &&
            !c.gates.starts &&
            !c.gates.waits
          )
      )
    ).toEqual([]);
  });

  it("does not turn red for a plan whose own text says it is over", () => {
    const over = (c: Case) =>
      c.status === "in_progress" && c.document !== null && !c.gates.his;
    expect(
      broken(
        (c) => over(c) && (c.state.tone === "red" || c.state.kind === "stopped")
      )
    ).toEqual([]);
    expect(
      broken(
        (c) =>
          over(c) &&
          c.gates.starts === true &&
          c.gates.waits === true &&
          c.working !== "somebody" &&
          c.state.kind !== "waiting"
      )
    ).toEqual([]);
  });

  it("writes whole sentences without a hole in them", () => {
    expect(
      broken(
        (c) =>
          c.state.detail.length > 4 ||
          [c.state.sentence, ...c.state.detail].some(
            (s) =>
              /undefined|null|NaN|\{|\}|\s{2}|\s[.,]|\.\./.test(s) ||
              !/(?:[.…”])$/.test(s)
          )
      )
    ).toEqual([]);
  });
});
