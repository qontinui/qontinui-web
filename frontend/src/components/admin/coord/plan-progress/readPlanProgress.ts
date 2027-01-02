/**
 * From what was read about a plan to what its page says.
 *
 * Nothing here fetches. A part that was not read stays "not known" all the
 * way to the sentence; it never turns into "none".
 */

import { planTitle } from "@/app/(app)/admin/coord/plans/planList";
import type { DeliveryView } from "@/lib/api/operations/coordPlans";
import { readAsks, waitOfAsk, type AsksReading } from "./asks";
import { blockedWords, NO_REASON } from "./blockedWords";
import { readChanges, type ChangeReading } from "./changes";
import { startedAt } from "./gateRoles";
import { outlookOf, type Outlook } from "./outlook";
import { readProof } from "./phaseProof";
import { readPhases, type PhaseReading } from "./phaseState";
import { lastChangeWords, type PlanFacts } from "./planFacts";
import { planStateOf, type PlanState } from "./planState";
import {
  pullRequestWords,
  readPullRequests,
  type PlanPullRequest,
} from "./pullRequests";
import {
  incompleteInARow,
  readSessions,
  type SessionReading,
} from "./sessions";
import { readWaits, type WaitReading } from "./starts";
import { documentSays, statusKindOf } from "./statusWords";
import {
  mapPart,
  NOT_READ,
  read,
  READING,
  servedPart,
  valueOf,
  type Part,
  type PlanProgressInput,
  type PlanRecord,
} from "./types";
import { later } from "./waits";
import { DAY, msOf, sessionName, withoutMarks } from "./words";

/** Coord's own rule for a plan that stopped. */
const QUIET_AFTER = 14 * DAY;

/** What a plan's page says. Each part knows whether it was read. */
export interface PlanProgress {
  title: string;
  state: PlanState;
  /** What the operator is asked. */
  asks: Part<AsksReading>;
  phases: PhaseReading;
  waits: Part<WaitReading>;
  pullRequests: Part<PlanPullRequest[]>;
  /** Whether the commits are known that landed without a pull request. */
  commits: Part<unknown>["state"];
  sessions: Part<SessionReading>;
  changes: ChangeReading;
  /** The newest change that is known. */
  lastChangeAt: number | null;
}

const newest = (times: readonly (number | null)[]): number | null =>
  times.reduce<number | null>(later, null);

function lastChange(
  input: PlanProgressInput,
  record: PlanRecord | null,
  proof: DeliveryView | null
): number | null {
  const served = servedPart(input.answer, "last_change");
  if (served) return msOf(served.at);
  return newest([
    msOf(record?.unit.created_at),
    msOf(record?.unit.first_in_progress_at),
    ...(record?.history?.map((h) => msOf(h.transitioned_at)) ?? []),
    ...(valueOf(input.gates)?.rows.map(startedAt) ?? []),
    ...(proof?.phases_attested_detail?.map((d) => msOf(d.attested_at)) ?? []),
  ]);
}

function statusOf(record: PlanRecord | null): PlanFacts["status"] {
  if (!record) return null;
  const word = record.unit.status ?? "";
  const kind = statusKindOf(word);
  const started = (s: string | null | undefined) =>
    statusKindOf(s) === "in_progress";
  return {
    kind,
    word,
    since:
      newest(
        (record.history ?? [])
          .filter((h) => h.to_status === word && h.from_status !== word)
          .map((h) => msOf(h.transitioned_at))
      ) ?? (kind === "shipped" ? msOf(record.unit.first_shipped_at) : null),
    wasStarted:
      !!record.unit.first_in_progress_at ||
      !!record.history?.some((h) => started(h.from_status)),
  };
}

function blockedBecause(record: PlanRecord | null): string | null {
  if (!record) return null;
  const change = record.history?.find((h) => h.to_status === "blocked");
  const words = blockedWords(record.unit.metadata?.blocked_on, change?.reason);
  return words === NO_REASON && record.history === null
    ? "Why could not be read."
    : words;
}

/** A pull request landed on a day that is not known. It may be newer than
 *  every change that is. */
function landedOnUnknownDay(
  input: PlanProgressInput,
  pullRequests: readonly PlanPullRequest[] | null
): boolean {
  return (
    !servedPart(input.answer, "last_change") &&
    !!pullRequests?.some(
      (p) => p.state === "landed" && p.landedAt === null && !p.planTextOnly
    )
  );
}

/** Coord's class where it is served. Else worked out here: coord looks at the
 *  changes of the status only, this page at every change it knows. */
function isQuiet(
  input: PlanProgressInput,
  lastChangeAt: number | null,
  unfinished: PlanFacts["unfinished"],
  newerIsPossible: boolean
): boolean | null {
  const served = servedPart(input.answer, "class");
  if (served) return served.class === "stalled";
  if (unfinished === null || lastChangeAt === null) return null;
  // As coord has it: no recorded change is no proof that nothing changed.
  if (!valueOf(input.record)?.history?.some((h) => msOf(h.transitioned_at)))
    return null;
  // Coord's answer decides it, so its own rule waits until that is there.
  if (input.answer.state === "reading") return null;
  if (unfinished.length > 0 || input.now - lastChangeAt < QUIET_AFTER)
    return false;
  return newerIsPossible ? null : true;
}

/** Landed pull requests that do not say which phase they deliver. */
function landedWithoutPhase(
  input: PlanProgressInput,
  pullRequests: readonly PlanPullRequest[] | null,
  proof: DeliveryView | null
): number {
  const landed =
    pullRequests?.filter((p) => p.state === "landed" && !p.planTextOnly) ?? [];
  if (servedPart(input.answer, "pull_requests"))
    return landed.filter((p) => p.phases?.length === 0).length;
  // Citations do not say it. Only when no phase at all was delivered is it
  // certain that none of them names one.
  const delivered = [
    ...(proof?.phases_delivered ?? []),
    ...(proof?.phases_delivered_labels ?? []),
  ];
  return proof?.phases_remaining === null && delivered.length === 0
    ? landed.length
    : 0;
}

/** Null while a start can stand among the gates that were not read. */
function knownOutlook(
  input: PlanProgressInput,
  waits: WaitReading | null
): Outlook | null {
  if (waits === null) return null;
  const outlook = outlookOf(waits, input.now);
  return waits.complete ||
    servedPart(input.answer, "starts") ||
    outlook.kind === "due" ||
    outlook.kind === "will_start"
    ? outlook
    : null;
}

/** Null when somebody may have worked on it whom nothing here names. */
function isUntouched(
  confirmed: PlanFacts["confirmed"],
  sessions: SessionReading | null,
  pullRequests: readonly PlanPullRequest[] | null
): boolean | null {
  if (
    (confirmed?.confirmed ?? 0) > 0 ||
    (sessions?.total ?? 0) > 0 ||
    pullRequests?.some((p) => !p.planTextOnly)
  )
    return false;
  return confirmed !== null &&
    sessions?.others === "read" &&
    sessions.unresolved === 0 &&
    pullRequests !== null
    ? true
    : null;
}

/** What takes the place of something made from a part that is not there. */
const missing = (part: Part<unknown>): Part<never> =>
  part.state === "reading" ? READING : NOT_READ;

// ---------------------------------------------------------------------------

export function readPlanProgress(input: PlanProgressInput): PlanProgress {
  const record = valueOf(input.record);
  const proof = valueOf(input.proof);
  const inOrder = readWaits(input);
  const pullRequestsPart = readPullRequests(input);
  const pullRequests = valueOf(pullRequestsPart);
  // They stand among the citations only, whatever coord's answer holds.
  const commits =
    pullRequestsPart.state === "read" ? input.citations.state : "read";
  const sessionsPart = readSessions(input);
  const sessions = valueOf(sessionsPart);
  const asksPart = readAsks(input, inOrder);
  const asks = valueOf(asksPart);
  const yours = new Set(
    asks?.items.flatMap(({ ask }) => waitOfAsk(ask, inOrder) ?? [])
  );
  const waits = inOrder && {
    ...inOrder,
    waits: [...yours, ...inOrder.waits.filter((w) => !yours.has(w))],
  };
  const phases = readPhases(record && (record.unit.metadata ?? {}), proof, {
    waits,
    sessions,
    pullRequests,
    asksYou: (w) => yours.has(w),
    onTheWay: [input.answer, input.gates, sessionsPart, pullRequestsPart].some(
      (part) => part.state === "reading"
    ),
  });
  const working =
    servedPart(input.answer, "working_now")?.items ?? valueOf(input.workingNow);
  const lastChangeAt = lastChange(input, record, proof);
  const unfinished =
    pullRequests
      ?.filter(
        (p) =>
          !p.planTextOnly &&
          p.number !== null &&
          (p.state === "open" || p.state === null)
      )
      .map((p) => ({ name: pullRequestWords(p), open: p.state === "open" })) ??
    null;
  const newerIsPossible = landedOnUnknownDay(input, pullRequests);
  // Those the gates started are not all of them, so they decide nothing.
  const everySession = sessions?.others === "read" ? sessions.lines : null;
  const facts: PlanFacts = {
    now: input.now,
    reading:
      [
        input.record,
        input.proof,
        input.citations,
        input.gates,
        input.answer,
        input.workingNow,
      ].some((part) => part.state === "reading") || asks?.others === "reading"
        ? "Reading the plan…"
        : null,
    status: statusOf(record),
    documentSays: documentSays(record?.documentStatus),
    documentRead: record?.documentRead ?? false,
    confirmed: phases.confirmed,
    asks: asks?.items.map(({ open }) => open) ?? null,
    asksUnread: asks?.others !== "read",
    working:
      working?.map((w) => ({
        name: sessionName(w.name),
        at: msOf(w.reported_at),
      })) ?? null,
    outlook: knownOutlook(input, waits),
    failedStart: waits?.failed ?? null,
    unfinished,
    landedWithoutPhase: landedWithoutPhase(input, pullRequests, proof),
    quiet: isQuiet(
      input,
      lastChangeAt,
      unfinished,
      newerIsPossible || record?.history === null
    ),
    lastChangeAt,
    landedOnUnknownDay: newerIsPossible,
    lastChangeWas: lastChangeWords(servedPart(input.answer, "last_change")),
    sessions: everySession,
    unreadPlans: waits ? waits.unreadDependencies : 0,
    blockedBecause: blockedBecause(record),
    incompleteSessions: incompleteInARow(everySession ?? []),
    unplaced: sessions?.unresolved ?? 0,
    untouched: isUntouched(phases.confirmed, sessions, pullRequests),
  };
  return {
    title: withoutMarks(planTitle(record?.unit.title, input.slug)),
    state: planStateOf(facts),
    asks: asksPart,
    phases,
    waits: waits === null ? missing(input.gates) : read(waits),
    pullRequests: pullRequestsPart,
    commits,
    sessions: sessionsPart,
    changes: readChanges({
      commits,
      history:
        record?.history === null
          ? NOT_READ
          : mapPart(input.record, (r) => r.history ?? []),
      pullRequests: pullRequestsPart,
      proof: input.proof,
      phases: readProof(record?.unit.metadata ?? null, proof).phases,
      sessions: sessionsPart,
      answer: input.answer,
    }),
    lastChangeAt,
  };
}
