/**
 * The sorting rules of the notifications page. The one that matters most: only
 * a closed list of known events is routine, so anything unrecognised is shown
 * first. Sentences are coord's own, copied from the live feed on 2027-01-01.
 */

import { describe, expect, it } from "vitest";
import {
  documentHref,
  groupNotifications,
  notificationLine,
} from "./notificationGroups";
import type { CoordNotificationRow } from "./notificationStatus";

let next = 0;
function row(over: Partial<CoordNotificationRow> = {}): CoordNotificationRow {
  next += 1;
  return { notification_id: `n${next}`, kind: "x", read_at: null, ...over };
}
const action = (
  detail: Record<string, unknown>,
  over: Partial<CoordNotificationRow> = {}
) => row({ kind: "agent_took_sensitive_action", detail, ...over });
const gate = (word: string) =>
  row({ kind: "agent_took_sensitive_gate_action", detail: { action: word } });
const deleted = (artifact: string, reversible?: string) =>
  action({ action: "delete", artifact, reversible });
const workflow = (over: Partial<CoordNotificationRow> = {}) =>
  row({
    kind: "gating_surface_changed",
    detail: { trigger: "workflow_definition_changed" },
    ...over,
  });
const document = (
  name: string,
  kind: string,
  detail: Record<string, unknown> = {}
) =>
  row({
    kind: "policy_document_changed",
    detail: {
      document: name,
      document_kind: kind,
      loosening: false,
      ...detail,
    },
  });

const sectionOf = (n: CoordNotificationRow) => groupNotifications([n])[0]!.id;

describe("which section an event lands in", () => {
  it.each([
    ["a kind this build has never seen", row({ kind: "brand_new_kind" })],
    ["a blank kind", row({ kind: "" })],
    [
      "an action word it does not know",
      action({ action: "new_verb", reversible: "restore" }),
    ],
    ["an action that states no way back", deleted("agent/a-b/x")],
    ["a way back it does not know", deleted("agent/a-b/x", "maybe")],
    [
      "a published price",
      action({ action: "publish", reversible: "roll-forward" }),
    ],
    [
      "a forced merge",
      action({ action: "force_merge", reversible: "roll-forward" }),
    ],
    [
      "a label that overrides a check",
      action({ action: "gate_override_label", reversible: "restore" }),
    ],
    [
      "a deletion that is not a branch",
      deleted("production database volume", "restore"),
    ],
    ["a deleted repository", deleted("qontinui/qontinui-web", "restore")],
    ["a deleted tag", deleted("refs/tags/v1", "restore")],
    [
      "a force-push to main",
      action({
        action: "force_push",
        artifact: "refs/heads/main",
        reversible: "restore",
      }),
    ],
    [
      "a hold released with no way back",
      action({ action: "other", via: "agent_evidence", reversible: "no" }),
    ],
    ["a skipped gate check", gate("force_clear")],
    ...[
      "branch protection on main",
      "branch origin/main",
      "branch main@abc",
      "branch main, tip 83",
      "refs/heads/main:x",
      "$DB_VOLUME",
      "refs/heads/$B",
      "verify/deliveries-693d1515$b",
      "agent/a1-b2/x and the production database",
      "agent/a1-b2/x (and refs/heads/main)",
      "agent/a tip 12, refs/heads/main tip 34",
      "branch agent/a/x tip 12; branch main tip 34",
      "branch agent/a/x tip 12; the production database",
    ].map((artifact): [string, CoordNotificationRow] => [
      `a delete of "${artifact}"`,
      deleted(artifact, "restore"),
    ]),
    ...["refused", "land_rolled_back", "post_land:unknown:x", "new", ""].map(
      (event): [string, CoordNotificationRow] => [
        `an expedited land that says "${event}"`,
        row({ kind: "expedited_land", detail: { event } }),
      ]
    ),
    [
      "a dropped front-of-queue request",
      row({ kind: "front_of_queue", detail: { event: "dropped" } }),
    ],
    ["a gate given to agents", gate("audience_to_agent")],
    ["an unreviewed workflow change", workflow()],
    [
      "a policy that may be looser",
      document("git-operations", "policy", { loosening: true }),
    ],
    [
      "a withdrawn decision",
      document("d", "decision_record", { withdrawn: true }),
    ],
    [
      "a relaxed autonomy dial",
      row({ kind: "autonomy_dial_changed", detail: { direction: "relaxed" } }),
    ],
    [
      "an unreadable autonomy dial",
      row({ kind: "autonomy_dial_changed", detail: null }),
    ],
    [
      "a document waiting for a ruling",
      row({ kind: "policy_publish_mode_needs_decision" }),
    ],
  ])("looks first at %s", (_name, n) => {
    expect(sectionOf(n)).toBe("look");
  });

  it.each([
    [
      "a review hold released on evidence",
      action({
        action: "other",
        via: "agent_evidence",
        reversible: "roll-forward",
      }),
    ],
    [
      "a deleted agent branch",
      deleted("branch agent/a1-b2/x tip 83…", "restore"),
    ],
    [
      "several agent branches in one event",
      deleted(
        "branch agent/a1-b2/x tip 83ab; branch verify/y tip 12",
        "restore"
      ),
    ],
    [
      "a branch named with its repository",
      deleted(
        "branch verify/x-7a on qontinui/qontinui-coord (at 7a65)",
        "restore"
      ),
    ],
    [
      "a force-pushed branch",
      action({
        action: "force_push",
        artifact: "refs/heads/verify/x",
        reversible: "restore",
      }),
    ],
    ["a gate cleared on its check", gate("attest")],
    [
      "an approved expedited land",
      row({ kind: "expedited_land", detail: { event: "approved" } }),
    ],
    [
      "a front-of-queue landing",
      row({ kind: "front_of_queue", detail: { event: "landed" } }),
    ],
  ])("files as routine %s", (_name, n) => {
    expect(sectionOf(n)).toBe("routine");
  });

  it("files a document edit under documents, and any read row last", () => {
    expect(
      groupNotifications([
        row({ kind: "brand_new_kind", read_at: "2027-01-01T00:00:00Z" }),
        document("git-operations", "policy"),
      ]).map((s) => s.id)
    ).toEqual(["documents", "read"]);
  });
});

describe("folding and order", () => {
  it("loses no event: every row is in exactly one group", () => {
    const rows = [
      action({ action: "force_merge", reversible: "roll-forward" }),
      row({ kind: "a" }),
      row({ kind: "a" }),
      document("a", "domain_spec"),
      document("b", "domain_spec"),
      action({ action: "other", via: "agent_evidence", reversible: "restore" }),
      row({ kind: "a", read_at: "2027-01-01T00:00:00Z" }),
    ];
    const sections = groupNotifications(rows);
    const ids = sections.flatMap((s) =>
      s.groups.flatMap((g) => g.rows.map((n) => n.notification_id))
    );
    expect([...ids].sort()).toEqual(rows.map((n) => n.notification_id).sort());
    expect(sections.reduce((sum, s) => sum + s.count, 0)).toBe(rows.length);
  });

  it("never folds events it does not recognise", () => {
    const [look] = groupNotifications([row({ kind: "a" }), row({ kind: "a" })]);
    expect(look!.groups).toHaveLength(2);
  });

  it("orders Look first: unusual, skipped checks, CI, labels, branches", () => {
    const label = () =>
      action({ action: "gate_override_label", reversible: "restore" });
    const [look] = groupNotifications([
      deleted("refs/heads/verify/x", "no"),
      deleted("refs/heads/verify/y", "no"),
      label(),
      label(),
      workflow({ summary: "CI" }),
      action(
        { action: "force_merge", reversible: "roll-forward" },
        { summary: "merge" }
      ),
      row({ kind: "brand_new_kind", summary: "unusual" }),
    ]);
    expect(look!.groups.map((g) => g.title ?? g.rows[0]!.summary)).toEqual([
      "unusual",
      "merge",
      "CI",
      "2 uses of a label that overrides a check",
      "Deleted or overwrote work branches 2 times with no way back",
    ]);
  });

  it("counts events, and keeps an unconfirmed delete out of the done ones", () => {
    const hold = () =>
      action(
        { action: "other", via: "agent_evidence", reversible: "restore" },
        { repo: "qontinui/qontinui-web", pr_number: 12 }
      );
    const unsure = "verify/x (may have been deleted: the call failed)";
    const [routine] = groupNotifications([
      hold(),
      hold(),
      deleted("verify/a", "restore"),
      deleted(unsure, "restore"),
      deleted("verify/b", "restore"),
      deleted(unsure, "restore"),
    ]);
    // Both releases are on ONE pull request.
    expect(routine!.groups.map((g) => g.title)).toEqual([
      "Released a review hold 2 times",
      "Deleted work branches 2 times",
      "Tried to delete work branches 2 times, result unknown",
    ]);
  });

  it("says of an unconfirmed delete with no way back that it is unconfirmed", () => {
    const unsure = "verify/x (may have been deleted: the call failed)";
    const [look] = groupNotifications([
      deleted("verify/a", "no"),
      deleted(unsure, "no"),
      deleted("verify/b", "no"),
      deleted(unsure, "no"),
    ]);
    expect(look!.groups.map((g) => g.title)).toEqual([
      "Deleted or overwrote work branches 2 times with no way back",
      "Tried to delete or overwrite work branches 2 times with no way back, result unknown",
    ]);
  });

  it("keeps one line per loosened policy, however often it changed", () => {
    const loosened = (name: string) =>
      document(name, "policy", { loosening: true });
    const [look] = groupNotifications([
      loosened("git-operations"),
      loosened("planning-and-scope"),
      loosened("git-operations"),
    ]);
    expect(look!.groups.map((g) => [g.title, g.rows.length])).toEqual([
      ["Policy git-operations changed 2 times, and may loosen a rule", 2],
      [null, 1],
    ]);
  });

  it("keeps a line per directing document, and one per descriptive kind", () => {
    const [docs] = groupNotifications([
      document("fleet-health", "domain_spec"),
      document("git-operations", "policy", { from_version: 7, to_version: 8 }),
      document("state-navigation", "domain_spec"),
      document("git-operations", "policy", { from_version: 6, to_version: 7 }),
      document("current-initiative", "initiative"),
    ]);
    expect(docs!.groups.map((g) => [g.title, g.context])).toEqual([
      ["Policy git-operations changed 2 times", "v6 to v8"],
      [null, null],
      ["Domain spec: 2 changes", "fleet-health, state-navigation"],
    ]);
  });
});

describe("notificationLine", () => {
  it.each([
    [
      "A device deleted branch agent/eb2155ed4152-01a237bab09f/decompose tip 836b… (reversible by restore; undo: git push https://x <tip>:refs/heads/<branch>) — pre-flight: content on main (git-operations a-landed…",
      "Deleted branch decompose tip 836b…",
    ],
    [
      "A device published the price on qontinui.io: 42,000 dollars (roll-forward reversible; undo: change the constants) — pre-flight: read",
      "Published the price on qontinui.io: 42,000 dollars",
    ],
    [
      "A device deleted refs/heads/verify/x (may have been deleted: the call failed and no ref table confirmed it) (NOT reversible)",
      "Tried to delete verify/x, result unknown",
    ],
    [
      "A device FORCE-MERGED past the merge predicate qontinui/qontinui-runner#3862 merged directly (head fc3, rebase). Why: Red main… (roll-forward reversible) — pre-flight: 47 checks green",
      "qontinui-runner#3862 merged past the merge checks (head fc3, rebase). Why: Red main…",
    ],
    [
      "Github:jspinak applied a gate-overriding label to qontinui/qontinui-web#2873 (applied on GitHub) (reversible by restore; undo: remove it)",
      "Applied a gate-overriding label to qontinui/qontinui-web#2873 (applied on GitHub), through the jspinak GitHub account",
    ],
  ])("shortens %s", (summary, expected) => {
    expect(notificationLine(action({}, { summary }))).toBe(expected);
  });

  it("says how many branches one event deleted", () => {
    expect(
      notificationLine(
        action(
          {
            action: "delete",
            artifact: "branch agent/a/x tip 1; branch agent/b/y tip 2",
          },
          { summary: "A device deleted branch agent/a/x tip 1; branch agen…" }
        )
      )
    ).toBe("Deleted 2 work branches");
    expect(
      notificationLine(
        action({
          action: "delete",
          artifact:
            "branch agent/a/x tip 1; branch agent/b/y tip 2 (may have been deleted: the call failed)",
        })
      )
    ).toBe("Tried to delete 2 work branches, result unknown");
  });

  it("names a released hold and an unreviewed workflow by pull request", () => {
    const pr = { repo: "qontinui/qontinui-web", pr_number: 12 };
    expect(
      notificationLine(
        action({ via: "agent_evidence" }, { ...pr, summary: "A device took…" })
      )
    ).toBe("Released the review hold on qontinui-web#12");
    expect(
      notificationLine(
        workflow({
          ...pr,
          summary:
            "PR #12 on qontinui/qontinui-web landed AUTONOMOUSLY and changed .github/workflows/ci.yml and 1 more — nobody reviewed the gating definition; read the diff and revert if you disagree",
        })
      )
    ).toBe(
      "qontinui-web#12 changed .github/workflows/ci.yml and 1 more with no review"
    );
  });

  it("leaves a sentence of another shape as coord wrote it", () => {
    expect(notificationLine(row({ summary: "HELD the publish of x" }))).toBe(
      "HELD the publish of x"
    );
    // The first noun is the doer only in the action kinds.
    expect(notificationLine(row({ summary: "A session was killed" }))).toBe(
      "A session was killed"
    );
  });
});

describe("documentHref", () => {
  it("links a named document and nothing else", () => {
    expect(documentHref(document("a b", "policy"))).toBe(
      "/admin/coord/prompt-documents?kind=policy&name=a+b"
    );
    expect(documentHref(row({ detail: { document: "x" } }))).toBeNull();
  });
});
