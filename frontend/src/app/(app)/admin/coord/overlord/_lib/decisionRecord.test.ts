import { describe, expect, it } from "vitest";
import { decisionId, minutesAgo, questionId } from "../__fixtures__/activity";
import {
  DEVICE,
  OTHER_DEVICE,
  lookOf,
  wireDecision,
  wirePage,
  withLaterRow,
} from "../__fixtures__/record";
import { looksOf } from "./decisionRecord";

const NUDGE = { stop_class: "A", mapped_class: "A", verb: "nudge" };
const LEFT = { stop_class: "A", mapped_class: "A", verb: "leave" };

describe("looksOf", () => {
  it("reads what an opened line shows", () => {
    expect(lookOf()).toEqual({
      id: decisionId(1),
      at: minutesAgo(1),
      answer: "E",
      finish: "done",
      notFinished: null,
      followUp: null,
      told: false,
      message: null,
      wentOn: false,
      reason: "Both changes are in the product, and nothing else was open.",
      note: "E: both pull requests landed, read back on main.",
      items: [
        {
          text: "pull request 12",
          state: "landed",
          proof: "merged, and the tree holds it",
          proofReadAt: minutesAgo(1),
        },
        {
          text: "the nightly run",
          state: "watched",
          proof: "a gate waits for it",
          proofReadAt: null,
        },
      ],
      deeds: [],
      notes: [],
      decidedBy: null,
      rulesVersion: null,
      device: DEVICE,
      repositories: ["example/shop", "tools", "docs"],
      judgesFinish: true,
    });
  });

  it("does not take an answer of another form for a session without looks", () => {
    expect(looksOf({ interventions: [] })).toEqual([]);
    expect(looksOf({ error: "coord_unreachable" })).toBeNull();
    expect(looksOf("<html>")).toBeNull();
    const notOfTheLedger = { id: "no ledger row" };
    expect(looksOf(wirePage([wireDecision(1), notOfTheLedger]))).toBeNull();
  });

  it("reads a record whose fields are missing or of another type", () => {
    const evidence = {
      plain_reason: " ",
      class_rationale: 7,
      owed_items: 3,
      prs: { shop: 12 },
      worktrees: null,
      decided_by: "a rule",
    };
    const bare = { recorded_by_device_id: null, evidence };
    expect(lookOf({ ...LEFT, executed: false, ...bare })).toMatchObject({
      reason: null,
      note: null,
      items: [],
      repositories: [],
      decidedBy: null,
      device: null,
      finish: null,
    });
  });

  it("puts the looks in the order in which they were made", () => {
    // The check of an older finish comes first in coord's list.
    const checked = wireDecision(90, {
      observed_at: minutesAgo(5),
      evidence: { audit: { finish_observed_at: minutesAgo(90) } },
    });
    const looks = looksOf(wirePage([checked, wireDecision(20)]));
    expect(looks?.map((l) => [l.id, l.at])).toEqual([
      [decisionId(20), minutesAgo(20)],
      [decisionId(90), minutesAgo(90)],
    ]);
  });
});

describe("the run's own words", () => {
  it("keep the plain reason apart from the note for other runs", () => {
    const old = { plain_reason: null, class_rationale: null, why: "No proof." };
    expect(lookOf({ evidence: old })).toMatchObject({
      reason: null,
      note: "No proof.",
    });
  });

  it("are found under the other names that runs gave them", () => {
    const noteOf = (evidence: Record<string, unknown>) =>
      lookOf({ evidence: { class_rationale: null, ...evidence } }).note;
    expect(noteOf({ correction: "The first row was wrong." })).toBe(
      "The first row was wrong."
    );
    expect(noteOf({ why_class_A: "The work has not happened." })).toBe(
      "The work has not happened."
    );
    expect(noteOf({ label_note: "What you said about it." })).toBeNull();
  });

  it("name one thing that was to do where there is no list", () => {
    const evidence = { owed_items: null, owed_item: "send the newsletter" };
    expect(lookOf({ evidence }).items).toMatchObject([
      { text: "send the newsletter", state: null },
    ]);
  });

  it("say why a session was not marked finished", () => {
    const refused = (evidence: Record<string, unknown>) =>
      lookOf({ executed: false, evidence }).notFinished;
    expect(refused({ bound: "not now", guard: "a build still ran" })).toBe(
      "a build still ran"
    );
    expect(refused({ bound: "not now" })).toBe("not now");
    expect(
      refused({
        closeout: {
          steps: [
            ["finish", 0, "ALLOW"],
            ["close", 1],
          ],
        },
      })
    ).toBe("finish ALLOW close");
    expect(refused({ bound: null, finish_not_sent: "It was marked." })).toBe(
      "It was marked."
    );
    expect(refused({ bound: "already-finished: by itself" })).toBeNull();
    expect(refused({})).toBeNull();
    expect(lookOf({ evidence: { bound: "not now" } }).notFinished).toBeNull();
  });

  it("name the rules and comments that decided, and the version of the rules", () => {
    const decided = lookOf({
      evidence: {
        rules_read: { rules: 12, examples: 5 },
        decided_by: {
          rules: ["one-item-without-proof"],
          examples: ["sign-the-release"],
          overruled: [
            { example: "sign-the-release", rule: "a-release-needs-no-sign" },
            { example: "half a pair" },
          ],
          no_rule: "what to do with two releases at once",
        },
      },
    });
    expect(decided.rulesVersion).toBe(12);
    expect(decided.decidedBy).toEqual({
      rules: ["one-item-without-proof"],
      comments: ["sign-the-release"],
      overruled: [
        { comment: "sign-the-release", rule: "a-release-needs-no-sign" },
      ],
      noRule: "what to do with two releases at once",
    });
  });

  it("name no rule where the run only left the field empty", () => {
    const empty = { rules: [], examples: [], overruled: [], no_rule: null };
    expect(lookOf({ evidence: { decided_by: empty } }).decidedBy).toBeNull();
  });

  it("name the notes in which open work is written down, and no gate", () => {
    const notes = (capture: unknown) => lookOf({ evidence: { capture } }).notes;
    const id = questionId(7);
    expect(notes(`finding ${id}`)).toEqual([id]);
    expect(notes({ ref: id, store: "finding" })).toEqual([id]);
    expect(notes({ ref: id, store: "gate" })).toEqual([]);
    expect(
      lookOf({ evidence: { finding_id: id, blocker_findings: [id] } }).notes
    ).toEqual([id]);
    expect(
      lookOf({ evidence: { blocker_findings: ["4d5e6f70"] } }).notes
    ).toEqual(["4d5e6f70"]);
  });

  it("name the note also where only the proof of an item does", () => {
    const notes = (state: string, basis: string) =>
      lookOf({ evidence: { owed_items: [{ item: "x", state, basis }] } }).notes;
    const id = questionId(7);
    expect(notes("recorded", `see finding ${id}, read back`)).toEqual([id]);
    expect(notes("recorded", `held by gate ${id}`)).toEqual([]);
    expect(notes("landed", `finding ${id} says so`)).toEqual([]);
  });
});

describe("the message, and the work the run did itself", () => {
  const drafted_text =
    "Please push the branch.\n\nIt is not on the server yet.";

  it("keeps the whole message as it was sent", () => {
    expect(lookOf({ ...NUDGE, evidence: { drafted_text } })).toMatchObject({
      message: drafted_text,
      told: true,
      wentOn: false,
    });
  });

  it("does not say that a session was told when nothing was carried out", () => {
    const evidence = { drafted_text };
    expect(lookOf({ ...NUDGE, executed: false, evidence }).told).toBe(false);
  });

  it("knows what a run did in the session itself", () => {
    const self_action = [
      { item: "the order form", did: "wrote it", state_after: "landed" },
      "pushed the branch",
    ];
    const evidence = { door: "self", self_action };
    expect(lookOf({ ...LEFT, evidence })).toMatchObject({
      wentOn: true,
      told: false,
      deeds: [
        { text: "the order form", state: "landed", proof: "wrote it" },
        { text: "pushed the branch", state: null, proof: null },
      ],
    });
    expect(lookOf({ ...NUDGE, evidence: { self_action } }).wentOn).toBe(true);
    expect(lookOf({ ...NUDGE, evidence: { door: "self" } })).toMatchObject({
      wentOn: false,
      told: false,
    });
  });
});

describe("the computer that judged the session", () => {
  const device = (decision: Record<string, unknown>) =>
    looksOf(wirePage([decision]))?.[0]?.device;

  it("is not the one from which a later row came", () => {
    const check = withLaterRow(wireDecision(1), OTHER_DEVICE);
    expect(device(check)).toBe(DEVICE);
    expect(device(withLaterRow(wireDecision(1), null))).toBe(DEVICE);
  });

  it("is the one that coord names", () => {
    const named = { judged_by_device_id: DEVICE };
    const check = withLaterRow(wireDecision(1, named), OTHER_DEVICE);
    expect(device({ ...check, history_truncated: true })).toBe(DEVICE);
  });

  it("is not known when coord left out the row that names it", () => {
    const check = withLaterRow(wireDecision(1), OTHER_DEVICE);
    expect(device({ ...check, history_truncated: true })).toBeNull();
  });
});

describe("judgesFinish", () => {
  it("holds for a finish in any row of the decision", () => {
    expect(lookOf().judgesFinish).toBe(true);
    expect(lookOf({ ...LEFT, executed: false }).judgesFinish).toBe(false);
    const later = {
      ...wireDecision(1, { ...LEFT, executed: false }),
      history: [wireDecision(1), wireDecision(1, LEFT)],
    };
    expect(looksOf(wirePage([later]))?.[0]?.judgesFinish).toBe(true);
  });

  it("does not hold for a finish that was refused or only tried out", () => {
    expect(lookOf({ executed: false })).toMatchObject({
      finish: "not_marked",
      judgesFinish: false,
    });
    expect(lookOf({ mode: "shadow" }).judgesFinish).toBe(false);
  });

  it("reads the older spelling, and lets the typed field win", () => {
    const evidence = { executed: "true" };
    expect(lookOf({ executed: null, evidence }).judgesFinish).toBe(true);
    expect(lookOf({ executed: false, evidence }).judgesFinish).toBe(false);
  });

  it("holds when the finish may stand in rows that coord left out", () => {
    const cut = (over: Record<string, unknown>) => {
      const decision = wireDecision(1, { ...over, executed: false });
      const page = wirePage([{ ...decision, history_truncated: true }]);
      return looksOf(page)?.[0]?.judgesFinish;
    };
    expect(cut({ verb: "leave" })).toBe(true);
    expect(cut(LEFT)).toBe(false);
  });
});
