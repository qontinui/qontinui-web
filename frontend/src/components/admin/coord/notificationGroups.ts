/**
 * How the notifications page sorts and folds its rows. Pure.
 *
 * Plan `2027-01-01-ux-operator-pages-batch-1` phase 5. The feed grows by about
 * 125 rows a day, most of them three routine events. This module answers, per
 * row, "would the operator want to look at this one first?" and folds repeats
 * of one event into one line.
 *
 * The rule that must not be broken: `routine` is a closed list of events known
 * to be routine. Anything else, including a kind or an action word this build
 * has never seen, lands in `look`. A row that was not recognised is never
 * filed as routine.
 */

import {
  type CoordNotificationRow,
  humanKind,
  isSensitiveActionKind,
  isUnread,
  notificationHeadline,
  notificationSubject,
} from "./notificationStatus";

export type NotificationSectionId = "look" | "documents" | "routine" | "read";

/** `detail.via` of a review hold an agent released on evidence. */
export const AGENT_CLEARANCE_VIA = "agent_evidence";

interface Placement {
  section: Exclude<NotificationSectionId, "read">;
  /** Rows sharing a fold become one line; `null` is always its own line. */
  fold: string | null;
  /**
   * The folded line for `count` rows (always two or more). It counts EVENTS:
   * two releases on one pull request are two times, not two pull requests.
   */
  title?: (count: number) => string;
  /** Order inside the section, low first. Ties go newest first. */
  rank?: number;
}

/**
 * The order inside Look first: what reaches outside the fleet or was not
 * recognised, then skipped checks, decisions, and the repetitive rest.
 */
const RANK = {
  unusual: 0,
  bypass: 1,
  decision: 2,
  workflow: 3,
  label: 4,
  branch: 5,
} as const;

function text(
  detail: CoordNotificationRow["detail"],
  key: string
): string | null {
  const v = detail?.[key];
  return typeof v === "string" && v.trim() !== "" ? v.trim() : null;
}

/** `domain_spec` → `Domain spec`, for a document line. */
function documentLabel(n: CoordNotificationRow): string | null {
  const doc = text(n.detail, "document");
  if (!doc) return null;
  return `${humanKind(text(n.detail, "document_kind") ?? "policy")} ${doc}`;
}

const ownLine = (rank: number = RANK.unusual): Placement => ({
  section: "look",
  fold: null,
  rank,
});

/**
 * A branch an agent made for its own work, by the prefixes the fleet uses. An
 * agent can report ANY deletion (a database, a repository, the protection of a
 * branch), so this is a closed list too: what it does not match keeps its own
 * line in Look first. `main` and its like have no such prefix.
 */
const WORK_BRANCH_RE =
  /^(?:branch )?(?:refs\/heads\/)?(?:origin\/)?(?:agent|verify|wip|probe|lane|plan)\/[\w./-]+(?:@\w+)?(?: tip \w+…?)?(?: on [\w.-]+\/[\w.-]+)?(?: \(at \w+\))?(?: \(may have been .*)?$/;

/**
 * The work branches an artifact names, or 0 when any part of it is something
 * else. One event can cover several: `branch a tip 1; branch b tip 2`.
 */
function workBranchCount(artifact: string): number {
  const parts = artifact.split("; ");
  return parts.every((part) => WORK_BRANCH_RE.test(part)) ? parts.length : 0;
}

/**
 * A script variable coord's git watcher recorded before it was filled in. What
 * was deleted or overwritten is not known, so it is never routine.
 */
const UNFILLED_TARGET_RE = /^(?:branch )?\S*\$/;

/** The command failed and nothing confirmed what it did. */
const UNCONFIRMED_RE = /\(may have been /;

function placeSensitiveAction(n: CoordNotificationRow): Placement {
  const action = text(n.detail, "action");
  const reversible = text(n.detail, "reversible");
  const artifact = text(n.detail, "artifact") ?? "";
  const removes = action === "delete" || action === "force_push";
  const onWorkBranch = removes && workBranchCount(artifact) > 0;
  const unconfirmed = UNCONFIRMED_RE.test(artifact);

  if (removes && UNFILLED_TARGET_RE.test(artifact)) {
    return {
      section: "look",
      fold: "branch:unfilled",
      title: (c) =>
        `${c} deletes or overwrites of a target that was not recorded`,
      rank: RANK.branch,
    };
  }
  if (reversible === "no") {
    return onWorkBranch
      ? {
          section: "look",
          fold: `branch:no:${unconfirmed ? "unconfirmed" : "done"}`,
          title: (c) =>
            unconfirmed
              ? `Tried to delete or overwrite work branches ${c} times with no way back, result unknown`
              : `Deleted or overwrote work branches ${c} times with no way back`,
          rank: RANK.branch,
        }
      : ownLine();
  }
  if (action === "force_merge") {
    return {
      section: "look",
      fold: "force_merge",
      title: (c) => `Merged past the merge checks ${c} times`,
      rank: RANK.bypass,
    };
  }
  if (action === "gate_override_label") {
    return {
      section: "look",
      fold: "gate_override_label",
      title: (c) => `${c} uses of a label that overrides a check`,
      rank: RANK.label,
    };
  }
  // Only a STATED way back makes an event routine; an absent one is unknown.
  const canGoBack = reversible === "restore" || reversible === "roll-forward";
  if (canGoBack && text(n.detail, "via") === AGENT_CLEARANCE_VIA) {
    return {
      section: "routine",
      fold: "review_hold",
      title: (c) => `Released a review hold ${c} times`,
    };
  }
  if (canGoBack && onWorkBranch) {
    const verb = action === "delete" ? "delete" : "force-push";
    const done = action === "delete" ? "Deleted" : "Force-pushed";
    return {
      section: "routine",
      fold: `branch:${action}:${unconfirmed ? "unconfirmed" : "done"}`,
      title: (c) =>
        unconfirmed
          ? `Tried to ${verb} work branches ${c} times, result unknown`
          : `${done} work branches ${c} times`,
    };
  }
  return ownLine();
}

function placeGateAction(n: CoordNotificationRow): Placement {
  switch (text(n.detail, "action")) {
    case "attest":
      return {
        section: "routine",
        fold: "gate:attest",
        title: (c) => `Cleared a gate ${c} times`,
      };
    case "reject":
      return {
        section: "routine",
        fold: "gate:reject",
        title: (c) => `Rejected a gate ${c} times`,
      };
    case "retire":
      return {
        section: "routine",
        fold: "gate:retire",
        title: (c) => `Retired a gate ${c} times`,
      };
    default:
      // `force_clear` skips the gate's check and `audience_to_agent` gives the
      // decision away; an unknown word is not assumed to be routine.
      return ownLine(RANK.bypass);
  }
}

/**
 * Kinds that change every day and describe more than they direct. They fold per
 * kind; every other kind (policy, decision, initiative, metric) keeps a line
 * per document.
 */
const DESCRIPTIVE_KINDS: ReadonlySet<string> = new Set([
  "domain_spec",
  "audience_profile",
  "agent_playbook",
]);

function placeDocument(n: CoordNotificationRow): Placement {
  const label = documentLabel(n);
  if (n.detail?.["withdrawn"] === true) return ownLine();
  if (n.detail?.["loosening"] === true) {
    return {
      section: "look",
      fold: label ? `loosened:${label}` : null,
      title: (c) => `${label} changed ${c} times, and may loosen a rule`,
      rank: RANK.unusual,
    };
  }
  if (!label) return { section: "documents", fold: null };
  const kind = text(n.detail, "document_kind") ?? "policy";
  if (DESCRIPTIVE_KINDS.has(kind)) {
    return {
      section: "documents",
      fold: `kind:${kind}`,
      title: (c) => `${humanKind(kind)}: ${c} changes`,
      rank: 1,
    };
  }
  return {
    section: "documents",
    fold: `doc:${label}`,
    title: (c) => `${label} changed ${c} times`,
    rank: 0,
  };
}

/**
 * `detail.event` words that are an ordinary step. The same kinds also announce
 * a refusal, a dropped request or a landing that was rolled back: those, and a
 * word this build does not know, are looked at first.
 */
const ORDINARY_STEPS: Readonly<Record<string, readonly string[]>> = {
  expedited_land: ["approved"],
  front_of_queue: ["requested", "applied", "landed", "withdrawn"],
};

function place(n: CoordNotificationRow): Placement {
  const kind = (n.kind ?? "").trim();
  if (isSensitiveActionKind(kind)) return placeSensitiveAction(n);
  switch (kind) {
    case "agent_took_sensitive_gate_action":
      return placeGateAction(n);
    case "policy_document_changed":
      return placeDocument(n);
    case "upstream_policy_adopted":
    case "upstream_policy_update_available":
      return { section: "documents", fold: null };
    case "autonomy_dial_changed":
      return text(n.detail, "direction") === "tightened"
        ? { section: "documents", fold: null }
        : ownLine();
    case "gating_surface_changed":
      return text(n.detail, "trigger") === "workflow_definition_changed"
        ? {
            section: "look",
            fold: "gating",
            title: (c) => `${c} merged changes to CI workflows had no review`,
            rank: RANK.workflow,
          }
        : ownLine();
    case "policy_publish_mode_needs_decision":
    case "policy_auto_publish_held":
      return ownLine(RANK.decision);
    case "expedited_land":
    case "front_of_queue":
      return ORDINARY_STEPS[kind]?.includes(text(n.detail, "event") ?? "")
        ? {
            section: "routine",
            fold: kind,
            title: (c) => `${humanKind(kind)}: ${c} ordinary steps`,
          }
        : ownLine();
    default:
      return ownLine();
  }
}

/**
 * What a folded line covers: the versions of one document, the documents of one
 * kind, or the repositories, most frequent first.
 */
function groupContext(rows: readonly CoordNotificationRow[]): string | null {
  const docs = [...new Set(rows.map((n) => text(n.detail, "document")))];
  if (docs.length === 1 && docs[0]) {
    const ends = rows.flatMap((n) => [
      n.detail?.["from_version"],
      n.detail?.["to_version"],
    ]);
    return ends.every((v): v is number => typeof v === "number")
      ? `v${Math.min(...ends)} to v${Math.max(...ends)}`
      : null;
  }
  const counts = new Map<string, number>();
  for (const n of rows) {
    const name =
      text(n.detail, "document") ??
      notificationSubject({ repo: n.repo, pr_number: null });
    if (name) counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  if (counts.size === 0) return null;
  const names = [...counts].sort((a, b) => b[1] - a[1]).map(([name]) => name);
  return names.length > 2
    ? `${names[0]} and ${names.length - 1} more`
    : names.join(", ");
}

export interface NotificationGroup {
  key: string;
  /** `null` when the group is a single event, which renders as itself. */
  title: string | null;
  /** What the folded rows cover: versions, documents or repositories. */
  context: string | null;
  /** Newest first, as coord served them. Never empty. */
  rows: CoordNotificationRow[];
}

export interface NotificationSection {
  id: NotificationSectionId;
  groups: NotificationGroup[];
  /** Events, not lines. */
  count: number;
}

const SECTION_ORDER: readonly NotificationSectionId[] = [
  "look",
  "documents",
  "routine",
  "read",
];

/**
 * Sort `rows` (newest first) into the page's sections, empty ones left out.
 * Read rows all go to the last section, so an unread row is never below one.
 */
export function groupNotifications(
  rows: readonly CoordNotificationRow[]
): NotificationSection[] {
  const sections = new Map<
    NotificationSectionId,
    Map<string, { place: Placement; rows: CoordNotificationRow[] }>
  >();
  for (const n of rows) {
    const placement = place(n);
    const id = isUnread(n) ? placement.section : "read";
    const groups = sections.get(id) ?? new Map();
    sections.set(id, groups);
    const key = `${id}:${placement.fold ?? n.notification_id}`;
    const group = groups.get(key);
    if (group) group.rows.push(n);
    else groups.set(key, { place: placement, rows: [n] });
  }
  return SECTION_ORDER.flatMap((id) => {
    const groups = sections.get(id);
    if (!groups) return [];
    const ordered = [...groups];
    // Array.sort is stable, so equal ranks keep newest first. Read rows keep
    // plain time order: they have been looked at.
    if (id !== "read") {
      ordered.sort(([, a], [, b]) => (a.place.rank ?? 0) - (b.place.rank ?? 0));
    }
    return [
      {
        id,
        count: ordered.reduce((sum, [, g]) => sum + g.rows.length, 0),
        groups: ordered.map(([key, g]) => ({
          key,
          title:
            g.rows.length > 1 && g.place.title
              ? g.place.title(g.rows.length)
              : null,
          context: g.rows.length > 1 ? groupContext(g.rows) : null,
          rows: g.rows,
        })),
      },
    ];
  });
}

/**
 * The scan line: coord's sentence without the words every row repeats.
 *
 * Only known, fixed wording is removed ("A device", the reversibility note and
 * the pre-flight note that follow the subject). A sentence that does not have
 * that shape is shown as coord wrote it. The opened row always carries coord's
 * full sentence, so nothing removed here is lost.
 */
export function notificationLine(n: CoordNotificationRow): string {
  const full = notificationHeadline(n);
  const subject = notificationSubject(n);

  if (
    isSensitiveActionKind(n.kind) &&
    text(n.detail, "via") === AGENT_CLEARANCE_VIA &&
    subject
  ) {
    return `Released the review hold on ${subject}`;
  }
  const workflow =
    /^PR #\d+ on \S+ landed AUTONOMOUSLY and changed (.+?) — nobody reviewed/.exec(
      full
    );
  if (workflow && subject) {
    return `${subject} changed ${workflow[1]} with no review`;
  }
  const document = /^(.+ document) (\S+) was changed by .+$/.exec(full);
  if (document) {
    const label = documentLabel(n) ?? `${document[1]} ${document[2]}`;
    return n.detail?.["loosening"] === true
      ? `${label} changed, and may loosen a rule`
      : `${label} changed`;
  }

  const artifact = text(n.detail, "artifact") ?? "";
  const branches = workBranchCount(artifact);
  if (branches > 1 && text(n.detail, "action") === "delete") {
    return UNCONFIRMED_RE.test(artifact)
      ? `Tried to delete ${branches} work branches, result unknown`
      : `Deleted ${branches} work branches`;
  }

  let line = full;
  if (isSensitiveActionKind(n.kind)) {
    line = line.replace(
      / \((?:NOT reversible|roll-forward reversible|reversible by restore|reversibility unrecorded)(?:;.*?)?\)(?: — pre-flight: .*)?$/,
      ""
    );
    const unconfirmed =
      /^(.*?) (deleted|force-pushed) (.+?) \(may have been .*$/.exec(line);
    if (unconfirmed) {
      line = `${unconfirmed[1]} tried to ${unconfirmed[2] === "deleted" ? "delete" : "force-push"} ${unconfirmed[3]}, result unknown`;
    }
  }
  const account = /^github:(\S+) (.+)$/i.exec(line);
  if (account) line = `${account[2]}, through the ${account[1]} GitHub account`;
  // Only in these kinds is the first noun the doer of what follows: in another
  // one "A session was killed" would lose its subject.
  if (
    isSensitiveActionKind(n.kind) ||
    n.kind === "agent_took_sensitive_gate_action"
  ) {
    line = line.replace(/^an? (?:device|agent|session|actor) /i, "");
  }
  line = line
    .replace(/^took a sensitive action on /, "")
    .replace(
      /^FORCE-MERGED past the merge predicate (?:[\w.-]+\/)?([\w.-]+#\d+)(?: merged directly)?/,
      "$1 merged past the merge checks"
    )
    .replace(
      /^FORCE-MERGED past the merge predicate /,
      "Merged past the merge checks: "
    )
    .replace(/\brefs\/heads\//g, "")
    .replace(/\bagent\/[0-9a-f]+-[0-9a-f]+\//g, "");
  if (!line || line === full) return full;
  // A pull request keeps its own spelling.
  if (/^[\w.-]+#\d/.test(line)) return line;
  return line.charAt(0).toUpperCase() + line.slice(1);
}

/** Where a document row leads, or `null` when the row names no document. */
export function documentHref(n: CoordNotificationRow): string | null {
  const name = text(n.detail, "document");
  const kind = text(n.detail, "document_kind");
  if (!name || !kind) return null;
  return `/admin/coord/prompt-documents?${new URLSearchParams({ kind, name })}`;
}
