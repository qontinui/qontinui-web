/**
 * The answerability fixture — plan
 * `2026-09-20-what-is-the-state-of-my-projects-and-what-needs-me-is-answerable-from-one-screen`
 * Phase 5. The binary test for the human-operator metric *one-screen
 * answerability* is run by an independent session against the rendered page;
 * this file pins the fixture it runs FROM, so the test cannot drift from the
 * page it measures:
 *
 * - exactly the plan's ten questions, in order, verbatim, then the ones
 *   proposed since (marked so, and counted toward nothing until adopted);
 * - each names the door block that answers it and a page region that exists;
 * - an answer that turns on coord's `reason` lists that reason among its door
 *   fields, beside the field it qualifies;
 * - each says what counts as an answer, and admits "not measured / unknown"
 *   ONLY conditioned on that block's door state not being `read`.
 */

import { describe, expect, it } from "vitest";
import fixture from "./answerability.questions.json";

const PLAN_QUESTIONS = [
  "Does anything need me right now, and how many things?",
  "For the oldest item that needs me: what is the fork, what is recommended, what changes if I overturn it?",
  "Is any infrastructure degrading, and since when?",
  "Is that degradation being auto-remediated or waiting on someone?",
  "How much of what the fleet says it verified survived independent checking?",
  "Per repo: how much is shipped, in flight, stalled?",
  "Which named pieces of work are stalled, and for how long?",
  "What is the current initiative, when does it end, and how much in-flight work is attributed to it?",
  "Which of the above can this page NOT currently tell me, and as of when was each source last read?",
  "Is the merge train moving?",
];

/** Plan `2026-12-09-project-state-reports-the-verification-door-absent-while-it-answers`. */
const PROPOSED_QUESTIONS = [
  "How much of what shipped was independently checked at all?",
  "Is the independent checker still producing verdicts, and when did it last?",
];

/** Block → the region of `/admin/coord/home` that renders it. */
const REGION_OF_BLOCK: Record<string, string> = {
  needs_me: "coord-home.needs-you",
  degradations: "coord-home.degrading",
  correctness: "coord-home.correct",
  on_track: "coord-home.on-track",
  does_not_know: "coord-home.does-not-know",
};

interface Question {
  id: string;
  status?: "proposed";
  text: string;
  block: string;
  region: string;
  door_fields: string[];
  answer: string;
  unknown_is_an_answer_only_when: string;
}

const questions = fixture.questions as Question[];

describe("answerability.questions.json", () => {
  it("names its plan and its pass rule", () => {
    expect(fixture.schema).toBe(1);
    expect(fixture.plan).toBe(
      "2026-09-20-what-is-the-state-of-my-projects-and-what-needs-me-is-answerable-from-one-screen"
    );
    expect(fixture.pass_rule).toMatch(/10 of 10/);
    expect(fixture.pass_rule).toMatch(
      /ONLY for a question whose block's door state is genuinely not 'read'/
    );
  });

  it("carries exactly the plan's ten questions, in order, verbatim", () => {
    expect(
      questions.filter((q) => q.status === undefined).map((q) => q.text)
    ).toEqual(PLAN_QUESTIONS);
  });

  it("carries the proposed questions after them, marked proposed", () => {
    expect(
      questions.slice(PLAN_QUESTIONS.length).map((q) => [q.status, q.text])
    ).toEqual(PROPOSED_QUESTIONS.map((text) => ["proposed", text]));
    expect(questions.map((q) => q.id)).toEqual(
      questions.map((_, i) => `q${i + 1}`)
    );
    expect(fixture.pass_rule).toMatch(/proposed .* counts toward nothing/);
  });

  it.each(questions.map((q) => [q.id, q] as const))(
    "%s names a real block, its region, door fields and an answer",
    (_id, q) => {
      expect(Object.keys(REGION_OF_BLOCK)).toContain(q.block);
      expect(q.region).toBe(REGION_OF_BLOCK[q.block]);
      expect(q.door_fields.length).toBeGreaterThan(0);
      for (const f of q.door_fields) {
        expect(f.startsWith(q.block)).toBe(true);
      }
      expect(q.answer.length).toBeGreaterThan(20);
    }
  );

  // An independent session checks each answer against the door fields the
  // question names, so a field the right answer turns on must be among them.
  // q8 picks its answer by coord's `reason` (the initiative's reason,
  // no_declared_link vs work_units_could_not_read).
  const turnsOnReason = questions.filter((q) =>
    /coord's reason/.test(q.answer)
  );

  it("knows which answers turn on coord's reason", () => {
    expect(turnsOnReason.map((q) => q.id)).toEqual(["q8"]);
  });

  it.each(turnsOnReason.map((q) => [q.id, q] as const))(
    "%s lists the reason its answer turns on, beside the field it qualifies",
    (_id, q) => {
      const reasons = q.door_fields.filter((f) => f.endsWith(".reason"));
      expect(reasons.length).toBeGreaterThan(0);
      for (const r of reasons) {
        const parent = r.slice(0, -".reason".length);
        expect(
          q.door_fields.filter((f) => f !== r && f.startsWith(`${parent}.`))
        ).not.toEqual([]);
      }
    }
  );

  it("q8 names the initiative's own reason, the one the page reads", () => {
    const q8 = questions.find((q) => q.id === "q8")!;
    expect(q8.door_fields).toContain("on_track.initiative.reason");
  });

  it.each(questions.map((q) => [q.id, q] as const))(
    "%s admits 'unknown' only conditioned on its own block not being read",
    (_id, q) => {
      const cond = q.unknown_is_an_answer_only_when;
      if (q.block === "does_not_know") {
        expect(cond).toMatch(/does_not_know is absent/);
      } else if (q.id === "q8") {
        // The initiative is its own sub-read of on_track: q8 is answerable
        // from it (and only it) whatever the unit counts' state.
        expect(cond).toContain('on_track.initiative.state != "read"');
        expect(cond).toContain('on_track.initiative.alignment == "unknown"');
      } else {
        expect(cond).toContain(`${q.block}.state != "read"`);
      }
    }
  );
});
