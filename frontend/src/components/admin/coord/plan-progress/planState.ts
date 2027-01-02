/**
 * The state of a plan: one mark, one sentence, one line of detail.
 *
 * `planStateOf` is the only place that decides it, for the plan's own page
 * and for a plan's line on the page of a group. The rules run in the order of
 * the table in plan
 * `2027-01-02-the-subproject-page-shows-how-far-its-plan-got`; the first that
 * applies wins. A rule that needs a part nobody could read ends the search
 * with "Not known". Red says that the operator must act, or that nothing is
 * set to start the plan.
 */

import { describePlanStatus } from "@/components/admin/coord/planStatus";
import { didNotStartWords, dueWords, type Outlook } from "./outlook";
import type { ConfirmedPhases } from "./phaseProof";
import type { FailedStart } from "./starts";
import {
  ago,
  everyPhaseConfirmed,
  moreWords,
  notConfirmedWords,
  progressWords,
  unfinishedWords,
  type OpenAsk,
  type PlanFacts,
  type UnfinishedPullRequest,
} from "./planFacts";
import {
  CHECKED,
  DOCUMENT_BADGE,
  DOCUMENT_WORDS,
  type DocumentSays,
  type StatusKind,
} from "./statusWords";
import { unreadPlansWords } from "./waitWords";
import {
  inSentence,
  agoWords,
  askedWords,
  counted,
  HOUR,
  MINUTE,
  spanWords,
} from "./words";

export type PlanStateKind =
  | "reading"
  | "not_known"
  | "needs_you"
  | "shipped"
  | "marked_shipped"
  | "closed"
  | "working"
  | "start_due"
  | "waiting"
  | "waits_then_stops"
  | "pull_request_open"
  | "did_not_start"
  | "cannot_go_on"
  | "blocked"
  | "needs_closing"
  | "says_finished"
  | "stopped"
  | "in_progress"
  | "put_back"
  | "not_started"
  | "unknown_status";

export type Tone = "red" | "amber" | "grey" | "green";

/** What the page offers to do about it. */
export type PlanAction =
  /** Start a session that goes on with the work. */
  | "go_on"
  /** The same, while what the plan waits for can still happen: then it is not
   *  the main thing to do. */
  | "go_on_anyway"
  /** Start a session that checks and closes the plan. */
  | "check_and_close";

export interface PlanState {
  kind: PlanStateKind;
  tone: Tone;
  /** One to four words. */
  badge: string;
  sentence: string;
  /** At most four more sentences, the most useful first. */
  detail: string[];
  action: PlanAction | null;
}

const LOOK: Record<PlanStateKind, readonly [Tone, string, PlanAction | null]> =
  {
    reading: ["grey", "Reading", null],
    not_known: ["amber", "Not known", null],
    needs_you: ["red", "Needs you", null],
    shipped: ["green", "Shipped", null],
    marked_shipped: ["amber", "Marked shipped", "check_and_close"],
    closed: ["grey", "Closed", null],
    working: ["grey", "Working", null],
    start_due: ["grey", "Start is due", null],
    waiting: ["amber", "Waiting", null],
    waits_then_stops: ["amber", "Waits, then stops", "go_on_anyway"],
    pull_request_open: ["amber", "Pull request open", "go_on_anyway"],
    did_not_start: ["red", "Did not start", "go_on"],
    cannot_go_on: ["red", "Cannot go on", "go_on"],
    blocked: ["red", "Blocked", "go_on"],
    needs_closing: ["grey", "Only needs closing", "check_and_close"],
    says_finished: ["grey", "Says it is finished", "check_and_close"],
    stopped: ["red", "Stopped", "go_on"],
    in_progress: ["amber", "In progress", "go_on"],
    put_back: ["grey", "Put back", "go_on"],
    not_started: ["grey", "Not started", "go_on"],
    unknown_status: ["amber", "Status not known", null],
  };

/** The usual colour and the word of a state. */
export function lookOf(kind: PlanStateKind): Pick<PlanState, "tone" | "badge"> {
  const [tone, badge] = LOOK[kind];
  return { tone, badge };
}

/** The word of a state and its sentence; a word that the sentence holds is
 *  not said twice. */
export function stateWords({ badge, sentence }: PlanState): string {
  return sentence.toLowerCase().includes(badge.toLowerCase())
    ? sentence
    : `${badge}. ${sentence}`;
}

const MOST_DETAIL = 4;

interface Draft {
  sentence: string;
  detail?: (string | null | false)[];
  tone?: Tone;
  badge?: string;
  action?: PlanAction;
}

function state(kind: PlanStateKind, draft: Draft): PlanState {
  const [tone, badge, action] = LOOK[kind];
  return {
    kind,
    tone: draft.tone ?? tone,
    badge: draft.badge ?? badge,
    sentence: draft.sentence,
    detail: (draft.detail ?? [])
      .filter((d): d is string => !!d)
      .slice(0, MOST_DETAIL),
    action: draft.action ?? action,
  };
}

// ---------------------------------------------------------------------------
// 1 and 2: what needs the operator, and what nobody knows
// ---------------------------------------------------------------------------

const ASKED: Record<OpenAsk["kind"], readonly [string, string]> = {
  question: ["It waits for your answer:", "After your answer,"],
  approval: ["It waits for your approval:", "If you approve it,"],
  job: ["It waits for something you have to do:", "When you have done it,"],
};

function needsYou(
  f: PlanFacts,
  ask: OpenAsk,
  others: readonly OpenAsk[]
): PlanState {
  const [waits, then] = ASKED[ask.kind];
  const since = f.status?.since ?? null;
  const over =
    f.status?.kind === "shipped"
      ? "Marked shipped"
      : f.status?.kind === "replaced" || f.status?.kind === "given_up"
        ? "Closed"
        : null;
  const lead = over
    ? waits.replace(/^It/, `${over}${ago(since, f.now)}, but it still`)
    : waits;
  return state("needs_you", {
    sentence: ask.text
      ? `${lead} “${askedWords(ask.text, 200)}”`
      : `${lead} something that has no text.`,
    detail: [
      ask.since !== null &&
        `It has waited for you for ${spanWords(f.now - ask.since)}.`,
      ask.then === "session" && `${then} a session is set to start.`,
      ask.then === "session_with_others" &&
        `${then} other things must happen too before a session starts.`,
      ask.then === "nothing" &&
        (f.outlook?.kind === "will_start"
          ? f.outlook.sentence
          : f.outlook?.kind === "due"
            ? "Another session is due to start."
            : "Nothing is set to start afterwards."),
      others.length > 0 &&
        `${counted(others.length, "more thing waits", "more things wait")} for you.`,
      f.asksUnread &&
        f.reading === null &&
        "Whether anything else waits for you could not be read.",
      f.confirmed !== null && progressWords(f.confirmed),
    ],
  });
}

const PART_WORDS = {
  record: "Its record could not be read.",
  gates: "What it waits for could not be read.",
  asks: "Whether it waits for you could not be read.",
  proof: "Whether its phases are confirmed could not be read.",
  pull_requests: "Its pull requests could not be read.",
  working: "Whether a session works on it now could not be read.",
  last_change: "When it last changed could not be read.",
} as const;

function notKnown(f: PlanFacts, part: keyof typeof PART_WORDS): PlanState {
  if (f.reading !== null) return state("reading", { sentence: f.reading });
  const known = [
    f.status !== null &&
      f.status.kind !== "none" &&
      `Its status is ${f.status.kind === "vetted" ? CHECKED : `“${describePlanStatus(f.status.word).label}”`}.`,
    f.confirmed !== null && progressWords(f.confirmed),
    f.outlook?.kind === "none" && "Nothing is set to start it.",
  ].filter(Boolean);
  return state("not_known", {
    sentence: `Cannot tell how this plan stands. ${PART_WORDS[part]}`,
    detail: known.length > 0 ? [`Known: ${known.join(" ")}`] : [],
  });
}

// ---------------------------------------------------------------------------
// 3 to 5: plans that coord keeps as over
// ---------------------------------------------------------------------------

/** What is missing before "Shipped" can be believed; null when nothing is. */
function doubtAboutShipped(
  confirmed: ConfirmedPhases,
  unfinished: readonly UnfinishedPullRequest[],
  outlook: Outlook
): string | null {
  if (confirmed.declared > 0 && !everyPhaseConfirmed(confirmed))
    return notConfirmedWords(confirmed);
  const [first] = unfinished;
  if (first)
    return unfinished.length > 1
      ? `${unfinished.length} of its pull requests are not known to have landed`
      : first.open
        ? `${first.name ?? "a pull request"} is still open`
        : `whether ${first.name ?? "every pull request"} has landed is not known`;
  if (outlook.kind === "will_start" || outlook.kind === "due")
    return "a session is still set to start for it";
  // What can no longer happen holds nobody up after the work was shipped.
  if (outlook.kind === "waits_only") return "it still waits for something";
  return everyPhaseConfirmed(confirmed)
    ? null
    : "it names no phases, so nothing confirms it";
}

/** A session is at work on a plan that coord keeps as over. */
function workedOn({ working, now }: PlanFacts): string | false {
  if (!working?.length) return false;
  const [only] = working;
  return working.length === 1
    ? `But ${inSentence(only?.name) ?? "a session"} reported work on it ${lastReportOf(working, now)}.`
    : `But ${working.length} sessions report work on it. The last report was ${lastReportOf(working, now)}.`;
}

/** When the newest report of these sessions came. */
function lastReportOf(
  working: NonNullable<PlanFacts["working"]>,
  now: number
): string {
  const newest = working.reduce<number | null>(
    (at, w) => (w.at !== null && (at === null || w.at > at) ? w.at : at),
    null
  );
  return newest === null ? "within the last hour" : agoWords(newest, now);
}

function shippedState(f: PlanFacts): PlanState {
  const { confirmed, unfinished, outlook } = f;
  if (outlook === null) return notKnown(f, "gates");
  if (confirmed === null) return notKnown(f, "proof");
  if (unfinished === null) return notKnown(f, "pull_requests");
  const doubt = doubtAboutShipped(confirmed, unfinished, outlook);
  const when = ago(f.status?.since ?? null, f.now);
  const detail = [workedOn(f), progressWords(confirmed)];
  return doubt === null
    ? state("shipped", { sentence: `Shipped${when}.`, detail })
    : state("marked_shipped", {
        sentence: `Marked shipped${when}, but ${doubt}.`,
        detail,
      });
}

function closedState(f: PlanFacts, replaced: boolean): PlanState {
  if (f.outlook === null) return notKnown(f, "gates");
  const { kind } = f.outlook;
  const starts = kind === "will_start" || kind === "due";
  const because = replaced
    ? ": another plan replaced it"
    : f.status?.word === "obsolete"
      ? ": it is no longer needed"
      : "";
  return state("closed", {
    sentence: `Closed${ago(f.status?.since ?? null, f.now)}${because}.`,
    detail: [
      starts && "But a session is still set to start for it.",
      kind === "waits_only" && "But it still waits for something.",
      workedOn(f),
      !!f.unfinished?.some((p) => p.open) && unfinishedWords(f.unfinished),
      f.confirmed !== null && progressWords(f.confirmed),
    ],
  });
}

// ---------------------------------------------------------------------------
// 6 to 9: plans that move
// ---------------------------------------------------------------------------

function workingState(
  f: PlanFacts,
  working: NonNullable<PlanFacts["working"]>
): PlanState {
  const [first] = working;
  const when = lastReportOf(working, f.now);
  return state("working", {
    sentence:
      working.length === 1
        ? `${first?.name ?? "A session"} reported work on it ${when}.`
        : `${working.length} sessions report work on it. The last report was ${when}.`,
    detail: moreWords(f),
  });
}

const textSays = ({ documentSays }: PlanFacts) =>
  documentSays !== null && `${DOCUMENT_WORDS[documentSays]}.`;

/** What else is said of a plan whose state is about something else. */
const alsoWords = (f: PlanFacts) => [
  f.status?.kind === "blocked" &&
    ["It is marked as blocked.", f.blockedBecause].filter(Boolean).join(" "),
  textSays(f),
];

/** The states of a plan that waits for something, or whose start is due. */
function outlookState(f: PlanFacts, outlook: Outlook): PlanState | null {
  const also = [
    // Another start of this plan was lost, and nothing else says so.
    f.failedStart !== null && didNotStartWords(f.failedStart, f.now),
    ...alsoWords(f),
  ];
  switch (outlook.kind) {
    case "due":
      return state("start_due", {
        sentence: dueWords(outlook.start, f.now),
        tone: f.now - outlook.start.since > HOUR ? "amber" : "grey",
        detail: [...also, ...moreWords(f)],
      });
    case "will_start":
      return state("waiting", {
        sentence: outlook.sentence,
        detail: [
          f.untouched === true && "No work is recorded yet.",
          ...also,
          ...moreWords(f),
        ],
      });
    case "waits_only":
      return state("waits_then_stops", {
        sentence: outlook.sentence,
        detail: [outlook.lost, ...also, ...moreWords(f)],
      });
    case "cannot":
    case "none":
      return null;
  }
}

// ---------------------------------------------------------------------------
// 10 to 17: plans that nothing is set to start
// ---------------------------------------------------------------------------

function didNotStart(f: PlanFacts, failed: FailedStart): PlanState {
  const [progress, ...others] = moreWords(f);
  return state("did_not_start", {
    sentence: didNotStartWords(failed, f.now),
    detail: [progress ?? false, "Nothing else is set to start one.", ...others],
  });
}

function blockedState(f: PlanFacts): PlanState {
  return state("blocked", {
    sentence: `Marked as blocked${ago(f.status?.since ?? null, f.now)}, and nothing is set to start it.`,
    detail: [
      f.blockedBecause,
      textSays(f),
      ...moreWords(f, { withAge: false }),
    ],
    ...(f.confirmed !== null && everyPhaseConfirmed(f.confirmed)
      ? { action: "check_and_close" }
      : {}),
  });
}

/** Its text says it is over, and coord still has it in progress. */
function saysFinished(f: PlanFacts, says: DocumentSays): PlanState {
  const { confirmed } = f;
  const but =
    says !== "finished" || confirmed === null
      ? "but it is still open here"
      : confirmed.declared === 0
        ? "but it names no phases, so nothing confirms it"
        : `but ${notConfirmedWords(confirmed)}`;
  return state("says_finished", {
    badge: DOCUMENT_BADGE[says],
    sentence: `${DOCUMENT_WORDS[says]}, ${but}.`,
    detail: [
      "Nothing is set to start it.",
      f.outlook?.kind === "cannot" && f.outlook.sentence,
      says !== "finished" && confirmed !== null && progressWords(confirmed),
      !!f.unfinished?.length && unfinishedWords(f.unfinished),
    ],
  });
}

function stoppedState(f: PlanFacts): PlanState {
  return state("stopped", {
    sentence:
      f.lastChangeAt === null
        ? "When it last changed is not recorded, and nothing is set to start it."
        : `Nothing has changed for ${spanWords(f.now - f.lastChangeAt)}, and nothing is set to start it.`,
    detail: [
      f.confirmed !== null && progressWords(f.confirmed),
      f.lastChangeWas,
      !f.documentRead && "What its own text says about it could not be read.",
      !!f.unfinished?.length && unfinishedWords(f.unfinished),
      ...moreWords(f, { withAge: false }).slice(1),
    ],
  });
}

/** What its sessions did last, for a plan in progress without a next step. */
function lastReportWords(f: PlanFacts): string {
  const last = f.sessions?.[0];
  if (f.sessions === null)
    return f.unreadPlans !== 0
      ? "No session is set to start."
      : "It waits for nothing, and no session is set to start.";
  if (!last && f.unplaced > 0)
    return `Whether ${f.unplaced === 1 ? "a session" : `${f.unplaced} sessions`} worked on it is not known, and none is set to start.`;
  if (!last)
    return "No session is known to have worked on it, and none is set to start.";
  if (last.over !== true && last.lastAt !== null && last.lastWas === "started")
    return `${last.name === null ? "A session was" : last.name} started ${agoWords(last.lastAt, f.now)} and has not reported ${
      justStarted(f) ? "yet" : "since"
    }. No other session is set to start.`;
  return last.over !== false || last.lastAt === null
    ? `No session ${
        last.lastAt === null
          ? "reports work on it"
          : `has reported work on it for ${spanWords(f.now - last.lastAt)}`
      }, and none is set to start.`
    : `${last.name ?? "A session"} last reported ${agoWords(last.lastAt, f.now)} and has not said that it finished. No other session is set to start.`;
}

/** So long a session may take until its first report. */
const FIRST_REPORT = 15 * MINUTE;

function justStarted({ sessions, now }: PlanFacts): boolean {
  const last = sessions?.[0];
  return (
    !!last &&
    last.over !== true &&
    last.lastWas === "started" &&
    last.lastAt !== null &&
    now - last.lastAt < FIRST_REPORT
  );
}

/** Whether it has stopped hangs on a day that nobody knows. */
function landedSomeDay(f: PlanFacts, changedAt: number): PlanState {
  return state("not_known", {
    sentence: `No change is known for ${spanWords(f.now - changedAt)}, but when its pull requests landed is not known.`,
    detail: [
      f.confirmed !== null && progressWords(f.confirmed),
      "Nothing is set to start it.",
      ...moreWords(f, { withAge: false }).slice(1),
    ],
    action: "go_on_anyway",
  });
}

function inProgressState(f: PlanFacts): PlanState {
  if (f.quiet === null)
    return f.landedOnUnknownDay && f.lastChangeAt !== null && f.reading === null
      ? landedSomeDay(f, f.lastChangeAt)
      : notKnown(f, "last_change");
  if (f.quiet)
    return f.working === null ? notKnown(f, "working") : stoppedState(f);
  const [progress, ...others] = moreWords(f);
  return state("in_progress", {
    sentence: lastReportWords(f),
    detail: [
      progress ?? false,
      "After 14 days without a change it counts as stopped.",
      ...others,
    ],
    ...(justStarted(f) ? { action: "go_on_anyway" } : {}),
  });
}

// ---------------------------------------------------------------------------
// 18 and 19: plans nobody works on yet
// ---------------------------------------------------------------------------

const BEFORE_WORK: Partial<Record<StatusKind, readonly [string, string]>> = {
  draft: ["draft", "It was written"],
  vetted: [CHECKED, "It was checked and ready to build"],
  ready: ["“ready to start”", "It was ready to start"],
};

function beforeWorkState(
  f: PlanFacts,
  [word, became]: readonly [string, string]
): PlanState {
  const since = f.status?.since ?? null;
  if (f.status?.wasStarted || f.untouched === false)
    return state("put_back", {
      sentence: f.status?.wasStarted
        ? `Put back to ${word}${ago(since, f.now)}, and nothing is set to start it.`
        : `Work on it is recorded, but its status is still ${word}. Nothing is set to start it.`,
      detail: [
        textSays(f),
        !!f.unfinished?.length && unfinishedWords(f.unfinished),
        ...moreWords(f),
      ],
    });
  // Work on it can still turn up in what is on its way.
  if (f.untouched === null && f.reading !== null) return notKnown(f, "record");
  return state("not_started", {
    sentence: "Nothing is set to start it.",
    detail: [
      textSays(f),
      since !== null && `${became} ${agoWords(since, f.now)}.`,
      f.untouched === null && "Whether anybody worked on it is not known.",
      unreadPlansWords(f.unreadPlans),
      f.working === null && "Whether a session works on it now is not known.",
    ],
  });
}

// ---------------------------------------------------------------------------

/** The state of a plan. The first rule that applies wins. */
export function planStateOf(f: PlanFacts): PlanState {
  const [ask, ...others] = f.asks ?? [];
  if (ask) return needsYou(f, ask, others);
  if (f.status === null) return notKnown(f, "record");
  if (f.asks === null) return notKnown(f, "gates");
  if (f.asksUnread) return notKnown(f, "asks");
  const { kind, word } = f.status;
  if (kind === "shipped") return shippedState(f);
  if (kind === "replaced" || kind === "given_up")
    return closedState(f, kind === "replaced");

  if (f.working !== null && f.working.length > 0)
    return workingState(f, f.working);
  if (f.outlook === null) return notKnown(f, "gates");
  const moving = outlookState(f, f.outlook);
  if (moving) return moving;

  // Its own text says that it is over, so a red mark would send the operator
  // after a plan that needs a check and no work.
  const over = kind === "in_progress" ? f.documentSays : null;
  const red = (found: PlanState) =>
    f.working === null ? notKnown(f, "working") : found;
  // With every phase confirmed it needs a check, whatever did not start.
  const done =
    f.confirmed !== null &&
    everyPhaseConfirmed(f.confirmed) &&
    f.unfinished?.length === 0;
  if (f.failedStart && !over && !done)
    // A session that coord's answer names can still disprove it.
    return f.reading !== null
      ? notKnown(f, "working")
      : red(didNotStart(f, f.failedStart));
  if (f.unfinished === null) return notKnown(f, "pull_requests");
  if (f.unfinished.length > 0 && f.quiet !== true)
    return state("pull_request_open", {
      sentence: `${unfinishedWords(f.unfinished)} Nothing is set to start afterwards.`,
      detail: [
        f.outlook.kind === "cannot" && f.outlook.sentence,
        ...alsoWords(f),
        ...moreWords(f),
      ],
      ...(f.unfinished.some((p) => p.open)
        ? {}
        : { badge: "Landing not known" }),
    });
  if (f.outlook.kind === "cannot" && !over && !done)
    return red(
      state("cannot_go_on", {
        sentence: f.outlook.sentence,
        detail: moreWords(f),
      })
    );
  if (kind === "blocked") return red(blockedState(f));
  if (f.confirmed === null) return notKnown(f, "proof");
  if (everyPhaseConfirmed(f.confirmed)) {
    if (f.working === null && f.reading !== null) return notKnown(f, "working");
    return state("needs_closing", {
      sentence: `${progressWords(f.confirmed).replace(/\.$/, "")}, but nobody marked the plan as shipped.`,
      detail: [
        "Nothing is set to start it.",
        !!f.unfinished?.length && unfinishedWords(f.unfinished),
        f.failedStart !== null && didNotStartWords(f.failedStart, f.now),
        f.outlook.kind === "cannot" && f.outlook.sentence,
        f.working === null && "Whether a session works on it now is not known.",
      ],
    });
  }
  if (over) return saysFinished(f, over);
  if (kind === "in_progress") return inProgressState(f);
  const words = BEFORE_WORK[kind];
  if (words) return beforeWorkState(f, words);
  return state("unknown_status", {
    sentence:
      kind === "none"
        ? "No status is recorded for this plan."
        : `The status says “${word}”. This page does not know this word.`,
    detail: moreWords(f),
  });
}
