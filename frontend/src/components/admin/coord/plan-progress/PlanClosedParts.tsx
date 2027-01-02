"use client";

/**
 * Who worked on a plan, its pull requests, and what happened: three lines that
 * state their main number and open to the rest.
 */

import type { ReactNode } from "react";
import {
  CollapsiblePanel,
  RecordDetail,
  RecordList,
  RecordRow,
  RowTime,
} from "@/components/console";
import type { Change, ChangeReading } from "./changes";
import {
  changesLine,
  changesMissing,
  pullRequestsLine,
  sessionsLine,
} from "./closedLines";
import { phaseWords } from "./phaseLabels";
import {
  NarrowReason,
  PullRequestLink,
  RawTexts,
  SessionLink,
  useShown,
} from "./planPageParts";
import { PULL_REQUEST_STATE, type PlanPullRequest } from "./pullRequests";
import type { SessionLine, SessionReading } from "./sessions";
import { valueOf, type Part } from "./types";
import { counted, dayAndTimeWords, iso, repoName } from "./words";

const FIRST = 8;
const FIRST_WHEN_WIDE = 12;

const sentence = (words: string) =>
  `${words.charAt(0).toUpperCase()}${words.slice(1)}`;

export function ClosedPart({
  title,
  line,
  wide,
  open = wide,
  testId,
  children,
}: {
  title: string;
  line: ReactNode;
  wide: boolean;
  /** Whether it stands open at first. */
  open?: boolean;
  testId: string;
  children: ReactNode;
}) {
  return (
    <CollapsiblePanel
      // The choice to open or close it holds until the layout changes.
      key={`${wide ? "wide" : "narrow"} ${open ? "open" : "closed"}`}
      title={title}
      titleAs="h3"
      summary={
        <span className="text-xs text-muted-foreground [overflow-wrap:anywhere]">
          {line}
        </span>
      }
      summaryWraps
      defaultOpen={open}
      data-testid={testId}
    >
      <div className="space-y-2">{children}</div>
    </CollapsiblePanel>
  );
}

const MOMENT_WORDS = {
  ended: { verb: "Ended", prefix: "ended " },
  reported: { verb: "Last report", prefix: "last report " },
  started: { verb: "Started", prefix: "started " },
} as const;

function SessionRow({
  session,
  expanded,
  onToggle,
  action,
  testId,
}: {
  session: SessionLine;
  expanded: boolean;
  onToggle: () => void;
  action?: ReactNode;
  testId: string;
}) {
  const { id, name, computer, what, startedAt, closingLine, end } = session;
  return (
    <RecordRow
      label={name ?? sentence(what)}
      labelWrapsWhenOpen
      status={<NarrowReason>{end}</NarrowReason>}
      reason={end}
      time={
        session.lastAt !== null && (
          <RowTime
            at={iso(session.lastAt)}
            {...MOMENT_WORDS[session.lastWas]}
          />
        )
      }
      expanded={expanded}
      onToggle={onToggle}
      data-testid={testId}
    >
      <RecordDetail
        why={
          <div className="space-y-1.5">
            <p>
              {sentence(what)}
              {computer && ` on the computer ${computer}`}.{" "}
              {startedAt !== null &&
                `It started on ${dayAndTimeWords(startedAt)}. `}
              {session.stands ??
                (session.over === null
                  ? "Whether it has ended is not known."
                  : `It ${session.over ? end : "has not ended yet"}.`)}
            </p>
            {closingLine && (
              <p className="[overflow-wrap:anywhere]">
                It said at the end: “{closingLine}”
              </p>
            )}
          </div>
        }
        actions={
          id !== null || action ? (
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
              {id !== null && <SessionLink id={id} name="Open the session" />}
              {action}
            </div>
          ) : undefined
        }
      />
    </RecordRow>
  );
}

/** The first sessions of a list, and a press for more of them. */
export function SessionLines({
  sessions,
  wide,
  empty,
  actionOf,
  testId = "coord-plan-session",
}: {
  sessions: readonly SessionLine[];
  wide: boolean;
  /** What stands there when there is none. */
  empty: string;
  actionOf?: (session: SessionLine) => ReactNode;
  testId?: string;
}) {
  const { shown, more } = useShown(
    sessions,
    wide ? FIRST_WHEN_WIDE : FIRST,
    "sessions"
  );
  return (
    <>
      <RecordList
        items={shown}
        itemKey={(s) => s.key}
        renderRow={(session, { expanded, onToggle }) => (
          <SessionRow
            session={session}
            expanded={expanded}
            onToggle={onToggle}
            action={actionOf?.(session)}
            testId={testId}
          />
        )}
        empty={<p className="text-sm text-muted-foreground">{empty}</p>}
      />
      {more}
    </>
  );
}

export function PlanSessions({
  part,
  wide,
}: {
  part: Part<SessionReading>;
  wide: boolean;
}) {
  const sessions = valueOf(part);
  const unresolved = sessions?.unresolved ?? 0;
  const unlisted = sessions ? sessions.total - sessions.lines.length : 0;
  return (
    <ClosedPart
      title="Sessions"
      line={sessionsLine(part)}
      wide={wide}
      testId="coord-plan-sessions"
    >
      <SessionLines
        sessions={sessions?.lines ?? []}
        wide={wide}
        empty={
          sessions?.others === "read"
            ? "Nobody is known to have worked on it."
            : (sessions?.others ?? part.state) === "reading"
              ? "Reading who worked on it…"
              : "Who worked on it could not be read."
        }
      />
      {unlisted > 0 && (
        <p className="text-xs text-muted-foreground">
          {counted(unlisted, "older one")} {unlisted === 1 ? "is" : "are"} not
          listed here.
        </p>
      )}
      {unresolved > 0 && (
        <p className="text-xs text-muted-foreground">
          Coord has traces of {counted(unresolved, "session")} and cannot say
          whether {unresolved === 1 ? "it belongs" : "they belong"} to this
          project.
          {sessions?.exact === false &&
            " Some of them may be listed above without a name."}
        </p>
      )}
    </ClosedPart>
  );
}

/** What it says it delivers; null when that is not known. */
function deliversWords(p: PlanPullRequest): string | null {
  if (p.planTextOnly) return "Changed only the plan's text";
  if (p.wholePlan) return "Says that it delivers the whole plan";
  if (p.phases === null) return null;
  const phases = phaseWords(p.phases);
  return phases
    ? `Says that it delivers ${phases}`
    : "Names the plan, but no phase";
}

function PullRequestRow({
  pullRequest: p,
  expanded,
  onToggle,
}: {
  pullRequest: PlanPullRequest;
  expanded: boolean;
  onToggle: () => void;
}) {
  // Its time says already that it landed.
  const state =
    p.landedAt !== null
      ? undefined
      : p.state === null
        ? "whether it landed is not known"
        : PULL_REQUEST_STATE[p.state];
  const repo = repoName(p.repo);
  const delivers = deliversWords(p);
  const name = p.title ?? delivers;
  return (
    <RecordRow
      identity={
        name === null
          ? undefined
          : p.number === null
            ? `a commit in ${repo}`
            : `${repo}#${p.number}`
      }
      label={
        name ??
        (p.number === null ? `A commit in ${repo}` : `#${p.number} in ${repo}`)
      }
      labelWrapsWhenOpen
      status={state && <NarrowReason>{state}</NarrowReason>}
      reason={state}
      time={
        p.landedAt !== null ? (
          <RowTime at={p.landedAt} verb="Landed" prefix="landed " />
        ) : undefined
      }
      expanded={expanded}
      onToggle={onToggle}
      data-testid="coord-plan-pull-request"
    >
      <RecordDetail
        why={
          <div className="space-y-1.5">
            {p.title === null && <p>Its title is not known.</p>}
            {p.title !== null && (
              <p>{delivers ?? "What it delivers is not known"}.</p>
            )}
            {p.replacedBy && (
              <p>
                It was replaced by{" "}
                <PullRequestLink
                  repo={p.replacedBy.repo}
                  number={p.replacedBy.number}
                />
                .
              </p>
            )}
          </div>
        }
        actions={
          <p className="text-xs">
            <PullRequestLink
              repo={p.repo}
              number={p.number}
              commit={p.commit}
            />
          </p>
        }
      />
    </RecordRow>
  );
}

export function PlanPullRequests({
  part,
  commits,
  wide,
}: {
  part: Part<readonly PlanPullRequest[]>;
  /** Whether the commits are known that landed without one. */
  commits: Part<unknown>["state"];
  wide: boolean;
}) {
  const pullRequests = valueOf(part);
  const { shown, more } = useShown(
    pullRequests ?? [],
    wide ? FIRST_WHEN_WIDE : FIRST,
    "pull requests"
  );
  return (
    <ClosedPart
      title="Pull requests"
      line={pullRequestsLine(part, commits)}
      wide={wide}
      testId="coord-plan-pull-requests"
    >
      {pullRequests?.some(
        (p) => p.title === null && deliversWords(p) === null
      ) && (
        <p className="text-xs text-muted-foreground">
          Where only a number stands, the title and what it delivers are not
          known.
        </p>
      )}
      <RecordList
        items={shown}
        itemKey={(p, i) => `${p.repo}#${p.number ?? p.commit ?? `commit-${i}`}`}
        renderRow={(pullRequest, { expanded, onToggle }) => (
          <PullRequestRow
            pullRequest={pullRequest}
            expanded={expanded}
            onToggle={onToggle}
          />
        )}
        empty={
          <p className="text-sm text-muted-foreground">
            {pullRequests !== null
              ? "A pull request names a plan in its description. None does so here."
              : part.state === "reading"
                ? "Reading its pull requests…"
                : "Its pull requests could not be read."}
          </p>
        }
      />
      {more}
    </ClosedPart>
  );
}

/** What happened, the newest first, and a press for more of it. */
export function ChangeLines({
  changes,
  wide,
  testId = "coord-plan-change",
}: {
  changes: readonly (Pick<Change, "key" | "at" | "what"> & {
    reason?: string | null;
    raw?: string | null;
  })[];
  wide: boolean;
  testId?: string;
}) {
  const { shown, more } = useShown(
    changes,
    wide ? FIRST_WHEN_WIDE : FIRST,
    "changes"
  );
  return (
    <>
      <ol className="space-y-2">
        {shown.map((c) => (
          <li
            key={c.key}
            className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 text-sm"
            data-testid={testId}
          >
            <span className="min-w-0 grow basis-48 [overflow-wrap:anywhere]">
              {c.what}
            </span>
            <RowTime at={iso(c.at)} verb="On" />
            {c.reason && (
              <span className="basis-full text-xs text-muted-foreground [overflow-wrap:anywhere]">
                {c.reason}
              </span>
            )}
            {c.raw && (
              <div className="basis-full">
                <RawTexts texts={[c.raw]} />
              </div>
            )}
          </li>
        ))}
      </ol>
      {more}
    </>
  );
}

export function PlanChanges({
  changes,
  now,
  wide,
}: {
  changes: ChangeReading;
  now: number;
  wide: boolean;
}) {
  const missing = changesMissing(changes);
  return (
    <ClosedPart
      title="What happened"
      line={changesLine(changes, now)}
      wide={wide}
      testId="coord-plan-changes"
    >
      {changes.items.length > 0 && (
        <ChangeLines changes={changes.items} wide={wide} />
      )}
      {missing !== null ? (
        <p className="text-xs text-muted-foreground">{missing}</p>
      ) : changes.cut ? (
        <p className="text-xs text-muted-foreground">
          Older changes of its status are not listed here.
        </p>
      ) : (
        changes.items.length === 0 && (
          <p className="text-sm text-muted-foreground">
            Nothing is recorded since the plan was written.
          </p>
        )
      )}
    </ClosedPart>
  );
}
