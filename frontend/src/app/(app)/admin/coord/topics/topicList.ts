/**
 * topicList — what the topics list says about a topic and in which order, as
 * pure functions. The words and hues of a headline are `topicStatus.ts`'s.
 */

import type {
  TopicMember,
  TopicSummary,
} from "@/lib/api/operations/coordTopics";
import type {
  SubprojectReason,
  SubprojectRef,
} from "@/lib/api/operations/coordSubprojects";
import { refTarget } from "@/components/admin/coord/subprojects/subprojectStatus";
import {
  deriveMemberHeadline,
  deriveTopicStatus,
  inTopicTab,
  type TopicHeadlineKind,
} from "@/components/admin/coord/topics/topicStatus";

const SPELLED: Readonly<Record<string, string>> = {
  aab: "AAB",
  api: "API",
  ci: "CI",
  db: "DB",
  os: "OS",
  pr: "PR",
  prs: "PRs",
  ui: "UI",
};

/**
 * The topic's name to read. An agent that tags a session makes a topic whose
 * title is the bare tag (`merge-train-repair`); written out it is "Merge train
 * repair". A repository name stays as it is.
 */
export function readableTitle(t: Pick<TopicSummary, "title" | "slug">): string {
  const title = t.title || t.slug;
  if (title !== t.slug || title.startsWith("qontinui-")) return title;
  const words = title
    .split("-")
    .filter(Boolean)
    .map((w) => SPELLED[w] ?? w)
    .join(" ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** `<subproject>: gates could not be read: <ids and JSON, often thousands of
 *  characters>` — coord's own read trouble, which it lists before the reason. */
const UNREAD_REASON = /^([\s\S]*?): [a-z_]+ could not be read: /;
const NO_VERDICT =
  /^(\d+) of (\d+) member subproject\(s\) have no readable verdict$/;

export interface TopicReason {
  text: string;
  /** The subproject `text` names, when coord gave no usable reason with it. */
  subproject: string | null;
}

/** Why the topic stands where it does, in words that fit a row. */
export function topicReason(
  t: Parameters<typeof deriveTopicStatus>[0]
): TopicReason | null {
  const { reason } = deriveTopicStatus(t);
  if (!reason) return null;
  const unread = UNREAD_REASON.exec(reason);
  if (unread?.[1]) {
    const holds = t.headline === "needs_you" || t.headline === "stalled";
    return {
      text: `${holds ? "Held up by" : "In"}: ${unread[1]}`,
      subproject: unread[1],
    };
  }
  const none = NO_VERDICT.exec(reason);
  if (none)
    return {
      text: `${none[1]} of ${none[2]} confirmed could not be read`,
      subproject: null,
    };
  if (t.headline === null || t.headline === undefined)
    return { text: "Not checked yet", subproject: null };
  if (reason === "no confirmed member subproject yet")
    return { text: "No confirmed subproject yet", subproject: null };
  return { text: reason, subproject: null };
}

/** How coord's reasons begin. A title can hold a colon of its own. */
const REASON =
  /: (?:an operator question is waiting: |gate `|session |no member session |coord could not |the subproject has |nothing is live |cannot tell whether |the dependency of |[a-z_]+ could not be read: )/;

/** The subproject `<title>: <reason>` names: its text up to the reason, or up
 *  to the first colon where the reason is not one of those. */
function namedSubproject(topReason: string): string {
  const known = topReason.search(REASON);
  const at = known >= 0 ? known : topReason.indexOf(": ");
  return at >= 0 ? topReason.slice(0, at) : topReason;
}

/**
 * What holds the topic up: the one subproject coord names. Its reason is left
 * out, which differs from one check to the next. Two subprojects with one
 * title are one here, so a count of them stays a minimum. `null` for a topic
 * that is not held up.
 */
export function blockerKey(t: TopicSummary): string | null {
  if ((t.headline !== "needs_you" && t.headline !== "stalled") || !t.top_reason)
    return null;
  return `${t.headline}:${namedSubproject(t.top_reason)}`;
}

/** How many topics each hold-up holds. */
export function blockerReach(
  topics: readonly TopicSummary[]
): Map<string, number> {
  const reach = new Map<string, number>();
  for (const t of topics) {
    const key = blockerKey(t);
    if (key !== null) reach.set(key, (reach.get(key) ?? 0) + 1);
  }
  return reach;
}

/** Proposed, and nothing has confirmed it. */
export function isUnconfirmed(t: Pick<TopicSummary, "status">): boolean {
  return t.status === "proposed";
}

const KIND_ORDER: readonly TopicHeadlineKind[] = [
  "needs_you",
  "stalled",
  "unknown",
  "working",
  "waiting",
  "done",
];

/**
 * Most pressing first: by headline, then the hold-up behind the most topics
 * (its topics together), then confirmed before unconfirmed, then the largest.
 * Not by last activity: one busy subproject gives its time to every topic it
 * is in, so that order says little.
 */
export function sortTopics(
  topics: readonly TopicSummary[],
  reach: ReadonlyMap<string, number>
): TopicSummary[] {
  const keyed = topics.map((t) => {
    const blocker = blockerKey(t) ?? "";
    return {
      t,
      rank: KIND_ORDER.indexOf(deriveTopicStatus(t).kind),
      blocker,
      held: reach.get(blocker) ?? 0,
    };
  });
  keyed.sort(
    (a, b) =>
      a.rank - b.rank ||
      b.held - a.held ||
      a.blocker.localeCompare(b.blocker) ||
      Number(isUnconfirmed(a.t)) - Number(isUnconfirmed(b.t)) ||
      (b.t.subprojects_total ?? -1) - (a.t.subprojects_total ?? -1) ||
      a.t.slug.localeCompare(b.t.slug)
  );
  return keyed.map((k) => k.t);
}

/** One topic for each hold-up, in the order given: the first of each. */
export function onePerBlocker(topics: readonly TopicSummary[]): TopicSummary[] {
  const seen = new Set<string>();
  return topics.filter((t) => {
    const key = blockerKey(t);
    if (key === null) return true;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** How many different hold-ups the topics that need the operator name. */
export function needsYouBlockers(topics: readonly TopicSummary[]): number {
  return onePerBlocker(topics.filter((t) => inTopicTab(t, "needs_you"))).length;
}

export function matchesTopic(t: TopicSummary, needle: string): boolean {
  return [t.title, t.slug, t.summary ?? "", readableTitle(t)].some((s) =>
    s.toLowerCase().includes(needle)
  );
}

/** The oldest roll-up among the topics, or `null` when none has one. */
export function oldestCheck(
  topics: readonly Pick<TopicSummary, "last_rollup_as_of">[]
): string | null {
  let oldest: string | null = null;
  for (const { last_rollup_as_of: at } of topics) {
    if (at && (oldest === null || Date.parse(at) < Date.parse(oldest)))
      oldest = at;
  }
  return oldest;
}

// ─────────────────────────────── opened row ───────────────────────────────

/**
 * The member subprojects that explain the topic's state: those that need the
 * operator, then the stalled ones, then for an unknown topic the unknown ones.
 * Only confirmed members count towards a topic's state. The one the row names comes
 * first among its like.
 */
export function stuckMembers(
  members: readonly TopicMember[],
  kind: TopicHeadlineKind,
  /** The topic's raw `top_reason`: `<subproject title>: <reason>`. */
  topReason: string | null
): TopicMember[] {
  const order = ["needs_you", "stalled"];
  if (kind === "unknown") order.push("unknown");
  const rank = (m: TopicMember) => order.indexOf(deriveMemberHeadline(m).kind);
  const isNamed = (m: TopicMember) =>
    Number(
      !!m.subproject_title && !!topReason?.startsWith(`${m.subproject_title}: `)
    );
  return members
    .filter((m) => m.state === "confirmed" && rank(m) >= 0)
    .sort((a, b) => rank(a) - rank(b) || isNamed(b) - isNamed(a));
}

/** What to say when no member explains the state the last check found. */
export function noneStuckText(
  members: readonly TopicMember[],
  checked: boolean
): string {
  const confirmed = members.filter((m) => m.state === "confirmed");
  if (confirmed.length === 0) return "It has no confirmed subproject.";
  const unread = confirmed.filter(
    (m) => deriveMemberHeadline(m).kind === "unknown"
  ).length;
  return unread > 0
    ? `None of those that could be read is held up now; ${unread} could not be read.`
    : `None of its subprojects is held up now.${checked ? " The list shows the last check." : ""}`;
}

/** The reasons worth reading, what only the operator can do first. coord's own
 *  read trouble is not one of them. */
export function usefulReasons(
  reasons: readonly SubprojectReason[]
): SubprojectReason[] {
  const rest = reasons.filter((r) => r.kind !== "source_unreadable");
  return [
    ...rest.filter((r) => r.kind === "needs_operator"),
    ...rest.filter((r) => r.kind !== "needs_operator"),
  ];
}

const QUESTION_PREFIX = "an operator question is waiting: ";

export function reasonText(r: Pick<SubprojectReason, "summary">): string {
  return r.summary.startsWith(QUESTION_PREFIX)
    ? `A question for you: ${r.summary.slice(QUESTION_PREFIX.length)}`
    : r.summary.charAt(0).toUpperCase() + r.summary.slice(1);
}

const REF_ACTION: Readonly<Record<string, string>> = {
  question: "Answer",
  gate: "Open the gate",
  session: "Open the session",
  subproject: "Open that subproject",
  work_unit: "Open the work unit",
  pr: "Open the pull request",
};

/** Where to act on a reason: its first reference that opens somewhere. */
export function reasonLink(refs: readonly SubprojectRef[]): {
  href: string;
  text: string;
  external: boolean;
  /** The question it leads to, when it is one. */
  question: string | null;
} | null {
  for (const ref of refs) {
    const target = refTarget(ref);
    if (target.kind === "none") continue;
    return {
      href: target.href,
      text: REF_ACTION[ref.type] ?? "Open",
      external: target.kind === "external",
      question: ref.type === "question" ? ref.id : null,
    };
  }
  return null;
}
