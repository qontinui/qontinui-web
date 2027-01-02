/**
 * Why coord says that a session group stands still, in plain sentences, and
 * what it says waits for the operator.
 *
 * Coord's own texts name gates and states of its code. Only the shapes that
 * are known here become a sentence; a text with machine data in it never does.
 */

import { planTitle } from "@/app/(app)/admin/coord/plans/planList";
import {
  askHref,
  gateHref,
  planHref,
} from "@/components/admin/coord/plan-progress/links";
import type { Ask } from "@/components/admin/coord/plan-progress/types";
import {
  listWords,
  repoName,
  withoutMarks,
} from "@/components/admin/coord/plan-progress/words";
import type {
  SubprojectDetailResponse,
  SubprojectReason,
  SubprojectRef,
} from "@/lib/api/operations/coordSubprojects";
import { partReadWords, sessionOf } from "./groupMembers";
import {
  githubPrUrl,
  headlineKindOf,
  SUBPROJECT_HEADLINE_LABEL,
} from "./subprojectStatus";

/** The check itself failed: this says nothing about the group. */
const FAILED_CHECKS: ReadonlySet<string> = new Set([
  "source_unreadable",
  "undetermined",
]);

export const failedCheck = (r: Pick<SubprojectReason, "kind">): boolean =>
  FAILED_CHECKS.has(r.kind);

const PULL_REQUEST = /\b([\w.-]+\/[\w.-]+)#(\d+)/;

function lostStart(summary: string): string {
  if (summary.includes("cancelled"))
    return "a session that should have gone on with it was called off";
  return /FAILED|never started/.test(summary)
    ? "a session that should have gone on with it never started"
    : "no session went on with it when one should have";
}

function neverHappens(summary: string): string {
  const pr = PULL_REQUEST.exec(summary);
  return pr && summary.includes("closed without landing")
    ? `it waits for #${pr[2]} in ${repoName(pr[1] ?? "")}, which was closed without landing`
    : "it waits for something that can no longer happen";
}

const WORDS: Readonly<
  Record<string, ((summary: string) => string) | undefined>
> = {
  continuation_not_running: lostStart,
  gate_unsatisfiable: neverHappens,
  gate_should_have_fired: () =>
    "it has waited for something longer than it should",
  gate_failed_unreplaced: () =>
    "what it waited for failed, and nothing took its place",
  gate_dependency_unowned: () => "it waits for work that nobody is doing",
  abandoned: () => "its work is not finished, and no session is on it",
  session_stuck: () => "one of its sessions is stuck",
  finish_undeclared: () =>
    "one of its sessions ended without saying whether its work is finished",
};

const MACHINE_TEXT = /[{}<>]|https?:\/\//;

const wordsFor = (kind: string) =>
  Object.hasOwn(WORDS, kind) ? WORDS[kind] : undefined;

function noteWords(summary: string): string {
  const note = withoutMarks(summary);
  return note === "" || MACHINE_TEXT.test(note)
    ? "This page has no words for the reason."
    : `Coord's note: “${note}”`;
}

/** A whole sentence for a group that nothing moves. */
export function reasonSentence({ kind, summary }: SubprojectReason): string {
  const words = wordsFor(kind);
  return words
    ? `Nothing moves this group: ${words(summary)}.`
    : `Nothing moves this group. ${noteWords(summary)}`;
}

const QUESTION = /^an operator question is waiting:\s*/;

/** What the verdict says waits for the operator: open questions and approvals. */
export function asksInVerdict(detail: SubprojectDetailResponse): Ask[] {
  return (detail.verdict?.reasons ?? [])
    .filter((r) => r.kind === "needs_operator")
    .flatMap((r) => {
      const ref = r.refs.find(
        (x) => x.type === "question" || x.type === "gate"
      );
      if (ref === undefined) return [];
      const question = ref.type === "question";
      const gate = detail.gates?.find((g) => g.gate_id === ref.id);
      return [
        {
          kind: question ? ("question" as const) : ("approval" as const),
          text: question
            ? r.summary.replace(QUESTION, "")
            : (gate?.phase_name ?? ref.label),
          question_id: question ? ref.id : null,
          gate_id: question ? null : ref.id,
          phase_name: gate?.phase_name ?? null,
          since: null,
        },
      ];
    });
}

// ---------------------------------------------------------------------------
// The automatic check
// ---------------------------------------------------------------------------

export interface CheckReason {
  kind: string;
  words: string;
  links: ReasonLink[];
}

/** What a reason is about, where a person can open it. */
export interface ReasonLink {
  words: string;
  href: string;
  /** What the check says of another group, when the reason lies there. */
  headline?: string;
}

export interface GroupCheck {
  sentence: string;
  /** What it did not read; null when it read everything. */
  unread: string | null;
  reasons: CheckReason[];
}

const CHECK_SAYS = {
  stalled: "calls this group stalled",
  needs_you: "says that this group needs you",
  waiting: "says that this group waits",
  working: "says that this group is being worked on",
  done: "says that nothing is open in this group",
  unknown: "could not say how this group stands",
} as const;

const OTHER_REASONS: Readonly<Record<string, string | undefined>> = {
  needs_operator: "Something waits for you.",
  source_unreadable: "A part of it could not be read.",
  undetermined: "Whether anything moves a part of it is not known.",
};

const SOURCES: Readonly<Record<string, string | undefined>> = {
  gates: "its gates",
  sessions: "its sessions",
  work_units: "its plans",
  questions: "its questions",
  pull_requests: "its pull requests",
  prs: "its pull requests",
};

const SLUG = /^[a-z0-9]+(?:-+[a-z0-9]+)+$/;

function otherGroup(
  { id, label }: SubprojectRef,
  details: SubprojectReason["detail"]
): ReasonLink {
  const kind =
    details?.other_subproject === id
      ? headlineKindOf(details.other_headline)
      : null;
  return {
    words: withoutMarks(label) || "the other group",
    href: `/admin/coord/subprojects/${encodeURIComponent(id)}`,
    ...(kind !== null && {
      headline: SUBPROJECT_HEADLINE_LABEL[kind].toLowerCase(),
    }),
  };
}

function linkOf(
  ref: SubprojectRef,
  details: SubprojectReason["detail"],
  detail: SubprojectDetailResponse
): ReasonLink | null {
  const { type, id, label } = ref;
  switch (type) {
    case "gate": {
      const name = detail.gates?.find((g) => g.gate_id === id)?.phase_name;
      return {
        words: withoutMarks(name ?? "") || "the gate",
        href: gateHref(id),
      };
    }
    case "question":
      return {
        words: "the question",
        href: askHref({ question_id: id, gate_id: null }),
      };
    case "session":
      return {
        words: sessionOf(detail, id).name ?? "the session",
        href: `/sessions/${encodeURIComponent(id)}`,
      };
    case "work_unit": {
      const unit = detail.work_units?.find((u) => u.work_unit_id === id);
      if (unit)
        return {
          words: withoutMarks(planTitle(unit.title, unit.slug)),
          href: planHref(unit.slug),
        };
      return SLUG.test(label) ? { words: label, href: planHref(label) } : null;
    }
    case "subproject":
      return otherGroup(ref, details);
    case "pr": {
      const href = githubPrUrl(id);
      const [repo = "", number] = id.split("#");
      return href === null
        ? null
        : { words: `#${number} in ${repoName(repo)}`, href };
    }
    default:
      return null;
  }
}

function reasonAlone({ kind, summary }: SubprojectReason): string {
  const words = wordsFor(kind)?.(summary);
  if (words) return `${words.charAt(0).toUpperCase()}${words.slice(1)}.`;
  const other = Object.hasOwn(OTHER_REASONS, kind) ? OTHER_REASONS[kind] : null;
  return other ?? noteWords(summary);
}

/** Each reason once, with all that it is about. Failed checks come last. */
function reasonsOf(detail: SubprojectDetailResponse): CheckReason[] {
  const reasons = new Map<string, CheckReason>();
  for (const reason of detail.verdict?.reasons ?? []) {
    const words = reasonAlone(reason);
    const same = reasons.get(words) ?? { kind: reason.kind, words, links: [] };
    for (const ref of reason.refs) {
      const link = linkOf(ref, reason.detail, detail);
      if (link && !same.links.some((l) => l.href === link.href))
        same.links.push(link);
    }
    reasons.set(words, same);
  }
  return [...reasons.values()].sort(
    (a, b) => Number(failedCheck(a)) - Number(failedCheck(b))
  );
}

/** What coord's own check calls the group, how much it read, and why. */
export function groupCheck(detail: SubprojectDetailResponse): GroupCheck {
  const { verdict } = detail;
  const part = partReadWords(detail);
  const unread = [
    ...new Set(
      (verdict?.sources ?? [])
        .filter((s) => s.state !== "read")
        .map((s) =>
          s.source === "gates" ? "all of its gates" : SOURCES[s.source]
        )
    ),
  ].filter((s): s is string => s !== undefined);
  const headline = headlineKindOf(verdict?.headline) ?? "unknown";
  return {
    sentence: `The automatic check ${CHECK_SAYS[headline]}.`,
    unread: part
      ? `It read the gates of ${part}.`
      : unread.length > 0
        ? `It could not read ${listWords(unread)}.`
        : null,
    reasons: reasonsOf(detail),
  };
}
