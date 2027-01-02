import { describe, expect, it } from "vitest";
import {
  checkWasGivenUp,
  conditionOf,
  couldNotBeChecked,
  kindWords,
  planWaitCondition,
  whyItFailed,
  whyNotChecked,
  type ConditionContext,
} from "./conditionWords";
import { gate, landing, SLUG } from "./testData";
import type { GateRow, ServedPlanWait } from "./types";

const WEB = "qontinui/qontinui-web";

function words(
  predicate: Record<string, unknown>,
  context: Partial<ConditionContext> = {},
  more: Partial<GateRow> = {}
) {
  return conditionOf(gate({ predicate, ...more }), {
    slug: SLUG,
    phases: [],
    otherPlan: null,
    question: null,
    ...context,
  });
}

const other = (more: Partial<ServedPlanWait> = {}): ServedPlanWait => ({
  gate_id: "gate-of-it",
  slug: "2026-11-01-another-plan",
  title: "Plan: Another plan",
  status: "in_progress",
  class: "in_progress",
  wanted: "shipped",
  ...more,
});

describe("what a gate waits for, in words", () => {
  it.each<[string, Record<string, unknown>, string]>([
    ["a pull request", landing(4760), "#4760 lands in qontinui-coord"],
    [
      "room in a repository",
      { kind: "repo_intake", repo: WEB },
      "qontinui-web has room for new work",
    ],
    [
      "a change",
      { kind: "content_matches", repo: WEB, path: "a/b.ts", pattern: "x" },
      "A change arrives in qontinui-web",
    ],
    [
      "a new file",
      { kind: "file_exists", repo: WEB, path: "a/b.ts" },
      "A new file arrives in qontinui-web",
    ],
    [
      "a version",
      { kind: "ref_exists", repo: WEB, ref_name: "refs/tags/v1.2.0" },
      "Version v1.2.0 of qontinui-web is published",
    ],
    [
      "a branch",
      { kind: "ref_exists", repo: WEB, ref_name: "refs/heads/more" },
      "A branch arrives in qontinui-web",
    ],
    [
      "tests of a pull request",
      { kind: "pr_ci_green", repo: WEB, pr_number: 12 },
      "The tests of #12 in qontinui-web pass",
    ],
    [
      "tests of a version",
      { kind: "ci_green", repo: WEB, head_sha: "4608d187eaaaa" },
      "The tests of version 4608d18 in qontinui-web pass",
    ],
    [
      "the first test result",
      { kind: "pr_head_first_verdict", repo: WEB, pr_number: 12 },
      "The first test result of #12 in qontinui-web is there",
    ],
    [
      "a running version",
      { kind: "deploy_healthy", service: "coord", expected_rev: "4608d187e" },
      "The new version of coord runs",
    ],
    [
      "a commit on the main branch, which says nothing about what runs",
      { kind: "commit_live", repo: WEB, commit_sha: "4608d187e" },
      "A change reaches the main branch of qontinui-web",
    ],
    [
      "a commit on another branch",
      {
        kind: "commit_live",
        repo: WEB,
        commit_sha: "4608d187e",
        on_ref: "refs/heads/next",
      },
      "A change reaches the branch next of qontinui-web",
    ],
    [
      "a count that must fall",
      { kind: "sql_count", query_id: "stale_rows", op: "lte", n: 0 },
      "A count in the database falls to 0",
    ],
    [
      "a count that must rise",
      { kind: "sql_count", query_id: "rows", op: "gte", n: 5 },
      "A count in the database reaches 5",
    ],
    [
      "a running version on a computer",
      {
        kind: "runner_served_sha",
        repo: WEB,
        device_id: "d",
        expected_sha: "a",
      },
      "The new version of qontinui-web runs on the computer that needs it",
    ],
    [
      "another session",
      { kind: "claim_terminal", resource_key: "repo:x" },
      "Another session finishes its work",
    ],
    [
      "the session of this plan",
      { kind: "claim_terminal", resource_key: `plan:${SLUG}:phase:2` },
      "The session that works on this plan stops",
    ],
    [
      "a column",
      { kind: "schema_object_exists", object: "gates", column: "muted" },
      "The database has the column muted in gates",
    ],
    [
      "a table",
      { kind: "schema_object_exists", object: "gates" },
      "The database has gates",
    ],
    [
      "the newest form of the database",
      { kind: "migration_at_head", schema: "coord" },
      "The database has its newest form",
    ],
    [
      "a measured value",
      { kind: "metric_threshold", metric: "m", op: ">", value: 1 },
      "A measured value reaches its mark",
    ],
    [
      "room on a computer",
      { kind: "allocation_available", repo: WEB },
      "A computer has room for work on qontinui-web",
    ],
    [
      "an unknown kind",
      { kind: "moon_phase" },
      "A condition is met that this page cannot put into words",
    ],
    [
      "no kind at all",
      {},
      "A condition is met that this page cannot put into words",
    ],
  ])("%s", (_name, predicate, line) => {
    expect(words(predicate).line).toBe(line);
  });

  it("names the phases a change is for", () => {
    const predicate = { kind: "content_matches", repo: WEB, path: "a/b.ts" };
    expect(words(predicate, { phases: ["15"] }).line).toBe(
      "A change for phase 15 arrives in qontinui-web"
    );
    expect(words(predicate, { phases: ["10", "11"] }).line).toBe(
      "A change for phases 10 and 11 arrives in qontinui-web"
    );
  });

  it("names the day of a date, and knows when it is due", () => {
    const since = new Date(2027, 0, 2, 3, 7).toISOString();
    const date = words({ kind: "time_elapsed", since, duration_secs: 86400 });
    expect(date.line).toBe("3 January 2027, 03:07");
    expect(date.dueAt).toBe(new Date(2027, 0, 3, 3, 7).getTime());
  });

  it("does not call the year 9999 a date", () => {
    const date = words({
      kind: "time_elapsed",
      since: "9999-12-31T00:00:00Z",
      since_gate: "g",
      duration_secs: 3 * 86400,
    });
    expect(date.line).toBe("3 days after another wait ends");
    expect(date.dueAt).toBeNull();
  });

  it("says what an unknown kind is called only in the opened line", () => {
    expect(words({ kind: "moon_phase" }).explain).toEqual([
      "Coord calls it “moon phase”.",
    ]);
  });
});

describe("a pull request that was closed", () => {
  const closed = (reason: string) =>
    words(landing(4760), {}, { verdict_reason: reason });

  it("waits for the one that replaced it", () => {
    const wait = closed(
      "PR closed without merging; declared successor qontinui/qontinui-coord#4790 (open)"
    );
    expect(wait.line).toBe("#4790 lands in qontinui-coord");
    expect(wait.explain).toEqual([
      "It replaced #4760, which was closed without landing.",
    ]);
    expect(wait.impossible).toBeNull();
  });

  it("waits once for one that the text names twice", () => {
    const wait = closed(
      "PR closed without merging; declared successor qontinui/qontinui-coord#4790 (open); declared successor qontinui/qontinui-coord#4790 (open)"
    );
    expect(wait.line).toBe("#4790 lands in qontinui-coord");
  });

  it("is known by every wording that coord has for it", () => {
    for (const reason of [
      "pr x closed unmerged",
      "PR closed without merging",
      "the PR was closed without landing before head a1b2 reported a CI verdict",
    ])
      expect(closed(reason).explain).toEqual([
        "#4760 was closed without landing. Coord looks for the one that replaces it.",
      ]);
  });

  it("is no dead wait while coord keeps the gate open", () => {
    const wait = closed("PR closed without merging");
    expect(wait.impossible).toBeNull();
    expect(wait.explain).toEqual([
      "#4760 was closed without landing. Coord looks for the one that replaces it.",
    ]);
  });

  it("names the one that replaced it also when that has landed", () => {
    const wait = closed(
      "pr qontinui/qontinui-coord#4760 closed unmerged; declared successor qontinui/qontinui-coord#4790 landed; coord moves this gate onto it on the next tick"
    );
    expect(wait.line).toBe("Coord notices that #4790 landed in qontinui-coord");
    expect(wait.pullRequests).toEqual([
      { repo: "qontinui/qontinui-coord", number: 4790 },
    ]);
  });

  it.each([
    "pr a/b#1 closed unmerged, but the declared-successor probe could not be trusted (timeout)",
    "pr a/b#1 closed unmerged, but the land of declared successor a/b#2 could not be read (x) — deferring rather than failing (fail-safe)",
  ])("was not checked when coord says so: %s", (verdict_reason) => {
    expect(couldNotBeChecked({ verdict_reason })).toBe(true);
  });
});

describe("a repository that takes no new work", () => {
  it("says how long its backlog is", () => {
    expect(
      words(
        { kind: "repo_intake", repo: WEB },
        {},
        {
          verdict_reason:
            "repo_backlog 3.0d (36 open / 11.86 per day, max 2.0)",
        }
      ).explain
    ).toEqual([
      "36 pull requests are open there. At 11.86 a day that is 3.0 days of work.",
      "New work may start at 2.0 days or less.",
    ]);
  });
});

describe("another plan", () => {
  const unit = { kind: "unit_status", work_unit_id: "u", status: "shipped" };

  it("has its title once coord served it", () => {
    expect(words(unit).line).toBe("Another plan ships");
    expect(words(unit, { otherPlan: other() }).line).toBe(
      "“Another plan” ships"
    );
    expect(words(unit, { otherPlan: other({ wanted: "vetted" }) }).line).toBe(
      "“Another plan” is checked and ready to build"
    );
  });

  it("says when that plan has stopped as well", () => {
    expect(
      words(unit, { otherPlan: other({ class: "stalled" }) }).explain
    ).toEqual([
      "That plan has stopped as well, so nothing moves it at the moment.",
    ]);
  });

  it("can never ship once it was given up", () => {
    expect(
      words(unit, { otherPlan: other({ status: "superseded" }) }).impossible
    ).toBe("another plan replaced it");
    expect(
      words(unit, {
        otherPlan: other({ status: "superseded", wanted: "superseded" }),
      }).impossible
    ).toBeNull();
  });

  it("says that a plan is gone", () => {
    const gone = words(unit, {
      otherPlan: other({ slug: null, title: null, status: null }),
    });
    expect(gone.line).toBe("Another plan ships");
    expect(gone.explain).toEqual([
      "That plan is gone, or it belongs to another project.",
    ]);
  });
});

describe("a question and an approval", () => {
  it("says who answers", () => {
    const predicate = { kind: "question_answered", question_id: "q" };
    const text = "Which table may go?";
    expect(words(predicate).line).toBe("A question gets its answer");
    const line = (forOperator: boolean, open = true) =>
      words(predicate, { question: { text, forOperator, open } }).line;
    expect(line(true)).toBe("You answer “Which table may go?”");
    expect(line(false)).toBe("An agent answers “Which table may go?”");
    expect(line(true, false)).toBe(
      "Coord notices that the question “Which table may go?” was answered"
    );
  });

  it("says who approves", () => {
    const predicate = { kind: "operator_approval", prompt: "Delete it?" };
    expect(words(predicate).line).toBe("An agent approves “Delete it?”");
    expect(words(predicate, {}, { clearance_audience: "operator" }).line).toBe(
      "You approve “Delete it?”"
    );
  });
});

describe("waiting for the same thing", () => {
  const key = (predicate: Record<string, unknown>) => words(predicate).key;

  it("is seen in two gates of the same pull request", () => {
    expect(key(landing(4760))).toBe(
      key(landing(4760, "Qontinui/Qontinui-Coord"))
    );
    expect(key(landing(4760))).not.toBe(key(landing(4761)));
  });

  it("is not assumed of two gates whose lines read the same", () => {
    const change = (path: string) =>
      words({ kind: "content_matches", repo: WEB, path });
    expect(change("a/b.ts").line).toBe(change("a/c.ts").line);
    expect(change("a/b.ts").key).not.toBe(change("a/c.ts").key);
    expect(change("a/b.ts").apart).toBe("b.ts");
  });
});

describe("a gate of which only the kind is known", () => {
  it.each([
    ["pr_merged", "Pull request", "A pull request lands"],
    ["time_elapsed", "Date", "A date comes"],
    ["operator_approval", "Approval", "Somebody approves something"],
    ["repo_intake", "Repository", "A repository has room for new work"],
    // A name that every object has must not find a word.
    [
      "constructor",
      "Other",
      "A condition is met that this page cannot put into words",
    ],
  ])("%s", (kind, label, line) => {
    expect(kindWords(kind)).toEqual({ label, line });
  });
});

describe("the last check of a gate", () => {
  const because = (verdict_reason: string, more: Partial<GateRow> = {}) =>
    gate({ verdict_reason, ...more });

  it.each([
    [
      "cannot evaluate: GitHub secondary rate limit",
      "GitHub did not allow more requests",
    ],
    ["cannot evaluate: pool acquire timed out", "coord was too busy"],
    ["claim liveness unknown (redis)", "the check failed"],
    ["/metrics assemble exceeded 5s", "the check failed"],
    ["probe could not be trusted", "the check failed"],
    ["repo_intake UNKNOWN (no rows)", "the check failed"],
    ["indeterminate (no answer)", "the check failed"],
  ])("that could not run: %s", (reason, why) => {
    expect(couldNotBeChecked(because(reason))).toBe(true);
    expect(whyNotChecked(because(reason))).toBe(
      `Last time this could not be checked: ${why}. This says nothing about the work.`
    );
  });

  it.each([
    "PR not merged yet",
    "repo_backlog 3.0d (36 open / 11.86 per day, max 2.0)",
    "the gate cannot evaluate: this is in the middle of a text",
  ])("that did run: %s", (reason) => {
    expect(couldNotBeChecked(because(reason))).toBe(false);
  });

  it("knows when coord gave up checking", () => {
    const g = because("unevaluable for 200 consecutive evaluations");
    expect(checkWasGivenUp(g)).toBe(true);
    expect(whyItFailed(g)).toBe("coord stopped checking it");
  });

  it.each([
    [
      "pr qontinui/qontinui-coord#12 closed unmerged — gate can never clear",
      "it was closed without landing",
    ],
    ["CI check failed: build", "they failed"],
    ["expired unmet at 2026-12-01", "that did not happen in time"],
    ["target gate 1 (tenant 2) is failed", "that wait can no longer end"],
    [
      "target gate 1 was withdrawn by its registrant",
      "that wait can no longer end",
    ],
    [
      "not_met attested by device 3",
      "somebody recorded that it can no longer happen",
    ],
    ["claim stolen", "that did not happen"],
  ])("failed because of %s", (reason, words) => {
    expect(whyItFailed(because(reason))).toBe(words);
  });

  it("calls an approval that failed refused", () => {
    expect(
      whyItFailed(
        because("rejected", { predicate: { kind: "operator_approval" } })
      )
    ).toBe("it was refused");
  });
});

describe("what the words must not claim", () => {
  const words = (more: Parameters<typeof gate>[0]) =>
    conditionOf(gate(more), {
      slug: "a",
      phases: [],
      otherPlan: null,
      question: null,
    }).line;

  it("names the repository of each pull request where they differ", () => {
    expect(
      words({
        verdict_reason:
          "closed unmerged; declared successor qontinui/qontinui-web#5 (open); declared successor qontinui/qontinui-coord#7 (open)",
      })
    ).toBe("#5 in qontinui-web and #7 in qontinui-coord land");
  });

  it("names no version where coord names none", () => {
    expect(
      words({ predicate: { kind: "ci_green", repo: "qontinui/qontinui-web" } })
    ).toBe("The tests of a version in qontinui-web pass");
  });

  it("does not say that a question which was called off was answered", () => {
    const line = (withdrawn: boolean) =>
      conditionOf(
        gate({ predicate: { kind: "question_answered", question_id: "q" } }),
        {
          slug: "a",
          phases: [],
          otherPlan: null,
          question: {
            text: "Which one?",
            forOperator: true,
            open: false,
            withdrawn,
          },
        }
      ).line;
    expect(line(true)).toBe(
      "Coord notices that the question “Which one?” was called off"
    );
    expect(line(false)).toBe(
      "Coord notices that the question “Which one?” was answered"
    );
  });

  it("does not say that what nobody can check did not happen", () => {
    expect(whyItFailed(gate({ verdict: "misconfigured" }))).toBe(
      "coord cannot check it"
    );
  });

  it.each([
    ["superseded", "another plan replaced it"],
    ["abandoned", "it was given up"],
    ["cancelled", "it was given up"],
    ["withdrawn", "it was given up"],
    ["in_progress", null],
  ])("says of a plan that is %s whether it can still ship", (status, why) => {
    const other = {
      slug: "b",
      title: "B",
      status,
      class: null,
      wanted: "shipped",
      gate_id: null,
    } as const;
    expect(planWaitCondition(other, "b", null).impossible).toBe(why);
  });
});
