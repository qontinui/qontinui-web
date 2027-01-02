/**
 * Why coord says that a session group stands still, in plain sentences, and
 * what it says waits for the operator.
 *
 * Coord's own texts name gates and states of its code. Only the shapes that
 * are known here become a sentence; a text with machine data in it never does.
 */

import { planTitle } from "@/app/(app)/admin/coord/plans/planList";
import { kindWords } from "@/components/admin/coord/plan-progress/conditionWords";
import {
  askHref,
  gateHref,
  planHref,
} from "@/components/admin/coord/plan-progress/links";
import type { Ask } from "@/components/admin/coord/plan-progress/types";
import {
  capitalised,
  listWords,
  repoName,
  shortened,
  withoutMarks,
} from "@/components/admin/coord/plan-progress/words";
import type {
  SubprojectDetailResponse,
  SubprojectReason,
  SubprojectRef,
} from "@/lib/api/operations/coordSubprojects";
import {
  calledWords,
  gateName,
  partReadWords,
  sessionOf,
  standsStill,
  wasRead,
} from "./groupMembers";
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

const SHOULD_GO_ON = "session that should have gone on with it";
/** Coord's words for a start that will not come any more. */
export const LOST_START: Readonly<Record<string, string | undefined>> = {
  cancelled: `a ${SHOULD_GO_ON} was called off`,
  spawn_failed: `a ${SHOULD_GO_ON} never started`,
  expired: `the start of a ${SHOULD_GO_ON} has expired`,
  expired_pending_sweep: `the start of a ${SHOULD_GO_ON} has expired`,
};

type Words = (r: SubprojectReason, detail: SubprojectDetailResponse) => string;

const lostStart: Words = ({ detail }) => {
  const state = detail?.continuation_state;
  return (
    (typeof state === "string" && Object.hasOwn(LOST_START, state)
      ? LOST_START[state]
      : undefined) ?? "no session went on with it when one should have"
  );
};

/** Coord names the pull request only when that is what can never land. */
const neverHappens: Words = ({ refs }) => {
  const [repo, number] = refs.find((r) => r.type === "pr")?.id.split("#") ?? [];
  return repo && number
    ? `it waits for #${number} in ${repoName(repo)}, which was closed without landing`
    : "it waits for something that can no longer happen";
};

const stuckSession: Words = ({ refs }, detail) => {
  const ids = refs.filter((r) => r.type === "session").map((r) => r.id);
  const still = detail.sessions
    ?.filter((s) => ids.includes(s.agent_session_id ?? ""))
    .map((s) => standsStill(s.session_status))
    .find((words) => words !== null);
  return `one of its sessions ${still ?? "is stuck"}`;
};

const WORDS: Readonly<Record<string, Words | undefined>> = {
  continuation_not_running: lostStart,
  gate_unsatisfiable: neverHappens,
  gate_should_have_fired: () =>
    "it has waited for something longer than it should",
  gate_failed_unreplaced: () =>
    "what it waited for failed, and nothing took its place",
  gate_dependency_unowned: () => "it waits for work that nobody is doing",
  abandoned: () => "its work is not finished, and no session is on it",
  session_stuck: stuckSession,
  finish_undeclared: () =>
    "one of its sessions ended without saying whether its work is finished",
};

const MACHINE_TEXT = /[{}<>]|https?:\/\//;
/** The whole of it stands under "Details". */
const MOST_NOTE = 240;

const wordsFor = (kind: string) =>
  Object.hasOwn(WORDS, kind) ? WORDS[kind] : undefined;

function noteWords(summary: string): string {
  const note = withoutMarks(summary);
  return note === "" || MACHINE_TEXT.test(note)
    ? "This page has no words for the reason."
    : `Coord's note: “${shortened(note, MOST_NOTE)}”`;
}

/** A whole sentence for a group that nothing moves. */
export function reasonSentence(
  reason: SubprojectReason,
  detail: SubprojectDetailResponse
): string {
  const words = wordsFor(reason.kind);
  return words
    ? `Nothing moves this group: ${words(reason, detail)}.`
    : `Nothing moves this group. ${noteWords(reason.summary)}`;
}

/** Coord's own label for a gate that nobody gave a name. */
const LABEL_OF_IDS = /^(\w+) gate [0-9a-f]{8}/;

const gateLabelWords = (label: string): string => {
  const kind = LABEL_OF_IDS.exec(label)?.[1];
  return kind === undefined ? label : kindWords(kind).line;
};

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
            : gate
              ? gateName(gate)
              : gateLabelWords(ref.label),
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
  /** Coord's own texts for it, as they are. */
  raw: string[];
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
  questions: "the questions for you",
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
      const gate = detail.gates?.find((g) => g.gate_id === id);
      return {
        words: gate ? gateName(gate) : "the gate",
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
        words: calledWords(sessionOf(detail, id)),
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

/** The reason as a sentence that claims nothing about the whole group. */
export function reasonAlone(
  reason: SubprojectReason,
  detail: SubprojectDetailResponse
): string {
  const { kind, summary } = reason;
  const words = wordsFor(kind)?.(reason, detail);
  if (words) return `${capitalised(words)}.`;
  const other = Object.hasOwn(OTHER_REASONS, kind) ? OTHER_REASONS[kind] : null;
  return other ?? noteWords(summary);
}

/** What these are, where a person can open them. */
export const linksOf = (
  refs: readonly SubprojectRef[],
  detail: SubprojectDetailResponse,
  details: SubprojectReason["detail"] = null
): ReasonLink[] =>
  refs
    .map((ref) => linkOf(ref, details, detail))
    .filter((l): l is ReasonLink => l !== null);

/** Each reason once, with all that it is about. Failed checks come last. */
function reasonsOf(detail: SubprojectDetailResponse): CheckReason[] {
  const reasons = new Map<string, CheckReason>();
  for (const reason of detail.verdict?.reasons ?? []) {
    const words = reasonAlone(reason, detail);
    const same = reasons.get(words) ?? {
      kind: reason.kind,
      words,
      links: [],
      raw: [],
    };
    for (const link of linksOf(reason.refs, detail, reason.detail))
      if (!same.links.some((l) => l.href === link.href)) same.links.push(link);
    const raw = reason.summary.trim();
    if (raw !== "" && !same.raw.includes(raw)) same.raw.push(raw);
    reasons.set(words, same);
  }
  return [...reasons.values()].sort(
    (a, b) => Number(failedCheck(a)) - Number(failedCheck(b))
  );
}

/** Something can wait for the operator here that coord did not see. */
export const asksMayBeMissing = (detail: SubprojectDetailResponse): boolean =>
  !wasRead(detail, "questions") || !wasRead(detail, "gates");

/** A person closed the group: coord then calls it done, whatever is open. */
const CLOSED_BY_HAND: Readonly<Record<string, string | undefined>> = {
  done: "was marked as done",
  archived: "was archived",
};

/** What coord's own check calls the group, how much it read, and why. */
export function groupCheck(detail: SubprojectDetailResponse): GroupCheck {
  const { verdict } = detail;
  const part = partReadWords(detail);
  const unread = [
    ...new Set(
      (verdict?.sources ?? [])
        .filter((s) => s.state !== "read" && !(part && s.source === "gates"))
        .map((s) =>
          s.source === "gates" ? "all of its gates" : SOURCES[s.source]
        )
    ),
  ].filter((s): s is string => s !== undefined);
  const headline = headlineKindOf(verdict?.headline) ?? "unknown";
  const byHand = CLOSED_BY_HAND[detail.subproject.status];
  const says =
    headline === "done" && byHand !== undefined
      ? `only says that this group ${byHand}`
      : CHECK_SAYS[headline];
  const notRead =
    unread.length > 0 ? `could not read ${listWords(unread)}` : "";
  return {
    sentence: `The automatic check ${says}.`,
    unread: part
      ? `It read the gates of ${part}${notRead && `, and ${notRead}`}.`
      : notRead
        ? `It ${notRead}.`
        : null,
    reasons: reasonsOf(detail),
  };
}
