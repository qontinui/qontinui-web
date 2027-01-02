import { describe, expect, it } from "vitest";
import type { DeliveryView } from "@/lib/api/operations/coordPlans";
import { readPlanProgress } from "./readPlanProgress";
import {
  answer,
  daysAgo,
  DID_START,
  gate,
  gatesOf,
  input,
  record,
  STARTS,
} from "./testData";
import {
  NOT_READ,
  read,
  READING,
  type PlanProgressInput,
  type ServedPullRequest,
} from "./types";

const phasesOf = (more: Partial<PlanProgressInput> = {}) =>
  readPlanProgress(input(more)).phases;

/** "1 confirmed", "2 nothing_recorded", … */
const states = (more: Partial<PlanProgressInput> = {}) =>
  phasesOf(more).lines.map((l) => `${l.number} ${l.state}`);

const proof = (more: DeliveryView) =>
  read<DeliveryView>({ phases_declared_indices: [1, 2, 3, 4], ...more });

const pullRequest = (
  more: Partial<ServedPullRequest> = {}
): ServedPullRequest => ({
  repo: "qontinui/qontinui-coord",
  number: 12,
  title: "feat: the second part",
  state: "open",
  landed_at: null,
  phases: ["2"],
  whole_plan: false,
  cited: true,
  replaced_by: null,
  ...more,
});

const withPullRequests = (...items: ServedPullRequest[]) =>
  read(answer({ pull_requests: { state: "read", items } }));

describe("which phases are confirmed", () => {
  it("counts a landed pull request and a recorded proof, and nothing else", () => {
    const found = phasesOf({
      proof: proof({ phases_delivered: [1], phases_attested: [3] }),
    });
    expect(found.confirmed).toMatchObject({ declared: 4, confirmed: 2 });
    expect(found.confirmed?.left).toEqual([
      { number: "2", name: "The second part" },
      { number: "4", name: "The last part" },
    ]);
    expect(found.lines.map((l) => l.reason)).toEqual([
      "a landed pull request names it",
      null,
      "proof was recorded for it",
      null,
    ]);
  });

  it("does not take a session's word that a phase is complete", () => {
    const done = gate({ ...DID_START, phase_name: "Phase 2" });
    const found = phasesOf({ gates: read(gatesOf([done])) });
    expect(found.confirmed?.confirmed).toBe(1);
    expect(found.lines[1]).toMatchObject({
      state: "worked_on",
      reason: "a session reported it complete",
    });
  });

  it("counts all when one pull request covers the whole plan", () => {
    const found = phasesOf({ proof: proof({ phases_complete_scope: true }) });
    expect(found.confirmed).toMatchObject({ confirmed: 4, wholePlan: true });
  });

  it("does not know it when the proof was not read", () => {
    const found = phasesOf({ proof: NOT_READ });
    expect(found.confirmed).toBeNull();
    expect(found.lines.map((l) => l.state)).toEqual([
      "not_read",
      "not_read",
      "not_read",
      "not_read",
    ]);
  });
});

describe("which phases a plan names", () => {
  it("keeps lettered phases behind the numbered ones", () => {
    const unit = record({
      metadata: {
        phases: [{ index: 1, name: "Phase 1 — The first" }],
        phase_labels: [{ label: "C1", name: "Phase C1 — The cutover" }],
      },
    });
    const found = phasesOf({
      record: read(unit),
      proof: proof({
        phases_declared_indices: [1],
        phases_declared_labels: ["C1"],
        phases_attested_labels: ["C1"],
      }),
    });
    expect(found.lines.map((l) => [l.number, l.name, l.state])).toEqual([
      ["1", "The first", "nothing_recorded"],
      ["C1", "The cutover", "confirmed"],
    ]);
  });

  it("does not leave out one whose name coord never got", () => {
    const found = phasesOf({
      proof: proof({ phases_declared_indices: [1, 2, 3, 4, 5] }),
    });
    expect(found.confirmed?.declared).toBe(5);
    expect(found.lines[4]).toMatchObject({ number: "5", name: "" });
  });
});

describe("what holds up a phase that is not confirmed", () => {
  const forTwo = { phase_name: "Phase 2" };

  it("is the wait that names it", () => {
    const found = phasesOf({
      gates: read(
        gatesOf([
          gate({ ...STARTS, ...forTwo }),
          gate({
            ...forTwo,
            predicate: { kind: "repo_intake", repo: "qontinui/qontinui-web" },
          }),
        ])
      ),
    });
    expect(found.lines[1]).toMatchObject({
      state: "waiting",
      reason: "#4760 lands in qontinui-coord",
      more: 1,
    });
    expect(found.lines[2]?.state).toBe("nothing_recorded");
  });

  it("is the operator when it waits for his answer as well", () => {
    const question = gate({
      ...forTwo,
      predicate: { kind: "question_answered", question_id: "q" },
    });
    expect(
      states({
        gates: read(gatesOf([gate({ ...STARTS, ...forTwo }), question])),
        questions: new Map([
          ["q", read({ text: "Which one?", forOperator: true, open: true })],
        ]),
      })[1]
    ).toBe("2 needs_you");
  });

  it("is an open pull request that names it or the whole plan", () => {
    expect(states({ answer: withPullRequests(pullRequest()) })).toEqual([
      "1 confirmed",
      "2 in_pull_request",
      "3 nothing_recorded",
      "4 nothing_recorded",
    ]);
    expect(
      states({
        answer: withPullRequests(pullRequest({ whole_plan: true, phases: [] })),
      })
    ).toEqual([
      "1 confirmed",
      "2 in_pull_request",
      "3 in_pull_request",
      "4 in_pull_request",
    ]);
  });

  it("is not a pull request that has landed, or that only a gate names", () => {
    expect(
      states({
        answer: withPullRequests(
          pullRequest({ state: "landed", landed_at: daysAgo(3) }),
          pullRequest({ number: 13, cited: false })
        ),
      })[1]
    ).toBe("2 nothing_recorded");
  });

  it("is not a wait that can never end", () => {
    const dead = gate({
      ...STARTS,
      ...forTwo,
      verdict: "failed",
      verdict_reason: "PR closed without merging",
    });
    expect(states({ gates: read(gatesOf([dead])) })[1]).toBe(
      "2 nothing_recorded"
    );
  });

  it("is not 'nothing recorded' while a part that would name it is missing", () => {
    for (const part of [NOT_READ, READING]) {
      expect(states({ gates: part })).toEqual([
        "1 confirmed",
        "2 not_read",
        "3 not_read",
        "4 not_read",
      ]);
      expect(states({ citations: part })[1]).toBe("2 not_read");
    }
    expect(phasesOf({ gates: NOT_READ }).lines[1]?.explain).toEqual([
      "Nothing confirms this phase. Not everything about it was read.",
    ]);
  });

  it("is told of a confirmed phase as more work", () => {
    const more = gate({ ...STARTS, phase_name: "Phase 1" });
    expect(phasesOf({ gates: read(gatesOf([more])) }).lines[0]).toMatchObject({
      state: "confirmed",
      reason: "more is planned: #4760 lands in qontinui-coord",
    });
  });
});
