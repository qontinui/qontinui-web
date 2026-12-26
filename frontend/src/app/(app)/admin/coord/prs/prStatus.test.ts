/**
 * R3's audit for the `/admin/coord/prs` blocking-reason palette, plus the
 * judgements `paletteDisagreements` cannot make (style guide §4.2 clause 4).
 *
 * Two judgements are pinned here because both were WRONG in the inline
 * `MERGE_STATUS_TONE` map this replaces, and both are invisible to the palette
 * audit — it proves the hue matches the DECLARED attention, never that the
 * declared attention was right:
 *
 * 1. **Alignment with `prPipeline`.** `/fleet` and `/prs` are two vocabularies
 *    over one domain. Where they name the same condition they must give the
 *    same answer, so the counterpart readings are asserted against
 *    `ATTENTION_BY_KIND` itself rather than copied into a comment.
 * 2. **`unknown` is the ignorance floor.** It was muted (calm), which asserts
 *    "nothing is wrong here" about the one row where that is exactly what we
 *    do not know.
 */

import { describe, expect, it } from "vitest";
import { paletteDisagreements } from "@/components/console/attention";
import { ATTENTION_BY_KIND } from "@/components/operations/prPipeline";
import {
  AUTHOR_RED,
  UNKNOWN_AMBER,
  WAITING_AMBER,
} from "@/components/console/statusRow";
import type { PrMergeStatus } from "@/services/admin-dev-service";
import {
  ATTENTION_BY_KIND as PIPELINE_ATTENTION,
  buildPipelineRows,
} from "@/components/operations/prPipeline";
import type {
  PrFreshen,
  PrRow as PipelinePr,
} from "@/components/operations/mergeTypes";
import {
  BEHIND_FRESHEN_ATTENTION_BY_KIND,
  PR_ATTENTION_BY_MERGE_STATUS,
} from "@/components/operations/prMergeStatus";
import {
  BEHIND_FRESHEN_AUTHOR_GLYPH_KINDS,
  BEHIND_FRESHEN_CLASS,
  derivePrStatus,
  derivePrsHealthCounts,
  mergeStatusLabel,
  prsHealthHeadline,
  prsHealthLevel,
  PR_AUTHOR_GLYPH_STATUSES,
  PR_MERGE_STATUS_CLASS,
  PR_STATUS_PALETTE,
} from "./prStatus";

const ALL = Object.keys(PR_ATTENTION_BY_MERGE_STATUS) as PrMergeStatus[];

describe("PR blocking-reason palette", () => {
  it("agrees with the attention table — red iff author, amber iff waiting", () => {
    expect(
      paletteDisagreements(PR_ATTENTION_BY_MERGE_STATUS, {
        badgeClass: PR_MERGE_STATUS_CLASS,
        authorGlyphKinds: PR_AUTHOR_GLYPH_STATUSES,
      })
    ).toEqual([]);
  });

  it("is total over coord's merge_status union in both directions", () => {
    for (const k of ALL) expect(PR_MERGE_STATUS_CLASS[k]).toBeTruthy();
    expect(Object.keys(PR_MERGE_STATUS_CLASS).sort()).toEqual([...ALL].sort());
  });

  it("carries the ✓ only on the one finished state", () => {
    expect([...(PR_STATUS_PALETTE.doneGlyphKinds ?? [])]).toEqual(["ready"]);
  });
});

describe("alignment with prPipeline — same condition, same reading", () => {
  // `/fleet` and `/prs` name the same domain in two vocabularies. A row that
  // disagrees is a row where an operator gets two different answers about
  // whose move it is, depending which tab they opened.
  const COUNTERPART: ReadonlyArray<
    [PrMergeStatus, keyof typeof ATTENTION_BY_KIND]
  > = [
    ["ready", "ready"],
    ["queued", "queued"],
    ["ci-pending", "checks-pending"],
    ["draft", "draft"],
    ["behind-base", "needs-rebase"],
    ["conflicts", "conflict"],
    ["ci-failed", "checks-failing"],
    ["review-required", "requirements"],
    ["blast-radius-block", "requirements"],
    ["repo-unreachable", "not-mergeable"],
    ["ready-but-unlanded", "conflict-stranded"],
    ["landed-open", "merged"],
  ];

  for (const [mergeStatus, kind] of COUNTERPART) {
    it(`${mergeStatus} reads the same as prPipeline's ${kind}`, () => {
      expect(PR_ATTENTION_BY_MERGE_STATUS[mergeStatus]).toBe(
        ATTENTION_BY_KIND[kind]
      );
    });
  }

  it("keeps the three cases the ORIGINAL colour bug got wrong", () => {
    // The style guide's opening incident, in this vocabulary.
    expect(PR_ATTENTION_BY_MERGE_STATUS["ci-pending"]).toBe("none");
    expect(/\bbg-red-/.test(PR_MERGE_STATUS_CLASS["ci-pending"])).toBe(false);
    expect(PR_ATTENTION_BY_MERGE_STATUS["ci-failed"]).toBe("author");
    expect(/\bbg-red-/.test(PR_MERGE_STATUS_CLASS["ci-failed"])).toBe(true);
  });
});

describe("the readings the palette audit cannot make", () => {
  it("floors `unknown` at amber, never calm", () => {
    // It was muted before this module existed. Calm on an unknown row asserts
    // "nothing is wrong here", which is precisely what we do not know.
    expect(PR_ATTENTION_BY_MERGE_STATUS.unknown).toBe("waiting");
    expect(PR_MERGE_STATUS_CLASS.unknown).toBe(UNKNOWN_AMBER);
  });

  it("keeps amber ONLY where something else clears the row, or we cannot tell", () => {
    // Every amber row is one of two things and nothing else. Either the
    // clearer is NAMEABLE — a dispatched specialist review returns a verdict —
    // or the row sits at the IGNORANCE FLOOR, where we cannot say whose move
    // it is (or whether coord will act) and calm would assert nothing is
    // wrong. `behind-base` and `ci-failed-stale-base` are on the floor: coord's
    // freshen MAY bring them current, but whether it will is not served yet
    // (plan
    // `2026-10-27-behind-main-no-action-needed-is-promised-without-reading-whether-coord-will-act`). `unknown` and `predicate-blocked` are the floor:
    // coord's residue token spans members with opposite readings (`main-red`
    // and `has-cross-repo-dependency` self-clear; `has-blocking-label` needs a
    // human, `dry-run-mode` is operator config), so neither red nor the
    // self-clearing promise is honest about it. `ci-failed-infra-kill` has no
    // clearer at all (no auto re-run yet) and so sits at the floor with
    // `terminal-proposal-held`.
    const amber = ALL.filter(
      (k) => PR_ATTENTION_BY_MERGE_STATUS[k] === "waiting"
    ).sort();
    expect(amber).toEqual(
      [
        "awaiting-specialist-review",
        "behind-base",
        "ci-failed-infra-kill",
        "ci-failed-stale-base",
        "predicate-blocked",
        "terminal-proposal-held",
        "unknown",
      ].sort()
    );
    // Only the nameable clearer draws the self-clearing amber; the two
    // freshen-dependent tokens draw the floor.
    expect(PR_MERGE_STATUS_CLASS["awaiting-specialist-review"]).toBe(
      WAITING_AMBER
    );
    expect(PR_MERGE_STATUS_CLASS["behind-base"]).toBe(UNKNOWN_AMBER);
    expect(PR_MERGE_STATUS_CLASS["ci-failed-stale-base"]).toBe(UNKNOWN_AMBER);
  });

  it("floors `predicate-blocked` at the ignorance floor, with unknown", () => {
    // It is a real block (never calm) whose members disagree about whose move
    // it is (never red, never the self-clearing amber). What separates it from
    // `unknown` is that coord DID diagnose it and names the specific code in
    // `blocking_summary` — which `derivePrStatus` surfaces as the row reason.
    expect(PR_ATTENTION_BY_MERGE_STATUS["predicate-blocked"]).toBe("waiting");
    expect(PR_MERGE_STATUS_CLASS["predicate-blocked"]).toBe(UNKNOWN_AMBER);
    expect(PR_AUTHOR_GLYPH_STATUSES.has("predicate-blocked")).toBe(false);
    expect(mergeStatusLabel("predicate-blocked")).toBe("Held by a merge rule");
    expect(
      derivePrStatus({
        merge_status: "predicate-blocked",
        blocking_summary: "has-cross-repo-dependency",
      })
    ).toMatchObject({
      kind: "predicate-blocked",
      attention: "waiting",
      reason: "has-cross-repo-dependency",
    });
  });

  it("floors `terminal-proposal-held` with predicate-blocked, never author red", () => {
    // The HELD half split out of `ready-but-unlanded`. That token is `author`
    // red; this one must not be, because its members' moves are mixed —
    // linearize / close / push are the author's, a hardcap
    // cancel-unblock is the operator's. coord names the move in
    // `blocking_summary`, which surfaces as the row reason.
    expect(PR_ATTENTION_BY_MERGE_STATUS["ready-but-unlanded"]).toBe("author");
    expect(PR_ATTENTION_BY_MERGE_STATUS["terminal-proposal-held"]).toBe(
      "waiting"
    );
    expect(PR_MERGE_STATUS_CLASS["terminal-proposal-held"]).toBe(UNKNOWN_AMBER);
    expect(PR_AUTHOR_GLYPH_STATUSES.has("terminal-proposal-held")).toBe(false);
    expect(mergeStatusLabel("terminal-proposal-held")).toBe(
      "terminal proposal held"
    );
    expect(
      derivePrStatus({
        merge_status: "terminal-proposal-held",
        blocking_summary: "already landed — close the PR",
      })
    ).toMatchObject({
      kind: "terminal-proposal-held",
      attention: "waiting",
      reason: "already landed — close the PR",
    });
  });

  it("paints `dependency-upstream-closed` author red, out of the predicate-blocked floor", () => {
    // coord's dead-edge token (qontinui-coord#2819): the dep label names an
    // upstream PR that is CLOSED and did not land. Its generic sibling
    // `has-cross-repo-dependency` stays in `predicate-blocked`, where it
    // self-clears; this one never does — coord classifies it `AuthorActs` —
    // so the self-clearing amber would be exactly the reassurance the token
    // was split out to retract. Without a row here it would also fall to
    // `unknown`, i.e. the ignorance floor, for a state coord fully diagnosed.
    expect(PR_ATTENTION_BY_MERGE_STATUS["dependency-upstream-closed"]).toBe(
      "author"
    );
    expect(PR_MERGE_STATUS_CLASS["dependency-upstream-closed"]).toBe(
      AUTHOR_RED
    );
    expect(PR_AUTHOR_GLYPH_STATUSES.has("dependency-upstream-closed")).toBe(
      true
    );
    expect(mergeStatusLabel("dependency-upstream-closed")).toBe(
      "dependency upstream closed"
    );
    expect(
      derivePrStatus({
        merge_status: "dependency-upstream-closed",
        blocking_summary: "upstream qontinui-coord#1664 is closed",
      })
    ).toMatchObject({
      kind: "dependency-upstream-closed",
      attention: "author",
      reason: "upstream qontinui-coord#1664 is closed",
    });
  });

  describe("the CI-red tokens that are NOT the author's", () => {
    // coord splits two reds out of `ci-failed` precisely because `ci-failed`
    // reads "needs its author": `ci-failed-stale-base` (the red may be main's;
    // coord's freshen MAY clear it, whether it will is UNKNOWN) and `ci-failed-infra-kill` (every
    // failing check run was a self-hosted runner kill with zero failed steps;
    // the remedy is a re-run once the runner is healthy — qontinui-coord#2723).
    // Unmapped, each fell to `unknown`: the ignorance floor for states coord
    // fully diagnosed. Mapped as `author`, each would re-tell the very story
    // coord split it out to retract.
    const CASES = [
      [
        "ci-failed-stale-base",
        "ci failed stale base",
        "base is stale",
        UNKNOWN_AMBER,
      ],
      [
        "ci-failed-infra-kill",
        "ci failed infra kill",
        "runner killed",
        UNKNOWN_AMBER,
      ],
    ] as const;

    for (const [token, label, summary, palette] of CASES) {
      it(`does not attribute \`${token}\` to the author`, () => {
        expect(PR_ATTENTION_BY_MERGE_STATUS[token]).toBe("waiting");
        expect(PR_AUTHOR_GLYPH_STATUSES.has(token)).toBe(false);
        expect(PR_MERGE_STATUS_CLASS[token]).not.toBe(AUTHOR_RED);
        expect(/\bbg-red-/.test(PR_MERGE_STATUS_CLASS[token])).toBe(false);
      });

      it(`renders \`${token}\` as itself, not the unknown fallback`, () => {
        // The row's kind is the token, never `unknown`.
        expect(PR_MERGE_STATUS_CLASS[token]).toBe(palette);
        expect(mergeStatusLabel(token)).toBe(label);
        expect(
          derivePrStatus({ merge_status: token, blocking_summary: summary })
        ).toEqual({
          kind: token,
          label,
          // A promise token's reason says whether coord will act; coord's
          // summary stays in the row's title.
          reason:
            token === "ci-failed-stale-base"
              ? "CI red on a stale base — main moved past it; whether coord will freshen it is UNKNOWN"
              : summary,
          attention: "waiting",
        });
      });
    }

    it("gives the stale-base red the self-clearing amber, and the infra kill the floor", () => {
      // coord's freshen MAY clear a stale-base red; nothing clears an
      // infra kill yet (no auto re-run), so the self-clearing amber would lie
      // — the `terminal-proposal-held` precedent. The train-activity tab
      // grades the same infra kill `blocking` (its "operator action needed"),
      // asserted in `trainActivity.test.ts`; the difference is documented at
      // the palette row.
      expect(PR_MERGE_STATUS_CLASS["ci-failed-stale-base"]).toBe(
        PR_MERGE_STATUS_CLASS["behind-base"]
      );
      expect(PR_MERGE_STATUS_CLASS["ci-failed-infra-kill"]).toBe(
        PR_MERGE_STATUS_CLASS["terminal-proposal-held"]
      );
      expect(PR_ATTENTION_BY_MERGE_STATUS["ci-failed-infra-kill"]).toBe(
        PR_ATTENTION_BY_MERGE_STATUS["terminal-proposal-held"]
      );
    });
  });

  it("grades required-checks-missing with ci-failed, not with behind-base", () => {
    // It reached `PrMergeStatus` after this module was written, so nothing but
    // this test pins WHICH sibling it copied. coord maps the code to the `ci`
    // dimension (`merge_verdict.rs`) and `trainActivity` grades it `blocking`
    // with `ci-failed` — not `behind-base` — named as its sibling. Amber would
    // promise a clearer that does not exist: coord reconciles
    // `required_checks_satisfied` at hydration, so a surviving `false` is a
    // genuine unmet requirement.
    expect(PR_ATTENTION_BY_MERGE_STATUS["required-checks-missing"]).toBe(
      "author"
    );
    expect(PR_ATTENTION_BY_MERGE_STATUS["required-checks-missing"]).toBe(
      PR_ATTENTION_BY_MERGE_STATUS["ci-failed"]
    );
    expect(PR_MERGE_STATUS_CLASS["required-checks-missing"]).toBe(
      PR_MERGE_STATUS_CLASS["ci-failed"]
    );
    expect(
      /bg-amber-/.test(PR_MERGE_STATUS_CLASS["required-checks-missing"])
    ).toBe(false);
    expect(PR_AUTHOR_GLYPH_STATUSES.has("required-checks-missing")).toBe(true);
    // And the badge text stays human, not the raw enum.
    expect(mergeStatusLabel("required-checks-missing")).toBe(
      "required checks missing"
    );
  });

  it("promotes review-required and blast-radius-block to author-action", () => {
    // Both were amber. Neither has a clearer: nothing dispatches a reviewer
    // and nothing times out a blast-radius park.
    for (const k of ["review-required", "blast-radius-block"] as const) {
      expect(PR_ATTENTION_BY_MERGE_STATUS[k]).toBe("author");
      expect(/\bbg-amber-/.test(PR_MERGE_STATUS_CLASS[k])).toBe(false);
      expect(PR_AUTHOR_GLYPH_STATUSES.has(k)).toBe(true);
    }
  });
});

describe("derivePrStatus", () => {
  it("carries coord's blocking_summary as the row's reason", () => {
    const s = derivePrStatus({
      merge_status: "ci-failed",
      blocking_summary: "security check failed on 3 files",
    });
    expect(s.kind).toBe("ci-failed");
    expect(s.attention).toBe("author");
    expect(s.reason).toBe("security check failed on 3 files");
    expect(s.label).toBe("ci failed");
  });

  it("leaves the reason absent rather than inventing one", () => {
    expect(derivePrStatus({ merge_status: "ready" }).reason).toBeUndefined();
    expect(
      derivePrStatus({ merge_status: "ready", blocking_summary: "" }).reason
    ).toBeUndefined();
  });

  it("floors a merge_status this build has never seen at `unknown`", () => {
    const s = derivePrStatus({ merge_status: "some-new-coord-state" });
    expect(s.kind).toBe("unknown");
    expect(s.attention).toBe("waiting");
    // …but still prints coord's own word, never the bucket's.
    expect(s.label).toBe("some new coord state");
  });

  it("mergeStatusLabel never leaks a raw kebab enum", () => {
    expect(mergeStatusLabel("ready-but-unlanded")).toBe("ready but unlanded");
    expect(mergeStatusLabel("terminal-proposal-held")).toBe(
      "terminal proposal held"
    );
  });
});

// Plan `2026-10-27-behind-main-no-action-needed-is-promised-without-reading-whether-coord-will-act`,
// D2: this page and the pipeline render one mapping, so they cannot disagree.
describe("the freshen reading on the two promise tokens", () => {
  const TOKENS = ["behind-base", "ci-failed-stale-base"] as const;
  const STATES = [
    ["eligible", "behind-freshening", "waiting"],
    ["in_progress", "behind-freshening", "waiting"],
    ["exhausted", "behind-freshen-refused", "author"],
    ["ineligible", "behind-freshen-refused", "author"],
    ["suppressed", "behind-freshen-refused", "author"],
    ["disabled", "behind-freshen-refused", "author"],
  ] as const;
  const block = (state: PrFreshen["state"]): PrFreshen => ({
    state,
    attempts: 2,
    max_attempts: 6,
    last_attempt_at: null,
    skip: state === "ineligible" ? "ineligible:distance_arm_not_shipped" : null,
    reason: "coord's clause",
  });

  describe.each(TOKENS)("%s", (token) => {
    it.each(STATES)("%s → %s, %s", (state, kind, attention) => {
      const status = derivePrStatus({
        merge_status: token,
        base_branch: "main",
        blocking_summary: "branch is behind base — needs an update/rebase",
        freshen: block(state),
      });
      expect(status.kind).toBe(kind);
      expect(status.attention).toBe(attention);
      expect(BEHIND_FRESHEN_ATTENTION_BY_KIND[kind]).toBe(attention);
      expect(status.reason).not.toMatch(/no action needed|auto-rebase/i);
    });

    it("unknown → the token's own floor, not a promise", () => {
      const status = derivePrStatus({
        merge_status: token,
        base_branch: "main",
        freshen: block("unknown"),
      });
      expect(status.kind).toBe(token);
      expect(status.attention).toBe("waiting");
      expect(status.label).toBe(mergeStatusLabel(token));
      expect(status.reason).toContain("UNKNOWN");
    });

    it("an absent block (older coord) → the same UNKNOWN, over coord's summary", () => {
      const status = derivePrStatus({
        merge_status: token,
        base_branch: "main",
        blocking_summary: "branch is behind base — needs an update/rebase",
      });
      expect(status.kind).toBe(token);
      expect(status.attention).toBe("waiting");
      expect(status.reason).toContain("UNKNOWN");
    });

    it.each([
      ...STATES,
      ["unknown", null, "waiting"] as const,
      [null, null, "waiting"] as const,
    ])("%s reads word for word as the pipeline row does", (state) => {
      const freshen = state ? block(state) : undefined;
      const pipelinePr: PipelinePr = {
        repo: "qontinui/qontinui-web",
        pr_number: 1,
        branch: "b",
        base_branch: "main",
        head_sha: "abc",
        pr_state: "open",
        mergeable: true,
        merge_state_status: token === "behind-base" ? "BEHIND" : "BLOCKED",
        review_decision: null,
        required_checks_satisfied: true,
        last_refreshed_at: null,
        last_predicate_eval_at: null,
        ci_lifecycle: "complete",
        ci_conclusion: "success",
        correlation_id: null,
        merge_status: token,
        freshen,
      };
      const row = buildPipelineRows([pipelinePr], [])[0].status;
      const page = derivePrStatus(pipelinePr);
      expect(page.reason).toBe(row.reason);
      expect(page.attention).toBe(row.attention);
    });
  });

  it("the served kinds grade the same in both pages' tables, and paint it", () => {
    expect(
      paletteDisagreements(BEHIND_FRESHEN_ATTENTION_BY_KIND, {
        badgeClass: BEHIND_FRESHEN_CLASS,
        authorGlyphKinds: BEHIND_FRESHEN_AUTHOR_GLYPH_KINDS,
      })
    ).toEqual([]);
    for (const kind of [
      "behind-freshening",
      "behind-freshen-refused",
    ] as const) {
      expect(PIPELINE_ATTENTION[kind]).toBe(
        BEHIND_FRESHEN_ATTENTION_BY_KIND[kind]
      );
    }
    expect(BEHIND_FRESHEN_CLASS["behind-freshening"]).toBe(WAITING_AMBER);
    expect(BEHIND_FRESHEN_CLASS["behind-freshen-refused"]).toBe(AUTHOR_RED);
    expect([...BEHIND_FRESHEN_AUTHOR_GLYPH_KINDS]).toEqual([
      "behind-freshen-refused",
    ]);
  });

  it("a freshen block on a token that names its own block changes nothing", () => {
    const status = derivePrStatus({
      merge_status: "review-required",
      blocking_summary: "needs a review",
      freshen: block("exhausted"),
    });
    expect(status.kind).toBe("review-required");
    expect(status.reason).toBe("needs a review");
  });
});

describe("tokens read by the whole row", () => {
  it("base-not-default is the author's, and a healthy stack is nobody's", () => {
    const base = { merge_status: "base-not-default" };
    expect(derivePrStatus(base)).toMatchObject({
      kind: "base-not-default",
      label: "Aimed at another branch",
      attention: "author",
    });
    const stacked = derivePrStatus({
      ...base,
      rebase_block: "stacked_on_open_parent",
    });
    expect(stacked).toMatchObject({
      label: "Waits for the change it is stacked on",
      attention: "waiting",
    });
    expect(PR_STATUS_PALETTE.badgeClass[stacked.kind]).toBe(WAITING_AMBER);
  });

  it("queued reads In the queue only without a live attempt", () => {
    const label = (proposal_status: string | null) =>
      derivePrStatus({ merge_status: "queued", proposal_status }).label;
    expect(label(null)).toBe("In the queue");
    expect(label("conflict")).toBe("In the queue");
    expect(label("blocked-by-overlap")).toBe("queued");
  });
});

describe("the /admin/coord/prs health headline", () => {
  const unknownRow = { merge_status: "behind-base", base_branch: "main" };
  const updatingRow = {
    merge_status: "ci-failed-stale-base",
    base_branch: "main",
    freshen: {
      state: "in_progress" as const,
      attempts: 1,
      max_attempts: 6,
      last_attempt_at: null,
      skip: null,
      reason: "x",
    },
  };
  const waitingRow = { ...updatingRow, merge_status: "behind-base" };

  it("counts an UNKNOWN freshen reading on its own, not as waiting", () => {
    const counts = derivePrsHealthCounts([
      unknownRow,
      { ...unknownRow, freshen: { ...updatingRow.freshen, state: "unknown" } },
      waitingRow,
      updatingRow,
    ]);
    expect(counts).toEqual({
      author: 0,
      waiting: 2,
      held: 0,
      freshenUnknown: 2,
      unknown: 0,
    });
  });

  it("never says 'Nothing needs you' while any coord update is UNKNOWN", () => {
    const counts = derivePrsHealthCounts([unknownRow, waitingRow]);
    const headline = prsHealthHeadline(counts, 2, "open");
    expect(headline).toBe(
      "1 PR whose coord update is UNKNOWN · 1 waiting for a branch update"
    );
    expect(headline).not.toMatch(/Nothing needs you/);
  });

  it("still says it when every wait is observed", () => {
    expect(
      prsHealthHeadline(
        derivePrsHealthCounts([waitingRow, updatingRow]),
        2,
        "open"
      )
    ).toBe("Nothing needs you — 2 waiting for a branch update");
  });

  it("counts held PRs apart from the ones the train is working on", () => {
    const rows = [
      { merge_status: "predicate-blocked" },
      {
        merge_status: "base-not-default",
        rebase_block: "stacked_on_open_parent",
      },
      { merge_status: "ci-failed-infra-kill" },
      { merge_status: "awaiting-specialist-review" },
      waitingRow,
    ];
    const counts = derivePrsHealthCounts(rows);
    expect(counts).toEqual({
      author: 0,
      waiting: 1,
      held: 4,
      freshenUnknown: 0,
      unknown: 0,
    });
    expect(prsHealthHeadline(counts, 5, "open")).toBe(
      "4 PRs held back · 1 waiting for a branch update"
    );
  });

  it("counts a status nobody knows on its own", () => {
    const counts = derivePrsHealthCounts([
      { merge_status: "unknown" },
      { merge_status: "a-token-of-a-newer-coord" },
      {},
      waitingRow,
    ]);
    expect(counts).toMatchObject({ unknown: 3, waiting: 1 });
    expect(prsHealthLevel({ ...counts, waiting: 0 })).toBe("amber");
    expect(prsHealthHeadline(counts, 4, "open")).toBe(
      "3 PRs whose status is UNKNOWN · 1 waiting for a branch update"
    );
  });

  it("abandoned checks are red and count for the author", () => {
    const row = {
      merge_status: "predicate-blocked",
      block_reason_code: "ci-abandoned",
    };
    expect(derivePrStatus(row)).toMatchObject({
      kind: "checks-abandoned",
      label: "Checks were abandoned",
      attention: "author",
    });
    expect(derivePrsHealthCounts([row])).toMatchObject({ author: 1, held: 0 });
  });

  it("landed rows are neither waiting nor unknown", () => {
    const counts = derivePrsHealthCounts([{ merge_status: "merged" }]);
    expect(prsHealthLevel(counts)).toBe("green");
    expect(prsHealthHeadline(counts, 1, "merged")).toBe(
      "Nothing here needs you"
    );
  });

  it("every kind of wait turns the strip amber, an author row red", () => {
    const none = derivePrsHealthCounts([]);
    expect(prsHealthLevel(none)).toBe("green");
    for (const k of ["waiting", "held", "freshenUnknown", "unknown"] as const) {
      expect(prsHealthLevel({ ...none, [k]: 1 }), k).toBe("amber");
    }
    expect(prsHealthLevel({ ...none, author: 1, unknown: 1 })).toBe("red");
  });

  it("an author row still leads", () => {
    expect(
      prsHealthHeadline(
        { author: 1, waiting: 0, held: 0, freshenUnknown: 3, unknown: 1 },
        5,
        "open"
      )
    ).toBe("1 PR needs a human now");
  });
});

