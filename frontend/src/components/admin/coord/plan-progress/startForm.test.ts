/** What the form opens with when a session is started from a plan's page. */

import { describe, expect, it } from "vitest";
import { readPlanProgress } from "./readPlanProgress";
import { reposNamedBy, startText } from "./startForm";
import {
  daysAgo,
  DID_START,
  gate,
  gatesOf,
  input,
  landing,
  record,
  SLUG,
} from "./testData";
import { NOT_READ, read, type PlanProgressInput } from "./types";

const AT = Date.UTC(2027, 0, 2, 11, 5);

const textFor = (
  more: Partial<PlanProgressInput> = {},
  status = "in_progress"
) => startText({ slug: SLUG, status, now: AT }, readPlanProgress(input(more)));

describe("the text of the start form", () => {
  it("names the plan, how it stands, and every phase that nothing confirms", () => {
    const text = textFor({
      gates: read(
        gatesOf([
          gate({
            ...DID_START,
            continuation_state: "work_abandoned",
            continuation_dispatched_at: daysAgo(40),
            continuation_consumed_at: daysAgo(40),
            cleared_at: daysAgo(40),
            phase_name: "Phase 3",
          }),
        ])
      ),
    });
    const [opening, names, first, known, left] = text.split("\n\n");
    expect(opening).toMatch(/^Implement this plan\. Read it/);
    expect(names).toBe(`Plan: ${SLUG}\nTitle: A plan with four phases`);
    expect(first).toMatch(/^This plan is marked in progress\. Find out first/);
    expect(known).toMatch(
      /^What was known about it on 2 January 2027 at 11:05 UTC \(times below are those of [\w/+-]+\):\nStopped\. Nothing has changed for 40 days, and nothing is set to start it\. 1 of 4 phases is confirmed\./
    );
    expect(left).toBe(
      [
        "Nothing confirms these phases. They may still be done:",
        "- Phase 2 (nothing is recorded for it): The second part",
        "- Phase 3 (worked on by a session: gave up): The third part",
        "- Phase 4 (nothing is recorded for it): The last part",
      ].join("\n")
    );
  });

  it("asks for a check, not for more work, where the plan may be finished", () => {
    const text = textFor({
      record: read(record({ status: "in_progress" })),
      proof: read({
        phases_declared_indices: [1, 2, 3, 4],
        phases_delivered: [1, 2, 3, 4],
        phases_attested: [],
      }),
    });
    expect(text).toMatch(
      /^Check whether this plan is finished\. If it is, record the proof and close it\. If something is missing, say what, and set the plan going again\.\n\nPlan: /
    );
    expect(text).not.toMatch(/Implement|marked in progress|Nothing confirms/);
  });

  it("says that a phase waits for the operator", () => {
    const text = textFor({
      gates: read(
        gatesOf([
          gate({
            phase_name: "Phase 3",
            predicate: { kind: "question_answered", question_id: "q" },
          }),
        ])
      ),
      questions: new Map([
        ["q", read({ text: "Which table?", forOperator: true, open: true })],
      ]),
    });
    expect(text).toContain("- Phase 3 (waits for the operator): The third");
  });

  it("says what is waited for", () => {
    const text = textFor({
      gates: read(gatesOf([gate({ phase_name: "Phase 2" })])),
    });
    expect(text).toContain(
      "- Phase 2 (waits for this: #4760 lands in qontinui-coord): The second part"
    );
  });

  it("lists everything it waits for, with the phases", () => {
    const text = textFor({
      gates: read(
        gatesOf([
          gate({ phase_name: "Phase 2" }),
          gate({
            gate_id: "other",
            phase_name: null,
            predicate: landing(4761),
          }),
        ])
      ),
    });
    expect(text).toContain(
      [
        "It waits until:",
        "- #4760 lands in qontinui-coord (for phase 2)",
        "- #4761 lands in qontinui-coord",
      ].join("\n")
    );
    expect(text).not.toContain("maybe more");
    expect(textFor({ gates: read(gatesOf([gate()], false)) })).toContain(
      "- and maybe more: not all of it could be read"
    );
  });

  it("does not say that a plan has no phases when they were not read", () => {
    const text = textFor(
      {
        record: read(record({ status: "blocked", metadata: {} })),
        proof: NOT_READ,
      },
      "blocked"
    );
    expect(text).toContain(
      "Which of its phases are confirmed could not be read."
    );
    expect(text).not.toMatch(/names no phases|Nothing confirms/);
  });

  it("names the first twenty phases of a very long plan, and counts the rest", () => {
    const phases = Array.from({ length: 142 }, (_, i) => ({
      index: i + 1,
      name: `Phase ${i + 1} — ${"Part ".repeat(60)}`,
    }));
    const text = textFor({
      record: read(record({ metadata: { phases } })),
      proof: read({
        phases_declared_indices: phases.map((p) => p.index),
        phases_delivered: [1],
        phases_attested: [],
      }),
    });
    const lines = text.split("\n").filter((l) => l.startsWith("- "));
    expect(lines).toHaveLength(21);
    expect(lines[19]).toMatch(
      /^- Phase 21 \(nothing is recorded for it\): Part/
    );
    expect(lines[20]).toBe("- and 121 more");
    for (const line of lines) expect(line.length).toBeLessThan(220);
  });

  it("does not repeat the name as a title", () => {
    const text = textFor({ record: read(record({ title: null })) });
    expect(text).not.toContain("Title:");
  });
});

describe("the repositories that a plan names", () => {
  it.each([
    [{ repos: ["qontinui-web", "qontinui/qontinui-coord"] }, 2],
    [{ repo: "qontinui/qontinui-coord" }, 1],
    [{ repos: ["qontinui-coord"], repo: "qontinui/qontinui-coord" }, 1],
    [{ repos: [null, "", 7], repo: 3 }, 0],
    [{ repos: "qontinui-web" }, 0],
    [null, 0],
    [undefined, 0],
  ])("are read from %j", (metadata, n) => {
    const names = reposNamedBy(metadata);
    expect(names).toHaveLength(n);
    for (const name of names) expect(name).toMatch(/^qontinui-(web|coord)$/);
  });
});
